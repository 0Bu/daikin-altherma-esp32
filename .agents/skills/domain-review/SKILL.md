---
name: domain-review
description: Pre-merge domain-correctness review — are the published values physically right, sensible and authentic? Runs the catalog audit (converters, spec conformance, HA semantics, byte layout) and judges what the audit cannot. Required before every ordinary PR merge; the sole exception is CI-attested Renovate Action-pin-line-only platform automerge.
---

# domain-review

## Authorization boundary

Read-only by default (see [AGENTS.md](../../../AGENTS.md#authorization-boundary)).

## Step 0 — pin the baseline

Record `git rev-parse HEAD`, comparison base, and `git status --short`; verify checkout matches the exact PR head and fail fast on divergence.

## 0b. If the PR has no value surface

Run the audit anyway (§1 — it takes seconds), then look at the diff and confirm it cannot reach a
published value. Ask specifically: does it touch `main/def/`, the converter/register/discovery/
detect logic, the poll/decode glue, `docs/REGISTERS.md`, the profile generators, or a decode `CHECK`?
Does it change a label, a unit, a `type` code, an offset, a converter id, or an enum table? Could it
change *which* profile a unit gets, a Modbus definition/mapping, or source/target/reply identity?
If the honest answer to all of that is no and the audit is
clean, record that — say what you checked, not just "N/A":

```
- [x] `$domain-review` clean — merge gate @ <sha>   (audit clean; diff touches only <X>, cannot reach a value)
```

If any answer is yes, or you are unsure, do the full review below. Being unsure is not a reason to
skip it; it is the reason the gate is unconditional.

## 1. Run the audit (the mechanical half)

```bash
scripts/run-domain-audit.sh     # 0 = clean, 1 = findings, 2 = parse error
```

It runs the **real** converters (`main/logic/convert.hpp`) over the **real** catalog
(`main/def/`) and cross-checks both against the spec tables in `docs/REGISTERS.md` §5 — so there is
no second implementation to drift. Each finding carries a **decode witness**: concrete wire bytes,
what the value *should* read, and what this row makes of it.

| Finding | Means |
|---|---|
| `SPEC-CONV` | The spec names this value; this row decodes it differently. |
| `SPEC-LAYOUT` | On a shared outdoor page, the spec says a different field lives at this offset. |
| `CONSENSUS` | The rest of the catalog decodes this same value differently. |
| `LABEL-UNIT` | One wire field has different physical units across the catalog (entity ID / metric suffix mismatch); evaluated on the adjudicated label (`main/logic/label_override.hpp` clears overrides) and on unit only, not per-family naming. |
| `SEMANTICS` | A non-temperature (valve position, step, pulse count) is typed °C — HA gets a phantom temperature entity. |
| `OVERLAP` | Two rows straddle each other's bytes: one value is fabricated, the other lost. |

**Exit 2 is not a pass** (spec parse failure—audit checked nothing).

A finding is a **question, not a verdict**: [the register catalog](../../../docs/REGISTERS.md#5-register-catalog-per-model)
notes that §5 uses one representative model and families differ. Resolve each against the spec and
a real unit; place proven deviations in `tools/domain/audit_exceptions.txt` with evidence (never
add entries merely to silence a new finding). If the check itself is wrong, fix
`tools/domain/catalog_audit.cpp` and re-run `tools/domain/selftest.sh`.

## 2. Judge what the audit cannot (the half that needs a brain)

Review the five audit blind spots detailed in [domain review background](references/review-background.md#why-the-audit-needs-a-separate-source-review):
1. **Authenticity:** every added/changed row needs provenance from `gen_profiles.py` or a live capture; never hand-edit generated `main/def/` rows.
2. **Converter oracle:** compare `main/logic/convert.hpp` changes directly against `docs/REGISTERS.md` §3 with byte-level `CHECK`s in `test/test_logic.cpp`.
3. **Editable spec:** verify primary evidence behind any changed §3/§5 spec row.
4. **Meaning:** confirm quantity, label, unit, enum order (`OP_MODE`/`IU_MODE`/`ERR_TYPE`), and physically present sensors.
5. **Detection:** trace `main/logic/detect.hpp` and `main/def/signatures.hpp`; detection must rerun every boot without persisting model identity.

For Modbus changes, trace curated HomeHub/native Altherma 4 definitions and snapshot identity against
[the Modbus contract](../../../docs/MODBUS_PROTOCOL.md) with wire examples, manufacturer/capture
evidence, and native scaling limits (X10A and HomeHub stay independent instruments).

## 3. Sanity, physically

Verify physical plausibility on a real heat pump: e.g., a size-1 `conv-105` field (0.0–25.5 °C,
non-negative) cannot represent a real water temperature, and pressure, flow, valve steps, and
capacity codes must match real operating envelopes.

## 4. Verify, don't assert

`scripts/run-mock-tests.sh` must pass, with a `CHECK` in `test/test_logic.cpp` for new decode/format
logic (plus catalog-wide guards such as [`test_convert()`'s `wp_checked` guard](../../../test/test_logic.cpp)).
If the audit itself changed, `tools/domain/selftest.sh` must still catch all four historical bugs.

Report findings by section. **Block merge** on any live audit finding, unsourced value,
unbacked converter/spec edit, or unsourced exception entry.

## Self-analysis and recording the pass

Before stamping: confirm physical plausibility (envelopes, units, converter IDs), verify any `tools/domain/audit_exceptions.txt` entry is hardware-evidenced (never silencing an uninvestigated finding), and stamp bare `git rev-parse --short=12 HEAD` without backticks:
`- [x] \`$domain-review\` clean — merge gate @ <short-sha>` (enforced by [`require-pr-gates.sh`](../../../tools/agent-hooks/require-pr-gates.sh), see [`CONTRIBUTING.md`](../../../CONTRIBUTING.md)).
