# HTTP and configuration reference

Base URL: `http://daikin-altherma-esp32.local` or the device's current IP. This is an unauthenticated,
unencrypted **trusted-LAN** API. [SECURITY.md](SECURITY.md) defines Host/Origin restrictions and
privacy; [ARCHITECTURE.md](ARCHITECTURE.md) describes ownership. HTTP implementation lives in
`main/http_*.cpp`; JSON field emission is in `main/http_status.cpp`.

## Surface and errors

The trusted-LAN route count of 35 includes assets, aliases (excluding query variants such as
`/models?active=1`) and the catch-all. The open setup AP serves only provisioning (`/`,
`/index.html`, `/favicon.ico`, `/set_wifi` and captive GET fallback): withheld GETs serve setup,
withheld POSTs return 404, and `/scan`, live data, non-WiFi configuration, OTA and MCP stay
disabled.

Body-bearing POSTs require `Content-Type: application/json` (except `application/octet-stream` on
`/ota/upload`); mismatched or missing types return `415 Unsupported Media Type` (`POST` routes
without bodies take no payload).
JSON bodies are reassembled to the route's fixed capacity with room for a terminator; empty,
oversized, truncated or stalled bodies are rejected.
Configuration JSON requires one object and at most 16 container levels; scalars, arrays, raw or
decoded NUL and trailing non-whitespace fail before any setting is applied.
Request bodies use `Content-Length` (`Transfer-Encoding` is unsupported and closes the connection);
supplied fields must match their JSON type, and integers must be finite whole numbers. Missing
fields retain the route's documented meaning.

Incoming socket reads normally share one 30-second monotonic budget across headers, body and SDK
purge; an admitted OTA upload gets 300 seconds from first header (not extended by progress). A
blocking receive can add its five-second timeout; successful settlement resets the budget for
keep-alive. Unread-body cleanup reads for up to 2 seconds and checks an 8 KiB cap after each
128-byte read (up to 8 KiB + 128 bytes plus any active socket timeout) before closing.

Validation errors generally return `400 {"ok":false,"error":"…"}` (selected routes add a `code`),
unsupported media types `415`, conflicts/proof requirements `409`, failed hardware evidence `422`,
route persistence failures `500`, and OOM/busy/unavailable service `503`. Inspect `ok`, `saved` and
`reboot` where returned.

Status, values, history, WiFi scans, diagnostic text and MCP results stream bounded chunks (pre-emission
OOM returns 503; mid-stream failure closes without a replacement response; values and dwell metadata
stage before emission). Valid UTF-8 is preserved; invalid bytes map to U+FFFD in JSON without
changing configuration. Clients must reject truncated JSON.

While an OTA operation owns the worker (`ota_busy()`), every `POST` (including `/ota/update` and
`/ota/upload`) returns `503`; during an active OTA download (`ota_download_active()`) or below a
6,144-byte contiguous internal block, the common guard refuses every non-OTA route (including assets,
both `/models` and `/diag` forms, and MCP) with `503`.

## Assets

| GET route | Result |
|---|---|
| `/`, `/index.html` | Embedded gzip device UI; setup page on the provisioning surface |
| `/favicon.ico` | Embedded setup/dashboard icon |
| `/heat-pump-icon.png` | Dashboard app icon; LAN only |
| `/locale.js?lang=<code>[&v=<tag>]` | Device-local non-English pack (`de` or one of four cognate packs) with app-image ETag and optional immutable cache tag; LAN only |
| `/mcp` | Embedded MCP setup page (no API/external requests); `Accept: text/event-stream` receives `405`; see [MCP.md](MCP.md) |

Supported `UI_LANGS` codes are `en`, `de`, `es`, `fr`, `it`, `pl`, `cs`, `uk`, `zh`, `ja`, `nb`,
`sv`, `fi` (13 codes). English is embedded in the startup page; `/locale.js` serves only the 12
non-English catalogs (`de` plain gzipped, plus cognate packs `es/fr/it`, `pl/cs/uk`, `nb/sv/fi`,
`zh/ja`), returning `400` if `lang` is missing and `404` for unsupported codes including `en`.
Matching `v=<tag>` enables `private, max-age=31536000, immutable` caching alongside the per-code
`ETag`; missing/mismatched tags use `no-cache`. Catalog labels and API prose remain English. The
browser UI polls; there is no `/events` or WebSocket route.

