# Plant diagnostics in plain language

<!-- user-docs-contract: ea9585fadab664465c72a692acf510d8d1a278ee755729df68d43c499c863072 -->

Plant diagnostics **reads measurements and counts events; it does not control the heat pump**.
It is off by default (`Off`). Under **Settings → Firmware**, choose **X10A** or **Modbus** for
**Plant diagnostics** to start an evidence window. The firmware records X10A and HomeHub Modbus
into separate 24 h histories. The selector shows the active source. A configured Modbus gateway
can stay active even while it is offline. With a gateway configured, X10A can be selected while it
is connected, has answered within 30 seconds, or still has recorded diagnostic data. If both sources
can be selected, the card uses your saved choice. With no gateway configured, it uses X10A.
Switching between **X10A** and **Modbus** keeps both histories. Choosing **Off** pauses diagnostics
and circulation recording and hides the Diagnostics card. The Model card becomes the default when
available. Existing data ages out as usual. Re-enabling resumes the same 24 h history and starts
any new run or candidate after the pause.
In **Modbus** mode, X10A-only checks (`defrost`, `pressure`, `retries`, and passive
**Refrigerant (heating)**) are unavailable and omitted from the card, and **Min. flow rate** is
likewise omitted when unavailable (e.g., on unverified Modbus flow scaling), while **Performance
factor** switches to the independent affirmatively confirmed HomeHub (`EKRHH`) Modbus window (or
shows **Not supported** on `Altherma4`, `Probing`, or `Fallback` sweeps).

Select **Diagnostics** below the schematic to show the **Plant diagnostics · 24 h** card.
Every plant diagnosis row lives under **Plant diagnostics · 24 h**; open a row to see its
measurement, embedded 24-hour chart where applicable, and what the result means. Schematic inspectors
show only live readings and normal 24-hour sensor curves. Observation windows can include gaps.
Each row reports its own status directly; there is no aggregate card-header badge or health score
for the installation.

