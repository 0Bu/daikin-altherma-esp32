# X10A Service-Port Protocol

Wire-level reference for the **X10A** service connector on Daikin Altherma heat pumps. This is the
transport the firmware speaks in [`hp_comm.cpp`](../main/hp_comm.cpp)
and frames in [`logic/crc.hpp`](../main/logic/crc.hpp); the register payloads it carries are
documented in [`REGISTERS.md`](REGISTERS.md).

Protocol `I` framing and the worked-example numbers come from protocol analysis, live bus captures,
and two independent implementations ([§8 Worked example](#8-worked-example)). Protocol `S` is
reconstructed from reference definitions and remains unverified on physical hardware.

---

## 1. Physical layer

| Property | Value |
|----------|-------|
| Signalling | UART, **9600 baud, 8 data bits, Even parity, 1 stop bit** (`9600 8E1`) |
| Logic level | 5 V TTL (idle high) |
| Wiring | `HP-TX → ESP-RX`, `ESP-TX → HP-RX`, common **GND** mandatory |
| Direction | Half-duplex request/response; the host is always the master, the unit only answers |
| Timing | Unit replies within a few ms; a full poll of one register is request + reply |

The link is point-to-point with one master (the ESP) and one in-flight transaction at a time. See
[WIRING.md](WIRING.md) for electrical and 3.3 V ↔ 5 V level-shifting details.

> **Poll only — the unit never pushes.** The unit answers *only* a host query; X10A has no
> unsolicited-push frame, so the firmware polls each register periodically. The only push in the
> product is the separate firmware → MQTT hop
> ([HA bridge](ARCHITECTURE.md#home-assistant-mqtt-bridge-mqtt_hacpp)).

---

## 2. Protocol variants: `I` and `S`

The connector exposes two closely related framings. A unit answers on exactly one of them, so the
firmware probes both at start-up (see [§7](#7-unit-detection)).

| Variant | Used by | Request framing | Reply payload starts at |
|---------|---------|-----------------|-------------------------|
| **`I`** ("indoor"/40-command) | Altherma indoor+outdoor, most modern units | `03 40 <reg> <cksum>` | byte 3 (after `40 <reg> <len>`) |
| **`S`** (short/split) | Some split & legacy units | `02 <reg> <cksum>` | byte 1 (after `<reg>`) |

The Altherma register catalog in [`REGISTERS.md`](REGISTERS.md) is the **`I`** variant. `S` uses the
same checksum and the same value-definition model but a shorter request header and fixed reply
lengths per register.

---

## 3. Frame format

### Checksum

Every frame — request and reply — ends in a one-byte checksum:

```
cksum = (~(sum of all preceding bytes)) & 0xFF          // 8-bit sum, then bitwise NOT
```

Equivalently, **the 8-bit sum of *all* bytes in a frame, including the checksum, is `0xFF`.** This
is the single validity test for a received frame. Implemented as `daik::crc()` in
[`logic/crc.hpp`](../main/logic/crc.hpp).

```
03 40 00 BC   → 03+40+00+BC = 0xFF ✓
04 40 50 01 6A → 04+40+50+01+6A = 0xFF ✓
```

### Request (Protocol `I`)

```
┌──────┬──────┬───────┬────────┐
│ 0x03 │ 0x40 │  reg  │ cksum  │      4 bytes
└──────┴──────┴───────┴────────┘
  LEN    op    page
```

- **`0x03`** — length: the count of bytes that follow (`40`, `reg`, `cksum`).
- **`0x40`** — the read opcode (all `I` queries use it).
- **`reg`** — the register/page to read (e.g. `0x20`, `0x60`; see [§5](#5-register-pages)). Some
  pages take a sub-index byte, giving a 5-byte request `04 40 <reg> <sub> <cksum>`. **Not implemented:
  `build_request` (`logic/crc.hpp`) emits only the 4-byte (`I`) / 3-byte (`S`) forms, and no shipped
  profile needs a sub-index.**
- **`cksum`** — as above.

### Request (Protocol `S`)

```
┌──────┬───────┬────────┐
│ 0x02 │  reg  │ cksum  │           3 bytes
└──────┴───────┴────────┘
```

### Reply (Protocol `I`)

```
┌──────┬───────┬───────┬───────────────────────┬────────┐
│ 0x40 │  reg  │  LEN  │  payload (LEN-2 bytes) │ cksum  │
└──────┴───────┴───────┴───────────────────────┴────────┘
  op     echo    len
```

- The reply echoes `40 <reg>`, then a **`LEN`** byte.
- The transport validates that echo after checksum verification. A CRC-valid `40 <other-reg>` frame
  is classified as `unexpected_reply`, never attached to the requested page. This identity rule is
  Protocol-I-only; no undocumented echo rule is inferred for Protocol S.
- A `LEN` that advertises a frame shorter than the four mandatory bytes, or longer than the bounded
  receive buffer, is `invalid_length`; bytes already received remain available in the raw frame.
- **`LEN` counts itself + the payload + the checksum.** So `payload_len = LEN − 2`, and the whole
  reply is `2 + LEN` bytes on the wire. The firmware reads 3 bytes, then reads `LEN + 2` total
  (`reply_len_dynamic()` = `buf[2] + 2` in [`logic/crc.hpp`](../main/logic/crc.hpp)).
- The **value payload** starts at byte offset **3** and is what the register/value definitions
  index into (`payload_offset(I) = 3`).

### Reply (Protocol `S`)

```
┌──────┬───────────────────────┬────────┐
│  reg │  payload (fixed len)  │ cksum  │
└──────┴───────────────────────┴────────┘
  echo
```

- Protocol `S` replies begin with byte 0 matching the requested page according to the reverse-engineered specification, followed by the value payload and a checksum byte (`0xFF - sum`). Because Protocol S behavior is unverified on physical hardware, `hp_reply_classify` does not enforce a page-echo match for Protocol S (unlike Protocol I where `40 <reg>` is verified).
- Unlike Protocol `I`, Protocol `S` has **no length byte** — wire length is fixed per register (`reply_len()` in [`logic/crc.hpp`](../main/logic/crc.hpp)). Known fixed lengths: register `0x50` → 6 bytes, `0x56` → 4 bytes, others (`0x51`–`0x55`, etc.) → 18 bytes.
- The **value payload** starts at byte offset **1** (immediately after `<reg>`, `payload_offset(S) = 1`).

### Frame receiver, TX echo suppression & resynchronization (`HpFrameReceiver`)

Bidirectional auto-direction transceivers (e.g. TXS0108E) or wiring faults can reflect transmitted
request bytes onto RX and cause false triggering; a passive resistor divider (e.g. 10 kΩ / 20 kΩ)
on **HP-TX → ESP-RX** is recommended instead (see [WIRING.md](WIRING.md#voltage-and-wiring)). Line
noise or framing slips can also inject leading bytes.

`HpFrameReceiver` ([`logic/crc.hpp`](../main/logic/crc.hpp)) parses the byte stream:
1. **TX-echo suppression**: On both `I` and `S`, incoming bytes matching the transmitted request
   prefix are dropped byte-by-byte rather than treated as an invalid reply.
2. **Preamble resynchronization (Protocol `I` only)**: While the buffer is empty (`len == 0`), bytes
   other than `0x40` or `0x15` are dropped. If `0x15` is followed by anything except `0xEA`, the
   receiver discards the false NAK prefix and keeps the next byte if it starts a frame.
   Once 3 bytes are buffered, an out-of-range dynamic
   length (`< 4` or `> buflen`) matching `40 <req_reg> <!= 0x40>` sets `invalid_length`; other bad
   3-byte prefixes call `hp_resync_buffer` to advance to the next `0x40`/`0x15` preamble. Protocol
   `S` uses fixed-length frames without preamble resynchronization.
3. **NAK handling**: `15 EA` error replies terminate reception immediately on both protocols without
   waiting for a full-frame timeout.

---

## 4. Error / negative reply

When the unit does not understand a request (unsupported register, wrong protocol variant, unit
busy) it answers with a two-byte NAK on **both** variants:

```
15 EA          // 0x15 + 0xEA = 0xFF ✓
```

`is_error_reply()` matches `buf[0]==0x15 && buf[1]==0xEA`. Treat it as "this register is not
available on this unit" and move on — it is normal during detection and for registers a given model
does not populate. (Certain models or absent expansion boards simply do not answer unpopulated pages
at all, resulting in a bus timeout rather than a NAK; neither counts as a transport error, though
profile-discriminating Protocol I `NoReply` timeouts require a confirming sweep when they would
change the profile — see [ARCHITECTURE.md](ARCHITECTURE.md#detection).) One bad register must never stall the poll cycle.

Local UART failures are separate from device silence or malformed frames. The transport checks
RX flushing, request transmission, TX completion and both read paths; an SDK error returns
`DriverError` with its stage and numeric result in `/diag`, without resending the request.
Detection treats it as incomplete transport, and a manual query reports `no_link` (HTTP 503).
The poller's `timeout_err` counter counts only bus timeouts (`NoReply` and `ShortReply`), not
`DriverError`, `BadCrc`, `Rejected`, `UnexpectedReply`, or `InvalidLength`, during both regular
polling and failed auto-detection passes (a failed detection pass with `BadCrc` replies increments
`crc_err` instead of `timeout_err`, and `Rejected` or local UART failures increment neither); each
failed register read records `reg 0xXX <kind>` in `last_error`.

---

## 5. Register pages

A register (a.k.a. page or `DataId`) is a small integer selecting a block of related values. One
request returns the whole block; individual values are then sliced out of the reply payload by
`(offset, size)` and decoded by their converter (see [`REGISTERS.md`](REGISTERS.md)).

The Altherma `I` set:

| Page | Contents |
|------|----------|
| `0x00` | Outdoor unit identity — sensor/compressor/fan/valve counts, MPU id, capacity, refrigerant type |
| `0x10` | Outdoor operation state — operation mode, control/protection flags, error, target evap/cond temp |
| `0x11` | Outdoor EEPROM / model-identification digits |
| `0x20` | Outdoor thermistors + high/low refrigerant pressure |
| `0x21` | Inverter currents, fin temperature, compressor-outlet temperature |
| `0x30` | Actuators — INV frequency, fan steps, expansion-valve pulses, valve/heater flags |
| `0xA0` | Outdoor auxiliary sensors/flags + hydronic-side temperatures |
| `0xA1` | Water heat-exchanger in/out temps, unit-type setting flags, target discharge/port temps |
| `0x60` | Indoor/hydronic unit — op mode, setpoints (DHW, leaving water), I/O flags, capacity, sw id |
| `0x61` | Indoor/hydronic thermistors — R1T…R6T leaving/inlet water, DHW tank, ambient |
| `0x62` | Indoor/hydronic state 2 — setpoints, RT, flow (l/min), water pressure, pump signal, power limits |
| `0x63` | Indoor EEPROM digits + CT current sensors (L1/L2/L3), BUH output capacity |
| `0x64` | Hybrid — hybrid op mode, boiler demand/targets, mixed-water temp, delta-T targets |
| `0x65` | Hydro-split / bizone-kit mixed leaving-water temp + mix-valve position |

`0x60`–`0x65` are the hydronic (water-side) pages most relevant to a heating installation; `0x00`–
`0x30` are the refrigerant/outdoor side. Not every model populates every page — probe and skip on
`15 EA`.

The Protocol `S` set:

| Page | Contents |
|------|----------|
| `0x50` | Refrigerant pressure sensors (high pressure / low pressure) |
| `0x53` | Actuators & outputs — expansion valve, fan speeds, compressor frequency, heaters, valves |
| `0x54` | Temperatures — indoor/outdoor suction, heat exchanger, discharge pipe, fin temp, setpoint |
| `0x55` | Operation mode & fault diagnostics — operation mode, error/warning/caution codes |
| `0x56` | Reserved / unverified (length 4) |

---

## 6. Multi-unit addressing

Pages `0x60`+ begin with a **"Data Enable/Disable"** flag and an **"Indoor Unit Address"** byte, so
a system with several indoor/hydronic units returns one block per unit. For a single Altherma the
first (address 0) block is the one to read; the enable flag tells you whether the block is valid.

---

## 7. Unit detection

At start-up the framing is unknown. On X10A, Altherma units answer only `I` (modern units) or `S`
(older units / Rotex); `@`/`M` are unimplemented. `hp_detect_run()` (`hp_detect.cpp`) sweeps up to
four safe `(rx, tx)` pairs (saved, swapped saved, Kconfig default, swapped Kconfig default) and
tests cached framing before the alternative (`enum Protocol { I, S }` in `logic/crc.hpp`), probing
`0x00` for `I` and `0x50` for `S` (300 ms query timeout). For Altherma the winning framing is `I`,
confirmed by a valid `0x00` reply.

A representative probe/response pair (Protocol `I`, reading identity page `0x00`):

```
→ 03 40 00 BC                                        request page 0x00
← 40 00 0C 0B 02 00 01 03 02 02 04 40 07 53          reply: LEN=0x0C, 10 payload bytes
```

`0x0C = 12 = LEN(1) + payload(10) + cksum(1)`; payload `0B 02 00 01 03 02 02 04 40 07` = the counts
in page `0x00` (sensor qty, compressor qty, …). This descriptor is **variable-length**: this 10-byte
reply ends at offset 9 (Connected-IU Qty) and does **not** carry the O/U capacity byte at offset 12 —
a larger unit returns a longer reply that does. So the O/U capacity is not always available here.

### Model fingerprint

Once the protocol is known, the firmware probes all protocol pages (up to `DETECT_PAGE_TRIES = 3`
attempts per page on timeouts, stopping immediately on `15 EA`), reads the O/U capacity from page
`0x00` offset 12, and reads the O/U EEPROM digits from page `0x11`. Answering pages plus capacity
narrow the embedded profiles (`main/logic/detect.hpp`) — a coarse signal that usually yields a small
candidate set rather than a single model; EEPROM digits are displayed raw (no digit→name table
exists). See [Detection](ARCHITECTURE.md#detection).

---

## 8. Worked example

A real captured exchange, decoded with the register/converter model in
[`REGISTERS.md`](REGISTERS.md). The unit was running in **Heating**.

**Page `0x20` (outdoor thermistors)** — `conv 105` = signed 16-bit little-endian × 0.1 → °C:

```
→ 03 40 20 9C
← 40 20 17 6D 00 4D 00 A5 00 10 02 23 02 A5 FE 67 00 …   LEN=0x17=23, payload=21 bytes
```

| Offset | Bytes (LE) | Raw | ×0.1 | Value |
|-------:|:-----------|----:|-----:|-------|
| 0 | `6D 00` | 0x006D = 109 | **10.9 °C** | Outdoor air temp. |
| 2 | `4D 00` | 0x004D = 77 | **7.7 °C** | O/U heat-exchanger temp. |
| 4 | `A5 00` | 0x00A5 = 165 | **16.5 °C** | Discharge pipe temp. |
| 6 | `10 02` | 0x0210 = 528 | **52.8 °C** | Suction/2nd sensor |

**Page `0x10` (operation state):**

```
← 40 10 12 01 80 00 00 00 00 63 00 B9 01 …             LEN=0x12=18
```

- offset 0 = `01` → `conv 217` operation mode value 1 = **Heating**.
- offset 1 = `0x80` → `conv 307` = bit 7 → **Thermostat ON**.
- offset 8..9 = `B9 01` → `conv 114` = 0x01B9 = 441 × 0.1 = **44.1 °C** target condenser temp.

Every value is self-consistent and every captured frame satisfies the checksum rule, end to end.

---

## 9. Implementation checklist

1. UART at `9600 8E1` on two GPIOs; common ground.
2. Build request `03 40 <reg> <cksum>` (`I`) or `02 <reg> <cksum>` (`S`).
3. Read 3 bytes → for `I`, total reply = `buf[2] + 2`; read the rest.
4. Verify `sum(frame) & 0xFF == 0xFF`; on `15 EA` mark the register unavailable.
5. Slice each value by `(offset, size)` from the payload (offset 3 for `I`, 1 for `S`) and decode
   by its converter id — see [`REGISTERS.md`](REGISTERS.md).
6. Never let one failed register abort the cycle; keep a per-register error count.
