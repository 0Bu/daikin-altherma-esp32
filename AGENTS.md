# daikin-altherma-esp32 agent instructions

This repository contains ESP-IDF 6.x firmware for ESP32-S3 boards. It reads a Daikin Altherma heat
pump over the X10A service port and publishes observations to Home Assistant through MQTT. An
optional Daikin HomeHub connection is read-only Modbus TCP and remains an independent source.

These instructions are the always-loaded safety and collaboration contract. Keep narrative,
measurements, incident history, and field-by-field reference material in the linked documents.

## Authorization boundary

- Treat requests to inspect, analyze, diagnose, review, or report as read-only. Do not edit files,
  change GitHub state, merge, publish, flash, deploy, clear a coredump, or mutate a live device unless
  the user explicitly requested that action.
- Implement/fix requests authorize scoped repo edits and proportionate checks, not commit, push, PR,
  merge, release, OTA, USB flash, or live config changes.
- Merge, deploy, OTA, or flash requests authorize only that named chain. Report CI/host,
  binary/signature, device injection, reboot health, API, and rendered UI evidence separately.
- `$deploy-prod` includes `$deploy-test` on its PR head plus its failure loop (fix/revert branches,
  commits, pushes, PRs, reviews, merges, `$deploy-test` on each fix head, and roll-forward).
- Explicit `$deploy-test` or `$flash-esp32` (or `$deploy-test` inside `$deploy-prod`) authorizes the
  unchained key-by-path signing command and unchanged repository flash plan below. Standalone
  `$deploy-test` authorizes scoped fixes and host checks, not commits; repeat hardware tests only
  after an authorized clean fix head exists.
- Explicit local HTTP OTA testing authorizes building, key-by-path signing, and uploading to the
  named board on saved `dev` (no channel changes, merge, or publication).
- Never contact or modify an unrelated device, repository, cluster, or production system. Preserve
  user-owned dirty worktree changes and secrets.

## Multi-agent operating model

- Use subagents for parallel read-heavy work (exploration, focused review, log/doc comparison). The
  root agent owns requirements, task decomposition, write ownership, integration, final verification,
  and the user-facing result; reconcile conflicts before concluding.
- Give each subagent bounded deliverables and disjoint path ownership; keep concurrent subagents at
  three or fewer. Parallelize independent reads; serialize hardware access, GitHub mutations, shared
  build trees, and writes.
- Inspect `git status` and diffs before and after delegation; preserve unrelated changes. Subagents
  must not commit, push, mutate PRs/issues, merge, release, flash, deploy, or mutate a live device
  unless the user explicitly requested that action and the root delegated that exact step.
- Coordinate shared `bench` access via live `/status` and brief peer notes rather than colliding.
- Focused project reviewers (`doc_drift_checker`, `heap_safety_reviewer`, `x10a_decode_reviewer`
  under `.agents/agents/`) are read-only evidence gatherers, not fixers. Native roles can inherit a
  writable parent sandbox, so run `scripts/run-codex-review.sh` for isolated read-only review; a
  writable reviewer context is incomplete review. Pass base SHA, head SHA, path scope, and intended
  local changes; require committed, staged, unstaged, and untracked evidence separately. Missing PR
  base means incomplete review.

## Canonical skills

Project workflows live under `.agents/skills/` (invoked as `$skill-name`); activating a review or
triage skill stays read-only unless changes were requested. Maintainer-specific plant, LAN,
observability, private-inventory, or Mac skills belong in user-global skills, not here (the exact
inventory gate rejects additions).

Use the narrowest skill. Every checkbox gate below has a skill except `$heap-safety-review`, which
is a gate record supplied by `heap_safety_reviewer`. Other entries are conditional workflows:

