# daikin-altherma-esp32

ESP-IDF 6.x firmware for `esp32s3` boards reading a Daikin Altherma heat pump over X10A and publishing to Home Assistant via MQTT (plus optional read-only Daikin HomeHub Modbus TCP and ENV III). Always-loaded safety contract; task-specific details live in [docs/README.md](docs/README.md).

## Authorization boundary

- Treat requests to inspect, analyze, diagnose, review, or report as **read-only**: never edit files, mutate GitHub, merge, publish, flash, deploy, clear a coredump, or contact/mutate a live device without explicit authorization.
- Implementation requests authorize scoped repo edits and proportionate verification only — not commits, pushes, PRs, merges, releases, OTAs, USB flashes, or live changes.
- Explicit workflow requests authorize only their named chain: `$deploy-prod` (pre-merge `$flash-esp32` bench test, failure loop, PR merge, CI artifact, bench-first promotion), `$flash-esp32` (unchained key-by-path signing + NVS-preserving USB flash, plus bench-only local commits/soak/fix loop in pre-merge bench test mode), `$ota` (local signed HTTP OTA to a board on saved `dev`).
- Preserve dirty worktree changes and secrets; never contact unrelated devices/repos/clusters. Report host/CI, binary/signature, reboot health, API, and rendered UI evidence separately.

## Multi-agent model & canonical skills

- Keep subagent concurrency `<= 3` with disjoint paths; root owns integration, verification, and user output. Read-only reviewers in `.agents/agents/` (`doc_drift_checker.md`, `heap_safety_reviewer.md`, `x10a_decode_reviewer.md` — `tools: [read_file]`, `commandExecutionPolicy: "off"`, `inheritMcp: false`) require effective read-only runtime permissions, `base_sha`, `head_sha`, scope, raw diff, and separate local changes without author conclusions.
- Canonical surfaces: `AGENTS.md`, `.agents/skills/`, `.agents/agents/`, `.agents/hooks.json`, `tools/agent-hooks/`. Never add `AGENTS.override.md` or duplicate user-global skills here. Project branches use the `agent/` prefix. `$heap-safety-review` is a gate record supplied by `heap_safety_reviewer`.

