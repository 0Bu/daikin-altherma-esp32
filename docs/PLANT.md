# Plant features

These features observe the heat-pump installation, building or surroundings. The firmware has no
heat-pump actuator, Modbus write implementation or MQTT command route. [FEATURES.md](FEATURES.md)
catalogs board/platform capabilities; [DIAGNOSTICS.md](DIAGNOSTICS.md) explains visible results.

## Collection and prerequisites

**Plant diagnostics is off by default**, including migrated configurations. Enable or pause it
under **Settings → Firmware** (`Off`, `X10A`, or `Modbus` when a Modbus gateway is configured).
First opt-in draws an active evidence generation; setting `Off` pauses new checks and circulation
collection while existing X10A and Modbus checkup, DHW, cycling, stop-context, fault, hydronic,
heater-context, `working_figure`, and circulation records continue aging out after 24 hours.
Re-enabling resumes inside the same generation without bridging the paused interval.
`X10A`/`Modbus` chooses which independent store the dashboard card displays while both record, and
the saved circulation mapping remains available when collection resumes. Only a factory reset or
source/endpoint/mapping change clears the affected store. The passive refrigerant observation uses
existing X10A sweeps independently of the setting.

| Feature | Requires diagnostics opt-in | Inputs / boundary |
|---|---|---|
| Rolling checkup | Yes | Separate X10A and HomeHub/Altherma 4 Modbus rolling windows; optional external circulation-power witness. |
| Performance factor & gas comparison | Yes | Separate X10A and HomeHub (`EKRHH`) Modbus 24 h energy/cost windows (`Altherma4`/`Probing`/`Fallback` unsupported); live tariff/currency edits under **Settings → Plant diagnostics** recalculate costs without clearing history ([DIAGNOSTICS.md](DIAGNOSTICS.md#working-figure-observation), [API.md](API.md#plant-diagnostics-and-sources)). |
| Refrigerant heating observation | No | Existing X10A sweep; suitable ordinary heating run. |
| ENV III | No | Supported M5Stack board, enabled/proven I²C mapping. |
| Per-row state age and trends | No | Readable supported source rows; compatible retained history. |

X10A, HomeHub Modbus, ENV III and the MQTT circulation witness have independent identities,
lifecycles and freshness. An unavailable source leaves gaps in history. Only X10A state and discovery
require recent X10A readings. MQTT publication requires a broker connection.

## After upgrading to status schema 2

The upgrade removes the heating-curve diagnosis, its standalone MQTT room-temperature input and
the Open-Meteo forecast. X10A and HomeHub still provide their own room readings where supported.
ENV III continues to measure outdoor temperature, humidity and pressure. The optional DHW circulation
measurement still uses MQTT. See [API client migration](API.md#migrating-api-clients-to-status-schema-2)
and [MQTT migrations](MQTT.md#migrations) for affected integrations.

## Rolling plant checkup (up to 24 h)

The checkup observes unit fault classes, tank cooling, compressor runs, defrost, pressure, flow,
heater activity, and experimental counter changes, plus the rolling 24-hour **Performance factor**
(`working_figure`) and gas-comparison observation (separate from `/status.health` verdicts; updated
live via `POST /set_gas_comparison`). [DIAGNOSTICS.md](DIAGNOSTICS.md) explains the results;
[DIAGNOSTIC_EVIDENCE.md](DIAGNOSTIC_EVIDENCE.md) owns thresholds and claim boundaries, and
[API.md](API.md#performance-factor-observation) defines the `working_figure` fields.

Each completed X10A sweep and eligible full HomeHub/Altherma 4 Modbus poll contributes only the rows it
read to its own store. Integrated state time requires readable endpoints and bounded gaps; a pulse
entirely between polls can still be missed. Five-minute trends cannot reconstruct completed runs or
hourly tank cooling and are not reused as diagnosis evidence. Temporary allocation/TLS pauses preserve
profile capabilities while adding no observed time.

Read-time source age, elapsed lifecycle span and per-signal coverage are separate facts. A stopped
producer cannot retain a current all-clear. Historical findings remain age-bounded; observation-only rows
do not become reassuring health results. Each check reports its own verdict directly;
experimental events stay on their own rows without an aggregate card status or badge,
as explained in [DIAGNOSTICS.md](DIAGNOSTICS.md).

### Evidence population

Cycling uses completed continuously classified heating runs; DHW, cooling, mixed and unfinished
runs cannot dilute that mean. An insufficient heating/classification population remains a neutral
observation with an explicit reason. Defrost uses its own paired compressor/defrost population.
Optional outdoor min/mean belongs only to each accepted population and changes no verdict.

Tank cooling retains completed/high-rate window counts and the greatest one-hour net R5T drop as an
observation only, without raising a project note or severity verdict; pump-active and draw-like
windows retain separate context counts, and completed windows with rates ≥ 0.8 K/h are shown on
the tank chart inside the **DHW tank cooling** diagnosis row. Exclusions explain missing evidence, not a defect. A fresh
filter waits 45 minutes; software restarts carry the remaining settle. Unseen charging can still
affect a later window.

### Optional circulation measurement

Connect an MQTT broker, synchronize the device clock and enable plant diagnostics. In **Settings →
Plant diagnostics → DHW circulation pump**, enter the meter's exact MQTT topic and the JSON paths
for active power in W and its source timestamp. Use a JSON number for whole Unix seconds or a
JSON string for RFC 3339 with a time zone.
**Save** first tests the mapping and requires a fresh usable reading.
See the [MQTT input contract](MQTT.md#circulation-witness-input) for defaults.

The independent circulation witness's broker, topic, value/time paths, maximum age, thresholds and
confirmation time bind the DHW evidence identity. Editing them clears only that check and its
ongoing filter; renaming it does not. Its empty post-edit window says nothing about the tank.

### Reboot and persistence

The window holds **23 completed one-hour buckets plus the pending hour** (at most 24 hours).
**Every boot retires completed `.noinit` diagnosis hours and undated open counters.** Completed
hours restore only from compatible dated history-journal records after clock sync and
**current-boot confirmation of the matching source (X10A profile/link or Modbus
profile/host/port/unit)**. Records bind endpoint, full source/profile scope, diagnostics-consent
generation, consumer-schema/method fingerprint, and CRC
([identity contract](ARCHITECTURE.md#history-and-diagnosis-persistence)); DHW also binds the
circulation configuration (a mismatch clears only its bucket). Old unscoped formats and cached model
guesses are rejected. **Core journal layout 5** requires independent heating/DHW runtime, 60 s
pressure confirmation, and `working_figure` energy/electrical-source buckets, rejecting earlier core
records in full (including completed tank-cooling results). Raw trends, the independent Stop
journal, and the unfinished tank-cooling handoff keep their own compatibility rules.

Late restore adds only hours whose saved labels precede this boot's completed hours; if the wall
clock cannot date live hours in the window, recovery keeps live history and skips saved hours.
Current observations always take precedence for hourly totals; later clock corrections do not renew
assigned monotonic deadlines, and read-time span cannot fabricate coverage. See
[`/status.health.persist`](API.md#history-and-24-hour-checks) for restore outcomes. An explicit
profile/link reset retires pending X10A restore for this boot even if the same profile is reselected;
HomeHub-only edits do not reset X10A, and switching display source (`x10a`/`modbus`) leaves both
histories untouched. Safe mode and pre-opt-in (`diagnostics_generation == 0`) admit no old hours,
whereas booting while paused retains the active generation's compatible flash records for
resumption; unidentified-source empty samples advance time without booking observations.

**A software restart (any `esp_restart()`) tries to save each confirmed source's open hour** —
including OTA installation or rollback, settings saves that restart, WiFi rollback or
Ethernet-to-WiFi fallback, and heap-watchdog restarts. Saving requires: a synchronized clock, a
confirmed matching source (X10A and/or HomeHub/Altherma 4 Modbus), a started diagnostics generation
(enabled, or paused with an open pre-pause hour), no queued reset for that source (circulation-only
resets empty just tank cooling), a writable history journal, and at least one observed second in the
open hour.

The bounded shutdown drain appends the open hour as a dated short record (labelled with its newest
sample's wall-clock hour) after completed hours, skipping if the label is not newer than the newest
completed/journaled hour, or if the drain hits its record budget or cannot take locks. Compatible
restored hours retain counted starts (runs crossing an hour boundary count in the earlier hour); a
compressor already running when observations resume counts no start and records a censored run on
stop. Power loss, crashes, and watchdog panics lose the unsealed diagnosis hour.

The timed chart and exact completed tank-cooling windows persist separately from hourly totals and
restore compatible records within 24 hours after clock sync, source confirmation, and matching
circulation/generation scope (software restarts can make an extra chart save; power loss can lose
uncommitted windows, and a completed tank-cooling window can take its initial temperature from the
preceding bucket). Restored bars are historical observations; freshness requires complete current-boot
inputs. Once a restore or first checkpoint sets the clock anchor, a confirmed clock step withdraws
restored windows and queues a barrier so new windows use corrected time (failing before commit keeps
the prior eligible checkpoint); if flash scan finds damaged barriers, only checkpoints written after
that same damage set qualify for restore until a matching checkpoint is saved.

A software restart can also carry each source's ongoing tank-loss filter via a sealed **one-shot
handoff** (requiring confirmed source/circulation scope, enabled diagnostics, and no pending reset;
**handoff v3 rejects v2**). Power loss, crash, changed source, or incompatible/absent handoff starts
a fresh filter. Adoption books **five seconds plus new-boot uptime through source confirmation as
blind time**; with earlier gaps, exceeding **2 minutes** continuous blindness or **10%** of the
candidate hour discards the carried candidate (not counted in `aborts`, so `aborts` can under-report
restarts). `candidate_s` and `settle_remaining_s` expose carried progress (the 45-minute start hold is
not in `settle_remaining_s`); neither blind nor settling time is observed evidence. Same-boot
journal creation does not prove restoration after power loss.

Browser trends and pinned points have a separate source/boot identity: changing/deleting a source
clears them, older replies cannot restore them, and a reboot starts a new browser lifetime even if
the device later restores saved trends.

<a id="refrigerant-service-observation"></a>
## Refrigerant (heating)

The passive refrigerant observation collects independently of the Plant diagnostics setting, exposing
five base metrics and up to four model-qualified saturation temperature differences with zero
per-model user configuration. Enable **Plant diagnostics** (`X10A`) to see the row in the
Diagnostics card (hidden when displaying `Modbus`). The
[row guide](DIAGNOSTICS.md#refrigerant-service-observation) explains when a window qualifies, what
its readings mean and what remains unknown.

## Optional ENV III climate input

ENV III is an independent accessory with a 10-second cadence and a 30-second fresh-sample bound.
Temperature/humidity (CRC-checked SHT30) and pressure (QMP6988) form one atomic sample. Disabled or
unsupported board selections start no sensor bus/task. Its supported hardware, installation limits
and test-before-persist save sequence are in [BOARDS.md](BOARDS.md#m5stack-env-iii-outdoor-temperature-humidity-and-pressure).

The UI shows an independent outdoor-climate reading/pill, with separate 24-hour history.
It does not replace Daikin's outside-air sensor, enter `/values`, or become a checkup input.
The board cannot discover sensor placement. A sensor near the indoor unit measures indoor air.

A stale/failed sample carries no plausible old MQTT reading; link counters remain. Disabling retracts
its state; HA discovery cleanup follows the [ownership migration rule](MQTT.md#migrations).
Source-specific publication/availability is in [MQTT.md](MQTT.md#env-iii).

## How long a switched row has read that

Eligible flags and fault classes show the age of their current state in the row explainer. A state
already present when first observed has a floored lower bound, such as **OFF ≥ 3 h**; only a
transition witnessed across consecutive readable cycles gets an exact-start duration.

Normal polling cadence counts as observed; known OTA or memory-pressure pauses and a
continuing run's resumed tail count as **blind time**. An unreadable current row shows no age.
Compatible warm resets can carry state ages, with restart and new-boot time through the first poll
also blind. More than two minutes of blindness, including time until the returning sample, starts
a new age. The **v4 format rejects older records**, so an update can restart ages without a plant
state change. State ages have no flash restore after power loss.
P2 overlay ages describe neutral raw ON/OFF bits, not undocumented polarity or trigger meaning.
No threshold or plant-health verdict is inferred from an age.

Implementation entry points: [`checkup.cpp`](../main/checkup.cpp),
[`working_figure.hpp`](../main/logic/working_figure.hpp),
[`gas_comparison.hpp`](../main/logic/gas_comparison.hpp),
[`refrigerant_service.hpp`](../main/logic/refrigerant_service.hpp),
[`env3.cpp`](../main/env3.cpp), [`state_dwell.hpp`](../main/logic/state_dwell.hpp).
Keep feature docs synchronized with the
[feature-docs skill](../.agents/skills/feature-docs/SKILL.md).