## What the statuses mean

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
that source, including tank cooling; changing the independent circulation witness clears only
tank-cooling evidence, while switching between X10A and Modbus keeps both histories intact. Trend
history and an unfinished tank-cooling handoff have separate compatibility rules (see
[PLANT.md](PLANT.md#reboot-and-persistence)).

These are passive ordinary-operation observations. Five-minute trends cannot reconstruct complete
compressor runs or quiet tank hours, and a day of observations is not a controlled commissioning test.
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
back to status text without a code). Expanding the row shows a hero summary of the status or
latest episode (showing the observed fault-free duration when no fault occurred and non-zero time
was observed, omitting the status line at `0 s` rather than printing bare "none"; for fault
episodes, showing `Start` as unclear and prefixing durations with `≥` whenever start or stop was
not witnessed, e.g. already active at boot, clipped at the 24-hour edge, or bounded by a gap) and,
only when at least one fault, warning, or caution episode occurred in the recorded 24-hour window,
the 24-hour categorical pill bar (fault-free time in grey, unmeasured intervals hatched, and
distinct colors per fault code), filter chips and a newest-first episode table revealed when you
tap a chip or nearby bar segment.

**Meaning:** A current fault produces **WARNING**. Active warnings/cautions and earlier retained
episodes produce **NOTE**. If current fault rows are unreadable, the board cannot establish that an
earlier fault has cleared.

**Important limit:** Showing error and warning codes covers only what the heat pump exposes; short
descriptions are general Daikin hints, and a cleared code does not prove the underlying cause was
fixed. No generic normal target is shown for faults.

**Evidence and limits:** [Unit-reported faults](DIAGNOSTIC_EVIDENCE.md#diagnosis-fault)

<!-- user-docs: health_dhw_loss -->
### Domestic-hot-water tank cooling

**In plain language:** Open **DHW tank cooling** in **Plant diagnostics · 24 h** to see the tank sensor
(R5T) 24-hour temperature trend, a labelled summary with the strongest recorded hourly cooling rate in
**°C per hour** (equivalent to **K/h**), the 24-hour count of strong cooling phases (**≥ 0.8 K/h**)
paired with external circulation pump overlap when configured, and highlighted cooling ranges under
the curve (consecutive qualifying hours separated by at most 60 s are combined into one shaded range).
Use the **DHW tank cooling** legend button to show or hide the shaded bands. Tapping a shaded range
toggles a short explanation (two to three sentences) below the chart showing the span (plus duration,
average, and peak hourly rate for multi-hour ranges), whether drops were sudden or steady, whether
the optional external circulation pump ran or stayed off during those hours, and whether the internal
heating pump stayed off (making active 3-way-valve heat draw unlikely) or ran.

**Meaning:** Tank cooling is an observation-only result: it produces no summary **NOTE**, **OK**,
or **WARNING** judgement. When the board is waiting for a qualifying one-hour window (`collecting`), a labelled header and
concise status below the chart explain the wait; when no completed one-hour window was observed
(`blocked`) or the active profile lacks the required signals (`unavailable`), the row omits the
chart and states that status directly. Concise notices also appear when older readings at the
displayed rate have no matching chart window or when current tank-cooling inputs are missing or
stale (leaving marked windows historical). The optional external circulation witness keeps its own
separate row under **Settings → Firmware**.

**Important limit:** R5T is one point in a stratified tank and cannot measure whole-tank heat loss
or prove a hot-water draw, diverter-valve fault, or single cause. Hot-water use can remove useful
heat, and zero net cooling does not exclude heat loss. Neither a missing draw marker nor a valve
command proves an undisturbed tank, and internal pump activity or external circulation overlap
proves no cause. Charging, settling, invalid temperatures, and missing readings can exclude windows;
unshaded chart time does not identify which occurred. A compatible software restart can preserve
the settling timer, while unseen charging can still affect a later window.

**Evidence and limits:** [Tank cooling](DIAGNOSTIC_EVIDENCE.md#diagnosis-dhw-loss)

<!-- user-docs: health_cycling -->
### Compressor cycling

**In plain language:** Open **Compressor starts** in **Plant diagnostics · 24 h** for the current
headline (`≥N starts in the last 24 hours.` for positive counts, or `0 starts in the last 24 hours.`
when none occurred) and brief state assessment (including a restored-history
note when starts come from saved flash history before the last restart), followed by the 24-hour
compressor curve (compressor speed `comp_rps` on X10A, or the compressor on/off `compressor_state`
timeline on Modbus when available; hidden when **N/A**) with the selectable hourly table below, and
the **Normal** context (at most two sentences). There is no fixed normal number of starts; with
enough data, the check considers completed heating runs averaging at least 10 minutes long enough
(heating runs only, a project heuristic), and can show starts while waiting for more readings.

**Meaning:** A translucent light-gray cumulative step line plots recorded starts over the 24-hour compressor
history (leaving unobserved gaps open, with a secondary start scale on the right). Amber segments along
that step line highlight detected **cycling bursts** — a project grouping of two or more consecutive completed
space-heating runs shorter than 10 minutes separated by pauses of at most 30 minutes without an
intervening longer or non-heating run. Nothing is pre-selected when you open the panel. Tap any
highlighted burst or one-hour column in the chart — contiguous hours touched by the same cycling burst
are grouped automatically into one amber selection block — or press and drag horizontally across
multiple hours to select any contiguous hour range (snapped to the 1-hour grid; the selection box updates live while dragging and the table updates on release). Any selected window shows the full time range, finding sentence,
and chronological run table with burst runs emphasized alongside any neighboring runs (cross-boundary
runs show their full start-to-stop span and true total duration). Run tables show **Start**, **Duration**, and **Why it stopped** in plain
language on X10A when available — where expanding a row aligns an open vertical timeline rail
directly to those same three columns beneath the run dot through optional **Pause** (up to 2 hours,
with its exact start time and duration) → **Start** → **Stop** (or **Running** when still active)
with recorded temperatures and flow — or **Start**, **Stop**, and **Duration** on Modbus or older
runs without cause details. Tap inside an active selection or press Escape to clear it, tap outside to
switch to another hour or burst, or drag again to pick a new range; arrow
keys step across the chart blocks. Hourly run totals and completed-run traces can recover
after a restart, while brief notices report when detected bursts fall outside the currently visible
chart history or when current diagnostic inputs are stale.

**Important limit:** Because the chart plots five-minute samples while burst highlights come from
second-resolution start/stop event records, brief off-periods inside a five-minute interval can form
a marked burst even when the five-minute curve stays non-zero. Gaps longer than 15 seconds or a
restart interrupt continuous run tracking, and Modbus reports only compressor on/off states without
stop causes. Short-run counts and stop clues do not isolate a specific hydraulic or control fault
by themselves.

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
when the compressor state is readable immediately before and at the start. The project rule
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

**Meaning:** Readings above **1.0 bar** are shown as normal. At least **60 continuously observed
seconds** at or below **1.0 bar** (`0.6–1.0 bar`) produce **NOTE** (*Low*), and at least
**60 continuously observed seconds** at or below **0.5 bar** produce **WARNING** (*Critical*).
Single unconfirmed dips do not trigger a diagnosis verdict, and all-zero uninitialized hydronic
frames are withheld before caching, history, and diagnosis.

**Important limit:** The **1.0 bar** and **0.5 bar** bands and 60-second confirmation are project
diagnostic rules, not universal filling specifications; permitted pressure depends on the exact
Daikin manual and building height. A confirmed low or zero reading does not by itself identify water
loss, air, or a faulty sensor, and a later normal pressure does not erase an earlier confirmed drop
within the 24-hour window.

**Evidence and limits:** [Lowest water pressure](DIAGNOSTIC_EVIDENCE.md#diagnosis-pressure)

<!-- user-docs: health_flow -->
### Lowest water flow

**In plain language:** Open **Min. flow rate** in **Plant diagnostics · 24 h** for the 24-hour flow
trend and the lowest reading recorded after at least ten minutes of continuous space heating. It uses
X10A when an eligible minimum is available and otherwise uses a supported HomeHub Modbus result. The
label names the source of the reported minimum.

**Meaning:** Shading under the matching source's curve marks covered parts of recorded five-minute
windows containing the minimum. Select a shaded area or the legend to see the window below the chart.
Select the legend again to close the explanation. Reopening it shows the next window. The legend also
reaches windows inside gaps when the source has a visible reading elsewhere on the chart.
The summary below the chart can show the minimum even
if older X10A records lack a time. Both X10A and compatible HomeHub Modbus minimum records can
restore across a restart.

With X10A active for Plant diagnostics, the row also shows water-temperature agreement
during settled pump-only circulation. It reports 24-hour ranges, qualified duration, episode
windows and reading counts for the difference between leaving water before the backup heater and
return water (`R1T−R4T`), and between water after and before the heater (`R2T−R1T`) when both
sensors are readable.
The pump must run at `>= 5.0 l/min` for at least `600 s` with the compressor, defrost and heaters
off and the 3-way valve unchanged. The readings of both sensors in a pair must drift by no more
than `0.5 K` over `300 s`.

**Important limit:** The required flow depends on the model and operating mode. Shading gives the
time window of a reading, with no claim about how long the flow stayed there. The `600 s`
settling, `300 s` / `0.5 K` drift, `5.0 l/min` flow, and `15 s` gap rules are project filters, not
published Daikin tolerances; passive agreement does not calibrate sensors, exclude external heat
sources or valve leakage, establish steady operation, or diagnose a bypass, restriction, or low
flow.

**Evidence and limits:** [Lowest water flow](DIAGNOSTIC_EVIDENCE.md#diagnosis-flow)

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
missing signals remain absent rather than off. On **X10A**, each section lists up to three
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

**In plain language:** The board compares five internal Daikin protection counters (discharge temperature, compressor inverter current, high pressure, low pressure, and inverter heatsink; each with values 0–7) across consecutive readable endpoints with a known compressor state, including while stopped or at compressor-state boundaries. Only a comparable increase counts as an observed event. Expanding the row shows the comparable observation duration, the five monitored protection areas (highlighting any counter that increased in the 24-hour window, or noting when an older snapshot does not identify which counter changed), and the experimental boundary without a generic normal target. When supported on X10A, the same row also inspects nine reported protection/mode limiter flags and how much settled pre-BUH space heating stayed at least `2.0 K` below the main leaving-water target.

**Meaning:** A usable comparison without an increase shows **TENTATIVE** (*No increase*); a comparable increase shows **NOTE** (*Increase*). Both retain experimental evidence and appear without a full-day wait. A non-zero startup value is a baseline, and gaps or decreases (undocumented resets or wraps) are ignored. The expanded limit-and-deficit panel runs independently of retry-counter availability over X10A: profiles without retry counters still show `retries.seen` as missing while recording any supported limiters and settled pre-BUH target deficit (`−2.0 K` threshold after `900 s` continuous confirmed space heating at constant main setpoint, `≤15 s` sample gaps; `1,800 s` provisional notices separately for continuous deficit and limiter-accompanied deficit). These experimental rolling indicators depend on declared profile flags and confirmed settled space heating; a notice highlights co-occurring conditions rather than proving a binding limit or plant fault. In Modbus mode, this panel is hidden.

**Important limit:** Daikin does not publicly document the thresholds or reset rules of these counters. No observed increase does not prove that protection limiting never occurred, and an increase does not establish a fault, exact timestamp, increment count, or cause. Observed limit flags and settled target deficit likewise do not prove heat pump capacity, sizing, energy shortfall, or causation; unthrottled and limiter-active deficit durations are tracked separately (`1,799 s` unthrottled plus `1 s` limited deficit does not trigger a limiter-deficit notice). Missing or held signals remain unknown.

**Evidence and limits:** [Protection-limit changes](DIAGNOSTIC_EVIDENCE.md#diagnosis-retries)

<a id="refrigerant-service-observation"></a>
## Refrigerant (heating)

Enable **Plant diagnostics** (`X10A`) under **Settings → Firmware** and open **Diagnostics** to see
this expandable row (the row is X10A-only and hidden when the card displays **Modbus**). The
observation itself collects ordinary read-only X10A traffic independently of that setting and works
without a service mode. The row and its API object need a detected profile with evaluated signal
coverage in the current boot. The observation sits outside `/status.health` and leaves the eight
diagnosis rows and their counts unchanged.

A window admits only fresh same-sweep values with a running space-heating compressor, non-DHW valve,
no defrost, readable normal fault rows, no active profile-provided startup/restart/oil-return/pressure-
equalising phase, and required discharge-temperature, EEV-command and structurally identified
refrigerant-pressure readings. Cooling is excluded because the available pressure-side evidence is
heating-specific. Optional missing comparison data remains an explicit limitation.

| Row status | Meaning |
|---|---|
| **N/A** | The detected profile lacks a required signal. A profile whose only structurally identified refrigerant-pressure reading has no established pressure side counts as lacking one. |
| **WAITING** | No suitable ordinary heating run now; recording starts automatically when conditions fit. |
| **RECORDING** (`RECORDING · <duration>`) | Continuous fresh observation with the complete optional context. |
| **PARTIAL** (`RECORDING · <duration> · Partial`) | Recording, with optional temperature/pressure-side/outdoor/controller-phase context missing at least once. |
| **PAUSED** | A required reading/condition, expected sequence or profile-declared phase witness ended continuity. The next suitable run begins at zero. |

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
**not a ninth verdict in `/status.health`**; it stays independent of the eight diagnosis rows. It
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
| **Standby** | At least 2 hours observed, but net heat is below `1.0 kWh` or electricity is below `0.2 kWh`. |
| **Partial** | Energy thresholds met, while span is under 24 hours or usable coverage is below 90% (`77760 s`). |
| **Limited** | Full 24-hour window reached, with tank booster (`BSH`) intervals excluded, mismatched backup-heater (`BUH`) electricity/heat boundaries on X10A, or a `> 1.5 K` post-BUH rise (`41 − 40`) during active flow on HomeHub Modbus. |
| **Measured** | Full unlimited 24-hour window without configured tariffs; shows heat, electricity and ratio without a cost verdict. |
| **Cheaper than gas** / **Like gas** / **Costlier than gas** | Full unlimited 24-hour window evaluated against break-even ratio with a uniform `±20%` neutral band across onboard X10A and HomeHub Modbus estimates. |
| **Not supported** | Active X10A profile lacks required flow, water-temperature, valve/mode or electrical-power signals (or CT clamps were detected unwired with no inverter-current fallback), or Modbus runs native `Altherma4`, `Probing`, or `Fallback` sweeps (whose Input `49` flow scaling is unverified). |

On **X10A**, electrical input comes either from X10A CT current sensors (`0x63/14–16`, `0.5 A` steps
assuming `~230 V`, whole-unit scope) or, when unavailable or latched unwired, X10A inverter primary
current (`0x21/0`, assuming `~230 V`, compressor-only scope gated by fresh compressor speed).
When using inverter primary current (`x10a_inv`), standstill intervals with the compressor off do
not fabricate `0 W` electrical energy or count toward observed coverage; they are tracked separately
as unmeasured standstill time so standstill draw remains honestly unknown (`null`). Whole-unit CT
clamps and HomeHub Modbus include standstill draw in the `idle` breakdown while keeping passive
pump-only residual heat out of heat-pump thermal production.

The expanded panel also splits 24-hour totals into **Space heating**, **Hot water (DHW)**,
**Defrost** (including signed heat withdrawal from the water circuit), and **Standstill**, and —
when the active model provides a fresh, unambiguous outdoor-air or geothermal brine temperature and
at least 2 hours (`7200 s`) and `1.0 kWh` of positive heating/DHW production are observed — shows
mean **temperature lift** ($\Delta T_{\text{lift}} = T_{\text{LWT}} - T_{\text{src}}$) beside two
energy-weighted **Carnot comparison indices**: ideal (`0 K / 0 K`) and heat-exchanger adjusted
(`+2 K` sink, `−5 K` air or `−3 K` brine source proxy). Carnot indices are physical lift
references, not universal good/poor ratings.

On **HomeHub (`EKRHH`) Modbus**, the firmware pairs plate-heat-exchanger leaving/return
temperatures (`LWT PHE 40 − RWT 42`) and water flow (`49` `/100`) with Input `51` electrical power
(whose measurement boundary and heater inclusion are left unspecified in Daikin's EKRHH guide),
compressor running (`31`), mode (`38`), 3-way valve (`37`), defrost (`35`), and outdoor air (`44`);
tank booster `BSH` (`32`) intervals are excluded, and a `> 1.5 K` post-BUH rise (`41 − 40`) flags the
window **Limited**.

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
