---
name: deploy-prod
description: Execute quality gates, merge the PR to main, verify the published dev artifact or explicitly requested stable Release, then run canonical bench delivery and production promotion with a fix-and-retry loop on findings. Use when the change is ready for production delivery.
---

# deploy-prod

## Authorization boundary

Treat inspect/review requests as read-only. A production-deploy request (or equivalent) authorizes:
- `$deploy-test` pre-merge bench testing (host signing + USB write) of the PR head (Step 0);
- deterministic gates, review skills, PR-record stamping, and CAS squash merge to `main`;
- watching `main` CI until the dev feed publishes (plus explicitly requested stable Release delivery,
  or Step 3a's automatic release-baseline handoff when cumulative dev changelog exceeds capacity);
- canonical bench delivery (`bench` role) then canonical promotion (`production` role);
- Step 8 failure loop (fixes on PR branch, fix/revert branches, commits, pushes, PRs, reviews,
  merges, `$deploy-test` on every fix head, roll-forward) and cleanup of deployment-created artifacts.

It does **not** authorize: touching unrelated devices, changing heat pump parameters or live device
config, direct `/ota/update` writes, ad-hoc releases outside explicit request or Step 3a, force
pushes, bypassing branch protection, `erase_flash`/NVS/partition-table changes, or skipping gates.

## Device roles

- **Bench**: private inventory `bench` (`~/.config/daikin-altherma-esp32/production-ota.json`). First
  target; X10A optional.
- **Production**: private inventory `production`. Live plant; promotion requires live X10A and valid `/values`.

## Command form

Run every `scripts/production-ota-gate.py` and signing command directly, unchained, **on one line**
(hooks reject newlines/continuations). Credential-wrapper commands take literal values only (no shell
variables, `$(...)`, or `--jq`) and run from the session worktree (never `cd … &&`).

## Steps

### 0. Precondition: the exact head passed `$deploy-test`

Reserve a dedicated clean session worktree through production acceptance (leaving shared/dirty
checkouts intact; in Codex Desktop, wait for the worktree handoff turn and run Step 2's `--self-test`
before gates). Run `$deploy-test` whenever signed dev publication is possible—check
[`tools/release/build-inputs.ere`](../../../tools/release/build-inputs.ere) against the last proven
dev source. Record head, tree, and result in the PR body; require `HEAD^{tree}` to match the
prospective merge tree (retest if `main` moves, and repeat for every Step 8 fix head).

### 1. Deterministic gates and PR records

Before pushing, the native pre-push hook runs [local release checks](../../../docs/MAINTENANCE.md#local-release-checks)
against refreshed `origin/main` (runtime, host audits, Docker firmware build across three checkouts,
then Chromium/WebKit for UI changes). Post the exact emitted receipt as a PR comment (new comment on
new head/base) and update the PR body to refresh policy.

Derive required PR records from `tools/agent-hooks/require-pr-gates.sh` (`$project-review`,
`$domain-review`, `$pr-hygiene-review` on every ordinary merge; `$heap-safety-review` from
independent `heap_safety_reviewer`). Tick/stamp only completed reviews at the exact PR head
(`git rev-parse --short=12 HEAD`), then validate locally:

```bash
AGENT_PR_BODY_FILE=<absolute-body-file> AGENT_PR_HEAD_SHA=<40-hex-head> AGENT_CHANGED_FILES_FILE=<changed-files-list> ./scripts/run-agent-policy.sh
```

### 2. Merge the PR

Check PR head and green `gates`/`build` checks:

```bash
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr view <pr-number> --json headRefOid,state,mergeStateStatus
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr checks <pr-number>
```

Wait via `AGENTS.md`'s bounded watcher. Confirm clean worktree (`git status --porcelain` empty),
`git rev-parse HEAD == headRefOid`, matching bench `HEAD^{tree}`, sufficient disk space, and pass:

```bash
scripts/production-ota-gate.py --self-test
```

Merge with literal 40-hex `headRefOid` (target: < 30 min merge-to-production):

```bash
scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT repos/0Bu/daikin-altherma-esp32/pulls/<pr-number>/merge -f sha=<full-40-hex-pr-head-sha> -f merge_method=squash
```

### 3. Watch the CI dev build on main

Fetch and detach the reserved worktree onto the merge commit (`git fetch --no-tags origin <merge-sha>`
and `git switch --detach <merge-sha>`), verify `HEAD^{tree}` matches the receipt/bench tree, and watch
`build.yml`:

```bash
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 run list --workflow build.yml --branch main --commit <merge-sha>
scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 run watch <run-id> --exit-status
```

If build-relevance skips publication and succeeds, report merge and stop. Otherwise poll
`https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json` (bounded wait for Pages lag) until
`source_sha == <merge-sha>`, noting version and app SHA-256. On publication failure or stale
manifest, use **Case A** (or **Step 3a** for cumulative-changelog capacity failure).

### 3a. Automatic release baseline when the cumulative changelog is full

Already authorized—do not ask for release approval; serialize with other sessions' bench/merge/dev
gates:
1. Verify `Generate public OTA changelog` failed solely because cumulative dev history exceeds the
   legacy text/document budget (reproduce against published feed; other failures stay Case A/B).
2. Bind release version to that dev history's numeric core (advancing feed; existing tag absent or on
   this exact source), leaving byte limits, history, and version floor intact.
3. Dispatch the `main` release workflow with literal values:

   ```bash
   scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 workflow run build.yml --ref main -f release=true -f release_version=<X.Y.Z> -f expected_source_sha=<full-40-hex-validated-main-sha>
   ```

   Confirm run head SHA == validated source, watch to completion, and verify signed Release
   manifest/app, exact-source tag, and GitHub Release (stop on partial release; diagnose retained
   evidence before resuming).
4. Refresh tags/release feed and rerun the failed jobs on the original main build so the next dev
   core builds from the new release baseline; require green dev manifest bound to that same source
   before Step 4 (revalidate if `main` moved).

### 3b. Explicitly requested stable Release delivery

Run Step 3a.3's literal `workflow run` with requested `X.Y.Z` and validated main source (matching
the clean gate runner's `HEAD`; changes to this gate require a new Release after merge). Verify the
signed Release manifest/app, tag, and GitHub Release; keep the existing same-source/same-core dev
artifact for the opposite-feed bench excursion (do not dispatch a next-core dev build). For Steps 4–5,
substitute `https://0bu.github.io/daikin-altherma-esp32/manifest.json` and `X.Y.Z` without changing
saved channel; see [Maintenance](../../../docs/MAINTENANCE.md#role-pinned-ota).

### 4. Bench delivery gate

From the detached Step 3 worktree, read bench's current version from `/status` (after `$deploy-test`,
that local version) and run on one line:

```bash
scripts/production-ota-gate.py --manifest-url https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json --expected-source-sha <full-40-hex-merge-sha> --expected-version <target-version-dev.N> --expected-app-sha256 <full-64-hex-app-sha256> --expected-current-version <current-bench-version> --confirm-bench bench --install-bench
```

Binds exact artifact, sends at most one bench POST, verifies rollback probation, and runs sustained
pressure. On failure, go to **Step 8, Case A** (never proceed to production).

### 5. Production promotion gate and canary

Read production's current version from `/status` and run on one line:

```bash
scripts/production-ota-gate.py --manifest-url https://0bu.github.io/daikin-altherma-esp32/dev/manifest.json --expected-source-sha <full-40-hex-merge-sha> --expected-version <target-version-dev.N> --expected-app-sha256 <full-64-hex-app-sha256> --expected-current-version <current-production-version> --confirm-production production --execute
```

Proves opposite-feed download on bench under HTTP pressure, restores target + sustained stress, sends
at most one production POST, and checks the read-only canary (`version`, `hp.connected == true`,
non-empty `/values`, MQTT connected, `last_crash.fault == false`, healthy contiguous heap, disarmed
rollback). Failure during bench staging is **Case A**; failure after production write is **Case B**.

### 6. Report success

Report version string, ELF SHA, and installed feed separately from preserved saved channel; summarize
bench/production health (uptime, heap, MQTT, X10A); list any Step 8 PRs; report merge-to-feed,
bench, promotion, and total elapsed times.

### 7. Cleanup after a successful rollout

1. **Branches:** Confirm merged remote branch deletion (`git ls-remote --heads origin <branch>`), run
   `git fetch --prune origin`, and `git branch -d <branch>` for deployment-created local branches.
2. **Worktrees & files:** Remove only disposable worktrees/temp files this deployment created (by
   exact path); keep rollout/signing/diagnostic evidence and the active session worktree.

### 7b. Self-analysis and rollout self-optimization

Before concluding:
1. **Telemetry and baseline self-analysis:** Compare post-rollout production `/status` and `/values`
   against baseline (`.sys.max_alloc >= 10000`, `.last_crash == null` or `.last_crash.fault == false`,
   no dropped metric count, active MQTT heartbeats, steady X10A cadence).
2. **Process reflection:** If Step 8 ran, confirm root cause, regression test, and clean tree (no debug
   code or relaxed timeouts).

### 8. Failure recovery loop

On any error/finding: fix, prove on bench, and restart from Step 0.

#### Case A: failure in Step 0, gates, PR/main CI, or bench

1. **Diagnose:** Inspect CI logs or snapshot bench (`curl -sS "http://<bench-host>/status"` and
   `curl -sS "http://<bench-host>/diag?verbose=1"`); use `$device-triage` on `last_crash.fault`.
2. **Fix** with a regression test + negative control: commit on PR branch before merge, or create
   `agent/fix-<topic>` from `origin/main` after merge.
3. **Run `$deploy-test`** at the fix head (verify `HEAD^{tree}` against prospective merge tree first)
   until bench is green.
4. **Publish:** Stamp `$skill-audit` + `$pr-hygiene-review` on open PR body before pushing, push and
   open/update PR (`docs/AGENT_MIGRATION.md`), complete remaining reviews (independent reviewer for
   high-risk changes), stamp exact head, and restart from **Step 0** (using the bench's new local
   version as `--expected-current-version`).

#### Case B: failure on production after its write

Direct `/ota/update` writes (including `downgrade=1` in `main/logic/version_cmp.hpp`) are blocked.
Bootloader rollback restores the prior slot if probation failed; otherwise production keeps the
faulty build until roll-forward lands (the heat pump keeps running; X10A and HomeHub are read-only).
Read `/status` before the next Step 5:
1. **Diagnose** read-only (`/status`, `/diag?verbose=1`, `$device-triage` if `last_crash.fault`).
2. **Roll forward:** Fix if contained, else `git revert <merge-sha>` on a new `agent/` branch from `origin/main`.
3. **Deliver** via Case A steps 3–4 (`$deploy-test`, PR + reviews, Steps 0–5).
4. If production cannot take OTA (unreachable/boot-loop), stop and report—recovery needs physical USB access by the user.
