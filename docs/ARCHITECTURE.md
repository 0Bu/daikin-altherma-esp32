# Architecture

This reference describes the firmware's data flow, ownership, persistence and resource limits.
For setup use [SETUP.md](SETUP.md); for fields and requests use [API.md](API.md).
[FEATURES.md](FEATURES.md) indexes capabilities, [SECURITY.md](SECURITY.md) owns security boundaries,
and [MAINTENANCE.md](MAINTENANCE.md) owns build and delivery procedures.

## Design split

The ESP32-S3 reads a heat pump over X10A and optionally reads a HomeHub over Modbus TCP. It exposes
observations through HTTP, MQTT and a read-only MCP endpoint. It never controls the heat pump.

```text
X10A UART → detection/profile → poll cache ─┬→ HTTP /values → device UI
                                         ├→ MQTT state + HA discovery
                                         ├→ five-minute history
                                         └→ one-second diagnosis evidence
HomeHub TCP → independent register cache ──┬→ separate HTTP/MQTT observations
                                         └→ independent history and plant context
ENV III I²C → accessory cache ───────────────→ status/MQTT/history
```

X10A, HomeHub and ENV III keep independent identity, cache and liveness; HomeHub
never replaces X10A, and WiFi/Ethernet only carry observations. Presence, freshness, held-over
state and validity remain separate facts—absent input never becomes zero, false or a fabricated
source time.

## Component map

Production paths below are relative to `main/`; pure contracts are relative to `main/logic/`.
IDF-free headers own decoding, validation, planning and formatting; ESP-IDF adapters own hardware,
tasks and transport.

| Responsibility | Production owner | Pure contracts |
|---|---|---|
| Boot, network and task lifecycle | `main.cpp`, `net.cpp`, `wifi.cpp`, `provisioning.cpp`, `captive_dns.cpp`, `task_config.hpp` | `net_link.hpp`, `link_watch.hpp`, `wifi_rollback.hpp`, `captive.hpp` |
| Configuration and atomic persistence | `config.cpp`, `nvs_storage.cpp`, `http_config.cpp` | `config_model.hpp`, `config_store.hpp`, `config_transaction.hpp`, `board_pins.hpp`, `board_presets.hpp` |
| X10A framing and detection | `hp_comm.cpp`, `hp_detect.cpp` | `crc.hpp`, `detect.hpp`, `detect_backoff.hpp`, `registers.hpp`, `uart_plan.hpp` |
| Conversion and polling | `hp_convert.cpp`, `hp_poll.cpp` | converters, `ou_stale.hpp`, `raw_capture.hpp` |
| HomeHub observations | `hp_modbus.cpp` | `modbus.hpp`, `modbus_plan.hpp`, `homehub_map.hpp`, `modbus_comp_starts.hpp` |
| Local accessory | `env3.cpp` | `env3.hpp`, `outdoor_evidence.hpp` |
| MQTT publishing and retirement | `mqtt_ha.cpp`, `mqtt_retirement_store.cpp` | `ha_device.hpp`, `discovery.hpp`, `x10a_snapshot.hpp`, `mqtt_group.hpp` |
| Plant checkup | `checkup.cpp` | `checkup.hpp`, `checkup_persist.hpp`, `fault_trace.hpp`, `fault_persist.hpp`, `cycling_persist.hpp`, `cycling_run_persist.hpp`, `instrument.hpp` |
| Observation stores | `stop_observation_store.cpp`, `heater_context_store.cpp`, `limit_deficit_store.cpp` | `observation_hourly.hpp`, `stop_context_input.hpp`, `heater_context*.hpp`, `heater_independent_hour.hpp`, `heater_context_payload.hpp`, `limit_deficit*.hpp`, `json_output.hpp` |
| History and duration evidence | `history.cpp`, `state_dwell.cpp` | `history.hpp`, `history_persist.hpp`, `state_dwell.hpp` |
| HTTP and MCP | `http_server.cpp`, `http_common.cpp`, `http_status.cpp`, `http_config.cpp`, `http_ota.cpp`, `mcp_server.cpp` | `http_surface.hpp`, `http_request.hpp`, `mcp.hpp`, `redact.hpp` |
| OTA and absolute download deadlines | `ota_update.cpp`, `http_deadline.cpp`, `http_client_diag.cpp` | `ota_manifest.hpp`, `ota_headroom.hpp`, `ota_quiesce.hpp`, `ota_transport.hpp`, `ota_upload.hpp`, `health_gate.hpp` |
| Crash, heap, stack and recovery | `diag_crash.cpp`, `heap_guard.cpp`, `safe_mode.cpp`, `stack_watch.cpp`, `stack_watch.hpp`, `recovery_button.cpp` | `crashinfo.hpp`, `heap_watchdog.hpp`, `boot_guard.hpp`, `reset_reason.hpp` |
| Logs, time, probe and indicator | `diag_log.cpp`, `net_probe.cpp`, `syslog.cpp`, `sntp_time.cpp`, `status_led.cpp` | `diag_tail.hpp`, `conn_probe.hpp`, `syslog_policy.hpp`, `timestamp.hpp`, `bootlog.hpp`, `led_pattern.hpp` |

The source-linked ESP-IDF component and configuration inventory is [ESP_IDF_MATRIX.md](ESP_IDF_MATRIX.md).
For host test organization and new logic coverage use [test/README.md](../test/README.md).

## Logic and value definitions

