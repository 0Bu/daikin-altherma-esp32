---
name: deploy-prod
description: Execute quality gates, merge the PR to main, verify the published dev artifact or explicitly requested stable Release, then run canonical bench delivery and production promotion with a fix-and-retry loop on findings. Use when the change is ready for production delivery.
---

# deploy-prod

## Authorization boundary

Treat inspect/review requests as read-only. A production-deploy request explicitly authorizes:
- `$flash-esp32` pre-merge bench testing (host signing + USB write) of the PR head (Step 0);
- deterministic gates, review skills, PR-record stamping, and CAS squash merge to `main`;
- watching `main` CI until dev publication (plus explicitly requested stable Release delivery, or Step 3a's automatic release-baseline handoff on cumulative dev-changelog overflow);
- canonical bench delivery (`bench`) then production promotion (`production`);
- Step 8 failure loop (fixes on PR branch, `agent/` fix/revert branches, commits, pushes, PRs, reviews, merges, `$flash-esp32` bench test per fix head, roll-forward) and cleanup of deployment-created artifacts.

Not authorized: touching unrelated devices, changing heat pump/live config, direct `/ota/update`, ad-hoc releases outside explicit request or Step 3a, force pushes, bypassing branch protection, `erase_flash`/NVS/partition-table changes, or skipping gates.

## Device roles & command form

- **Bench / Production:** private inventory (`~/.config/daikin-altherma-esp32/production-ota.json`); X10A optional on `bench`, required with live `/values` on `production`.
- Run `scripts/production-ota-gate.py` and signing commands directly, unchained, **on one line** (no newlines/continuations). Credential-wrapper commands take literal values only (no variables, `$(...)`, `--jq`, or `cd … &&`) from the session worktree.

## Steps

### 0. Precondition: exact head passed `$flash-esp32` pre-merge bench test

Reserve a dedicated clean session worktree through production acceptance (leaving shared/dirty checkouts intact; wait for any worktree handoff turn and run Step 2's `--self-test` before gates). Run `$flash-esp32` in pre-merge bench test mode whenever signed dev publication is possible—check [`tools/release/build-inputs.ere`](../../../tools/release/build-inputs.ere) against the last proven dev source. Record head, tree, and result in the PR body; require `HEAD^{tree}` to match the prospective merge tree (retest if `main` moves and for every Step 8 fix head).

### 1. Deterministic gates and PR records

Pre-push runs [local release checks](../../../docs/MAINTENANCE.md#local-release-checks) against refreshed `origin/main`. Post the emitted `daikin-local-release-checks` receipt as a PR comment (new comment on new head/base) and refresh the PR body. Derive required PR records from `tools/agent-hooks/require-pr-gates.sh` (`$project-review`, `$domain-review`, `$pr-hygiene-review`, plus conditional gates such as `$heap-safety-review` from independent `heap_safety_reviewer`), stamp bare `git rev-parse --short=12 HEAD`, and validate:

```bash
AGENT_PR_BODY_FILE=<absolute-body-file> AGENT_PR_HEAD_SHA=<40-hex-head> AGENT_CHANGED_FILES_FILE=<changed-files-list> ./scripts/run-agent-policy.sh
```

### 2. Merge the PR

Confirm clean worktree, `git rev-parse HEAD == headRefOid`, matching bench `HEAD^{tree}`, green `gates`/`build`, and `scripts/production-ota-gate.py --self-test`:

```bash
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr view <pr-number> --json headRefOid,state,mergeStateStatus
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr checks <pr-number>
scripts/production-ota-gate.py --self-test
```

Merge with literal 40-hex `headRefOid` (target: < 30 min merge-to-production):

```bash
scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT repos/0Bu/daikin-altherma-esp32/pulls/<pr-number>/merge -f sha=<full-40-hex-pr-head-sha> -f merge_method=squash
```

### 3. Watch CI dev build on main

When convenient and clean, fetch `origin/main` and fast-forward local `main` (`git fetch --prune origin`, then `git -C <main-worktree> pull --ff-only origin main` or `git fetch origin main:main`); detach the reserved worktree at `<merge-sha>` (`git switch --detach <merge-sha>`), verify `HEAD^{tree}` matches the receipt/bench tree, and watch `build.yml`:

```bash
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 run list --workflow build.yml --branch main --commit <merge-sha>
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 run watch <run-id> --exit-status
```

If build-relevance skips publication and succeeds, report merge and stop. Otherwise wait (bounded) for `https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json` `source_sha == <merge-sha>`, noting version and app SHA-256. On failure go to **Case A** (or **Step 3a** for cumulative-changelog overflow).

### 3a. Automatic release baseline on cumulative changelog overflow

Authorized without further approval; serialize with other sessions' bench/merge/dev gates:
1. Confirm `Generate public OTA changelog` failed solely due to cumulative dev history exceeding its text/document budget (reproduce against published feed; other failures remain Case A/B).
2. Bind release version to that dev history's numeric core (advancing feed; tag absent or on this exact source), leaving limits/history/floor intact, and dispatch:
   ```bash
   scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 workflow run build.yml --ref main -f release=true -f release_version=<X.Y.Z> -f expected_source_sha=<full-40-hex-validated-main-sha>
   ```
3. Verify run head SHA == validated source, watch to completion, and verify signed Release manifest/app, exact-source tag, and GitHub Release (stop on partial release).
4. Refresh tags/release feed, rerun failed jobs on the original main build, and require a green dev manifest bound to that source before Step 4.

### 3b. Explicitly requested stable Release delivery

Run Step 3a.3 with requested `X.Y.Z` and validated main source (matching runner `HEAD`), verify Release manifest/app/tag/GitHub Release, keep the same-source official dev artifact for the bench excursion, and substitute `https://0bu.github.io/daikin-altherma-esp32/manifest.json` + `X.Y.Z` in Steps 4–5 without changing saved channel ([Maintenance](../../../docs/MAINTENANCE.md#role-pinned-ota)).

### 4. Bench delivery gate

From the detached Step 3 worktree, read bench's version from `/status` (after `$flash-esp32` bench test, that local version) and run on one line:

```bash
scripts/production-ota-gate.py --manifest-url https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json --expected-source-sha <full-40-hex-merge-sha> --expected-version <target-version-dev.N> --expected-app-sha256 <full-64-hex-app-sha256> --expected-current-version <current-bench-version> --confirm-bench bench --install-bench
```

Binds artifact, sends at most one bench POST, verifies probation, and runs sustained pressure ([Maintenance](../../../docs/MAINTENANCE.md#ordinary-bench-delivery)). On failure, go to **Step 8, Case A**.

### 5. Production promotion gate and canary

Read production's version from `/status` and run on one line:

```bash
scripts/production-ota-gate.py --manifest-url https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json --expected-source-sha <full-40-hex-merge-sha> --expected-version <target-version-dev.N> --expected-app-sha256 <full-64-hex-app-sha256> --expected-current-version <current-production-version> --confirm-production production --execute
```

Executes bench opposite-feed round trip + sustained stress, at most one production POST, and read-only canary (`version`, `hp.connected == true`, non-empty `/values`, MQTT connected, `last_crash.fault == false`, healthy contiguous heap, disarmed rollback; see [Maintenance](../../../docs/MAINTENANCE.md#production-promotion)). Bench-staging failures go to **Case A**; post-production-write failures go to **Case B**.

### 6. Report success & 7. Cleanup

- Report version, ELF SHA, and installed feed separately from saved channel; summarize bench/production metrics (uptime, heap, MQTT, X10A), Step 8 PRs, and stage/total elapsed times.
- Delete deployment-created local branches after confirming remote branch cleanup (`git fetch --prune origin`); remove only disposable worktrees/temp files this deployment created (keep rollout/signing/diagnostic evidence and active session worktree).

### 7b. Self-analysis and rollout self-optimization

1. Compare post-rollout production `/status` and `/values` against baseline (`.sys.max_alloc >= 10000`, `.last_crash == null` or `.last_crash.fault == false`, no dropped metric count, active MQTT heartbeats, steady X10A cadence).
2. If Step 8 ran, confirm root cause, regression test, and clean tree (no debug code or relaxed timeouts).

### 8. Failure recovery loop

On any error/finding: fix, prove on bench, and restart from Step 0.

#### Case A: failure in Step 0, gates, CI, or bench

1. **Diagnose:** Inspect CI logs or bench `/status` + `/diag?verbose=1`; use `$device-triage` on `last_crash.fault`.
2. **Fix** with regression test + negative control: commit on PR branch before merge, or `agent/fix-<topic>` from `origin/main` after merge.
3. **Run `$flash-esp32` (pre-merge bench test mode)** at the fix head (matching `HEAD^{tree}`) until bench is green.
4. **Publish:** Stamp `$skill-audit` + `$pr-hygiene-review` on open PR body before pushing, push and open/update PR (`docs/MAINTENANCE.md#github-wrapper-commands`), complete remaining reviews (independent reviewer for high-risk changes), stamp exact head, and restart from **Step 0** (using bench's new local version as `--expected-current-version`).

#### Case B: failure on production after its write

Direct `/ota/update` (`downgrade=1` in `main/logic/version_cmp.hpp`) is blocked. Bootloader rollback restores the prior slot if probation failed; otherwise production keeps the faulty build until roll-forward lands. Read `/status` before the next Step 5:
1. **Diagnose** read-only (`/status`, `/diag?verbose=1`, `$device-triage` if `last_crash.fault`).
2. **Roll forward:** Fix if contained, else `git revert <merge-sha>` on a new `agent/` branch from `origin/main`.
3. **Deliver** via Case A steps 3–4 (`$flash-esp32` bench test, PR + reviews, Steps 0–5).
4. If production cannot take OTA (unreachable/boot-loop), stop and report—recovery requires physical USB access by the user.
