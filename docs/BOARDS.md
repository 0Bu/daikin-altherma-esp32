# Boards

The supported preset is **M5Stack AtomS3 Lite**; other ESP32-S3 boards use **Custom**. One `esp32s3`
image serves both; board identity, indicator, recovery button and optional ENV III wiring are runtime
settings under **Settings → ESP32 → Hardware**. X10A RX/TX selection is under **Settings → Protocol**.

The board selection is your hardware statement, not automatic detection. It narrows the pin
selectors using [`board_presets.hpp`](../main/logic/board_presets.hpp). Editing an indicator or button
keeps that selected identity; choosing **Custom** removes the preset's accessory capability.
Board/peripheral/sensor settings are validated and persisted together. Changed peripheral settings
reboot; an identity-only change can save without rebooting.

## What the firmware requires

| Requirement | Purpose |
|---|---|
| ESP32-S3 | The only compiled and tested chip target. |
| At least **8 MB flash** | Dual OTA slots plus a 4 MiB upper-flash history journal; 4 MB boards are unsupported. |
| Two usable GPIOs | X10A receive/transmit. |
| Native USB-Serial/JTAG, preferred | The shipped serial console and Web Serial installer. External USB-UART boards need console adaptation. |

PSRAM, Bluetooth and SD storage are unused. Display-equipped boards, including AtomS3 and
M5StickS3, are unsupported; the firmware contains no display driver or remote-display role.
W5500 Ethernet is optional. [WIRING.md](WIRING.md) owns X10A voltages and connector wiring.

<a id="m5stack-atoms3-lite--the-board-the-wiring-guide-is-written-for"></a>
## M5Stack AtomS3 Lite

| Hardware | Firmware use |
|---|---|
| ESP32-S3FN8, 8 MB flash, no PSRAM | Supported target; USB-C native USB console. |
| Grove GPIO1/2 | X10A **RX 1 / TX 2**, the shipped defaults. |
| Side header GPIO5/6/7/8/38 | Alternative X10A pair or optional sensor wiring. |
| GPIO35 WS2812C-2020 | Addressable RGB status indicator (shipped default). |
| GPIO41 front button, active low | 5-second privacy reset (shipped default). |
| GPIO4 IR LED | Unused. |

The preset key is `m5stack_atoms3_lite`. Its indicator reports setup (blue), connecting (yellow),
off (no network), X10A and any configured MQTT up (green), X10A down or recovery mode (red
double-flash), or MQTT down (orange). Reset arming strobes red; erasure is solid white.

GPIO39 is physically exposed as “CLK_OUT3” but is dedicated JTAG and unavailable for X10A or ENV III.
GPIO41 is also a JTAG pad, allowed for the board's own button; using it conflicts with an external
JTAG probe. GPIO35 is allowed in the shipped DIO/no-PSRAM build, but Octal flash/PSRAM builds reserve
GPIO33–37 and refuse them.

<a id="m5stack-env-iii-outdoor-temperature-humidity-and-pressure"></a>
## M5Stack ENV III — outdoor temperature, humidity and pressure

ENV III combines SHT30 temperature/humidity (`0x44`) and QMP6988 pressure (`0x70`) on one I²C pair.
ENV, ENV II and ENV IV are different products and are not claimed compatible. Select **M5Stack
AtomS3 Lite → Outdoor sensor → ENV III** in the Hardware dialog.

| Arrangement | ENV III SDA / SCL | X10A consequence |
|---|---|---|
| ENV III on Grove | GPIO2 / GPIO1 | Move X10A to two free header pins, e.g. RX5 / TX6. |
| X10A on Grove | Two free header pins, e.g. GPIO5 / GPIO6 | Use a Grove breakout for ENV III. |
| Header adapter | Two offered pins, e.g. GPIO7 / GPIO8 | Keep both clear of other configured functions. |

The physical I²C inventory is **1, 2, 5, 6, 7, 8, 38**, minus occupied pins (GPIO39 is excluded for
unreliable sensor communication). **Custom** hides the option and API/driver calls reject it; an
M5Stack vendor identity requires explicit connector-pin metadata.