A `ValueDef` locates bytes by page, offset and width and names the converter, label and unit.
Its scalar fields fit one word, keeping the label pointer naturally aligned and the full row at
8 bytes on ESP32-S3. Catalog rows that exceed the field ranges fail constant evaluation.
`def::resolved` combines a generated per-model table with supported supplements. Detection, the
poller, discovery, HTTP and MQTT must all iterate that same resolved view; a shorter sizing or
publishing table silently truncates observations.

Generated tables under `main/def/` come from the offline catalog pipeline. Deliberate corrections
belong in its override/adjudication layer. `overlay.hpp` is hand-written; `homehub.hpp`,
`altherma4.hpp` and `protocol_s.hpp` are curated source definitions. Converter meanings, enums,
byte layout and evidence
are maintained in [REGISTERS.md](REGISTERS.md), framing in [X10A_PROTOCOL.md](X10A_PROTOCOL.md).

New pure logic needs a focused host `CHECK`. Do not bury a converter, config validation or discovery
rule in a hardware-only adapter. Test the real catalog and published semantics, including invalid,
missing, sentinel and boundary inputs.

### Physical instruments

A new diagnosis observation finds its inputs through `logic/instrument.hpp`; stop and heater contexts
resolve their consumer plans there at source confirmation. `checkup_profile_layout()` resolves
stop and heater profile layouts before taking HP or Checkup locks and before manual config saves,
committing only bounded POD bindings (including consent epoch) under the Checkup lock. Each
instrument has exact page/offset/converter locators.
Where one coordinate means different instruments on different profiles, a label token also
decides; refrigerant pressures use the structural rule in `convert.hpp`, and 0x20/14 is the low
side only beside a 0x20/12 pressure, whatever its label says. On a resolved profile an instrument
is:

- **Supported**: exactly one publishable row is identified as it, and no other publishable row
  decodes the same bits, except a refrigerant pressure's own saturation twin;
- **Absent**: no row is identified as it, although a row may sit at the coordinate under an
  identity the registry does not accept;
- **Withheld**: it is identified only in detect-only or quarantined rows;
- **Ambiguous**: two publishable rows are identified as it, or another quantity decodes the same
  bits.