| Skill / review record | Required scope |
|---|---|
| `$project-review`, `$domain-review` | Every ordinary PR/merge (includes `docs/FEATURES.md` & `docs/ESP_IDF_MATRIX.md` sync; sole CI-attested Renovate exception in [CONTRIBUTING.md](CONTRIBUTING.md#pull-requests)) |
| `$skill-audit` | Before PR creation/push (`scripts/run-agentic-setup-audit.sh`) and setup modernization |
| `$heap-safety-review` | HTTP, MQTT, OTA, TLS, JSON, X10A publish, polling, or allocation changes |
| `$schematic-review`, `$ui-use-case-review`, `$absence-review` | Matching schematic, UI, or optional-source changes |
| `$diagnostic-evidence-review` | Diagnoses, thresholds, primary evidence, or owner-facing docs/UI copy changes |
| `$ui-gif` | Mechanical freshness (hard merge block) + visual review when GIF/stamp changes |
| `$pr-hygiene-review` | PR creation and ordinary merge (privacy & English check) |
| `$ota`, `$flash-esp32`, `$deploy-prod` | Explicitly requested local OTA, USB flash / pre-merge bench test, or production promotion |
| `$add-logic-test`, `$device-triage`, `$renovate-review` | New `main/logic/` tests, live/issue triage, Renovate PR checks |

## Sources of truth & attribution

Read only task-relevant docs (index in `docs/README.md`: `ARCHITECTURE.md`, `API.md`, `X10A_PROTOCOL.md`, `REGISTERS.md`, `MODBUS_PROTOCOL.md`, `FEATURES.md`, `PLANT.md`, `MQTT.md`, `MCP.md`, `DIAGNOSTICS.md`, `DESIGN.md`, `BOARDS.md`, `SECURITY.md`, `MAINTENANCE.md`, `CONTRIBUTING.md`, `test/README.md`). One authoritative owner per topic; always use full project name `daikin-altherma-esp32`. When reusing material in another project, preserve copyright/license notices and credit [daikin-altherma-esp32](https://github.com/0Bu/daikin-altherma-esp32) (informational, adds no MIT conditions).

## Build, hardware, signing & gates

- **Build (`esp32s3`):** Always use `scripts/idf-docker.sh` (pinned ESP-IDF); never substitute host SDK. On macOS, Docker has no USB passthrough: use host `esptool`, bind board by unique MAC (`esptool chip-id`). Pin defaults: Seeed XIAO ESP32-S3 RX=44/TX=43; M5Stack AtomS3 Lite RX=1/TX=2.
- **Secrets & signing:** Never read/print/copy/stage `*.pem`, `*.key`, credentials, or `.git-credentials`. Use `scripts/gh-with-git-credentials.sh` for canonical PR creation and REST CAS squash merges (`gh pr merge`, GraphQL, and MCP merges are blocked). Sign only via an explicitly authorized unchained `espsecure.py sign_data`/`sign-data --keyfile` call; images require Secure Boot v2 signing (`scripts/require-signed.sh` before every flash).
- **NVS & OTA:** Preserve NVS at `0x9000` (`build/flash_args` skips `nvs` and `coredump`). Official OTA promotion uses direct unchained `scripts/production-ota-gate.py`; local dev OTA uses `scripts/dev-ota-upload.py` on saved `dev`. Direct `/ota/update` writes are forbidden; cumulative dev-changelog overflow during `$deploy-prod` authorizes existing release `workflow_dispatch` for the validated main head.
- **Deterministic gates (`test/README.md`):** Run `scripts/run-mock-tests.sh --coverage`, `scripts/run-sanitizer-fuzz-tests.sh`, `scripts/run-runtime-integration-tests.sh`, `scripts/run-format-check.sh`, `scripts/idf-docker.sh idf.py build`, applicable surface audits (`run-contract-tests.sh`, `run-domain-audit.sh`, `run-ui-use-case-tests.sh`, `run-browser-render-tests.sh`, `run-pr-hygiene-audit.sh`, `run-skill-audit.sh`, `run-ui-gif-audit.sh`, etc.), and [local release checks](docs/MAINTENANCE.md#local-release-checks) before push. Watch CI with bounded `run watch`.
- Pure logic belongs in IDF-free `main/logic/` headers with `CHECK` in `test/test_logic.cpp`. Do not hand-edit generated tables under `main/def/` (use `overlay.hpp`; `homehub.hpp`, `altherma4.hpp`, `protocol_s.hpp` are curated).

## Firmware & runtime invariants

- **Data sources:** X10A, read-only HomeHub Modbus, and ENV III are independent instruments; never merge them or fabricate values/timestamps from missing/stale data. Re-detect X10A model each boot; commit config atomically per owner. Diagnosis persistence requires reboot proof.
- **Memory & concurrency:** Binding limit is the **largest contiguous internal block** (not total free/PSRAM). Stream large HTTP/discovery responses; keep HTTP exception boundaries returning 503 on OOM; task loops catch OOM, log once, retain last good state, and delay. Never allocate while holding a raw mutex (stage outside critical sections, swap/move, or use RAII locks). Watch stack budgets (`< 1 KiB` free needs action). HTTP is trusted-LAN only; setup AP is provisioning-only.
- **Diagnostics & privacy:** Use `$device-triage`, check `last_crash.fault`/reset reason first, redact reports via `main/logic/redact.hpp`, treat coredumps as private raw memory, and keep visible diagnoses bounded across all shipped UI locales.
- **PR & `main` hygiene:** Verify checkboxes against exact current head SHA (`CONTRIBUTING.md`). Keep history linear; prefer fresh `agent/` branches off `origin/main` and fast-forwarding clean `main` after merges.
