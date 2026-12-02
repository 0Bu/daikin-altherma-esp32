---
name: skill-audit
description: Audit canonical skills and reviewers against daikin-altherma-esp32 repository contracts. Report drift by default; synchronize checklists and partition claims with scripts/run-skill-audit.sh --optimize only when repository edits are explicitly authorized.
---

> **Canonical runner-neutral skill.** Read [`AGENTS.md`](../../../AGENTS.md) before acting.
> Invoke as `$skill-audit`. Activation is read-only; `--optimize` requires explicit edit authorization.

# skill-audit — keep skills and reviewer prompts honest against the project

## What counts as drift

`SKILL-DRIFT` exists only where `.agents/skills/*/SKILL.md` (plus `references/`) or `.agents/agents/*.toml` contradicts ground-truth code, config, scripts, or docs:
- a **wrong number** — partition offset (`nvs@0x9000`, `otadata@0xf000`, `phy_init@0x11000`, `coredump@0x12000`, `ota_0@0x20000`, `ota_1@0x210000`, `history@0x400000`), 8 MB flash, slot size `0x1f0000`, `sys.max_alloc >= 10000`, pins (Seeed XIAO ESP32-S3 RX=44/TX=43, M5Stack AtomS3 Lite RX=1/TX=2).
- a **removed/renamed symbol** — endpoints (`/status`, `/values`, `/diag`, `/coredump`, `/crash/dismiss`, `/ota/update`, `/detect`), MCP tools, NVS keys, Kconfig options, paths, scripts, functions.
- a **stale set or broken pointer** — target `esp32s3`, supported boards, script/hook mismatches, or 404 links.

Style/wording preferences are not drift. Always cite the contradicted project fact.

## Audit workflow (single read-only pass)

0. **Step 0 — pin the baseline.** Record target SHA, comparison base, and separate local diff/untracked scope; refresh remote refs when available.
1. **Enumerate dynamically.** Read every `.agents/skills/*/SKILL.md` (and affected `references/`) and `.agents/agents/*.toml`; inventory `AGENTS.md`, `.agents/hooks.json`, `tools/agent-hooks/`, `scripts/`, `main/`, `partitions.csv`, `main/idf_component.yml`, `version.txt`. Mandatory gates must stay in `SKILL.md` (never hidden in `references/`).
2. **Verify claims.** Run `scripts/run-skill-audit.sh` and cross-check numbers, paths, pins, endpoints, and boundaries with read-only reads/searches (`rg`). Never contact live devices or mutate state.
3. **Report and stop.** Output ✓ or `SKILL-DRIFT` + exact fix per skill/reviewer. If clean, provide the proposed gate stamp (`git rev-parse --short=12 HEAD`) without editing the PR.

Separately authorized fixes may run `scripts/run-skill-audit.sh --optimize` (which syncs inventory/partition claims and re-runs read-only validation), followed by independent review. Note: `check_skills.mjs` validates restricted `name`/`description` YAML frontmatter, links, pins, endpoints, and partition offsets, while `tools/agent-config/` checks reviewer TOML syntax and exact inventory; prose accuracy beyond those patterns requires reading the sources.

## Per-target checklist (what each skill/agent must stay true to)

Discover the list at runtime (step 1); this is the authoritative map of what each current
skill/reviewer asserts:

**Skills** (`.agents/skills/`):

