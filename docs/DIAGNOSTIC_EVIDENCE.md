# Evidence and limits of the plant diagnostics

<!-- diagnostic-evidence-contract: 3a4241772bc9ccea5cb729df37bec9243fb5ccf9d46371859f0af68cd8b46daa -->

For each plant diagnosis, this page
answers four questions.

1. Which fact is supported by external evidence?
2. What does the firmware actually evaluate?
3. Which threshold or filter belongs only to this project?
4. What must not be concluded from the result?

The feature is an explicit opt-in under Settings › Firmware (off by default). Enabling it starts a
fresh evidence generation; turning it off pauses recording and hides the card while retaining
collected 24-hour histories (which age out after 24 hours), stops live circulation sampling, and
closes any open run as censored without bridging paused time on resume. Only factory reset or a
source/mapping change clears stored history. None of the results below is a recommendation, and
polls begun before a consent transition cannot supply diagnosis evidence for the replacement state.

Plant diagnostics observes ordinary operation; it never commands service mode, full load, or a
stationary refrigerant test, and a 24-hour window establishes neither a manufacturer settling
duration nor a commissioning pass.

X10A evidence is scoped to its configured target generation, and HomeHub/Altherma 4 Modbus evidence
to its configured target endpoint and detected Modbus profile. Changed wiring, profile, endpoint, or
detected source discards an in-flight old-source sample and retires pending restoration for that
boot; manual profile selection sets a decoding contract, not a physical reply. Retained checkup
counters also require a compatible stored layout and the same consumer schema and evidence method
([persistence contract](ARCHITECTURE.md#history-and-diagnosis-persistence)). Golden-fixture archives
require established firmware, decoder, schema, and method provenance; the repository population
fixture is synthetic, not a field capture.

At read time, diagnoses publish elapsed span separately from usable signal coverage and active-source
sample age (`X10A` or `Modbus`). A source older than the 15-second project bound cannot support a
current fault all-clear or reassuring assessment. Temporary TLS/allocation pauses add no coverage
and do not withdraw profile capabilities; live, restored, and open evidence ages out even when
polling stops ([status contract](API.md#history-and-24-hour-checks)). Independent DHW circulation
identity binds broker, topic, value/time paths, and parameters; a mismatch retires only tank-cooling
evidence, and hours completed before a circulation-only reset store without that identity.
[PLANT.md](PLANT.md#reboot-and-persistence) owns restoration and restart limits; HomeHub and ENV III
remain separate instruments.

A manufacturer statement is not automatically a limit for every Daikin model. The installation
manual for the exact indoor and outdoor units remains authoritative. The primary sources linked here
were last reviewed on **11 October 2026**, unless an entry gives its own check date. The research
paper [R2] was checked through its publisher abstract; its full text was not accessible during
that review.

## How strong is each kind of claim?

| Label | Meaning |
|-------|---------|
| **Device report** | The heat pump reports the state itself. The firmware transports and retains it but does not invent a cause. |
| **Manufacturer limit** | A specific Daikin manual states the limit. It applies only to the listed models and conditions. |
| **Observation** | The firmware counts or measures an available X10A or Modbus signal without declaring it good or bad. |
| **Project heuristic** | The project cautiously marks a pattern as notable. The threshold is not a Daikin service limit. |
| **Experimental** | The signal name and a change are observable, but public documentation does not establish the complete manufacturer semantics. |

The signal addresses come from the [X10A register map](REGISTERS.md), which was validated through
protocol analysis and live captures. That is strong project evidence for the **decoding**, but it is
not an official Daikin guarantee that X10A is a public or cross-generation stable diagnostic
interface.

<a id="refrigerant-service-observation"></a>
### Separate refrigerant service observation

The UI names this row **Refrigerant (heating)** so an owner does not mistake it for a
controller service mode. This object is deliberately outside the eight-diagnosis evidence matrix
and `/status.health`. It is an **observation**, not a manufacturer limit, project heuristic, health
verdict, or completion test. It starts automatically from ordinary read-only X10A polling during a
suitable normal heating run and does not require the default-off Plant diagnostics consent because
it activates no additional source or controller action and changes no heat-pump setting.

**Evidence boundary:** No model-specific Altherma primary source in this repository establishes a
universal hot-gas, pressure, EEV-pulse, or twenty-minute settling range for this feature. The
implementation therefore transfers no numeric threshold, superheat formula, defrost-end rule,
refrigerant-shortage pattern, or claim that a valve fault cannot produce an error code. For
pressure-side labels the project checked one installer reference guide, for the EBLQ05+07CAV3 and
EDLQ05+07CAV3 monobloc units (German edition, document 4P405544-1E, revision 2018-06, section
14.1, piping diagram 3D097222-1, printed page 101: [official PDF][monobloc-ca-pdf], checked
31 October 2026). Their outdoor unit has one refrigerant pressure sensor, S1NPH, on the line between
the 4-way valve and the plate heat exchanger, and a high-pressure switch, S1PH; the diagram shows
no other pressure device. The guide states no pressure range.

**Firmware rule:** `/status` omits the complete object until this boot has detected an X10A profile
and the current source generation has evaluated that resolved profile's structural signal coverage.
The detection commit resets the coverage witness under the service mutex before `/status` can pair
it with the new fingerprint; the first committed profile sweep (or the resolved-profile UART-failure
path after structural coverage is known) establishes it. This prevents an unevaluated or absent
source from being reported as an `unsupported_profile`; only evaluated coverage may make that claim.
[`refrigerant_service.hpp`](../main/logic/refrigerant_service.hpp) then accepts only fresh same-sweep
values during confirmed space heating, with running compressor, non-DHW valve,
defrost off, all declared fault rows current and normal, and every profile-provided special-phase
witness current and inactive. A profile which lacks one or more of those optional phase witnesses
may still produce a `limited` window; a witness declared by the profile but unreadable in one sweep
is required current evidence and ends an active window. Discharge temperature, EEV command, and at
least one structurally identified refrigerant-pressure side are mandatory. The high side has one sensor
per profile, fixed by coverage: the hydronic transducer (0x62/15) when it is a structural refrigerant
pressure, otherwise the outdoor high-pressure row (0x20/12); a sweep that lost that page leaves the side
missing instead of substituting the other transducer. Whether real units of the profiles that rely on
0x20/12 alone populate it while running is unverified; one that does not shows a missing side, not a
value. Cooling is excluded because the available pressure-side evidence is heating-specific. Missing
required data, a mode/valve/fault/phase change, non-monotonic time, or a gap beyond the
profile-sized poll allowance ends the window. A source generation change resets continuity and may
accept the current qualifying sample as the first sample of a new zero-duration window. Optional
suction/liquid temperature, both pressure sides, or outdoor context missing once latches the window
to `limited`; lacking the profile-level full special-phase set makes every otherwise qualifying
window `limited`. The liquid input needs a liquid label at 0x20/10: the geothermal Leaving brine
temp.(R6T) row there is a brine-loop temperature, not refrigerant, so a qualifying window on those
profiles is `limited` for temperatures.

The five base metrics and four model-qualified temperature differences publish accepted-reading
counts separately from their min/mean/max objects. These are per-input or same-sweep pair samples
in the exposed uninterrupted window, not elapsed-time coverage or independent calibration. The API's
selected-source metadata is drawn from the same committed profile coverage as the tracker, under the
poll mutex; it is not a fresh cache read. A declared input or pair can remain selected with zero
accepted readings. An unreadable or held row contributes no reading and does not trigger a switch of
transducer or temperature coordinate.

Derived temperature differences (`K`, signed tenths, never clamped to `0`) require: (1) a supported
`conv 405` refrigerant correlation (`801`=R410A, `802`=R32, `803`=R22; `804`=R407C, `805`=R134a and
unknown profiles fail closed with `sat_curve_supported = false`), (2) exact unique (`== 1`)
publishable row counts at both fixed coordinates, and (3) fresh, non-held, non-`held_unknown`
operands decoded in the same poll sweep (`conv 405` saturation values are used directly and never
recomputed from bar). Derived pairs never gate `state` or `blocker`.

| Metric | Profile-selected X10A input / pair | Selection & qualification boundary |
|---|---|---|
| Compressor speed | `0x30/0`, converter 152 | Requires the profile's publishable speed row. |
| Discharge temperature | `0x20/4`, converter 105 | Requires the profile's publishable temperature row. |
| Expansion-valve command | `0x30/3`, converter 151 | Command only; no position feedback. |
| High pressure | `0x62/15`, converter 105; otherwise `0x20/12`, converter 105 | Select the first structurally identified refrigerant-pressure row in this priority order for the resolved profile. |
| Low pressure | `0x20/14`, converter 105 | Select only when both `0x20/14` and `0x20/12` are structurally identified refrigerant-pressure rows in the resolved profile. |
| Sat. − leaving water (`sat_to_water_gap_k`) | `high_sat` (`0x62/15` or `0x20/12`, conv 405) − `0x61/2` (conv 105) | Requires supported `conv 405` curve, unique high-side saturation twin (never falls back from `0x62/15` to `0x20/12`), and unique pre-BUH R1T (`0x61/2`; never `0x61/4`). |
| Sat. − indoor liquid (`sat_minus_liquid_k`) | `high_sat` (`0x62/15` or `0x20/12`, conv 405) − `0x61/6` (conv 105) | Requires supported `conv 405` curve, unique high-side saturation twin, and unique indoor R3T (`0x61/6`; never outdoor `0x20/10`). |
| Suction − low-side sat. (`suction_minus_low_sat_k`) | `0x20/6` (conv 105) − `0x20/14` (conv 405) | Requires supported `conv 405` curve, paired structural `low_pressure`, unique `0x20/6` and unique `0x20/14` conv-405 twin. |
| Discharge − high-side sat. (`discharge_minus_high_sat_k`) | `0x20/4` (conv 105) − `high_sat` (`0x62/15` or `0x20/12`, conv 405) | Requires supported `conv 405` curve, unique `0x20/4`, and unique high-side saturation twin. |

The polynomial `conv 405` saturation curves in [`convert.hpp`](../main/logic/convert.hpp) and the
monobloc S1NPH piping diagram are external project/manual inputs; the coordinate pairings above are
project catalog rules derived from the generated register tables, not independently field-verified
thermodynamic calibration on every model variant. Whether a unit's actual sensor placement matches
its catalog label (for example indoor R3T vs. plate heat exchanger geometry, or pressure drop across
piping and valves) is unverified, so negative differences remain visible and no superheat,
subcooling, approach, or charge band is claimed.

The observation assigns neither side to an unpaired 0x20/14 row. A profile without another
selected pressure input reports `unsupported_profile`. `/values`, MQTT and Home Assistant publish
an unpaired 0x20/14 row under its catalog label, apart from the one
relabel described under [register 0x20](REGISTERS.md#register-0x20); the register picker always
lists the catalog label. The pair is a fact of the generated tables, not of
measured hardware: as for 0x20/12 alone, whether real units of the paired profiles
populate 0x20/14 while running is unverified, and two catalogs for the same ERGA04-08D outdoor
family disagree: `altherma_erga_d_ehv_ehb_ehvz_da_series_04_08kw` has a heat-sink temperature and an
unpaired "Pressure sensor", `altherma_erga_d_ehv_ehb_ehvz_dj_series_04_08_kw` a "High Pressure" and
"Low Pressure" pair.

**Project boundary:** The poll allowance is a transport bound: two fixed poll intervals plus
one 300 ms UART timeout per publishable register page in the active profile. It is not a physical
settling time. The firmware publishes continuous seconds, sample count, limitations, and min/mean/max
figures; it has no `complete`, `OK`, `ready`, charge, or full-load state. `/status` explicitly reports
`load_proven:false` and `eev_feedback:false`. The project reads the Monobloc CA profile
(`altherma_monobloc_ca_05_07kw`) as those monobloc units, and its only outdoor pressure row as
S1NPH. The catalog labels that row "Low Pressure"; it is published as "Pressure". In heating the
plate heat exchanger condenses, so that row would carry the high side. The other unpaired catalogs
spell the row "Pressure" or "Pressure sensor".

**Not established:** Hot-gas temperature, pressure, targets, and EEV commands vary with exact model,
mode, compressor speed, load, and outdoor conditions. A stable-looking window does not establish
full load, thermodynamic equilibrium, correct refrigerant charge, sensor calibration, mechanical EEV
movement, or the cause of a difference from a controller target. Official model-specific procedures
and suitable service instruments remain necessary. Which side an unpaired 0x20/14 row measures is
not established by any field reading; on the Monobloc CA it rests on the project reading above.

<a id="working-figure-observation"></a>
### Separate performance factor observation

The UI names this row **Performance factor** (`working_figure` in `GET /status`). This object is
deliberately outside the eight-diagnosis evidence matrix and `/status.health`. It is an
**observation**, not a manufacturer limit, health verdict, or seasonal JAZ/billing measurement. It
is emitted while Plant diagnostics opt-in is enabled and either `diagnostics.effective_source` is
`"x10a"` with a valid X10A profile fingerprint (`fp_valid`), or `diagnostics.effective_source` is
`"modbus"` with a configured Modbus target (`modbus_diag_avail`).

**Evidence boundary:** Pure water's volumetric heat capacity factor `4.186 kJ/(L·K)` (`4186.0 / 60.0` W
per `(L/min)·K`) approximates liquid-phase water heat capacity (~`4.18 kJ/(kg·K)` in [E2]) at unit
density (`1 kg/L`); it is not calibrated calorimetry and overestimates water–glycol heat transfer
(where glycol reduces specific heat capacity by roughly 6–8%).

- **X10A signals ([REGISTERS.md](REGISTERS.md)):** flow (`0x62/9`, `L/min`/`l/min`), return `R4T`
  (`rwt_select.hpp`), pre-BUH `R1T` (`lwt_select.hpp`), post-BUH `R2T` (`cop_is_post_buh`),
  `IU_MODE` (`0x60/2`, conv `315`), 3-way valve (`0x60/12`, conv `306`), `BUH Step1`/`Step2`
  (`0x60/12`, conv `304`/`303`), `BSH` (`0x60/12`, conv `305`), `Defrost Operation` (`0x10/1`,
  conv `304`), CT phase currents (`0x63/14–16`, conv `161`, `0.5 A` steps), inverter primary
  current (`0x21/0`, unit `A`), outdoor air `R1T` (`0x20/0`, conv `105`), and geothermal brine
  sensors (`0x20/10` `"Leaving brine temp.(R6T)"` / `0x21/6` `"Brine inlet temp."` on confirmed
  brine models only). Onboard X10A electrical estimates convert current to watts at assumed
  `230 V` (`tenths * 23 W`, unity power factor), ignoring voltage drift, `cos φ`, phase imbalances
  and, for `0x21/0`, indoor pump/PCB/heater/standby power.
- **HomeHub (`EKRHH`) Modbus signals (`homehub.hpp`, guide `4P744838-1E §9.2`):** Input `49` (`Flow
  rate`, `L/min`, `Int16 / 100`), Input `40` (`Leaving water temperature PHE`, `°C`, `Temp16`),
  Input `41` (`Leaving water temperature BUH`, `°C`, `Temp16`), Input `42` (`Return water
  temperature`, `°C`, `Temp16`), Input `44` (`Outside air temperature`, `°C`, `Temp16`), Input `31`
  (`Compressor running`), Input `32` (`Booster heater run`, BSH), Input `35` (`Defrost / Restart`),
  Input `37` (`3-way valve`), Input `38` (`Current operation mode`, `1` Heating / `2` Cooling), and
  Input `51` (`Heat pump power consumption`, `kW`, `Pow16`, scaled via `kw * 1000.0` W). Input `51`
  has unspecified electrical scope in the HomeHub register specification (whether BUH or indoor
  auxiliaries are always included is unverified), and Altherma 4 Modbus Input `49` flow scaling
  remains unverified, so Altherma 4 is explicitly `unsupported`.

**External thermodynamic & monitoring basis:**
- **Mathematical ideal Carnot equation:** For a reversible heat pump delivering thermal increment
  `dQ > 0` between absolute source temperature `T_src_K` and absolute sink temperature `T_lwt_K`
  (`T_lwt_K > T_src_K`), minimum thermodynamic work is `dW_raw = dQ * (T_lwt_K - T_src_K) / T_lwt_K`,
  and period ideal raw (`0 K / 0 K`) Carnot COP is `sum(Q) / sum(W_raw)`.
- **OpenEnergyMonitor heat-pump Carnot monitoring convention ([Heat Pump Monitoring][oem-monitor],
  [Carnot Efficiency][oem-carnot]):** Applies documented effective heat-exchanger approach offsets
  of `+2.0 K` on the sink (`LWT`) and `-5.0 K` on an air-source evaporator (or `-3.0 K` on a
  brine/ground-source evaporator) to approximate refrigerant-side temperatures
  (`dW_hx = dQ * ((T_lwt_K + sink_off) - (T_src_K + src_off)) / (T_lwt_K + sink_off)`),
  yielding period `carnot_cop_hx = sum(Q) / sum(W_hx)`. Neither OpenEnergyMonitor nor Daikin specifies a
  universal "good"/"poor" Carnot threshold or universal "% per K" degradation rule across all
  Daikin models and emitter systems.
- **Daikin operating-envelope context ([4P629085-1E §6.5.1–6.5.4][D5-pdf], [D5]):** Defines
  model-specific ambient and leaving-water operation ranges for air-to-water systems; lift proxy
  values near low ambient / high LWT reflect the thermodynamic effect of temperature lift rather
  than proving a compressor or refrigerant fault on their own.

No Daikin specification validates X10A current estimates or HomeHub Input `51` as a billing meter,
or sets universal gas tariffs or boiler efficiency assumptions (the firmware applies a fixed `88%`
gross calorific value H<sub>s</sub> modern condensing gas boiler baseline alongside pure water
`4.186 kJ/(L·K)`). Every supported electrical source carries `is_estimate: true` and a `±20%`
neutral comparison band (`neutral_band_pct = 20`).

**Firmware rule:** [`working_figure.hpp`](../main/logic/working_figure.hpp) (`WORKING_FIGURE_METHOD_VERSION = 2`)
integrates continuous second-level intervals (`dt <= CHECKUP_MAX_GAP_S = 15 s`) across monotonic
sweeps; longer gaps, non-monotonic timestamps, missing source sweeps, or source/consent transitions
break continuity without bridging. X10A (`s_x10a`) and Modbus (`s_modbus`) maintain separate
accumulators, 23-slot `EnergyRing` buffers (`EnergyBucket`, `64 bytes`, zero padding), open live-hour
counters, and v7 `CheckupJournalPayload` flash journals (`CHECKUP_PERSIST_VERSION = 6`,
`CHECKUP_JOURNAL_LAYOUT_VERSION = 7`, `192 bytes`, `pel_source_fp` CRC-derived from domain tag
`"x10a-pel-v1"` on X10A and `"modbus-pel-v1"` on Modbus). On flash restore,
`checkup_journal_rebuild()` retains checkup/DHW buckets independently while retiring only energy
buckets whose `pel_source_fp` differs from the active electrical source identity
(`checkup_journal_pel_identity_matches`) or after an unwired-CT switch
(`checkup_journal_energy_withheld`).

Mode and boundary pairing exclude `Cooling` (`cooling_excluded_s`), admit `Cooling + DHW` only when
`valve_dhw == 1` (excluding `!valve_dhw` as `cooling_excluded_s` and unknown valve as `unpairable_s`),
and admit `Heating`, `DHW`, `Heating + DHW`, and `Stop` (on Modbus mapped from Input `38` `1` ->
Heating/DHW/Stop, `2` -> Cooling + DHW, other -> Unknown) so summer DHW and whole-unit standby draw
stay in the denominator. Unknown mode when mode coverage exists records `unpairable_s`. Both
whole-unit X10A (`x10a_ct`) and HomeHub Modbus (`modbus`) require `BSH` known off (active or unknown
`BSH` on a BSH-capable profile books `bsh_excluded_s`). On X10A, `x10a_ct` pairs with post-BUH `R2T`
(`cop_is_post_buh`), falling back to `R1T` only while `BUH` is known off (otherwise setting
`ENERGY_F_UNPAIRED_BUH` and `unpairable_s`), while compressor-only `x10a_inv` pairs with `R1T` and
latches `ENERGY_F_LIMITED_BUH` whenever `BUH` or `BSH` is observed on. On HomeHub Modbus, thermal ΔT
pairs Input `40` (`LWT PHE`, pre-BUH) with Input `42` (`RWT`), and if active flow (`flow_tenths > 5`)
shows `(Input 41 − Input 40) > 1.5 K` (`WORKING_FIGURE_MODBUS_BUH_DELTA_TENTHS = 15`),
`ENERGY_F_LIMITED_BUH` latches (`limited`) because Input `51` electrical scope vs. post-BUH heat
cannot be guaranteed.

Thermal energy integrates exact `int64_t` integer watt-seconds
`round((flow_tenths * 4186 * dt * (selected_lwt_tenths - rwt_tenths)) / 6000)` (half away from
zero, overflow-guarded and clamped to `int32_t` bounds on `heat_ws`) only when `flow > 0.5 L/min`
(`flow_tenths > 5`), `dt > 0`, and active heat generation is confirmed (`rps_running` on Modbus or
RPS-capable X10A profiles, whole-unit X10A `buh_on`, or `pel_w >= 150 W` when an X10A profile lacks
an `rps` witness so pump-only standby draw ~10–80 W cannot integrate residual pipe temperature
differences). Signed `ΔT` stays signed during active operation to capture defrost heat withdrawal
and 3-way valve transients. Admitted intervals are routed cleanly into **Space Heating** (`space`),
**DHW** (`dhw` when `valve_dhw` is active and defrost is inactive), **Defrost** (`defrost`, explicit
signed `heat_ws` and `elec_ws` branch whenever `defrost_on` is active), and **Standstill** (`idle`
when `!compressor_running && !buh_active && !heat_active`). Missing required flow/temperature inputs
book `unpairable_s`; fresh running-compressor outdoor air populates `outdoor_mean_c` and
`outdoor_min_c` without changing energy rules.

On Stage B lift & Carnot evaluation, source temperature resolves strictly by model family (`energy_lift_source()`):
air-source profiles (and HomeHub Modbus Input `44`) resolve `LiftSourceKind::Air` from outdoor air
(`0x20/0/105`); geothermal/brine profiles resolve `LiftSourceKind::Brine` solely from an exact brine
sensor (`0x20/10` `"Leaving brine temp.(R6T)"` or `0x21/6` `"Brine inlet temp."` on confirmed non-air
profiles) and never substitute outdoor air or `R3T` liquid pipe temperature. Missing, held,
held_unknown, or duplicate-conflicting source readings produce `lift_source = "none"` and `null` lift
fields. On admitted heating/DHW intervals with `dQ = heat_ws > 0` and fresh valid `LWT` / `T_src`
(`T_lwt_K > 200`, `T_src_K > 200`, `T_lwt_K > T_src_K`, `T_lwt_K + sink_off > T_src_K + src_off`), the
exact same interval integrates time-weighted `lift_tenths_s = (LWT - T_src) * dt` and energy-weighted
`dW_raw` and `dW_hx` so `carnot_cop_raw` and `carnot_cop_hx` are exact energy-weighted quotients over
admitted production rather than biased unweighted temperature means.

Electrical sources select strictly from the active diagnostic bus (`diagnostics.effective_source`):
1. **HomeHub (`EKRHH`) Modbus (`modbus`):** uses Input `51` (`kw * 1000.0` W). Non-finite,
   negative, or `> 50000 W` (`WORKING_FIGURE_MODBUS_POWER_MAX_W`) readings book `unpairable_s`.
   `energy_modbus_coverage(profile, basis)` requires `ModbusProfile::HomeHub` with
   `ModbusProfileBasis::Affirmative` (returning `unsupported` for `Altherma4`, `Probing`, and
   `Fallback` sweeps), and `checkup_record_modbus` refuses Input `49` when
   `modbus_flow_scale_unverified` is set. Standstill intervals admit Input `51` into `idle_s` and
   `idle_elec_kj` (and `observed_s` / `elec_ws`).
2. **X10A CT clamps (`x10a_ct`, `0x63/14–16`, conv `161`):** partial phase reads book `unpairable_s`.
   If all valid CT phases read `0 A` continuously for `>= 30 s` with `rps > 10.0 rps`, `ct_state`
   latches `Unwired` (`ENERGY_F_CT_UNWIRED`), clears only `X10aCt` ring buckets via
   `acknowledge_ct_unwired_switch()` (preserving restored `X10aInv` hours and carried span), and
   falls back to `x10a_inv` if supported. Whole-unit CT standstill admits measured power into
   `idle_s` / `idle_elec_kj`. On flash restore or live sweeps after a reboot on dual CT/INV profiles
   (`!cov.is_modbus && cov.ct_rows > 0 && cov.has_inv && cov.has_rps`),
   `energy_ring_implies_ct_unwired()` seeds `ct_state` to `Unwired` whenever non-expired restored
   `X10aInv` (or `ENERGY_F_CT_UNWIRED`) buckets exist without `X10aCt`, preserving restored span and
   energy buckets across idle startup windows before compressor run-up.
3. **X10A INV primary current (`x10a_inv`, `0x21/0`, unit `A`):** gated by `rps` freshness
   (`ou_stale.hpp`); unknown `rps` books `unpairable_s`, `rps_running == true` integrates fresh
   non-negative `inv_tenths * 23 W`, and `!rps_running` during standstill **never credits `0 W`** into
   `observed_s`, `elec_ws`, or `idle_s`: instead it increments `idle_unknown_s`, leaving standstill
   electrical energy honestly `null` (`unknown`) because inverter current cannot observe pumps,
   PCBs, or crankcase heaters.

Across the `46` X10A catalog profiles (`def::profiles`), `27` meet `EnergyCoverage::supported()`
(`22` carry `0x63/14–16` CT clamps), while `17` carry `0x21/0` without `rps` or CT clamps and the
remaining profiles (including `protocol_s`) lack required flow, water-temperature, or mode/valve
signals. Separately, affirmatively confirmed HomeHub (`EKRHH`) Modbus is supported via
`energy_modbus_coverage(ModbusProfile::HomeHub, ModbusProfileBasis::Affirmative)`. When
tariffs are configured ([`gas_comparison.hpp`](../main/logic/gas_comparison.hpp): `elec_price > 0`
and `gas_price > 0` at `1e-4` currency/kWh precision using a currency from the 12-code allowlist
`EUR`, `CHF`, `GBP`, `USD`, `PLN`, `CZK`, `SEK`, `NOK`, `DKK`, `UAH`, `JPY`, `CNY`),
`gas_efficiency_pct` is fixed at `GAS_EFFICIENCY_PCT = 88` (`88%` H<sub>s</sub>),
`break_even_az = (elec_price * 0.88) / gas_price`, `gas_equiv_kwh = max(0, heat_kwh) / 0.88`,
`cost_wp = elec_kwh * elec_price`, `cost_gas = gas_equiv_kwh * gas_price`, and
`cost_delta = cost_wp - cost_gas` recalculate over existing buckets at read time without discarding
energy history.

**Project boundary:** Minimum `7200 s` observed time (`collecting`), `1.0 kWh` net heat and
`0.2 kWh` electrical minimums (`standby`), `86400 s` span with `77760 s` (`90%`) coverage
(`partial`), Carnot lift display thresholds matching `lift_observed_s >= 7200 s`, `carnot_heat >= 1.0 kWh`,
and valid non-null `az`, `0.5 L/min` flow gate, `150 W` no-RPS standby threshold, `30 s` / `> 10.0 rps` CT
unwired latch, `50000 W` Modbus power ceiling, `1.5 K` Modbus post-BUH rise threshold, the fixed
`88%` (H<sub>s</sub>) modern condensing gas boiler baseline (`GAS_EFFICIENCY_PCT = 88`) and curated
12-currency allowlist, and the uniform `±20%` neutral comparison band (`neutral_band_pct = 20`) are
project rules, not Daikin or statutory limits. State precedence is `unsupported`, `collecting`,
`standby`, `partial`, `limited` (`bsh_excluded_s > 0`, `ENERGY_F_LIMITED_BUH`, or
`ENERGY_F_UNPAIRED_BUH`), `measured`, then `cheaper` / `similar` / `more_expensive`.

**Not established:** This observation does not establish seasonal JAZ/SCOP, calibrated heat-meter
accuracy, or billing-grade electrical consumption, or a universal Carnot efficiency pass/fail verdict.
Uncalibrated flow/temperature bias at low ΔT, water–glycol heat capacity differences, `0.5 A` CT
quantization, assumed `230 V` and unity power factor on X10A current estimates, unspecified electrical
scope of HomeHub Input `51`, unmonitored `BUH`/`BSH`/pump/standstill electricity in
`compressor_only` (`x10a_inv`) scopes (`idle_unknown_s`), unmeasured refrigerant temperatures vs. the
documented OpenEnergyMonitor HX approach-offset proxy, and excluded fixed utility fees (annual chimney
sweep, meter, standing base charges) remain outside what 24-hour telemetry proves.

## Evidence matrix for all eight diagnoses

<a id="diagnosis-fault"></a>
### 1. Unit-reported fault (`fault`)

**External evidence:** Daikin's Altherma 3 R W installer reference states that the user interface
shows a short and long description when a malfunction occurs. Its error-code table includes
refrigerant-circuit, electronics, and 7H water-flow faults with main codes and subcodes ([D1],
section 12.4, printed pages 89–90). HomeHub EKRHH and Altherma 4 Modbus expose unit abnormality in
input register 21 alongside the error code in input register 22 and subcode in input register 23
([D3], Modbus input registers; [D4], section 7.2).

**Firmware rule:** A currently readable error class produces **WARNING** immediately; warnings and
cautions produce **NOTE**. Supported faults, warnings, cautions, normal readings, and unreadable
gaps are recorded independently for X10A (`0x10`/`0x60`, converters 203/204) and Modbus (input
registers 21–23) in a second-resolution rolling 24-hour trace (`CheckupFaultTrace`), preserved across
compatible warm restarts via `.noinit` handoff (`PersistedFaultHandoff`) and persisted across
power cycles via single-page flash checkpoints and reset fences (`FLT1`/`FLR1` for X10A,
`FLM1`/`FMB1` for Modbus). An earlier retained episode remains a **NOTE** in the rolling 24-hour
window. `observed_s` sums all non-`Gap` intervals in that rolling 24-hour trace, and
`start_unknown` / `stop_unknown` mark episodes whose start or stop boundary was not witnessed
across a `Gap`, window edge, or stale source so durations remain lower-bounded (`≥`). Normal
requires every fault-class row supplied by the profile to be readable and normal. Missing current
rows cannot establish that a retained fault has cleared. Redacted `/status?redact=1` omits
`timeline` and wall-clock `start_unix_s`/`end_unix_s` timestamps while retaining relative `latest`
episode state (`age_s`, `duration_s`, `start_unknown`, `stop_unknown`) when present. See the Fault
branch of [checkup_evaluate()](../main/logic/checkup.hpp),
[fault_state.hpp](../main/logic/fault_state.hpp), [fault_trace.hpp](../main/logic/fault_trace.hpp),
and [fault_persist.hpp](../main/logic/fault_persist.hpp).

**Not established:** The supported classes are not a comprehensive plant-health test. No root
cause, spontaneous recovery, absence of intervention or code-specific service conclusion is inferred.

<a id="diagnosis-dhw-loss"></a>
### 2. Domestic-hot-water tank cooling (`dhw_loss`)

**External evidence:** EU standing loss is heat power at specified water and ambient temperatures;
volume and standing loss are separate declared parameters ([E1], Article 2(17), Annex III section 7).
Water's specific heat is approximately 4.18 kJ/(kg K) ([E2], liquid-phase heat capacity and molar mass).
This supports an illustrative heat calculation, not whole-tank calorimetry from one sensor.
HomeHub EKRHH Modbus exposes tank sensor R5T (43), circulation pump (30), tank booster heater BSH
(32), and 3-way valve (37) as read-only input registers ([D3], Modbus input registers).

**Firmware rule:** Complete one-hour windows retain the net temperature drop at tank sensor R5T,
floored to 0.1 K/h; a net rise contributes zero cooling. Each endpoint needs two consecutive
readable temperatures within 0.2 K, rejecting isolated jumps beyond that tolerance. Smaller
excursions can still affect the rate and threshold crossing. Confirmation starts afresh after a
reboot. A closing endpoint must confirm within 30 seconds after the hour; later confirmation
discards the candidate rather than reporting a multi-hour average as an hour. Charging, implausible
readings and excessive blind time discard a candidate. A charge witnessed for two minutes, or seen
after an unmeasured gap, arms a 45-minute settle; unread time beside a witness counts toward those
two minutes. A fresh filter also holds 45 minutes. Both timers advance only with readable valve and
tank-heater witnesses.

Internal water-pump activity and a drop of 0.4 K within a ten-minute anchor mark the completed
window (`pump_marker` and `draw_marker`) instead of discarding its measured change. The latter can
also be steady rapid cooling; it is not proof of a draw. `DhwLoss` has evidence class `observation`
with `observation_only = true`: once at least one completed window exists it emits
`CheckupVerdict::Ok` (`ObservationOnly`), while without a completed window it emits
`CheckupVerdict::Collecting` (`NoEligibleWindows`) or, after a full DHW scope day with no
completed window (`blocked = true`, `NoEligibleWindows`), `CheckupVerdict::Unavailable` (or
`Unavailable` when required signals are unsupported). It never produces `CheckupVerdict::Info` /
`NOTE`, and it is excluded from `assessable`/`evaluated` counts.

The aggregate report retains `max_k_h`, `windows`, `high_windows`, `quiet_high_windows`,
`draw_windows`, `pump_windows`, `high_with_pump`, `high_pump_off`, `circulation_on_s`,
`circulation_known_s`, `blocked`, and abort counts/reasons, and can include a candidate carried
across a restart whose exact original start was unavailable for plotting. Each timed record in
`timeline.windows` pairs an accepted window's `start_s`/`end_s`, `rate_k_h`, `observed_s`,
`pump_marker`, `draw_marker`, and per-window `circulation` state (`unknown`, `on`, `off`, or
`off_settled`, packed into two bits of each 6-byte persisted window slot in schema `DXT2`/`DMT2`
without increasing RAM or flash size; restore also retains lossless read-only compatibility for
legacy `DXT1`/`DMT1` checkpoints with `circulation: unknown` and `DXR1`/`DMR1` barriers, bounded
multi-page `TryOlder` fallback across up to eight indexed candidates when newer matching-identity
pages are future-dated or expired, and ±2 s monotonic/wall clock drift tolerance on the timeline
anchor). In the **DHW tank cooling** row under **Plant diagnostics · 24 h**, consecutive completed
windows with `rate_k_h >= 0.8` K/h separated by at most 60 s are merged and shaded under the active
source's `dhw_tank` curve as one contiguous cooling range (visually distinguishing the range(s)
containing the peak hourly rate and selection), and the **DHW tank cooling** legend button toggles
band visibility (`aria-pressed`). Tapping a shaded range toggles its selection (a second tap on the
selected range or a tap outside dismisses it) to show the full time span, single-hour rate or
multi-hour duration with duration-weighted average and peak hourly rate, and a 2-to-3-sentence readout
bounded to aggregated drop shape (`draw_marker`), external circulation overlap (`circulation`,
claiming settled-off only when every constituent hour settled off), and internal-pump exclusion
(`pump_marker`). Below the chart, a labelled summary
reports the active rate or status alongside 24-hour external circulation correlation when
configured; the UI no longer displays the former energy calculation example.

**Project boundary:** These thresholds (`0.8` K/h shading/high-rate threshold, `0.4` K / 10-minute
draw-like anchor), endpoint confirmation with a 30-second closing grace, one-hour intervals and
settling filters are project choices, not Daikin limits or the EU standing-loss test. Candidates
tolerate at most 120 consecutive blind seconds and 10% blind time overall; coverage excludes blind
seconds. External circulation overlap needs 90% known state and five minutes on; its pump-off
label also needs two hours known off. It is distinct from the heat pump's internal water pump and
establishes no cause.

**Not established:** R5T is one point in a stratified tank. Net sensor cooling cannot establish
whole-tank heat loss, wasted energy, actual replacement electricity, a failed valve or a cause.
Draws may remove useful hot water; stratification, circulation and thermosiphoning can also change
this temperature. Zero net cooling does not mean zero heat transfer. No marker proves hydraulic
isolation, and no accepted window excludes losses in discarded intervals. Markers establish
presence, not duration or cause. The timeline records no per-interval exclusion cause; aggregate
abort reasons cannot label individual blanks, which mean only no timed completed window. Neither
its lifecycle start nor the last complete input sample establishes continuous coverage. Unseen
charging can still affect a later window. Missing replies or polling pauses establish no wiring defect.

Changing circulation identity retires DHW evidence independently. A pause under the same consent
keeps completed evidence and abort counts and discards the open candidate without recording an
abort. See the [restart and admission rules](PLANT.md#reboot-and-persistence) and the
[timeline contract](API.md#dhw-cooling-timeline) for retention and display scope.

<a id="diagnosis-cycling"></a>
### 3. Compressor cycling (`cycling`)

**External evidence:** A test report commissioned by the UK Department of Energy and Climate Change
studied one air-source and one ground-source heat pump with fixed compressor speeds. Runs shorter
than about six minutes reduced efficiency in the tested systems, while heat emission, water volume,
control, and outside temperature also affected the result ([R1], summary and sections 1–2). This
supports the relevance of very short runs but does not provide a universal Daikin limit. HomeHub
EKRHH Modbus exposes compressor run (31), pump (30), 3-way valve (37), operation mode (38), and
outdoor ambient temperature (44) as input registers ([D3], Modbus input registers).

**Firmware rule:** Starts and completed runs are retained separately. Within a continuous sampling
segment, unreadable compressor samples between known OFF and ON establish at least one inferred
start before readable duration accrues. A sample interval longer than 15 seconds breaks the segment.
Valve/mode inputs classify pure space heating, DHW or cooling. Missing class or RPS readings may
bridge at most 15 seconds between matching known-running endpoints, using their monotonic
timestamps independently of hourly duration booking. That bridge adds no readable coverage.
A changed recovered class, unknown stop edge or longer gap censors the run. A pure DHW run may
hold one final valve return to the room circuit for at most 30 seconds, accepted only at a known OFF
edge. The indoor mode must remain readable and may still say DHW; cooling, a return to the DHW
valve position or an unreadable tail is not a pure charge. A longer tail with no positively observed
heating mode is an unaccepted transition, never a proven handover. There is no start-edge allowance.
Positively observed uninterrupted heating/DHW handovers remain censored with their own cause;
their space phases never become heating runs. Other causes distinguish unaccepted transitions,
unreadable class/RPS, journal/window boundaries and unwitnessed starts.

The count population is the larger of completed runs and starts minus one, less proven handovers.
At least 90% must be classified. At least 90% of completed heating runtime plus unsafe censored
elapsed runtime must also be completed pure heating runtime; DHW runtime cannot mask missing long
heating runs. Censored elapsed time includes blind intervals and excludes only proven handovers.
Unwitnessed starts and journal/window boundaries have unknown full durations and always block
assessment; their runtime is only an observed lower bound. Saturated runtime/counters or inconsistent
cause counts also block the assessment. A counted start survives a restart only when the saved
hour containing that count restores. The new boot can observe the tail of a still-running compressor
as a censored `start` run without adding a start ([PLANT.md](PLANT.md#reboot-and-persistence)).
The [rolling chart trace](API.md#history-and-24-hour-checks) combines compatible saved observations
with current readings. The [run list](DIAGNOSTICS.md#compressor-cycling) pairs start and stop only in
a continuous segment. A restart breaks that segment. Completed-run classification and its own
short-gap allowance are independent of the chart.
When a run completes into its retained start hour after that hour was journaled, the firmware
requests a revised append ([persistence](ARCHITECTURE.md#history-and-diagnosis-persistence)).
Its hourly count and duration survive only if the revision is saved and restored. An earlier saved
copy can retain the start alone. The project infers that a missed revision tends to remove a long run because
this case requires a run to have crossed an hour boundary. Under
the count population above a lost run is not detected; it withholds the assessment only by pushing
either population gate (classified runs or runtime) below 90% or the completed heating runs below
12, and can otherwise shift (most likely shorten) the mean and change the result. An assessment
requires at least 12 completed space-heating runs and both population gates. A mean below ten
minutes produces **NOTE** immediately. A mean of ten minutes or more additionally requires a full
24-hour span and at least CHECKUP_REQUIRED_S of both paired classification and readable compressor
time to produce **OK**.

A profile without compressor speed gives **N/A**. When the valve or mode capability needed to
identify heating runs is absent (`class_unavailable`), the assessment is unavailable and the start
count remains available when observed. Temporary gaps in classification, too few heating runs or
an inadequate classified population leave an observation when usable compressor readings exist.
A supported compressor input without usable readings remains **CHECKING**. The status API carries
the detailed reason and the disclosure gives a short assessment.
There is no pooled starts/runtime fallback, and unfinished
runs never enter the completed mean. Completed-run evidence ages with its start edge. See
CHECKUP_CYCLING_MIN_STARTS, CHECKUP_CYCLING_SHORT_RUN_S and CHECKUP_CYCLING_CLASSIFIED_PCT in
[checkup.hpp](../main/logic/checkup.hpp). Fresh X10A or HomeHub Modbus (input 44) outdoor
minimum/mean accompanies only accepted completed heating runs, from samples whose predecessor was
also running, and changes no threshold.

The hourly fallback counts compressor running intervals of at most 15 seconds separately from completed
runs. Both endpoints must show the compressor running in the same heating or DHW class to assign
that interval. The DHW route identifies DHW. Space heating requires the room circuit and reported
heating mode. Other runtime, including confirmed defrost, stays unassigned. Hourly slot totals can
include parts of runs that start or finish outside the slot, whereas the 24-hour trend plots the
underlying compressor curve (`comp_rps` or `compressor_state`) with burst markers derived from
completed-run timestamps. The
[hourly API contract](API.md#history-and-24-hour-checks) defines how starts are assigned and which
slots establish elapsed duration. See the [core journal upgrade rules](PLANT.md#reboot-and-persistence)
for restore compatibility.

X10A and Modbus track separate 24 h cycling rings and traces without merging; switching the
displayed card source preserves both, while `stop_context` and `run_contexts` remain X10A-only
(`confirmed: false` in Modbus mode). In the dashboard disclosure, **cycling bursts** are grouped in
the browser strictly from `cycling.timeline.records` (`run_edges: true`, never inferred from 5-minute
`comp_rps` samples): two or more consecutive completed space-heating runs (`stop != null`, duration
`< 600` seconds) separated by pauses `<= 1800` seconds with no intervening longer or non-heating run
form one burst band overlaid on the active source's 24 h compressor trend (`comp_rps` on X10A,
`compressor_state` state track on Modbus-only).

**Project boundary:** Twelve heating runs, ten minutes, the 30-minute max burst-pause / minimum
2-run UI burst grouping, and the 90% evidence requirements are project heuristics, not limits copied
from R1 or specified by Daikin. R1 studied different,
non-modulating units and supports only the general relevance of short runs and system hydraulics.
The page-0x20 mapping and positive-compressor freshness pairing are project protocol evidence.
The 15-second gap allowance, 30-second DHW tail allowance, handover exclusion and both 90% gates
are project rules. Reference-installation observations dated 22–28 October 2026 contain valve-return
tails of 6–22 seconds; the 30-second bound adds sampling margin. This is field observation, not
manufacturer sequencing evidence. The anonymized synthetic equivalent is retained in
[the population replay](../test/checkup_population_fixture.hpp). Tail lengths on other models are unverified.
The unchanged R1 publication and report were reopened on 28 October 2026; they do not establish
these transition or population rules.

**Independent stop context:** The [status API](API.md#history-and-24-hour-checks) exposes the
separate `stop_context` observation. [`stop_context.hpp`](../main/logic/stop_context.hpp) observes a
witnessed running-to-stopped edge only after an observed OFF-to-running segment with recent
confirmed space-heating context. Cooling-only and DHW-only segments do not enter its denominator;
mixed transitions remain separate from pure completed heating runs. Five overlapping categories
record positive low-speed/temperature-gap, indoor request withdrawal, defrost, DHW transition and
route/mode transition evidence. An unclassified stop has no established positive category; it is
not a proven negative. Missing optional inputs affect their categories only. Complete means
readable sampled endpoints over the inclusive ±30-second window, never proof against between-poll
pulses. Gaps beyond 15 seconds, restart, shutdown and source changes censor incomplete windows.
A new run ends an overlapping pending window. Target changes withdraw the temperature category; it needs 30 seconds of stable reported target.
During confirmed space heating, the provisional positive rule is speed `> 0` and `<= 22 rps` with
reported pre-BUH R1T at least 2 K above the reported main leaving-water target. This is that
telemetry-pair difference, not controlled-loop overshoot; the request bit is the indoor unit's
compressor request (including DHW), not an external thermostat.

Daikin's Altherma 3 R W E-series guide ([D5], §10.6.5: [German p.199][D5-de-pdf];
[English p.188][D5-pdf]) permits a heating-only `[4.B]/[9-04]` overshoot allowance of **1–4 K**
above desired leaving-water temperature, and its indoor diagram (§16.2, English p.266) distinguishes
heat-exchanger outlet R1T from backup-heater outlet R2T. These model-family facts do not identify
the controller's X10A operands, installed setting, or sensor calibration; the setting stays unknown
unless independently read, and `+2 K` alone establishes no abnormality. The manuals and R1 Summary
(PDF p.3) were reopened on 5 November 2026: none validates `22 rps`, `+2 K`, or the temporal windows
as manufacturer thresholds, and no category proves minimum modulation, closed valves, oversizing,
an incorrect curve, or a stop cause. Recovery forgetting also withdraws accumulated and pending
Stop context for the remainder of that boot; see
[ARCHITECTURE.md](ARCHITECTURE.md#history-and-diagnosis-persistence) for restoration, forgetting, and
pre-commit reset limits.

**Not established:** The note identifies neither oversizing nor incorrect hydraulic balancing.
The observed run population and its outdoor context do not establish building load, delivered heat
or continuous weather coverage. A compressor pause around defrost can split an operating sequence
into separate recorded runs. The [production observation below](#diagnosis-defrost) recorded such a
pause on the hot-water route. Its timing does not establish a space-heating start or stop.

**Per-run context (`run_contexts`):** [`cycling_run_context.hpp`](../main/logic/cycling_run_context.hpp)
tracks X10A runs alongside the timed cycling trace. The [API](API.md#history-and-24-hour-checks)
defines the fields, capacity and measurement fallbacks. The low-speed rule uses `22 rps`, `+2 K`
leaving-water-minus-target, and `30 s` of target stability. A `TargetChanged` or `TargetRaised`
event requires a cumulative same-direction leaving-water target shift of at least `1.0 °C`
(`CYCLING_RUN_TARGET_STEP_MIN_TENTHS = 10`) within the `30 s` window (`STOP_CONTEXT_WINDOW_US`);
weather-curve micro-ticks smaller than `1.0 °C` accumulate without firing `TargetChanged` /
`TargetRaised`, resetting `target_stable_us`, or suppressing `low_rps_above_target`. The tracker
refines the cause for up to `30 s` after the stop or until the next start. An unreadable-RPS
interruption of up to `15 s` can bridge a run without adding measurements for the gap. A longer
gap resets the run tracker. A startup tail whose last observed `defrost == On` is within `30 s` of
run start can reclassify at a heating or DHW sample with `defrost == Off`. This requires at least
`15 s` since the first `Off` without another sampled `On`. This can promote `DefrostStart` to
`DhwStart`, `AfterDefrost` after a defrost or Other-mode stop within `10 min`, or `Unknown`. Stop
precedence orders defrost > DHW transition > target lowered > low speed above target > request
withdrawal > normal stop. A qualified target change during the run clears provisional above-target
evidence. A qualified target drop after the stop clears `low_rps_above_target` if it takes over
stop attribution.

An individual run row shows low flow when `stop_kind` is `low_rps_above_target` and a positive flow
is `<= 0.65 × flow_typical_l_min`. A zero stop sample cannot satisfy this comparison.
The dashboard groups at least two consecutive completed space-heating runs shorter than ten
minutes with pauses of at most thirty minutes into a burst, and displays runs overlapping any
selected 1-hour window with their full start-to-stop span. Within a selected burst or hourly burst
finding, the low-flow finding requires at least two `low_rps_above_target` stops and at least one
run with that stop kind whose positive flow satisfies the same comparison.
The summary uses the lowest qualifying flow and its own reference. A finalized run uses its saved
reference, which can be unavailable. Pausing resets the active tracker and ends pending refinement.
These summaries cannot establish the physical root cause of a stop, minimum modulation,
closed valves, an external thermostat or oversizing. See the
[history persistence contract](ARCHITECTURE.md#history-and-diagnosis-persistence).

<a id="diagnosis-defrost"></a>
### 4. Defrost events (`defrost`)

**External evidence:** Daikin lists defrost as an operating mode and a manually activatable function;
commissioning must maintain minimum water flow during defrost and backup-heater operation ([D1],
sections 8.4.8, 8.4.9, and 9.3–9.4). Experimental research shows that icing and defrost behaviour
depend strongly on outside-air temperature, relative humidity, and heat-exchanger state ([R2]).

**Firmware rule:** Rising edges count defrost starts. Defrost share uses only intervals with
readable compressor and defrost states at both endpoints. At least three paired events and more
than 15% of paired compressor runtime produce **NOTE** immediately. A reassuring assessment
additionally requires a complete 24-hour span and 90% paired coverage. Fewer events or no paired runtime remain observations with a reason; no readable defrost observation remains CHECKING.
Missing readings remain missing, not zero. HomeHub EKRHH and native Altherma 4 expose only a
combined `Defrost / Restart` flag on input `35`, which cannot separate reverse-cycle defrost from
restart preparation, so `checkup_modbus_coverage` leaves `defrost` unsupported (`unavailable`,
hidden in Modbus UI mode). See CHECKUP_DEFROST_MIN_COUNT and CHECKUP_DEFROST_SHARE_PCT in [checkup.hpp](../main/logic/checkup.hpp).

The X10A outdoor minimum, mean and sample count use fresh outdoor readings from the paired
running-compressor population, including intervals with defrost off. They do not alter the rule.
The separately reported de-icer temperature does not enter this population.

The optional last-start detail tracks the latest readable OFF-to-ON defrost transition across
consecutive X10A samples at most 15 seconds apart. Its time belongs to the ON sample. A readable
transition is recorded when its route or temperature is unknown. Route context requires both
X10A samples to show a running compressor and the same route, classified from the controller's
valve and mode signals.
Space heating requires heating mode and the space route valve signal. The tank route requires the
tank route valve signal and heating or hot-water mode; cooling and held-over or unknown compressor
states leave the route null. Outside air comes from a fresh, supported profile reading in the ON
sample of a qualified transition, preserving physical `0.0 °C` without a zero-is-absent rule.
Unreadable route or air evidence stays unknown. Outdoor coil context uses `Instrument::OutdoorHeatExchanger`
(`0x20/2`, converter `105` with `"heat exch"` / `"deicer"` labels), which excludes geothermal
`2 phase thermistor (R4T)` shares on `0x20/2` and leaves outdoor-to-coil spread and post-defrost
recovery unevaluated. The report exposes only starts less than 24 hours old in the current source
and diagnostics generation; pausing (`Off`) resets edge tracking without bridging paused time.
The latest witnessed start within 24 hours persists across compatible reboots via single-page
flash checkpoints and reset barriers (`DFS1`/`DFR1`, 4-slot candidate index with `TryOlder` fallback
on future-dated pages) for the same model, X10A source, and diagnostics generation once stop
inputs are configured and time is synchronized. Source, profile, or generation changes retire the
saved start and queue a `DFR1` barrier. A history-forget request hides the detail, queues
suppression, and stops collection for the rest of the boot, even if clearing the journal fails.

**Field observation:** On 14 November 2026 at 18:55–19:02 UTC, official dev firmware 1.0.16-dev.8
with the EBLA/EDLA D-series 4–8 kW profile recorded one defrost event on the hot-water route. The
diagnosis counted 267 seconds of paired defrost and compressor runtime. Archived publications
spanned about 397 seconds from the first to the last readable ON state, including reported
compressor stops. In 148 of 176 paired water-side publications with positive flow and reported
compressor speed above 5 rps, the pre-backup-heater outlet R1T read below the inlet R4T. Outdoor
air read 2.5 °C in those publications. Matching publication times give no guarantee of simultaneous
sampling. This case leaves warm-weather defrost, space-heating defrost, post-defrost recovery and
physical outdoor-coil identity unverified.

**Project boundary:** The three-event requirement and 15% share are project heuristics, not Daikin
limits. The page-0x20 mapping and positive-compressor freshness pairing are project evidence, not a
published Daikin protocol guarantee. X10A supplies neither humidity nor whole-coil surface/ice state.

**Not established:** Frequent defrost can be normal in cold, wet weather. Neither the share nor
the optional outdoor context establishes blocked airflow, refrigerant shortage, sensor failure or
continuous weather coverage.

<a id="diagnosis-pressure"></a>
### 5. Lowest water pressure (`pressure`)

**External evidence:** For the Altherma 3 R W models listed in [D1], Daikin's troubleshooting
procedure requires pump inlet pressure **above 1 bar** and names the pressure sensor, expansion
vessel, valve, and pre-pressure as checks ([D1], section 12.3.4, printed page 87). Other Altherma
manuals also state at least or above 1 bar, but the permitted filling and operating range remains
model-specific ([D2], section 8.1.3). Native Altherma 4 Modbus lists water pressure in input
register 79 with an ambiguous 10–600 bar range note ([D4], section 7.2).

**Firmware rule:** All-zero uninitialized hydronic pages (`0x60`–`0x62`) are withheld at decode time
before caching, trend history, and diagnostics ([availability.hpp](../main/logic/availability.hpp)).
The 24-hour `water_pressure` trend folds 5-minute minimums (`TrendRing::fold_min` in
[history.hpp](../main/logic/history.hpp)). In diagnostics (`checkup_step`), a reading enters
`min_bar` only after pressure stays continuously readable and at or below **1.0 bar**
(`CHECKUP_BAR_WARN_TENTHS` -> `confirmed_low` -> **NOTE**) or at or below **0.5 bar**
(`CHECKUP_BAR_CRIT_TENTHS` -> `confirmed_critical` -> **WARNING**) for **60 continuously observed
seconds** (`CHECKUP_PRESSURE_CONFIRM_S`); transient single-poll dips do not latch `min_bar` or raise
a finding, while confirmed 0.0 bar readings are retained unchanged. The API publishes the
observed-at timestamp only with synchronized wall time, current pressure only when the last fresh
sample supplied it, and separate `confirmed_low` / `confirmed_critical` flags. A reassuring `Ok`
result requires a full day and 90% readable pressure time. HomeHub EKRHH exposes no water-pressure
register, and native Altherma 4 input 79's centibar scaling remains physically unverified, so
`checkup_modbus_coverage` withholds `pressure` from automated verdicts (`unavailable`, hidden in
Modbus UI mode). See `CHECKUP_BAR_WARN_TENTHS`, `CHECKUP_BAR_CRIT_TENTHS`, and
`CHECKUP_PRESSURE_CONFIRM_S` in [checkup.hpp](../main/logic/checkup.hpp).

**Project boundary:** The one-minute confirmation is a project filter, and the 1.0 bar (*Low*) and
0.5 bar (*Critical*) thresholds are project diagnostic boundaries, not every model's filling
specification.

**Not established:** A confirmed low or zero value does not identify water loss, air, or an
expansion-vessel problem. Its timestamp retains neither the raw frame nor the then-current validity
context, and decoding acceptance does not establish sensor accuracy. A current normal reading
cannot erase an earlier confirmed drop within the 24-hour window or explain its cause.

<a id="diagnosis-flow"></a>
### 6. Lowest water flow (`flow`)

**External evidence:** Minimum water flow is model-specific. [D1] states `12 l/min` and fault 7H for
the listed Altherma 3 R W units (sections 6.4.3, 9.4.1, and 12.4). An Altherma 3 H HT F manual states
`25 l/min` or `22 l/min`, depending on the variant ([D2], section 8.1.3). HomeHub EKRHH Modbus
exposes flow in input register 49 scaled by 1/100 to `l/min`, alongside pump, compressor, defrost,
hot start, 3-way valve, operating mode and normal space operation ([D3], section 9.2.2). One
firmware-wide good/bad limit would therefore be incorrect.

[D5], sections 6.5.1, 10.6.3, and 16.2, distinguishes the heating controller difference
(leaving-water setpoint minus return) from a measured difference and documents sensor roles without
defining a passive pump-only agreement tolerance; its 10 K radiator case and startup,
backup-heater, and zone-priority exceptions apply to ERGA04–08E and EHBH/EHBX04–08E, with R1T at
the plate heat exchanger outlet, R4T at its inlet, and R2T after the backup heater. [D6], section 11,
pp. 48–49, establishes the corresponding water-side sensor roles for EBLA09–14D and EDLA09–14D
(both editions checked on 14 November 2026). [D7], section 6.2.3, pp. 47–50, places the EKMIK
mixing station and its separate pump in the lower-temperature main heating zone across layouts with
and without hydraulic separators. The X10A input mapping comes from the project catalog.

**Firmware rule:** The check reports the lowest accepted flow after the internal pump ran
continuously for at least 60 seconds. It assigns no good/bad assessment. On Modbus,
`checkup_modbus_coverage` enables `flow` only when `HomeHub` EKRHH scaling is affirmatively
verified (`ModbusProfileBasis::Affirmative` via probe register 79)
and the committed row carries `!cv.modbus_flow_scale_unverified`; `Probing`, `Fallback`, and native
`Altherma4` sweeps leave `flow` unsupported (`unavailable`, withheld from Modbus checkups), and
Modbus mode leaves `flow.hydronic` unpopulated (`confirmed:false`, `dated:false`, `reason_code:0`,
null metrics). See CHECKUP_FLOW_RUNUP_S and the Flow branch in [checkup.hpp](../main/logic/checkup.hpp).

The 60-second `min_l_min` remains in `/status.health` independently of the heating minimum
shown in the **Min. flow rate** diagnosis row.

The independent X10A hydronic population uses the same completed X10A sweep for measured pre-heater
leaving water, return water, flow and the required operating witnesses. Readable endpoints count
toward observed time. Eligible endpoints additionally require positive flow, an active pump and
compressor, Heating mode, the space route, both backup-heater steps off and defrost off. A declared
special-phase witness must be readable and inactive. An ambiguous phase identity excludes the
profile; an absent or withheld phase limits the population. Invalid witnesses, a gap or sweep longer
than 15 seconds, a source or consent change or a monotonic clock discontinuity reset run-up.
Toggling diagnostics off and back on within the same diagnostics generation preserves completed
24-hour buckets while resetting live run-up continuity so paused time is never bridged.

The first sample after 600 continuous eligible seconds enters the ranges. Qualified time requires
two qualified endpoints. The signed spread is measured leaving water minus return. Water ranges
are sample-weighted. Effort is 100 minus a valid, finite 0–100 pump command, with its own sample
count. Dated hours use the shared `HYDR` v2 journal (`method: 2`, `178 B` / `89` words inside the
256-byte `HistoryJournalSource::Checkup` slot, with automatic fail-closed v1 `124 B` migration) with
independent method, schema, model, source and consent identity. Clock loss and incomplete replay are
exposed separately. Each hour also retains the five-minute windows containing samples tied at its
exact stored flow minimum. The report uses only windows from hours tied at the overall minimum.
Compatible older `HYDR` v2 hours retain their minimum with unknown locations. The timing mask uses
type-specific journal header bytes (`pad[8..9]`) covered by the record CRC, staying compatible with
v2 headers that ignore these bytes.

The independent HomeHub EKRHH heating minimum uses affirmative flow coverage and a positive
reading from a completed Modbus sweep. Each eligible sweep must show the pump and compressor on
(inputs 30 and 31), defrost and hot start off (35 and 36), the space-heating valve route (37),
heating mode (38) and active normal space operation (53). The intervening fast sweeps must confirm
all seven operating witnesses (30, 31, 35–38 and 53). Missing or invalid inputs, a sweep or gap longer
than 15 seconds, or a link or consent interruption breaks continuity. After 600 continuous eligible
seconds, dated readings in tenths of a litre per minute contribute to independent hour
buckets and five-minute minimum masks persisted across compatible reboots via single-page flash
checkpoints and reset barriers (`MHF1`/`MHR1` under `HistoryJournalSource::Checkup`, 8-slot
candidate index with `TryOlder` fallback on future-dated pages, 900 s periodic interval and
bounded shutdown offer) for the same model, Modbus source, and diagnostics generation. The first
dated sweep anchors the UTC projection from monotonic time. Wall time is checked to millisecond
precision against that fixed projection. The report withholds the minimum when the deviation exceeds
two seconds. A dated sweep outside that tolerance clears the accumulated hours, schedules an `MHR1`
barrier, and restarts qualification, including when smaller successive corrections add up to the
deviation. Previously qualified hours can still report dated evidence after a link interruption or
compatible reboot. A target, profile, or diagnostics-generation change, loss of flow coverage, or
suppression clears the Modbus window and schedules an `MHR1` barrier to retire older records; a
factory-forget request clears live state, latches suppression for the rest of the boot, and erases
the history partition even if clearing the journal fails.

The **Min. flow rate** diagnosis row prefers a qualified X10A minimum and uses the qualified HomeHub Modbus minimum when
X10A has none. The two sources contribute separately, and the recorded windows can shade only the
corresponding curve.

Water-temperature agreement (`flow.water_agreement`) shares the same `HYDR` v2 hour slot and `15 s`
gap / `observed_us` frame without altering H1 `candidate_us`, `qualified_us`, `spread`, `flow`, or
`pump_command_pct`. Its shared pump-only quiescent gate requires readable valid base witnesses
(`observed == true`), `pump == On`, `flow >= 5.0 l/min`, `rps == 0`, `buh1 == Off`, `buh2 == Off`,
`defrost == Off`, `(!bsh_supported || bsh == Off)` (`bsh_supported && bsh == Unknown` ->
`missing_witness`; `bsh_ambiguous && valve_dhw == On` -> `heater_active`), and readable unchanged
`valve_dhw` (flip -> `valve_changed`), while allowing `Restart standby` (`0x10/1/306`) and
`IuOperationMode == Stop`/`Other`. `r1_r4` (`R1T - R4T`) and `r2_r1` (`R2T - R1T`) use independent
10 x 30 s sub-buckets; after `600 s` quiescent settling and `>= 300 s` continuous sub-bucket span
with peak-to-peak excursion `<= 0.5 K` on both sensors of a pair, samples enter that pair (`windows`
increments once per continuous quiescent run, including across UTC hour boundaries); otherwise
settled samples report `not_stationary`. Absent/invalid/ambiguous `R2T` (`0x61/4/105`) resets only
`r2_r1` (`AgreementR2tUnavailable`), `valve_dhw == On` sets `AgreementDhwRoute`, and Modbus or
unconfirmed/suppressed X10A leaves `water_agreement` null. See [the API contract](API.md#qualified-water-circuit-observations).

The optional secondary comparison additionally requires the exact ERRA08–12E + ELSH/X(B) ECH₂O
profile, an unambiguous publishable EKMIK temperature at `0x65/4` and current main-zone pump
and external heating-request witnesses in the same sweep. It uses the water-circuit heating
admission above and 600 seconds of continuous secondary evidence. The sample-weighted mean of
R1T minus EKMIK retains its sign. Only consecutive accepted endpoints contribute duration.
An interrupted, paused, clock-reversed or stale run clears the comparison. The HTTP view also
withholds the comparison when more than 15 seconds have elapsed since the start of the latest
accepted sweep, and Modbus diagnostics leaves it null. The live comparison adds no journal fields.
No shipped profile currently provides this complete input set.

**Project boundary:** The 60-second pump run-up, 600-second settling, 300-second stability window,
`0.5 K` drift cap, `5.0 l/min` circulation floor, 15-second continuity limit and two-second Modbus
clock tolerance all come from this project. No validated active-zone controller target is available
in current queryable profiles. No 900-second pattern
classifier, 9 K alarm or model minimum compressor speed is inferred. The secondary comparison
keeps zone intent unknown even where multiple setpoints are visible.

**Not established:** The 60-second pump minimum has no retained location or operating-mode
context. The qualified heating minimum mask locates readings at five-minute resolution. It carries
no per-reading timestamp or duration. The separate first and last accepted timestamps retain
second resolution. HomeHub's operating flags do not establish backup-heater state or inactive
special phases beyond defrost and hot start, so the two heating populations have different input
requirements. Neither value establishes design flow, a general comparison
with commissioning limits, or a hydraulic restriction. The hydronic ranges do not establish steady operation,
emitter output, bypass, restriction, sensor calibration or available pump head. Passive `r1_r4` and `r2_r1`
agreement does not prove sensor accuracy or calibration, does not exclude external heat sources,
stratification, or valve leakage, and never adjusts or subtracts raw telemetry. The secondary
temperature difference alone establishes neither flow through a separator nor heat lost from a
buffer or extra electricity use.

<a id="diagnosis-heater"></a>
### 7. Electric backup and booster heaters (`heater`)

**External evidence:** Daikin documents several legitimate reasons for heater operation. Depending
on configuration, the booster heater can support domestic-hot-water preparation, disinfection, or
operation outside the heat pump's operating range. Backup and/or booster heaters can carry load in
emergency operation after a heat-pump failure ([D1], sections 8.4.6 and 8.4.9, printed pages 66 and
71–72). The manual also requires sufficient water flow during backup-heater and defrost operation
([D1], section 9.4, printed page 80).

**Firmware rule:** The diagnosis separately totals observed active seconds for electric backup
heater (BUH) steps in the water circuit and the tank booster heater (BSH). Usable runtime evidence
is published immediately as **MEASURED**, without waiting for 24 hours. A zero applies only to
readable observed intervals; unsupported or unreadable inputs remain null. Proving BUH off requires
every profile-provided step to be readable; either readable active step proves on. On Modbus,
`checkup_modbus_coverage` enables `bsh` (HomeHub EKRHH input register 32, [D3]) while `buh` steps
remain unsupported and null; `/status` leaves `heater.context` as an unconfirmed X10A placeholder
(`confirmed: false`, null `epoch`, metrics and channel objects). See the Heater branch in
[checkup.hpp](../main/logic/checkup.hpp).

The independent [`heater_context.hpp`](../main/logic/heater_context.hpp) reducer admits only
completed, current-source X10A sweeps with current consent and profile capability. Separate BUH
and BSH clocks require readable matching heater states at both interval endpoints, with gaps no
greater than 15 seconds. Either readable BUH step proves ON; OFF requires every expected step.
Unknown and changing intervals remain explicit. Emergency and error are separate categories;
Warning/Caution is not emergency. Other overlapping categories observe defrost/recovery, DHW
route, the supported hydronic Silent Mode flag, cold/mild outdoor context, compressor stopped and
Silent Mode with mild space heating. Unvalidated `Low noise control` is not classified.

Recovery starts only at a witnessed defrost-ON to defrost-OFF edge in confirmed space heating,
expires after 300 seconds and cannot resume after route/cooling/unknown-segment interruption.
Fresh X10A outdoor evidence needs its own compressor-positive witness. Missing optional inputs
affect their dependent categories only. The per-heater context union, overlap, unknown and
unclassified populations are published independently; simultaneous BUH+BSH never share one
subtracted OR clock. The separate journal restores each heater's complete compatible hourly
revision after physical CRC and scope/fence proof. Opaque/damaged records refuse new archive
admission; indispensable reset fences and damaged sectors are preserved during journal rotation.
Fresh live observations do not certify that archive. See the [wire contract](API.md) and
[storage architecture](ARCHITECTURE.md).

**Project boundary:** The 15-second endpoint gap, 300-second recovery, cold ≤+2 °C / mild >+2 °C
split and 900 seconds of accumulated Silent Mode/mild-heating heater time are provisional project
heuristics. Positive samples may be shown before a full second accumulates. No new whole-day
absence assessment is issued. Sampled co-occurrence does not establish continuous intermediate
states. The existing D1 heater sections were reopened on 6 November 2026; they do not validate
these proprietary flag categories, recovery duration or numerical heuristics.

**Not established:** Runtime alone establishes neither energy consumed, unnecessary use nor a
defect. Electrical power, delivered heat and the controller's operating reason are not supplied by
this counter. Context additionally establishes neither bivalence, a disinfection cycle nor the
operating reason. The owner's existing monitored electrical circuit cannot establish coverage of
every heater supply.

<a id="diagnosis-retries"></a>
### 8. Protection-limit counter changes (`retries`)

**External evidence:** The project register map contains five separate X10A counters for discharge
temperature, compressor inverter current, high pressure, low pressure, and inverter-fin temperature,
plus reported limiter flags (`drop_discharge`, `drop_inv_current`, `drop_hp`, `drop_lp`, `drop_fin`,
`drop_other`, `silent_mode`, `low_noise`, `power_limit_1..4`) across pages `0x10`, `0x60`, and `0x62`
([register 0x10](REGISTERS.md#register-0x10), [register 0x60](REGISTERS.md#register-0x60), [register 0x62](REGISTERS.md#register-0x62)). Daikin documents related fault and protection classes,
including high pressure, compressor overheating, and inverter overcurrent, in its error-code table
([D1], section 12.4), and Daikin's Altherma 3 R W guide ([D5], **4P629085-1E**, 2024-04:
[official English PDF][D5-pdf], sections 6.6 (p.56), "Quiet" (p.198), and 16.2) describes system
power limitation and reduced Quiet capacity without establishing proprietary Drop-bit semantics or
proving a binding limit, and distinguishes pre-BUH leaving-water R1T from
post-BUH R2T.

**Firmware rule:** Each counter must strictly increase between comparable readable endpoints.
All profile-declared counters and the compressor state must be readable at both endpoints. A
non-zero startup value is a baseline; a decrease invalidates the comparison for that interval. A
usable comparison without an increase displays **TENTATIVE**; a comparable increase displays
**NOTE**. Both retain experimental evidence and appear without a day-long wait. Each hour in
`CheckupBucket` (journal layout version `6`) records a 5-bit per-counter increase mask (`retry_mask`)
alongside `CHECKUP_F_RETRY`, and `/status.health` publishes the increased counters under `counters`
using stable slugs (`discharge_temp`, `inv_current`, `high_pressure`, `low_pressure`, `fin_temp`)
via `checkup_retry_counter_name()`. Neither HomeHub EKRHH nor native Altherma 4 Modbus exposes
page-0x10 protection-limit counters, so `checkup_modbus_coverage` leaves `retries` unsupported
(`unavailable`, hidden in Modbus UI mode). See `checkup_retry_index()`,
`checkup_retry_counter_name()`, `CHECKUP_RETRY_COUNT`, and the Retries branch in
[checkup.hpp](../main/logic/checkup.hpp). Independently of `CAP_RETRIES`,
[`limit_deficit.hpp`](../main/logic/limit_deficit.hpp),
[`limit_deficit_input.hpp`](../main/logic/limit_deficit_input.hpp),
[`limit_deficit_hourly.hpp`](../main/logic/limit_deficit_hourly.hpp), and
[`limit_deficit_store.cpp`](../main/limit_deficit_store.cpp) track nine X10A limiter channels
(`PowerLimit` aggregates declared `PowerLimit1..4` steps: `On` if any is `On`, `Off` only when all
declared steps are readable `Off`, `Unknown` otherwise) and settled LWT target deficit (`CAP_DEFICIT`
requiring exact `CompressorRps`, `DhwValve`, `IuOperationMode`, `Defrost`, `LeavingWaterPreBuh` R1T,
and `LwSetpointMain` without R2T/`LwSetpointAdd` substitution). Project constants are `MAX_GAP_US =
15 s`, `SETTLE_US = 900 s` continuous confirmed space heating at steady `LwSetpointMain`,
`DEFICIT_THRESHOLD_TENTHS = -20` (`-2.0 K`), and `NOTICE_US = 1800 s` separately for
`max_consecutive_deficit_us` and `any_limiter_deficit_us` (`1,799 s` unthrottled + `1 s` limited
sets `deficit_notice = true` and `limited_deficit_notice = false`). Modbus inputs never enter the
store and serialize an unconfirmed placeholder (`confirmed: false`).

**Experimental boundary:** Public Daikin documentation does not establish complete semantics for
the five X10A counters (reset/wrap behaviour, guaranteed event counting, and causal assignment are
unknown), nor do Daikin manuals specify `900 s` settling, `−2.0 K` deficit, or `1,800 s` notice
durations — those timing and delta thresholds are provisional project heuristics bound into the
hourly journal rule fingerprint.

**Not established:** An increase is not a specific fault, and no observed increase does not prove
that protection limiting never occurred. The retained 5-bit mask identifies which of the five
counters strictly increased within the 24-hour window, but exact timestamps, increment counts,
operating causes, and limiting intensity cannot be reconstructed from it. Observed limiter and
deficit durations likewise do not identify a compressor capacity shortfall, sizing flaw, electrical
meter reading, or cause-and-effect link; missing or held endpoints and between-sample intervals
remain unknown.

## Sources

### Manufacturer documentation

<a id="source-d1"></a>

- **[D1]** Daikin, *Daikin Altherma 3 R W – Installer reference guide*, models
  ERGA04–08DAV3(A) + EHBH/X04+08DA, document **4P496758-1B**, revision 2019-10:
  [official PDF][D1-pdf]. Sections used: 6.4.3 water volume/flow; 8.4.6 tank; 8.4.8 information;
  8.4.9 installer settings; 9.3–9.4 commissioning; 12.3.4 pump noise; 12.4 error codes.

<a id="source-d2"></a>

- **[D2]** Daikin, *Daikin Altherma 3 H HT F – Installer reference guide*, models
  EPRA14–18D + ETVH16SU18+23E, document **4P644738-1D**, revision 2023-10:
  [official PDF][D2-pdf]. Sections used: 8.1.1 water-circuit requirements and 8.1.3 volume/flow;
  minimum pressure 1 bar and model-dependent minimum flow of 25 or 22 l/min.

<a id="source-d3"></a>

- **[D3]** Daikin, *EKRHH Daikin HomeHub – Installer reference guide*, model
  EKRHH, document **4P744838-1E**, revision 2026-01:
  [official PDF][D3-pdf]. Sections used: 9.2.2, pp. 42–43, input registers (unit fault 21,
  error code 22, subcode 23, internal pump 30, compressor 31, tank booster heater BSH 32,
  defrost 35, hot start 36, 3-way valve 37, operation mode 38, DHW sensor R5T 43, outdoor
  ambient 44, flow 49 scaled by 1/100 and normal space operation 53), and 9.2.3, p. 44,
  special return values. Checked 24 November 2026.

<a id="source-d4"></a>

- **[D4]** Daikin, *Daikin Altherma 4 H – Configuration reference guide*, models
  EPBX/EPSX/EPVX 07–14 with MMI v3.x.x, document **4P773396-1C**, revision 2026-02:
  [official PDF][D4-pdf]. Sections used: 7.2 Modbus TCP holding and input registers (shared
  fault/pump/compressor/BSH/valve/mode/R5T/outdoor registers and extended input register 79 water
  pressure; checked 17 November 2026).

<a id="source-d5"></a>

- **[D5]** Daikin, *Daikin Altherma 3 R W – Installer reference guide*, models
  ERGA04–08EVA/EV7/EVH/EVH7 + EHBH/X04–08E(6V/9W), document **4P629085-1E**, revision 2024-04:
  [official English PDF][D5-pdf] and [official German PDF][D5-de-pdf]. Sections used: 6.5.1–6.5.4
  leaving/return water ΔT and operating envelope; 6.6 (p.56) power limitation; "Quiet" (p.198)
  capacity reduction; 10.6.3 space-heating control; 10.6.5 compressor-stop `[4.B]/[9-04]` overshoot
  allowance; 16.2 indoor R1T/R2T/R4T piping diagram (checked 5 and 14 November 2026).

<a id="source-d6"></a>

- **[D6]** Daikin, *Daikin Altherma 3 M – Installation manual*, models
  EBLA09–14D3V3/W1 + EDLA09–14D3V3/W1, document **4P620239-1B**, revision 2022-05:
  [official PDF][D6-pdf]. Sections used: 11, pp. 48–49, water-side R1T/R2T/R4T sensor roles
  (checked 14 November 2026).

<a id="source-d7"></a>

- **[D7]** Daikin, *Daikin Altherma 3 R MT ECH₂O – Installer reference guide*, models
  ERRA08–12EV3/EW1 + ELSH/ELSX(B)-E, document **4P759885-1C**, revision 2025-11:
  [official PDF][D7-pdf]. Sections used: 6.2.3, pp. 47–50, EKMIK mixing station and main-zone pump
  topology.

### Regulation and research

<a id="source-e1"></a>

- **[E1]** European Commission, Regulation (EU) No 814/2013 on ecodesign requirements for water
  heaters and hot-water storage tanks: [official EUR-Lex text][E1-web]. Sections used: Article 2(17),
  Annex II section 2, and Annex III section 7.

<a id="source-e2"></a>

- **[E2]** NIST Chemistry WebBook, SRD 69, *Water*, CAS 7732-18-5: [official data][E2-web],
  “Liquid Phase Heat Capacity (Shomate Equation)”, 298–500 K, and molecular weight 18.0153 g/mol.
  Underlying source: M. W. Chase Jr., *NIST-JANAF Thermochemical Tables*, fourth edition,
  1998. The equation gives approximately 4.18 kJ/(kg K) at 298.15–333.15 K; checked 25 October 2026.

- **OpenEnergyMonitor**, *Heat Pump Monitoring* & *Carnot Efficiency* documentation:
  [Heat Pump Monitoring][oem-monitor] and [Carnot Efficiency][oem-carnot]. Documents comparing
  measured heat-pump COP against ideal Carnot (`T_sink / (T_sink - T_src)`) and the empirical
  heat-exchanger approach offsets (`+2 K` sink, `-5 K` air-source, `-3 K` brine/ground-source);
  does **not** establish a universal Daikin fault threshold or `% per K` efficiency rule.

<a id="source-r1"></a>

- **[R1]** Robert Green / EA Technology for DECC, *The Effects of Cycling on Heat Pump Performance*,
  project 46640, November 2012: [official publication page][R1-web] and [test report][R1-pdf]. The
  results apply to the tested units and do **not** establish this project's ten-minute threshold.

<a id="source-r2"></a>

- **[R2]** Y.-G. Chen and X.-M. Guo, *Dynamic defrosting characteristics of air source heat pump and
  effects of outdoor air parameters on defrost cycle performance*, Applied Thermal Engineering 29
  (2009), 2701–2707, DOI 10.1016/j.applthermaleng.2009.01.003:
  [publisher page and abstract][R2-doi]. The study supports dependence on outdoor conditions, not
  this project's 15% heuristic.

## Maintenance rule

A diagnosis change is not documentation-complete until this page still names the observation,
external basis, project boundary, and claim limit for every affected row. A new threshold may be
called a **manufacturer limit** only when a primary source for the matching model family is cited
with document number, revision, and section. Otherwise it remains clearly labelled as an
observation, project heuristic, or experimental rule.

The CI gate `scripts/run-diagnostic-evidence-audit.sh` binds these claims to the current diagnosis
implementation, visible diagnosis IDs, five protection counters, and the related project evidence
in `docs/REGISTERS.md`. It also checks the complete evidence matrix, source references, HTTPS
resolution, and each catalogued Daikin source's models, document number, revision, and used section.
The refrigerant observation's inline source is outside the catalog and checked by review only. A
change to any of those inputs or this page raises `E010`. Refresh the fingerprint only after a content review
with `$diagnostic-evidence-review`:

```bash
scripts/run-diagnostic-evidence-audit.sh --update
scripts/run-diagnostic-evidence-audit.sh
tools/diagnostic_evidence/selftest.sh
```

The fingerprint records that code, claims, and catalog were reviewed together. It does not by itself
prove that a source is technically applicable; that remains the human part of the gate.

[D1]: #source-d1
[D2]: #source-d2
[D3]: #source-d3
[D4]: #source-d4
[D5]: #source-d5
[D6]: #source-d6
[D7]: #source-d7
[E1]: #source-e1
[E2]: #source-e2
[R1]: #source-r1
[R2]: #source-r2
[D1-pdf]: https://my.daikin.eu/content/dam/document-library/Installer-reference-guide/heat/EHBH-D6V%2C%20EHBH-D9W%2C%20EHBX-D6V%2C%20EHBX-D9W%2C%20ERGA04-08DV%2C%20ERGA04-08DVA_4PEN496758-1B_2019_10_Installer%20reference%20guide_English.pdf
[D2-pdf]: https://www.daikin.eu/content/dam/document-library/Installer-reference-guide/heat/air-to-water-heat-pump-high-temperature/epra14-18dw7/EPRA014-018D%28V.W%29.EPRA14-18D%28V.W%297.ETVH16UE6V%287%29_Installer%20reference%20guide_4PEN644738-1D_English.pdf
[D3-pdf]: https://www.daikin.eu/content/dam/document-library/Installer-reference-guide/heat/accessories/ekrhh/EKRHH_Installer%20reference%20guide_4PEN744838-1E_English.pdf
[D4-pdf]: https://www.daikin.gr/content/dam/document-library/configuration-reference-guide/heat/air-to-water-heat-pump-high-temperature/epbx10a9w/EPBX%28U%2907A.EPBX%28U%2910A4V.EPBX10A9W.EPBX14A4V.EPBX%28U%2914A9W.EPSX%28B%2907A.EPSX%28B%2910A.EPSX%28B%2914A.EPVX07%28U%29A.EPVX%2810.14%29%28U%29A4V.EPVX%2810.14%29A9W_Configuration%20reference%20guide_4PEN773396-1C_English.pdf
[D5-pdf]: https://www.daikin.eu/content/dam/document-library/Installer-reference-guide/heat/air-to-water-heat-pump-low-temperature/erga-ev7/EHBH-E%286V.9W%29.EHBX-E%286V.9W%29.ERGA04-08EVA.ERGA-EV%287.H.H7%29_Installer%20reference%20guide_4PEN629085-1E_English.pdf
[D5-de-pdf]: https://www.daikin.de/content/dam/document-library/Installer-reference-guide/heat/air-to-water-heat-pump-low-temperature/erga-ev7/EHBH-E%286V.9W%29.EHBX-E%286V.9W%29.ERGA04-08EVA.ERGA-EV%287.H.H7%29_Installer%20reference%20guide_4PDE629085-1E_German.pdf
[D6-pdf]: https://www.daikin.co.uk/content/dam/document-library/installation-manuals/heat/air-to-water-heat-pump-low-temperature/ebla09-14dv3/EB_DLA09-14D3V3_W1_EB_DLA-D3V3_W1_Installation%20manual_4PEN620239-1B_English.pdf
[D7-pdf]: https://www.daikin.eu/content/dam/document-library/Installer-reference-guide/heat/air-to-water-heat-pump-medium-temperature/elsh-e/ELSH%28B%29-E.ELSX%28B%29-E.ERRA-EV37.ERRA-EW17.ERRA08-12EV3.ERRA08-12EW1_Installer%20reference%20guide_4PEN759885-1C_English.pdf#page=49
[monobloc-ca-pdf]: https://www.daikin.at/content/dam/document-library/Installer-reference-guide/heat/air-to-water-heat-pump-low-temperature/EBLQ05-07CV3-EDLQ04-07CV3_4PDE405544-1E_Installer%20Reference%20Guide_German.pdf
[E1-web]: https://eur-lex.europa.eu/eli/reg/2013/814/oj/eng
[E2-web]: https://webbook.nist.gov/cgi/cbook.cgi?ID=C7732185&Units=SI&Mask=2#Thermo-Condensed
[oem-monitor]: https://docs.openenergymonitor.org/heatpumps/index.html
[oem-carnot]: https://learn.openenergymonitor.org/sustainable-energy/energy/carnot-efficiency
[R1-web]: https://www.gov.uk/government/publications/heat-pump-performance-effects-of-cycling
[R1-pdf]: https://assets.publishing.service.gov.uk/media/5a78e0d9e5274a2acd18a7c6/7389-effects-cycling-heat-pump-performance.pdf
[R2-doi]: https://doi.org/10.1016/j.applthermaleng.2009.01.003
