---
name: renovate-review
description: Review a Renovate dependency PR and merge only when the user explicitly requests it after validation. The two tracked firmware dependencies (esptool-js and espressif/esp-idf) are never auto-merged because a green build cannot prove hardware behavior. Use when a Renovate PR needs review or an explicitly authorized merge.
---

# renovate-review

## Authorization boundary

Treat review and audit work as read-only unless the user explicitly asks for a change. Do not edit
files, update GitHub state, merge, flash, deploy, clear evidence, or mutate a live system merely
because this skill activated. When a mutation is explicitly requested, keep it within that scope and
report analysis, changes, and verification separately.

Only the `renovatebot/github-action` dependency is configured for GitHub-native automerge, and CI
admits that path **without human review records** only for the exact runner-pin-line class below.
Other Action updates remain manual and retain ordinary records. The two firmware dependency PRs are
the point of this skill: a green build proves the firmware **compiles**, which is not the question
either bump raises.

[`.github/renovate.json`](../../../.github/renovate.json) says it plainly — a green build

> does NOT prove the X10A decode path still matches a real heat pump, that WiFi/MQTT behaviour
> survives an ESP-IDF bump, or that the browser installer still flashes (esptool-js, which the
> build never exercises).

So for these two, **"CI is green" is not a merge argument**. The evidence has to come from a board.

## 0. Step 0 — pin the baseline

Record `git rev-parse HEAD`, the intended comparison base, and `git status --short` before
auditing. For a PR, verify that the checkout matches the exact target PR head; refresh remote
refs with `git fetch origin` when needed and available. For an authorized local implementation,
include the intended tracked diff and untracked new files in the review and identify them in
the report; no commit, PR or equality with `origin/main` is required. Preserve unrelated user
changes. Stamp a merge pass only after the reviewed content matches the exact committed PR head.

## 1. Which kind of PR is this?

Read the diff — don't infer from the title:

```bash
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr diff <N> --name-only
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr checks <N>
```

| Changed | Dependency | What it needs |
|---|---|---|
| `docs/index.html` (import of `docs/vendor/esptool-js-*.bundle.js`) | `esptool-js` | §2 — vendor the bundle, then a real Web Serial flash |
| `.github/workflows/build.yml` (`esp_idf_version:`) | `espressif/esp-idf` | §3 — a real build + a running board |
| the Renovate runner pin in `.github/workflows/renovate.yaml` | `renovatebot/github-action` | protected-base CI attests the exact pin-line-only patch, then GitHub-native automerge may complete it without human records |
| other action pins | other GitHub Actions | ordinary human review records and an explicit manual merge |

The authority is `.github/renovate.json`, not this table: `matchManagers: ["github-actions"]` +
`matchDepNames: ["renovatebot/github-action"]` is the sole automerge rule (including semantic
runner upgrades, not only `digest` updates), while `matchDepNames` keeps the two firmware
dependencies manual.

Action updates receive no blanket bypass. Protected-base `pr-policy.yml` attests the automerge
exception only for a same-repository, one-Renovate-commit PR whose sole change is a like-for-like
fully pinned runner digest replacement (plus validated trailing version comment) in
`.github/workflows/renovate.yaml`. Missing/partial context, tags, renamed actions, mixed edits,
forks, extra commits, or identity mismatches fall back to ordinary human review (current PAT bot
identity is a bounded signal rather than cryptographic proof).

## 2. esptool-js — the browser installer

The installer imports an unmodified bundle vendored under `docs/vendor/`. Renovate renames only the
import in `docs/index.html`, so installer tests fail until the new version is vendored: download the
npm tarball, verify its `dist.integrity` SHA-512, copy `package/bundle.js` to
`docs/vendor/esptool-js-<new>.bundle.js` and `package/LICENSE` (with the same two-line integrity
header) to `docs/vendor/esptool-js-<new>.LICENSE`, delete the old pair, add the bundle SHA-256 to
`VENDORED_ESPTOOL_SHA256` in `test/web_installer.test.mjs`, and update references reported by the
test (footer link, `scripts/build-pages.sh`, `scripts/verify-published-artifacts.py`,
`THIRD_PARTY_NOTICES.md`).

Nothing automated tests the electrical flash path. The installer relies on `Transport`,
`ESPLoader.main()`, `detectFlashSize()`, `readFlash()`, `eraseFlash()`, sparse `writeFlash()`,
`reportProgress()`, `after("hard_reset")`, and shared-port reuse via `device`, `reader`, and
`baudrate`—especially fragile over native USB-Serial/JTAG.

### 2.1 Check the contract against the dependency's own source

Release notes are claims; diff the readable npm `lib/` source in a temporary directory outside the
repo (never delete/replace an existing workspace dir):

```bash
review_tmp="$(mktemp -d "${TMPDIR:-/tmp}/daikin-renovate-review.XXXXXX")"
for v in <old> <new>; do
  mkdir -p "$review_tmp/$v"
  curl -sSL "https://registry.npmjs.org/esptool-js/-/esptool-js-$v.tgz" \
    | tar xz -C "$review_tmp/$v"
done
diff -ru "$review_tmp/<old>/package/lib" "$review_tmp/<new>/package/lib"
```

Verify `Transport` (open/read/reset/close + stream-unlocked reuse via `connect()`, `reader`,
`device`), `ESPLoader.readFlash()` (256-byte steps), `ESPLoader.writeFlash()` (`Uint8Array`,
`flashSize`/`flashMode`/`flashFreq: "keep"`, `compress: true`, 3-arg progress), and
`ESPLoader.after("hard_reset")`. Run `node --test test/web_installer.test.mjs` (covers manifest
selection, weighted sparse progress, keep-data boundary, and mocked/fake-port lifecycle tests; it
does not exercise real hardware).

