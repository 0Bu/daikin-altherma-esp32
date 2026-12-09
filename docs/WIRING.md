# X10A wiring

Switch the heat pump **off at the breaker** before connecting or changing the cable. Identify the
header and its pin numbering from the unit's service documentation. Cable colours alone do not
establish pin identity.

## Voltage and wiring

X10A uses **5 V TTL**; ESP32 GPIOs are 3.3 V and are not officially 5 V tolerant. Protect the
**HP-TX → ESP32-RX** input with a suitable divider, for example 10 kΩ from HP-TX to ESP32-RX and
20 kΩ from ESP32-RX to common ground. An auto-direction shifter such as TXS0108E can prevent UART
communication; do not use it as a substitute for a suitable UART input-level circuit.

The ESP32's 3.3 V TX signal is accepted by the documented X10A TTL RX path. **Common ground is
mandatory**, including when USB powers the board.

Prefer **USB power** and leave X10A pin 1 insulated and disconnected. Daikin rates X10A at
**5 V / 50 mA** in the [EKPCCAB installation manual](https://www.daikin.co.uk/content/dam/document-library/installation-manuals/ctrl/EKPCCAB4_4PW74106-1E_2018_06_Installation%20manual.pdf).
An ESP32 exceeds this rating; powering it from X10A is outside that specification.

![X10A header: pin 1 (+5 V) at the right and pin 5 (GND) at the left; signal labels refer to the ESP32 side](media/x10a-header.jpg)

| X10A pin | Signal | Daikin harness colour | ESP32 connection |
|---:|---|---|---|
| 1 | +5 V | Red | Leave disconnected with USB power. |
| 2 | HP-TX | Brown | **RX** GPIO, through input-level protection. |
| 3 | HP-RX | Green | **TX** GPIO. |
| 4 | NC | — | Leave disconnected and insulated. |
| 5 | GND | Black | **GND**, always. |

## Visual wiring diagram — M5Stack AtomS3 Lite (Grove)

Select **RX1 / TX2** under **Settings → Protocol**. The shipped defaults are 44/43, which this
board does not expose. A Grove cable needs three connected wires when USB powers the board:

```text
Daikin X10A                     Grove breakout           AtomS3 Lite
2  HP-TX ── input divider ────── white ────────────────── G1 / GPIO1 (RX)
3  HP-RX ─────────────────────── yellow ───────────────── G2 / GPIO2 (TX)
5  GND ───────────────────────── black ────────────────── GND
1  +5 V                         red: disconnected
4  NC                           disconnected
```

The [AtomS3 Lite pin map](https://docs.m5stack.com/en/core/AtomS3%20Lite) identifies yellow as G2
and white as G1 on the standard Grove cable. Verify non-standard adapters by pin position. Without Grove,
use two offered side-header GPIOs (e.g. RX5 / TX6); see [BOARDS.md](BOARDS.md) for pin limits.

### The cable chain, connector by connector

Use a **JST-EH 2.5 mm 5-pin pigtail** at X10A and a **Grove HY2.0-4P breakout** at the AtomS3 Lite.
Female 2.54 mm jumper sockets on the pigtail can meet male 2.54 mm breakout pins without cutting
either cable:

```text
X10A → JST-EH pigtail → individual female/male jumper joints → Grove breakout → board
```

Make the joints **wire by wire**: X10A order is `5V, HP-TX, HP-RX, NC, GND`, whereas Grove order is
`GND, 5V, G2, G1` (straight-across multi-way housings swap pins). Pigtail colours vary by vendor, so
verify pin 1 and continuity unpowered with a multimeter, insulate unused 5 V and NC ends, and place
the input divider in the **HP-TX → ESP32-RX** path.

### Same wiring on a Seeed XIAO ESP32-S3

| X10A | XIAO |
|---|---|
| Pin 2 HP-TX, through input protection | **D7 / GPIO44 (RX)** |
| Pin 3 HP-RX | **D6 / GPIO43 (TX)** |
| Pin 5 GND | **GND** |

These are the firmware defaults, so a fresh XIAO wired this way needs no RX/TX change. Leave pin 1
disconnected with USB power.

## Bi-Zone modules and the X12A port

With an EKMIK/EKMIKC Bi-Zone or secondary mixing PCB, an internal harness may already occupy the
main PCB's X10A port. Community installations have instead used **X12A on the Bi-Zone PCB**, with
a JST-EH 2.5 mm 5-pin connector and the same serial framing/polling.

The reported pinout mirrors X10A (**1 +5 V, 2 HP-TX, 3 HP-RX, 4 NC, 5 GND**), but this is community
evidence **not confirmed across all PCB revisions**. Verify pinout, orientation, voltages, and
polarity with a multimeter (especially +5 V and GND) before connecting, and apply the same input
divider and USB-power rules—do not rely on connector shape or wire colours alone.

## Picking pins on a different board

Choose two distinct, physically exposed GPIOs from the **Settings → Protocol** dropdown. The
chip-safe filter excludes flash/PSRAM, strapping, USB console and dedicated-JTAG pads. A selected
preset further restricts it to the board's actual headers; configured peripherals, ENV III and
detected Ethernet remove occupied pins.

With **Custom**, the firmware knows chip reservations but cannot know your PCB routing. Compare
the list with that board's schematic. On a Waveshare ESP32-S3-DevKitC-1, the typical eligible set is
GPIO1/2/4–18/35–38/43/44/47/48, subject to the actual flash/PSRAM build and occupied pins.
GPIO0/3/45/46 are straps, 19/20 are the USB console, 39–42 are dedicated JTAG, and the default
indicator uses GPIO21.

Detection tries the saved pair, the default pair, and both swapped orders—**it never scans all
GPIOs**. Software role swapping only recovers a swapped GPIO assignment on the 3.3 V side while the
input-level divider remains on **HP-TX**. If the two signal wires are swapped on the heat-pump (5 V)
side of a one-sided voltage divider, 5 V **HP-TX** lands directly on an unprotected ESP32 GPIO and
cannot be made safe in software. Mixing a signal with +5 V or GND is also unsafe.
GPIO16/17 from classic ESP32 guides are absent on the two presets.

## Check the link

Restore power after checking the wiring. An online link proves communication, not that every decoded
measurement is physically true.

If it stays offline, verify the selected GPIOs, pin numbering, common ground, and continuity with
power off. Timeouts and CRC errors (`HP no reply` / `HP wrong CRC` in `/diag`) suggest a
link-quality problem without pinpointing one cause. A `0x15 0xEA` reply rejects that request; the
firmware also tries the older `S` protocol. For persistent failures, collect a
[device report](REPORTING.md) with your wiring details.

## Status LED and recovery button

Configure these under **Settings → ESP32 → Hardware** per [BOARDS.md](BOARDS.md) (the
local-peripheral picker allows dedicated-JTAG pins because AtomS3 Lite's button uses GPIO41). Leave
absent hardware on **None**, and read [the reset contract](BOARDS.md#recovery-button) before wiring
a recovery button.
