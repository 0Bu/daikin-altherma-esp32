---
name: project-review
description: Review project changes for doc drift, feature/ESP-IDF catalog sync, HTTP memory safety, target/build implications, security, UI runtime continuity, and host coverage. Required before opening or merging every ordinary PR.
---

# project-review

## Authorization boundary

Read-only by default (see [AGENTS.md](../../../AGENTS.md#authorization-boundary)).

## Step 0 — pin the baseline

Record `git rev-parse HEAD`, comparison base, and `git status --short`; verify checkout matches the exact PR head (`git fetch origin` when available) and include separate local/untracked scope for local work. Stamp merge passes only at the committed PR head.

## Checklist

1. **Documentation & feature catalog sync.** Apply the consistency/concision rules below to changed docs and code-affected facts. Whenever components, `CONFIG_*`, HTTP routes, OTA/security/network/diagnostic mechanisms, MQTT/HA entities, `main/logic/` headers, or `partitions.csv` change:
   - Update the matching stable row in `docs/FEATURES.md` (one concise code-verified row with repo-relative links, status `✅`/`🧪`/`🟡`/`🔭`; promote `🟡`/`🔭` stubs instead of appending; never renumber/reuse IDs; keep status legend/closing pointer intact).
   - Update `docs/ESP_IDF_MATRIX.md` if the ESP-IDF surface changed and run `scripts/run-esp-idf-matrix-audit.sh` (plus `tools/esp_idf_matrix/selftest.sh` if the checker changed).
2. **Memory safety.** HTTP handlers use try/catch → 503 on OOM, stream large output without giant contiguous `std::string`, size-check JSON/TLS allocations, and never allocate while holding a raw mutex.
3. **Host tests.** Pure logic lives in IDF-free `main/logic/` with a `CHECK` in `test/test_logic.cpp`, and `scripts/run-mock-tests.sh` passes.
4. **Target.** Verify pin defaults, `sdkconfig.defaults`, and `partitions.csv` for `esp32s3`.
5. **Generated data.** Never hand-edit generated `main/def/` profiles; verify changed rows against [`docs/REGISTERS.md`](../../../docs/REGISTERS.md) and converter/CRC outputs against known-good references.
6. **Persistence & source lifecycle (when affected).** Trace field-owned commits, rollback, concurrent writers, journal compatibility, and target/reply identity with concrete failure witnesses (host creation is not reboot proof).
7. **Security & delivery (when affected).** Review parsing/provisioning boundaries, redaction, dependency/tool execution, signing/installer provenance, and trusted-base CI/credential handling with an independent security pass.
8. **UI runtime (when affected).** Require the [live-polling review](../ui-use-case-review/SKILL.md#3b-review-continuity-under-live-polling) in the pinned headless-container path (Chromium + WebKit iPad touch/paint; static snapshots/GIFs cannot prove responsiveness).

## Documentation consistency and concision

- Trace changed claims to current code/evidence; resolve contradictions across docs, `AGENTS.md`, and skills.
- Keep complete contracts in their [docs/README.md](../../../docs/README.md) owner; other pages link rather than copy. Always use full name `daikin-altherma-esp32`.
- Remove obsolete behavior and defect chronology; preserve inputs, units, failure behavior, safety conditions, provenance, and claim limits. Check relative links/anchors and route owner-facing diagnosis/evidence copy through `$diagnostic-evidence-review`.

Report findings grouped by section; contradictions, unjustified duplication, unbacked `✅`/`🧪` claims, and untested logic block a clean review.

## Self-analysis and review audit

Before stamping:
1. Verify HTTP OOM boundaries (503, streaming, no raw-mutex allocation), `docs/ARCHITECTURE.md` / `docs/API.md` / `docs/FEATURES.md` / `docs/ESP_IDF_MATRIX.md` sync, and resolved relative links.
2. Confirm the stamp uses bare `git rev-parse --short=12 HEAD` without backticks: `- [x] \`$project-review\` clean — merge gate @ <short-sha>` (enforced by [`require-pr-gates.sh`](../../../tools/agent-hooks/require-pr-gates.sh), see [`CONTRIBUTING.md`](../../../CONTRIBUTING.md)).