Table order never settles an Ambiguous instrument. An `Unproven` (quarantined) row is `Withheld`
and competes with nothing: the bizone kit's mixed water is `Withheld` at 0x65/0 and `Supported` at
0x65/4 ([register 0x65](REGISTERS.md#register-0x65)). The host catalog test pins each state count and
every label at every locator's page/offset/converter key, accepted or rejected, with its profile
count. It also binds the registry to the C++ checkup, trend, refrigerant-service and leaving/return-water
selectors and names and counts their remaining differences; the browser's label patterns are not
bound to it.

Resolution is a static profile fact. Whether a value is current, held over or from the right source
generation is decided at runtime, as described in [Polling and source truth](#polling-and-source-truth)
and [History and diagnosis persistence](#history-and-diagnosis-persistence). A sub-observation runs
only when every instrument it reads is Supported (`instrument_require`), so a missing input disables
only the observations that read it. An OFF state built from several instruments needs every one of
them readable.

## Detection

Every boot starts with model `auto`; model identity is RAM-only. The physical link is a persisted,
CRC-protected atomic `link` blob (RX, TX, protocol and observation identity). Its loaded pins are
validated against chip reservations; an unusable pair falls back to the build default. The link is
the primary function: an indicator, button or ENV III mapping on the final pair is disabled for the
boot. Normal saves keep the stored indicator and button pins until a save states a real pin for the
part or gives that pin to another board part. The next service save records an affected ENV III
mapping as disabled. A [recovery-button reset](BOARDS.md#recovery-button) tries to keep the stored
board settings. Detection uses narrow,
revision-checked setters, never a whole configuration snapshot that could revert a concurrent save.

The poll task performs detection while the profile is `auto`:

1. Try the cached RX/TX pair and its reverse, then the build defaults and their reverse. Try cached
   framing first, then the other supported I/S framing. Filter every pair through current chip,
   board, sensor and detected Ethernet pin claims. Install the UART driver once and remap only
   permitted candidates; local bring-up/driver failures retain their cause rather than implying
   incorrect physical wiring.
2. Probe identity and profile pages with bounded retries; record page coverage and unit facts.
   Missing/rejected identity pages are expected; corrupt/partial frames and a silent link remain
   diagnosable. A protocol or page mask alone is not an exact model identification.
3. Rank compatible profiles using the actual fingerprint. Keep outdoor and indoor rated capacities
   separate; one is not a substitute for the other. Report candidates and ambiguity explicitly.
   `detect.model` contains only the name/family/marketing fields shared by all viable candidates;
   disagreement leaves unestablished fields null. With at most one candidate, the read profile
   supplies the fields; an explicitly API-selected profile remains a user statement.
   The selected decoder profile is not exact unit identity.
4. Commit a changed link only after detection proves it. An unchanged link needs no NVS write. Failed
   persistence leaves the prior complete blob intact and is reported in the diagnostic log.

On a silent bus, detection backs off from the normal one-second cadence toward 60 seconds by
skipping detection ticks. The watchdog still gets its per-second feed. A response, `/detect` or
link reconfiguration resets that backoff. Pin defaults and board capabilities are in
[BOARDS.md](BOARDS.md); wiring is in [WIRING.md](WIRING.md).

The receiver removes transmitted echoes and resynchronizes Protocol I preambles. Protocol S probes
page `0x50`, selects curated `protocol_s` and bypasses Protocol I signature/capacity ranking. When
frame corruption makes a detection sweep incomplete, or when Protocol I silent (`NoReply`,
excluding `0x11`) pages could change the selected profile without reproducing the established
`link` observation identity, two consecutive agreeing sweeps are required before committing its
profile. Explicit `15 EA` NAKs stay affirmatively absent without requiring confirmation.
A failed attempted sweep clears incomplete/no-match corroboration; skipped backoff ticks do not.
Protocol S and native Altherma 4 remain unverified without a matching physical capture in this repo.
Overlay eligibility follows row-identical generated tables, not the selected profile name.

## Polling and source truth

One task owns the X10A UART. Each sweep builds the deduplicated page set from the resolved profile,
reads and CRC-checks each reply, converts in-range values and stages errors locally. A failed page
does not stall the remaining pages. Both X10A and Modbus caches pre-reserve maximum capacity at
startup and commit updates in place under one mutex without allocating or freeing under the lock.
Readers snapshot under the same RAII lock.

History, duration evidence and plant diagnosis consume the task-owned sweep before the cache
commit and outside its mutex. Avoid nested history/cache locks. The poll task is subscribed to the
20-second task watchdog and feeds it at the top of each cycle and once per page; progressing UART
I/O must not be mistaken for a stuck worker.
X10A liveness additionally requires a real reply less than 15 seconds old; cached connection state
alone is insufficient.
The cross-page saturation witness uses the preceding completed sweep's pressure observation time.
Unread cycles retire it, and it expires at the same 15-second source-age boundary. Without a fresh
witness, the conditional liquid-line zero filter leaves the reading available.

Outdoor pages can keep returning a previous run's values while the compressor rests.
`logic/ou_stale.hpp` classifies them using a live compressor witness: HTTP marks held readings
(`held:true`), history records a held gap, and MQTT withholds them. Without a readable witness
(`held_unknown`), HTTP and heartbeat report unknown rather than "not held"; if the witness last read
stopped within 15 seconds, outdoor readings are dropped, otherwise they stay in MQTT and history
(never treated as firmware X10A outdoor diagnosis evidence). A new payload timestamp never refreshes a
frozen reading, and binary selectors/raw overlay bits keep their specific semantics rather than generic
ON/OFF state.

`state_dwell.cpp` measures eligible switched/fault states. Its v4 record publishes observed elapsed
seconds, whether that duration is only a lower bound, and unread time. It books skipped polls and
restart blind intervals explicitly rather than extending a state through unobserved time.
A long blind interval removes duration
instead of reporting zero or uninterrupted certainty. Changes in source identity retire prior
state evidence. Bounded running-edge/periodic raw page capture supplements detection logs; it is
limited per boot so the log ring remains useful. Only nonempty captured page bytes spend its budget;
missing pages leave the edge or periodic capture pending.

HomeHub and native Altherma 4 Modbus use separate read-only profiles selected from current metadata.
`profile_basis` states the selection evidence; an unknown profile stays bounded rather than borrowing
the HomeHub map. Source/profile identity scopes values, freshness and history.
The Modbus task keeps a separate cache and session identity. Configuration changes stage a
replacement before durable commit, then perform a non-throwing task handoff. A deleted target
stops polling and future automatic discovery without interrupting X10A. Its register, pairing and
lifecycle contract is [MODBUS_PROTOCOL.md](MODBUS_PROTOCOL.md).

## History and diagnosis persistence

Five-minute trend buckets retain the last sample and cannot reconstruct short cycling, transient
faults or observed heater runtime. `checkup_record()` accumulates those events, signal-specific
coverage and minima directly; [DIAGNOSTIC_EVIDENCE.md](DIAGNOSTIC_EVIDENCE.md) owns rules and claim
limits. State-time integration requires readable endpoints (blind intervals are never bridged);
lifecycle span, source age and measured coverage stay separate, and stored readings expire even when
polling stops.

### Trend persistence (.noinit and flash journal)

History has two independent persistence paths:

| Medium | Restores | Acceptance and limits |
|---|---|---|
| `.noinit` DRAM | Compatible power-preserving resets without extra flash writes | Allowlisted reset reason, format, catalog fingerprint, CRC and matching X10A/HomeHub target scope; rejects brownout/power glitch, unknown resets and future anchors. Discards the open bucket; OTA may move RAM and invalidate it. |
| `history` flash journal | Compatible records across power loss and OTA | Successful scan, compatible semantic catalog, matching X10A target or HomeHub host/port/unit scope, and synchronized wall time; restores by original absolute bucket, leaving downtime gaps. Live observations win overlap, including live absence. |

Restore splices records before the pending five-minute bucket, which closes on its normal wall
boundary even when the next poll arrives late.

Official 8 MiB `partitions.csv` layout: `nvs@0x9000` (`0x6000`), `otadata@0xf000` (`0x2000`),
`phy_init@0x11000` (`0x1000`), `coredump@0x12000` (`0xc000`), `ota_0@0x20000` (`0x1f0000`),
`ota_1@0x210000` (`0x1f0000`), and `history@0x400000` (`0x400000`, upper 4 MiB). The former small
history partition is unsupported; because OTA never rewrites the partition table, migrating an
old-layout board requires an explicitly authorized signed USB/Web Serial update while keeping NVS,
coredump and OTA addresses fixed.

Journal records carry a CRC and a commit word programmed last; torn slots are skipped without erasing
older neighbors. Erase sectors (`HISTORY_FLASH_ERASE_BYTES = 4096`) rotate over `history`, with
power-of-two slot geometry (currently `256`-byte slots, 16 per sector, `HISTORY_JOURNAL_PAYLOAD_BYTES`
= `192` bytes after the `64`-byte header) sized for at least 72 hours across active sources. The
tank-cooling budget allows one checkpoint and one reset barrier per source per hour, and defrost
start (`DFS1`/`DFR1`) reserves one slot per hour; repeated resets can shorten physical retention.
Writes permit one slot retry and two abandoned sectors per episode, then retry after 60 seconds;
future journal cursors are reported and never rewound (waiting for clock catch-up).

Per-source semantic manifests name trend identity, locator, kind, converter and unit (excluding
labels) so unchanged curves survive added/reordered rows; duplicate ids, damaged manifests or
unknown pre-manifest catalogs fail closed. Four-ring restore batches and bounded manifest caches
avoid a second full history matrix; re-detecting a different X10A target clears its prior indexed
restore. Only committed records restore after SNTP sync and a clean scan (a bounded shutdown drain
narrows, without eliminating, open-bucket/queue loss); `/status.history.persist` reports `.noinit`
adoption only, not the flash scan.

RAM adoption additionally checks source age, decode identity and witness identity; `history.epoch`
and `boot_id` scope browser generations (`/history` returns 503 on stale snapshots). X10A, HomeHub
and ENV III keep separate rasters; board memory shares the X10A raster
independently of heat-pump identity. X10A journal append/restore require resolved identity and no
pending reset; `b0`/`boot_b0` align monotonic buckets before SNTP ([API.md](API.md#get-history)).
Browser storage holds only a transient OTA render frame, never measurement history.

### Checkup persistence

Completed diagnosis hours restore only from the dated flash journal after SNTP and full current-boot
source/profile confirmation (`.noinit` hours are never adopted). X10A (`s_x10a`,
`CHECKUP_PERSIST_MAGIC`) and Modbus (`s_modbus`, `CHECKUP_MODBUS_PERSIST_MAGIC`) use separate
`.noinit` stores, 24 h `CheckupRing` rings, cycling traces and flash-journal sources
(`kCheckupModbusSource`, `kCyclingModbusTraceSource`), while `diagnostics_source` (`v21`) selects
which store `/status.health` renders.

- **Identity & versioning**: Checkup identity binds resolved consumer rows (locator, converter, byte
  size, datatype, effective availability, pressure plausibility/saturation twins); cosmetic labels and
  unique reordering preserve it, while competing selectors refuse confirmation and unknown profiles
  cannot borrow the generic fallback's identity. Bump `CHECKUP_EVIDENCE_METHOD_VERSION` for shared
  conversion/plausibility/counting changes, or `CHECKUP_JOURNAL_LAYOUT_VERSION` for hourly record
  layout changes (earlier core layouts cannot supply independent mode totals, including the two byte
  layouts that shared one fingerprint). The formerly reserved pressure word holds
  `CHECKUP_PRESSURE_METHOD` for newly confirmed lows. Restore clears only the pressure evidence
  of older low-flagged hours, which could contain a minimum copied from a previous hour. Confirmation
  across an hour boundary revises the original hour through the same journal replay as completed
  compressor runs. The hourly record size stays unchanged.
- **Consent & CT recovery**: First opt-in draws a durable non-zero generation; pausing
  (`enabled: false`) keeps stores, closes open runs as censored and continues 24 h expiry. Each poll
  binds independent X10A and Modbus consent epochs before collecting and rechecks under the
  checkup mutex. On dual CT/INV X10A profiles, `seed_ct_unwired_from_ring_locked()`
  seeds `ct_state` to `Unwired` on flash restore or live sweeps when non-expired restored `X10aInv`
  (or `ENERGY_F_CT_UNWIRED`) energy buckets exist without `X10aCt`, preserving restored span and
  buckets across idle startup windows before compressor run-up; `>= 30 s` of continuous
  all-phase CT validity (`ct_valid_count >= cov.ct_rows`) with positive combined CT current
  (`ct_sum_tenths > 0`) recovers `ct_state` to `Wired` and retires `X10aInv` / `ENERGY_F_CT_UNWIRED`
  energy buckets via `acknowledge_ct_rewired_switch()`. `DIAGNOSTICS.md` owns meanings;
  `PLANT.md` owns lifecycle and same-boot vs reboot caveats.
- **Expiration & shutdown**: Live hours expire 24 h after monotonic start; restored hours project
  23 h past saved end onto the boot monotonic clock. Because ESP-IDF runs shutdown handlers in
  reverse registration order (`history_start()` before `checkup_start()`), `esp_restart()` runs
  checkup freeze (`checkup_seal_*`) before the history drain. A one-shot warm-restart DHW candidate
  handoff cannot lend coverage to completed checks.

### Compressor and fault traces

- **Cycling trace & runs**: The rolling compressor trace (`192` records in four journal slots) offers
  checkpoints at most every 240 s plus a bounded shutdown flush, restoring newest-first past the last
  committed reset fence (matching-identity groups yield via `TryOlder` when future-dated, outside
  the rolling window, or for X10A overlapping the current boot; different-identity complete groups
  stop the search; data checkpoints and trace restores also yield to the paired checkup-hours
  clock-ahead guard `history_cursor_in_future` so a stale trace never restores or appends while
  checkup hours sit ahead of the clock). Completed X10A run details use versioned pages in the same journal (up to five
  runs/page, 240 s spacing, up to two extra shutdown pages if the reset fence is clear), fixing the
  calendar mapping at first checkpoint until `>= 24 h` drift and requiring matching observed edges
  (`<= 15 s` intra-boot gap bridged). The `RCX2` run-detail reader skips `RCX1` pages because
  they can carry temperatures from earlier runs and infer defrost from an unrelated mode.
  The change to these optional details preserves the independent trace and hourly count formats.
- **Fault trace**: [`fault_trace.hpp`](../main/logic/fault_trace.hpp) and
  [`fault_persist.hpp`](../main/logic/fault_persist.hpp) record X10A and Modbus fault, warning,
  caution, normal and gap transitions independently at 1 s resolution across 24 h buffers. Warm
  restarts hand off via `.noinit`; cold boots restore from single-page 256-byte checkpoints
  (`FLT1`/`FLM1`) via an 8-page index (`kFaultTracePages = 8`, `TryOlder` fallback on future-dated
  or expired pages while identity mismatches end search immediately) after SNTP and identity
  verification, with independent reset fences (`FLR1`/`FMB1`). Factory history forgetting latches
  boot-local suppression on both slots and erases `history`.

### Observation stores (stop, checkpoints, and heater context)

Hourly observations avoid another 24-hour RAM ring by keeping an open hour, a 4-entry append queue,
a 47-entry restore index (`OBSERVATION_INDEX_CAP = 47`), and a completed sum rebuilt at restore,
commit, replay and hour expiry without reading flash on report paths:

- **X10A defrost last start (`DFS1`/`DFR1`, [`defrost_start_persist.hpp`](../main/logic/defrost_start_persist.hpp))**:
  28-byte `HistoryJournalSource::Checkup` checkpoints (`kDefrostStartPages = 4`, `TryOlder` on
  future-dated pages) persist the latest witnessed OFF-to-ON transition within 24 h
  (`CHECKUP_WINDOW_S`) for matching model, X10A source and diagnostics generation once stop inputs
  are configured; source/profile/generation changes retire live state and queue `DFR1`.
- **Stop context (`stop_observation_store.cpp`)**: Uses the 256-byte `Checkup` envelope
  (`HISTORY_JOURNAL_PAYLOAD_BYTES = 192` B) with an independent fingerprint and `s_flash_payload`
  (`ObservationHourlyPayload`). Finalized stop contexts revise their start hour; pending candidates
  never restore.
- **Shared fence, clock & forget rules**: Sequence numbers are reserved per append attempt before I/O
  so uncertain writes never collide; reset fences order by sequence/scope independently of wall time
  (incomplete reset indices withhold restoration). A wall/monotonic offset drift `> 2 s` withdraws
  dated views and queues a durable fence. Factory history forgetting latches suppression before
  mutexes exist, requires compatible partition/locks/initial scan return before erasing `history`,
  and leaves logical suppression in effect for that boot even if erase fails.
- **Heater context (`heater_context_store.cpp`, `kHeaterContextSource`)**: Persists 192-byte
  per-heater hourly records and 32-byte Method-3 reset fences with `heater_independent::fingerprint`
  in `<= 4,800` B static RAM (`2 x 24` slot metadata, 4-slot hot counter pool, 8 fences, 192-byte
  read buffer, zero dynamic allocation). Journal service enforces committed CRC readbacks, `<= 256`
  Reader calls per 5 ms slice outside `s_mutex`, `checkup -> heater` / `flash -> heater` lock order,
  active/fence sector protection, scan-progress preservation when erasing an approved empty-of-cells
  sector ahead of `s_scan.next` (`first >= s_scan.next`), and a 12-record shutdown drain. HTTP
  `/status` emits `confirmed:false` in Modbus mode; MQTT publishes non-retained `<base>/heater/{buh,bsh}`
  every 10 s.
- **Limit & deficit context (`limit_deficit_store.cpp`, `kLimitDeficitSource`)**: Independent X10A
  owner for 9 observed limiter flags and settled pre-BUH LWT target deficit (`<= 2,800` B static
  RAM, 24-cell metadata, 2-slot hot pool, zero dynamic allocation). Persists 174-byte UTC-hour
  records and 32-byte retirement fences in the shared `Checkup` envelope; HTTP `/status`
  (`retries.limit_deficit`) emits `confirmed:false` with nulls in Modbus mode, and MQTT publishes
  non-retained `<base>/retries/limits` every 10 s.

<a id="push-vs-poll-why-the-engine-polls"></a>
<a id="the-browser-polls-too-and-that-is-a-decision-not-an-omission"></a>
## HTTP and browser transport

The UI polls `/values` every two seconds and `/status` every eight seconds in one request chain,
backs off to 30 seconds while unreachable, and suspends polling while hidden. There is no `/events`
route or WebSocket broadcaster; building HTTP state never runs on the UART owner.
[DESIGN.md](DESIGN.md) owns user-visible states and modal behavior.

The full English startup `index.html.gz` (HTML, CSS, English UI and LZMA-packed app script) is
capped at 186,368 gzip bytes. The build packs the minified script into an LZMA frame (512 KiB
dictionary, 1 MiB decoded limit) using the pure-TypedArray decoder (`tools/web_asset/lzma1_decoder.js`),
verifying header, length, prefix, CRC and UTF-8 before synchronous insertion. Non-English locales use
five embedded packs capped at 296,960 gzip bytes total: plain gzipped `de` plus four cognate
TypedArray-LZMA1 packs (`es/fr/it`, `pl/cs/uk`, `nb/sv/fi`, `zh/ja`; 512 KiB dictionary, 1.5 MiB
decoded limit, 32 KiB/catalog check). Build-tagged requests (`v=<tag>`) get immutable caching;
untagged/mismatched queries revalidate with `no-cache` and image `ETag`. Locale load failures retain
English; see [test/README.md](../test/README.md#ui-interaction-rendering-and-recording).

Registration goes through the common exception boundary. HTTP routes follow whether the open setup
AP is running (provisioning only vs 37 trusted-LAN routes), not STA mode; [API.md](API.md) owns
fields, route limits and error contracts. The common HTTP guard rejects non-OTA routes (including
assets and `/diag`) during active OTA or below a 6,144-byte contiguous internal block. Configuration
routes release request scratch once cJSON owns the document, before snapshots or persistence; scratch
OOM returns 503 unchanged.

Large status, value, history, WiFi scan, log and MCP responses stream bounded chunks: pre-emission
OOM returns 503, while post-emission failure closes an incomplete stream without a replacement
response. Values pre-stage readings and dwell metadata bound to one cache/source identity so
snapshots remain internally consistent. The `http_common.cpp` receive override tracks one monotonic
request budget across headers, body and purge, resetting only on settlement; failed admission
descriptors stay with the SDK accept path to avoid double-close.

<a id="home-assistant-mqtt-bridge-mqtt_hacpp"></a>
## MQTT ownership

The publisher owns HA discovery, retained state and its MQTT input subscriptions. The full topic,
identity, availability and timestamp contracts are in [MQTT.md](MQTT.md).
Its dedicated `mqtt_retire` NVS namespace stores only retirement provenance. This task-owned
record never restores configuration or detected identity; confirmed predecessor retirement and
fallible record save precede replacement discovery.

For X10A state, an allocation-free pass over the committed cache computes exact payload size and
an 8-byte FNV-1a digest (`fnv1a64`). Unchanged state stops there; changed state reserves one exact
local string outside the mutex, rechecks profile/identity/revision before encoding without growth
(deferring on drift and skipping missing/held rows), enforces the 12 KiB refusal ceiling, frees the
string after synchronous QoS0 publish, and commits the digest only on accepted publish (`-1` retries).
HomeHub and ENV III state topics likewise commit an 8-byte FNV-1a digest (`MqttPayloadDigest`) after
accepted submission.

## Network lifecycle

At boot, probe an optional W5500 only when its SPI pads are not already claimed by X10A, ENV III,
the indicator or the recovery button. A missing controller releases its bus/driver resources.
Cable negotiation has a short deadline; DHCP has a separate lease budget. If Ethernet has a lease,
do not start WiFi or an open setup AP. Otherwise try configured WiFi, then the setup portal. If a
present W5500 controller misses its boot DHCP window and the open setup AP starts, `eth_fb` (started
after `http_start()`) keeps watching for a late lease: on arrival it stops `:80`, re-confirms the
lease, tears down the open SoftAP radio and captive DNS (failing closed if stopping the AP fails),
starts mDNS, and restarts `:80` on the `TrustedLan` surface before entering pulled-cable fallback
monitoring.

DHCP hostname/vendor class and mDNS publish static product identity, root path and firmware version,
not private board/network identifiers. Ethernet's route priority exceeds WiFi for off-link traffic;
when both interfaces share a subnet, lwIP's first matching on-link route can still select either.
A wired boot that loses its cable restarts after about 30 seconds only when configured WiFi provides
a fallback, and defers that restart during installation. With no WiFi configured it waits for cable
recovery instead of entering a reboot loop.

WiFi lost-IP events withdraw the lease immediately; a stale address cannot prove connectivity.
WiFi disables modem sleep, selects the strongest AP through an all-channel scan and reconnects
without treating a normal disconnect reason as a reboot request. A credential change stores a
one-shot old-network backup. Sustained auth refusal at two 30-second checkpoints triggers rollback;
absent SSID/slow DHCP gets 180 seconds. A successful lease retires the backup. The sticky
`wifi.rolled_back` flag lasts until the next credential save. The gateway watchdog separates proven
silence from a blind probe: two silent periods or ten blind periods cause re-association.

SNTP starts after configuration load and provides wall time asynchronously with
`cfg.smooth_sync = true` and a 64-bit `sntp_sync_time()` override in `sntp_time.cpp`
(`sntp_decide_sync_action()` in `logic/timestamp.hpp`): implausible replies are rejected without
altering an existing clock, offsets outside `±30 min` or from an unsynced clock step via
`settimeofday()` (avoiding ESP-IDF 6.1's 32-bit `adjtime()` microsecond overflow), and smaller
drift slews smoothly via `adjtime()`. `time_synced()` and `time_now()` require a
plausible UTC instant via `sntp_wall_time_plausible()` in `logic/timestamp.hpp`
(`2025-01-01`..`2100-01-01`). The configured server
string stays stable for lwIP's retained pointer; changing it preflights UDP-123 via
`net_probe.cpp` and reboots, while `sntp_probe_tick()` re-checks reachability periodically under
`SyslogNetworkActivity` with failure backoff (15 s/60 s/300 s, 15 min when healthy) without
revoking a synced clock. Syslog is optional cleartext
UDP, with boot/crash replay, bounded diagnostic lines, and non-blocking TCP port reachability
checks (no ARP/ICMP ping, keeping `wifi.cpp`'s gateway watchdog as the sole ICMP user). Recovery
decisions precede syslog startup, so the boot record appends `cause`, `crash_boots`,
`heap_restarts` and `nvs` to version, ELF, reset reason and `safe_mode`; fields are only ever
appended. `queue_dropped` counts queue refusal, not confirmed collector loss; internal syslog
diagnostics are filtered and delivery is best effort.
Neither uptime nor the RAM log proves
that earlier boots did not occur.

## OTA and shared heap coordination

A boot-resident OTA worker owns feed checks, changelog, downloads and direct dev test uploads. Its
11,776-byte stack and `StaticTask_t` control block are static and created before network services;
startup verifies task-local lwIP state before accepting work. Requests notify it instead of
allocating a delivery task beside a fragmented TLS heap. Feed installs pin check generation,
channel, version and app SHA, then recheck manifest and downloaded digest before validation and boot
selection; saved `dev` uploads instead pin the signed binary's digest via async HTTP handoff
(`ota_update.cpp` closes the socket before releasing the request). See [API.md](API.md#ota-operation-contract)
and [SECURITY.md](SECURITY.md).

OTA announces network ownership before TLS. MQTT stops its complete transport and acknowledges.
X10A, HomeHub and Syslog stand aside before allocation-rich work. A 1.1-second lead lets an existing
publisher cycle finish. Stale quiesce flags have a bounded ten-minute cap, longer than valid OTA
transfer and host observation budgets. MQTT restarts after stable headroom with exponential backoff
on client-start failure. No model-sized HTTP/MQTT buffer remains allocated for the boot.

OTA TLS requires four stable internal-heap samples of 56 KiB free and a 24 KiB largest block.
Validation after transport and buffer cleanup requires two 24/12 KiB samples.

`http_deadline.cpp` owns a boot-static absolute socket watchdog. After successful open, a timer
covers headers and body within the original monotonic deadline; expiry wakes a preallocated worker
that performs socket shutdown. The HTTP owner joins it before close, redirect or Range reuse.
Pre-socket DNS/TCP/TLS/request setup remains limited by the client's timeout and a post-open budget
check. Boot priming requires two identical nonnull thread-semaphore lookups, so failed SDK
thread-local registration cannot masquerade as readiness. Timer, task or priming failure disables
OTA downloads for that boot.

Only allocator-shaped TLS setup failure gets one cleaned-up setup retry. A validated known-length
firmware prefix may resume at most three times, inside the same generation and five-minute budget,
requiring HTTP 206, one exact Content-Range and matching remaining length. Every resumed stream
must advance the existing OTA handle and hash; other transport/payload failures fail closed.

<a id="boot-loop-safe-mode-config-recovery"></a>
## Recovery and observability

Crash capture separates current reset/fault from stored dump task/ELF/backtrace (unknown age and
reset relationship even with matching ELF). Verified foreign-build dumps stay preserved and
suppressed; `POST /diag/clear`, `POST /coredump/clear` and `POST /crash/dismiss` own destructive
erasure (dismissal erases evidence before clearing state).

After NVS init and its static lock (before config, network and OTA), the boot guard classifies each
boot once as a crash, a heap-watchdog restart (`.noinit`-marked software reset) or a clean boot:

- **Crash-loop safe mode**: Four crash boots latch crash-loop safe mode (retain network/HTTP
  recovery, skip optional plant workers). Ten minutes of normal uptime clear `boot_fails`; the
  timer stays unarmed while safe mode is latched. NVS init errors never auto-erase the partition and
  instead disable WiFi-driver NVS before driver startup.
- **Heap watchdog**: Watches the largest internal block with a `4,096`-byte critical arming
  threshold, `8,192`-byte recovery threshold (one sample at/above resets the hold) and a `5`-minute
  continuous hold before restarting; up to `5` consecutive restarts (`heap_rst` in NVS) latch heap
  safe mode until the next clean boot (held during factory-reset erase and excused during active
  OTA).
- **Safe-mode cause**: `safe_mode_cause` emits `"heap"`, `"crash_loop"` or `null` (`"heap"` takes
  precedence if both latch). Safe mode is best-effort recovery, never proof a leak is resolved.

Heap stats, source liveness and task stack minima (`null` until sampled) appear via `/status`. While
a recovery-button factory reset holds the NVS latch, other restarts refuse/log once and no new OTA
starts (already-selected OTA boots next reboot; health gate retries rollback). Each path checks the
latch immediately before restarting, not under the latch lock.

## Configuration ownership

All NVS configuration lives under namespace `daik_cfg`: `"cfg"` holds the atomic serialized service
blob (`CONFIG_BLOB_VERSION = 21`, `CONFIG_BLOB_VERSION_MIN = 1`), `"link"` holds the separate
atomic `link` blob (RX/TX/protocol/observation identity), `"gas"` holds standalone gas-comparison
tariffs (`DKG1` v1), and `"boot_fails"` / `"heap_rst"` track crash-loop and heap-restart counters
(with legacy read-only fallbacks `"board_set"`, `"rx_pin"`, `"tx_pin"`, `"proto"`).

HTTP `/set_hp` owns `"link"` updates via `config_save_link()`, detection owns narrow
revision-checked `"link"`/model updates via `config_commit_detected_link()`, and committed `"cfg"`
service-blob saves trigger a best-effort `"link"` maintenance rewrite (see
[API.md](API.md#configuration-and-persistence)); HTTP writers also own `"cfg"` and `"gas"`. Changes are staged, validated and durably
committed before live apply or reboot; route-owned write failures keep prior valid state and return
an explicit error. X10A and HomeHub are separate durability domains: **update X10A and HomeHub in separate requests**.
Unusable stored `"cfg"` blobs (newer layout, corruption, read error) stay untouched by automatic writers until an explicit save replaces them; a service save whose reconciled
link collides with requested local pins is rejected as stale before write.

NVS layout, validation and endpoint reboot effects are in
[API.md](API.md#configuration-and-persistence). Board pin reservations apply bidirectionally; ENV III
enablement also probes hardware, whereas disabling a failed optional source never requires it to
work.

## Concurrency: tasks and priorities

Application priorities come from `main/task_config.hpp`; stack sizes stay at each creation site.
HTTP and MQTT transport priorities remain SDK-controlled; their stack allocations are explicit
at service creation sites.

| Priority | Tasks | Ownership/lifecycle |
|---|---|---|
| 6 | `http_abs_dl` | Boot-static absolute socket deadline worker |
| 5 | `hp_poll`, `captive_dns` | X10A owner; setup-only DNS |
| 4 | `mqtt_pub`, `hp_modbus`, `env3`, `wifi_wd`, `eth_fb`, `ota`, `ota_health` | Sources/network; OTA delivery boot-resident, health worker pending-image only |
| 3 | `syslog_task`, `recovery_btn` | Optional forwarding and hardware recovery button |
| 2 | `status_led` | Cosmetic status |

Unconfigured HomeHub and ENV III create no source task. The source-absence matrix checks their
independent lifecycles. Task loops catch `std::exception` and all other throws around the body, log once, preserve
last good state and continue with the normal delay. Event/timer callbacks must not throw or allocate.

## Memory constraints

The binding heap budget is the largest contiguous **internal** block, not aggregate heap or PSRAM.
`heap_largest_internal_block()` and `heap_free_internal_bytes()` are the shared internal-DRAM
samplers. Stream large HTTP/MCP/discovery bodies;
size-check bounded JSON and TLS claims. Every allocating handler keeps the common exception boundary.

Never allocate while holding a raw semaphore. Stage outside the critical section and move/swap, or
use `daik::SemGuard` for unwind-safe ownership. MQTT/Syslog event-side errors use stable literal
pointers; materialize strings outside their status lock. A task catch cannot rescue a stranded mutex.

Received WiFi frames are heap allocations too: the driver copies each into a dynamic RX buffer that
lives until lwIP's consumer frees the pbuf. The ESP-IDF `mdns` component task runs at priority 1
(below `task_config.hpp` priorities 2–6) and queues every received packet, so higher-priority tasks
can delay processing and leave mDNS traffic in the heap. `sdkconfig.defaults` bounds that backlog
with the minimum mDNS action queue and caps dynamic RX buffers at that queue length plus one
full-size TCP receive window (derivation and upstream bounds are documented in `sdkconfig.defaults`).

Diagnosis bucket storage is 1,920 bytes for 23 completed hours and one pending hour. Completed-run
totals and outdoor sample counts use 32 bits; fifteen hourly clocks use 12-bit fields clamped at
3,600 seconds. This retains the 80-byte bucket while storing exclusive censoring causes and a
saturating 16-bit unsafe-runtime bound. Saturation blocks assessment. Pressure minima keep the
earliest dated tie. Stored records are read into the history owner's static sector/restore scratch
(`kFlashScratchBytes`, 4,416 bytes for 23 `CheckupFlashRecord`s, shared with 4 KiB physical sector reads).
Hours this boot already completed are described by their ring position and labels rather than copied,
and the rings are rebuilt in place around them (`checkup_journal_rebuild` in
`main/logic/checkup_persist.hpp`). These geometry figures do not replace the ESP32-S3 ELF's full
static-memory and call-path budgets.

Static assertions cap each DHW ring and snapshot at 416 bytes. `/status` allocates
the snapshot before the checkup mutex and copies it with verdict/cycling detail under that same
lock, without allocating there. Redaction or allocation failure omits optional detail.
No DHW window array is added to the shared `CheckupReport` or its callers' stacks.

### Stack verification

Stack is a separate budget. `scripts/check-stack-budget.py` reads the exact ESP32-S3 ELF's fixed
frames and conservative call paths, failing when required symbols disappear, dynamic stack
adjustments change or source-bound task reserves are exceeded. `tools/stack/budgets.json` owns
limits and reviewed HTTP/TLS/exception allowances; raising a budget is a review decision.
The poll sweep stays inlined in its task so their locals share one frame; an outlined sweep fails
the ELF gate instead of silently escaping the modeled call path.
Parser budgets count all accepted recursion frames. Startup persistence, payload construction,
network writes and smaller application tasks have separate paths. WiFi initialization returns
before credential persistence. The heartbeat builder returns before synchronous network writes.

The HTTP task allocates a 10,240-byte stack, leaving a reviewed 2,048-byte margin above its
8,192-byte budget ceiling (`tools/stack/budgets.json`); its status serializer uses the reviewed
`-Os` compilation scope.
Reverting that scope requires addressing the measured stack demand, not assuming a helper split
reduces peak use. Every exercised task additionally requires at least 1 KiB runtime reserve in
requested hardware acceptance. Owner-only samples preserve boot minima across task recreation;
unstarted tasks stay null. MQTT transport sampling uses SDK-owned callbacks because synchronous
error callbacks may run on the application caller. These are checkpoint high-water samples,
not continuous traces.
ELF gates do not prove ISR nesting, external call paths beyond the allowances or real scheduling.
A matching-build decoded coredump remains the primary evidence after a fault.
