#pragma once
// Home Assistant MQTT-Discovery payload builder. Pure string building, IDF-free, so the exact
// bytes HA receives are asserted on the host (test/test_logic.cpp) rather than on the device.
// mqtt_ha.cpp streams one of these per value on (re)connect. X10A sensors point at the grouped
// <base>/x10a payload; ENV III exposes three sensors from its flat <base>/env3 payload. HomeHub
// stays on the independent flat <base>/modbus MQTT topic without HA discovery; only its frozen
// former topic names remain here so upgrades can retire them.
#include <string>
#include "value_def.hpp"
#include "convert.hpp"
#include "fault_state.hpp"
#include "ha_device.hpp"
#include "mqtt_group.hpp"
#include "json.hpp"

namespace daik {

// HA object_id: lowercase, alnum-only, spaces/others -> '_' (logic/ha_device.hpp ha_slug — the same
// rules the device node id is built with). This is the STATE-payload key and the VictoriaMetrics
// series suffix; the ENTITY id is row_object_id() below, which scopes it by the register group.
inline std::string object_id(const char* label) { return ha_slug(label); }

// Layout-marker / grid converters carry no measured value (docs/REGISTERS.md §3.6) — no entity, no
// series. Here rather than in mqtt_ha.cpp (where it was a file-static) because the catalog-wide
// identity tests have to enumerate EXACTLY the rows the bridge announces, and a second copy of this
// rule in the test would be a test of the copy — the reason lwt_select.hpp and ou_stale.hpp both
// exist as shared headers rather than as a rule restated per consumer.
inline constexpr bool conv_publishable(int conv) noexcept {
    return !(conv == 0 || (conv >= 995 && conv <= 999));
}

// HA component (the discovery topic's <component> segment + the entity domain) for one value: a
// bit-flag row is a `binary_sensor`, everything else a `sensor`. Keyed on the converter id via
// conv_is_binary, the same predicate the state-payload encoder uses.
inline const char* ha_component(const ValueDef& def) {
    return conv_is_binary(def.conv) ? "binary_sensor" : "sensor";
}

// An ENTITY id: the register group and the key, joined. The one place that rule is written — the
// catalog rows below and the derived companions at the bottom of this file both route through it,
// so the two can never disagree about the shape of an id.
inline std::string scoped_object_id(const std::string& group, const std::string& key) {
    std::string o;
    o.reserve(group.size() + 1 + key.size());
    o += group;
    o += '_';
    o += key;
    return o;
}

// A catalog row's HA entity id. The label alone is NOT enough (legacy-221): it is unique only
// within its register page, while `uniq_id` and the discovery TOPIC are both flat namespaces. The
// catalog carries "Error Code" on the outdoor page AND on the hydronic one, and before this the
// second discovery config landed on the first one's topic under the first one's id — so the broker
// kept one payload, HA created one entity, and a unit reporting two faults showed one. Nothing
// errored; in HA it reads as a sensor the model does not have.
//
// The state payload never had this problem (it nests by group), which is exactly why the defect was
// invisible outside Home Assistant — and why object_id() above must NOT change with this: it is the
// state key and the VictoriaMetrics series suffix, and forking those is legacy-217's whole subject.
//
// Structural — every row, not just the ones that happen to collide today. A rule that scoped only
// the collisions would make an entity's identity depend on which OTHER rows the detected profile
// carries, so a re-detect onto a neighbouring model could rename a live entity and strand its
// history: the legacy-217 series fork, moved into HA.
inline std::string row_object_id(const ValueDef& def) {
    return scoped_object_id(group_for_page(def.reg), object_id(def.label));
}

// Labels the catalog places on MORE THAN ONE register page. The id is group-scoped for every row
// now, so a shared label no longer collapses two rows into one entity — but the NAME is what HA
// turns into the default entity_id, and two entities both called "Error Code" land as
// sensor.…_error_code and sensor.…_error_code_2, which tells nobody which unit each one reads. So a
// row whose label is on this list is NAMED by its group too — "Outdoor State Error Code" /
// "Hydronic Error Code" — the rule the derived companions below have always followed.
//
// Only these. Group-scoping every name would give every one of the ~164 entities a new entity_id,
// and recorder history plus long-term statistics are keyed on entity_id: the other rows keep their
// name, so they delete-and-reclaim their own id and their history carries over.
//
// A hand-maintained ledger and deliberately NOT a scan of the detected profile: "Target Discharge
// Temp." collides on exactly one profile, so a name computed from the live row set would differ per
// model and a re-detect would rename a running entity — the damage this issue is about. The cost is
// that a profile carrying only one side of a pair still gets the qualified name; the gain is a name
// that is identical on every model forever. test_metric_identity() asserts this list is EXACTLY the
// set of label slugs the shipped catalog reuses across pages, so a new collision cannot appear unnoticed.
inline constexpr const char* AMBIGUOUS_LABEL_SLUGS[] = {
    "error_code", "error_type", "mixed_water_temp", "pressure_sensor_t", "target_discharge_temp",
    "thermostat_on_off",
};
inline constexpr size_t AMBIGUOUS_LABEL_SLUG_COUNT =
    sizeof(AMBIGUOUS_LABEL_SLUGS) / sizeof(AMBIGUOUS_LABEL_SLUGS[0]);

inline bool label_slug_is_ambiguous(const std::string& obj) {
    for (size_t i = 0; i < AMBIGUOUS_LABEL_SLUG_COUNT; i++)
        if (obj == AMBIGUOUS_LABEL_SLUGS[i]) return true;
    return false;
}

// The HA friendly name: the catalog label, group-qualified only when that label is reused across
// pages (see the ledger above).
inline std::string entity_name(const ValueDef& def) {
    if (!label_slug_is_ambiguous(object_id(def.label))) return def.label;
    std::string n = group_display_name(group_for_page(def.reg));
    n += ' ';
    n += def.label;
    return n;
}

inline std::string discovery_topic(const std::string& prefix, const std::string& node,
                                   const ValueDef& def) {
    return prefix + "/" + ha_component(def) + "/" + node + "/" + row_object_id(def) + "/config";
}

// The topic shapes a value's discovery config was published on by builds BEFORE legacy-221, when
// the object segment was the bare label slug with no register group. TWO exist per row: every build
// ever wrote the `sensor` form, and builds after the binary_sensor split wrote the `binary_sensor`
// form for a bit-flag row. Both are RETAINED, so both outlive an upgrade as permanently-unavailable
// duplicate entities unless the bridge deletes them (zero-length retained publish) — the
// RETIRED_CRASH_SENSORS pattern, except the old topic is derivable from the row instead of needing
// a hand-maintained table.
//
// A FROZEN literal shape, never built from today's helpers: a migration that derives what the
// previous build wrote from the current code deletes whatever the current code would write, i.e.
// nothing. `component` is the caller's choice precisely so both shapes are reachable.
inline std::string ungrouped_discovery_topic(const std::string& prefix, const std::string& node,
                                             const char* component, const ValueDef& def) {
    return prefix + "/" + component + "/" + node + "/" + object_id(def.label) + "/config";
}

inline std::string x10a_topic(const std::string& base) {
    return base + "/x10a";
}

inline std::string x10a_availability_topic(const std::string& base) {
    return x10a_topic(base) + "/status";
}

// The grouped state topic supplies the source-status topic without guessing or normalising any
// user-owned bytes. HA must require both the broker transport and a fresh accepted X10A seed.
inline void append_x10a_availability(std::string& j, const std::string& transport_topic,
                                     const std::string& state_topic) {
    j += "\"availability\":[{";
    json_append_literal_string_member(j, "\"topic\":\"", transport_topic, "\"},{");
    json_append_literal_string_member(j, "\"topic\":\"", state_topic, "/status\"");
    j += "}],\"availability_mode\":\"all\",";
}

inline std::string modbus_topic(const std::string& base) {
    return base + "/modbus";
}

inline std::string env3_topic(const std::string& base) {
    return base + "/env3";
}

// ENV III is one atomic observation but three Home Assistant sensors. The entity ids are scoped by
// the source (`env3_...`) so they cannot collide with a Daikin X10A register whose label happens to
// describe the same physical quantity. All three read the same retained flat JSON document.
struct Env3HaSensor {
    const char* object_id;
    const char* name;
    const char* json_key;
    const char* unit;
    const char* device_class;
};

inline constexpr Env3HaSensor ENV3_HA_SENSORS[] = {
    {"env3_temperature", "ENV III Temperature",  "temperature_c", "°C",  "temperature"},
    {"env3_humidity",    "ENV III Humidity",     "humidity_pct",  "%",   "humidity"},
    {"env3_pressure",    "ENV III Air Pressure", "pressure_hpa",  "hPa", "atmospheric_pressure"},
};
inline constexpr size_t ENV3_HA_SENSOR_COUNT =
    sizeof(ENV3_HA_SENSORS) / sizeof(ENV3_HA_SENSORS[0]);

inline std::string env3_discovery_topic(const std::string& prefix, const std::string& node,
                                        const Env3HaSensor& sensor) {
    return prefix + "/sensor/" + node + "/" + sensor.object_id + "/config";
}

// Availability has two independent causes and therefore uses HA's availability list in `all`
// mode: the ESP32 must be online AND this particular key must exist in the ENV III payload. The
// driver OMITS the reading keys on read failure/staleness — the two I2C counters beside them stay,
// since they describe the link rather than the air — so HA marks only these three entities unavailable
// while the rest of the device remains online. Defaults `online`/`offline` match both templates.
inline std::string env3_discovery_config(const std::string& node, const std::string& board_id,
                                         const std::string& state_topic,
                                         const std::string& device_availability_topic,
                                         const Env3HaSensor& sensor) {
    std::string j = "{";
    ha_discovery_identity(j, node, sensor.name, sensor.object_id);
    json_append_literal_string_member(j, "\"stat_t\":\"", state_topic);
    j += "\"val_tpl\":\"{{ value_json.get('"; j += sensor.json_key; j += "') }}\",";
    j += "\"availability\":[{";
    json_append_literal_string_member(j, "\"topic\":\"", device_availability_topic, "\"},{");
    json_append_literal_string_member(j, "\"topic\":\"", state_topic, "\"");
    j += ",\"value_template\":\"{{ 'online' if value_json.get('";
    j += sensor.json_key;
    j += "') is number else 'offline' }}\"}],\"availability_mode\":\"all\",";
    j += "\"unit_of_meas\":\""; j += sensor.unit; j += "\",";
    j += "\"dev_cla\":\"";      j += sensor.device_class; j += "\",";
    j += "\"stat_cla\":\"measurement\",";
    j += device_json(node, board_id);
    j += "}";
    return j;
}

// Builds through v1.0.0-dev.257 retained a duplicate HomeHub availability value here. Link state is
// already part of <base>/heartbeat, so mqtt_ha.cpp uses this frozen name only for a bounded retained
// probe and deletes the old topic when the broker proves it still exists.
inline std::string retired_modbus_status_topic(const std::string& base) {
    return base + "/modbus/status";
}

// Builds before the source split published X10A values here. mqtt_ha.cpp briefly subscribes to this
// exact topic after connecting and deletes it only when the broker actually returns a non-empty
// retained legacy payload. An unconditional tombstone would itself publish <base>/state on every
// reconnect, which leaves a visible empty topic in live MQTT clients after the old value is gone.
inline std::string legacy_state_topic(const std::string& base) {
    return base + "/state";
}

// MQTT_EVENT_DATA predicate for the migration probes above. Only the first fragment of a non-empty,
// RETAINED value on the exact retired topic is evidence that the broker still holds the old payload.
// A live non-retained publisher, a tombstone echo, a later fragment (whose topic metadata is not
// guaranteed by every client version), or a sibling topic must never trigger another write.
inline bool retained_cleanup_candidate(const std::string& retired_topic,
                                       const char* topic, int topic_len, bool retained,
                                       int total_data_len, int current_data_offset) {
    return retained && total_data_len > 0 && current_data_offset == 0 && topic && topic_len >= 0 &&
           retired_topic.size() == static_cast<size_t>(topic_len) &&
           retired_topic.compare(0, retired_topic.size(), topic,
                                 static_cast<size_t>(topic_len)) == 0;
}

// Device availability topic (LWT): <base>/status -> "online"/"offline".
inline std::string availability_topic(const std::string& base) {
    return base + "/status";
}

// The value template every X10A entity reads its state with. The firmware states absence BY
// absence: a withheld, unread or unpopulated row is missing from <base>/x10a, and a whole register
// page can be missing too (held-over outdoor pages, an unfitted second outdoor unit). Home
// Assistant does not turn that gap into `unknown` by itself. A subscripted missing key renders the
// non-strict template to an empty string and logs a warning. A numeric MQTT sensor ("Ignore empty
// state") and a binary sensor ignore that empty string, so they keep showing their LAST value as if
// it were current; a text sensor shows an empty state instead. A missing group raises a template
// error: every entity keeps its last value, and HA logs an error on every X10A message.
// `.get(…, {})` and `.get(…, 'None')` never touch an undefined value, and the literal `None` is
// HA's PAYLOAD_NONE, which MQTT sensors (before any numeric or text handling) and binary sensors
// map to `unknown` (`_update_state` in homeassistant/components/mqtt/sensor.py and the state
// handler in binary_sensor.py, Home Assistant core dev branch as of 2026-10-08). Quoted strings
// keep a digit-leading slug such as "2way_valve…" valid. test_discovery pins that no converter text
// is the literal "None", which would otherwise read `unknown` too.
inline void append_x10a_value_template(std::string& j, const std::string& group, const char* key) {
    j += "{{ value_json.get('";
    j += group;
    j += "', {}).get('";
    j += key;
    j += "', 'None') }}";
}

// Discovery config JSON for one X10A value. `state_topic` is the shared X10A grouped-JSON topic;
// the value_template reads this value's group + object out of it (append_x10a_value_template
// above). `avail_topic` ties the sensor to device availability. `node` is the stable installation
// id (logic/ha_device.hpp) and `board_id` this board's own MAC-derived id — see device_json() for
// why the device carries both.
inline std::string discovery_config(const std::string& node, const std::string& board_id,
                                    const std::string& state_topic,
                                    const std::string& avail_topic, const ValueDef& def) {
    const std::string obj   = object_id(def.label);
    const std::string group = group_for_page(def.reg);
    const RowMetadata meta  = metadata_for_row(def);
    std::string j = "{";
    // name/uniq_id are the ENTITY identity and carry the group (legacy-221); `obj` below is the
    // STATE key and must not — it is what mqtt_group.hpp nests and what VictoriaMetrics is keyed on
    // (legacy-217).
    j += "\"name\":\"";       j += entity_name(def); j += "\",";
    j += "\"uniq_id\":\"";
    j += node;
    j += ha_entity_separator(node);
    j += row_object_id(def);
    j += "\",";
    json_append_literal_string_member(j, "\"stat_t\":\"", state_topic);
    j += "\"val_tpl\":\"";
    append_x10a_value_template(j, group, obj.c_str());
    j += "\",";
    append_x10a_availability(j, avail_topic, state_topic);
    // A binary row's state is the number 1/0 (logic/convert.hpp), which the template renders as
    // "1"/"0" — so pl_on/pl_off must be spelled out; HA's defaults are "ON"/"OFF"
    // and would leave every one of these entities stuck at `unknown`. No unit / device_class /
    // state_class: every 300-307 row is dataType -1, so unit and dc are empty here anyway, and a
    // meaningful HA device_class (running / problem / heat) is a per-LABEL domain judgement —
    // exactly the kind of guess that produced legacy-35–legacy-39 — so it is deliberately left
    // unset rather than inferred.
    if (conv_is_binary(def.conv)) { j += "\"pl_on\":\"1\",\"pl_off\":\"0\","; }
    if (meta.unit[0]) {
        j += "\"unit_of_meas\":\"";
        j += meta.unit;
        j += "\",";
    }
    if (meta.device_class[0]) {
        j += "\"dev_cla\":\"";
        j += meta.device_class;
        j += "\",";
    }
    if (meta.measurement) j += "\"stat_cla\":\"measurement\",";
    j += device_json(node, board_id);
    j += "}";
    return j;
}

// ── Retired HomeHub Modbus entities ──────────────────────────────────────────────────────────────
// Firmware through v1.0.0-dev.257 emitted exactly these 27 discovery topics. This is an immutable
// migration ledger, not a view of today's HomeHub register catalog: later telemetry rows were never
// announced by those builds and a future catalog edit must neither add nor rename a tombstone.
// Store the already-normalised component + object id literals that were actually written to MQTT;
// deriving either from a current label/kind would silently make the cleanup target move over time.
struct RetiredModbusHaSensor {
    const char* component;
    const char* object_id;
};

inline constexpr RetiredModbusHaSensor RETIRED_MODBUS_HA_SENSORS[] = {
    {"sensor", "unit_abnormality"},
    {"sensor", "unit_abnormality_code"},
    {"sensor", "unit_abnormality_sub_code"},
    {"binary_sensor", "circulation_pump_running"},
    {"sensor", "3_way_valve"},
    {"binary_sensor", "dhw_normal_operation"},
    {"binary_sensor", "space_heating_cooling_normal_operation"},
    {"sensor", "leaving_water_temperature_phe"},
    {"sensor", "leaving_water_temperature_buh"},
    {"sensor", "return_water_temperature"},
    {"sensor", "domestic_hot_water_temperature"},
    {"sensor", "outside_air_temperature"},
    {"sensor", "liquid_refrigerant_temperature"},
    {"sensor", "remote_controller_room_temperature_main"},
    {"sensor", "flow_rate"},
    {"sensor", "heat_pump_power_consumption"},
    {"sensor", "leaving_water_main_heating_setpoint"},
    {"sensor", "leaving_water_main_cooling_setpoint"},
    {"sensor", "operation_mode"},
    {"binary_sensor", "space_heating_cooling_on_off"},
    {"sensor", "room_thermostat_control_heating_setpoint_main"},
    {"sensor", "room_thermostat_control_cooling_setpoint_main"},
    {"binary_sensor", "quiet_mode_operation"},
    {"sensor", "dhw_reheat_setpoint"},
    {"sensor", "smart_grid_operation_mode"},
    {"sensor", "power_limit_during_recommended_on_buffering"},
    {"sensor", "general_power_limit"},
};
inline constexpr int RETIRED_MODBUS_HA_SENSOR_COUNT =
    sizeof(RETIRED_MODBUS_HA_SENSORS) / sizeof(RETIRED_MODBUS_HA_SENSORS[0]);
static_assert(RETIRED_MODBUS_HA_SENSOR_COUNT == 27,
              "the v1.0.0-dev.257 HomeHub discovery ledger is immutable");

inline std::string retired_modbus_discovery_topic(const std::string&           prefix,
                                                  const std::string&           x10a_node,
                                                  const RetiredModbusHaSensor& sensor) {
    const std::string node = modbus_entity_node_id(x10a_node);
    return prefix + "/" + sensor.component + "/" + node + "/" + sensor.object_id + "/config";
}

// ── DERIVED companion entities ───────────────────────────────────────────────────────────────────
// A companion is a field the bridge PUBLISHES but the catalog does not contain: today, the numeric
// error_active/warning_active pair beside a textual conv-203 error class (logic/fault_state.hpp,
// legacy-209 defect 4). It lives in the same group object as the row it is derived from, so its
// JSON key needs no prefix — but HA entity ids share one flat namespace across groups, and a
// profile carries an error class on BOTH the outdoor and the hydronic page, so the entity id and
// name are scoped by the group. `<group>_<key>` and "<Group> <Name>": outdoor_state_error_active,
// "Outdoor State Error Active".
//
// Always a binary_sensor with an explicit pl_on "1" / pl_off "0" — the state is the NUMBER 1/0, and
// HA's defaults are "ON"/"OFF", which is what parked every bit-flag entity at `unknown` before the
// split. device_class "problem" is HA's own semantics for "on means something is wrong" and says
// nothing about the plant, so it is not the kind of per-label domain guess ha_component
// deliberately declines to make for the catalog rows.
inline std::string companion_object_id(const std::string& group, const char* key) {
    return scoped_object_id(group, key);   // same rule as a catalog row's id — see row_object_id
}

inline std::string companion_discovery_topic(const std::string& prefix, const std::string& node,
                                             const std::string& group, const char* key) {
    return prefix + "/binary_sensor/" + node + "/" + companion_object_id(group, key) + "/config";
}

inline std::string companion_discovery_config(const std::string& node, const std::string& board_id,
                                              const std::string& state_topic,
                                              const std::string& avail_topic,
                                              const std::string& group, const FaultCompanion& c) {
    const std::string obj = companion_object_id(group, c.key);
    std::string j = "{";
    j += "\"name\":\"";    j += group_display_name(group); j += ' '; j += c.name; j += "\",";
    j += "\"uniq_id\":\"";
    j += node;
    j += ha_entity_separator(node);
    j += obj;
    j += "\",";
    json_append_literal_string_member(j, "\"stat_t\":\"", state_topic);
    j += "\"val_tpl\":\"";
    append_x10a_value_template(j, group, c.key);
    j += "\",";
    append_x10a_availability(j, avail_topic, state_topic);
    j += "\"pl_on\":\"1\",\"pl_off\":\"0\",";
    j += "\"dev_cla\":\"problem\",";
    j += device_json(node, board_id);
    j += "}";
    return j;
}

} // namespace daik
