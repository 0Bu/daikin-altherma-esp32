---
name: absence-review
description: Review firmware and web UI behavior when the MQTT broker, HomeHub, ENV III or X10A is unconfigured, removed or unreachable, including safe mode. Run the deterministic absence matrix and review source ownership and visible states. Use after optional-source changes. Report by default. Apply fixes only when requested.
---

# absence-review

## Authorization boundary

Read-only by default (see [AGENTS.md](../../../AGENTS.md#authorization-boundary)).

## Step 0 — pin the baseline

Record `git rev-parse HEAD`, comparison base, and `git status --short`; verify checkout matches the exact PR head and fail fast on divergence.

## 1. Run the deterministic half

```bash
scripts/run-contract-tests.sh      # includes test_source_absence_contract.mjs (firmware invariants)
scripts/run-ui-use-case-tests.sh   # includes test_ui_absence_matrix.mjs      (browser behaviour)
tools/absence/selftest.sh          # prove the matrix still catches the defects it was built for
```

The selftest is not optional when you have touched either test file. Both halves are assertions
about **text and rendered markup**, and a regex that stops matching the code it describes goes
**green**, not red — a broken check and a correct one look identical. `tools/absence/selftest.sh`
re-seeds each shipped defect into a throwaway tree and fails if any survives; it has already caught
one of its own checks written so that it could never fire.

## 2. Judge what the matrix cannot

The matrix walks the states it knows. It cannot tell you whether a NEW source is in it, whether an
absence is *honest*, or whether changed translations carry the same meaning. Derive all shipped
locales from `UI_LANGS` in `main/www/js/i18n.js`, including `main/www/locales/`. See
[prior source-absence failure examples](references/absence-failures.md) for historical defect patterns, and work through these.

### 2.1 Is every optional source in the matrix?

List what the diff touches, then check `test/test_ui_absence_matrix.mjs`'s `REMOVE` table. A source
added without an entry there is a source whose absence nobody has walked. The entry must be written
in the shape `http_status.cpp` **actually emits** for that removal — a fixture that guesses is a test
of the guess.

### 2.2 Does removing one source remove only ITS derived artefacts?

This is the question the board-trend defect answers wrongly, and the one to ask hardest. For the
source in the diff, enumerate what is DERIVED from it and confirm each is retired **with** it and
nothing else is:

| Derived from a source | Retired by | Must survive |
|---|---|---|
| 24-hour trend ring | its own reset (`history_*_reset`) or a reboot | every other source's ring |
| `/status.history.*rows` entry | the source's `enabled`/`configured` gate | the board's own trends |
| retained MQTT topic | an explicit empty retained publish | every other topic |
| HA discovery config with established ownership | an explicit retraction before any replacement | other entities |
| a checkup verdict's evidence | `checkup_dhw_reset()` and friends | the other checks |

Unproven discovery ownership delegates that config's retirement to the
[operator migration](../../../docs/MQTT.md#migrations). Check that raw state still withdraws and
skipped discovery does not claim a deletion or PUBACK.

Two directions fail here, and both have shipped: a derived artefact that **outlives** its source
(a stale ring spliced onto a new one, a retained topic nobody deletes) and an **unrelated** artefact
that dies with it (the board trends).

### 2.3 Is the absence stated as absence?

`logic/history.hpp`'s rule and `feature_gate.hpp`'s DISABLE-NEVER-DEGRADE are the same rule seen
twice: an absent feature is stated **by its absence**, never by an empty chart, a zero, a blank pill
that looks like a reading, or a substituted second-best value. Check:

* an unoffered trend renders **nothing**, not "no readings yet";
* a value that cannot be measured is `—` with a REASON in the inspector, not a stale number;
* a derived figure whose inputs are gone is withheld, not computed from a substitute;
* an absent array is **omitted**, not emitted empty (only absence says "no current reading").

### 2.4 Does the copy name the real blocker?

A row that cannot produce a value must identify the missing prerequisite. Read every changed state string the diff
can reach across **every shipped locale**, and ask of each: is this true when the user has
configured everything except the one thing this names? Verify the complete locale matrix and
report any changed translation whose meaning was not reviewed; key coverage alone cannot prove it.

Watch for the shape that produced two of the five findings — **one word covering two states**.
"Disabled", "waiting", "not available" each read as a single condition and are routinely reached from
two very different ones, only one of which the reader can act on.

### 2.5 Can a task that never STARTED make a configured source read as absent?

`/status` is built on the httpd task and must be truthful even when the task that owns a source was
never created — no broker (`mqtt_ha.cpp` returns before `xTaskCreate`), or safe mode (`main.cpp`
skips every optional consumer). So `configured` must come from the **config**, never from a
task-maintained status struct, and any field that IS task-maintained must not contradict it. The
armed-but-disabled payload is exactly this failure.

### 2.6 Is safe mode visible where it is the cause?

Safe mode removes every optional consumer at once. A card that reports its source's absence without
naming safe mode sends the reader to re-configure something that is already correct. The global
banner helps but does not excuse a per-card lie.

## 3. Apply authorized fixes

When the user requested fixes, fix in the firmware where the answer is a fact about the device, in
the browser where it is a fact about presentation, and in `main/logic/` where it is a rule — with a
`CHECK` in `test/test_logic.cpp`
for the rule, an entry in the matrix for the state, and a seed in `tools/absence/selftest.sh` for any
check you add. Then re-run all three commands in §1 plus `scripts/run-mock-tests.sh`.

## Self-analysis and recording the pass

Before stamping: confirm removing one source leaves unrelated sources/charts/board trends intact, absent sources render as absent (`—` or hidden, never zero/substitute), and stamp bare `git rev-parse --short=12 HEAD` without backticks:
`- [x] \`$absence-review\` clean — merge gate @ <short-sha>` (any later commit re-stales it).