| Skill or review record | Required scope |
|---|---|
| `$project-review`, `$domain-review` | Every local/manual merge and ordinary PR merge; sole CI-attested Renovate exception in [the runbook](docs/AGENT_MIGRATION.md#operating-rules). |
| `$skill-audit` | Before PR creation or push; verify skills/reviewers against repository facts. |
| `$agentic-setup` | Review/modernize agent support; quick source audit runs before push/PR without a new stamp or model run. |
| `$heap-safety-review` | Before merge of HTTP, MQTT, OTA, TLS, JSON, X10A publishing, polling, or allocation changes. |
| `$feature-docs` | Technical feature surface changes. |
| `$schematic-review` | Schematic, contract, or schematic-audit changes. |
| `$ui-use-case-review` | User-visible UI behavior or its test/audit surface changes. |
| `$absence-review` | Optional-source lifecycle or presentation changes. |
| `$diagnostic-evidence-review`, `$user-docs-review` | Diagnoses, thresholds, evidence, visible meaning, or owner actions change. |
| `$ui-gif` | Mechanical freshness blocks merge; GIF/stamp changes also require current-head visual review. Re-record locally only. |
| `$pr-hygiene-review` | Before PR creation and ordinary merge; inspect commit range and PR prose for privacy and non-English text. |
| `$ota` | Explicitly requested local signed HTTP OTA to a board on saved `dev`. |
| `$flash-esp32` | Explicitly requested signed build-and-flash. |
| `$deploy-test` | Explicit exact-head pre-merge bench test (signed NVS-preserving USB, health, changed behavior). |
| `$deploy-prod` | Authorized gates, PR merge, CI artifact, bench and production promotion; each fix head re-enters `$deploy-test`. |

Maintained sources are `AGENTS.md`, `.agents/skills/`, `.agents/agents/`, `.agents/hooks.json`,
`tools/agent-hooks/`, and `.mcp.json`. `.codex/` is generated from them; never edit generated
adapters, maintain duplicate policies/gates, or add `AGENTS.override.md` (rejected by source gate).
Follow `docs/AGENT_MIGRATION.md` for setup and runtime acceptance. Use `agent/` for project branches
(required by the PR wrapper).

## Sources of truth

Read only task-relevant references:

- Architecture, ownership, persistence, memory: `docs/ARCHITECTURE.md`
- HTTP API, validation, persistence effects: `docs/API.md`; read-only MCP: `docs/MCP.md`
- X10A protocol & coverage: `docs/X10A_PROTOCOL.md`, `docs/X10A_COVERAGE.md`; converters/map: `docs/REGISTERS.md`
- HomeHub Modbus contract: `docs/MODBUS_PROTOCOL.md`
- Features, IDF matrix, plant behavior: `docs/FEATURES.md`, `docs/ESP_IDF_MATRIX.md`, `docs/PLANT.md`
- Home Assistant & MQTT wire contracts: `docs/HOME_ASSISTANT.md`, `docs/MQTT.md`
- Diagnosis meaning & evidence: `docs/DIAGNOSTICS.md`, `docs/DIAGNOSTIC_EVIDENCE.md`
- UI/schematic contract: `docs/DESIGN.md`; security & reporting: `docs/SECURITY.md`, `docs/REPORTING.md`
- Boards & wiring: `docs/BOARDS.md`, `docs/WIRING.md`
- Contributor loop & gates: `CONTRIBUTING.md`; agent setup/policy: `docs/AGENT_MIGRATION.md`
- Build, publication, hardware delivery: `docs/MAINTENANCE.md`; host tests: `test/README.md`

If code and prose disagree, trace the production path and report the mismatch before reconciling.
Reject avoidable duplication and bloat via `$project-review`'s concision checklist: keep one
authoritative owner per topic while preserving reproducible facts. Always use the full name
`daikin-altherma-esp32` in hostnames, SoftAP names, MQTT base topics, code, and docs (never
`daikin-altherma`); other project names belong only in README "Scope & credits" when required.

## Reuse and attribution

When copying or adapting original material from this repository, preserve applicable copyright,
license, and third-party notices, credit
[daikin-altherma-esp32](https://github.com/0Bu/daikin-altherma-esp32) in the destination README or
third-party notices, and identify the source commit and reused files in the change description. This
request adds no conditions to the MIT License.

## Environment and verification boundaries

- Target is `esp32s3`. Resolve ESP-IDF via repository scripts, workflow, and lock; never substitute
  an arbitrary local SDK.
- Firmware builds run via `scripts/idf-docker.sh`. Cloud sandboxes without Docker cannot prove a
  build; host logic, Node, and Python gates may still run.
- macOS Docker lacks USB passthrough; use host `esptool` for authorized flashes. Detect the actual
  port, identify the board by `esptool chip-id` MAC (case-insensitive, exactly one matching port),
  probe only candidate ports (each probe resets the chip), and re-verify immediately before writing.
- Board X10A defaults differ: Seeed XIAO ESP32-S3 uses RX=44/TX=43; M5Stack AtomS3 Lite uses
  RX=1/TX=2 selected in UI. Never infer the connected board from build success or guess a target.
- Green CI and passing deterministic gates prove compilation and host checks only—not physical X10A,
  browser flashing, WiFi/MQTT, OTA probation, power-loss persistence, or rendered UI truth. State
  each unverified boundary explicitly.

## Secrets, signing, and destructive hardware actions

- Never read, print, copy, stage, upload, or place in model context any `*.pem`, `*.key`, private
  pairing material, credential dump, or the offline OTA signing key (`.gitignore` is not a security
  boundary).
- Native `gh` is allowed for reads and authorized ruleset updates (`docs/AGENT_MIGRATION.md`); PR
  creation and merges use `scripts/gh-with-git-credentials.sh`, which resolves `github.com`
  credentials in-process. Never read credential stores, run `git credential fill`, or print tokens.
- The only permitted use of the OTA key is an explicitly authorized, unchained `espsecure.py
  sign_data`/`sign-data` invocation passing the key by path (no pipes, redirection, chains, or
  inspection).
- Firmware uses Secure Boot v2-compatible signed app images; unsigned images crash-loop before
  `app_main`. Run `scripts/require-signed.sh` before every flash.
- Ordinary flashes (`build/flash_args`) rewrite bootloader, unchanged partition table, `otadata`, and
  `ota_0`, skipping `nvs` at 0x9000 and `coredump`. `erase_flash`, NVS erasure, partition-table
  changes, coredump clearing, and destructive recovery require separate explicit authorization (and
  backup where applicable). Never move or resize `nvs` at 0x9000 in `partitions.csv` without resolving
  migration impact; doing so can wipe WiFi/MQTT config and the X10A link cache on non-OTA reflash.
- After any authorized device update, verify version/signature, reboot reason, rollback/safe-mode
  state, heap/stack health, X10A/Modbus link state, connectivity, and requested user-visible behavior.
- Official agent OTA promotion uses direct, unchained `scripts/production-ota-gate.py`:
  `--confirm-bench bench --install-bench` for dev/requested-Release delivery to `bench` (cannot
  contact production), and `--confirm-production production --execute` for production promotion after
  bench staging, read-only canary, and retained X10A proof; see
  [the runbook](docs/MAINTENANCE.md#role-pinned-ota). Both bind the signed artifact/feed/source, keep
  the saved channel, permit one un-retried POST, and require positive heap minima,
  `ota_stack_min_free_bytes`, probation, and stress. A failed gate is a stop, never retry/substitute.
- Exception for explicit local dev tests: `POST /ota/upload` installs a local signed image on a
  named board (`bench`, `production`, or IP/host) on saved `dev` via direct, unchained
  `scripts/dev-ota-upload.py` (`--target ... --execute`); see
  [local dev OTA](docs/MAINTENANCE.md#local-dev-ota-tests). No Codex CLI, source receipt, or review
  is needed before upload; verify reboot/probation. PR gates and official promotion stay required.
- Signed, NVS-preserving USB writes to inventory roles are limited to bootstrap, recovery, and
  explicit pre-merge bench testing (`$deploy-test`, or `$flash-esp32` naming `bench` under the same
  rules); production takes USB only for bootstrap/recovery. `$flash-esp32` may write a local head to
  a user-named non-inventory board. None of these is artifact delivery.
- Direct `/ota/update` writes (including `downgrade=1`) and ad-hoc release creation are outside both
  modes. Exception: a confirmed cumulative dev-changelog capacity overflow automatically authorizes
  the existing release workflow for the validated main head (`$deploy-prod` release-baseline
  handoff). Faulty official production images that passed probation require a reviewed fix/revert and
  the bench-first roll-forward chain; failed probation rolls back via bootloader.
- Manual `workflow_dispatch` (`release: true`) authorizes publication only (one signed build, release
  feed, exact-source tag, GitHub Release; no PR suite or board contact).

## Build and deterministic gates

Use the repository entry points rather than ad hoc substitutes: run the complete local gate set
in [test/README.md](test/README.md#run) (starting with `scripts/run-mock-tests.sh --coverage`)
and build the target firmware with `scripts/idf-docker.sh idf.py build`.

- Run affected checks, then the complete required gate set before merge; pair deterministic gates
  with human review and hardware evidence when requested.
- New decode, formatting, validation, planning, or discovery logic belongs in an IDF-free header
  under `main/logic/` with a focused `CHECK` in `test/test_logic.cpp`.
- Generated per-model tables under `main/def/` come from the offline catalog pipeline; do not
  hand-edit them. Put deliberate fixes in the override/adjudication layer (`overlay.hpp`) and test
  stable IDs/labels (`homehub.hpp`, `altherma4.hpp`, and `protocol_s.hpp` are curated sources).
- Run [local release checks](docs/MAINTENANCE.md#local-release-checks) before push. Preserve
  protected `pr-policy.yml` (`gates`) and `build.yml` (`build` + signed publication) without adding
  always-on CI jobs.
- Watch GitHub Actions with `scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32
  run watch <run-id> --exit-status`; never sleep-poll.

## Data-source and persistence invariants

- X10A, HomeHub Modbus, and ENV III are separate instruments with independent lifecycle, liveness,
  cache, history, and provenance. Never merge them into one synthetic source or use HomeHub as an
  X10A transport. HomeHub Modbus is strictly read-only.
- Keep availability, freshness, held-over state, source identity, and measurement validity distinct;
  never turn missing or stale input into zero, false, a fabricated timestamp, or a plausible value.
  Retained MQTT without source time is not fresh evidence.
- Physical X10A link pins/protocol may persist; detected model identity is re-established every boot
  so swapped units are detected.
- Config writers commit only owned fields (HTTP owns serialized service blob; detection uses narrow
  link/model setters). Writes are atomic and fallible: check every result, retain the prior valid
  state and return an explicit error on failure, and never reboot as if persistence succeeded.
- Diagnosis persistence is proven only when a real reboot/power cycle restores a compatible record
  (same-boot creation or `collecting` is not restoration evidence).

## Memory, concurrency, and HTTP safety

- Binding heap limit is the largest contiguous internal block, not total free heap or PSRAM; stream
  large responses and discovery payloads instead of building one large temporary `std::string`.
- Non-trivial allocating HTTP handlers must keep the exception boundary and return 503 on OOM.
- Allocating FreeRTOS task loops must catch failures around the loop body, log once, keep the last
  good state, delay normally, and continue (never turn transient OOM into a reboot loop).
- Never allocate while holding a raw mutex; stage outside the critical section, move/swap, or use
  the repository RAII lock.
- Track stack budgets separately across every caller of shared builders (especially `/status`); act
  on < ~1 KiB free measured from ELF/coredump.
- HTTP is trusted-LAN only; the open setup AP exposes provisioning routes only. Preserve route-count
  and surface contracts.

## Diagnostics, privacy, and user truth

- Diagnose from real persistence, log, device, config, and source paths—never a UI label alone.
- For crashes or unreachable boards, use `$device-triage` (`/status`, `/values`, `/diag`, plus an
  explicitly available external syslog collector when configured; uptime and RAM ring cannot prove no
  reboot). Check `last_crash.fault` and reset reason before calling an event a crash; verify claimed
  coredumps by fetching them and never clear them before requested preservation/decoding.
- Device reports redact at the source via `main/logic/redact.hpp`; unset fields stay absent/empty
  without inventing configured sources. Treat coredumps as private raw memory.
- Visible plant diagnoses require bounded evidence, explicit limitations, complete UI copy in all
  shipped languages, English user docs, and safe evidence-backed next steps distinguishing
  manufacturer facts, project rules, and heuristics. Visual truth requires rendered inspection.

## PR and merge discipline

- Review the actual diff and current head SHA (older checkboxes are stale).
- Run `$project-review` and `$domain-review` plus affected conditional skills before every
  local/manual merge, stamped for the exact head SHA (sole exception: CI-attested Renovate
  Action-pin-line class in [the runbook](docs/AGENT_MIGRATION.md#operating-rules)).
- PR checkboxes are evidence, not authorization. Use only the repository-bound expected-head REST CAS
  merge in `docs/AGENT_MIGRATION.md` (`gh pr merge`, other REST mutations except documented ruleset
  updates, GraphQL mutations, and MCP merge/auto-merge/queue tools are blocked; read-only REST
  GET/HEAD and GraphQL queries remain allowed).
- Never let a subagent self-certify high-risk decode, heap, doc, security, persistence, or UI work;
  use an independent read-only reviewer.
- Never merge with unresolved CI, review findings, hardware evidence, or user decisions. Keep history
  linear (`CONTRIBUTING.md`); never force-push, rewrite shared history, or bypass branch protection
  without explicit user request. Report local, CI, hardware, API, and visual evidence separately.
