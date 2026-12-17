#!/usr/bin/env python3
"""Canonical Antigravity agent configuration validator for daikin-altherma-esp32."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

EXPECTED_SKILLS = sorted([
    "absence-review",
    "add-logic-test",
    "deploy-prod",
    "device-triage",
    "diagnostic-evidence-review",
    "domain-review",
    "flash-esp32",
    "ota",
    "pr-hygiene-review",
    "project-review",
    "renovate-review",
    "schematic-review",
    "skill-audit",
    "ui-gif",
    "ui-use-case-review",
])

EXPECTED_REVIEWERS = {
    "doc_drift_checker.md",
    "heap_safety_reviewer.md",
    "x10a_decode_reviewer.md",
}

REVIEWED_GH_WRAPPER_SHA256 = "dfc430f5848ca8788e72fc4f696ea069984abea20bba08c62987d26425323e8b"

SAFETY_INVARIANTS: list[tuple[str, str]] = [
    ("esp32s3-target", r"\besp32s3\b"),
    ("pinned-docker-build-path", r"scripts/idf-docker\.sh"),
    ("signed-flash-gate", r"scripts/require-signed\.sh"),
    ("secure-boot-v2", r"Secure Boot v2"),
    ("nvs-offset", r"0x9000"),
    ("homehub-read-only", r"(?:read[- ]only[\s\S]{0,120}HomeHub|HomeHub[\s\S]{0,120}read[- ]only)"),
    ("host-testable-logic", r"main/logic/[\s\S]{0,160}test/test_logic\.cpp"),
    ("generated-tables-not-hand-edited", r"(?:generated[\s\S]{0,180}(?:never|do not)\s+hand-edit|(?:never|do not)\s+hand-edit[\s\S]{0,180}generated)"),
    ("contiguous-heap-budget", r"largest\s+(?:\*\*)?contiguous"),
    ("host-test-entrypoint", r"scripts/run-mock-tests\.sh"),
    ("project-review-gate", r"project-review"),
    ("domain-review-gate", r"domain-review"),
    ("heap-safety-review-gate", r"heap-safety-review"),
    ("production-ota-promotion-gate", r"scripts/production-ota-gate\.py"),
    ("read-only-authorization-boundary", r"Treat requests to inspect[\s\S]{0,180}read-only"),
]

GIT_ROOT = "$(git rev-parse --show-toplevel)"
HOOK_CMD = f'"{GIT_ROOT}/scripts/agent-python.sh" "{GIT_ROOT}/tools/agent-hooks/agent_hook.py"'
PRE_TOOL_MATCHER = r"^(?:run_command|read_file|edit_file|write_file|view_file|replace_file_content|multi_replace_file_content|write_to_file)$"
PR_GATES_MATCHER = r"^(?:run_command|call_mcp_tool)$"
FORMAT_MATCHER = r"^(?:edit_file|write_file|replace_file_content|multi_replace_file_content|write_to_file)$"
PRE_GUARDS_FALLBACK = """printf '%s\\n' '{"decision":"deny","reason":"daikin-altherma-esp32 pre-tool-guards hook failed to run"}'"""
PR_GATES_CMD = (
    f'out=$({HOOK_CMD} pr-gates); rc=$?; '
    'if [ -n "$out" ]; then printf \'%s\\n\' "$out"; '
    'elif [ "$rc" -ne 0 ]; then '
    """printf '%s\\n' '{"decision":"deny","reason":"daikin-altherma-esp32 pr-gates hook failed to run"}'; """
    'fi; exit "$rc"'
)


class ConfigError(Exception):
    def __init__(self, message: str, code: int = 1) -> None:
        super().__init__(message)
        self.code = code


def positive_int(value: str, label: str) -> int:
    if not re.fullmatch(r"[1-9][0-9]*", value):
        raise ConfigError(f"{label} must be a positive integer", 2)
    return int(value)


def regular_file(root: Path, relative: str, label: str) -> os.stat_result:
    cur = root
    for part in relative.split("/"):
        cur = cur / part
        try:
            info = cur.lstat()
        except OSError:
            raise ConfigError(f"{label} is missing: {relative}")
        if stat.S_ISLNK(info.st_mode):
            raise ConfigError(f"{label} must not traverse symlink: {relative}")
    if not stat.S_ISREG(info.st_mode):
        raise ConfigError(f"{label} is not a regular file: {relative}")
    return info


def parse_frontmatter(path: Path, relative: str) -> tuple[dict[str, str], str]:
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise ConfigError(f"cannot read {relative}: {exc}", 2)
    lines = text.splitlines()
    if not lines or lines[0] != "---":
        raise ConfigError(f"{relative} must start with YAML frontmatter '---'")
    try:
        end = lines.index("---", 1)
    except ValueError:
        raise ConfigError(f"{relative} has unterminated YAML frontmatter")
    values: dict[str, str] = {}
    for line in lines[1:end]:
        if not line.strip():
            continue
        m = re.match(r"^([A-Za-z0-9_-]+):\s*(.+)$", line)
        if not m:
            raise ConfigError(f"{relative} has invalid YAML frontmatter line: {line}")
        k, v = m.group(1), m.group(2).strip()
        if k in values:
            raise ConfigError(f"{relative} duplicates frontmatter key: {k}")
        values[k] = v
    body = "\n".join(lines[end + 1 :]).strip()
    if not body:
        raise ConfigError(f"{relative} has an empty body")
    return values, body


def unquote(raw: str, relative: str) -> str:
    if raw.startswith('"'):
        try:
            val = json.loads(raw)
            if isinstance(val, str):
                return val
        except json.JSONDecodeError:
            raise ConfigError(f"{relative} has invalid quoted scalar: {raw}")
    return raw


def check_hooks(root: Path) -> None:
    regular_file(root, ".agents/hooks.json", "hooks config")
    try:
        doc = json.loads((root / ".agents/hooks.json").read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ConfigError(f".agents/hooks.json is invalid JSON: {exc}", 2)
    if not isinstance(doc, dict) or set(doc) != {"safety-guards"} or not isinstance(doc["safety-guards"], dict):
        raise ConfigError(".agents/hooks.json must contain only a safety-guards object")
    guards = doc["safety-guards"]
    if set(guards) != {"PreToolUse", "PostToolUse", "Stop"}:
        raise ConfigError(".agents/hooks.json event set drifted")

    def verify_group(group: object, matcher: str, cmd: str, timeout: int) -> None:
        if not isinstance(group, dict) or set(group) != {"matcher", "hooks"} or group.get("matcher") != matcher:
            raise ConfigError(f"hook group drifted for matcher {matcher!r}")
        hooks = group["hooks"]
        if not isinstance(hooks, list) or len(hooks) != 1 or not isinstance(hooks[0], dict):
            raise ConfigError(f"hook group {matcher!r} must have exactly one command hook")
        hk = hooks[0]
        if not set(hk).issuperset({"type", "command", "timeout"}) or not set(hk).issubset({"type", "command", "timeout", "statusMessage"}):
            raise ConfigError(f"hook command keys drifted for matcher {matcher!r}")
        if hk.get("type") != "command" or hk.get("command") != cmd or hk.get("timeout") != timeout:
            raise ConfigError(f"hook command or timeout drifted for matcher {matcher!r}")

    pre, post, stop = guards["PreToolUse"], guards["PostToolUse"], guards["Stop"]
    if not (isinstance(pre, list) and len(pre) == 2 and isinstance(post, list) and len(post) == 1 and isinstance(stop, list) and len(stop) == 1):
        raise ConfigError("canonical hook dispatch count drifted")
    verify_group(pre[0], PRE_TOOL_MATCHER, f"{HOOK_CMD} pre-tool-guards || {PRE_GUARDS_FALLBACK}", 10)
    verify_group(pre[1], PR_GATES_MATCHER, PR_GATES_CMD, 600)
    verify_group(post[0], FORMAT_MATCHER, f"{HOOK_CMD} format", 30)
    shk = stop[0]
    if (
        not isinstance(shk, dict)
        or not set(shk).issuperset({"type", "command", "timeout"})
        or not set(shk).issubset({"type", "command", "timeout", "statusMessage"})
        or shk.get("type") != "command"
        or shk.get("command") != f"{HOOK_CMD} stop-logic-tests"
        or shk.get("timeout") != 600
    ):
        raise ConfigError("Stop hook definition drifted")


def check_reviewers(root: Path) -> None:
    agents_dir = root / ".agents/agents"
    if not agents_dir.is_dir() or agents_dir.is_symlink():
        raise ConfigError(".agents/agents must be a real directory")
    entries = sorted(p for p in agents_dir.iterdir() if p.is_file() or p.is_symlink())
    if {p.name for p in entries} != EXPECTED_REVIEWERS:
        raise ConfigError(".agents/agents must contain exactly the three project reviewers")
    required_keys = {"name", "description", "mainAgent", "subagent", "commandExecutionPolicy", "inheritMcp", "tools"}
    for path in entries:
        rel = path.relative_to(root).as_posix()
        if path.is_symlink():
            raise ConfigError(f"{rel} must not be a symlink")
        fm, _ = parse_frontmatter(path, rel)
        if "model" in fm:
            raise ConfigError(f"{rel} must not pin a model")
        if set(fm) != required_keys:
            raise ConfigError(f"{rel} frontmatter keys drifted")
        if unquote(fm["name"], rel) != path.stem:
            raise ConfigError(f"{rel} name must match {path.stem}")
        if fm["mainAgent"] != "false" or fm["subagent"] != "true":
            raise ConfigError(f"{rel} must declare mainAgent: false and subagent: true")
        if unquote(fm["commandExecutionPolicy"], rel) != "off":
            raise ConfigError(f"{rel} commandExecutionPolicy must be off")
        if fm["inheritMcp"] != "false" or fm["tools"] != "[read_file]":
            raise ConfigError(f"{rel} must remain read-only with inheritMcp: false and tools: [read_file]")
        if not unquote(fm["description"], rel).strip():
            raise ConfigError(f"{rel} needs a non-empty description")


def check_skills(root: Path) -> None:
    skills_dir = root / ".agents/skills"
    if not skills_dir.is_dir() or skills_dir.is_symlink():
        raise ConfigError(".agents/skills must be a real directory")
    entries = list(skills_dir.iterdir())
    if any(p.is_symlink() for p in entries):
        raise ConfigError(".agents/skills forbids symlinks")
    actual = sorted(p.name for p in entries if p.is_dir())
    if actual != EXPECTED_SKILLS:
        raise ConfigError(f"canonical skill set drifted (expected {len(EXPECTED_SKILLS)}, got {len(actual)})")
    for name in EXPECTED_SKILLS:
        rel = f".agents/skills/{name}/SKILL.md"
        regular_file(root, rel, f"skill {name}")
        fm, _ = parse_frontmatter(root / rel, rel)
        if set(fm) != {"name", "description"}:
            raise ConfigError(f"{rel} frontmatter keys must be exactly name and description")
        if fm["name"] != name or not fm["description"].strip():
            raise ConfigError(f"{rel} has mismatched name or empty description")


def check_instructions(root: Path, canonical_budget: int, effective_budget: int) -> int:
    info = regular_file(root, "AGENTS.md", "canonical instructions")
    if info.st_size > canonical_budget:
        raise ConfigError(f"AGENTS.md is {info.st_size} bytes, over {canonical_budget}-byte budget")
    globs = ["AGENTS.md", "**/AGENTS.md", "AGENTS.override.md", "**/AGENTS.override.md"]
    found: set[str] = set()
    for extra in (["--cached", "--others", "--exclude-standard"], ["--others", "--ignored", "--exclude-standard"]):
        proc = subprocess.run(
            ["git", "-c", "core.fsmonitor=false", "-C", str(root), "ls-files", *extra, "-z", "--", *globs],
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            raise ConfigError("git ls-files could not enumerate instruction files", 2)
        found.update(p for p in proc.stdout.split("\0") if p)
    overrides = sorted(p for p in found if Path(p).name == "AGENTS.override.md")
    if overrides:
        raise ConfigError(f"AGENTS.override.md is forbidden: {', '.join(overrides)}")
    agent_files = sorted(p for p in found if Path(p).name == "AGENTS.md")
    for rel in agent_files:
        directory = str(Path(rel).parent)
        chain = [
            cand for cand in agent_files
            if str(Path(cand).parent) == "." or directory == str(Path(cand).parent) or directory.startswith(f"{Path(cand).parent}/")
        ]
        total = sum(regular_file(root, c, "scoped instructions").st_size for c in chain) + max(0, len(chain) - 1) * 2
        if total > effective_budget:
            raise ConfigError(f"effective instruction chain {directory} is {total} bytes, over {effective_budget}")
    text = (root / "AGENTS.md").read_text(encoding="utf-8")
    for inv_id, pattern in SAFETY_INVARIANTS:
        if not re.search(pattern, text, re.IGNORECASE | re.MULTILINE):
            raise ConfigError(f"safety invariant {inv_id} is missing from AGENTS.md")
    return info.st_size


def check_gh_wrapper(root: Path) -> None:
    info = regular_file(root, "scripts/gh-with-git-credentials.sh", "GitHub credential wrapper")
    if (info.st_mode & 0o111) == 0:
        raise ConfigError("scripts/gh-with-git-credentials.sh must be executable")
    digest = hashlib.sha256((root / "scripts/gh-with-git-credentials.sh").read_bytes()).hexdigest()
    if digest != REVIEWED_GH_WRAPPER_SHA256:
        raise ConfigError("scripts/gh-with-git-credentials.sh SHA-256 drifted from reviewed digest")


def check_repo(root: Path, *, canonical_budget: int = 24576, effective_budget: int = 32768) -> int:
    if effective_budget > 32768:
        raise ConfigError("effective instruction budget must not exceed 32768 bytes", 2)
    check_reviewers(root)
    check_hooks(root)
    check_skills(root)
    check_gh_wrapper(root)
    return check_instructions(root, canonical_budget, effective_budget)


def run_self_test(repo_root: Path) -> int:
    # 1. Live repo must pass.
    size = check_repo(repo_root)
    assert size > 0

    # 2. Negative mutation tests inside an isolated git fixture.
    with tempfile.TemporaryDirectory(prefix="daikin-agent-config-") as td:
        fix = Path(td)
        subprocess.run(["git", "init", "-q", str(fix)], check=True)
        shutil.copytree(repo_root / ".agents", fix / ".agents")
        (fix / "scripts").mkdir()
        shutil.copy2(repo_root / "scripts/gh-with-git-credentials.sh", fix / "scripts/gh-with-git-credentials.sh")
        shutil.copy2(repo_root / "AGENTS.md", fix / "AGENTS.md")
        subprocess.run(["git", "-C", str(fix), "add", "-A"], check=True)
        check_repo(fix)

        def expect_fail(mutator, label: str) -> None:
            mutator()
            try:
                check_repo(fix)
            except ConfigError:
                return
            raise AssertionError(f"expected ConfigError for: {label}")

        orig_agents = (fix / "AGENTS.md").read_text(encoding="utf-8")
        expect_fail(lambda: (fix / "AGENTS.md").write_text(orig_agents.replace("0x9000", "0x8000"), encoding="utf-8"), "missing invariant")
        expect_fail(lambda: (fix / "AGENTS.md").write_text(orig_agents + "\n" + ("x" * 25000), encoding="utf-8"), "over budget")
        (fix / "AGENTS.md").write_text(orig_agents, encoding="utf-8")

        override = fix / "AGENTS.override.md"
        expect_fail(lambda: override.write_text("override\n", encoding="utf-8"), "AGENTS.override.md")
        override.unlink()

        rev = fix / ".agents/agents/heap_safety_reviewer.md"
        orig_rev = rev.read_text(encoding="utf-8")
        expect_fail(lambda: rev.write_text(orig_rev.replace("tools: [read_file]", "tools: [edit_file]"), encoding="utf-8"), "writable reviewer")
        rev.write_text(orig_rev, encoding="utf-8")

        hooks = fix / ".agents/hooks.json"
        orig_hooks = hooks.read_text(encoding="utf-8")
        expect_fail(lambda: hooks.write_text('{"safety-guards":{}}', encoding="utf-8"), "drifted hooks.json")
        hooks.write_text(orig_hooks, encoding="utf-8")

        wrapper = fix / "scripts/gh-with-git-credentials.sh"
        orig_wrapper = wrapper.read_bytes()
        expect_fail(lambda: wrapper.write_bytes(orig_wrapper + b"\n# tampered\n"), "modified gh wrapper")
        wrapper.write_bytes(orig_wrapper)

        # 3. Verify run-agentic-setup-audit.sh ignores foreign AGENT_CONFIG_ROOT.
        env = {**os.environ, "AGENT_CONFIG_ROOT": str(fix), "AGENT_INSTRUCTIONS_BUDGET_BYTES": "999999"}
        (fix / "AGENTS.md").write_text("broken\n", encoding="utf-8")
        res = subprocess.run([str(repo_root / "scripts/run-agentic-setup-audit.sh")], capture_output=True, text=True, env=env)
        assert res.returncode == 0, f"setup audit should audit real repo, not foreign root: {res.stderr}"

    print(f"agent-config self-test: PASS ({len(EXPECTED_SKILLS)} skills, {len(EXPECTED_REVIEWERS)} reviewers, {len(SAFETY_INVARIANTS)} invariants, hooks, wrapper)")
    return 0


def main() -> int:
    repo_root = Path(os.environ.get("AGENT_CONFIG_ROOT") or Path(__file__).resolve().parents[2]).resolve()
    args = sys.argv[1:]
    if args == ["--self-test"]:
        return run_self_test(repo_root)
    if args:
        print(f"agent-config: unknown argument: {args[0]}", file=sys.stderr)
        return 2
    try:
        canonical_budget = positive_int(os.environ.get("AGENT_INSTRUCTIONS_BUDGET_BYTES", "24576"), "canonical instruction budget")
        effective_budget = positive_int(os.environ.get("AGENT_EFFECTIVE_INSTRUCTIONS_BUDGET_BYTES", "32768"), "effective instruction budget")
        size = check_repo(repo_root, canonical_budget=canonical_budget, effective_budget=effective_budget)
    except ConfigError as exc:
        print(f"agent-config: {exc}", file=sys.stderr)
        return exc.code
    print(f"agent-config: {len(EXPECTED_SKILLS)} skills, {len(EXPECTED_REVIEWERS)} read-only reviewers, hooks, gh wrapper, and {len(SAFETY_INVARIANTS)} AGENTS.md invariants clean ({size}/{canonical_budget} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
