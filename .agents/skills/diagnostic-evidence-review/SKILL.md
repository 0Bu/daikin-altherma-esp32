---
name: diagnostic-evidence-review
description: Review daikin-altherma-esp32 plant diagnoses, primary source citations, firmware thresholds, claim boundaries, English-only user documentation, and localized UI diagnosis copy across all shipped UI_LANGS. Required whenever diagnosis rules, evidence, docs/DIAGNOSTICS.md, docs/DIAGNOSTIC_EVIDENCE.md, or owner-visible UI/help copy change.
---

# Diagnostic Evidence & User Docs Review

## Authorization boundary

Read-only by default (see [AGENTS.md](../../../AGENTS.md#authorization-boundary)). Review-only runs never refresh audit fingerprints or edit prose.

## Step 0 — pin the baseline

Record `git rev-parse HEAD`, comparison base, and `git status --short`; verify checkout matches the exact PR head (`git fetch origin` when available) and include separate local/untracked scope for local work. Stamp merge passes only at the committed PR head.

## 1. Run mechanical gates before editing stamps

```bash
scripts/run-diagnostic-evidence-audit.sh
scripts/run-user-docs-audit.sh
```

Treat `E010` / `U010` as a review request, never permission to re-stamp immediately. Never weaken audits or edit fingerprints by hand.

## 2. Diagnostic evidence & primary sources

1. Trace every affected result in code (`main/logic/checkup.hpp`, `main/checkup.cpp`, `main/hp_poll.cpp`, fault/retry mappings, `/status.health`, `CHECKUP_ROW`, evidence fields) — derive behavior from code, not old prose.
2. Keep [`docs/DIAGNOSTIC_EVIDENCE.md`](../../../docs/DIAGNOSTIC_EVIDENCE.md) aligned per stable wire id with: **External evidence**, **Firmware rule**, **Project boundary** / **Experimental boundary** (when filtered/heuristic/experimental), and **Not established**.
3. Re-open changed external sources in priority order: official Daikin manual for the named model (title, models, doc number, revision, section, HTTPS URL) → official regulation → peer-reviewed research (DOI/URL). Reject forums, snippets, blogs, or other projects' thresholds as authority; update source-check dates only after opening sources.
4. **Preserve claim strength:** `manufacturer limit` only when stated by the exact model-family document; decoded X10A mappings are `project evidence`; project thresholds are `project heuristic`; undocumented counters remain `experimental`. Never turn missing/stale/`CHECKING` evidence into `OK`, infer one root cause from ambiguous patterns, or equate one `OK` row with a healthy plant.

## 3. Owner-facing docs & localized UI copy

1. For every owner-visible diagnosis/status change, keep aligned: `main/logic/checkup.hpp`, `main/checkup.cpp`, `main/www/js/dashboard.js`, `main/www/js/history.js`, `main/www/js/i18n.js`, every external locale in `main/www/locales/` listed by `UI_LANGS` (including `MODEL_DESCRIPTION_I18N`), [`docs/DIAGNOSTICS.md`](../../../docs/DIAGNOSTICS.md) (preserve `<!-- user-docs: health_* -->` markers; no **What you can do** / per-diagnosis action recommendations), `docs/DIAGNOSTIC_EVIDENCE.md`, and `test/test_ui_checkup.mjs`.
2. Answer four questions in order for a homeowner (introduce plain words before abbreviations, e.g. "electric backup heater (BUH)"):
   1. What did the board observe or count?
   2. What does this status mean for this one check?
   3. What can the result not establish?
   4. Where is the complete evidence or reporting flow ([`docs/REPORTING.md`](../../../docs/REPORTING.md))?
3. Keep all `docs/` prose strictly English; check changed `UI_LANGS` translations semantically for equal claim strength (key coverage alone does not prove meaning; report any unreviewed translation limits).

## 4. Close the review (authorized updates only)

```bash
scripts/run-diagnostic-evidence-audit.sh --update
scripts/run-diagnostic-evidence-audit.sh
tools/diagnostic_evidence/selftest.sh
scripts/run-user-docs-audit.sh --update
scripts/run-user-docs-audit.sh
tools/user_docs/selftest.sh
scripts/run-ui-use-case-tests.sh
```

## Self-analysis and review audit

Before stamping:
1. Verify primary source citations, claim-strength boundaries, four-question owner clarity, English-only `docs/`, and semantic parity across `UI_LANGS` (flagging any unverified live-plant or translation boundaries).
2. Confirm the stamp uses bare `git rev-parse --short=12 HEAD` without backticks: `- [x] \`$diagnostic-evidence-review\` clean — merge gate @ <short-sha>` (enforced by [`require-pr-gates.sh`](../../../tools/agent-hooks/require-pr-gates.sh), see [`CONTRIBUTING.md`](../../../CONTRIBUTING.md)).
