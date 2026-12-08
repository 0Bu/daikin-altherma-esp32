#!/usr/bin/env python3
"""Generate the public, version-bound changelog.json beside one OTA feed.

Only explicitly classified commit subjects are published after the one reviewed, immutable
version/source-bound migration seed below.  This matters even for a private repository: GitHub
Pages and therefore changelog.json are public by project policy. Commit bodies, authors and
repository metadata never enter this document; the selected normalized subjects are themselves
public text and are screened for obvious Git/issue references.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


MAX_CHANGELOG_BYTES = 960
MAX_DOCUMENT_BYTES = 1025
MAX_ITEM_CHARS = 180
MAX_ITEMS = 12
PUBLIC_TYPES = {"feat", "fix", "perf", "refactor", "revert"}
CONVENTIONAL = re.compile(r"^([a-z]+)(?:\([^)]*\))?(!)?:\s*(.+)$", re.IGNORECASE)
PR_SUFFIX = re.compile(r"\s+\(#\d+\)$")
PRIVATE_REFERENCE = re.compile(
    r"(?:\brefs/(?:heads|tags)/\S+|\borigin/\S+|(?<![\w])#\d+\b|\b[0-9a-f]{7,40}\b)",
    re.IGNORECASE,
)
STRICT_VERSION = re.compile(r"^[0-9A-Za-z][0-9A-Za-z.+-]{0,30}$")
STRICT_SHA = re.compile(r"^[0-9a-f]{40}$")
STRICT_DEV_VERSION = re.compile(
    r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-dev\.(0|[1-9][0-9]*)$"
)
STRICT_RELEASE_VERSION = re.compile(
    r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$"
)
HISTORY_SEPARATOR = " — "

# The dev feed used the target-only schema through this exact source.  The first cumulative publish
# must not pretend the overwritten Pages tip still contains older notes, so this reviewed migration
# seed is bound to both the old feed version and its immutable source.  Once a cumulative document
# has been published, every later run carries its validated versioned lines forward instead.
DEV_HISTORY_BOOTSTRAP = {
    "version": "1.0.3-dev.20",
    "source_sha": "7d6503411f41c383f0432a326bbe57cda1fdd595",
    "legacy_changelog": "Accept exact legacy writer evidence",
    "entries": [
        ("1.0.3-dev.15", "Hard-reset ESP32-S3 after serial flash"),
        ("1.0.3-dev.17", "Fix OTA stress HTTP handoff"),
        ("1.0.3-dev.18", "Maintenance and reliability improvements."),
        ("1.0.3-dev.19", "Preserve legacy bench restore compatibility"),
        ("1.0.3-dev.20", "Accept exact legacy writer evidence"),
    ],
}


class ChangelogError(RuntimeError):
    pass


def git(*args: str, check: bool = True) -> str:
    result = subprocess.run(
        ["git", *args], check=False, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        encoding="utf-8", errors="replace",
    )
    if check and result.returncode != 0:
        raise ChangelogError(result.stderr.strip() or f"git {' '.join(args)} failed")
    return result.stdout.strip() if result.returncode == 0 else ""


def read_json_at(ref: str, path: str) -> dict[str, Any] | None:
    # Partial clones can list an existing path even when its promised blob cannot be read.
    entry = git("ls-tree", "--full-tree", ref, "--", path)
    if not entry:
        return None
    if not entry.startswith("100644 blob "):
        raise ChangelogError(f"published {path} is not a regular blob")
    try:
        raw = git("cat-file", "blob", f"{ref}:{path}")
    except ChangelogError as exc:
        raise ChangelogError(f"cannot read published {path}: {exc}") from exc
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ChangelogError(f"published {path} is not valid JSON: {exc}") from exc
    if not isinstance(value, dict):
        raise ChangelogError(f"published {path} is not a JSON object")
    return value


def normalize_subject(subject: str) -> str | None:
    subject = " ".join(subject.strip().split())
    if not subject or subject.startswith("Merge "):
        return None
    match = CONVENTIONAL.match(subject)
    if not match or match.group(1).lower() not in PUBLIC_TYPES:
        return None
    subject = match.group(3)
    subject = PR_SUFFIX.sub("", subject).strip()
    if not subject or PRIVATE_REFERENCE.search(subject):
        return None
    if len(subject) > MAX_ITEM_CHARS:
        subject = subject[: MAX_ITEM_CHARS - 1].rstrip() + "…"
    return subject[0].upper() + subject[1:]


def encoded_document_size(version: str, changelog: str) -> int:
    payload = json.dumps(
        {"version": version, "changelog": changelog},
        ensure_ascii=False, separators=(",", ":"),
    ) + "\n"
    return len(payload.encode("utf-8"))


def notes_fit(version: str, text: str) -> bool:
    return (bool(text) and len(text.encode("utf-8")) <= MAX_CHANGELOG_BYTES and
            encoded_document_size(version, text) <= MAX_DOCUMENT_BYTES)


def fit_notes(subjects: list[str], version: str) -> str:
    notes: list[str] = []
    omitted = max(0, len(subjects) - MAX_ITEMS)
    for subject in subjects[:MAX_ITEMS]:
        candidate = "\n".join([*notes, subject])
        if notes_fit(version, candidate):
            notes.append(subject)
        else:
            omitted += 1

    if not notes:
        notes = ["Maintenance and reliability improvements."]
    if omitted:
        tail = f"And {omitted} more user-facing change{'s' if omitted != 1 else ''}."
        while notes and not notes_fit(version, "\n".join([*notes, tail])):
            notes.pop()
            omitted += 1
            tail = f"And {omitted} more user-facing changes."
        notes.append(tail)
    text = "\n".join(notes)
    if not notes_fit(version, text):
        raise ChangelogError("generated changelog exceeds the firmware text/document budget")
    return text


def dev_version_key(version: str) -> tuple[int, int, int, int]:
    match = STRICT_DEV_VERSION.fullmatch(version)
    if not match:
        raise ChangelogError(f"development history contains invalid version {version!r}")
    return tuple(int(value) for value in match.groups())


def release_version_key(version: str) -> tuple[int, int, int]:
    match = STRICT_RELEASE_VERSION.fullmatch(version)
    if not match:
        raise ChangelogError(f"invalid release version {version!r}")
    return tuple(int(value) for value in match.groups())


def dev_core_key(version: str) -> tuple[int, int, int]:
    return dev_version_key(version)[:3]


def dev_core(version: str) -> str:
    return ".".join(str(value) for value in dev_core_key(version))


def format_dev_history(entries: list[tuple[str, str]]) -> str:
    return "\n".join(f"v{version}{HISTORY_SEPARATOR}{note}" for version, note in entries)


def parse_dev_history(text: str) -> list[tuple[str, str]] | None:
    lines = text.splitlines()
    if not lines:
        raise ChangelogError("development changelog is empty")
    if not lines[0].startswith("v") or HISTORY_SEPARATOR not in lines[0]:
        return None

    entries: list[tuple[str, str]] = []
    previous: tuple[int, int, int, int] | None = None
    for line in lines:
        if not line.startswith("v") or HISTORY_SEPARATOR not in line:
            raise ChangelogError("development history mixes versioned and legacy lines")
        version, note = line[1:].split(HISTORY_SEPARATOR, 1)
        note = note.strip()
        key = dev_version_key(version)
        if previous is not None and key < previous:
            raise ChangelogError("development history is not ordered")
        if not note or any(ord(char) < 0x20 for char in note):
            raise ChangelogError("development history contains an invalid note")
        entries.append((version, note))
        previous = key
    return entries


def migrate_dev_history(prior_version: str, prior_source: str,
                        text: str) -> list[tuple[str, str]]:
    parsed = parse_dev_history(text)
    if parsed is not None:
        if parsed[-1][0] != prior_version:
            raise ChangelogError("published development history does not end at its feed version")
        return parsed

    if (prior_version == DEV_HISTORY_BOOTSTRAP["version"] and
            prior_source == DEV_HISTORY_BOOTSTRAP["source_sha"] and
            text == DEV_HISTORY_BOOTSTRAP["legacy_changelog"]):
        return list(DEV_HISTORY_BOOTSTRAP["entries"])
    raise ChangelogError(
        "unversioned dev feed has no reviewed source-bound history bootstrap"
    )


def dev_history_before_current(published_ref: str, prior_version: str,
                               prior_source: str) -> list[tuple[str, str]]:
    existing = read_json_at(published_ref, "dev/changelog.json")
    text = existing.get("changelog") if existing else None
    if (not isinstance(existing, dict) or existing.get("version") != prior_version or
            not isinstance(text, str) or not notes_fit(prior_version, text)):
        raise ChangelogError("published dev feed has no reusable bounded changelog")
    return migrate_dev_history(prior_version, prior_source, text)


def published_feed_identity(channel: str, published_ref: str) -> tuple[str | None, str | None]:
    if not git("rev-parse", f"{published_ref}^{{commit}}", check=False):
        raise ChangelogError(f"published ref {published_ref!r} does not resolve")
    manifest_path = "dev/manifest.json" if channel == "dev" else "manifest.json"
    manifest = read_json_at(published_ref, manifest_path)
    if manifest is None:
        return None, None
    provenance = manifest.get("provenance") if manifest else None
    prior = provenance.get("source_sha") if isinstance(provenance, dict) else None
    version = manifest.get("version") if manifest else None
    if not isinstance(prior, str) or not STRICT_SHA.fullmatch(prior):
        raise ChangelogError(f"published {manifest_path} has no valid source provenance")
    if not isinstance(version, str) or not STRICT_VERSION.fullmatch(version):
        raise ChangelogError(f"published {manifest_path} has no valid version")
    return prior, version


def require_ancestor(older: str, newer: str, description: str) -> None:
    ancestry = subprocess.run(
        ["git", "merge-base", "--is-ancestor", older, newer], check=False,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    if ancestry.returncode != 0:
        raise ChangelogError(description)


def release_baseline_for_new_dev_core(published_ref: str, prior_dev_version: str,
                                      prior_dev_source: str, target_dev_version: str,
                                      source_sha: str) -> str:
    release_source, release_version = published_feed_identity("release", published_ref)
    prior_core = dev_core_key(prior_dev_version)
    target_core = dev_core_key(target_dev_version)
    if (not release_source or not release_version or
            not STRICT_RELEASE_VERSION.fullmatch(release_version)):
        raise ChangelogError(
            f"development core transition requires published release >= {dev_core(prior_dev_version)}"
        )
    release_key = release_version_key(release_version)
    # Dev builds always target the next patch (scripts/next-version.sh), while manual releases may
    # cut a patch, minor, major or version.txt-floored release >= prior_core. Accept any published
    # release that completes or surpasses the previous dev cycle and strictly precedes the new dev
    # core, while keeping commit ancestry anchored to that exact release.
    if release_key < prior_core or target_core <= release_key:
        raise ChangelogError(
            f"development core transition from {prior_dev_version} to {target_dev_version} "
            f"cannot use published release {release_version}"
        )
    require_ancestor(
        prior_dev_source, release_source,
        "published release baseline does not contain the previous development source",
    )
    require_ancestor(
        release_source, source_sha,
        "new development source does not descend from the published release baseline",
    )
    return release_source


def first_publication_base(source_sha: str) -> str | None:
    # First publication of a feed: use the last release tag before this source when possible.  With
    # no tag, one parent keeps the first document useful without pretending to reconstruct history
    # the checkout does not contain.
    parent = git("rev-parse", f"{source_sha}^", check=False)
    if not parent:
        return None
    tag = git("describe", "--tags", "--match", "v[0-9]*", "--abbrev=0", parent, check=False)
    return git("rev-parse", f"{tag}^{{commit}}") if tag else parent


def build(channel: str, version: str, source_sha: str, published_ref: str) -> dict[str, str]:
    resolved = git("rev-parse", f"{source_sha}^{{commit}}")
    if resolved != source_sha:
        raise ChangelogError(f"source SHA resolves to {resolved}, expected {source_sha}")

    published_source, published_version = published_feed_identity(channel, published_ref)
    prior = published_source or first_publication_base(source_sha)
    changelog_path = "dev/changelog.json" if channel == "dev" else "changelog.json"
    if prior == source_sha:
        existing = read_json_at(published_ref, changelog_path)
        if existing and existing.get("version") == version and isinstance(existing.get("changelog"), str):
            text = existing["changelog"]
            if notes_fit(version, text):
                if channel == "dev":
                    if published_source != source_sha or published_version != version:
                        raise ChangelogError("same-source dev resume has inconsistent identity")
                    # A retry after the source-bound dev20 migration may reuse the exact legacy
                    # bytes; every later dev document must already be cumulative and target-bound.
                    migrate_dev_history(version, published_source, text)
                return {"version": version, "changelog": text}
        raise ChangelogError("same-source release resume has no reusable matching changelog")

    carry_dev_history = False
    if channel == "dev":
        target_core = dev_core(version)
        if published_source:
            if not published_version or not STRICT_DEV_VERSION.fullmatch(published_version):
                raise ChangelogError("published dev identity has no strict development version")
            prior_core = dev_core(published_version)
            if target_core == prior_core:
                carry_dev_history = True
            else:
                # A completed release is the baseline between development cycles.  Starting a new
                # core resets the cumulative list and the commit range, reclaiming the legacy
                # document budget without hiding changes from devices already on that release.
                prior = release_baseline_for_new_dev_core(
                    published_ref, published_version, published_source, version, source_sha,
                )

    if prior:
        # merge-base --is-ancestor is silent on both success and failure, so the exit status is the
        # answer. Divergent feed history fails closed instead of silently publishing unrelated notes.
        require_ancestor(prior, source_sha,
                         f"published source {prior} is not an ancestor of {source_sha}")
        raw_subjects = git("log", "--first-parent", "--format=%s", f"{prior}..{source_sha}").splitlines()
    else:
        raw_subjects = [git("show", "-s", "--format=%s", source_sha)]
    subjects = [note for raw in raw_subjects if (note := normalize_subject(raw))]
    current_notes = fit_notes(subjects, version)
    if channel != "dev":
        return {"version": version, "changelog": current_notes}

    entries: list[tuple[str, str]] = []
    if carry_dev_history:
        if prior != published_source or not published_version:
            raise ChangelogError("published dev identity is incomplete")
        entries = dev_history_before_current(published_ref, published_version, published_source)
    entries.extend((version, note) for note in current_notes.splitlines())
    text = format_dev_history(entries)
    if not notes_fit(version, text):
        raise ChangelogError(
            "cumulative development changelog exceeds the legacy firmware budget; "
            "publish the current core as a release before starting the next development core"
        )
    return {"version": version, "changelog": text}


def self_test() -> None:
    assert normalize_subject("feat(ui): add OTA notes (#12)") == "Add OTA notes"  # audit-allow-issue-ref
    assert normalize_subject("fix!: prevent reboot loop") == "Prevent reboot loop"
    assert normalize_subject("chore(repo): shuffle files") is None
    assert normalize_subject("Add an unclassified internal change") is None
    assert normalize_subject("Merge branch 'main'") is None
    assert normalize_subject("fix: retain issue #441 details") is None  # audit-allow-issue-ref
    assert normalize_subject("fix: pin deadbeef while testing") is None
    assert normalize_subject("fix: read refs/heads/private") is None
    assert fit_notes([], "1.2.3") == "Maintenance and reliability improvements."
    crowded = fit_notes(["Ä" * MAX_ITEM_CHARS] * 20, "1.2.3-dev.4")
    assert len(crowded.encode("utf-8")) <= MAX_CHANGELOG_BYTES
    assert encoded_document_size("1.2.3-dev.4", crowded) <= MAX_DOCUMENT_BYTES
    assert "more user-facing changes" in crowded
    encoded = json.dumps({"version": "1.2.3-dev.4", "changelog": "Quote \" and ä\nNext"},
                         ensure_ascii=False, separators=(",", ":"))
    assert "\\u" not in encoded and "\\n" in encoded and "ä" in encoded
    seeded = list(DEV_HISTORY_BOOTSTRAP["entries"])
    seeded_text = format_dev_history(seeded)
    assert parse_dev_history(seeded_text) == seeded
    assert parse_dev_history("Target-only legacy note") is None
    assert seeded[-1][0] == DEV_HISTORY_BOOTSTRAP["version"]
    assert migrate_dev_history(
        DEV_HISTORY_BOOTSTRAP["version"], DEV_HISTORY_BOOTSTRAP["source_sha"],
        DEV_HISTORY_BOOTSTRAP["legacy_changelog"],
    ) == seeded
    try:
        migrate_dev_history(DEV_HISTORY_BOOTSTRAP["version"], "0" * 40,
                            "Accept exact legacy writer evidence")
    except ChangelogError:
        pass
    else:
        raise AssertionError("accepted the migration seed for a different source")
    try:
        migrate_dev_history(DEV_HISTORY_BOOTSTRAP["version"],
                            DEV_HISTORY_BOOTSTRAP["source_sha"], "Corrupted legacy text")
    except ChangelogError:
        pass
    else:
        raise AssertionError("accepted different legacy text for the migration identity")
    extended = [*seeded, ("1.0.3-dev.21", "Show the complete skipped-build history")]
    extended_text = format_dev_history(extended)
    assert parse_dev_history(extended_text) == extended
    assert notes_fit("1.0.3-dev.21", extended_text)
    for malformed in (
        "v1.0.3-dev.20 — Later\nv1.0.3-dev.19 — Earlier",
        "v1.0.3-dev.20 — Valid\nlegacy line",
        "v1.0.3-dev.x — Invalid",
    ):
        try:
            parse_dev_history(malformed)
        except ChangelogError:
            pass
        else:
            raise AssertionError(f"accepted malformed development history: {malformed!r}")

    # Exercise build(), including the Git object and published-feed boundary.  Helper-only tests
    # cannot prove that a malformed Pages manifest will not be mistaken for a first publication or
    # that the release separating two development cores actually resets both history and range.
    def fixture_git(*args: str) -> str:
        result = subprocess.run(
            ["git", *args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace",
        )
        return result.stdout.strip()

    def expect_build_error(*args: str) -> None:
        try:
            build(*args)
        except ChangelogError:
            pass
        else:
            raise AssertionError(f"accepted invalid published build fixture: {args!r}")

    original_cwd = Path.cwd()
    with tempfile.TemporaryDirectory(prefix="ota-changelog-selftest-") as temporary:
        os.chdir(temporary)
        try:
            fixture_git("init", "-b", "main")
            fixture_git("config", "user.name", "OTA changelog self-test")
            fixture_git("config", "user.email", "ota-changelog-selftest@example.invalid")
            fixture_git("config", "commit.gpgsign", "false")

            def write_json(path: str, value: dict[str, Any]) -> None:
                target = Path(path)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(
                    json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n",
                    encoding="utf-8",
                )

            def commit_file(subject: str, content: str) -> str:
                Path("firmware.txt").write_text(content, encoding="utf-8")
                fixture_git("add", "firmware.txt")
                fixture_git("commit", "-m", subject)
                return fixture_git("rev-parse", "HEAD")

            def commit_pages(subject: str) -> str:
                fixture_git("add", "dev/manifest.json", "dev/changelog.json", "manifest.json")
                fixture_git("commit", "-m", subject)
                return fixture_git("rev-parse", "HEAD")

            source20 = commit_file("fix: published dev baseline", "dev20\n")
            fixture_git("switch", "-c", "pages")
            # A missing per-channel manifest is the explicit first-publication case. The Pages
            # branch itself and its other channel already exist, so an unreadable ref is distinct.
            write_json("manifest.json", {
                "version": "1.0.2", "provenance": {"source_sha": source20},
            })
            fixture_git("add", "manifest.json")
            fixture_git("commit", "-m", "test: root-only Pages fixture")
            pages_without_dev = fixture_git("rev-parse", "HEAD")

            dev20_history = "v1.0.3-dev.20 — Existing published change"
            write_json("dev/manifest.json", {
                "version": "1.0.3-dev.20", "provenance": {"source_sha": source20},
            })
            write_json("dev/changelog.json", {
                "version": "1.0.3-dev.20", "changelog": dev20_history,
            })
            pages20 = commit_pages("test: publish dev20 fixture")

            fixture_git("switch", "main")
            source21 = commit_file("feat(ota): show cumulative changelog", "dev21\n")
            assert build("dev", "1.0.3-dev.21", source21, pages_without_dev) == {
                "version": "1.0.3-dev.21",
                "changelog": "v1.0.3-dev.21 — Show cumulative changelog",
            }
            continued = build("dev", "1.0.3-dev.21", source21, pages20)
            assert continued == {
                "version": "1.0.3-dev.21",
                "changelog": dev20_history +
                             "\nv1.0.3-dev.21 — Show cumulative changelog",
            }

            fixture_git("switch", "pages")
            write_json("dev/manifest.json", {
                "version": "1.0.3-dev.21", "provenance": {"source_sha": source21},
            })
            write_json("dev/changelog.json", continued)
            pages21 = commit_pages("test: publish cumulative dev21 fixture")
            assert build("dev", "1.0.3-dev.21", source21, pages21) == continued

            write_json("dev/changelog.json", {
                "version": "1.0.3-dev.21", "changelog": "Corrupted target-only dev21 note",
            })
            legacy_after_bootstrap = commit_pages("test: legacy post-bootstrap fixture")
            expect_build_error("dev", "1.0.3-dev.21", source21, legacy_after_bootstrap)

            write_json("dev/manifest.json", {"version": "1.0.3-dev.20"})
            missing_provenance = commit_pages("test: missing dev provenance fixture")
            expect_build_error("dev", "1.0.3-dev.21", source21, missing_provenance)

            Path("dev/manifest.json").write_text("{broken\n", encoding="utf-8")
            corrupt_manifest = commit_pages("test: corrupt dev manifest fixture")
            expect_build_error("dev", "1.0.3-dev.21", source21, corrupt_manifest)

            write_json("dev/manifest.json", {
                "version": "1.0.3-dev.20", "provenance": {"source_sha": "0" * 40},
            })
            wrong_source = commit_pages("test: divergent dev source fixture")
            expect_build_error("dev", "1.0.3-dev.21", source21, wrong_source)

            # Find a valid prior document for which one ordinary new note crosses the exact public
            # byte cap.  build() must fail instead of truncating retained skipped-build history.
            near_limit = None
            for length in range(MAX_CHANGELOG_BYTES, 0, -1):
                candidate = format_dev_history([("1.0.3-dev.20", "x" * length)])
                combined = candidate + "\nv1.0.3-dev.21 — Show cumulative changelog"
                if notes_fit("1.0.3-dev.20", candidate) and not notes_fit(
                        "1.0.3-dev.21", combined):
                    near_limit = candidate
                    break
            assert near_limit is not None
            write_json("dev/manifest.json", {
                "version": "1.0.3-dev.20", "provenance": {"source_sha": source20},
            })
            write_json("dev/changelog.json", {
                "version": "1.0.3-dev.20", "changelog": near_limit,
            })
            budget_ref = commit_pages("test: bounded dev history fixture")
            expect_build_error("dev", "1.0.3-dev.21", source21, budget_ref)

            fixture_git("switch", "main")
            # Several main commits can land between feed publications. Both changed sources must
            # appear in the real first-parent range; using only the target's parent silently drops
            # the skipped build's owner-facing note. Unclassified maintenance stays private.
            commit_file("fix: retain the first skipped firmware change", "dev22\n")
            commit_file("chore: internal skipped-build bookkeeping", "dev22-maintenance\n")
            skipped_source = commit_file("feat: retain the second skipped firmware change", "dev23\n")
            skipped = build("dev", "1.0.3-dev.23", skipped_source, pages21)
            assert skipped == {
                "version": "1.0.3-dev.23",
                "changelog": continued["changelog"] +
                             "\nv1.0.3-dev.23 — Retain the second skipped firmware change" +
                             "\nv1.0.3-dev.23 — Retain the first skipped firmware change",
            }
            assert "bookkeeping" not in skipped["changelog"]
            release_source = commit_file("chore(release): publish 1.0.3", "release-1.0.3\n")
            next_source = commit_file("feat: begin next development core", "dev-1.0.4\n")
            source20_tree = fixture_git("rev-parse", f"{source20}^{{tree}}")
            unrelated_release_source = fixture_git(
                "commit-tree", source20_tree, "-m", "unrelated release source",
            )

            # The old 1.0.2 root manifest cannot justify forgetting 1.0.3-dev history.
            expect_build_error("dev", "1.0.4-dev.1", next_source, pages20)

            fixture_git("switch", "pages")
            write_json("dev/manifest.json", {
                "version": "1.0.3-dev.20", "provenance": {"source_sha": source20},
            })
            write_json("dev/changelog.json", {
                "version": "1.0.3-dev.20", "changelog": dev20_history,
            })
            write_json("manifest.json", {
                "version": "1.0.3",
                "provenance": {"source_sha": unrelated_release_source},
            })
            unrelated_baseline_ref = commit_pages("test: unrelated release baseline fixture")
            expect_build_error("dev", "1.0.4-dev.1", next_source, unrelated_baseline_ref)

            write_json("dev/manifest.json", {
                "version": "1.0.3-dev.21", "provenance": {"source_sha": source21},
            })
            write_json("dev/changelog.json", continued)
            write_json("manifest.json", {
                "version": "1.0.3", "provenance": {"source_sha": release_source},
            })
            release_baseline_ref = commit_pages("test: published release baseline fixture")
            reset = build("dev", "1.0.4-dev.1", next_source, release_baseline_ref)
            assert reset == {
                "version": "1.0.4-dev.1",
                "changelog": "v1.0.4-dev.1 — Begin next development core",
            }

            # Full sequence Dev -> Minor -> next Dev and Dev -> Major -> next Dev (with
            # scripts/next-version.sh) must align on the same transition rule.
            fixture_git("switch", "main")
            fixture_git("tag", "v1.0.3", release_source)
            Path("version.txt").write_text("1.0.0\n", encoding="utf-8")
            fixture_git("add", "version.txt")
            fixture_git("commit", "-m", "chore: seed version floor")
            dev_104_source = commit_file("fix: tighten flow handling", "dev-1.0.4-work\n")
            next_version_script = Path(__file__).resolve().with_name("next-version.sh")
            # Run next-version.sh from a copied scripts/ path inside the fixture repo so repo_root
            # resolves to the isolated fixture instead of the workspace checkout.
            fixture_scripts = Path(temporary) / "scripts"
            fixture_scripts.mkdir(exist_ok=True)
            fixture_nv = fixture_scripts / "next-version.sh"
            fixture_nv.write_text(next_version_script.read_text(encoding="utf-8"), encoding="utf-8")
            fixture_nv.chmod(0o755)
            def fixture_next_version(*nv_args: str) -> str:
                return subprocess.run(
                    [str(fixture_nv), *nv_args], check=True, capture_output=True, text=True,
                ).stdout.strip()

            dev_104_ver = fixture_next_version("--dev")
            assert dev_104_ver.startswith("1.0.4-dev.")
            dev_104_doc = build("dev", dev_104_ver, dev_104_source, release_baseline_ref)

            # Cut a MINOR release (1.1.0) above 1.0.4-dev.N, then build the next dev (1.1.1-dev.1).
            minor_ver = fixture_next_version("minor")
            assert minor_ver == "1.1.0"
            minor_source = commit_file("feat: minor release milestone", "minor-1.1.0\n")
            fixture_git("tag", f"v{minor_ver}", minor_source)
            minor_doc = build("release", minor_ver, minor_source, release_baseline_ref)
            assert "Minor release milestone" in minor_doc["changelog"]

            fixture_git("switch", "pages")
            write_json("dev/manifest.json", {
                "version": dev_104_ver, "provenance": {"source_sha": dev_104_source},
            })
            write_json("dev/changelog.json", dev_104_doc)
            write_json("manifest.json", {
                "version": minor_ver, "provenance": {"source_sha": minor_source},
            })
            write_json("changelog.json", minor_doc)
            minor_pages_ref = commit_pages("test: publish minor 1.1.0 after 1.0.4-dev")

            fixture_git("switch", "main")
            after_minor_source = commit_file("fix: follow-up after minor release", "dev-1.1.1\n")
            after_minor_ver = fixture_next_version("--dev")
            assert after_minor_ver == "1.1.1-dev.1"
            # Must reject a target core not strictly above the published 1.1.0 release.
            expect_build_error("dev", "1.1.0-dev.1", after_minor_source, minor_pages_ref)
            after_minor_doc = build("dev", after_minor_ver, after_minor_source, minor_pages_ref)
            assert after_minor_doc == {
                "version": "1.1.1-dev.1",
                "changelog": "v1.1.1-dev.1 — Follow-up after minor release",
            }

            # Cut a MAJOR release (2.0.0) above 1.1.1-dev.1, then build the next dev (2.0.1-dev.1).
            major_ver = fixture_next_version("major")
            assert major_ver == "2.0.0"
            major_source = commit_file("feat: major release milestone", "major-2.0.0\n")
            fixture_git("tag", f"v{major_ver}", major_source)
            major_doc = build("release", major_ver, major_source, minor_pages_ref)
            assert "Major release milestone" in major_doc["changelog"]

            fixture_git("switch", "pages")
            write_json("dev/manifest.json", {
                "version": after_minor_ver, "provenance": {"source_sha": after_minor_source},
            })
            write_json("dev/changelog.json", after_minor_doc)
            write_json("manifest.json", {
                "version": major_ver, "provenance": {"source_sha": major_source},
            })
            write_json("changelog.json", major_doc)
            major_pages_ref = commit_pages("test: publish major 2.0.0 after 1.1.1-dev.1")

            fixture_git("switch", "main")
            after_major_source = commit_file("fix: follow-up after major release", "dev-2.0.1\n")
            after_major_ver = fixture_next_version("--dev")
            assert after_major_ver == "2.0.1-dev.1"
            after_major_doc = build("dev", after_major_ver, after_major_source, major_pages_ref)
            assert after_major_doc == {
                "version": "2.0.1-dev.1",
                "changelog": "v2.0.1-dev.1 — Follow-up after major release",
            }
        finally:
            os.chdir(original_cwd)

    print("OTA changelog generator: normalization, build, provenance, release-reset and "
          "byte-budget checks passed")


def validate_document(path: Path, version: str) -> None:
    raw = path.read_bytes()
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise ChangelogError("document exceeds firmware fetch budget")
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ChangelogError(f"document is not valid UTF-8 JSON: {exc}") from exc
    if not isinstance(value, dict) or value.get("version") != version:
        raise ChangelogError("document version does not match the built firmware")
    text = value.get("changelog")
    if not isinstance(text, str) or not text or len(text.encode("utf-8")) > MAX_CHANGELOG_BYTES:
        raise ChangelogError("document has no bounded changelog string")
    if any(ord(char) < 0x20 and char not in "\n\t" for char in text):
        raise ChangelogError("changelog contains unsupported control characters")
    if STRICT_DEV_VERSION.fullmatch(version) and text.startswith("v"):
        entries = parse_dev_history(text)
        if not entries or entries[-1][0] != version:
            raise ChangelogError("development history does not end at the built firmware")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--channel", choices=("release", "dev"))
    parser.add_argument("--version")
    parser.add_argument("--source-sha")
    parser.add_argument("--published-ref", default="FETCH_HEAD")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--validate", type=Path)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return 0
    if args.validate:
        if not args.version or not STRICT_VERSION.fullmatch(args.version):
            parser.error("--validate requires a compact --version")
        try:
            validate_document(args.validate, args.version)
        except (ChangelogError, OSError) as exc:
            print(f"generate-ota-changelog: {exc}", file=sys.stderr)
            return 1
        print(f"validated OTA changelog for {args.version}: {args.validate}")
        return 0
    if not all((args.channel, args.version, args.source_sha, args.output)):
        parser.error("--channel, --version, --source-sha and --output are required")
    if not STRICT_VERSION.fullmatch(args.version):
        parser.error("--version must be a compact firmware version")
    if not STRICT_SHA.fullmatch(args.source_sha):
        parser.error("--source-sha must be a lowercase 40-character Git SHA")
    try:
        document = build(args.channel, args.version, args.source_sha, args.published_ref)
    except ChangelogError as exc:
        print(f"generate-ota-changelog: {exc}", file=sys.stderr)
        return 1
    payload = json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n"
    if len(payload.encode("utf-8")) > MAX_DOCUMENT_BYTES:
        print("generate-ota-changelog: document exceeds firmware fetch budget", file=sys.stderr)
        return 1
    args.output.write_text(payload, encoding="utf-8")
    print(f"generated {args.channel} changelog for {args.version}: "
          f"{len(document['changelog'].splitlines())} item(s), {len(payload.encode('utf-8'))} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