- **`$absence-review`** — verifies graceful degradation when optional sources (MQTT, HomeHub Modbus, ENV III, circulation witness, X10A) are absent/unconfigured, including safe mode. Verify against `main/logic/history.hpp`, `main/logic/redact.hpp`, `tools/absence/selftest.sh`, `scripts/run-contract-tests.sh`, `scripts/run-ui-use-case-tests.sh`. Absence must render as `—` or omit (never zero/substitute data).
- **`$add-logic-test`** — pure IDF-free logic under `main/logic/` (`crc.hpp`, `convert.hpp`, `registers.hpp`, `config_model.hpp`, `discovery.hpp`) with `CHECK` in `test/test_logic.cpp`, verified via `scripts/run-mock-tests.sh` and `scripts/run-sanitizer-fuzz-tests.sh`.
- **`$agentic-setup`** — reviews/modernizes agent support; pre-push `scripts/run-agentic-setup-audit.sh` reuses config and skill audits without a model turn or review stamp.
- **`$bug-triage`** — frozen external issue triage. Verify against `scripts/gh-with-git-credentials.sh`, `main/logic/hexdump.hpp`, `main/logic/redact.hpp`, `docs/REPORTING.md`, `docs/SECURITY.md`, `scripts/run-mock-tests.sh`, `scripts/run-domain-audit.sh`. Never request coredumps publicly; check `last_crash.fault` first.
- **`$deploy-prod`** — production delivery via literal one-line `scripts/production-ota-gate.py` (`--confirm-bench bench --install-bench`, then `--confirm-production production --execute`), exact 40-hex commit SHAs, 64-hex app SHAs, rollback/probation checks, and roll-forward recovery (direct `/ota/update` and `downgrade=1` in `main/logic/version_cmp.hpp` are blocked).
- **`$deploy-test`** — pre-merge USB bench test via `scripts/idf-docker.sh`, host Secure Boot v2 signing (`$OTA_SIGNING_KEY_FILE`), `scripts/require-signed.sh`, `@flash_args` skipping `nvs@0x9000`, `esptool chip-id` MAC match, `scripts/verify-device-health.sh`, `$device-triage`, and `CONFIG_APP_RETRIEVE_LEN_ELF_SHA=9` vs full artifact hash.
- **`$device-triage`** — live device triage via `/status`, `/values`, `/diag`, `/coredump`, `/crash/dismiss`. Check `last_crash.fault` first, distinguish orphan dumps, and decode with matching ELF via `scripts/decode-coredump.sh`.
- **`$diagnostic-evidence-review`** — binds diagnoses to sources and rules via `scripts/run-diagnostic-evidence-audit.sh`, `main/logic/checkup.hpp`, `docs/REGISTERS.md`, `docs/DIAGNOSTIC_EVIDENCE.md`.
- **`$domain-review`** — value/converter correctness via `scripts/run-domain-audit.sh`, `main/logic/convert.hpp`, `main/def/`, `docs/REGISTERS.md` §3/§5, `tools/domain/selftest.sh`.
- **`$feature-docs`** — keeps `docs/FEATURES.md` and `docs/ESP_IDF_MATRIX.md` synced against `main/CMakeLists.txt`, `sdkconfig.defaults`, `partitions.csv`, `main/logic/*.hpp`, `scripts/run-esp-idf-matrix-audit.sh`.
- **`$flash-esp32`** — host USB flash (`esp32s3`) via `scripts/idf-docker.sh`, `scripts/require-signed.sh`, `esptool chip-id` MAC identity, preserving `partitions.csv` (`nvs@0x9000`).
- **`$ota`** — quick signed local `/ota/upload` via `scripts/dev-ota-upload.py` on saved `dev` without requiring a source receipt ([Local dev OTA tests](../../../docs/MAINTENANCE.md#local-dev-ota-tests)); one upload per signed image plus reboot/probation verification.
- **`$pr-hygiene-review`** — checks commits/PR prose for privacy and non-English text via `scripts/run-pr-hygiene-audit.sh` and `tools/pr_hygiene/audit_exceptions.txt`.
- **`$project-review`** — whole-firmware coherence: doc drift (`AGENTS.md`, `docs/README.md`, `docs/ARCHITECTURE.md`), HTTP 503 on OOM/no giant strings, host tests, `esp32s3` target constraints.
- **`$renovate-review`** — separates CI-attested Renovate runner pin-line automerge from manual firmware bumps (`esptool-js`, `espressif/esp-idf`) requiring hardware validation.
- **`$schematic-review`** — SVG schematic review via `scripts/run-schematic-audit.sh`, `main/www/index.html`, `main/www/style.css`, `main/www/js/schematic.js`, `docs/DESIGN.md`.
- **`$skill-audit`** — this skill: keeps all skills and reviewer prompts honest against repository facts.
- **`$ui-gif`** — dashboard recording audit via `scripts/run-ui-gif-audit.sh`, `scripts/record-dashboard-gif.sh`, `tools/uigif/scenes.js`, `docs/media/dashboard.gif`.
- **`$ui-use-case-review`** — UI interaction review via `scripts/run-ui-use-case-tests.sh`, `scripts/run-ui-localization-audit.sh`, `scripts/run-browser-render-tests.sh`.
- **`$user-docs-review`** — English-only user documentation review via `scripts/run-user-docs-audit.sh` and `docs/DIAGNOSTICS.md`.

**Reviewers** (`.agents/agents/`):

- **`doc_drift_checker`** (`.agents/agents/doc-drift-checker.toml`) — checks consistency between `AGENTS.md` and `docs/`, verifying `base_sha`/`head_sha`, `HEAD`, committed range, and separate local changes.
- **`heap_safety_reviewer`** (`.agents/agents/heap-safety-reviewer.toml`) — checks contiguous heap limits, streaming, task-loop OOM recovery, raw-mutex/RAII locking, stack budgets, and 503 on OOM without claiming missing ELF/hardware evidence.
- **`x10a_decode_reviewer`** ([profile](../../agents/x10a-decode-reviewer.toml)) — checks X10A/Modbus decoding, converter IDs, sign/scale, byte layout, and source/reply identity against `docs/REGISTERS.md` and `docs/MODBUS_PROTOCOL.md`.

## Self-analysis and push gate

1. Self-audit against discovered `.agents/skills/`, `.agents/agents/`, `partitions.csv`, `main/` endpoints, and board pins; distinguish mechanical checks from manual source review.
2. Activate the native [`.githooks/pre-push`](../../../.githooks/pre-push) hook (`git config --local core.hooksPath .githooks`, per [`CONTRIBUTING.md`](../../../CONTRIBUTING.md)) -> [`require-pr-gates.sh`](../../../tools/agent-hooks/require-pr-gates.sh).
3. Before pushing to an open PR from a clean `HEAD` commit, stamp `$skill-audit` and `$pr-hygiene-review` in the PR body using bare `git rev-parse --short=12 HEAD`:
   ```text
   - [x] `$skill-audit` clean — push gate @ <short-sha>
   ```
   Initial branch pushes (no open PR) pass after PR lookup confirms absence and local checks pass; an audit request alone never authorizes PR-body edits.
