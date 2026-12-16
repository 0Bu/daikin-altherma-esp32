#pragma once
// THE HOMEHUB MODBUS STACK — a second, INDEPENDENT source of readings beside the X10A one
// (issue legacy-32). Its own task, its own cache, its own link state; it shares nothing with
// hp_poll.cpp but the heat pump it describes.
//
// That independence is the whole design (docs/MODBUS_PROTOCOL.md). The two links fail for entirely
// unrelated reasons — X10A at the cable, the pin or the framing; Modbus at the LAN, mDNS or the hub
// — so coupling them would let either failure mask the other. Pulled service cable: the HomeHub
// keeps reporting. LAN down: X10A keeps polling. Neither notices the other.
//
// It has no STEADY-STATE cost when absent: a fresh device performs one bounded automatic discovery
// before HTTP starts, persists that decision, and an empty address thereafter creates no task or
// traffic. The user may still run a manual search from the HomeHub dialog.
//
// The stack is READ-ONLY, and that is now a property of the code rather than of a guard: the
// register-54 actuator built for legacy-300 was REMOVED with the retirement of dynamic LWT
// actuation (legacy-294 — SHADOW is the terminal state of that epic). No Modbus write function code
// is issued anywhere in this firmware, there is no intent API, and there is no HTTP/MQTT/MCP write
// route. The observation-only prerequisites below use ordinary FC04 reads to establish normal
// space operation, its independent valve route and heating rather than cooling.
#include <cstddef>
#include <cstdint>
#include <string>
#include "hp_poll.hpp"      // CachedValue — the shared row shape, so /values needs no second type
#include "logic/config_model.hpp"
#include "logic/modbus.hpp"
#include "logic/modbus_comp_starts.hpp"
#include "logic/outdoor_evidence.hpp"

struct sockaddr_in;