Save proves both chips before persisting: a CRC-valid SHT30 sample and QMP6988 chip id `0x5c`. It
tries only the selected pair and then SDA/SCL exchanged (persisting a successful swap). Failed
probes leave all hardware changes unsaved; unchanged active pairs still require a fresh sample. **To
move an active sensor: disable → restart → rewire → enable.** Selecting **No sensor** skips probing
and acts as the recovery path.

Grove colours are red **5 V**, black **GND**, yellow **SDA**, white **SCL**. Measurement spans
−40–120 °C, with ±0.2 °C accuracy and rated operation over **0–60 °C** and no IP rating: use a
ventilated sheltered enclosure outdoors. Placement determines indoor vs. outdoor readings; ENV III
never replaces Daikin's sensor. See [PLANT.md](PLANT.md#optional-env-iii-climate-input) and
[MQTT.md](MQTT.md#env-iii) for lifecycle and publication.

## Wired networking (M5Stack ATOMIC PoE Base, W5500)

| Hardware | Mapping |
|---|---|
| WIZnet W5500, polled SPI | **SCLK5 / CS6 / MISO7 / MOSI8**; no interrupt line. |
| Detection | One boot-time `VERSIONR` probe; no network setting required. |
| Power | PoE or the base's own supply powers the board. |

If detected and DHCP succeeds, Ethernet takes priority and WiFi/setup stay off; if absent, SPI is
released for WiFi. The Connections tile and `/status.net` report Ethernet speed, no cable, or link
without an address; WiFi reports offline on wired boots.

On AtomS3 Lite the base covers the side header, so X10A must use Grove **RX1/TX2** and **no pair
remains for ENV III** (a passive Grove hub cannot share UART with I²C). Detected SPI pins are
excluded from selectors and saves. A hand-wired W5500 on GPIO5–8 also works on a Custom ESP32-S3
board with X10A on other free pins; ENV III stays unsupported on Custom.

After ~30 s of cable loss, a wired boot with saved WiFi credentials reboots once to try WiFi;
without credentials it waits for Ethernet. Compatible saved trends survive the reset without proving
measurements during the gap.

## Other ESP32-S3 boards

Use **Custom** only after checking the board schematic against chip-safe pins; meeting chip/flash
requirements does not prove PCB compatibility. See
[WIRING.md](WIRING.md#picking-pins-on-a-different-board) for a DevKit example.

The shipped first-boot defaults match M5Stack AtomS3 Lite (X10A **RX 1 / TX 2**, WS2812 indicator
on **GPIO35**, and active-low recovery button on **GPIO41** with internal pull-up). On other
ESP32-S3 boards, select **Custom**, set the actual LED pin/type/polarity or **None**, and set the
recovery button to **None** unless physically wired—if external circuitry pulls GPIO41 low for 5 s,
the default button setting triggers a factory reset.

## Recovery button

Holding a configured button for **5 s** starts a factory reset if History is ready (arming warning
strobes after **1.5 s**; releasing before **5 s** aborts without erasing). The reset clears
serialized settings, legacy/WiFi credentials, RAM and flash history/trend/state-age data, the raw
coredump, and the MQTT retirement record while attempting to keep the stated hardware (preset,
indicator, button) so the button keeps working.

Holds require three consecutive pressed samples, and a button held at boot stays inactive until
released three times. Read reset logs in `/diag` (or serial console without LAN). If History is not
ready, nothing is erased—let startup finish, release, and hold again, or check History logs and the
[supported journal layout](ARCHITECTURE.md#history-persistence).

An erase failure mid-reset leaves a partial wipe, keeps the current boot running, logs the failed
step in `/diag`, and restores the indicator; reboot happens only after every erase succeeds. A reset
board can reconnect over Ethernet without opening the setup portal. Preserve configuration and crash
evidence first.

## Feature availability by board

| Feature | M5Stack AtomS3 Lite | Custom ESP32-S3 |
|---|---|---|
| X10A | Default Grove 1/2 or free header pair | Any free chip-safe pair |
| ENV III | Optional, without PoE base | Unsupported |
| Web Serial, signed dual-slot OTA | Yes | Yes |
| Indicator | WS2812 GPIO35 (default) | Plain GPIO LED, WS2812, or None |
| Recovery button | GPIO41, active low (default) | Configurable GPIO or None |
| W5500 Ethernet | ATOMIC PoE Base | Hand-wired module on GPIO5–8 |
| Display / IR / PSRAM use | None | None |
