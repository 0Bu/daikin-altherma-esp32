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
ENV III I²C → accessory cache ──────────────┬→ status/MQTT/history
MQTT circulation → bounded witness input ───┴→ read-only plant diagnosis and source history
```

X10A, HomeHub, ENV III and MQTT circulation have separate identity, cache and liveness.
A HomeHub reading never replaces X10A. Network transport (WiFi or Ethernet) carries these sources without changing
what they mean. Presence, freshness, held-over state and validity are separate facts; absent input
must not become zero, false or a fabricated source time.

## Component map

Production paths below are relative to `main/`; pure contracts are relative to `main/logic/`.
IDF-free headers own decoding, validation, planning and formatting; ESP-IDF adapters own hardware,
tasks and transport.

| Responsibility | Production owner | Pure contracts |
|---|---|---|
| Boot, network and task lifecycle | `main.cpp`, `net.cpp`, `wifi.cpp`, `task_config.hpp` | `net_link.hpp`, `link_watch.hpp`, `wifi_rollback.hpp` |
| Configuration and atomic persistence | `config.cpp`, `http_config.cpp` | `config_model.hpp`, `config_store.hpp`, `board_pins.hpp`, `board_presets.hpp` |
| X10A framing and detection | `hp_comm.cpp`, `hp_detect.cpp` | `crc.hpp`, `detect.hpp`, `detect_backoff.hpp`, `registers.hpp`, `uart_plan.hpp` |
| Conversion and polling | `hp_convert.cpp`, `hp_poll.cpp` | converters, `ou_stale.hpp`, `state_dwell.hpp`, `raw_capture.hpp` |
| HomeHub observations | `hp_modbus.cpp` | `modbus.hpp`, `modbus_plan.hpp`, `homehub_map.hpp` |
| Local accessory | `env3.cpp` | `env3.hpp` |
| MQTT publishing and circulation input | `mqtt_ha.cpp` | `ha_device.hpp`, `discovery.hpp`, `x10a_snapshot.hpp`, `mqtt_group.hpp`, `circulation_source.hpp` |
| Plant checkup | `checkup.cpp` | `checkup.hpp`, `instrument.hpp` |
| Heater context | `heater_context_store.cpp` | `heater_context*.hpp`, `heater_independent_hour.hpp`, `heater_context_payload.hpp`, `json_output.hpp` |
| History and duration evidence | `history.cpp`, `state_dwell.cpp` | `history.hpp`, `history_persist.hpp`, `state_dwell.hpp` |
| HTTP and MCP | `http_common.cpp`, `http_status.cpp`, `http_config.cpp`, `http_ota.cpp`, `mcp_server.cpp` | `http_surface.hpp`, `http_request.hpp`, `mcp.hpp`, `redact.hpp` |
| OTA and absolute download deadlines | `ota_update.cpp`, `http_deadline.cpp`, `http_client_diag.cpp` | `ota_manifest.hpp`, `ota_headroom.hpp`, `ota_quiesce.hpp`, `ota_transport.hpp`, `ota_upload.hpp`, `health_gate.hpp` |
| Crash, heap, stack and recovery | `diag_crash.cpp`, `heap_guard.cpp`, `safe_mode.cpp`, `stack_watch.hpp`, `recovery_button.cpp` | `crashinfo.hpp`, `heap_watchdog.hpp`, `reset_reason.hpp` |
| Logs, time and indicator | [diag_log.cpp](../main/diag_log.cpp), `syslog.cpp`, `sntp_time.cpp`, `status_led.cpp` | `timestamp.hpp`, `bootlog.hpp` |

The source-linked ESP-IDF component and configuration inventory is [ESP_IDF_MATRIX.md](ESP_IDF_MATRIX.md).
For host test organization and new logic coverage use [test/README.md](../test/README.md).

<a id="the-host-tested-logic-core-mainlogic"></a>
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

<a id="physical-instruments"></a>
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

Table order never settles an Ambiguous instrument. An Unproven row is Withheld and competes with
nothing: the bizone kit's mixed water is Withheld at 0x65/0 and Supported at 0x65/4
([register 0x65](REGISTERS.md#register-0x65)). The host catalog test pins each state count and every label at
every locator's page/offset/converter key, accepted or rejected, with its profile count. It also
binds the registry to the C++ checkup, trend, refrigerant-service and leaving/return-water
selectors and names and counts their remaining differences; the browser's label patterns are not
bound to it.

Resolution is a static profile fact. Whether a value is current, held over or from the right source
generation is decided at runtime, as described in [Polling and source truth](#polling-and-source-truth)
and [History and diagnosis persistence](#history-and-diagnosis-persistence). A sub-observation runs
only when every instrument it reads is Supported (`instrument_require`), so a missing input disables
only the observations that read it. An OFF state built from several instruments needs every one of
them readable.

<a id="value-definition-profiles-runtime-selectable-models"></a>
<a id="auto-detection-protocol--model--hp_detectcpp--logicdetecthpp"></a>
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
frame corruption makes a detection sweep incomplete, two consecutive agreeing sweeps are required
before committing its profile. Ordinary timeout/NAK probes do not count as frame corruption.
A failed attempted sweep clears incomplete/no-match corroboration; skipped backoff ticks do not.
Protocol S and native Altherma 4 remain unverified without a matching physical capture in this repo.
Overlay eligibility follows row-identical generated tables, not the selected profile name.

<a id="the-poll-engine-hp_pollcpp"></a>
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
`logic/ou_stale.hpp` classifies them from the page and a live compressor witness. HTTP keeps the
reading with `held:true`, history records a held gap, and MQTT withholds that row. Without a
readable witness a held value cannot be told from a live one, which is a third state rather than
"not held"; HTTP and the heartbeat report it as unknown. If the witness last read as stopped within
the same source age, the sweep's outdoor readings are dropped. Otherwise (a running compressor, no
compressor-speed row, or a speed that stays unread) they stay in MQTT and history. Either way no
firmware diagnosis takes them as X10A outdoor evidence. A new payload timestamp cannot make a frozen
measurement fresh. Binary selectors and raw overlay bits keep their
specific semantics; a selected valve path or heater stage is not automatically an ON/OFF state.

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

Five-minute trend buckets and one-second diagnosis evidence answer different questions. Trend
buckets retain the last sample; they cannot reconstruct short cycling, transient faults or observed
heater runtime. `checkup_record()` accumulates those events, signal-specific coverage and minima
directly. [DIAGNOSTIC_EVIDENCE.md](DIAGNOSTIC_EVIDENCE.md) owns the actual rules and claim limits.
State-time integration requires readable interval endpoints; resumed readings do not fill blind
time. Read-time lifecycle span and source age remain separate from measured signal coverage.
Temporary TLS/allocation gaps preserve profile capabilities and age the evidence without renewing
source freshness. Historical readings expire even if polling stops.

History has two independent persistence paths:

| Medium | Restores | Acceptance and limits |
|---|---|---|
| `.noinit` DRAM | Compatible power-preserving resets without extra flash writes | Allowlisted reset reason, format, catalog fingerprint, CRC and matching X10A/HomeHub physical target scope; reject brownout/power glitch, unknown reset reasons and future anchors. The open bucket is discarded. OTA may move RAM and invalidate it. |
| `history` flash journal | Compatible records across power loss and OTA | Successful scan, compatible semantic catalog, matching X10A target or HomeHub host/port/unit scope, and synchronized wall time; restore by original absolute bucket, leaving downtime gaps. Live observations win overlap, including live absence. |

Restore splices records before the recorder's pending five-minute bucket. The pending observation
closes on its normal boundary even when the next poll arrives late. The saved wall bucket follows
that boundary, preserving the order and position of the restored samples.

The journal occupies the upper 4 MiB of the official 8 MiB layout. Dense source records have a CRC
and a commit word programmed last; a torn slot is skipped without erasing older committed neighbors.
Erase sectors rotate over the partition. Record geometry grows by powers of two to cover at least
72 hours at the compile-time write budgets for all active sources. The tank-cooling budget allows
one checkpoint and one reset barrier per source per hour, Modbus heating flow (`MHF1`/`MHR1`) adds
one 900-second slot, and defrost start (`DFS1`/`DFR1`) reserves one slot per hour. Repeated resets
or shutdowns can shorten physical retention. Old records remain until rotation reaches them.

Per-source semantic manifests name trend identity, locator, kind, converter and unit, excluding
labels. They allow unchanged curves to survive added or reordered rows. Duplicate ids, damaged
manifests or unknown pre-manifest catalogs fail closed. Bounded manifest-generation caches and
four-ring restore batches avoid a second full history matrix. The supported older catalog has an
explicit adapter; a genuinely new or reinterpreted series has no fabricated predecessor.
Re-detecting a different X10A target clears the prior target's indexed restore.

Only committed records restore after clock sync and a successful scan. Power loss can discard the
open bucket and queued records, so loss may exceed one interval. Adoption near a cursor can skip
up to two five-minute readings rather than file shifted samples. Before the first commit there is
no flash restoration guarantee. A bounded shutdown drain narrows the restart race. `/status.history.persist`
reports only this boot's `.noinit` verdict; it does not describe the independent flash scan.

RAM trend adoption additionally checks source-specific age, decode identity and witness identity.
Liveness gaps remain missing buckets. `history.epoch` plus the random per-boot `boot_id` identifies
the browser's current source generation. `/history` verifies that generation before emission;
stale snapshots return 503 and browser admission rejects superseded responses.
Measured producer pauses become explicit gaps; unmeasurable liveness fails closed. Quantization
remainder bounds rounding drift, but restart allowances and fault-to-reset time remain uncertain.
Circulation restore binds its exact mapping, gates and diagnostics generation; Modbus restore
binds space/codec/divisor/unit. A converter change under an unchanged X10A series identity can
retain old-scale samples for up to 24 hours. ENV III cannot identify a physical swap or relocation.
Disabled/frozen ENV III RAM is not adopted or journaled unless the producer ran then and runs now.

Future journal cursors are reported and never rewound; affected work waits for acceptable time. (The
checkup late-completion replay below re-appends hours deliberately; it is not a cursor repair.)
Writes permit one slot retry and two abandoned sectors per failure episode, then retry at 60 seconds.

X10A, HomeHub and ENV III keep separate source rasters. Board memory and the circulation witness
share the X10A raster but keep RAM trends independent of heat-pump identity.
X10A journal append requires a resolved identity and no pending source reset; a pending reset also
skips that source's restoration. `b0` and negative `boot_b0` align monotonic buckets even before SNTP.
See [the history API](API.md#get-history) for timestamp units and anchor availability. Missing samples
stay gaps. Browser storage holds only a transient render frame during OTA, not measurement history.

Completed diagnosis hours restore only from the dated flash journal after SNTP and current source
confirmation; retained `.noinit` hours are never adopted. Records require a compatible fingerprint,
configuration, source identity and diagnostics generation. The checkup model identity binds its
resolved, adjudicated consumer rows: locator/converter, byte size, datatype, effective availability
and pressure plausibility, including base-table saturation twins. Cosmetic labels and unique-row
reordering preserve it; competing selectors refuse confirmation. Unknown profile names cannot
borrow the generic fallback's identity. Bump `CHECKUP_EVIDENCE_METHOD_VERSION` when a shared change
to conversion, plausibility or counting alters retained evidence in ways row metadata cannot express.
For a change confined to the saved hourly records, bump `CHECKUP_JOURNAL_LAYOUT_VERSION`.
The current core layout stores independent mode totals. Earlier core layouts cannot supply them,
including the two byte layouts that shared one fingerprint.
The separate Stop journal, DHW restart handoff and trend history retain their own compatibility rules.
X10A (`s_x10a`, `CHECKUP_PERSIST_MAGIC`) and HomeHub/Altherma 4 Modbus (`s_modbus`,
`CHECKUP_MODBUS_PERSIST_MAGIC`) use separate `.noinit` stores, separate 24 h `CheckupRing` /
`DhwLossRing` rings, separate cycling traces, and separate flash-journal sources
(`kCheckupModbusSource`, `kCyclingModbusTraceSource`). The circulation broker, mapping, and
interpretation identity gates the affected source's DHW buckets, timeline, and unfinished-window
handoff. The sources retain independent histories. The `diagnostics_source` preference (`v21`)
selects which store `/status.health` renders.
A narrowly scoped one-shot DHW handoff may preserve an unfinished candidate; it cannot lend coverage
to completed checks. The first opt-in draws a durable non-zero generation; pausing diagnostics
(`enabled: false`) preserves both 24-hour diagnostic stores, closes any open run as censored without
bridging paused time, and hides the report while continuing 24-hour expiration, and re-enabling
resumes within the same generation. Each poll binds a separate live consent epoch before collecting inputs and rechecks it
under the checkup mutex. A transition rejects the old sample even if the saved generation repeats;
X10A, Modbus, and circulation epochs remain independent. On dual CT/INV X10A profiles,
`seed_ct_unwired_from_ring_locked()` seeds `ct_state` to `Unwired` on flash restore or live sweeps
when non-expired restored `X10aInv` (or `ENERGY_F_CT_UNWIRED`) energy buckets exist without
`X10aCt`, preserving restored span and energy buckets across idle startup windows before compressor
run-up. Same-boot journal creation is not proof of reboot restoration. `DIAGNOSTICS.md` explains
results; `PLANT.md` owns lifecycle.

Exact completed tank-cooling windows use bounded static RAM per source and a separate
single-page checkpoint in the history journal. That page records endpoint ages, duration, rate,
readable time, and both markers, using a bounded multi-page candidate index (`kDhwTracePages = 8`)
with `TryOlder` fallback when newer matching-identity pages are future-dated or expired (while
model, source, circulation, diagnostics-generation, or `damaged_barriers_fp` mismatches still end
the search immediately), and a ±2 s tolerance on the restored wall-clock anchor. It binds source and
profile, circulation identity, and consent. The existing append, CRC, and commit checks protect the
page. Reset barriers withdraw older checkpoints, and restore retains lossless read-only compatibility
for legacy `DXT1`/`DMT1` checkpoints (`circulation: unknown`) and `DXR1`/`DMR1` barriers. The core
hourly payload and NVS layout stay compatible. The
[timeline API](API.md#dhw-cooling-timeline) defines retention and client invalidation.

A run completion is booked to its retained start hour. If the journal cursor has reached that
hour, the writer schedules a replay from it through later live hours. The boot index keeps each
hour's newest saved copy, including the older-sequence tail of a replay cut by a restart
(`checkup_persist.hpp`). Each boot latches one wall-clock label per monotonic hour and moves it only
for a clock step of more than one hour, so whole-second clock reads cannot relabel a replayed hour.
A cursor still ahead of the newest live hour after a backward clock step waits for live hours to
catch up before appending or replaying.
Current source confirmation requires this boot's full profile/link evidence, not cached startup
identity. Live hours expire 24 hours after their monotonic start. For a restored hour, the firmware
projects 23 hours after its saved end onto this boot's monotonic clock. The saved time can be
clamped to the assigned hour. Both deadlines advance independently of producer progress, and
abandoned open evidence expires too.
The software-restart DHW handoff is consumed once; downtime/startup remains blind and can
invalidate it without incrementing ordinary abort counters.
Every `esp_restart()` runs the checkup shutdown handler before the history drain, because ESP-IDF
calls handlers in reverse registration order. The handler dates the open hour by its newest sample
and freezes it. The drain then offers it after every live hour as a short record
(`checkup_seal_*` in `checkup_persist.hpp`). `PLANT.md` owns when it is skipped.

The rolling compressor trace uses the dated journal with a separate payload fingerprint. The writer
can offer an eligible checkpoint at most once every 240 seconds, with up to 192 records in four
journal slots. The bounded shutdown flush can save a newer trace. Restoration checks a
bounded set of groups newer than the last committed reset fence, newest first. A damaged or
incomplete group can fall back to an older candidate. Admission requires synchronized time, a
matching model, link and diagnostics-consent identity, and observations eligible for the rolling
window. A complete group with a different identity ends the search. A matching-identity group yields to its
older indexed predecessor (`TryOlder`) if it is future-dated, outside the rolling window, or (for
X10A) overlaps the current boot. A scoped reset withdraws restored evidence immediately. Once the
writer sees the pending reset, it drops any unfinished data group and gives the fence the next
eligible write for this trace. The reset becomes durable when the fence commits. Power loss
before that commit can leave an earlier compatible group eligible. After the journal scan, an
orderly shutdown can save the undated fence even before time sync or trend restoration. No
observations are admitted by that fence-only drain. Restored observations keep
their saved times and age with a monotonic floor. The journal retains its existing geometry.

Completed X10A compressor-run details use separate versioned pages in the same journal after
post-stop refinement. Each page adds up to five newly finalized runs and the comparison saved for
each run. Preparing the first dated X10A checkpoint fixes the calendar mapping for the collection.
The mapping stays fixed until it differs from the current clock by at least 24 hours. The live
chart uses the current clock. A checkpoint ends at the last dated observation or earlier if the
clock moved back. A backward correction can postpone a write that would shorten a checkpoint
already offered to flash. Both archiving and restoration require the exact start and first matching
stop in the trace. A gap of up to 15 seconds qualifies if running observations resume before the
stop. To archive a run, a verified checkpoint on the same clock mapping must cover the stop.
Verified run commits are at least 240 seconds apart during normal operation. During orderly
shutdown the writer can attempt up to two additional run pages after the existing diagnostic and
ordinary journal drains, provided the X10A cycling reset fence is clear.
Restoration also requires matching model, link and diagnostics consent and a page after the last
committed reset fence.

Unit-reported fault traces ([`fault_trace.hpp`](../main/logic/fault_trace.hpp),
[`fault_persist.hpp`](../main/logic/fault_persist.hpp)) record X10A and Modbus fault, warning,
caution, normal, and gap transitions independently at second resolution in separate 24-hour buffers.
Compatible warm restarts transfer the trace via `.noinit` handoff; cold boots restore from single-page
256-byte flash checkpoints (`FLT1`/`FLM1`) via a bounded 8-page index (`kFaultTracePages = 8`) with
`TryOlder` fallback on future-dated or expired pages (while model/source/consent identity mismatches
still end the search immediately) after synchronized time and identity verification; scoped
source or model resets queue independent reset fences (`FLR1`/`FMB1`) without cross-source
coupling, while factory history forgetting latches boot-local suppression on both slots and erases
the history partition.

Two additional single-page `HistoryJournalSource::Checkup` checkpoints share the same `CMIT`/CRC
envelope without altering `CheckupBucket` or NVS:
- **Modbus heating flow minimum (`MHF1`/`MHR1`, [`modbus_heating_persist.hpp`](../main/logic/modbus_heating_persist.hpp)):**
  120-byte checkpoints (`kModbusHeatingPages = 8`, `TryOlder` fallback on future-dated pages)
  persist 24-hour hourly minimums and 5-minute masks on a 900 s periodic interval and bounded
  shutdown offer across reboots for matching model, Modbus source, and diagnostics generation.
  Target/profile/generation changes, clock steps beyond 2 s, and loss of flow coverage/suppression
  retire live state and queue an `MHR1` barrier; factory forget latches boot-local suppression, stops
  collection/checkpoints for the rest of the boot, and erases the history partition.
- **X10A defrost last-observed start (`DFS1`/`DFR1`, [`defrost_start_persist.hpp`](../main/logic/defrost_start_persist.hpp)):**
  28-byte checkpoints (`kDefrostStartPages = 4`, `TryOlder` fallback on future-dated pages) persist
  the latest witnessed OFF-to-ON transition within 24 hours (`CHECKUP_WINDOW_S`) for matching model,
  X10A source, and diagnostics generation once stop inputs are configured. Source/profile/generation
  changes retire live state and queue a `DFR1` barrier; factory forget latches boot-local suppression,
  stops collection/checkpoints for the rest of the boot, and erases the history partition.

Hourly diagnosis state grows by source, not by bucket. Each byte added to `CheckupBucket` or
`DhwLossBucket` is held 24 times in `.noinit` (23 completed hours and the open one) and once per
journal record, and 23 stored records must still fit the 4 KiB sector scratch (see Memory
constraints). Stop context uses an independent hourly source in `stop_observation_store.cpp`, with
its own schema/method (including input-admission rules), source/model/consent identity, readable
clock and late-stop replay. Its payload fits `HISTORY_JOURNAL_PAYLOAD_BYTES`; it keeps an open hour,
a bounded four-entry append
queue, a completed sum and a 47-entry restore index, rather than another 24-hour RAM ring or trend
raster. The index keeps CRC/commit-admitted reset identities and sequences as metadata; a newer
same-scope reset supersedes its predecessor. Reset fences do not expire with measurement hours or
depend on rereading a subsequently reused physical slot. If capacity cannot preserve a complete
fence set, completed restoration stays limited until a complete physical reindex establishes it.
Recognizable committed current-format records with invalid headers, CRCs or payloads also make
the reset index incomplete: damaged flags cannot prove that no reset occurred. This is not a
redundant archive capable of reconstructing erased or unrecognizable reset records.
Append dispatch uses the builder's source and format identity before a commit exists. Failed
requests release their reservation for the shared journal's bounded retry policy; only verified
commit readback acknowledges the saved delta or reset fence. Dispatch never admits flash evidence.
Each append attempt reserves a distinct sequence before storage I/O, including failed attempts:
unreadable verification cannot prove that a commit was not programmed. Sequence gaps are harmless;
reusing an uncertain sequence could make a later acknowledged correction lose to the earlier copy.
The history owner rebuilds the sum at restoration, after each of its hourly records
is committed to the journal, after a replay, and when its oldest hour expires, even if the producer
stops. It reuses a 96-byte flash-owner payload buffer separate from the History sector buffer, then
swaps the result in under a zero-wait take of the observation's lock; report and record paths never
read the journal. A missing record leaves its hour unobserved; it is never inferred from the core
bucket. The journal capacity assertion in `history_persist.hpp` must count the new records; static
memory and stack paths are measured on the target ELF.

Stop records use the existing physical Checkup envelope with a distinct format fingerprint and
width. Older firmware can discover their physical sequence/head without interpreting their payload
as core diagnosis. Stop and core hours have independent fingerprints within that envelope.
Finalized stop contexts revise the original stop hour; pending candidates never restore. Ordinary
scoped resets require a committed barrier before reset durability is established. Fence ordering uses
sequence and exact scope, independently of wall time; a backward clock correction cannot make a
pre-reset future hour eligible after the fence ages. Power loss before that
append can still restore older same-scope hours. Source changes and consent transitions withdraw
live evidence immediately. Whole-hour aging also runs without further polls; missing records never
borrow the core clock. New hourly observations must preserve these independent-source boundaries.
History forgetting latches Stop suppression even before its mutex exists. It stops collection,
restoration and new append offers and removes Stop evidence from reports for the rest of that
boot. Startup, source binding and consent changes cannot clear the latch. The Store attempts
cleanup without waiting for its lock. The History journal flash lock serializes append and erase;
an already admitted append can finish before erasure takes that lock. History requires a compatible
partition, both locks and the initial scan to return before attempting erasure. A scan read failure
disables persistence but still permits erasure of the confirmed partition. The recovery button
checks these prerequisites before erasing any data; a later erase can still fail. Logical suppression alone
does not establish erasure or persistence across a reboot.
The observation owner also rechecks wall/monotonic agreement on reports and flash service. An offset
change beyond two seconds withdraws the dated view, fences the old archive and pauses this
collection lifecycle; a fresh lifecycle or boot establishes a new anchor.

Reported heater flag context uses its own owner in `heater_context_store.cpp` (`kHeaterContextSource`),
independent of the legacy BUH/BSH diagnosis counters. It persists 192-byte per-heater hourly
records and 32-byte Method-3 reset fences inside the shared physical Checkup journal envelope with
its own format fingerprints (`heater_independent::fingerprint`), so older cohort records are
never treated as current data. Static RAM storage is bounded (`<= 4,800` B with zero dynamic
allocation): `2 x 24` = 48 slot metadata records, a 4-slot hot counter pool for open/dirty hours,
flash-backed clean totals with targeted slot rebuild on expiry/reproof, `8` reset fences, shared
work staging, and a shared 192-byte read buffer; journal service validates committed CRC readbacks,
keeps at most 256 Reader calls per 5 ms slice without holding `s_mutex` during flash reads, preserves
lock ordering (`checkup -> heater` and `flash -> heater`), protects active clean and fence/damage
sectors during rotation, preserves active scan progress when an approved, empty-of-cells sector
ahead of the scan cursor is erased (`first >= s_scan.next`), and drains queued claims up to the
bounded 12-record shutdown allowance.
HTTP `/status` emits an unconfirmed placeholder (`confirmed: false`) in Modbus mode without
reading X10A heater state, and MQTT `<base>/heater/{buh,bsh}` publishes one non-retained QoS 0
snapshot per heater on the 10-second heartbeat cadence.

The former small history partition is unsupported. OTA cannot install a partition table: an
old-layout device needs an explicitly authorized signed USB/Web Serial update to the official
8 MiB table. Existing NVS, coredump and OTA addresses remain fixed.

<a id="push-vs-poll-why-the-engine-polls"></a>
<a id="the-browser-polls-too-and-that-is-a-decision-not-an-omission"></a>
## HTTP and browser transport

The UI polls `/values` every two seconds and `/status` every eight seconds in one request chain,
backs off to 30 seconds while unreachable, and suspends ordinary polling while hidden. There is no
`/events` route or WebSocket broadcaster; building HTTP state never runs on the UART owner.
[DESIGN.md](DESIGN.md) owns user-visible states and modal behavior.

English and the application code remain in the startup page, capped at 186,368 gzip bytes.
The build packs the minified script into an LZMA frame with a 512 KiB dictionary and a 1 MiB
decoded-size limit using a self-contained pure-TypedArray LZMA1 decoder (`tools/web_asset/lzma1_decoder.js`).
The inline loader verifies the header, decoded length, prefix, CRC and UTF-8 before inserting the
classic script synchronously at the end of the body. A validation failure prevents dashboard initialization.
Non-English locales are embedded as five pre-compressed packs capped at 296,960 gzip bytes total:
plain gzipped JavaScript for `de`, and four self-contained cognate TypedArray-LZMA1 packs (`es/fr/it`,
`pl/cs/uk`, `nb/sv/fi`, `zh/ja`), each with the 512 KiB LZMA dictionary, a 1.5 MiB decoded-size
limit and header/length/prefix/CRC/UTF-8 validation before synchronous registration.
Requests carrying the build-time `v=<tag>` query digest receive immutable private caching, while
untagged or mismatched queries revalidate with `no-cache` and the running image `ETag`.
Later language changes within a loaded pack or already-loaded language reuse the registered tables.
A locale load failure retains English. Per-catalog 32 KiB and aggregate locale size checks still
apply. See `tools/web_asset/` and the delivery and locale contracts in [test/README.md](../test/README.md#ui-interaction-rendering-and-recording).

Registration goes through the common exception boundary. The open setup AP exposes provisioning;
the configured LAN exposes the full API. The surface follows whether that AP is running, not the
radio's STA mode. The exact trusted-LAN route count of 39 is checked against registration; fields,
route aliases, body limits and error behavior belong in [API.md](API.md).

The common HTTP admission guard rejects every non-OTA route during active OTA, including assets
and both diagnostic-log forms. It also refuses non-OTA work below a 6,144-byte contiguous internal
block. The loaded UI observes progress through compact `/ota/status`; reloading assets is unavailable.

Configuration routes allocate request scratch only up to their existing API body limit. The shared
parser releases it once cJSON owns the document, before configuration snapshots or persistence;
scratch allocation failure reaches the common 503 boundary without changing settings.

Large status, value, history, WiFi scan, log and MCP responses stream bounded chunks. Before first emission,
allocation failure becomes HTTP 503. After emission starts, close an incomplete stream rather than
trying to send a second response or unwinding through C dispatch. Status and MCP have explicit
incomplete-stream handling, as do values, history, WiFi scans and diagnostic logs. Values pre-stage readings
and dwell metadata bound to the same cache/source identity and decoded state. A snapshot remains internally
consistent even when another source updates during serialization; separately sampled sources do
not become one simultaneous physical observation.

The SDK receive override in `http_common.cpp` starts one monotonic request budget before header
parsing. Body reads and SDK purge retain it; successful settlement resets it for keep-alive. The
session close callback leaves failed admission descriptors to the SDK accept path, avoiding its
double-close path; the SDK frees the context for both failed and admitted sessions. The
exact limits and JSON field/encoding rules belong in [API.md](API.md).

<a id="home-assistant-mqtt-bridge-mqtt_hacpp"></a>
## MQTT ownership

The publisher owns HA discovery, retained state and its MQTT input subscriptions. The full topic,
identity, availability and timestamp contracts are in [MQTT.md](MQTT.md).
Its dedicated `mqtt_retire` NVS namespace stores only retirement provenance. This task-owned
record never restores configuration or detected identity; confirmed predecessor retirement and
fallible record save precede replacement discovery.

For X10A state, an allocation-free pass over the committed cache calculates exact payload size and
digest. Unchanged state stops there. Changed state reserves one exact local string outside the
mutex, then checks profile, observation identity and revision before encoding without growth.
Revision drift defers the cycle. Missing/held rows are skipped without constructing another vector.
The 12 KiB payload limit is a refusal ceiling, not a permanent reservation. Release the local payload
after synchronous QoS0 submission; commit the digest only after publish acceptance so `-1` is retried.
HomeHub and ENV III state topics likewise keep an 8-byte FNV-1a digest (`MqttPayloadDigest`)
after accepted submission. Inbound circulation frames use a 3.5 KiB SPSC byte ring behind an
8-descriptor queue.

The MQTT owner decodes circulation frames. Source epochs reject queued frames from an earlier
binding. With diagnostics off, the saved mapping remains dormant and captured state clears.
Saving the witness requires current proof bound to its behavioral fields. Retained MQTT without
a valid source timestamp cannot establish freshness.

<a id="network-transport-wifi-or-the-optional-wire"></a>
<a id="wifi--lan-connectivity-reconnect--watchdog"></a>
## Network lifecycle

At boot, probe an optional W5500 only when its SPI pads are not already claimed by X10A, ENV III,
the indicator or the recovery button. A missing controller releases its bus/driver resources.
Cable negotiation has a short deadline; DHCP has a separate lease budget. If Ethernet has a lease,
do not start WiFi or an open setup AP. Otherwise try configured WiFi, then the setup portal.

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
`cfg.smooth_sync = true` in `sntp_time.cpp` (`SNTP_SYNC_MODE_SMOOTH`: immediate step on large initial
offsets, smooth `adjtime()` slew on small drift). The configured server
string stays stable for lwIP's retained pointer; changing it reboots. Syslog is optional cleartext
UDP, with boot/crash replay and bounded diagnostic lines. Recovery decisions precede syslog
startup, so the boot record appends `cause`, `crash_boots`, `heap_restarts` and `nvs` to version,
ELF, reset reason and `safe_mode`; fields are only ever appended. `queue_dropped` counts queue
refusal, not confirmed collector loss; internal syslog diagnostics are filtered and delivery is
best effort.
Neither uptime nor the RAM log proves
that earlier boots did not occur.

<a id="ota-signing-partitions"></a>
## OTA and shared heap coordination

A boot-resident OTA worker owns feed checks, changelog, downloads and direct dev test uploads. Its
11,776-byte stack and control block are static and created before network services. Startup verifies
task-local lwIP state before accepting work. Requests notify it; they do
not allocate a new delivery task beside a fragmented TLS heap. Artifact identity is one completed
check generation plus channel, version and application SHA. Acceptance atomically captures that
lease; the worker rechecks the manifest and complete downloaded digest before signed-image
validation and boot selection. A local upload instead pins the complete signed binary's digest;
the saved `dev` channel grants this separate test mode, including equal/older versions. It uses
the same worker, signature/boot-selection path and health gate. The HTTP handler transfers an
ESP-IDF async request to that worker, which terminates the connection before releasing the request;
binary reception and RSA validation never occupy the HTTP task. Its receive budget is bounded from the first header,
as specified in [API.md](API.md#ota-operation-contract). [SECURITY.md](SECURITY.md) owns trust and
rollback conditions.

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
<a id="the-heap-watchdog-heap_guardcpp"></a>
## Recovery and observability

Crash capture separates the current reset/fault from any stored dump's task, ELF and backtrace.
The stored incident's age and relationship to this reset remain unknown, including a matching ELF.
Dump presence is checked live; a verified foreign-build dump is preserved and suppressed for this boot.
Boot capture never erases it automatically. Raw memory stays behind the manual download, while
HTTP/MQTT/syslog expose the bounded summary. Dismissal erases current evidence
before marking it dismissed; a failed erase cannot falsely report success. The distinct destructive
routes are `POST /diag/clear`, `POST /coredump/clear` and `POST /crash/dismiss`.

The boot guard runs after NVS initialization and its static lock, before config, network and OTA
startup. It classifies each boot once: a crash, a heap-watchdog restart (a software reset the
watchdog marked in `.noinit` RAM just before restarting) or a clean boot. A crash counts toward
crash-loop safe mode and carries the heap-restart count; a watchdog restart carries the crash
count; only a clean boot (any other non-crash reset: power cycle, any other software restart such as
a rebooting save, OTA install, Ethernet fallback or factory reset) clears both.
Four crash boots latch crash-loop safe mode: retain network/HTTP recovery if mandatory startup
succeeds and skip optional plant workers. Ten minutes of uptime clear the crash count; that timer
is never armed while safe mode is latched, because suppressed workers prove nothing. NVS init
errors never trigger an automatic partition erase; failed initialization disables WiFi-driver NVS
before driver startup. Heap recovery watches the largest internal block with separate
arming/recovery thresholds and a continuous hold before restart; one sample at or above the
recovery threshold ends the hold. NVS breadcrumbs bound repeated heap restarts and eventually latch
heap safe mode until the next clean boot; the watchdog holds its restart while a factory reset
erases, and an OTA in flight excuses a critical heap. Safe mode is best-effort recovery, not
proof that a leak elsewhere is resolved;
`safe_mode_cause` distinguishes heap from crash loop.

Heap statistics, source liveness and task stack minima are visible without a broker through
`/status`. Unstarted tasks report a null stack sample. Board memory trends run independently of a
successful X10A sweep; their sampling/persistence must not borrow plant availability. Recovery
button factory reset is destructive to configuration and history and requires explicit authorization.
While it holds the NVS write latch, every other restart (rebooting saves, Ethernet fallback, OTA
install and health gate, heap watchdog, WiFi rollback) refuses and logs once, and no OTA operation
starts; an OTA image already selected boots on the next reboot (no further OTA runs in that boot),
and the health gate keeps retrying its rollback restart. A held save reboot is not retried if the
reset fails. Each path checks the latch immediately before it restarts, not under the latch's lock.

<a id="web-ui-config-flow"></a>
## Configuration ownership

HTTP writers own the serialized service configuration; detection owns narrow link/model updates.
`config_save_link()` writes only the link blob and checks its revision, never the service blob.
Configuration is staged, validated and durably committed before live apply or reboot. On a
route-owned persistence failure, retain the previous valid state and return an explicit error.
X10A and HomeHub are separate durability domains: update X10A and HomeHub in separate requests.
No allocating live handoff may begin after durable commit unless it was staged beforehand.
A stored service blob this build cannot use (newer layout, damage, read error) is kept: automatic
writers skip their write and only an explicit save replaces it. A service save whose reconciled
detected link collides with its requested local pins is refused as stale before any write.

NVS layout, request validation, omission/deletion behavior and endpoint reboot effects are in
[API.md](API.md#configuration-and-persistence). Board reservations apply in both directions, whoever
claims a pin second. ENV III enablement additionally proves hardware; disabling a failed optional
source must never require it to work.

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
`heap_largest_internal_block()` is the common sampler. Stream large HTTP/MCP/discovery bodies;
size-check bounded JSON and TLS claims. Every allocating handler keeps the common exception boundary.

Never allocate while holding a raw semaphore. Stage outside the critical section and move/swap, or
use `daik::SemGuard` for unwind-safe ownership. MQTT/Syslog event-side errors use stable literal
pointers; materialize strings outside their status lock. A task catch cannot rescue a stranded mutex.

Received WiFi frames are heap allocations too: the driver copies each into a dynamic RX buffer that
lives until lwIP's consumer frees the pbuf. mDNS runs at priority 1 and queues every received
packet. A higher-priority task can delay processing and keep mDNS traffic in the heap.
`sdkconfig.defaults` bounds that backlog with the
minimum mDNS action queue and caps dynamic RX buffers at that queue length plus one full-size TCP
receive window; its comments carry the derivation, its limits and the measurement with the upstream
values.

Diagnosis bucket storage is 1,920 bytes for 23 completed hours and one pending hour. Completed-run
totals and outdoor sample counts use 32 bits; fifteen hourly clocks use 12-bit fields clamped at
3,600 seconds. This retains the 80-byte bucket while storing exclusive censoring causes and a
saturating 16-bit unsafe-runtime bound. Saturation blocks assessment. Pressure minima keep the
earliest dated tie. Stored records are read into the history owner's existing 4 KiB sector scratch.
Hours this boot already completed are described by their ring position and labels rather than copied,
and the rings are rebuilt in place around them (`checkup_journal_rebuild` in
`main/logic/checkup_persist.hpp`). These geometry figures do not replace the ESP32-S3 ELF's full
static-memory and call-path budgets.

Static assertions cap each DHW ring and snapshot at 416 bytes. `/status` allocates
the snapshot before the checkup mutex and copies it with verdict/cycling detail under that same
lock, without allocating there. Redaction or allocation failure omits optional detail.
No DHW window array is added to the shared `CheckupReport` or its callers' stacks.

<a id="the-stack-the-second-budget-and-how-it-was-measured"></a>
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

The HTTP task has 10,240 bytes with a reviewed 2,048-byte margin; its status serializer uses the
reviewed `-Os` compilation scope.
Reverting that scope requires addressing the measured stack demand, not assuming a helper split
reduces peak use. Every exercised task additionally requires at least 1 KiB runtime reserve in
requested hardware acceptance. Owner-only samples preserve boot minima across task recreation;
unstarted tasks stay null. MQTT transport sampling uses SDK-owned callbacks because synchronous
error callbacks may run on the application caller. These are checkpoint high-water samples,
not continuous traces.
ELF gates do not prove ISR nesting, external call paths beyond the allowances or real scheduling.
A matching-build decoded coredump remains the primary evidence after a fault.