namespace daik {

// Link diagnostics for /status.modbus and the MQTT heartbeat. `enabled` is runtime task existence
// and therefore requires a saved host.
struct ModbusStatus {
    bool          enabled   = false; // task active (a configured address is being polled)
    bool          connected = false; // current socket has committed a full cycle and is still live
    bool          discovering = false; // compatibility field; explicit UI search is request-local
    ModbusProfile profile     = ModbusProfile::Auto; // detected/active Modbus profile
    ModbusProfileBasis profile_basis =
        ModbusProfileBasis::Probing; // basis: probing, affirmative, fallback
    // These route flags fit the existing alignment gap before host on ESP32-S3. Keep status
    // snapshots at their existing size: HTTP and MQTT also copy this object on their task stacks.
    bool        space_route_known  = false;
    bool        space_route_active = false;
    std::string host;                // configured address ("" = disabled)
    int         port    = 0;
    int         unit_id = 0;
    uint32_t    rx_ok   = 0;           // successful register reads since boot
    uint32_t    rx_fail = 0;           // failed reads since boot
    int         values  = 0;           // rows in the cache after the last cycle
    // The current failure, not a historical counter. `last_error_code` is stable/localisable for the
    // UI; `last_error` is the complete human-readable /diag + Syslog wording. detail carries errno,
    // a Modbus exception code or an MbParse ordinal, and register carries the 1-based EKRHH offset.
    std::string last_error_code;
    std::string last_error;
    int         last_error_detail   = -1;
    int         last_error_register = 0;
    // HomeHub input register 53 says SPACE HEATING OR COOLING is in normal operation. Input 37
    // independently reports the valve route, while input 38 distinguishes heating from cooling.
    // `known` is false whenever the register did not answer this cycle, answered a sentinel or its
    // own successful reply is older than the seven-second project bound — an unknown gate must
    // never read as "inactive", which would look like an ordinary quiet plant.
    bool        plant_gate_known  = false;
    bool        plant_gate_active = false;
    bool        heating_mode_known  = false;
    bool        heating_mode_active = false;
    // Plant-side outdoor context from input register 44. Unlike the full value cache, this row is
    // refreshed in an explicit one-second batch in the same cycle as input 38, and is published
    // only while its own reply is recent in the current TCP session. It is optional evidence,
    // never a gate; replies for other registers do not renew its observation time.
    logic::OutdoorEvidence plant_outdoor;
};

// Start the stack. Creates the status mutex always (so /status can report `enabled:false` before any
// task exists) and the task only when the config enables it. Called once from app_main.
void mb_start();

// Complete the fresh-device one-shot discovery before httpd/background config writers start. No-op
// after any persisted result or explicit host save/delete, in safe mode, or without a LAN lease.
void mb_autodiscover_initial();

// Apply an already-staged enable decision after POST /set_hp. Starts the task if the HomeHub was
// just enabled, stops it if just disabled, and drops a cached socket when the address changed. The
// POD argument keeps the post-persistence cutover allocation-free and safe in the httpd task.
void mb_reconfigure(bool enabled) noexcept;

// Lock-free current durable target intent. Unlike ModbusStatus::enabled (worker lifetime), this
// flips synchronously after a successful settings save and is therefore the MQTT publication
// authority.
bool mb_target_enabled() noexcept;

// Lock-free acknowledgement for OTA heap ownership. True means no HomeHub cycle is inside
// its Config/DNS/socket/vector allocation region; a disabled/non-started task is quiescent too.
bool mb_network_quiesced();

enum class MbDiscoveryResult : uint8_t {
    Found,
    NotFound,
    Unresolved,
    ServiceError,
    Truncated,
};

// Run the bounded mDNS search used by the HomeHub dialog's explicit Search button. This does not
// modify configuration or the running Modbus link: Found returns a numeric IPv4 for the form,
// and only a later POST /set_hp save makes it persistent. NotFound indicates a clean browse with
// no homehub-* responder; Unresolved indicates a matching responder whose IPv4 lookup failed;
// ServiceError indicates mDNS itself failed; Truncated means a full result list may omit the hub.
MbDiscoveryResult mb_discover_homehub(std::string& found);

// Thread-safe snapshot of the link state.
ModbusStatus mb_status();

// Allocation-free target check helpers for save preflight (http_config.cpp).
bool mb_resolve_host(const char* host, int port, struct ::sockaddr_in& out) noexcept;
bool mb_is_connected() noexcept;

// Standalone observed compressor start snapshot (FC04 Input 31 rising edges). Kept out of
// ModbusStatus so values/status callers do not widen unrelated snapshot stack frames.
logic::ModbusCompStartsSnapshot mb_comp_starts_snapshot() noexcept;

// Thread-safe snapshot copy of the HomeHub value cache. Returns the count written. Rows carry the
// same CachedValue shape as the X10A cache, so /values and the browser need no second row type;
// `reg` is the synthetic def::HOMEHUB_GROUP_REG and `off` the EKRHH offset, which is what
// logic/homehub_map.hpp pairs on.
//
// `live` reports whether the LINK was still up once the copy had been taken AND whether the cache
// was committed by that same TCP session. Rows come from its latest full cycle; the age bound
// includes the full/fast request budgets as well as the poll delays. A separate reply-age bound
// expires a stalled worker even when no cache revision changes. A caller that
// publishes them must honour `live`: false means the rows may predate a disconnect/reconnect and
// the snapshot must not be served. It is an out-param rather than a separate mb_status() call
// because that separate call is exactly the race — the cache and link state are behind two mutexes,
// so only the accessor can tie them into one generation-checked answer.
size_t mb_values_snapshot(CachedValue* out, size_t max, bool& live);

// Allocation-free check of the exact snapshot liveness rule, for periodic expiry publication.
bool mb_values_live();

// The cache's upper bound (def::ALTHERMA4_REG_COUNT) — callers size their snapshot buffer from
// this.
size_t mb_values_capacity();

// Active/detected Modbus profile (Auto, HomeHub, Altherma4).
ModbusProfile mb_active_profile();

// Has the running Modbus task observed OTA's lock-free quiesce request and left its allocation-rich
// cycle? True also when no Modbus task exists, because there is then no cycle for OTA to wait on.
bool hp_modbus_ota_quiesced();

// Identity / revision counter for committed Modbus value cache updates.
// Increments on each cache update, clear, or session reset.
uint32_t mb_cache_generation();

// True when `generation` still matches the active HomeHub target generation.
bool mb_target_generation_matches(uint32_t generation) noexcept;

}  // namespace daik
