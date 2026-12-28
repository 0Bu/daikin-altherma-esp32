# Plant diagnostics in plain language

<!-- user-docs-contract: 4c847ac502491b662439d0da337f20a518ef342f72f7a1bac7803f4eafe249d3 -->

Plant diagnostics **reads measurements and counts events; it does not control the heat pump**.
It is off by default (`Off`). Under **Settings → Firmware**, choose **X10A** or **Modbus** for
**Plant diagnostics** to start an evidence window. The firmware records X10A and HomeHub Modbus
into separate 24 h histories. The selector shows the active source. A configured Modbus gateway
can stay active even while it is offline. With a gateway configured, X10A can be selected while it
is connected, has answered within 30 seconds, or still has recorded diagnostic data. If both sources
can be selected, the card uses your saved choice. With no gateway configured, it uses X10A.
Switching between **X10A** and **Modbus** keeps both histories. Choosing **Off** pauses diagnostics
and hides the Diagnostics card. The Model card becomes the default when
available. Existing data ages out as usual. Re-enabling resumes the same 24 h history and starts
any new run or candidate after the pause.
In **Modbus** mode, X10A-only checks (`defrost`, `pressure`, `retries`, and passive
**Refrigerant (heating)**) are unavailable and omitted from the card, while **Performance
factor** switches to the independent affirmatively confirmed HomeHub (`EKRHH`) Modbus window (or
shows **Not supported** on `Altherma4`, `Probing`, or `Fallback` sweeps).

For Modbus on/off signals, only 0 and 1 count as readings. An unexpected value leaves the
state unknown, so a missing compressor reading cannot establish that the compressor stopped.

Select **Diagnostics** below the schematic to show the **Plant diagnostics · 24 h** card.
Every plant diagnosis row lives under **Plant diagnostics · 24 h**; open a row to see its
measurement, embedded 24-hour chart where applicable, and what the result means. Schematic inspectors
show only live readings and normal 24-hour sensor curves. Observation windows can include gaps.
Each row reports its own status directly; there is no aggregate card-header badge or health score
for the installation.

When the browser loses `/status` or holds a cached page during an update, the card withdraws the
old assessment. A fresh status response can still show recorded history while live readings are
missing. A gap in a chart means that the board cannot account for that interval.

## What the statuses mean

Collapsed diagnosis rows show a concrete measurement or notable event (such as an active fault code, an increased protection counter, or a settled target deficit) and stay visually quiet when a check is waiting for coverage, unsupported, or unremarkable (retaining an accessible label). The table below summarizes the underlying firmware assessment states used in the expanded panels and API reports:

| Status | Meaning for this check |
|---|---|
| **OK** | The supported assessment found no notable pattern with the required evidence. It does not certify the installation. |
| **NOTE** | A notable accepted observation or unit-reported warning; it does not identify a defect or cause. |
| **WARNING** | A current unit-reported fault, or pressure confirmed continuously at or below the project's boundary during the window. |
| **CHECKING** | A required day, signal coverage or eligible observation is missing. |
| **MEASURED** | A measurement or event population without enough evidence for a good/bad assessment. |
| **TENTATIVE** | An experimental counter comparison whose complete manufacturer semantics are unknown. |
| **N/A** | The active profile does not supply the required signals. |
| **No data** | The current diagnosis snapshot could not be read. |

A reassuring day-based result needs both the full 24-hour span and at least 90% usable coverage of
its own signals. Current fault state is separate. Missing or stale data on the active source cannot
establish a current all-clear; retained observations can still explain an earlier finding. Firmware
pauses and timeouts reduce evidence without pretending that the profile no longer has the sensor.

