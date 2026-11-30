# HTTP and configuration reference

Base URL: `http://daikin-altherma-esp32.local` or the device's current IP. This is an unauthenticated,
unencrypted **trusted-LAN** API. [SECURITY.md](SECURITY.md) defines Host/Origin restrictions and
privacy; [ARCHITECTURE.md](ARCHITECTURE.md) describes ownership. HTTP implementation lives in
`main/http_*.cpp`; JSON field emission is in `main/http_status.cpp`.

## Surface and errors

The trusted-LAN route count of 39 includes assets, aliases and the catch-all. The open setup AP
serves only provisioning (`/`, `/index.html`, `/favicon.ico`, `/set_wifi` and captive GET fallback).
A withheld GET serves the setup page; a withheld POST is 404. `/scan`, live data, configuration other
than WiFi, OTA and MCP are not available on that AP.

Body-bearing POSTs require `Content-Type: application/json`, except the binary OTA upload below.
JSON bodies are reassembled to the route's fixed capacity with room for a terminator; empty,
oversized, truncated or stalled bodies are rejected.
Configuration JSON requires one object and at most 16 container levels; scalars, arrays, raw or
decoded NUL and trailing non-whitespace fail before any setting is applied.
Request bodies use Content-Length; Transfer-Encoding is unsupported. A supplied length must match
the SDK's representable body length; mismatched or unsupported framing closes the connection.
Supplied configuration fields must have their documented JSON type; integer fields require finite,
representable whole numbers. Missing fields retain the route's documented meaning.
Incoming socket reads normally share one 30-second monotonic budget across headers, body and SDK
purge; an admitted OTA upload gets 300 seconds from the same first-header start. Progress cannot
extend either budget. A blocking receive can add its five-second timeout. Successful body
settlement resets the budget for the next keep-alive request. Unread-body
cleanup admits receives for two seconds and checks an 8 KiB cap after each 128-byte receive
(up to 8 KiB + 128 bytes); an active receive can add its socket timeout. Larger/slower cleanup
closes the connection.
Validation errors generally return `400 {"ok":false,"error":"…"}`; selected routes also include a
stable `code`. A conflict/proof requirement is 409, failed hardware evidence 422, route-owned
persistence failure 500, and OOM/busy/unavailable service 503. Success and a saved setting are
separate facts: inspect `ok`, `saved` and `reboot` where the route returns them.

Status, values, history, WiFi scans, diagnostic text and MCP results stream bounded chunks. Chunk boundaries
have no JSON/domain meaning. An allocation failure before emission returns 503; a later failure
closes an incomplete stream without appending a replacement response. Values and dwell metadata
are staged before emission. Valid UTF-8 text is preserved; each invalid text byte is represented by
U+FFFD in JSON output without changing configuration. Clients must reject truncated JSON.

During active OTA, every non-OTA route fails fast with a small busy-503, including assets, both
`/models` and `/diag` forms and MCP. Only OTA routes remain reachable. The common admission guard
also refuses non-OTA work below a 6,144-byte contiguous internal block.

## Assets

| GET route | Result |
|---|---|
| `/`, `/index.html` | Embedded gzip device UI; setup page on the provisioning surface |
| `/favicon.ico` | Embedded setup/dashboard icon |
| `/heat-pump-icon.png` | Dashboard app icon; LAN only |
| `/locale.js?lang=<code>[&v=<tag>]` | Device-local locale pack (`de` or one of four cognate packs) with app-image ETag and optional immutable cache tag; LAN only |
| `/mcp` | Embedded MCP setup page; no API or external requests. SSE-only GET receives 405; see [MCP.md](MCP.md) |

The UI locale codes are `en`, `de`, `es`, `fr`, `it`, `pl`, `cs`, `uk`, `zh`, `ja`, `nb`, `sv`, `fi`.
English is embedded in the startup page; `de` serves its own plain gzipped catalog, and the
remaining codes serve one of four self-contained cognate packs (`es/fr/it`, `pl/cs/uk`, `nb/sv/fi`,
`zh/ja`). A missing language argument returns 400; an unsupported code (including `en` on this asset
route) returns 404. Matching the running image's `v=<tag>` enables `private, max-age=31536000, immutable`
caching alongside the per-code `ETag`; missing or mismatched tags fall back to `no-cache`.
Catalog value labels and API error prose remain English. The browser UI polls; there is no `/events`
or live WebSocket route.

## GET /status

