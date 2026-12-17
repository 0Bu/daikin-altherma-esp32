# daikin-altherma-esp32 agent instructions

This repository contains ESP-IDF 6.x firmware for ESP32-S3 boards. It reads a Daikin Altherma heat
pump over the X10A service port and publishes observations to Home Assistant through MQTT. An
optional Daikin HomeHub connection is read-only Modbus TCP and remains an independent source.

These instructions are the always-loaded safety and collaboration contract. Keep detailed
procedures, measurements, incident history, and field references in the linked documents.

## Authorization boundary

- Treat requests to inspect, analyze, diagnose, review, or report as read-only. Do not edit files,
  change GitHub state, merge, publish, flash, deploy, clear a coredump, or mutate a live device unless
  the user explicitly requested that action.
- Implement/fix requests authorize scoped repository edits and proportionate verification, not
  commits, pushes, PRs, merges, releases, OTAs, USB flashes, or live config changes.
- Merge, deploy, OTA, or flash requests authorize only that named chain:
  - `$deploy-prod`: includes pre-merge `$deploy-test` bench validation and its failure loop
    (fix/revert branches, commits, pushes, PRs, reviews, merges, `$deploy-test` per fix head, and
    bench-first roll-forward).
  - `$deploy-test`: authorizes local commits for the tested head and retry-loop fixes, unchained
    key-by-path signing, and NVS-preserving bench flashing (no push/PR/merge/production).
  - `$flash-esp32`: authorizes unchained key-by-path signing and NVS-preserving flashing.
  - Local HTTP OTA (`$ota`): authorizes building, signing, and uploading to the requested board on
    saved `dev` without changing channels, merging, or publishing.
- Never contact or modify an unrelated device, repository, cluster, or production system. Preserve
  user-owned dirty worktree changes and secrets. Report CI/host, binary/signature, injection, reboot
  health, API, and rendered UI evidence separately.

## Multi-agent operating model

- Use subagents for independent parallel reads (exploration, focused review, log/doc checks); keep
  concurrency within 3 subagent threads. Root owns decomposition, write ownership, integration,
  final verification, and the user-facing result.
- Give subagents bounded deliverables and disjoint paths; never edit overlapping files concurrently
  or reset/reformat unrelated work. Subagents stay read-only unless explicitly delegated an
  authorized write, and must never mutate GitHub or hardware without explicit root delegation.
- Coordinate shared `bench` work via live `/status` and brief peer notes before proceeding.
- Focused read-only reviewers under `.agents/agents/` are `doc_drift_checker`,
  `heap_safety_reviewer`, and `x10a_decode_reviewer`. Verify effective read-only runtime permissions
  (a profile declaration alone does not enforce isolation); writable reviewer contexts are
  incomplete reviews. Give reviewers base SHA, head SHA, path scope, and local changes separately;
  omit the author's conclusion or pass claim so the reviewer evaluates the diff against the
  contract independently.

## Canonical skills

Project workflows live under `.agents/skills/` (`$skill-name`). Activation stays read-only unless
edits were requested. Keep user-global LAN/plant/Mac skills out of `.agents/skills/`; the inventory
gate rejects extra project skills. `$heap-safety-review` is a gate record supplied by
`heap_safety_reviewer` (no separate skill file).

