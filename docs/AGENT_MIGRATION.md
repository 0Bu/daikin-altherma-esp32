# Agent migration and operation runbook

Project policy, skills, focused reviewers, and enforcement rules live in the canonical layout
below. Native Codex adapters under `.codex/` are deterministically generated from these sources and
checked separately from live activation.

## Canonical layout

| Concern | Canonical source |
|---|---|
| Always-loaded project policy | `AGENTS.md` |
| Reusable workflows | `.agents/skills/<name>/` |
| Focused reviewers | `.agents/agents/*.toml` |
| Project-hook registration | `.agents/hooks.json` |
| Runner-neutral hook and merge policy | `tools/agent-hooks/` |
| Shared MCP client configuration | `.mcp.json` |
| Generated native Codex registration | `.codex/config.toml`, `.codex/hooks.json`, `.codex/agents/*.toml` |

Maintain one canonical definition per policy, skill, reviewer, and gate; edit canonical inputs and
regenerate `.codex/` adapters rather than maintaining runner-specific copies. `.mcp.json` stays the
shared MCP source ([`MCP.md`](MCP.md)). Maintainer-specific plant, LAN, observability, private
inventory, or Mac workflows stay in the user's global skill directory—the exact inventory check
rejects both missing and extra skills under `.agents/skills/`.

## Operating rules

- Invoke project skills as `$skill-name` (`.agents/skills/`). Review, audit, and triage requests are
  read-only unless the user explicitly requested mutation.