Completed hours return after a restart only from compatible dated flash records with current source
confirmation. A planned restart (update or settings save) tries to save the open hour unless it
shares a clock hour with the previous saved hour; other open hours may be lost. Hourly evidence
ages out even when polling stops (see
[retention rules](ARCHITECTURE.md#history-and-diagnosis-persistence)). Changed source identity,
incompatible saved-hour format, or changed measurement definition starts fresh hourly collection for
that source, while switching between X10A and Modbus keeps both histories intact. Trend history keeps separate compatibility rules (see
[PLANT.md](PLANT.md#reboot-and-persistence)).

These are passive ordinary-operation observations. Five-minute trends cannot reconstruct complete
compressor runs, and a day of observations is not a controlled commissioning test.
[DIAGNOSTIC_EVIDENCE.md](DIAGNOSTIC_EVIDENCE.md) separates external facts from project rules;
[REPORTING.md](REPORTING.md) describes available reports.

## What is checked?

<!-- user-docs: health_fault -->
### Unit-reported faults

**In plain language:** The board records supported heat-pump fault, warning and caution states at
second resolution across a rolling 24-hour timeline, together with each episode's fault code, unit
origin when reported, start time, stop status and duration. When no active or recent fault is
present, the collapsed row stays quiet; when an active or past fault is retained, the collapsed
row shows its code with active duration (prefixed with `≥` when episode start was not witnessed) or
time since clearing (`unclear` when episode end was not witnessed, or `Unknown` when stale, falling
back to status text without a code). Expanding the row omits any status summary when no fault or warning is active or retained
(showing only the boundary note below, without a fault-free duration line or bare "none"), and
otherwise shows a hero summary of the status or latest episode (for fault episodes, showing `Start`
as unclear and prefixing durations with `≥` whenever start or stop was not witnessed, e.g. already
active at boot, clipped at the 24-hour edge, or bounded by a gap) and,
only when at least one fault, warning, or caution episode occurred in the recorded 24-hour window,
the 24-hour categorical pill bar (fault-free time in grey, unmeasured intervals hatched, and
distinct colors per fault code), filter chips and a newest-first episode table revealed when you
tap a chip or nearby bar segment.

**Meaning:** A current fault produces **WARNING**. Active warnings/cautions and earlier retained
episodes produce **NOTE**. If current fault rows are unreadable, the board cannot establish that an
earlier fault has cleared. A gap longer than 15 seconds breaks the continuous observation.
An episode can remain in the rolling fault trace after its hourly summary has expired.
If the summary and latest episode disagree about whether a fault is active, the card shows
**Unknown** and keeps the recorded timeline available.

**Important limit:** Showing error and warning codes covers only what the heat pump exposes; short
descriptions are general Daikin hints, and a cleared code does not prove the underlying cause was
fixed. No generic normal target is shown for faults.

**Evidence and limits:** [Unit-reported faults](DIAGNOSTIC_EVIDENCE.md#diagnosis-fault)

<!-- user-docs: health_cycling -->
### Compressor cycling

**In plain language:** Open **Compressor starts** to see how many starts the board recorded in
the last 24 hours. A positive count is a lower bound (`≥`). Zero means no starts were recorded
during readable periods. A blank count means there is no usable count. The card identifies starts
restored after a restart. There is no fixed normal number of starts. With enough evidence the
project considers an average of at least ten minutes across completed space-heating runs long enough.

**Meaning:** The chart shows compressor speed on X10A or the compressor on/off state on Modbus.
When starts with recorded times fall inside the chart window, a gray step line uses the right-hand scale to count them. Gaps,
inferred starts and limited history can make the chart and daily count differ. Amber segments
mark **cycling bursts**. The project groups two or more consecutive completed space-heating runs
shorter than ten minutes with observed pauses of at most thirty minutes. A gap during the pause
or a restart breaks the group.

Tap an hour or an amber group, drag across whole hours, or use the arrow keys to select a period.
The summary and table cover runs overlapping that selection. A run crossing an hour boundary
keeps its full recorded duration. Tap the selection again or press Escape to clear it.
When the 192-record second-resolution trace no longer retains older selected hours or has
incomplete coverage, the selection readout falls back to recorded hourly counts and reports
missing run details or incomplete measurements rather than reporting the compressor off.
An empty table alone cannot show whether the compressor was off. A run may already have been
in progress when recording began; if that earlier run ended inside the selected period with no
new start, the readout says so instead of calling it a continuous run.

On X10A, expand a row under **Start**, **Duration** and **Stop context** to see the preceding
observed pause (up to two hours), the start, the stop or running state, and available temperatures
and flow. A withdrawn compressor request comes from the indoor unit and says nothing certain
about a room thermostat. A below-typical flow compares a run with other recorded flows.
On Modbus or without detailed context, the table shows **Start**, **Stop** and **Duration**.

**Important limit:** Short pauses can fall between five-minute chart samples. The burst markers use
second-resolution event records. Gaps longer than 15 seconds or a restart interrupt run tracking.
The card flags stale inputs and bursts outside the chart history. Signals around a stop can
coincide with it without explaining why the compressor stopped. They cannot establish a hydraulic
fault, a lack of heating demand, or that hot water reached its target.

**Evidence and limits:** [Compressor cycling](DIAGNOSTIC_EVIDENCE.md#diagnosis-cycling)

<!-- user-docs: health_defrost -->
### Defrost events

**In plain language:** Open **Defrost** in **Plant diagnostics · 24 h** to see its 24-hour trend and
assessment. Tap the trend to read the selected interval and state below the chart. The chart shows
observed activity in five-minute blocks. Below the chart, rows show observed starts and the percentage
of compressor running time spent defrosting while both states were readable, followed by status
interpretation and **Normal** context. A dash marks a missing value when the other is available.

The API can report the last start observed within 24 hours (including compatible saved records
restored after a restart), including the heating or hot-water route and outdoor air temperature
when qualified. This detail expires after 24 hours; pausing diagnostics (`Off`) clears the start
transition across the pause, and a factory reset hides it for the rest of that boot even if
erasure fails.

**Meaning:** The displayed count includes all observed starts. A start qualifies for the assessment
when the compressor state is readable immediately before and at the start. If this count differs
or is unknown, the expanded row shows it separately. A start can fall exactly on an hour boundary
and be counted before any duration is known. The project rule
produces **NOTE** at **three or more qualifying starts** and more than **15%** defrost share.
With a readable defrost-state interval, fewer qualifying starts or no eligible runtime gives
**MEASURED**. Supported profiles start in **CHECKING** while a readable interval is missing.
A reassuring assessment requires a full day and 90% paired signal coverage. The row shows
measurements as they become available. Profiles without an X10A defrost signal have no assessment.

**Important limit:** Temperature, humidity and coil icing affect normal defrost needs. This assessment
cannot establish blocked airflow, refrigerant shortage or a sensor defect. The API's outdoor
minimum and mean and the separate live de-icer reading provide context. The assessment also leaves
coil temperature spread and post-defrost recovery open. Geothermal two-phase sensors are distinct
from outdoor air coils.
The route describes the mode and valve signal reported by the controller. Physical valve position,
water flow and tank charging require separate evidence.

**Evidence and limits:** [Defrost events](DIAGNOSTIC_EVIDENCE.md#diagnosis-defrost)

<!-- user-docs: health_pressure -->
### Water pressure

**In plain language:** Open **Water pressure** in **Plant diagnostics · 24 h** to see the 24-hour
X10A chart of 5-minute minimums, any confirmed Low or Critical finding with its lowest reading and
observation time when known, and the assessment rules. A marker highlights the matching X10A sample
when it can be identified in the chart, and selecting a position in the chart shows the assessment
criteria below it.

**Meaning:** The current reading and the lowest confirmed pressure answer different questions.
The row uses only a fresh measurement for the current value. A reading at or below **1.0 bar**
can appear while the duration is still unknown. An earlier finding can remain visible alongside it.

A continuous minute at or below **1.0 bar** produces **NOTE** (*Low*). A continuous minute at or
below **0.5 bar** produces **WARNING** (*Critical*). A brief dip into the critical band cannot set
the minimum of a Low finding. Missing readings interrupt confirmation. The board ignores all-zero
uninitialized hydronic frames. During an upgrade it drops pressure data from saved hours with a
legacy low finding because earlier firmware could repeat an expired minimum. Other observations
from those hours remain available.

**Important limit:** The **1.0 bar** and **0.5 bar** bands and 60-second confirmation are project
diagnostic rules, not universal filling specifications; permitted pressure depends on the exact
Daikin manual and building height. A confirmed low or zero reading does not by itself identify water
loss, air, or a faulty sensor, and a later normal pressure does not erase an earlier confirmed drop
within the 24-hour window.

**Evidence and limits:** [Lowest water pressure](DIAGNOSTIC_EVIDENCE.md#diagnosis-pressure)

<!-- user-docs: health_heater -->
### Electric backup and booster heaters

**In plain language:** The board separately counts observed active seconds for the water-circuit
electric backup heater (**BUH**) and the tank electric booster heater (**BSH**). In **Plant
diagnostics · 24 h**, the **Electric heaters** row summarizes both runtimes on the collapsed header
and expands (without a duplicate chart; live charts stay in the schematic's BUH and BSH inspectors)
into two separate sections for **Backup heater (BUH)** and **Electric tank heater** (**BSH**) that
are never merged.

**Meaning:** Each section shows that heater's reported 24-hour ON time (**MEASURED** immediately
once readable runtime exists, without waiting 24 h); zero covers only observed intervals, and
missing signals remain absent rather than off. When X10A reports an isolated ON sample without
a timed ON interval, the detail shows the observation and the row withholds a zero runtime.
On **X10A**, each section lists up to three
accompanying contexts (e.g. emergency flag, error status, Silent Mode + mild heating,
defrost/recovery, hot-water route, outdoor band, or compressor stopped) and notes Silent Mode + mild
heating at `>= 900 s` (15 min) accumulated qualified time; unknown inputs stay unknown and incomplete
archives or missing/stale readings are flagged. On **Modbus**, **Electric tank heater** (`BSH`)
shows its 24-hour Modbus runtime brief and **Backup heater (BUH)** shows unavailable (while the
schematic's **BSH** inspector keeps its live headline and timeline **X10A**-only).

**Important limit:** Runtime and context duration establish neither electricity consumed nor
controller reason, necessity, bivalence, or a defect; settings, weather, and schedules can make
heater use intentional. Contexts reflect co-occurrence (not causation), categories can overlap, and
unvalidated archives are marked incomplete (prior validated totals can stay visible same-boot while
new live observations stay separate); full per-category and audit counters stay in `/status`, MQTT,
and device reports.

**Evidence and limits:** [Electric heaters](DIAGNOSTIC_EVIDENCE.md#diagnosis-heater)

<!-- user-docs: health_retries -->
### Protection-limit counter changes

**In plain language:** The collapsed row highlights increases in protection counters or a
sustained heating phase with a measured shortfall of at least 2 K. Expand the row for three
independent X10A observations. Available signals depend on the heat-pump profile.

- **Protection counters** compares up to five counters (discharge temperature, inverter current,
  high and low pressure, inverter heatsink) across readable samples with a known compressor state.
  A non-zero first value is a baseline. A gap or a decrease breaks the comparison. A witnessed
  increase counts even when no whole second has accumulated in the new hour.
- **Limiters** lists observed activity on up to nine channels. A single positive sample establishes
  that a flag was set at that instant. A duration requires paired readings. The row can report
  no observed activity only after each supported channel has usable observation time.
- **Flow target (≥15 min)** compares the water temperature before the backup heater with the main
  leaving-water setpoint after 15 minutes of confirmed space heating at a constant setpoint.
  Gaps over 15 seconds interrupt this phase. A shortfall below 2 K can still mean the water was
  cooler than the target. A missing qualifying phase leaves the comparison open.

**Meaning:** The 30-minute notices distinguish one continuous deficit episode from the total time
a deficit coincided with any limiter. The latter can span several episodes. Both are experimental
project rules. The limiter and target observations can be available even when the profile lacks
protection counters. The row is hidden in Modbus mode. Full channel data remains available through
`/status`, MQTT and device reports.

**Important limit:** Daikin does not publicly document the thresholds or reset rules of these counters. No observed increase does not prove that protection limiting never occurred, and an increase does not establish a fault, exact timestamp, increment count, or cause. Observed limit flags and settled target deficit likewise do not prove heat pump capacity, sizing, energy shortfall, or causation; unthrottled and limiter-active deficit durations are tracked separately (`1,799 s` unthrottled plus `1 s` limited deficit does not trigger a limiter-deficit notice). Missing or held signals remain unknown.

**Evidence and limits:** [Protection-limit changes](DIAGNOSTIC_EVIDENCE.md#diagnosis-retries)

<a id="refrigerant-service-observation"></a>
## Refrigerant (heating)

Enable **Plant diagnostics** (`X10A`) under **Settings → Firmware** and open **Diagnostics** to see
this expandable row (the row is X10A-only and hidden when the card displays **Modbus**). The
observation itself collects ordinary read-only X10A traffic independently of that setting and works
without a service mode. The row and its API object need a detected profile with evaluated signal
coverage in the current boot. The observation sits outside `/status.health` and leaves the six
diagnosis rows and their counts unchanged.

A window admits only fresh same-sweep values with a running space-heating compressor, non-DHW valve,
no defrost, readable normal fault rows, no active profile-provided startup/restart/oil-return/pressure-
equalising phase, and required discharge-temperature, EEV-command and structurally identified
refrigerant-pressure readings. Cooling is excluded because the available pressure-side evidence is
heating-specific. Optional missing comparison data remains an explicit limitation.

| Row status | Meaning |
|---|---|
| **N/A** | The detected profile lacks a required signal. A profile whose only structurally identified refrigerant-pressure reading has no established pressure side counts as lacking one. The collapsed row stays blank. |
| **WAITING** | No suitable ordinary heating run now; recording starts automatically when conditions fit. The collapsed row stays blank. |
| **RECORDING** (`<duration>`) | Continuous fresh observation with the complete optional context. |
| **PARTIAL** (`<duration> · Partial`) | Recording, with optional temperature/pressure-side/outdoor/controller-phase context missing at least once. |
| **PAUSED** | A required reading/condition, expected sequence or profile-declared phase witness ended continuity. The next suitable run begins at zero. The collapsed row stays blank. |

Duration and min/mean/max describe **one uninterrupted window**. The permitted poll gap depends on
profile pages and transport timeout; there is no universal three-second/twenty-minute service rule.
Source-generation changes also reset continuity.

When window data exists, the expanded panel groups the five base metrics along the four physical
circuit stages (**1. Compressor**, **2. High-pressure side**, **3. Expansion valve**, and
**4. Low-pressure side**) with each stage's mean and min/max range. When the detected profile
qualifies at least one derived pair (supported refrigerant correlation plus unique catalog
coordinates for both operands), an additional **Temperature differences (estimated)** section lists
the available signed `K` differences (`Sat. − leaving water (est.)`, `Sat. − indoor liquid (R3T)`,
`Suction − low-side sat. (est.)`, `Discharge − high-side sat.`). Negative differences remain
visible and are never clamped to zero; missing derived pairs never block recording. A pressure or
temperature input that was unreadable during part of the window can have fewer readings than the
total number of sweeps; inline badges call out differing or zero counts, unselected profile inputs
stay labelled **No selected input**, and the full per-metric counts sit inside the collapsible
**Reading counts & limits** section. These counts describe the sample population, not time coverage,
and the range stays unavailable when zero readings qualified. The X10A input shown in the API is
the profile's selected source, which can be unreadable and needs independent physical validation.

**Important limit:** It assigns no normal range, superheat/subcooling target, refrigerant-charge
verdict, full-load state or settling claim. Saturation temperatures use the profile's `conv 405`
correlation and sensor locations on individual units are not separately verified. EEV pulses are a
controller command, not proof of mechanical valve movement. A controlled refrigerant test still
requires the exact model's service procedure and suitable instruments.

**Evidence and limits:** [Refrigerant circuit observation](DIAGNOSTIC_EVIDENCE.md#refrigerant-service-observation)

<a id="working-figure-observation"></a>
## Performance factor

This expandable row is a rolling 24-hour energy observation inside the active diagnostics card,
**not a seventh verdict in `/status.health`**; it stays independent of the six diagnosis rows. It
requires Plant diagnostics opt-in and runs independently on either **X10A** or **HomeHub (EKRHH)
Modbus** (keeping separate 24-hour windows per bus without mixing them).

The firmware integrates useful **Heating + DHW** heat using pure water's specific heat capacity
(`4.186 kJ/(L·K)`) while excluding **Cooling** and passive pump-only standby circulation.
Water–glycol loops have roughly 6–8% lower heat capacity, so pure water slightly overstates heat
output on glycol systems. Signed temperature differences during active operation remain signed so
defrost heat withdrawal and valve transitions stay in the net balance. When tariffs are configured, the observed working figure (AZ = Q<sub>th</sub> / E<sub>el</sub>) is
compared against a reference gas boiler's break-even ratio:

AZ<sub>Break-Even</sub> = (p<sub>elec</sub> / p<sub>gas</sub>) × η<sub>Gas</sub>

Efficiency η<sub>Gas</sub> is fixed at `88%` on the gross calorific value (H<sub>s</sub>) basis of a
modern condensing gas boiler (matching residential gas bills) alongside fixed pure water
(`4.186 kJ/(L·K)`), and only **variable per-kWh energy prices** enter the comparison (fixed annual
chimney sweep, meter rental and base standing charges are excluded). Updating tariffs or currency
recalculates costs and status across existing 24-hour buckets immediately without discarding
collected history.

| Row status | Meaning |
|---|---|
| **Collecting** | Fewer than 2 hours (`7200 s`) of valid paired observations have been collected on the active bus. The collapsed row stays blank while the expanded panel shows elapsed progress toward 2 hours. |
| **Low energy** (API `standby`) | At least 2 hours observed, but net heat is below `1.0 kWh` or electricity is below `0.2 kWh`. The compressor may have run. |
| **Provisional** (API `partial`) | Energy thresholds met, while span is under 24 hours or usable coverage is below 90% (`77760 s`). |
| **Limited** | Full 24-hour window reached, with tank booster (`BSH`) intervals excluded, mismatched backup-heater (`BUH`) electricity/heat boundaries on X10A, or a `> 1.5 K` post-BUH rise (`41 − 40`) during active flow on HomeHub Modbus. |
| **Measured** | Full unlimited 24-hour window without configured tariffs; shows heat, electricity and ratio without a cost verdict. |
| **Cheaper than gas** / **Like gas** / **Costlier than gas** | Full unlimited 24-hour window evaluated against break-even ratio with a uniform `±20%` neutral band across onboard X10A and HomeHub Modbus estimates. |
| **Not supported** | Active X10A profile lacks required flow, water-temperature, valve/mode or electrical-power signals (or CT clamps were detected unwired with no inverter-current fallback), or Modbus runs native `Altherma4`, `Probing`, or `Fallback` sweeps (whose Input `49` flow scaling is unverified). |

Cost figures can be available while the estimate is provisional, limited or stale. The card
withholds the comparison scale and cost verdict in those cases. The neutral range includes both
80% and 120% of the break-even performance factor. Display rounding does not decide the verdict.

On **X10A**, electrical input comes either from X10A CT current sensors (`0x63/14–16`, `0.5 A` steps
assuming `~230 V`, whole-unit scope) or, when unavailable or latched unwired, X10A inverter primary
current (`0x21/0`, assuming `~230 V`, compressor-only scope gated by fresh compressor speed). If
previously unwired CT clamps report all configured phases readable with positive combined current
continuously for `30 s` (including during hot-water runs in `Cooling + DHW` mode), whole-unit CT
metering resumes automatically and retires earlier inverter-only buckets; restored CT and
inverter-only hours are never blended into one scope, and calculation-method updates retire older
energy hours. On upgrades from working-figure method 2 to method 3, X10A and Modbus retain
compatible hourly Checkup counters. Only hours with the current electrical measurement method
and source contribute to the restored energy totals and their displayed span. On X10A profiles
with a dedicated defrost bit, the firmware can still record time, heat and electricity while that
bit is unreadable. The totals include those measurements even though the operating route is
unknown. After an upgrade, older layout-9 method-3 hours on these profiles also retain their
overall measurements. Only confirmed defrost can be assigned to a route in those hours.
With whole-unit CT metering, the breakdown shows confirmed **Standstill** time separately from
**Unconfirmed standstill** time. When the compressor is stopped and the defrost bit is unreadable,
electricity for that interval is included in the total. The standstill row shows a dash for
its energy while any standby time is unresolved. Unclassified intervals with the compressor
running contribute to the overall totals and leave the unconfirmed standstill counter unchanged.

When using inverter primary current (`x10a_inv`), standstill intervals with the compressor off do
not fabricate `0 W` electrical energy or add to paired active energy time; they are tracked
separately as unmeasured standstill time so standstill draw remains honestly unknown (`null`),
while those continuously witnessed standstill intervals still count toward 24-hour window coverage
and completion alongside active running intervals. Whole-unit CT
clamps and HomeHub Modbus include standstill draw in the `idle` breakdown while keeping passive
pump-only residual heat out of heat-pump thermal production; missing compressor status on
compressor-witnessed profiles stays unpairable instead of counting as standstill.

The expanded panel shows the time and energy assigned to **Space heating**, **Hot water (DHW)**,
**Defrost** and **Standstill**. Defrost can withdraw heat from the water circuit on X10A profiles
with a dedicated defrost bit. The four routes can account for fewer hours than the overall
observation, and their energy figures can differ from the totals.

The panel uses heating and hot-water intervals with a fresh outdoor-air or geothermal brine
temperature. A missing or conflicting temperature reading creates a gap. Earlier intervals
still count while they remain in the 24-hour window. At least 2 hours (`7200 s`) and `1.0 kWh`
of confirmed positive heating/DHW production with valid temperatures are needed to show mean
**temperature lift** ($\Delta T_{\text{lift}} = T_{\text{LWT}} - T_{\text{src}}$)
and two energy-weighted **Carnot COP** reference values. The ideal COP uses `0 K / 0 K` offsets. The
heat-exchanger-adjusted COP uses project assumptions of `+2 K` on the sink and `−5 K` on the air or `−3 K` on the
brine source. The percentage beside each COP compares the overall working figure for the period
with that reference. Electricity consumed while the operating route was unknown can change the
percentage even when the reference COP stays the same. The firmware applies no pass or fail
threshold to these percentages.

On **HomeHub (`EKRHH`) Modbus**, the firmware pairs plate-heat-exchanger leaving/return
temperatures (`LWT PHE 40 − RWT 42`) and water flow (`49` `/100`) with Input `51` electrical power
(whose measurement boundary and heater inclusion are left unspecified in Daikin's EKRHH guide),
compressor running (`31`), mode (`38`), 3-way valve (`37`), and outdoor air (`44`). Combined Input
`35` (`Defrost / Restart`) is not booked as unambiguous defrost runtime (signed negative ΔT during
active flow still deducts defrost heat withdrawal from net heat), tank booster `BSH` (`32`)
intervals are excluded, and any `> 1.5 K` post-BUH rise (`41 − 40`) during active flow flags the
window **Limited** (and stays unpairable rather than standstill when the compressor is off).

**Important limit:** This observation uses uncalibrated flow, temperature and onboard electrical
estimates, does not account for glycol heat capacity, fixed utility charges or inverter power
factor, and is neither a seasonal JAZ/SCOP rating nor a billing meter.

**Evidence and limits:** [Performance factor observation](DIAGNOSTIC_EVIDENCE.md#working-figure-observation)

## What the diagnosis cannot do

The card cannot establish refrigerant charge, hydraulic balancing, mechanical wear, the cause of
every consumption period, seasonal efficiency or every sensor/valve's condition. A passive day of
history cannot become a stationary full-load service test. **OK always refers to one bounded check,
never to a guaranteed fault-free installation.**

## Plain-language glossary

| Term | Meaning |
|---|---|
| Compressor | Raises refrigerant pressure and moves heat to a useful temperature level. |
| Space heating | Heat delivered to radiators or underfloor heating. |
| Domestic hot water (DHW) | Tap/shower water stored in the tank. |
| Defrost | A short operating reversal removing outdoor-unit ice. |
| Three-way valve | Directs heating water to the building or DHW tank. |
| BUH | Electric backup heater for the water circuit. |
| BSH | Electric booster heater in the DHW tank. |
| X10A | The service interface read by the ESP32 without controlling the heat pump. |
