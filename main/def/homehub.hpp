#pragma once
// HomeHub (EKRHH) Modbus register map — UC3 Daikin Altherma. The value catalog for the SECOND,
// independent Modbus TCP source (hp_modbus.cpp), the counterpart of the X10A def/ profiles. Not an
// alternative transport: there is no selector, both stacks run and neither notices the other fail.
//
// The poll engine reads INPUT registers (FC04, read-only by the Modbus spec) and a curated set of
// HOLDING registers (FC03), read back only — this firmware issues no Modbus write. This catalog
// remains descriptive: it grants no write access, and every holding row is telemetry-only.
//
// Decoded through logic/modbus.hpp's MbType codecs; a 32765/66/67 special value (mb_is_special) is
// "no value" and is published as unavailable, never as a large number. Offsets are the EKRHH data
// model's 1-based offsets (guide 4P744838-1E §9.2); the wire PDU address is offset-1
// (mb_pdu_address).
//
// SEMANTICS follow the EKRHH Installer reference guide §9.2 UC3 tables. Host and CI checks cannot
// establish the physical correctness of each row, so every row is confirmed ON HARDWARE before it
// is trusted — the same "passing a test is not being RIGHT" rule the X10A domain audit exists for.
// The host test below verifies the DECODE MECHANICS (scaling, special values, offset -> PDU), which
// is what can be checked without a HomeHub on the bus.
#include <cstdint>
#include <cstdio>
#include <cstring>
#include "../logic/modbus.hpp"
#include "../logic/modbus_catalog.hpp"