- Focused reviewers under `.agents/agents/` declare `sandbox_mode = "read-only"` and no model pin;
  see [Native Codex setup and evidence](#native-codex-setup-and-evidence) for parent-inheritance
  isolation. Every review reports base/head SHAs, committed range, and separate staged, unstaged, and
  untracked scope; the root agent owns integration, mutation, and verification.
- Cap concurrent subagents at 3 (plus root), assign disjoint paths, and serialize writes, hardware
  access, GitHub mutations, and shared build trees.
- Context7 (`.mcp.json`) is the sole repo-configured MCP; listing configuration never authorizes
  contacting a live system.
- Merge policy lives solely in `tools/agent-hooks/`. The supported local merge command is this
  synchronous, repository-bound REST CAS action:

  ```bash
  scripts/gh-with-git-credentials.sh api --hostname github.com --method PUT \
    repos/0Bu/daikin-altherma-esp32/pulls/<numeric-pr>/merge \
    -f sha=<full-40-hex-head-sha> -f merge_method=squash
  ```

  `sha` binds GitHub's expected-head lease to the reviewed PR head; `merge_method=squash` keeps
  history linear. `gh pr merge`, other REST mutations (except the ruleset update below), GraphQL
  mutations, and all MCP merge/auto-merge/queue tools are blocked. Static read-only REST GET/HEAD
  and GraphQL queries remain allowed; a literal `gh` binary is never accepted for local merge.
- `scripts/gh-with-git-credentials.sh` resolves the `github.com` Git credential in-process over a
  private unlinked FIFO and strips the token from Git descendants; tokens are never printed, written
  to regular files, or passed in argv.
- Any `--body-file` passed to the wrapper must be a physical, absolute, non-symlinked, single-link
  regular file owned by the current user, not group/world-writable, outside credential/secret/key
  paths (for example `/private/tmp/review-body.md` on macOS, or `/tmp/...` on Linux only when
  `(cd /tmp && pwd -P)` is `/tmp`). The wrapper opens it once via `O_NOFOLLOW`, validates `fstat`,
  and converts it to bounded UTF-8 before credential lookup.
- An explicitly authorized repository ruleset update uses native `gh` authentication:

  ```bash
  gh api --hostname github.com --method PUT \
    repos/0Bu/daikin-altherma-esp32/rulesets/<numeric-id> \
    --input <absolute-physical-temp-path>/ruleset.json
  ```

  Read before and after via `gh api --method GET`. Input must be a non-empty regular `.json` file
  (<= 1 MiB, user-owned, no symlinks/hardlinks or world/group write bits). Chaining, wrappers,
  stdin/typed-file input, alternate hosts, and other REST writes stay blocked.
- An explicitly authorized PR is published after pushing its `agent/<branch>` with:

  ```bash
  scripts/gh-with-git-credentials.sh \
    --repo github.com/0Bu/daikin-altherma-esp32 \
    pr create --head agent/<branch> --base main \
    --title '<title>' --body-file <absolute-physical-temp-path>/<reviewed-regular-file>
  ```

  Requires exact argument order, clean checked-out `HEAD` matching remote branch SHA, and the
  `--body-file` contract above. It creates a draft, checks `headRefOid`, marks ready, and checks
  again (closing/reporting on mismatch). Fork, draft, editor, browser, push, or implicit-head
  variants are rejected.
- The pre-push suite runs `scripts/run-ui-gif-audit.sh`; stale or unverifiable recordings block push
  and merge. `$ui-gif` applies when changing `docs/media/dashboard.gif` or `tools/uigif/gif_stamp.txt`.
- PR checkboxes prove an already completed review stamped for the exact current head; protected
  `pr-policy.yml` re-checks PR text and records on edits without rebuilding firmware.
- The Renovate runner-pin automerge exception uses protected-base `pr-policy.yml` (never loads PR
  code) and accepts only a same-repo one-commit Renovate PR whose sole edit is a like-for-like
  40-hex runner digest replacement in `.github/workflows/renovate.yaml` (plus validated trailing
  version comment). Missing/partial metadata or mixed edits fail closed; local CAS merges never use
  this exception.
- GitHub evaluates `pull_request_target` from the default branch
  ([event model](https://github.blog/changelog/2025-11-07-actions-pull_request_target-and-environment-branch-protections-changes/));
  policy boundary changes require a two-stage reviewed migration (land data-only check under a
  temporary unique name, require it, then switch to `gates` + `build`) without running PR code.
- Project hooks are lexical defense-in-depth guardrails, not authorization; never treat hook silence
  as permission, and simplify blocked commands into statically inspectable forms.
- Native review reads admit `-c core.fsmonitor=false --no-optional-locks` Git metadata and
  `--no-ext-diff --no-textconv` diffs, literal-path `shasum -a 256 --` / `sha256sum --` /
  `stat -f`/`stat -c`, `nl | sed` print selectors, and narrow single-quoted `rg` queries (no
  expansions, wrappers, chains, or redirections). Source staging admits direct
  `git add -- <literal-files>` for regular files in this worktree. Secret/target guards stay active.
- Hook OTA and USB rules are summarized in [Delivery details](#delivery-details).
- Required PR records (`$project-review`, `$domain-review`, `$pr-hygiene-review`, and conditional
  `$heap-safety-review`, `$diagnostic-evidence-review`, `$user-docs-review`, etc.) are enforced
  fail-closed by `tools/agent-hooks/require-pr-gates.sh` (`AGENTS.md` § Canonical skills).

Upstream alignment follows the open specs for
[`AGENTS.md`](https://learn.chatgpt.com/docs/agent-configuration/agents-md),
[skills](https://learn.chatgpt.com/docs/build-skills),
[subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents), and
[project hooks](https://developers.openai.com/codex/hooks); recheck on harness upgrades.

## Configuration checks

### Native Codex setup and evidence

Generated `.codex/` files register Context7, cap concurrency at 3, map lifecycle hooks, and expose
the three reviewers without pinning models, granting hardware access, or altering personal config:

```bash
scripts/setup-codex.sh
scripts/run-agent-instructions-budget.sh
scripts/check-codex-setup.sh
scripts/check-codex-setup.sh --runtime
scripts/check-codex-setup.sh --runtime --require-registration
```

Regenerate with `scripts/setup-codex.sh` after changing canonical inputs; it refuses to overwrite
conflicting local adapters. `scripts/run-agent-instructions-budget.sh` enforces adapter parity, the
root 24 KiB budget, 32 KiB per-chain limits (including untracked/ignored `AGENTS.md`), and forbids
`AGENTS.override.md` (even ignored). Note that repo byte counts exclude user-global instructions
and `project_doc_max_bytes`.

`scripts/check-codex-setup.sh --runtime` runs read-only `config/read` and `hooks/list` checks
without a model turn or live device calls; `--runtime --require-registration` also checks the
executable Git pre-push hook (prefer this over the legacy `--runtime --require-runtime` acceptance
flag unless fresh-task execution evidence is present).

Verify live Codex behavior via `/hooks` (all four project handlers present; user-only hooks mean a
discovery failure). Historically observed in baseline Codex CLI (`0.162.0-alpha.17.2`):
1. Linked worktrees load `.codex/hooks.json` from the primary checkout while reading current-worktree
   `.codex/config.toml`; the Doctor compares both without leaking contents, and `setup-codex.sh`
   writes only the current checkout.
2. Native role loading did not honor role-TOML `sandbox_mode` overrides—children inherited
   `workspace-write` from a writable parent. Recheck after client upgrades, and always launch
   isolated read-only reviews through a read-only parent:

```bash
scripts/run-codex-review.sh doc_drift_checker <full-base-sha> <full-head-sha> AGENTS.md docs \
  --intent 'Describe the intended scoped changes and their resulting behavior'
```

Choose `doc_drift_checker`, `heap_safety_reviewer`, or `x10a_decode_reviewer`. The launcher requires
`HEAD` == `<full-head-sha>`, plain-text `--intent`, safe relative scopes, and valid effective
metadata; it disables MCPs, web search, app/plugin tools, sets `--ephemeral --sandbox read-only`
with approval policy `never`, and spawns only the requested role (`fork_context=false`).
Report `approval_policy` separately from `approvals_reviewer` (`auto_review`), use harness-injected
permissions without probing, and verify the named role, read-only mode, base/head/scope, separate
local changes, and completion evidence before recording a review.

- **Formatter hook**: computes in-memory advisories (`<= 1 MiB` UTF-8) for correlated clean project
  source files; never writes files or authorizes reformatting others' changes.
- **Stop hook**: emits a bounded nonblocking reminder on changed firmware/test paths; never runs
  tests or asserts a pass.

### Development support and modernization

Use `$agentic-setup` for setup/modernization work. Pre-push and PR creation run
`scripts/run-agentic-setup-audit.sh` (source/parity/skill checks only—no model run or stamp).
Substantive changes also require independent reviews and optional
[synthetic behavior scenarios](../.agents/skills/agentic-setup/references/evaluation.md).

### Canonical checks

Run after changing agent instructions, skills, reviewers, configuration, or hooks:

1. Confirm `AGENTS.md` <= 24 KiB and `.mcp.json` / `.agents/agents/*.toml` (`sandbox_mode = "read-only"`,
   no `model` key) / `.agents/hooks.json` (dispatches to `tools/agent-hooks/`) parse cleanly.
2. Run `scripts/run-agent-instructions-budget.sh`, `tools/agent-config/selftest.sh`,
   `scripts/run-skill-audit.sh`, `tools/skill_audit/selftest.sh`,
   `scripts/agent-python.sh tools/agent-hooks/test_push_gate.py`, and
   `tools/agent-hooks/selftest.sh`, plus affected surface gates (and external `quick_validate.py` if
   Skill Creator runtime + PyYAML are already installed).
3. Push the exact reviewed head through a PR and require remote `gates` and applicable `build`
   checks green.

Activate the native pre-push hook per clone via `git config --local core.hooksPath .githooks`
(dispatches to `tools/agent-hooks/require-pr-gates.sh`). For updates to an open PR, commit cleanly
at `HEAD` with `$skill-audit` and `$pr-hygiene-review` stamped in the PR body before pushing; the
hook also runs [local release checks](MAINTENANCE.md#local-release-checks) before push.

## Acceptance, remnants, and rollback

Acceptance has three independent tiers: canonical sources pass locally and in exact-head CI; native
registration is synced and discoverable; live execution is observed (all three reviewers in read-only
mode, trusted current hook hashes, positive/negative dispatch controls). Report missing runtime
evidence as pending.

Existing clones may hold leftover ignored files under `.claude/`; `run-agent-instructions-budget.sh`
rejects any tracked or untracked `.claude` path. Inspect remnants first and remove only confirmed
local compatibility files before rerunning.

Rollback uses a normal reviewed `git revert` or follow-up PR from Git history—never rewrite history
or reconstruct retired policies—and reruns all configuration, hook, policy, and exact-head CI gates.

## Delivery details

- **OTA promotion (`scripts/production-ota-gate.py`)**: direct, unchained invocations only; direct
  `/ota/update` (including `downgrade=1`) and `/ota/upload` writes are blocked by hooks. Bench
  delivery uses `--confirm-bench bench --install-bench` (single un-retried POST to `bench`,
  probation + stress, cannot contact production); production promotion uses
  `--confirm-production production --execute` (bench staging + opposite-feed stress first, then one
  production POST, read-only canary, retained X10A proof). See
  [Maintenance](MAINTENANCE.md#production-promotion).
- **Local dev OTA tests (`scripts/dev-ota-upload.py`)**: explicit local tests use direct, unchained
  `--target ... --execute` on saved `dev` (preflight read-only by default; no Codex/receipt needed).
  See [local-test procedure](MAINTENANCE.md#local-dev-ota-tests).
- **USB writes (`$deploy-test`, `$flash-esp32`)**: signed, NVS-preserving `build/flash_args` writes
  only (bootstrap, recovery, or explicit bench pre-merge test; production takes USB only for
  bootstrap/recovery). Partition changes, `erase_flash`, or evidence clearing need separate explicit
  authorization; see [SECURITY.md](SECURITY.md). Standalone `$deploy-test` fixes never authorize
  commits; `$deploy-prod` inherits fix-commit authorization.
- **Release dispatch (`workflow_dispatch`, `release: true`)**: publication only (one signed build,
  release feed, exact-source tag, GitHub Release, `expected_source_sha` guard; no PR suite or board
  contact). Confirmed cumulative dev-changelog capacity overflow automatically authorizes this
  release workflow for the validated main head (`$deploy-prod`).