| Skill or review record | Required scope |
|---|---|
| `$project-review`, `$domain-review` | Every local/manual merge and ordinary PR merge; the sole CI-attested Renovate exception is defined in [CONTRIBUTING.md](CONTRIBUTING.md#pull-requests). |
| `$skill-audit` | Before PR creation or push; verify skills/reviewers against repository facts. |
| `$agentic-setup` | Review/modernize agent support; quick pre-push source audit adds no stamp or model run. |
| `$heap-safety-review` | Before merge of HTTP, MQTT, OTA, TLS, JSON, X10A publishing, polling or allocation changes. |
| `$feature-docs` | Technical feature surface changes. |
| `$schematic-review` | Schematic, contract or schematic-audit changes. |
| `$ui-use-case-review` | User-visible UI behavior or its test/audit surface changes. |
| `$absence-review` | Optional-source lifecycle or presentation changes. |
| `$diagnostic-evidence-review`, `$user-docs-review` | Diagnoses, thresholds, evidence, visible meaning or owner actions change. |
| `$ui-gif` | Mechanical freshness is a hard merge block; GIF/stamp changes also require current-head visual review. |
| `$pr-hygiene-review` | Before PR creation and ordinary merge; check commit range and PR prose for privacy and non-English text. |
| `$ota` | Explicitly requested local signed HTTP OTA to a board on saved `dev`. |
| `$flash-esp32` | Explicitly requested signed build-and-flash. |
| `$deploy-test` | Explicit exact-head pre-merge bench test, signed NVS-preserving USB, health and changed behavior. |
| `$deploy-prod` | Authorized gates, PR merge, CI artifact, bench and production promotion; every fix head re-enters `$deploy-test`. |

Maintained agent surfaces are `AGENTS.md`, `.agents/skills/`, `.agents/agents/`, `.agents/hooks.json`,
and `tools/agent-hooks/`. Never maintain a second policy/gate or add `AGENTS.override.md`. Project
branches must use the `agent/` prefix required by the PR wrapper.

## Sources of truth

Read only references relevant to the task (full index in `docs/README.md`):
- Architecture, memory, NVS, API: `docs/ARCHITECTURE.md`, `docs/API.md`
- Protocols & registers: `docs/X10A_PROTOCOL.md`, `docs/X10A_COVERAGE.md`, `docs/REGISTERS.md`, `docs/MODBUS_PROTOCOL.md`
- Platform & plant: `docs/FEATURES.md`, `docs/ESP_IDF_MATRIX.md`, `docs/PLANT.md`, `docs/HOME_ASSISTANT.md`, `docs/MQTT.md`, `docs/MCP.md`
- Diagnostics, UI, hardware, security: `docs/DIAGNOSTICS.md`, `docs/DIAGNOSTIC_EVIDENCE.md`, `docs/DESIGN.md`, `docs/BOARDS.md`, `docs/WIRING.md`, `docs/SECURITY.md`, `docs/REPORTING.md`
- Process, maintenance, testing: `CONTRIBUTING.md`, `docs/MAINTENANCE.md`, `test/README.md`

If code and prose disagree, trace production and report the mismatch instead of silently altering
one side. Keep one authoritative owner per topic (`$project-review`). Always use the full project
name `daikin-altherma-esp32` in hostnames, SoftAP names, MQTT topics, code, and docs.

## Reuse and attribution

When copying or adapting original material from this repository into another project, preserve all
applicable copyright, license and third-party notices. Credit
[daikin-altherma-esp32](https://github.com/0Bu/daikin-altherma-esp32) in the destination's README
or third-party notices, and identify the source commit and reused files in the change description.
This attribution request does not add conditions to the MIT License.

## Environment and verification boundaries

- Target is `esp32s3`. Build with `scripts/idf-docker.sh` (pinned ESP-IDF); never substitute an
  arbitrary local SDK. Without Docker, host logic/Node/Python gates cannot prove a firmware build.
- Docker on macOS has no USB passthrough: use host `esptool`, detect the port dynamically, and bind
  the target by unique MAC (`esptool chip-id`) immediately before writing (each probe resets the
  chip). Board defaults differ: Seeed XIAO ESP32-S3 uses RX=44/TX=43; M5Stack AtomS3 Lite uses
  RX=1/TX=2 in UI. Never guess the connected board.
- Green CI proves compilation and deterministic gates — not X10A physics, browser flashing,
  WiFi/MQTT, OTA probation, power-loss persistence, or rendered UI truth. State unverified bounds.

## Secrets, signing, and destructive hardware actions

- Never read, print, copy, stage, upload, or expose `*.pem`, `*.key`, credentials, or the offline
  OTA signing key (`.gitignore` is not a security boundary).
- Native `gh` is allowed for reads and explicitly authorized ruleset PUTs (`docs/MAINTENANCE.md#github-wrapper-commands`).
  Canonical PR creation and merges must use `scripts/gh-with-git-credentials.sh`; never read
  `.git-credentials`, run `git credential fill`, or print tokens.
- Only use the OTA key via an explicitly authorized, unchained `espsecure.py sign_data`/`sign-data`
  call passing the key by path. Images require Secure Boot v2 signing (`scripts/require-signed.sh`
  before every flash).
- Preserve NVS at `0x9000`: ordinary flashes via `build/flash_args` skip `nvs` and `coredump`.
  `erase_flash`, NVS moves/resizes in `partitions.csv`, coredump clearing, or differing partition
  tables require explicit authorization (and backup/migration analysis).
- Never claim flash/OTA/rollback success from build artifacts alone; verify version/signature, reset
  reason, rollback/safe-mode state, heap/stack, links, and requested behavior after updates.
- Official OTA promotion must use direct, unchained `scripts/production-ota-gate.py`
  (`--confirm-bench bench --install-bench` or `--confirm-production production --execute`, per
  `docs/MAINTENANCE.md#role-pinned-ota`). Local dev OTA tests use direct `scripts/dev-ota-upload.py`
  on saved `dev` (`docs/MAINTENANCE.md#local-dev-ota-tests`). USB writes to `production` are
  bootstrap/recovery only; `bench` takes USB only for bootstrap, recovery, or explicit `$deploy-test`.
- Direct `/ota/update` writes (including `downgrade=1`) are forbidden. Cumulative dev-changelog
  overflow during `$deploy-prod` automatically authorizes the existing release `workflow_dispatch`
  for the validated main head; failed gates stop execution without retries.

## Build and deterministic gates

Run checks from `test/README.md` matching the affected surface (and the full required gate set
before merge), starting with host tests and Docker build:

- Host logic (`scripts/run-mock-tests.sh --coverage`), sanitizer fuzz (`scripts/run-sanitizer-fuzz-tests.sh`),
  runtime (`scripts/run-runtime-integration-tests.sh`), format (`scripts/run-format-check.sh`), and
  target build (`scripts/idf-docker.sh idf.py build`).
- Surface audits/tests (`run-contract-tests.sh`, `run-domain-audit.sh`, `run-description-audit.sh`,
  `run-user-docs-audit.sh`, `run-schematic-audit.sh`, `run-ui-localization-audit.sh`,
  `run-ui-use-case-tests.sh`, `run-browser-render-tests.sh`, `run-redaction-audit.sh`,
  `run-pr-hygiene-audit.sh`, `run-skill-audit.sh`, `run-ui-gif-audit.sh`, `run-doc-entity-audit.sh`).
- New decode, formatting, validation, planning, or discovery logic belongs in IDF-free headers under
  `main/logic/` with a `CHECK` in `test/test_logic.cpp`.
- Generated per-model profile tables under `main/def/` are machine output; do not hand-edit them.
  Put overrides in `overlay.hpp`; `homehub.hpp`, `altherma4.hpp`, and `protocol_s.hpp` are curated
  sources.
- Run [local release checks](docs/MAINTENANCE.md#local-release-checks) before push. Keep required CI
  checks `gates` (`pr-policy.yml`) and `build` (`build.yml`). Watch CI runs with bounded `run watch`;
  never sleep-poll.

## Data-source and persistence invariants

- X10A, HomeHub Modbus, and ENV III are independent instruments; never merge them or use HomeHub as
  an X10A transport. HomeHub Modbus is read-only.
- Never turn missing or stale data into zero, false, or fabricated timestamps; retained MQTT without
  source time is not fresh evidence.
- Re-detect the X10A model each boot (only link pins/protocol persist). Configuration writers commit
  only owned fields (HTTP owns the service blob; detection uses narrow setters) with atomic, checked
  writes that retain prior state on failure.
- Diagnosis persistence is proven only after a real reboot/power cycle restores a compatible record.

## Memory, concurrency, and HTTP safety

- The binding heap limit is the **largest contiguous internal block** (not free/PSRAM total). Stream
  large HTTP/discovery responses without building giant temporary `std::string`s.
- Allocating HTTP handlers must keep the exception boundary and return 503 on OOM. Allocating
  FreeRTOS task loops must catch failures, log once, retain last good state, and delay normally.
- Never allocate while holding a raw mutex; stage outside critical sections, swap/move, or use RAII
  locks.
- Check stack budgets on all callers of shared builders (especially `/status`) via ELF/coredump;
  treat `< 1 KiB` free as requiring action. Keep HTTP trusted-LAN only and setup AP provisioning-only,
  preserving route-count contracts.

## Diagnostics, privacy, and user truth

- Diagnose from real persistence, log, device, config, and source paths. For crashes/unreachable
  boards use `$device-triage`, check `last_crash.fault` and reset reason first, verify claimed
  coredumps before clearing, and use an explicitly available external syslog collector when configured.
- Device reports must redact via `main/logic/redact.hpp` without inventing unset sources; treat
  coredumps as private raw memory.
- Visible diagnoses require bounded evidence, explicit limits, all shipped UI locales, English docs,
  and visual inspection for UI/schematic truth.

## PR and merge discipline

- Verify diffs and checkboxes against the exact current head SHA (`$project-review`, `$domain-review`,
  and conditional gates; Renovate Action-pin-only CI exception in [CONTRIBUTING.md](CONTRIBUTING.md#pull-requests)).
- Merge only via `scripts/gh-with-git-credentials.sh` REST CAS squash (`docs/MAINTENANCE.md#github-wrapper-commands`);
  `gh pr merge`, GraphQL mutations, and MCP merge tools are blocked.
- Never self-certify high-risk changes; resolve CI, reviews, hardware proof, and user decisions
  before merging. Keep history linear (`CONTRIBUTING.md`) without force-pushing or bypassing rules.
- Recommended `main` hygiene (use judgment, not a hard blocker): before starting new feature/bug
  work and when wrapping up (especially after a PR merge), check whether refreshing `origin/main`
  and fast-forwarding local `main` makes sense, starting new tasks from a fresh `agent/` branch
  or worktree off current `origin/main` and returning to a clean `main` after merges when safe
  (never force-update, stash, or overwrite dirty/unrelated work).
