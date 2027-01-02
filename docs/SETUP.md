# Setup

Follow these steps to obtain live X10A readings, then add MQTT or optional sources. The device reads
the heat pump and does not change its settings. Keep its web UI on a trusted LAN; it has no user
authentication or API TLS.

## 1. Choose and wire the hardware

Use an **ESP32-S3 with at least 8 MB flash**. [BOARDS.md](BOARDS.md) lists the supported
**M5Stack AtomS3 Lite** preset, **Custom** board rules, and accessory limits. The shipped X10A
defaults match AtomS3 Lite's Grove port:

| Board | ESP32 RX | ESP32 TX |
|---|---:|---:|
| M5Stack AtomS3 Lite, Grove port (default) | GPIO1 / G1 | GPIO2 / G2 |
| Custom ESP32-S3 | Any free chip-safe GPIO | Any free chip-safe GPIO |

Switch off the heat pump at the breaker before connecting its service port. Follow
[WIRING.md](WIRING.md) for connector orientation, signal direction and voltage protection. Use USB
power; X10A's 5 V / 50 mA supply is insufficient for the ESP32. Common ground is required even with
USB power. Record the two GPIOs you wired so you can select them later.

## 2. Install the firmware

Connect the board by USB using a data-capable cable, open the
[web installer](https://0bu.github.io/daikin-altherma-esp32/) in a Web Serial browser, and select
**Connect** and the serial port. The installer reads the running firmware, logs it, and restarts
the board. When only one port is permitted for the site, it reconnects automatically on page load
and plug-in.

- **Flash** updates a configured board while preserving NVS settings. It is offered only after the
  partition table is read and confirmed to place `nvs` at the matching offset and size (with this
  firmware or an unreadable app header while NVS matches).
- **Retry read** checks the connected chip again without writing. If the installer confirms a
  supported chip and its capacity but cannot read its partition table, **Clean flash** remains
  available. If it loses contact, detects an unsupported chip or cannot finish the device check,
  both flash actions stay locked. Reconnect a supported board and use **Retry read**.
- **Clean flash** factory-resets the chip and erases settings (required for other firmware, an empty
  chip, or a differing NVS layout).

The log ends with `Installed <version>` and a restart. The manual merged image also overwrites NVS;
source builds must be signed and checked with `scripts/require-signed.sh` before flashing (unsigned
apps cannot boot). See [MAINTENANCE.md](MAINTENANCE.md) for source builds and manual flashing.

**Disconnect** closes the port and revokes site permission where supported; unplugging only
disconnects. It is unavailable during a flash.

## 3. Join the network

On a fresh install or after **Clean flash** in the web installer:

- **USB Wi-Fi setup (Improv Serial v1):** once the freshly flashed firmware boots without saved
  credentials, the installer opens a single-step Wi-Fi setup dialog automatically, scans nearby
  2.4 GHz networks, connects the board over USB, saves credentials to NVS, and opens
  **`http://daikin-altherma-esp32.local`** in a new tab while the board restarts (reload after a few
  seconds if the device is still restarting). Normal NVS-preserving **Flash**, **Connect**, and **Reset** never
  open this dialog.
- **Captive setup AP fallback** (click **Skip**, or on any WiFi boot with no usable credentials):
  1. Join the open **`daikin-altherma-esp32-setup`** network and open **`http://192.168.4.1`** if
     the captive portal does not appear automatically.
  2. Enter the exact WiFi network name (case and spaces; the portal does not scan) and password,
     then select **Save & reboot**.
  3. Rejoin your home network and open **`http://daikin-altherma-esp32.local`** (or the router's
     DHCP address if mDNS does not resolve).

The SSID must be 1–32 UTF-8 bytes without NUL; the captive portal accepts an empty password (open
network) or 8–63 UTF-8 bytes, and Improv Wi-Fi Serial additionally accepts a 64-digit hexadecimal
raw WPA PSK (multi-byte characters count toward these byte limits). A rejected save stays on the
setup flow and shows the error; changing an existing WiFi configuration retains previous
credentials for automatic rollback if the new connection fails.

An optional detected W5500 Ethernet controller takes priority at boot. If it gets an address, WiFi
and the setup portal stay off: open **`http://daikin-altherma-esp32.local`** (or the DHCP address).
See [wired networking](BOARDS.md#wired-networking-m5stack-atomic-poe-base-w5500) for pins and
fallback.

## 4. Set the board and X10A pins

Open the header gear (**Settings**):

1. Under **ESP32 → Hardware**, select the physical board and save. This sets indicator/button
   defaults and limits X10A and ENV III pin selectors to its exposed pads. Peripheral changes reboot
   the board. Use **Custom** (with your board's schematic) for other hardware, and **None** for
   absent peripherals.
2. Under **Protocol**, verify or select the wired **RX/TX** GPIOs. AtomS3 Lite Grove (`GPIO1/2`) is
   the firmware default; other wiring requires selecting the wired pair once. The working pair is
   saved.

Detection tries the saved pair, the default pair, and each pair exchanged—it does not scan all
GPIOs. Once answered, the working pins show read-only. Protocol and model are detected on every boot
with no manual model picker.

## 5. Check the first readings

Confirm **Settings → Protocol** shows X10A online on the expected pins, and compare the dashboard
Model card's **family and outdoor-unit identifier** with the unit labels. Only fields shared by the
detection candidates are established; `profile.id` names a compatible table and does not prove an
exact unit model.

Compare water temperatures and operating state against the heat pump's display. Idle outdoor units
can hold previous readings (marked as held); a dash (`—`) means unavailable, unsupported, or not
current—never zero.

If the link stays offline, verify the selected pins, connector numbering, common ground, and
continuity with power off. Timeouts and CRC errors indicate a link problem, not a specific faulty
component. If the model or values remain wrong, collect a [bug report](REPORTING.md).

## 6. Add only the sources you need

- **Home Assistant:** configure **Settings → Connections → MQTT** per
  [HOME_ASSISTANT.md](HOME_ASSISTANT.md), using a distinct base topic per board.
- **HomeHub:** configure **Settings → Connections → HomeHub**. A fresh device searches once;
  **Search** fills the address and **Save** applies it (an empty address disables polling/search).
  See [MODBUS_PROTOCOL.md](MODBUS_PROTOCOL.md).
- **ENV III:** on a supported M5Stack preset, use **ESP32 → Hardware → Outdoor sensor**; see
  [BOARDS.md](BOARDS.md#m5stack-env-iii-outdoor-temperature-humidity-and-pressure) for pin limits.

To update later, tap the header version or **Settings → Firmware** and review the offered version,
channel, and changelog before confirming. An unreachable or invalid feed reports a check error, not
“up to date”. Select release/dev feeds under **Update channel**.

If **Service settings unreadable** appears, fallback settings are active while the stored copy is
kept for possible recovery by newer firmware. Review before saving in Settings, as saving service
settings overwrites that copy; changing only X10A pins/protocol preserves it. The banner clears once
later status no longer reports the condition.