A snapshot of device configuration and source evidence. `status_schema_version:2` identifies the
current schema. A missing version identifies legacy schema 1. Optional measurements are null when unknown;
unset identifying strings remain empty. Independent source snapshots do not imply simultaneous
physical measurement. `?redact=1` applies the [report redaction contract](SECURITY.md#report-redaction-contract).

### Migrating API clients to status schema 2

Schema 2 omits `heating_curve`, `reference_temperature`, `weather_forecast`, `history.room_rows`,
`sys.stack_min_free_bytes.weather` and `health.status`. Remove clients' calls to `/set_ref_temp`
and `/set_weather` and requests for `/history` with `source=room`.
See [plant features after upgrading](PLANT.md#after-upgrading-to-status-schema-2) for the owner-facing
changes and [MQTT migrations](MQTT.md#migrations) for topic and discovery cleanup.

### Device, links and configuration

| Object | Fields | Meaning |
|---|---|---|
| Root | `status_schema_version`, `version`, `platform`, `uptime_s`, `boot_id`, `app_elf_sha256`, `pins_avail` | Running build, uptime, 16-hex-digit random per-boot token and X10A-eligible GPIOs. The configured nine-character ELF hash prefix helps correlate symbols; it is not full artifact/flash verification. |
| `board` | `led_gpio`, `led_type`, `led_inverted`, `btn_gpio`, `btn_active_low`, `user_set`, `preset_id`, `preset_name`, `vendor`, `pins_local`, `presets` | Persisted hardware identity and local-I/O candidates, excluding current X10A claims. A preset fills fields; submission saves them. |
| `board.config_revision` | Unsigned 32-bit integer | RAM-only configuration revision for draft validation. Pair with `boot_id`. |
| `board.presets[]` | `id`, `name`, `vendor`, `led_gpio`, `led_type`, `led_inverted`, `btn_gpio`, `btn_active_low`, `i2c_pins` | Supported hardware presets. A selected identity remains listed even if its original factory pins are now unavailable; other presets whose pins are claimed (including detected Ethernet) are withheld. |
| `wifi` | `ssid`, `ip`, `rssi`, `connected`, `bssid`, `mac`, `std`, `rolled_back` | BSSID/PHY standard are null offline. `rolled_back` is sticky until the next WiFi save. |
| `net` | `kind`, `ip`, `eth` | Active transport (`none`, `wifi`, `eth`) and its address, independent of X10A/HomeHub. |
| `net.eth` | `supported`, `present`, `link`, `lease`, `ip`, `mac`, `speed_mbps`, `full_duplex`, `pins{ sclk,cs,miso,mosi }` | Build support, detected controller, cable and DHCP are distinct. Speed/duplex are null without link. |
| `mqtt` | `configured`, `connected`, `tls`, `has_creds`, `broker`, `base`, `base_custom`, `error`, `retirement_evidence` | Effective base vs explicit custom choice. `has_creds` reports stored presence, never credentials, even if the broker is disabled. Retirement bit mask is defined below. |
| `syslog` | `configured`, `resolved`, `reachable`, `queue_dropped`, `host`, `port`, `error` | Saved target and DNS/advisory reachability. Queue refusal cannot prove UDP delivery or collector retention. |
| `ntp` | `server`, `synced`, `time` | Configured server; false/null until sync, then RFC 3339 UTC (empty if calendar conversion is invalid). |
| `ota` | `channel`, `busy`, `state` | Saved `release`/`dev` feed choice (independent of the running version), whether an OTA check/update/upload owns the worker, and compact worker state (`idle`, `checking`, `updating`, `done`, `error`). |
| `ui` | `lang` | `auto` or a supported locale; manual override applies to all clients. |
| `diagnostics` | `enabled`, `source`, `effective_source`, `available_sources` | Default-off persisted plant-diagnostics consent, configured display source (`"x10a"` or `"modbus"`, default `"x10a"`), active fallback-resolved source (`"x10a"` or `"modbus"`), and detected available sources (`[]`, `["x10a"]`, `["modbus"]`, or both). Missing in an older response means off. |
| `hp` | `proto`, `rx`, `tx`, `connected`, `last_ok_s`, `registers`, `values`, `crc_err`, `timeout_err` | X10A transport and poll counters. `last_ok_s` is the age of the last sweep with an answer (`-1` before the first); once it reaches `MQTT_X10A_OFFLINE_GRACE_S`, `connected` is `false` and `values` is `0`. |
| `profile` | `id` | This boot's selected profile; never a durable model lock. |
| `detect` | `proto`, `rx`, `tx`, `valid`, `capacity_kw`, `capacity_kw_iu`, `ou_eeprom`, `candidates`, `families`, `ambiguous`, `model{ name,family,marketing }` or null | Fingerprint and candidates. Ambiguity leaves unestablished model fields null; decoder `profile.id` is separate. Outdoor and indoor capacities are separate and null without evidence. |
| `modbus` | `enabled`, `connected`, `discovering`, `searched`, `profile`, `profile_basis`, `host`, `port`, `unit_id`, `rx`, `fails`, `values`, `task_stack_min_free_bytes`, `plant_gate_known`, `plant_gate_active`, `heating_mode_known`, `heating_mode_active`, optional `error`, `error_code`, `error_detail`, `error_register` | Independent read-only Modbus. Profile/basis identify HomeHub or native Altherma 4 semantics. Empty host disables it. Manual discovery is request-local; `discovering` stays false. Gate and mode need individually fresh valid replies. |
| `sys` | `free_heap`, `min_free_heap`, `max_alloc`, `heap_restarts`, `mqtt_skipped`, `mqtt_quiesced`, `poll_skipped`, `reset_reason`, optional `config_unreadable:true`, `safe_mode`, `safe_mode_cause`, `stack_min_free_bytes` | Heap bytes (`max_alloc`: largest contiguous internal block), cycle loss, reset/recovery and kept unreadable service settings; the optional flag survives redaction. |
| `sys.stack_min_free_bytes` | `httpd`, `poll`, `mqtt`, `modbus`, `ota`, `syslog`, `env3`, `led`, `button`, `wifi_watchdog`, `eth_fallback`, `captive_dns`, `ota_health`, `http_deadline`, `main`, `sdk_mqtt` | Boot-local sampled minimum free stack bytes; null until that task was sampled. Samples survive task recreation. `sdk_mqtt` uses transport-task callbacks; synchronous caller error events do not sample it. |
| `last_crash` | null or `{reason,reason_code,fault,coredump[,task,pc,backtrace,corrupted,elf_sha256]}` | Current boot reset/fault plus any stored dump summary. Stored incident age/reset relationship remain unknown even for matching ELF. Proven foreign dumps are preserved but suppressed. Dump presence is live; dismissal preserves `sys.reset_reason`. |

`mqtt.retirement_evidence` is a maintainer bit mask. Journal bits remain zero before journal service;
the discovery ownership check can set `0x100` earlier. Without MQTT the mask is zero.
Bits `0x001` / `0x080` distinguish a nonempty matching predecessor actually **loaded this boot**
from durable metadata for the current target; saving alone does not prove restoration.
`0x002` is the missing/empty bootstrap boundary, `0x004` a foreign base/board, `0x100` an operator
migration boundary (including unproven retained discovery ownership), and `0x040` pending retirement. Error bits are `0x008` (load), `0x010`
(incompatible record/unknown profile) and `0x020` (save). Errors clear after recovery; loaded and
boundary evidence remains for the boot. This record never establishes physical model identity.
See [MQTT migrations](MQTT.md#migrations) for scope and owner actions.

### Optional inputs

`env3` fields: `type`, `supported`, `enabled`, `sda`, `scl`, `connected`, `fresh`, `age_s`,
`temperature_c`, `humidity_pct`, `pressure_hpa`, `error`, `samples`, `errors`, `pins_avail`, `presets`.
Support requires an M5Stack board preset. Readings are null unless fresh. I²C candidates reserve
live X10A pins and are offered before a board change; `/set_board` validates the whole proposed
snapshot, including its LED/button claims.

`circulation_source` fields:

```text
configured, name, topic, power_path, timestamp_path, max_age_s,
on_threshold_w, off_threshold_w, confirm_s, subscribed, has_value, power_w, state,
source_at, source_unix_s, timestamp_source, age_s, fresh, freshness_reason,
retained, messages, errors, rejections, optional error
```

`state` is confirmed `on`, `off` or `unknown`, using hysteresis and the confirmation window. A single
power spike or a reading in the hysteresis band is not proof of off/on. This independently measured
DHW circulation witness runs only while plant diagnostics is enabled.

`gas_comparison` fields (always emitted at top level):

```text
configured, elec_price, gas_price, gas_efficiency_pct, currency, break_even_az
```

`configured` is `true` when both `elec_price` and `gas_price` are positive (half-set tariffs are
rejected); when unconfigured, `elec_price`, `gas_price` and `break_even_az` are `null`.
`gas_efficiency_pct` is a read-only `88` (fixed `88%` gross calorific value $H_s$ modern
condensing gas boiler baseline), `currency` defaults to `"EUR"` within the curated 12-code
allowlist (`EUR`, `CHF`, `GBP`, `USD`, `PLN`, `CZK`, `SEK`, `NOK`, `DKK`, `UAH`, `JPY`, `CNY`),
and `break_even_az = (elec_price * 0.88) / gas_price`.

### History and 24-hour checks

`history` fields: `epoch`, `dt`, `persist`, `dwell_persist`, `rows[{id,label}]`, `modbus_rows[{id,label}]`,
`env3_rows[{id,label}]`. Trend ids name concepts; labels follow the active source and profile.
Unsupported rows are omitted. RAM adoption verdicts include `accept`, `power_cycle`, `wrong_catalog`, `bad_crc`,
`wrong_version`, `no_record`, `safe_mode`, `not_committed`, `stale_commit`; they do not report flash
restoration. `stale_commit` means unmeasurable age, not an ordinary stalled raster (booked as gaps).
Individual Modbus/ENV III rings may be retired beside an X10A `accept`. Dwell v4 books restart
blind time itself, so its verdict can be `accept` beside trend age refusals.

`health` fields: `source`, `covered_s`, `span_s`, `source_fresh`, `source_age_s`, `persist`, `full_span`,
`available`, `assessable`, `evaluated`, `checks`. `health.source` is the active display
source (`"x10a"` or `"modbus"`, matching `diagnostics.effective_source`); X10A and HomeHub Modbus
accumulate separate 24 h stores in parallel. Disabled diagnostics, a pending whole-source reset or
an unreadable checkup snapshot yield placeholder checks and suppress cycling and tank-cooling
charts. Fault history is captured separately. Use `persist` and `diagnostics.enabled` to interpret
placeholder checks.
`span_s` combines time since the active store's current diagnostics window first accepted a sampling callback
with any carried restore duration, capped at 24 hours. A callback can start the clock without
readable data. Restore estimates the earlier span from one nominal hour before the earliest
selected record's end. The estimate can include gaps and nominal time before a short restart
record. `covered_s` reports observed source context. Each check has its own `observed_s`/`required_s`,
so one signal cannot lend coverage to another. `source_age_s` is null before a nonempty sample on
that source;
empty pause/failure callbacks cannot renew it. `source_fresh` applies the 15-second observation-age
bound at read time. A stale source
withholds current fault-clear/current pressure and reassuring assessments; dated findings remain.
The serializer captures `health.persist`, the judged window, Cycling hours and the DHW chart
snapshot under the same checkup lock.
In `"modbus"` mode, `defrost`, `pressure`, `retries`, and (on Altherma 4, `Probing`, or `Fallback`
sweeps where Input 49 scaling is unverified) `flow` report `unavailable` (`checkup_modbus_coverage`),
and the X10A-only `cycling.stop_context`, `flow.hydronic`, `heater.context`, and
`retries.limit_deficit` emit placeholder `confirmed:false` objects (`dated:false`, null metrics) without leaking X10A evidence. `flow.secondary_supply` and
`flow.water_agreement` stay null. The separate `flow.heating_minimum` can report either source.
`health.persist:"flash_pending"` means flash recovery has yet to establish whether compatible
hours exist. It can wait for clock or source confirmation. A replay read error is logged and
stops that attempt for the current boot.
`fresh` means none were selected. `flash` means admissible dated hourly reconstruction with live
precedence. Completed RAM hours are never adopted. `unknown` means the snapshot was unreadable.
`model_changed` covers a source or link reset. `diagnostics_disabled` and `diagnostics_changed`
also reflect a live consent transition. Other refusal values describe startup integrity or safe mode.

Each check has `id`, `verdict`, `evidence`, `reason`, `observed_s`, `required_s` and its applicable
numbers. Verdicts are `unavailable`, `collecting`, `ok`, `info`, `warn`; an `ok` with observation
evidence is a measurement, not a good/bad assessment. The reading order and main evidence are:

| Id | Evidence fields |
|---|---|
| `fault` | `active`, optional `latest`, optional `timeline` |
| `dhw_loss` | `max_k_h`, `windows`, `high_windows`, `quiet_high_windows`, `draw_windows`, `pump_windows`, `high_with_pump`, `high_pump_off`, `circulation_on_s`, `circulation_known_s`, `candidate_s`, `settle_remaining_s`, `aborts`, `abort_reasons`, `best_aborted_s`, `blocked`, optional `timeline` |
| `cycling` | `starts`, `mean_run_s`, `space_runs`, `space_mean_run_s`, `dhw_runs`, `dhw_mean_run_s`, `cooling_runs`, `censored_runs`, `censored_transition_runs`, `censored_handover_runs`, `censored_unreadable_runs`, `censored_restart_runs`, `censored_start_runs`, `classified_runtime_s`, `censored_runtime_s`, `runtime_saturated`, `split`, `hours`, `outdoor_source`, `outdoor_min_c`, `outdoor_mean_c`, `outdoor_samples`, optional `timeline`, optional `run_contexts`, optional `flow_typical_l_min`, `stop_context` |
| `defrost` | `count`, `share_pct`, `paired_count`, `defrost_s`, `run_s`, `outdoor_source`, `outdoor_min_c`, `outdoor_mean_c`, `outdoor_samples`, `last_observed_start` |
| `pressure` | `min_bar`, `current_bar`, `min_unix_s`, `confirmed_low`, `confirmed_critical` |
| `flow` | `min_l_min`, independent `hydronic` observations, nullable `minimum_windows`, `heating_minimum`, `water_agreement` and `secondary_supply` |
| `heater` | `buh_min`, `bsh_min`, `buh_s`, `bsh_s`, `buh_observed_s`, `bsh_observed_s`, `context` |
| `retries` | `seen`, `counters`, `limit_deficit` |

For `retries`, `counters` lists the stable slugs (`discharge_temp`, `inv_current`, `high_pressure`, `low_pressure`, `fin_temp`) for any of the five protection counters that strictly increased in the 24-hour window (empty when none increased or unavailable), and `limit_deficit` reports the independent X10A limiter-flag and settled pre-BUH space-heating target-deficit payload (or an unconfirmed placeholder in Modbus mode).

For `dhw_loss`, `max_k_h` is the maximum completed one-hour **net sensor cooling**, not standing
heat loss. `high_windows` counts rates ≥0.8 K/h and `quiet_high_windows` retains the count without
internal-pump or draw-like markers; `dhw_loss` stays observation-only (`ok` / `observation_only` once
a window completes, never `info`). `draw_windows` and `pump_windows` count all marked windows
independently and can overlap; they do not identify the maximum's context. `blocked:true`
with `unavailable`/`no_eligible_windows` means a full DHW evidence day without a completed window,
even if no candidate could open. It does not establish signal coverage or a cause. The `reading`
abort reason includes invalid temperatures and an unconfirmed closing endpoint after a 30-second
grace. An unsupported profile also uses `unavailable`, with `blocked:false`.

<a id="dhw-cooling-timeline"></a>
**DHW cooling timeline.** Optional `dhw_loss.timeline` includes exact completed windows, including
compatible records restored from flash. It needs unredacted status, enabled diagnostics, a confirmed
supported source, and an admitted caller-owned snapshot allocation. It shares the cycling chart's
values/TLS admission guard. New windows can appear without a synchronized clock. Restore requires
synchronized time, matching diagnostics consent, source, profile, and circulation identity.
The field first appears after a live sample starts the trace or a compatible checkpoint restores it.
The `window_end_s`, `since_s`, and non-null `observed_end_s` coordinates are uint32 seconds.

| Timeline field | Contract |
|---|---|
| `epoch` | Nonzero uint32 collection, reset, or coordinate-frame generation for this boot and source. Withdrawing restored windows after a confirmed clock step advances it. |
| `window_end_s` | Right edge in whole seconds on the timeline's monotonic frame. |
| `since_s` | Start of collection, extended back to the first restored start if earlier. At clock-step withdrawal it moves to the first current-boot window's start if one is still stored at that point, otherwise to the boot origin on the same timeline frame. Subsequent window expiry leaves this coordinate in place. It conveys no continuous coverage. |
| `observed_end_s` | Coordinate of the last current-boot sample with plausible R5T and readable valve, internal-pump and tank-heater inputs. Null until such a sample arrives. |
| `unix_s` | Optional synchronized Unix-seconds anchor **at `window_end_s`**. The two monotonic bounds around the clock read must map to the same wall second. |
| `live` | Boolean freshness of complete DHW inputs and the source, checked against the 15-second limit before rounding timestamps. |
| `windows` | Array of at most 24 completed windows, oldest first, with no overlaps. |

Each `timeline.windows` entry has `start_s` and `end_s` (uint32 timeline seconds), `rate_k_h`
(nonnegative net sensor cooling, serialized with one decimal), `observed_s` (readable seconds,
excluding tolerated blind time), boolean `pump_marker` and `draw_marker`, and `circulation`
(`"unknown"`, `"on"`, `"off"`, or `"off_settled"`). The pump marker is
internal hydronic-pump presence, **not** the external circulation witness. The draw marker is a
temperature-shape observation, **not** proven water use. `circulation` captures the optional
external DHW circulation pump witness for that exact window under the same 90% coverage, 5-minute
ON, and 2-hour continuous OFF settling bounds (`"off"` means 90% known and zero ON seconds without
reaching the 2-hour settled OFF threshold). None of these markers measures duration or proves a cause.

Actual endpoints are independently quantized to whole seconds. The evaluator accepts 3600–3630
elapsed whole seconds; the quantized endpoint difference can therefore be 3600–3631 seconds.
Rate and observed seconds retain the evaluator's original calculation. Retention uses completion
ends in `(window_end_s - 86400, window_end_s]`,
including on reads after polling stops. A retained start may precede the left edge. Restoring
earlier windows can adopt a new, biased uptime frame so pre-boot endpoints remain unsigned.
Use endpoint differences for durations. With `unix_s`, map coordinate `s` to
`unix_s - window_end_s + s`. Without that anchor, use times relative to the snapshot.
Retention advances with the monotonic clock. Restoration or first checkpoint preparation sets the
wall anchor. A confirmed wall-clock reading within one second of the predicted time retains that
anchor. A larger confirmed difference withdraws restored windows and schedules a journal barrier.
Current-boot measurements keep their monotonic frame. See
[reboot and persistence](PLANT.md#reboot-and-persistence) for barrier durability.

`windows:[]` means eligible collection has begun but no accepted timed completion is retained.
An absent timeline can mean unsupported, reset, disabled, redacted, allocation-denied or unreadable
state; it is not zero cooling. Scope UI state to `boot_id`, `history.epoch`, `health.source` and
`timeline.epoch`. Clear the previous chart selection when the timeline is absent or invalid, the
diagnosis snapshot is unreadable, or any scope key changes; unlike cycling, omission cannot reuse a
cache. Unshaded intervals on the tank chart do not distinguish excluded, below-threshold, or
missing windows.

Exact completion-end retention and aggregate hourly expiry differ, so timed and aggregate counts
can differ in either direction. Shaded cooling windows on the tank chart come from exact windows. A
candidate carried across a reboot can still contribute aggregate evidence under existing rules. Each
timed window needs both original endpoints. Source/profile, circulation-identity and consent-generation
resets clear timed detail. While a circulation reset is pending, snapshots exclude the previous DHW scope's
evidence and progress. Other checks continue reporting. Same-generation pause/resume preserves
retained completed windows and leaves a gap for paused time. When both source slots
observe the factory-forget latch, they stop recording timed samples for that boot, even if erasure
fails. The snapshot checks the latch before returning timed detail. A response already holding
that checked snapshot can finish sending it. See [method and claim limits](DIAGNOSTIC_EVIDENCE.md#diagnosis-dhw-loss).

Unestablished numeric evidence is null. `reason` is empty when no qualification applies; otherwise:
`unsupported`, `day_incomplete`, `input_coverage`, `no_eligible_windows`, `class_unavailable`,
`class_coverage`, `heating_runs_insufficient`, `class_population_incomplete`, `observation_only`,
`no_paired_runtime`, `defrost_events_insufficient` or `source_stale`.

Positive `cycling.starts` reports a counted lower bound, including before readable compressor
duration accrues. A count alone leaves the diagnosis `collecting`. With no counted start or
readable duration, `cycling.starts` is null.

Cycling class counts describe completed runs. `censored_runs` includes five mutually exclusive
causes: `transition` (an unaccepted class transition), `handover` (a positively observed continuous
heating/DHW handover), `unreadable` (class/RPS uncertainty), `restart` (a journal/window boundary),
and `start` (the start was not witnessed). Their fields are null without class evidence. Proven
handovers remain visible but are excluded from the 90% run-count denominator. No space phase of
a handover enters the heating mean. `classified_runtime_s` is completed pure **space-heating**
runtime; `censored_runtime_s` includes elapsed time of other censored runs, excluding proven
handovers. Known-start elapsed time includes blind intervals. Unwitnessed starts or journal/window
boundaries provide only observed lower bounds and always block assessment. Otherwise space runtime
must cover at least 90% of their sum. A per-hour
censored runtime saturated at 65,535 seconds makes `runtime_saturated:true`, reports a lower bound,
and blocks an assessment. Counter saturation or inconsistent cause totals also blocks it.
`split` identifies an eligible heating-only assessment. No pooled all-mode assessment exists;
legacy `mean_run_s` remains present as null. Transition/gap rules and limitations are in
[DIAGNOSTIC_EVIDENCE.md](DIAGNOSTIC_EVIDENCE.md#diagnosis-cycling).

`cycling.hours` contains up to 24 slots, oldest first. The signed `bucket` identifies each slot
within `boot_id` and `cycling.hours_epoch`. Source resets, journal restoration or re-anchoring
after collection stops can start a new epoch. `end_unix_s` gives the mapped or journaled end
when known. The journal may clamp the saved end into its assigned wall-clock hour. The open slot
alone has `elapsed_s`, the monotonic seconds since its start, from 0 to 3600. `restored:true`
identifies a saved slot whose original elapsed duration is unknown. It may be a short record saved
at restart. `expired:true` keeps only the slot's position after its evidence ages out. Its duration
and gap estimate are unknown. Only closed slots with a current-format identity and neither flag
use a nominal 3600 seconds. Legacy slots also have unknown elapsed duration. Infer missing time
from `observed_s` only when the elapsed duration is known.

`starts` is a lower bound based on available readings. Within a continuous segment, known OFF
followed by missing readings and a return to known ON establishes at least one start. The firmware
adds it to the slot of the recovering ON sample. It may have happened in an earlier slot. With no
counted start and no readable compressor time, the slot has no start evidence. `observed_s`
reports readable compressor seconds. Without them, `run_s:0` establishes no runtime. When
`run_s` is positive, `space_s` and `dhw_s` report positively witnessed heating and hot-water
runtime, including zero when no time could be assigned to that mode. The rest of `run_s` remains
unassigned. Hourly runtime and starts measure different populations and cannot produce an
average completed run.

`cycling.timeline` is optional. It requires unredacted status, enabled diagnostics, a synchronized
clock, eligible compressor observations and space for the snapshot. Eligible observations can come
from compatible flash records or live readings.
Factory history forgetting advances `history.epoch` and suppresses the precise timeline for the
rest of the boot, even if the journal erase fails.
`unix_s` is the Unix time at the right edge. `boot_s`, when present, gives current uptime at the
snapshot in whole seconds. With this field the chart runs from 0 to `window_end_s:86400`, and
the Unix time of coordinate `s` is `unix_s - window_end_s + s`. A wall-clock correction changes
the Unix times assigned to this boot's observations. Restored observations keep their saved Unix
times. The firmware omits the restored segment if its checkpoint is in the future or its samples
overlap the start of this boot on the corrected clock. Legacy snapshots without `boot_s` use
boot-relative monotonic coordinates.
`observed_end_s` gives the latest chart sample on the same scale as the records. Time after that
sample is missing. `live` indicates whether the trace includes a sample from this boot.
`run_edges:true` identifies snapshots with support for both start and stop points. Older snapshots
can show starts without supplying stop data for run details.
Each of up to 192 `records` packs the sample coordinate in the high bits and a kind in the low
three bits. Kind 0 is a gap, 1 is no established runtime, 2 is other runtime, 3 is heating, 4 is
hot water, 5 is a detected start and 6 is a detected stop.
Kinds 0–4 describe intervals from their timestamp up to the next interval record, or up to
`observed_end_s` for the final interval. Kind 5 marks the first readable ON after an adjacent
readable OFF at most 15 seconds earlier. Kind 6 marks the first readable OFF after an adjacent
readable ON within the same limit. These point records describe sample times and leave interval
state unchanged. The compressor can change state between the two samples. Pair a start and stop
only within continuous compressor observations. A restart leaves a gap. Readers that only count
starts can skip kind 6.
Dashboard versions that reject kind 6 can show hourly counts when available. The dashboard
[reloads on a detected firmware image change](DESIGN.md#4-information-architecture-the-state-machine).
Starts inferred across missing samples have no point in the trace. The bounded buffer can lose
records within the 24-hour window if it fills. The opening state is unknown until the first
retained interval boundary unless the trace establishes a state at the left edge. The chart counts
individual starts at or after its cutoff. The diagnosis total expires whole hourly slots and can
include inferred and restored counts. The two totals can differ in either direction.

When X10A diagnostics are active and the snapshot carries an unredacted `timeline`, `/status` may
also include `cycling.run_contexts` (up to 48 live or restored runs on the `timeline` boot-aligned
`s` coordinate frame) and `cycling.flow_typical_l_min`. The latter is the median of positive
reported flows in `L/min` among the retained runs. A run must be complete, be labeled `space`,
have started within the rolling 24 hours and have lasted `>= 600 s`. Retained runs can include
heating-to-hot-water handovers and eligible fallback flow readings. The median is emitted when
`> 0`. Each `run_contexts[]` entry carries `at` (`s`), `mode` (`space`, `dhw`, `cooling`,
`other`, `unknown`) and `start_kind` (`cooldown_restart`, `request_on`, `target_raised`,
`after_defrost`, `after_dhw`, `defrost_start`, `dhw_start`, `unknown`), plus optional `stop` (`s`) and
`stop_kind` (`low_rps_above_target`, `request_withdrawal`, `target_changed`, `defrost`,
`dhw_transition`, `normal`, `unknown`) once stopped, optional endpoint/pre-start temperatures in `°C`
(`start_lwt_c`, `start_target_c`, `start_target_prev_c`, `lwt_c`, `rwt_c`, `target_c`, `target_prev_c`,
`outdoor_c`), and run flow in `L/min` (`flow_l_min`, `>= 0`). Temperatures can use the last valid
reading without an age limit. Missing start water and target temperatures can be filled during
the first five seconds of a run. The flow average uses positive samples
after a `30 s` warm-up and falls back to the average of positive samples over the whole run.
When neither average is available, a valid stop sample can supply the value, including zero.
The entry also includes settled minimum compressor speed in `rps`
(`min_rps`, `> 0`, `>= 30 s` warm-up with full-run fallback), and `low_rps_above_target:true` for
qualifying space-heating evidence in the 30 seconds before the stop. The flag can accompany
another `stop_kind`. The [diagnostic evidence guide](DIAGNOSTIC_EVIDENCE.md#diagnosis-cycling)
defines when target changes clear this evidence and how the stop kind is selected.
A completed run can carry `flow_reference_fixed:true` after post-stop
refinement and a per-run `flow_typical_l_min` when a positive reference was available at that
point. A fixed reference without a value means the comparison was unavailable. Consumers can use
the rolling median for provisional contexts and older reports. `restored:true` marks a saved run
whose edges matched the restored checkpoint. Saved times use the journal's original mapping.
Match both pre-boot edges in the emitted `timeline` before attaching the run to a row. Record
eviction or a clock correction can omit those edges.
The serializer always omits `run_contexts` and `flow_typical_l_min` for Modbus and in redacted
reports. Unredacted X10A output can omit the fields when empty, on allocation failure or after
reset/forget. Completed-run verdicts use their independent hourly evidence.

`cycling.stop_context` is an independent observation object; it changes no legacy cycling field or
verdict. `denominator` names `witnessed_stops_recent_heating`, the separately counted witnessed
compressor stops with recent confirmed heating context. Counts overlap and must not be summed as
exclusive causes. `categories` contains `low_rps_above_main_target`, `request_withdrawal`, `defrost`,
`dhw_transition` and `route_mode_transition`, each with `supported`, `positive`, `evaluable` and
`complete`. Evaluable means a positive was established or the complete sampled window was readable;
complete alone permits a sampled-window negative. Readable endpoints do not exclude pulses between
polls. Unsupported categories have null counts. Stop-population counts are null before confirmed
readable coverage and zero for a covered population with no stops. Source metadata such as
`observed_hours` and `dropped` can be numeric as soon as the source is confirmed.
Numeric source values must be consumed completely; binary witnesses require the converter's exact
`0` or `1` token. Malformed values leave the affected observation unknown.

These overlapping qualifiers count stops in that same retained population, not individual signal
changes. They age with the original stop hour and reset with its observation lifecycle.

| Field | A stop contributes one when… |
|---|---|
| `unclassified_stops` | No positive category was established; this is not a proven negative. |
| `unknown_stops` | At least one of the five categories is not evaluable, including unsupported input. |
| `partial_stops` | At least one category lacks a complete sampled window. |
| `censored_stops` | Its pending window ended early. |
| `target_changed` | A reported target change was observed within its window. |
| `time_overflow` | Its monotonic deadline could not be represented. |

`saturated` marks clamped counters as lower bounds. Separately, `dropped` is a lower bound on
reported loss notices in the collection lifecycle. Each boot's local watermark and retained
watermarks are merged by maximum, not added. A discarded hourly delta or finalized event can each
produce a notice; this is neither a 24-hour stop count nor a count of lost hours or seconds. A
known loss keeps the lifecycle limited until reset. Source/schema, consent and explicit reset
boundaries retire the evidence; compatible restoration can retain an earlier boot's maximum.

`capability_mask` follows the category order above. `readable_s` counts only paired readable RPS
endpoints at most `max_gap_s` apart; `observed_hours` is a lower bound on represented hours, not
coverage duration. `confirmed`, `dated`, `coverage_partial`, `restore_pending`,
`persistence_pending` and `pending` separate source, clock, coverage, storage and unfinished-window
state. Owner reads validate clock agreement even without new producer samples. A wall/monotonic
offset change beyond two seconds withdraws the dated view and queues a durable fence; source
confirmation remains independent. After this clock fault, collection resumes in a fresh lifecycle
or boot. Power loss before fence commit can still restore earlier compatible records. An incomplete
reset-fence index withholds completed restoration and keeps coverage partial; waiting one day alone
cannot establish that a lost reset is harmless. There is no inferred source
timestamp. The parameters `window_s:30` (each side),
`max_gap_s:15`, `low_rps:22` and `above_main_target_k:2` are project observation rules, not Daikin
limits. [DIAGNOSTIC_EVIDENCE.md](DIAGNOSTIC_EVIDENCE.md#diagnosis-cycling) owns their interpretation;
[ARCHITECTURE.md](ARCHITECTURE.md#history-and-diagnosis-persistence) owns restoration and reset limits.

A report taken after History forgetting withdraws Stop evidence for the rest of that boot.
If the Stop object is emitted, counts are null and `confirmed`, `pending`, `restore_pending`
and `persistence_pending` are false. Those flags describe withdrawn work; they do not establish
successful restoration or erasure. `saturated` is null without a confirmed readable population,
and each category's `supported` flag is null without source confirmation.

`fault.latest` and `fault.timeline` are optional on the `fault` check. Unredacted status snapshots the
rolling fault timeline under the values/TLS admission guard into `latest` (present whenever an
active or retained episode exists: `code`, `base_code`, `state`, optional `subcode`, optional
`unit`, optional `secondary_code`/`secondary_state`, `ongoing`, `stop_unknown`, `age_s`,
`duration_s`, plus `start_unix_s` and non-ongoing `end_unix_s` when clock-synchronized) and
`timeline` (`unix_s`, `window_end_s`, `observed_end_s`, `boot_s`, `live`, `segments[]` of `{t, k}`
for `"gap"`, `"ok"`, `"err"`, `"warn"`, `"caution"` plus compact active fields `c`, optional `b`,
optional `sub`, optional `u`, optional `sc`/`sk`). `/status?redact=1` omits `fault.timeline` and
wall-clock `start_unix_s`/`end_unix_s` while keeping relative `latest` timing (`age_s`, `duration_s`)
when available.
`min_unix_s` is the pressure minimum's earliest dated occurrence in the retained window, null without
a synchronized clock; equal minima keep the earliest known time, not an inferred pressure dip.
It retains no raw frame or validity context. `current_bar` is null when the
latest sample lacks pressure or the source is stale. `confirmed_low` and `confirmed_critical`
record whether at least 60 continuously observed seconds at or below the low (`1.0 bar`, `info`) or
critical (`0.5 bar`, `warn`) project boundaries were witnessed in the window; unconfirmed transients
below `1.0 bar` do not enter `min_bar`.
Positive defrost shares below 1% make the whole-percent `share_pct` null; positive heater runtimes
below one minute make `buh_min`/`bsh_min` null. Use the seconds fields for these small values.
`defrost.last_observed_start` is null until a readable X10A defrost OFF-to-ON transition is observed
across consecutive samples at most 15 seconds apart. Its `unix_s` is the ON sample's
wall-clock timestamp, or null without a synchronized clock. `route` is `space_heating`,
`dhw_route` or null. A start can have a timestamp without a route or outdoor temperature.
To populate the route, both X10A samples must report a running compressor and the same route
as classified from the controller's valve and mode signals. `outdoor_c` is the signed X10A
outdoor-air temperature from the ON sample for a qualified route, or null. A valid 0 °C remains
a measurement. Pausing diagnostics (`Off`) hides the row and prevents transitions across the
pause while preserving a start less than 24 hours old; this optional observation ages out after
24 hours and clears on reboot, source replacement or a new diagnostics generation.
When a factory reset starts forgetting history, this field becomes null and collection stops
until reboot, including when flash erasure fails.
Heater coverage is reported separately for each supported signal; an unread signal has null runtime.

`retries.limit_deficit` reports independent X10A 24-hour rolling observations of nine limiter flags
(`drop_discharge`, `drop_inv_current`, `drop_hp`, `drop_lp`, `drop_fin`, `drop_other`, `silent_mode`,
`low_noise`, `power_limit` aggregated from declared `power_limit_1..4` with 4-bit
`power_limit_steps_mask`) and settled pre-BUH leaving-water target deficit (`space_heating_s`,
`settled_s`, `deficit_s`, `max_consecutive_deficit_s`, `any_limiter_deficit_s`,
`unthrottled_deficit_s`, `unknown_limiter_deficit_s`, `min_deviation_c`, `deficit_notice`,
`limited_deficit_notice`, `limiter_observed_s`, `limiter_complete_s`, plus per-channel `supported`,
`evaluable_s`, `active_s`, `active_samples`, `evaluable_deficit_s`, `overlap_deficit_s`,
`overlap_deficit_samples`, `overlap_notice`). `retries_supported` and `deficit_supported` are
independent: missing retry counters keep `retries.seen` as `null` without suppressing
`limit_deficit`. Project constants `max_gap_s:15`, `settle_s:900`,
`deficit_threshold_tenths_c:-20` (`−2.0 K`), and `notice_s:1800` are serialized verbatim. In
Modbus mode, `limit_deficit` emits a `confirmed:false` placeholder with null metrics.

`heater.context` is an independent rolling-hour observation of reported X10A heater flags. In
Modbus diagnostics mode (`health.source: "modbus"`), `/status` leaves it as an unconfirmed
placeholder (`confirmed: false`, null `epoch`, metrics and channel fields) without leaking X10A
evidence. It does not replace the legacy heater clocks or change their verdict. Its stricter
endpoint admission and separate journal mean its populations can differ from those legacy fields.
`confirmed` identifies the current X10A profile/source/consent scope; it is not a current
bus-liveness claim. `dated`, `coverage_partial`, `restore_pending`, `persistence_pending`,
`archive_incomplete`, `clock_uncertain` and `storage_loss` qualify the evidence. `epoch` is
boot-local; compare the device boot identity too. `dropped` counts storage-loss notices as a lower
bound, not missing seconds or heater events. During reindexing or a read failure, a previously
validated, unexpired same-boot archive sum can remain visible with pending/error qualifiers. A cold
boot never adopts that RAM sum; reset, scope, clock and aging changes withdraw it. Unread records
cannot establish a new restoration.

The separate `buh` and `bsh` objects contain `supported`, `readable_s`, `on_s`, `off_s`,
`transition_s`, `unreadable_s`, `union_s`, `overlap_s`, `unknown_context_s`, `unclassified_s`,
`complete_context_s`, `samples`, `readable_samples`, `on_samples`, `observed_hours`, `saturated`
and `quiet_mild_notice`. Seconds floor accumulated microseconds. Positive samples can therefore
exist with zero whole seconds. Conversely, a timed seam piece can have no ending sample in its
own hour. Saturated values are lower bounds. Missing scope/heater evidence produces nulls;
a supported category without evaluable ON samples or time is not a measured negative.

Each heater's `categories` has `emergency`, `error`, `defrost_recovery`, `dhw_route`, `silent`,
`cold_outdoor`, `mild_outdoor`, `compressor_off` and `quiet_mild_heating`. Each exposes `supported`,
`positive_s`, `evaluable_on_s` and `positive_samples`. Categories overlap **within each heater's
own ON population**. `union_s` counts time with any positive category and `overlap_s` time with
at least two; neither is subtracted from combined BUH+BSH time. `unclassified_s` has no positive
category; `unknown_context_s` lacks complete context. These qualifiers can overlap.
The published `max_gap_s` (`15 s`), `recovery_s` (`300 s`), `notice_s` (`900 s`),
`mild_boundary_tenths_c` (`+2 °C` split) parameters and `categories_overlap` describe project rules,
not manufacturer limits or calibrated energy, bivalence, or necessity verdicts.

Complete rules, coverage and experimental boundaries are in
[DIAGNOSTIC_EVIDENCE.md](DIAGNOSTIC_EVIDENCE.md); owner wording is in [DIAGNOSTICS.md](DIAGNOSTICS.md).

### Qualified water-circuit observations

The independent `flow.hydronic` object preserves the existing `min_l_min` and verdict.
`method: 2` identifies the current `HYDR` v2 rules (`178 B` / `89` words inside the unchanged
256-byte `HistoryJournalSource::Checkup` slot, with automatic fail-closed schema migration from v1
`124 B` records). `scope: "unit_water_heat_exchanger"` names the measured circuit. The ranges use
`weighting: "sample"`.

| Fields | Meaning |
|---|---|
| `confirmed`, `current`, `dated` | Bound source, recent completed sweep and usable UTC dating. |
| `coverage_partial`, `restore_pending`, `persistence_pending` | Incomplete coverage, pending archive replay, and waiting revisions or reset markers. An open hour can still be RAM-only. |
| `dropped`, `observed_hours` | Lower bounds for loss notices and represented hours; null without a confirmed source. |
| `window_s`, `settling_s`, `max_gap_s` | Up to 86400 seconds with whole-hour expiry, 600 seconds of settling and 15 seconds maximum continuity gap. |
| `reason`, `reason_code`, `settling_remaining_s` | Current qualification and its numeric code. Remaining time is null outside a current run-up. |
| `source_generation`, `schema_fp` | Source epoch and resolved input schema; null without confirmed identity. |
| `current_limitations_mask`, `population_limitations_mask`, `population_saturated` | Mask bits 1, 2 and 4 denote unobservable phases, unavailable pump command and saturated counters. A stale current mask is null. |
| `observed_s`, `candidate_s`, `qualified_s` | Time from readable endpoint pairs, eligible time including run-up and qualified time. |
| `samples`, `command_samples` | Accepted water and pump-command counts. Each mean uses its own denominator. |
| `first_evidence_unix_s`, `last_evidence_unix_s`, `first_accepted_unix_s`, `last_accepted_unix_s` | Whole UTC seconds. Missing dates remain null. |
| `spread_k`, `flow_l_min`, `pump_command_pct` | Ranges with nullable `min`, `mean` and `max`. |
| `target_supported`, `target_delta_k` | `false` and `null` for the current profiles. |

Durations and counts are null until evidence is dated and its source is confirmed. Once dated,
a population can have zero qualified samples and null ranges. Modbus diagnostics leaves `flow.hydronic`
unpopulated (`confirmed:false`, `dated:false`, `reason_code:0`, null metrics) and leaves
`flow.minimum_windows`, `flow.secondary_supply` and `flow.water_agreement` null. See the
[flow evidence ledger](DIAGNOSTIC_EVIDENCE.md#diagnosis-flow) for the admission rules.

In unredacted HTTP status, `flow.minimum_windows` locates the minimum in `flow.hydronic.flow_l_min`.
It is null without a confirmed and dated X10A minimum, including in Modbus diagnoses and redacted
status. `t0` is the start of the oldest of 24 UTC hour buckets, in Unix seconds. The last bucket
is the current UTC hour. `slot_s` is 300, and `hour_masks` contains one unsigned 12-bit mask per
hour in chronological order. Bit zero marks minutes 0–4 and bit 11 marks minutes 55–59. A set bit
means at least one accepted reading in that window equals the stored heating minimum.
`locations_missing` flags matching older records without retained locations. If all matching
records lack locations, every mask is zero and `locations_missing` is true.

`flow.heating_minimum` is the source-labelled summary for the Flow rate card, independent of
`health.source`. A qualified `x10a` result takes precedence, with a qualified `modbus` result from
an affirmatively identified HomeHub EKRHH used when X10A has no result. The populations qualify
and expire separately. Modbus has a RAM-only window and collects again after reboot. Its minimum
uses tenths of a litre per minute, as shown by the chart, and excludes native Altherma 4 and readings
with provisional scaling.

The object has `source` (`"x10a"` or `"modbus"`), `reason` (`"observed"`, `"collecting"` or
`"unsupported"`), `min_l_min` and `minimum_windows`. Only `"observed"` carries a minimum.
`minimum_windows` uses the mask structure above for the selected source. It is null when no
locations can be published or status is redacted. The summary is null when diagnostics is disabled.

### Secondary supply-temperature comparison

`flow.secondary_supply` is null until an uninterrupted heating run qualifies. The same completed
X10A sweep must contain the two temperatures, an active pump for the mixed main zone and that
zone's active external heating request. Both the water-circuit admission and 600 seconds of
continuous secondary evidence are required. A missing or stale witness, source change, diagnostic
pause or restart clears the run. The comparison is withheld whenever the start of the latest
accepted sweep is more than 15 seconds old, and Modbus diagnostics always leaves it null. No shipped
profile currently supplies the complete input set.

When available, `delta_k` is the sample-weighted mean of the signed primary supply temperature
before the electric backup heater (R1T) minus the mixed main-zone supply temperature (EKMIK).
`duration_s` counts seconds between accepted endpoints and `samples` counts accepted pairs.
`source` holds the secondary X10A locator (`reg`, `offset`, `conv`). `zone_context` is
`"unknown"`. The comparison is live and RAM-only. It leaves the flow verdict and minimum
independent. See the [flow evidence ledger](DIAGNOSTIC_EVIDENCE.md#diagnosis-flow).

### Water-temperature agreement during qualified circulation

`flow.water_agreement` is null on Modbus diagnostics and whenever X10A is unconfirmed or
suppressed. When X10A is confirmed, it emits `{method:2, settling_s:600, stable_window_s:300,
max_drift_k:0.5, min_flow_l_min:5, max_gap_s:15, reason_code, reason, settling_remaining_s,
current_limitations_mask, population_limitations_mask, r1_r4, r2_r1}` inside `flow`.

The shared pump-only quiescent gate requires readable valid base hydronic witnesses (`observed`
with continuity gap `<= 15 s`), `pump == On`, `flow >= 5.0 l/min`, `rps == 0`, `buh1 == Off`,
`buh2 == Off`, `defrost == Off`, `(!bsh_supported || bsh == Off)` (unreadable supported `BSH` ->
`missing_witness`; ambiguous `BSH` with `valve_dhw == On` -> `heater_active`), and readable
unchanged `valve_dhw` (a mid-run flip reports `valve_changed` and resets settling and stability).
`Restart standby` (`0x10/1/306`) and `IuOperationMode == Stop`/`Other` are allowed.

`r1_r4` (`R1T - R4T`, signed K) and `r2_r1` (`R2T - R1T`, signed K) are tracked independently
with 10 x 30 s sub-buckets. Once `>= 600 s` quiescent settling holds and a pair has `>= 300 s`
continuous quiescent sub-bucket span with peak-to-peak excursion `<= 0.5 K` on both sensors of that
pair, samples enter its range; otherwise, once settled, `reason` reports `not_stationary`. Absent,
invalid, missing, or ambiguous `R2T` (`0x61/4/105`) resets only `r2_r1` and sets limitation bit 1
(`AgreementR2tUnavailable`) without disturbing `r1_r4`. Limitation bit 2 (`AgreementDhwRoute`) marks
admitted `valve_dhw == On` circulation; bit 4 (`AgreementCounterSaturated`) marks counter saturation.
`r1_r4` and `r2_r1` each expose `{supported, qualified_s, windows, samples, delta_k:{min,mean,max}}`
with `windows` incremented once per continuous quiescent run on first stationary admission (including
across UTC hour boundaries), and durations/counts/ranges null-gated identically to `flow.hydronic`.
These values are passive observations only, never sensor calibration, and never modify raw telemetry.

### Refrigerant observation

`refrigerant_service` is omitted until this boot detects a profile and evaluates its signal coverage.
It contains `kind:"observation"`, `state`, `continuous_s`, `samples`, `mode`, `blocker`,
`special_phases_known`, `load_proven:false`, `eev_feedback:false`, `limitations`, `metrics`,
`source_generation` and `metric_meta`.
States: `unsupported`, `waiting`, `observing`, `limited`, `interrupted`; modes: `unknown`, `heating`,
`cooling`, `other`. Blockers include `unsupported_profile`, `compressor_not_running`,
`unsupported_or_unknown_mode`, `dhw_path`, `defrost`, `unit_fault`, `special_controller_phase`,
`missing_fresh_signal`, `poll_gap`, or null. Limitation ids are `special_phases_unavailable`,
`temperature_context_incomplete`, `pressure_sides_incomplete`, `outdoor_context_incomplete`.
Metrics `compressor_rps`, `discharge_c`, `eev_command_pls`, `high_pressure_bar`, `low_pressure_bar`
and the four model-qualified temperature differences `sat_to_water_gap_k`, `sat_minus_liquid_k`,
`suction_minus_low_sat_k`, `discharge_minus_high_sat_k` are null or `{min,mean,max}` in their named
units (`K` for the differences, signed tenths and never clamped to `0`). These existing base metric
objects are unchanged, and missing derived pairs never gate `state` or `blocker`.
`metric_meta` uses those same nine keys, each with `{samples,source}`. `samples` counts accepted
readings for that particular metric in the exposed window, capped at 4294967295; it can be lower
than the overall window count when an optional pressure or temperature input is unreadable (or when
the derived pair's operands were not both fresh and unique in the same sweep). Zero means no
accepted reading, not a measured zero. `source` is null when no input is selected, otherwise
`{kind:"x10a",reg,offset,conv}` describes a scalar profile-selected input and
`{kind:"x10a_pair",a:{reg,offset,conv},b:{reg,offset,conv}}` describes a derived pair (`a - b`).
Derived pair selection requires a supported `conv 405` refrigerant correlation (`801`/`802`/`803`),
unique (`== 1`) register coordinates, and no cross-transducer substitution (`0x61/2` pre-BUH R1T
only, `0x61/6` indoor R3T only). Selection is independent of reading availability; it supplies
neither a source timestamp nor proof of a current reading.
`source_generation` identifies the boot-local poll scope and can be shared by multiple windows.
Source changes and interruptions clear the exposed counts alongside the existing window. The
[source table](DIAGNOSTIC_EVIDENCE.md#refrigerant-service-observation) states the fixed pressure
selection and withheld pairings. This is neither a controlled service test nor proof of refrigerant
charge or valve position.

### Performance factor observation

`working_figure` is emitted at the top level of `GET /status` when `diagnostics.enabled` is true and
the effective display source is ready — either `diagnostics.effective_source` is `"x10a"` with a
valid boot profile fingerprint (`fp_valid`), or `diagnostics.effective_source` is `"modbus"` with a
configured Modbus target (`modbus_diag_avail`); otherwise it is omitted. It is an observation
(`kind:"observation"`), not a ninth verdict in `health`.

```text
kind, supported, state, tariffs_configured, full_window, source_fresh, is_estimate,
is_compressor_only, pel_source, span_s, observed_s, unpairable_s, defrost_s, buh_s,
bsh_excluded_s, cooling_excluded_s, idle_unknown_s, coverage_pct, neutral_band_pct, heat_kwh,
elec_kwh, az, gas_efficiency_pct, currency, elec_price, gas_price, break_even_az, gas_equiv_kwh,
cost_wp, cost_gas, cost_delta, cost_delta_pct, outdoor_mean_c, outdoor_min_c, limited_buh,
unpaired_buh, ct_unwired, routes, lift_source, lift_observed_s, lift_coverage_pct, lift_mean_k,
sink_hx_offset_k, source_hx_offset_k, carnot_cop_raw, carnot_cop_hx, carnot_ratio_raw_pct,
carnot_ratio_hx_pct
```

`state` is one of `unsupported`, `collecting`, `standby`, `partial`, `limited`, `cheaper`,
`similar`, `more_expensive`, or `measured`. `pel_source` is `none`, `x10a_ct`, `x10a_inv`, or
`modbus` (`is_estimate` is always `true` and `neutral_band_pct` is uniformly `20` across all
supported onboard X10A and Modbus sources). Native Altherma 4 Modbus reports `supported:false` and
`state:"unsupported"` (`buh_s` stays `0` on HomeHub Modbus, while `limited_buh` flags active-flow
post-BUH rises `41 − 40 > 1.5 K`). `heat_kwh` and `elec_kwh`
are `null` when `!supported`; `az` is `null` in `unsupported`, `collecting`, and `standby`.
Tariff fields (`elec_price`, `gas_price`, `break_even_az`) are `null` unless `tariffs_configured`;
`gas_efficiency_pct` is always `88` (see `gas_comparison` above), and `gas_equiv_kwh`, `cost_wp`,
`cost_gas`, `cost_delta` (`cost_wp - cost_gas`, negative = heat pump cheaper), and
`cost_delta_pct` are `null` unless `supported`, past `collecting`/`standby`, and
`tariffs_configured`. `outdoor_mean_c` and `outdoor_min_c` are `null` when no running-compressor
outdoor sample was recorded.

`routes` splits admitted intervals into `space` (`s`, `heat_kwh`, `elec_kwh`, `az`), `dhw` (`s`,
`heat_kwh`, `elec_kwh`, `az`), `defrost` (`s`, signed `heat_kwh`, `elec_kwh`), and `idle` (`s`,
`unknown_s`, `elec_kwh`). When `pel_source` is `x10a_inv`, off-compressor intervals cannot measure
standby/pump/heater electricity: they increment `idle_unknown_s` / `routes.idle.unknown_s` instead
of `observed_s` or `elec_kwh`, and `routes.idle.elec_kwh` stays `null`. Whole-unit `x10a_ct` and
`modbus` admit standstill draw into `routes.idle.s` and `routes.idle.elec_kwh` (with zero thermal
production).

`lift_source` is `"none"`, `"air"`, or `"brine"` (`"none"` when the profile's source sensor is
missing, held, `held_unknown`, or conflicting). When `lift_source` is `"air"` or `"brine"` and
coverage meets the minimum threshold (`lift_observed_s >= 7200`, `carnot_heat >= 1.0 kWh`, and `az`
non-null), `lift_mean_k` reports the time-weighted mean temperature lift (`LWT - T_src`),
`carnot_cop_raw` / `carnot_ratio_raw_pct` report ideal `0 K / 0 K` Carnot indices, and
`carnot_cop_hx` / `carnot_ratio_hx_pct` report HX-adjusted Carnot indices with `sink_hx_offset_k`
(`+2.0 K`) and `source_hx_offset_k` (`-5.0 K` air or `-3.0 K` brine); otherwise `lift_mean_k` and
Carnot values are `null`. See [DIAGNOSTIC_EVIDENCE.md](DIAGNOSTIC_EVIDENCE.md#working-figure-observation)
for thresholds, source selection and exclusions.

## GET /values

The response object has a `values` (X10A) array and a separate `modbus` array only while the staged
HomeHub snapshot is live. An omitted `modbus` is different from an empty array. Do not merge sources.
X10A rows contain `label`, `value`, `unit`, `reg`, plus applicable `binary`, `binary_semantic`,
`held`, `held_unknown`, `x10a_group`, `concept`, `dwell_s`, `dwell_min`, `dwell_blind_s`.
Their `value` is a string or null.

`reg` is the page, not a per-value address. `x10a_group` disambiguates labels reused across pages;
`concept` is structural HomeHub pairing. Selector semantics prevent valve/heater paths being shown
as generic switches. `held:true` means the outdoor page has stopped refreshing. `held_unknown:true`
marks a row from an outdoor page (`0x20`/`0x21`) in a sweep without a readable compressor speed: the
page may be live or held. If the speed last read as stopped within the
[X10A source age](MQTT.md#outbound-availability), `value` is null; otherwise the value stays. An
absent duration is unknown, zero is a newly observed transition, and `dwell_min:true` makes duration a
lower bound.
Dwell metadata must match the copied cache revision, source identity and decoded state; a mismatch
is unknown rather than a duration borrowed from another reading.

Modbus rows contain `label`, `value`, `unit`, `off`, with applicable `space` (`"holding"` or `"input"`, omitted when unresolved), `binary`, `enum`, `profile`, `concept`,
`history`, `flow_scale_unverified`. Numeric, flag and enum `value` fields are JSON numbers or null; text values are strings or
null. `off` belongs to the selected catalog; native rows include `profile:"altherma4"` and do not
borrow HomeHub enum meanings. Offset 49 emits `"flow_scale_unverified":true` when `/100` scaling is
not affirmatively verified for that snapshot (`Altherma4`, `Auto/Probing`, or `Fallback`); UI and
checkups treat unverified Input 49 provisionally (pill and 24-hour chart caveat only; withheld from
hydraulic animation, ΔT, thermal power, deltas, and checkup `flow`). Native quiet-policy selection
proves no active quiet state/history.
The full-cache limit is 614 seconds and individual reply-age limit seven seconds; these transport
bounds cannot prove simultaneity. Native promotion first exposes only its pressure probe until a
full sweep. History additionally requires matching space/offset/codec/scale/unit provenance.
Source caches are staged before the first chunk;
MCP `get_hp_values` uses the same serializer. There is no retained model-sized response buffer.

## GET /history

Query: `row=<trend-id>` and optional `source=x10a|modbus|env3`; absent source means `x10a`.
Unsupported sources return 400. Unknown ids return 404. Available rows are listed in `/status.history`.
The payload is:

```text
{id,source,label,epoch,boot_id,dt,unit[,t0][,b0|boot_b0],v:[number|null,…],held:[[from,count],…]}
```

`v` is tenths of the row's actual unit. Divide by ten. `dt` is the raster cadence in seconds.
`b0` is the monotonic five-minute bucket of sample zero. When a restored ring begins before boot,
`boot_b0` carries its negative bucket instead. Both are omitted if no completed sample is available.
`t0` is the Unix time of sample zero in seconds. The current SNTP mapping projects the captured
completed bucket boundary onto wall time using the same rounding as the flash journal. The firmware
omits `t0` before synchronization or without that boundary. `epoch` is captured with the samples
and `boot_id` matches `/status`. A missing snapshot epoch or an
epoch change before emission returns 503. Clients must reject responses superseded by a newer
status/source generation.
`held` marks eligible X10A outdoor-page nulls and compressor-idle `pel`/`cop` nulls as held-over;
all other source rasters leave it empty.
The dashboard accepts up to 4 KiB of decoded JSON and 288 samples on the 300-second raster.
With live status, it bounds boot-relative buckets by reported uptime, elapsed browser time since
the status request began and one second for whole-second uptime. It accepts a reply without row
and source identity only if both are absent and `/status` predates the history epoch. A supplied
identity must match the request, along with the boot and epoch tokens announced by `/status`.
For a nonempty date-only reply the browser needs a synchronized device clock and checks the newest
sample against the rolling day and poll tolerance. A failed check rejects the reply. The chart
leaves expired slots empty. With a boot anchor and reported uptime, the browser also checks wall
time against the completed bucket. It drops contradictory wall time from a new boot-anchored reply
and hides a cached clock label that conflicts with the last accepted status, including during a
polling outage. A compatible peer can still supply wall-clock labels for the shared raster.
Without a compatible clock the chart uses a relative axis, as it does for legacy unanchored rings.
The browser preserves compatible cached readings if it rejects a replacement. Paired sources share
one plot aligned by monotonic bucket, wall-clock slot or relative tail, with paired HomeHub series
active alongside X10A by default and toggleable in the legend; pre-boot warm-reset and
relative-tail slots do not prove simultaneous sampling across independent recorders.
`v` does not record an unknown compressor state. A sweep dropped after a stop cannot put a number into
its bucket, but any other outdoor sample without a readable speed stays a number, so a number is not
proof that the page was current.
The circulation-state trend is selected through `source=x10a` but reports its physical source as
`"mqtt"` in the response.
Catalog ids and source eligibility are in `main/logic/history.hpp` and `homehub_map.hpp`.

## Catalog, probes and evidence

| Route | Input/result and side effects |
|---|---|
| `GET /models` | Static catalog metadata and legacy pin hint. No model picker; RX/TX candidates come from `/status.pins_avail`. |
| `GET /models?active=1` | `{profile,definition,fallback,values}` with exact queryable labels and reg/offset/size/conv tuples. Dynamic no-store; `auto`/unknown uses generic with `fallback:true`. |
| `POST /hp/query` | `{reg,offset,size[,conv]}` schedules a bounded read through the UART owner; persists nothing. See below. |
| `GET /scan` | `{networks:[{ssid,rssi}]}`; trusted-LAN diagnostic, not used by the typed-SSID setup portal. |
| `GET /diag?verbose=0|1[&redact=1]` | RAM diagnostic text; redaction at source. It cannot establish earlier boots. |
| `POST /diag/clear` | Erases the RAM diagnostic ring. |
| `GET /coredump` | Raw octet-stream current-build dump; 404 if absent or only proven-foreign residue. Private memory; decode against matching ELF. |
| `POST /coredump/clear` | Erases only the dump; keeps the reset/crash record. |
| `POST /crash/dismiss` | Erases dump and dismisses this boot's cached crash report; MQTT summary clears on the next heartbeat. A current-dump erase failure is 500 and does not dismiss. |
| `POST /detect` | Invalidates RAM fingerprint/profile, re-runs detection on the next poll cycle, and restarts the current X10A diagnosis window (`checkup_reset()`), state durations (`dwell_reset()`), and X10A trend lineage (`history_reset()`); no reboot. |
| `POST /discover_homehub` | Bounded `_http._tcp` browse; `{ok:true,host}` or 404. No persistence/task reconfiguration until a separate Save. |

For `/hp/query`, `reg` is required in 0–255; `offset` is 0–31 (default 0), `size` is 1 or 2
(default 1), and `conv` is 0–999 or -1 for a sweep (also the default when absent). Present fields
must be finite numeric integers; fractions and wrong types return 400 before UART handoff. Defaults
apply only to absent fields. Invalid bounds/shape return 400, another probe in flight 409, and no
link, local UART failure or an unserved
request 503. A rejected, missing or short register reply returns HTTP 200 with `ok:false` and its
stable `status`.

An HTTP 200 probe result contains `reg` as a hex string, `proto`, `rx_pin`, `tx_pin`, `offset`,
`size`, `status`, `ok`. `frame` preserves any received bytes, including bad/partial frames.
A valid page adds `payload` and `payload_len`; a requested slice beyond that payload produces
`status:"out_of_bounds",ok:false`. A fitting slice adds `slice` and `decodes`. Decode entries contain
`conv`, applicable `aliases`, and `value` or `text`; sentinel refusal is `refused:true`, an unknown
implementation is `unimplemented:true`.

Raw probes bypass the normal plausibility filters; a successful decode is not a confirmed
measurement. `main/logic/hp_probe.hpp` owns bounds and statuses. No Modbus write/proxy route exists.

## Configuration and persistence

All service settings are serialized into one CRC/length-checked atomic `cfg` NVS blob in namespace
`daik_cfg`. Supported older versions migrate. An absent, malformed, newer or unreadable blob falls
back to legacy individual keys and, where absent, Kconfig defaults. Only an absent blob may be
replaced automatically: an unusable one is kept and reported in `/diag` with size, version and reason.
`sys.config_unreadable:true` and a persistent dashboard/Settings warning expose this condition;
the field is absent otherwise. A compatible newer build may recover valid stored data, but damaged
or unreadable bytes are not guaranteed recoverable. Only a successful explicit service-settings
save replaces the kept `cfg`; an X10A-only `POST /set_hp` writes only `link`, whereas a
`POST /set_hp` request carrying HomeHub fields is a service save (`config_save`) that writes `cfg`
and replaces any kept unreadable `cfg`. Until then initial HomeHub search is skipped and
WiFi rollback bookkeeping is not persisted; a pending rollback restore opens the setup portal.
HTTP owns ordinary writes; initial HomeHub discovery may write before HTTP starts. The physical
X10A link has its separate atomic `link` blob and revision-checked detection writer. A whole-struct
detection write must not overwrite a concurrent service save. `config_save_link()` writes only
the link blob; it does not migrate or write the service blob.

| NVS item | Purpose |
|---|---|
| `cfg` | Credentials and WiFi backup/rollback flags; MQTT/base, syslog, NTP, board identity, OTA channel, language, HomeHub/discovery latch, circulation mapping, ENV III, diagnostics consent/generation/source |
| `gas` | Standalone gas-comparison tariff blob (`DKG1` v1: `elec_price`, `gas_price`, `currency`), written only by `/set_gas_comparison` so `cfg` remains v21 across downgrades or rollbacks |
| `link` | Complete RX/TX/protocol/observation-identity cache; failed write preserves the previous complete entry. A rejected entry is reported in `/diag`; only detection (cached pair, build default, their swaps) or `/set_hp` rewrites it |
| Legacy per-key credentials/services, `rx_pin`, `tx_pin`, `proto`, `board_set` | Read-only fallback inputs on devices upgraded from the per-key era; never written, removed only by a factory reset |
| `boot_fails`, `heap_rst` | Independent crash-loop and bounded heap-restart counters; which boot or uptime clears which is in [ARCHITECTURE.md](ARCHITECTURE.md#boot-loop-safe-mode-config-recovery) |

The service layout remains v21. The preferred plant-diagnostics display source byte uses
`0` for X10A and `1` for Modbus, with X10A as the default for older records.
Gas-comparison tariffs (`elec_price`, `gas_price`, `currency`) live in their own `gas` NVS blob
(`DKG1` v1) so `cfg` stays v21 and downgrading or rolling back to a pre-gas-comparison v21 build
keeps WiFi, MQTT and HomeHub configuration intact.
Retired room-input and forecast slots keep their positions for compatibility with previous firmware.
The next successful service configuration save writes empty room mappings and default forecast values.
Downgrading to earlier firmware that supports v21 preserves access to the record and requires
configuring these retired sources again after a service configuration save.
Legacy room trend records are outside the current history sources.
The retired v9 actuation and v14 controller-mode bytes are written zero and ignored. Pre-v18 HomeHub configurations migrate as already searched
so an old empty target stays opted out; fresh state searches once on its first networked boot and
persists the result or miss. Pre-v19 diagnostics migrate off. See `logic/config_store.hpp` for exact
byte/version layouts.

A failed route-owned save returns `500 {ok:false,error:"config write failed"}` with no reboot/live
apply. Unrelated link-cache maintenance failure is logged without rejecting an already committed
service blob; an X10A save requires its atomic link write. Never move/resize `nvs@0x9000`.
A completed [recovery-button factory reset](BOARDS.md#recovery-button) leaves only the stated
board hardware, rewritten as a fresh `cfg` blob on a best effort basis. A failure after erasure
starts can leave a partial wipe. While the reset holds the NVS latch, saves fail and other
restart paths are refused.

### Network settings

| POST route | JSON | Effect |
|---|---|---|
| `/set_wifi` | `{ssid,pass}` | SSID 1–32 bytes; password empty for open or 8–63 bytes. Persist and reboot, including rollback backup for a changed configured network. Re-save deliberately re-arms the trial. |
| `/set_mqtt` | `{broker,user,pass,clear_creds[,base]}` | Validate base and TLS policy; DNS/TCP/MQTT CONNECT/auth preflight up to about 8 s, then save/reboot. Empty broker disables without probe; unchanged settings do not probe/reboot. |
| `/set_syslog` | `{host,port}` | Validate port, save/reboot; empty host disables. No request-path DNS/ping. Unchanged returns `reboot:false`. |
| `/set_ntp` | `{server}` | Save/reboot; empty resets to compile-time default, not disabled. No request-path DNS. Unchanged returns `reboot:false`. |
| `/set_ota` | `{channel:"release"|"dev"}` | Persist, next check uses new channel; no reboot. Unknown choice rejected. |
| `/set_lang` | `{lang:"auto"|<locale-code>}` | Persist and apply through next UI poll; no reboot. Unknown choice rejected. |

Empty MQTT username+password keeps stored credentials; `clear_creds:true` explicitly clears them,
and non-empty credentials win over that flag. Credentials require verified `mqtts://` or `wss://`; insufficient
preflight heap is retryable 503 without a save. Omitted base keeps it; empty resets to the default.
Base validation has stable machine errors and runs before network work. Renaming creates a new HA
identity/metrics lineage; the old base's retained topics are not automatically erased because
another device may share them. See [MQTT.md](MQTT.md).

WiFi rollback requires sustained auth refusal (~60 s) or the 180-second missing-SSID/DHCP window.
Successful lease clears the backup; failed rollback persistence opens recovery rather than looping.

### X10A, HomeHub and board hardware

`POST /set_hp` accepts optional `profile`, `rx`, `tx`, `mb_host`, `mb_port`, `mb_unit_id`. Omitted keys
keep their value. Mixing an X10A key with a HomeHub key is 400 before any side effect:
**update X10A and HomeHub in separate requests**. RX/TX persist; a concrete profile is session-only;
the UI sends `auto`. Protocol is detected, cadence fixed at one second; `proto`, `poll_s`, `lang`
and `actuation_enabled` are not accepted here.
The X10A writer revalidates a parsed patch against the current revision. Three failed race attempts
return 409 without saving; revalidation can return 400. A service save reconciles newer detection-owned
fields so it cannot roll them back.

HomeHub port is 1–65535, unit 1–247, host at most 512 bytes. Empty host durably disables
polling, automatic discovery, sockets and dependent diagnosis. Replacement state is staged before
commit; live socket ownership remains with its task. X10A remains independent.

`POST /set_board` accepts `preset_id`, `led_gpio`, `led_type`, `led_inverted`, `btn_gpio`,
`btn_active_low`, `env3_enabled`, `env3_sda`, `env3_scl`. A stable known preset id is required when
provided; old clients can use exact-match migration. LED type is 0 (plain) or 1 (WS2812), -1 GPIO
means absent; values below -1 are rejected, and a stored one loads as -1. In a boot whose X10A link
took a part's stored pin, -1 for that part keeps the stored pin until a save in that boot states a
real pin for the part or gives that pin to another board part ([Detection](ARCHITECTURE.md#detection)).
Pin claims must not
collide with X10A, the other onboard part or ENV III. A board identity statement can save with no reboot; changing task-owned pins/accessory reboots.
Switching away from M5Stack retires ENV III in the same atomic save.
The dashboard sends `boot_id` and `board.config_revision` from its accepted `/status` as
`boot_id` and `config_revision`. A missing member, non-string boot ID, or invalid numeric revision
returns 400. A boot ID or revision that differs from the current value when the handler checks the
submitted draft returns 409 with `code: "board_draft_stale"` before probing or saving.
Validation and the ENV III preflight can return their own errors. For a write the handler checks
the revision again under the configuration mutex after preflight, including for changes that claim
no pins. A submission that needs no write checks the revision again before returning success.
Reopen the editor from current status before submitting again. Clients can omit both tokens.

`POST /set_env3` is the compatibility route (`enabled`, `sda`, `scl`, all optional). Both board routes
share the same preflight. Enabling ENV III probes SHT30/QMP6988 on the selected pair. If that probe
cannot start, the handler returns 503 `env3_probe_busy`. If a sensor fails verification, the handler
tries that pair once with SDA and SCL exchanged. If both sensors pass, a successful save uses the
exchanged mapping. Any failed retry returns the first probe's 422 `env3_sht30_not_found` or
`env3_qmp6988_not_found`. While ENV III stays enabled, keeping its active pin pair requires a fresh
connected sample (422 `env3_not_reachable` otherwise). Moving to a valid new pair returns
409 `env3_disable_first`. A request may disable ENV III and change its saved pins together without a
probe. Changes to saved enablement or SDA/SCL pins reboot the device, including a pin change while
ENV III is disabled.
At the save step, a concurrent X10A link change onto a claimed pin returns an uncoded 409 for
requests without draft tokens. A revision-bound Board save returns the draft-stale error whenever
the revision has changed. Both refusals leave the submitted settings unwritten.

### Plant diagnostics and sources

`POST /set_diagnostics {enabled?:boolean, source?:"x10a"|"modbus"}` persists diagnostics state and
applies live (at least one field is required; invalid `source` returns `400`). The first opt-in
(`enabled:true` while `diagnostics_generation == 0`) draws a durable non-zero generation. Setting
`enabled:false` pauses new checks and circulation collection. Existing X10A and Modbus diagnostic
stores (checkup/DHW/cycling/stop-context/energy) and circulation history age out after 24 hours.
Re-enabling resumes within the same generation without bridging the paused interval. Switching
`source` between `"x10a"` and `"modbus"` updates the displayed card source without advancing
`diagnostics_generation` or clearing collected X10A or Modbus history. In-flight diagnosis samples captured before a transition are
rejected. X10A, HomeHub, history, ENV III and heartbeat remain active.

`POST /test_circulation` fields: `name`, `topic`, `power_path`, `timestamp_path`, `max_age_s`,
`on_threshold_w`, `off_threshold_w`, `confirm_s`. Diagnostics off is 409, empty topic 400. Probe the
candidate mapping through the already connected MQTT client for up to 12 seconds;
`{ok,test_proof,power_w,state,retained}` or 422. No config is written.

`POST /set_circulation` replaces the complete mapping and adds `test_proof` to those fields.
A non-empty topic needs a current proof
bound to the seven behavioral fields and the original observation's `max_age_s` lifetime;
clock rollback cannot extend it. Absent, expired or invalid proof is 409. Empty topic disables without
proof. Save applies live; cosmetic renaming does not retire evidence. Unchanged mapping returns
`saved:false,reboot:false`. Numeric bounds/decoder policy are in `logic/circulation_source.hpp`.

`POST /set_gas_comparison` accepts optional `elec_price` (number, `0`–`99.9999`), `gas_price`
(number, `0`–`99.9999`), `currency` (normalized to uppercase against the `gas_comparison`
allowlist above; default `"EUR"`), and `clear` (boolean; resets both prices to `0` while keeping
`currency` unless also updated). Any legacy `gas_efficiency_pct` key is ignored without changing
the fixed `88%` ($H_s$) baseline. Prices quantize to `1e-4` currency/kWh; either both prices
must be positive or both `0` (half-set tariffs return `400`). Missing fields retain saved values;
unchanged config returns `{ok:true,saved:false,reboot:false}`. Saves apply live without reboot
(`reboot:false`) and immediately recalculate `gas_comparison` and the existing 24 h `working_figure`
buckets at read time without clearing energy history. Validation and currency rules live in
`logic/gas_comparison.hpp`.
## OTA operation contract

Agent-run writes follow [MAINTENANCE.md](MAINTENANCE.md#local-dev-ota-tests) for an explicitly
requested local dev test or its ordinary [role-pinned promotion](MAINTENANCE.md#role-pinned-ota).
The routes below document the firmware/client contract; endpoint discovery grants no write authority.

| Route | Contract |
|---|---|
| `GET /ota/check` | Claims an async check; returns `{ok:true,generation}`. Busy/unavailable is 503. Optional `ms` provides no install/date authority. |
| `GET /ota/status[?redact=1]` | Allocation-free compact progress snapshot; fields below. Redaction hides effective feed URLs while keeping unset strings empty. |
| `GET /ota/changelog?after=<generation>` | One-shot UTF-8 text for a completed offer; 204 no usable notes, 409 consumed/expired/replaced offer, 400 invalid generation. Notes are presentation only. |
| `POST /ota/update?after=<generation>&channel=<release|dev>&version=<version>&sha256=<64-lowercase-hex>[&downgrade=1]` | Accepts only the exact completed offer under its mutex; returns immediate successor generation. Missing query keys, query overflow or invalid `after` are 400; invalid artifact identity, busy/replaced/unavailable offer are 503. |
| `POST /ota/upload?sha256=<64-lowercase-hex>` | Direct signed binary test upload, only with saved channel `dev`; contract below. |

Update captures identity in fixed storage, re-fetches the captured feed, checks manifest version/SHA,
hashes the complete stream and validates its signature before boot selection. `downgrade=1` relaxes
ordering for that request only; equal versions remain refused and signature/digest checks stay active.

The upload body is the complete signed application image, with `Content-Type:
application/octet-stream` and a fixed `Content-Length`; multipart and Transfer-Encoding are refused.
The SHA-256 query binds those exact signed bytes. The image must fit the inactive application slot
and be at least 4,096 bytes. The worker rechecks the saved channel before flash acquisition, verifies
the ESP32-S3 image header and project identity, streams in 1 KiB chunks, then checks digest, signature
and boot-selection validation. This explicit dev test path accepts equal or older versions without
a feed check, merge or publication. It changes no saved channel, NVS or partition table.

Upload responses are 403 outside `dev`, 400 for missing/malformed SHA or empty body, and 503 if not
accepted, including busy/unavailable service or a non-fitting length. An accepted upload holds its
HTTP response asynchronously: 200 `{ok:true,generation}` means validation and boot selection
completed, before reboot; 422 `{ok:false,generation}` means the operation failed. `/ota/status`
reports progress and the failure message. After asynchronous handoff the upload connection always
closes; transfer, digest or image-validation failure leaves the running slot selected. A success response does not prove the
subsequent boot, probation or requested behavior; the existing health gate remains armed.

The LAN-only bounded HTTPS header pair `X-Daikin-HIL-Manifest-URL` and
`X-Daikin-HIL-Firmware-Base-URL` overrides only one check generation. Both required, each at most
255 bytes; malformed/unpaired input is 400. It is transient, absent from NVS and cannot relax image
verification. It is an outbound-HTTPS capability behind the LAN boundary.

`/ota/status` fields:

```text
state (idle|checking|updating|done|error), progress, message, update_available, downgrade,
channel, busy, generation, available, available_sha256, available_channel, current,
heap_min_free_bytes, heap_min_largest_block_bytes, ota_stack_min_free_bytes,
effective_manifest_url, effective_firmware_base_url, image_state, rollback_pending
```

Busy/generation/feed are one mutex snapshot. Heap minima are operation-local checkpoint samples;
stack minimum is boot-local and null until sampled. Capture transfer evidence before reboot.
`image_state` is boot-latched ESP-IDF evidence; `rollback_pending` is null when that state is unknown.
Unknown is not proof that rollback is absent. Fixed text/buffer overflow fails closed.
Oversized status/redaction query or flag values return 414 before reading private snapshots;
this also applies to `/status` and `/diag`.

## MCP POST

`POST /mcp` implements stateless `initialize`, `tools/list`, `tools/call` with `get_status`,
`get_hp_values` and read-only `get_ota_info`. Snapshot results use the status/values serializers with
bounded JSON-RPC framing; OTA discovery describes the separate HTTP upload without executing it.
Notifications return 202; no SSE, session or write tool. Protocol and client setup: [MCP.md](MCP.md).