namespace daik::def {

// Synthetic X10A "register page" every HomeHub cache row is tagged with, so generic CachedValue
// consumers can identify the source (logic/mqtt_group.hpp maps this byte to "modbus"). It is
// deliberately NOT the EKRHH offset: those overlap real X10A page numbers (offset 16 == page 0x10),
// so tagging a row by its offset would file it under an unrelated X10A group. 0xEE is outside the
// X10A page catalog. test_homehub() pins that group_for_page(HOMEHUB_GROUP_REG) == "modbus".
inline constexpr uint8_t HOMEHUB_GROUP_REG = 0xEE;

// A dimensionless Int16 can still be a NUMBER, a two-state FLAG or a named ENUM. The wire type
// cannot distinguish them: the EKRHH guide uses Int16 for the fault sub-code, ON/OFF flags and
// every mode selector alike. Classify them from the guide here, at the common decode boundary. The
// public value remains the raw numeric constant; presentation surfaces receive the enum id
// separately and may render the manufacturer's name without replacing 2 with "Recommended on" on
// MQTT or APIs.
enum class HomeHubValueKind : uint8_t {
    Number,
    Binary,
    UnitAbnormality,      // 0 No error, 1 Fault, 2 Warning
    OperationMode,        // 0 Auto, 1 Heating, 2 Cooling
    CurrentOperationMode, // input 38: 1 Heating, 2 Cooling (there is no Auto value)
    ThreeWayValve,        // 0 Space heating, 1 DHW
    WeatherDependentMode, // holding 53: 0 Fixed, 1 Weather dependent, 2 Fixed+sched, 3 WD+sched
    SmartGridMode,        // 0 Free running, 1 Forced off, 2 Recommended on, 3 Forced on
    Altherma4CurrentOperationMode, // 0 None, 1 Heating, 2 Cooling
    Altherma4DemandResponse,       // 0 Free, 1 Forced off, 2 Forced on, 3 Recommended on, 4 Reduced
    Altherma4UnitOperationMode,    // 0 Stop, 1 Tank heat up, 2 Heating, 3 Cooling, 4 Actuator
    Altherma4QuietSelection,       // 0 Off, 1 Automatic, 2 Manual; not current activity
    Altherma4WeatherDependentMode, // 0 Fixed, 1 Weather dependent
    Altherma4ThermostatRequest,    // 0 None, 1 Heating, 2 Cooling
    Altherma4DhwMode,              // 0 Reheat, 1 Schedule and reheat, 2 Scheduled
};

// One HomeHub register: the 1-based data-model offset, the Modbus space (FC04 input / FC03
// holding), the decode codec, an extra divisor applied AFTER mb_decode (1 for the codecs that
// already scale; >1 only where the register is pre-scaled), the display unit string, the English
// label, and its value semantics from EKRHH 4P744838-1E §9.2.
struct HomeHubReg {
    uint16_t    offset; // EKRHH 1-based offset; wire PDU addr = offset-1 (mb_pdu_address)
    MbFunc      space;  // ReadInput (FC04, read-only) or ReadHolding (FC03, read back read-only)
    MbType      type;   // logic/modbus.hpp decode codec
    int         scale;  // divisor applied to the decoded value (Int16 flow is L/min x100 -> /100)
    const char* unit;   // display unit ("" = none); the CachedValue.unit the poll branch sets
    const char* label;  // English label (the CachedValue.label)
    HomeHubValueKind kind = HomeHubValueKind::Number;
};

// UC3 Daikin Altherma. INPUT (FC04) telemetry first, then a read-only read-back of the HOLDING
// (FC03) setpoints/modes. Kept deliberately small and unambiguous — the HomeHub's own map is more
// curated than the raw X10A pages, and every row here decodes cleanly under one MbType.
inline constexpr HomeHubReg HOMEHUB_REGS[] = {
    // ── Faults (input) ──────────────────────────────────────────────────────────────────────────
    {21, MbFunc::ReadInput, MbType::Int16, 1, "", "Unit abnormality",
     HomeHubValueKind::UnitAbnormality},
    {22, MbFunc::ReadInput, MbType::Text16, 1, "", "Unit abnormality code"},
    {23, MbFunc::ReadInput, MbType::Int16, 1, "", "Unit abnormality sub code"},
    // ── Plant STATE (input) ─────────────────────────────────────────────────────────────────────
    // Not readings but the facts the DRAWING routes and colours on. The 3-way valve is the reason
    // they are here: with X10A silent the schematic had no valve position and drew the space branch
    // during a DHW run. The compressor witness matters just as much: without it, a live Modbus-only
    // tank charge was classified as pump-only circulation and the hot-water loop lost its heating
    // colour. Unknown must blank/neutralise; a KNOWN state should come from whoever knows it, and
    // the
    // gateway does (EKRHH §9.2.2 offsets 30/31/37, checked against the live unit).
    {30, MbFunc::ReadInput, MbType::Int16, 1, "", "Circulation pump running",
     HomeHubValueKind::Binary},
    {31, MbFunc::ReadInput, MbType::Int16, 1, "", "Compressor running", HomeHubValueKind::Binary},
    // EKRHH §9.2.2 calls this "Booster heater run": the DHW tank immersion heater, paired with
    // X10A's exact BSH bit. It is an ON/OFF fact. Offset 51 has unspecified electrical scope.
    {32, MbFunc::ReadInput, MbType::Int16, 1, "", "Booster heater run", HomeHubValueKind::Binary},
    // EKRHH exposes the controller's actual disinfection phase directly. This is deliberately not
    // paired with X10A "Tank preheat": preheating may precede a scheduled demand, but it does not
    // prove that the anti-legionella/disinfection operation itself is active.
    {33, MbFunc::ReadInput, MbType::Int16, 1, "", "Disinfection operation",
     HomeHubValueKind::Binary},
    {37, MbFunc::ReadInput, MbType::Int16, 1, "", "3-way valve", HomeHubValueKind::ThreeWayValve},
    // What the plant is DOING, which the gateway knows and the X10A-less drawing had to call
    // "unknown". Two flags rather than the single "operation mode" register (offset 38 / holding
    // 3):
    // that one says heating-vs-cooling, i.e. which SEASON the unit is configured for, and reads 1
    // (heat) throughout a DHW run — so a headline built from it would announce "heating" while the
    // diverter is on the tank. The normal-operation flags can both be on; input 37 identifies
    // the route independently, so neither flag alone proves which circuit is being served.
    {52, MbFunc::ReadInput, MbType::Int16, 1, "", "DHW normal operation", HomeHubValueKind::Binary},
    {53, MbFunc::ReadInput, MbType::Int16, 1, "", "Space heating/cooling normal operation",
     HomeHubValueKind::Binary},
    // Unlike offset 53, this CURRENT mode distinguishes the active heating and cooling seasons.
    // The diagnosis requires 53 active, 37 on space, and 38 on HEATING.
    {35, MbFunc::ReadInput, MbType::Int16, 1, "", "Defrost / Restart", HomeHubValueKind::Binary},
    {36, MbFunc::ReadInput, MbType::Int16, 1, "", "Hot start", HomeHubValueKind::Binary},
    {38, MbFunc::ReadInput, MbType::Int16, 1, "", "Current operation mode",
     HomeHubValueKind::CurrentOperationMode},
    // ── Temperatures (input, Temp16 = signed /100 °C)
    // ─────────────────────────────────────────────
    {40, MbFunc::ReadInput, MbType::Temp16, 1, "°C", "Leaving water temperature PHE"},
    {41, MbFunc::ReadInput, MbType::Temp16, 1, "°C", "Leaving water temperature BUH"},
    {42, MbFunc::ReadInput, MbType::Temp16, 1, "°C", "Return water temperature"},
    {43, MbFunc::ReadInput, MbType::Temp16, 1, "°C", "Domestic Hot Water temperature"},
    {44, MbFunc::ReadInput, MbType::Temp16, 1, "°C", "Outside air temperature"},
    {45, MbFunc::ReadInput, MbType::Temp16, 1, "°C", "Liquid refrigerant temperature"},
    {50, MbFunc::ReadInput, MbType::Temp16, 1, "°C", "Remote controller room temperature Main"},
    // ── Flow + power (input)
    // ──────────────────────────────────────────────────────────────────────
    // Flow is a plain Int16 carrying L/min x100 (EKRHH §9.2), so decode as Int16 then /100 — the
    // extra
    // divisor the `scale` field exists for. Power is a Pow16 (signed /100 kW), already scaled.
    {49, MbFunc::ReadInput, MbType::Int16, 100, "L/min", "Flow rate"},
    {51, MbFunc::ReadInput, MbType::Pow16, 1, "kW", "Heat pump power consumption"},
    // ── Setpoints + modes (holding; read-back only) ──────────────────────────────────────────────
    {1, MbFunc::ReadHolding, MbType::Int16, 1, "°C", "Leaving water Main Heating setpoint"},
    {2, MbFunc::ReadHolding, MbType::Int16, 1, "°C", "Leaving water Main Cooling setpoint"},
    {3, MbFunc::ReadHolding, MbType::Int16, 1, "", "Operation mode",
     HomeHubValueKind::OperationMode},
    {4, MbFunc::ReadHolding, MbType::Int16, 1, "", "Space heating/cooling ON/OFF",
     HomeHubValueKind::Binary},
    {6, MbFunc::ReadHolding, MbType::Int16, 1, "°C",
     "Room thermostat control Heating setpoint Main"},
    {7, MbFunc::ReadHolding, MbType::Int16, 1, "°C",
     "Room thermostat control Cooling setpoint Main"},
    {9, MbFunc::ReadHolding, MbType::Int16, 1, "", "Quiet mode operation",
     HomeHubValueKind::Binary},
    {10, MbFunc::ReadHolding, MbType::Int16, 1, "°C", "DHW reheat setpoint"},
    {12, MbFunc::ReadHolding, MbType::Int16, 1, "", "DHW reheat ON/OFF", HomeHubValueKind::Binary},
    {13, MbFunc::ReadHolding, MbType::Int16, 1, "", "DHW booster mode ON/OFF",
     HomeHubValueKind::Binary},
    // The main-zone weather-dependent mode and offsets. This firmware only READS them; the Onecta
    // app and the unit's MMI are their writers, so these rows are the independent readback of
    // whatever they last set.
    {53, MbFunc::ReadHolding, MbType::Int16, 1, "", "Weather dependent mode Main",
     HomeHubValueKind::WeatherDependentMode},
    {54, MbFunc::ReadHolding, MbType::Int16, 1, "K", "Leaving water Main Heating offset"},
    {55, MbFunc::ReadHolding, MbType::Int16, 1, "K", "Leaving water Main Cooling offset"},
    {56, MbFunc::ReadHolding, MbType::Int16, 1, "", "Smart Grid operation mode",
     HomeHubValueKind::SmartGridMode},
    {57, MbFunc::ReadHolding, MbType::Pow16, 1, "kW",
     "Power limit during Recommended on / buffering"},
    {58, MbFunc::ReadHolding, MbType::Pow16, 1, "kW", "General power limit"},
};
inline constexpr int HOMEHUB_REG_COUNT = sizeof(HOMEHUB_REGS) / sizeof(HOMEHUB_REGS[0]);
static_assert(logic::modbus_keys_unique(HOMEHUB_REGS),
              "HomeHub (space, offset) keys must be unique");

inline constexpr bool homehub_is_binary(const HomeHubReg& r) {
    return r.kind == HomeHubValueKind::Binary;
}

inline constexpr bool homehub_is_enum(HomeHubValueKind kind) {
    return kind == HomeHubValueKind::UnitAbnormality || kind == HomeHubValueKind::OperationMode ||
           kind == HomeHubValueKind::CurrentOperationMode ||
           kind == HomeHubValueKind::ThreeWayValve ||
           kind == HomeHubValueKind::WeatherDependentMode ||
           kind == HomeHubValueKind::SmartGridMode ||
           kind == HomeHubValueKind::Altherma4CurrentOperationMode ||
           kind == HomeHubValueKind::Altherma4DemandResponse ||
           kind == HomeHubValueKind::Altherma4UnitOperationMode ||
           kind == HomeHubValueKind::Altherma4QuietSelection ||
           kind == HomeHubValueKind::Altherma4WeatherDependentMode ||
           kind == HomeHubValueKind::Altherma4ThermostatRequest ||
           kind == HomeHubValueKind::Altherma4DhwMode;
}

// JSON/HA wire type is a property of the register definition, never of the formatted value. Only
// Text16 is text. Manufacturer enums remain their numeric Modbus constants on every public wire.
inline constexpr bool homehub_is_text(const HomeHubReg& r) { return r.type == MbType::Text16; }

inline constexpr const HomeHubReg* altherma4_find(MbFunc space, uint16_t offset);

inline constexpr const HomeHubReg* homehub_find(MbFunc space, uint16_t offset) {
    if (const HomeHubReg* r = logic::modbus_find(HOMEHUB_REGS, space, offset)) return r;
    return altherma4_find(space, offset);
}

// Stable semantic id carried beside a numeric enum in /values. MQTT deliberately publishes only
// the number; the browser uses this metadata to name the state at the last, visual boundary.
inline constexpr const char* homehub_enum_id(HomeHubValueKind kind) {
    switch (kind) {
    case HomeHubValueKind::UnitAbnormality:
        return "unit_abnormality";
    case HomeHubValueKind::OperationMode:
        return "operation_mode";
    case HomeHubValueKind::CurrentOperationMode:
        return "current_operation_mode";
    case HomeHubValueKind::ThreeWayValve:
        return "three_way_valve";
    case HomeHubValueKind::WeatherDependentMode:
        return "weather_dependent_mode";
    case HomeHubValueKind::SmartGridMode:
        return "smart_grid_mode";
    case HomeHubValueKind::Altherma4CurrentOperationMode:
        return "altherma4_current_operation_mode";
    case HomeHubValueKind::Altherma4DemandResponse:
        return "altherma4_demand_response";
    case HomeHubValueKind::Altherma4UnitOperationMode:
        return "altherma4_unit_operation_mode";
    case HomeHubValueKind::Altherma4QuietSelection:
        return "altherma4_quiet_selection";
    case HomeHubValueKind::Altherma4WeatherDependentMode:
        return "altherma4_weather_dependent_mode";
    case HomeHubValueKind::Altherma4ThermostatRequest:
        return "altherma4_thermostat_request";
    case HomeHubValueKind::Altherma4DhwMode:
        return "altherma4_dhw_mode";
    default:
        return nullptr;
    }
}

// Decode a raw register into `out` (the physical value / text), applying the row's extra divisor.
// Returns false when the register carries NO value — a 32765/66/67 special (mb_is_special) or an
// undecodable codec — so the caller publishes it as unavailable rather than as a number.
inline bool homehub_decode(const HomeHubReg& r, uint16_t raw, MbValue& out) {
    out = mb_decode(r.type, raw);
    if (out.special || !out.ok) return false;
    if (homehub_is_binary(r) && raw > 1) {
        out.ok = false;
        return false;
    }
    if (r.type != MbType::Text16 && r.scale > 1) out.value /= static_cast<double>(r.scale);
    return true;
}

// Format a decoded register into `buf` (no allocation, for the poll path). Returns false and leaves
// `buf` untouched when the register carries no value (special / undecodable). Text16 is copied
// verbatim. Int16 enums, flags and ordinary integers all remain numeric constants; semantic enum
// metadata is emitted separately by /values and the browser names known states visually. This also
// leaves an undocumented enum value diagnosable as its raw number instead of silently coercing it.
// Scaled numerics print one decimal, except pressure in bar which prints two decimals.
inline bool homehub_format(const HomeHubReg& r, uint16_t raw, char* buf, int buflen) {
    if (buf == nullptr || buflen <= 0) return false;
    MbValue v;
    if (!homehub_decode(r, raw, v)) return false;
    if (r.type == MbType::Text16) {
        std::snprintf(buf, static_cast<size_t>(buflen), "%s", v.text);
    } else if (r.type == MbType::Discrete || (r.type == MbType::Int16 && r.scale == 1)) {
        std::snprintf(buf, static_cast<size_t>(buflen), "%d", static_cast<int>(v.value));
    } else if (r.unit != nullptr && std::strcmp(r.unit, "bar") == 0) {
        std::snprintf(buf, static_cast<size_t>(buflen), "%.2f", v.value);
    } else {
        std::snprintf(buf, static_cast<size_t>(buflen), "%.1f", v.value);
    }
    return true;
}

} // namespace daik::def

#include "altherma4.hpp"
