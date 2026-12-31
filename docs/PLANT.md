# Plant features

These features observe the heat-pump installation, building or surroundings. The firmware has no
heat-pump actuator, Modbus write implementation or MQTT command route. [FEATURES.md](FEATURES.md)
catalogs board/platform capabilities.

## Sources and prerequisites

X10A, HomeHub Modbus and ENV III have independent identities, lifecycles and freshness. An
unavailable source leaves gaps in history. Only X10A state and discovery require recent X10A
readings. MQTT publication requires a broker connection.

| Feature | Inputs / boundary |
|---|---|
| ENV III | Supported M5Stack board, enabled/proven I²C mapping. |
| Per-row state age and 24 h sensor trends | Readable supported source rows; compatible retained history. |

Browser trends and pinned points have a separate source/boot identity: changing/deleting a source
clears them, older replies cannot restore them, and a reboot starts a new browser lifetime even if
the device later restores saved trends.

## Optional ENV III climate input

ENV III is an independent accessory with a 10-second cadence and a 30-second fresh-sample bound.
Temperature/humidity (CRC-checked SHT30) and pressure (QMP6988) form one atomic sample. Disabled or
unsupported board selections start no sensor bus/task. Its supported hardware, installation limits
and test-before-persist save sequence are in [BOARDS.md](BOARDS.md#m5stack-env-iii-outdoor-temperature-humidity-and-pressure).

The UI shows an independent outdoor-climate reading/pill, with separate 24-hour history.
It does not replace Daikin's outside-air sensor or enter `/values`.
The board cannot discover sensor placement. A sensor near the indoor unit measures indoor air.

A stale/failed sample carries no plausible old MQTT reading; link counters remain. Disabling retracts
its state; HA discovery cleanup follows the [ownership migration rule](MQTT.md#migrations).
Source-specific publication/availability is in [MQTT.md](MQTT.md#env-iii).

## How long a switched row has read that

Eligible flags and fault classes show the age of their current state in the row explainer. A state
already present when first observed has a floored lower bound, such as **OFF ≥ 3 h**; only a
transition witnessed across consecutive readable cycles gets an exact-start duration.

Normal polling cadence counts as observed; known OTA or memory-pressure pauses and a
continuing run's resumed tail count as **blind time**. An unreadable current row shows no age.
Compatible warm resets can carry state ages, with restart and new-boot time through the first poll
also blind. More than two minutes of blindness, including time until the returning sample, starts
a new age. The **v4 format rejects older records**, so an update can restart ages without a plant
state change. State ages have no flash restore after power loss.
P2 overlay ages describe neutral raw ON/OFF bits, not undocumented polarity or trigger meaning.
No threshold or plant-health verdict is inferred from an age.

Implementation entry points: [`env3.cpp`](../main/env3.cpp),
[`state_dwell.hpp`](../main/logic/state_dwell.hpp).
Keep feature docs synchronized with the
[project-review skill](../.agents/skills/project-review/SKILL.md).
