---
name: feature-docs
description: Keep docs/FEATURES.md and docs/ESP_IDF_MATRIX.md in sync when a new platform feature lands — a new ESP-IDF component, an sdkconfig capability, an HTTP/OTA/security/network/diagnostic mechanism, a new logic/ header, or a stub becoming real. Use after implementing or changing a technical feature, before opening the PR.
---

# feature-docs

## Authorization boundary

Treat review and audit work as read-only unless the user explicitly asks for a change. Do not edit
files, update GitHub state, merge, flash, deploy, clear evidence, or mutate a live system merely
because this skill activated. When a mutation is explicitly requested, keep it within that scope and
report analysis, changes, and verification separately.

[`docs/FEATURES.md`](../../../docs/FEATURES.md) is the platform-level catalog of what this firmware
does; [`docs/ESP_IDF_MATRIX.md`](../../../docs/ESP_IDF_MATRIX.md) holds the source-linked ESP-IDF
component, managed dependency, active-config, and official Espressif link inventory (companion to
[`project-review`](../project-review/SKILL.md) and
[`doc_drift_checker`](../../agents/doc-drift-checker.toml)).

**FEATURES.md must never overstate the firmware.** Every `✅`/`🧪` claim must point to backing code;
incomplete items stay `🟡`/`🔭` with the TODO named. When in doubt, downgrade.

## When to run

Review after changes to components/dependencies, `CONFIG_*` defaults, HTTP routes,
OTA/security/network/diagnostic mechanisms, MQTT/HA entities, pure logic, or partition layout. Read
the actual diff and production path; if none changed, leave the catalog untouched.

## Steps

0. **Step 0 — pin the baseline.**
   Record `git rev-parse HEAD`, the intended comparison base, and `git status --short` before
   auditing. For a PR, verify the checkout matches the exact target PR head (`git fetch origin` when
   needed). For local work, include tracked changes and intended untracked files in the report;
   preserve unrelated user changes. Stamp a merge pass only at the committed PR head.
1. **Diff the surface.** Inspect
   `git diff <base>...HEAD -- main/ sdkconfig.defaults partitions.csv scripts/ .github/` (plus
   `git diff HEAD -- ...` and untracked files for local work) and read the new code.
2. **Locate the record.** Update the matching stable row in `docs/FEATURES.md` (add an ID only for a
   distinct capability; never renumber or reuse IDs). Update `docs/ESP_IDF_MATRIX.md` if the ESP-IDF
   surface changed.
3. **Write the entry code-verified — and short.** State what the feature does in **one short row**
   with repo-relative links (relative to `docs/`, e.g. `../main/wifi.cpp`), an honest status
   (`✅` shipping / `🧪` host-tested logic / `🟡` partial / `🔭` planned), and exact source values
   (prefer omitting volatile counts over guessing). Omit issue backstory, field-by-field API lists
   (`docs/API.md`), architecture rationale (`docs/ARCHITECTURE.md`), and per-header comments—link the
   topic owner instead.
4. **Promote, don't just append, when a stub goes real.** When a `🟡` or `🔭` item (e.g.
   `main/def/altherma4.hpp` scaling acceptance in row 106) graduates, update its status label in
   `docs/FEATURES.md`, promote any matching `docs/ESP_IDF_MATRIX.md` row, and delete the pending/planned
   wording.
5. **Keep topic owners authoritative.** Locate owners via [docs/README.md](../../../docs/README.md)
   and update/link them instead of copying contracts into `FEATURES.md`. Apply
   [project-review's consistency and concision checklist](../project-review/SKILL.md#documentation-consistency-and-concision)
   across affected docs and code.
6. **Verify.** Confirm relative links (`](../…)`) resolve, `scripts/run-esp-idf-matrix-audit.sh`
   passes (plus `tools/esp_idf_matrix/selftest.sh` if the checker changed), `scripts/run-mock-tests.sh`
   passes if `logic/` counts changed, and no `✅`/`🧪` claim is unbacked or shipped feature left `🔭`.
7. **Keep the framing hooks current.** Leave the opening status legend and closing pointer in
   `docs/FEATURES.md` intact.

## Self-analysis and prose self-optimization

Before recording the pass:
   - **Conciseness budget audit:** Verify changed prose uses one concise feature row with detailed
     contracts linked from their owners; reject tutorials and issue backstory.
   - **Prose review:** Fix obsolete remarks or redundant explanations near changed entries only within
     authorized doc edits.
   - **Link and count validation:** Re-check links relative to `docs/`, external links, and cited
     counts against source.

## Guardrails

- **Verified catalog, not tutorial or archive.** Keep entries descriptive, concise (when editing an
  existing row, leave it no longer than found), and never claim an unbacked `✅`.
- **Stable keys & structure.** Never renumber/reuse IDs or rename/restructure `docs/FEATURES.md`
  without checking inbound links (`AGENTS.md`, `README.md`).
- **Project naming.** Use `daikin-altherma-esp32`; do not name other projects here (README credit is
  the sole exception). A shipping label proves implementation, not behavior on a specific heat pump.

## Recording the pass (merge gate — no file marker)

[`require-pr-gates.sh`](../../../tools/agent-hooks/require-pr-gates.sh) and CI enforce this
conditional gate from the canonical technical-feature path filter (firmware, tests, build/policy
workflows, and selected build/signing/stack/runtime/browser/OTA scripts). A PR label never overrides
the filter, and the `renovate.yaml` runner-pin exception does not suppress an applicable
`$feature-docs` record.

After verifying `docs/FEATURES.md` and `docs/ESP_IDF_MATRIX.md` match code (even when no catalog edit
was needed), tick and SHA-stamp the PR body at the exact reviewed head:

```
- [x] `$feature-docs` synced — merge gate @ <short-sha>    # <short-sha> = git rev-parse --short=12 HEAD
```

Update the PR body via
`scripts/gh-with-git-credentials.sh --repo github.com/0Bu/daikin-altherma-esp32 pr edit <pr> --body-file <absolute-physical-temp-path>/review-body.md`.
Any new commit invalidates the stamp. The gate fails closed on unreadable GitHub state.