## GET /status

A snapshot of device configuration and source evidence. `status_schema_version:2` identifies the
current schema. A missing version identifies legacy schema 1. Optional measurements are null when unknown;
unset identifying strings remain empty. Independent source snapshots do not imply simultaneous
physical measurement. `?redact=1` applies the [report redaction contract](SECURITY.md#report-redaction-contract).

### Migrating API clients to status schema 2

Schema 2 omits `heating_curve`, `reference_temperature`, `weather_forecast`, `history.room_rows`,
`sys.stack_min_free_bytes.weather`, `diagnostics`, `health`, `refrigerant_service`, `working_figure`,
and `gas_comparison`. Remove clients' calls to `/set_ref_temp`, `/set_weather`, `/set_diagnostics`,
and `/set_gas_comparison`, and requests for `/history` with `source=room`.
See [MQTT migrations](MQTT.md#migrations) for topic and discovery cleanup.

### Device, links and configuration

| Object | Fields | Meaning |
|---|---|---|
| Root | `status_schema_version`, `version`, `platform`, `uptime_s`, `boot_id`, `app_elf_sha256`, `pins_avail` | Running build, uptime, 16-hex-digit per-boot token and X10A-eligible GPIOs (`status.pins_avail`; ENV III I2C candidates live on `status.env3.pins_avail`). The 9-char ELF hash prefix aids symbol lookup and does not verify full flash. |
| `board` | `led_gpio`, `led_type`, `led_inverted`, `btn_gpio`, `btn_active_low`, `user_set`, `preset_id`, `preset_name`, `vendor`, `pins_local`, `presets` | Persisted hardware identity and local-I/O candidates, excluding current X10A claims. A preset fills fields; submission saves them. |
| `board.config_revision` | Unsigned 32-bit integer | RAM-only configuration revision for draft validation. Pair with `boot_id`. |
| `board.presets[]` | `id`, `name`, `vendor`, `led_gpio`, `led_type`, `led_inverted`, `btn_gpio`, `btn_active_low`, `i2c_pins` | Supported hardware presets. A selected identity stays listed even if its factory pins are unavailable; other presets whose pins are claimed (including Ethernet) are withheld. |
| `wifi` | `ssid`, `ip`, `rssi`, `connected`, `running`, `bssid`, `mac`, `std`, `rolled_back` | `running` means the Wi-Fi station has started, including while it retries a connection. `connected` requires a link with an IPv4 address. A saved SSID can remain visible while the station is stopped. BSSID/PHY standard are null offline. `rolled_back` is sticky until the next WiFi save. |
| `net` | `kind`, `ip`, `eth` | Active transport (`none`, `wifi`, `eth`) and address, independent of X10A/HomeHub. |
| `net.eth` | `supported`, `present`, `link`, `lease`, `ip`, `mac`, `speed_mbps`, `full_duplex`, `pins{ sclk,cs,miso,mosi }` | Build support, detected controller, cable and DHCP are distinct; speed/duplex are null without link. |
| `mqtt` | `configured`, `connected`, `tls`, `has_creds`, `broker`, `base`, `base_custom`, `error`, `retirement_evidence` | Effective base vs explicit custom choice. `has_creds` reports stored presence without credentials. Retirement mask is defined below. |
| `syslog` | `configured`, `resolved`, `reachable`, `queue_dropped`, `host`, `port`, `error` | Saved target, DNS resolution, and non-blocking TCP connect reachability on the configured port (held for 60 s; no ARP/ICMP ping). Queue drops do not prove collector retention or UDP delivery. |
| `ntp` | `server`, `synced`, `reachable`, `error` (optional), `time` | Configured server; `synced` stays false until first plausible SNTP reply (`time` null until synced, then RFC 3339 UTC). Periodic UDP-123 reachability sets `reachable` and `error` without revoking `synced`. |
| `ota` | `channel`, `busy`, `state` | Saved `release`/`dev` feed choice (independent of running version), worker busy flag and state (`idle`, `checking`, `updating`, `done`, `error`). |
| `ui` | `lang` | `auto` or a supported locale; manual override applies to all clients. |
| `hp` | `proto`, `rx`, `tx`, `connected`, `last_ok_s`, `registers`, `values`, `crc_err`, `timeout_err` | X10A transport and poll counters. `last_ok_s` is age of last answered sweep (`-1` before first); at the offline grace threshold (`15 s`), `connected` becomes `false` and `values` `0`. |
| `profile` | `id` | This boot's selected profile; never a durable model lock. |
| `detect` | `proto`, `rx`, `tx`, `valid`, `capacity_kw`, `capacity_kw_iu`, `ou_eeprom`, `candidates`, `families`, `ambiguous`, `model{ name,family,marketing }` or null | Fingerprint and candidates. Ambiguity leaves unestablished model fields null (separate from `profile.id`); outdoor and indoor capacities stay separate and null without evidence. |
| `modbus` | `enabled`, `connected`, `discovering`, `searched`, `profile`, `profile_basis`, `host`, `port`, `unit_id`, `rx`, `fails`, `values`, `task_stack_min_free_bytes`, `plant_gate_known`, `plant_gate_active`, `heating_mode_known`, `heating_mode_active`, optional `comp_starts{observed,continuity_ok,session,last_24h,gaps_session,gaps_24h,observed_s_24h,cadence_s}`, optional `error`, `error_code`, `error_detail`, `error_register` | Independent read-only Modbus. Empty host disables it; manual discovery is request-local (`discovering` stays false). `task_stack_min_free_bytes` reports the same `StackWatch::Modbus` sample as `sys.stack_min_free_bytes.modbus`. Gate and mode require fresh replies. `comp_starts` (omitted when `enabled` is `false`) counts observed FC04 Input `31` `0 -> 1` edges across the configured target lifecycle (surviving TCP reconnects, soft resets via `.noinit`, and OTA/power cycles via the upper-flash `history` journal under its 8 MiB partition + SNTP prerequisites, booking each reboot as a continuity gap; live/`.noinit` state resets on disabling Modbus or target change and flash erases on factory reset) and `24` 1-hour buckets (`<= 86400` s; `<= 15 s` continuity bound, `5` s nominal poll cadence) without synthesizing boot, gap, or reconnect starts. |
| `sys` | `free_heap`, `min_free_heap`, `max_alloc`, `heap_restarts`, `mqtt_skipped`, `mqtt_quiesced`, `poll_skipped`, `reset_reason`, optional `config_unreadable:true`, `safe_mode`, `safe_mode_cause`, `stack_min_free_bytes` | Heap bytes (`max_alloc`: largest contiguous internal block), cycle loss, reset/recovery and kept unreadable settings (flag survives redaction). |
| `sys.stack_min_free_bytes` | `httpd`, `poll`, `mqtt`, `modbus`, `ota`, `syslog`, `env3`, `led`, `button`, `wifi_watchdog`, `eth_fallback`, `captive_dns`, `ota_health`, `http_deadline`, `main`, `sdk_mqtt` | Boot-local sampled minimum free stack bytes; null until sampled (survives task recreation). `sdk_mqtt` samples transport-task callbacks only. |
| `last_crash` | null or `{reason,reason_code,fault,coredump[,task,pc,backtrace,corrupted,elf_sha256]}` | Current boot reset/fault plus any stored dump summary (unknown incident age/relationship even with matching ELF; foreign dumps preserved but suppressed). Dismissal keeps `sys.reset_reason`. |

`mqtt.retirement_evidence` is a maintainer bit mask (zero without MQTT; journal bits stay zero
before journal service, while discovery ownership can set `0x100` earlier): `0x001`/`0x080` mark
a nonempty matching predecessor loaded this boot vs durable current-target metadata; `0x002` missing
bootstrap, `0x004` foreign base/board, `0x100` operator migration boundary, `0x040` pending
retirement, and error bits `0x008` (load), `0x010` (incompatible/unknown profile) and `0x020` (save,
cleared on recovery). See [MQTT migrations](MQTT.md#migrations).

### Optional inputs

`env3` fields: `type`, `supported`, `enabled`, `sda`, `scl`, `connected`, `fresh`, `age_s`,
`temperature_c`, `humidity_pct`, `pressure_hpa`, `error`, `samples`, `errors`, `pins_avail`,
`presets` (array of `{name,sda,scl}` candidates).
Support requires an M5Stack board preset; readings are null unless fresh. `status.env3.pins_avail`
lists I2C candidate GPIOs (distinct from X10A `status.pins_avail`), reserving live X10A pins and
offered before a board change; `/set_board` validates the full snapshot including LED/button claims.

### History and trend rings

`history` fields: `epoch`, `dt`, `persist`, `dwell_persist`, `rows[{id,label}]`, `modbus_rows[{id,label}]`,
`env3_rows[{id,label}]`. Trend ids name concepts; labels follow active source/profile, and
unsupported rows are omitted. RAM adoption verdicts are `accept`, `power_cycle`, `wrong_catalog`,
`bad_crc`, `wrong_version`, `no_record`, `safe_mode`, `not_committed`, `stale_commit` (unmeasurable
age, vs gaps for stalled rasters); they do not report flash restoration. Dwell v4 books restart
blind time itself (`accept` possible beside trend refusals), and Modbus/ENV III rings can retire
independently of X10A.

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

Modbus rows contain `label`, `value`, `unit`, `off`, with applicable `space` (`"discrete"`, `"holding"`, or `"input"`, omitted when unresolved), `binary`, `enum`, `profile`, `concept`,
`history`, `flow_scale_unverified`. Numeric, flag and enum `value` fields are JSON numbers or null; text values are strings or
null. `off` belongs to the selected catalog; native rows include `profile:"altherma4"` and do not
borrow HomeHub enum meanings. Offset 49 emits `"flow_scale_unverified":true` when `/100` scaling is
not affirmatively verified for that snapshot (`Altherma4`, `Auto/Probing`, or `Fallback`); the UI
treats unverified Input 49 provisionally (pill and 24-hour chart caveat only; withheld from
hydraulic animation, ΔT, and thermal power). Native quiet-policy selection
proves no active quiet state/history.
The full-cache limit is 672 seconds and individual reply-age limit seven seconds; these transport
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
Clients must enforce the 4 KiB decoded payload / 288-sample raster bounds, validate `row`, `source`,
`boot_id` and `epoch` against `/status` (rejecting superseded or clock-contradictory replies), and
keep paired X10A/Modbus series aligned by monotonic bucket, wall-clock slot or relative tail without
assuming simultaneous sampling ([DESIGN.md](DESIGN.md)).
`v` does not record an unknown compressor state: a sweep dropped after a stop leaves a gap, whereas
another outdoor sample without a readable speed stays numeric without proving the page was current.
Catalog ids and source eligibility are in `main/logic/history.hpp` and
`homehub_map.hpp`.

## Catalog, probes and evidence

| Route | Input/result and side effects |
|---|---|
| `GET /models` | Static catalog metadata and legacy pin hint. No model picker; RX/TX candidates come from `/status.pins_avail`. |
| `GET /models?active=1` | `{profile,definition,fallback,values}` with exact queryable labels and reg/offset/size/conv tuples. Dynamic no-store; `auto`/unknown uses generic with `fallback:true`. |
| `POST /hp/query` | `{reg,offset,size[,conv]}` schedules a bounded read through the UART owner; persists nothing. See below. |
| `GET /scan` | `{networks:[{ssid,rssi}]}`; trusted-LAN diagnostic, not used by the typed-SSID setup portal. |
| `GET /diag?verbose=0\|1[&redact=1]` | RAM diagnostic text; redaction at source. It cannot establish earlier boots. |
| `POST /diag/clear` | Erases the RAM diagnostic ring. |
| `GET /coredump` | Raw octet-stream current-build dump; 404 if absent or only proven-foreign residue. Private memory; decode against matching ELF. |
| `POST /coredump/clear` | Erases only the dump; keeps the reset/crash record. |
| `POST /crash/dismiss` | Erases dump and dismisses this boot's cached crash report; MQTT summary clears on the next heartbeat. A current-dump erase failure is 500 and does not dismiss. |
| `POST /detect` | Invalidates RAM fingerprint/profile, re-runs detection on the next poll cycle, and restarts state durations (`dwell_reset()`) and X10A trend lineage (`history_reset()`); no reboot. |
| `POST /discover_homehub` | Bounded `_http._tcp` browse; `{ok:true,host}` on hit, 404 on a clean miss, or 503 with structured `code` (`homehub_unresolved`, `homehub_search_incomplete`, `homehub_discovery_unavailable`) plus `error` if mDNS querying fails, a matching IPv4 cannot be resolved, or the result limit leaves the search incomplete. No persistence/task reconfiguration until a separate Save. |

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
X10A link has its separate atomic `link` blob and revision-checked detection writer that writes only
`link` (never migrating or overwriting `cfg` during a concurrent service save).

| NVS item | Purpose |
|---|---|
| `cfg` | Credentials and WiFi backup/rollback flags; MQTT/base, syslog, NTP, board identity, OTA channel, language, HomeHub/discovery latch, ENV III (keeping retired v15/v19–v21 slots zeroed for v21 wire compatibility) |
| `link` | Complete RX/TX/protocol/observation-identity cache; failed write preserves the previous complete entry. A rejected entry is reported in `/diag`. Written by detection (cached pair, build default, their swaps), `/set_hp`, and as a best-effort maintenance rewrite after a committed `cfg` service-blob save (a maintenance failure is logged without failing the service save; an X10A save requires its `link` write) |
| Legacy per-key credentials/services, `rx_pin`, `tx_pin`, `proto`, `board_set` | Read-only fallback inputs on devices upgraded from the per-key era; never written, removed only by a factory reset |
| `boot_fails`, `heap_rst` | Independent crash-loop and bounded heap-restart counters; which boot or uptime clears which is in [ARCHITECTURE.md](ARCHITECTURE.md#boot-loop-safe-mode-config-recovery) |
| Namespace `mqtt_retire` (`provenance`) | Retired legacy MQTT discovery provenance record (`main/mqtt_retirement_store.cpp`); cleared by a factory reset |

The service layout remains v21 so upgrades and rollbacks preserve WiFi/MQTT/HomeHub/board settings.
Retired room-input, forecast, v9 actuation, v14 controller-mode, and v19–v21 plant-diagnostics slots
keep their positions as empty/zero defaults on the next service save (and any legacy `gas` key is
ignored on boot and erased on factory reset). Pre-v18 HomeHub configs migrate as searched. See
`logic/config_store.hpp` for exact byte/version layouts.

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
| `/set_wifi` | `{ssid,pass}` | SSID 1–32 bytes; password empty for open or 8–63 bytes. Persist and reboot: changing an already configured network arms the rollback backup; saving while a rollback is still pending preserves that backup (or clears it when matching the backup), whereas re-saving already confirmed, unchanged credentials reboots to retry without arming rollback. |
| `/set_mqtt` | `{broker,user,pass,clear_creds[,base]}` | Validate base and TLS policy; DNS/TCP/MQTT CONNECT/auth preflight up to about 11 s (including up to ~3 s waiting for a live MQTT transport to quiesce; returns 503 without saving if live MQTT stays active), then save/reboot. Empty broker disables without probe; unchanged settings do not probe/reboot. |
| `/set_syslog` | `{host,port}` | Validate port, preflight DNS + TCP connect on non-empty target (no ping), save/reboot; empty host disables without probe. Unchanged returns `reboot:false`. |
| `/set_ntp` | `{server}` | Preflight DNS + NTP UDP-123 request/reply on non-empty server, save/reboot; empty resets to compile-time default without probe. Unchanged returns `reboot:false`. |
| `/set_ota` | `{channel:"release"\|"dev"}` | Persist, next check uses new channel; no reboot. Unknown choice rejected. |
| `/set_lang` | `{lang:"auto"\|<locale-code>}` | Persist and apply through next UI poll; no reboot. Unknown choice rejected. |

Empty MQTT username+password keeps stored credentials; `clear_creds:true` explicitly clears them,
and non-empty credentials win over that flag. Bare `host:8883` defaults to verified `mqtts://`
(canonicalized to `mqtts://host:8883` on save; explicit `mqtt://host:8883` stays plaintext).
Credentials require verified `mqtts://` or `wss://`; TLS preflight requires 56 KiB free internal
heap and a 24 KiB largest internal block (plaintext: 12 KiB), and insufficient preflight heap is
retryable 503 without a save. If the bridge cannot send retained `offline` to
the current broker before the pause deadline, HTTP 503 carries the code `mqtt_offline_refused`.
Omitting the base keeps it. An empty base restores the default.
Base validation has stable machine errors and runs before network work. Renaming creates a new HA
identity/metrics lineage; the old base's retained topics are not automatically erased because
another device may share them. See [MQTT.md](MQTT.md).

WiFi rollback requires sustained auth refusal (~60 s) or the 180-second missing-SSID/DHCP window.
Successful lease clears the backup; failed rollback persistence opens recovery rather than looping.

### X10A, HomeHub and board hardware

`POST /set_hp` accepts optional `profile`, `rx`, `tx`, `mb_host`, `mb_port`, `mb_unit_id`. Omitted keys
keep their value. Mixing an X10A key with a HomeHub key is 400 before any side effect:
**update X10A and HomeHub in separate requests**. RX/TX persist; a concrete profile is session-only;
the UI sends `auto`. Only those six keys are read (unknown keys are ignored); a request with none
of the six recognized keys (such as `{}` or unknown keys only) returns `200 {"ok":true}` without
saving `cfg`/`link` or bumping the configuration revision (preserving a newer stored schema after
downgrade). Changing `rx` or `tx` clears the cached detection fingerprint (`fp_valid`, `fp_pages`,
`fp_kw_tenths`, `fp_iu_kw_tenths`, `fp_eeprom`), reverts an omitted detected `profile` to `"auto"`,
skips the prior-protocol fast path, and resets X10A dwell/history state. Protocol is
auto-detected and cadence is fixed at 1 s.
The X10A writer revalidates a parsed patch against the current revision. Three failed race attempts
return 409 without saving; revalidation can return 400. A service save reconciles newer detection-owned
fields so it cannot roll them back.

HomeHub port is 1–65535, unit 1–247, host at most 512 bytes. Saving a non-empty changed or
disconnected host/port preflights DNS/mDNS + TCP connect before persisting; empty host durably
disables polling, automatic discovery, and sockets without probing. Replacement
state is staged before commit; live socket ownership remains with its task. X10A remains
independent.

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

## OTA operation contract

Agent-run writes follow [MAINTENANCE.md](MAINTENANCE.md#local-dev-ota-tests) for an explicitly
requested local dev test or its ordinary [role-pinned promotion](MAINTENANCE.md#role-pinned-ota).
The routes below document the firmware/client contract; endpoint discovery grants no write authority.

| Route | Contract |
|---|---|
| `GET /ota/check` | Claims an async check; returns `{ok:true,generation}`. Busy/unavailable is 503. Optional `ms` query param (`browser_epoch_ms`) is ignored and provides no install/date authority. |
| `GET /ota/status[?redact=1]` | Allocation-free compact progress snapshot; fields below. Redaction hides effective feed URLs while keeping unset strings empty. |
| `GET /ota/changelog?after=<generation>` | One-shot UTF-8 text for a completed offer; 204 no usable notes, 409 consumed/expired/replaced offer, 400 invalid generation. Notes are presentation only. |
| `POST /ota/update?after=<generation>&channel=<release\|dev>&version=<version>&sha256=<64-lowercase-hex>[&downgrade=1]` | Accepts only the exact completed offer under its mutex; returns immediate successor generation. Missing query keys, query overflow or invalid `after` are 400; invalid artifact identity, busy/replaced/unavailable offer are 503. |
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

`POST /mcp` implements stateless `initialize`, `ping`, `tools/list`, `tools/call` with `get_status`,
`get_hp_values` and read-only `get_ota_info`. Snapshot results use the status/values serializers with
bounded JSON-RPC framing; OTA discovery describes the separate HTTP upload without executing it.
Notifications return 202; no SSE, session or write tool. Protocol and client setup: [MCP.md](MCP.md).