### 2.2 Pre-merge flash boundary (no substitute browser-flash plan)

PR CI is **compile-only** (ELF/size diagnostics only, no signing key, no PR preview installer, no
flashable artifact). Pre-merge USB flashing of the exact PR head requires an explicit user request
for `$deploy-test` (bench) or `$flash-esp32` (another named board), built locally and signed on the
host via a direct, unchained `espsecure sign-data` invocation (`AGENTS.md`). Do not fabricate a
one-part `ota_0` browser-flash shortcut (`otadata` may still select `ota_1`, and bootloader/partition
parts are part of the real installer). Report pre-merge browser hardware evidence as unavailable
(merge-blocking if required unless the user makes an explicit risk decision); post-merge
dev-channel flashing cannot be backdated into pre-merge review.

## 3. espressif/esp-idf — the toolchain

`scripts/idf-docker.sh` reads the version straight from `build.yml`, so the bumped PR builds against
the new image. The workflow pin and the component graph are two halves of one toolchain update.
Regenerating the lock edits the Renovate branch, so create a dedicated clean worktree and run the
following block there only after the user explicitly authorizes branch edits. Otherwise inspect the
existing diff and CI read-only and report a missing new-toolchain lock resolution as a blocker. Do
not delete or reuse an existing `build/` or `sdkconfig` owned by the user:

```bash
scripts/idf-docker.sh idf.py -B build-renovate update-dependencies
git diff -- dependencies.lock main/idf_component.yml
scripts/idf-docker.sh idf.py -B build-renovate build
scripts/run-mock-tests.sh && scripts/run-domain-audit.sh
```

If the user explicitly authorized branch edits, commit the regenerated `dependencies.lock` onto the
Renovate branch. Otherwise report the required lockfile update as a blocking finding and leave the
branch unchanged. `ci-build-all.sh` deliberately fails if configuration rewrites the lock, so an IDF
pin cannot merge with a graph resolved by the old toolchain. An `idf_component.yml` range update and
second resolution likewise require explicit branch-edit authorization.

That is a compile check. It says nothing about the behaviour the renovate.json note warns about
(mbedTLS, component moves, `esp-mqtt` / `esp_https_ota` TLS). On a **major** bump Renovate attaches a
migration-guide reminder to the PR body — follow it.

Hardware validation needs an explicit user request for the §2.2 workflow at the exact PR head:
[`deploy-test`](../deploy-test/SKILL.md) on the bench, or [`flash-esp32`](../flash-esp32/SKILL.md)
on another named board. Then use [`device-triage`](../device-triage/SKILL.md) to confirm WiFi, MQTT,
X10A and heap behavior. Without that request, or when it is unavailable, record the missing hardware
evidence; do not perform the flash as an implicit part of review.

## 4. Merging

The gates are unchanged by this being a bot's PR. **Derive which apply** from the canonical
[`tools/agent-hooks/require-pr-gates.sh`](../../../tools/agent-hooks/require-pr-gates.sh), never
from a copied list. The only supported merge command is the lease-bound path documented in
[`docs/AGENT_MIGRATION.md`](../../../docs/AGENT_MIGRATION.md):

```bash
scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT \
  repos/0Bu/daikin-altherma-esp32/pulls/<number>/merge \
  -f sha=<full-current-head-sha> -f merge_method=squash
```

For the CI-attested Renovate-runner pin-line-only class, platform automerge needs no human review records and a
local/manual merge must not be substituted. For every other Renovate PR, run each applicable skill.
Editing the PR body requires separate explicit authorization; when it is not granted, report the
completed exact-head reviews without mutating GitHub. When authorized, tick and SHA-stamp the
applicable boxes by appending to Renovate's body through the credential wrapper.
The final REST merge itself is allowed only when the user explicitly requested merge and every
required gate and decision is resolved. `main` stays linear and GPG-signed via GitHub's web-flow key.

When a PR-body edit was separately authorized, record the hardware result there so it survives the
squash. Otherwise return the result locally and state that GitHub was not mutated.

## 4b. Self-analysis and review audit

Before ticking, stamping, or merging:
1. **Scope and eligibility verification:** Verify whether this PR is truly eligible for the CI-attested automerge exception (exact Renovate runner pin-line in `renovate.yaml` only) or requires full manual review and hardware validation.
2. **Lockfile and dependency purity check:** For toolchain bumps, verify that `dependencies.lock` was regenerated cleanly without trailing edits or uncommitted files in `dist/`.
3. **Stamp integrity check:** Confirm that all applied review stamps use the bare short SHA (`git rev-parse --short=12 HEAD`) of the exact current Renovate commit.

## Notes
- **A red flag worth blocking on:** the bump needs a manifest change (a required new field, a dropped
  fallback). That is `ci-build-all.sh`'s heredoc, i.e. firmware-adjacent — treat it as a real change,
  not a version bump, and re-run the full gates on it.
- Renovate's body carries a rebase checkbox; leave it alone, and expect Renovate to rewrite the body
  if it rebases (your stamps go with it — re-stamp after any new head commit).
- Clean up after testing: remove temporary build directories (for example `build-renovate/`) and any
  generated `dist/` or `_site/` outputs even though `/dist/` and `/_site/` are listed in `.gitignore`.
- Record whether the validation board was connected to a live X10A source. All-timeout readings on an
  unconnected board may be expected, but they do not prove X10A compatibility.
