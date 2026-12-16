// THE HOMEHUB MODBUS STACK: transport + poll task + cache, a second INDEPENDENT source beside the
// X10A one (hp_modbus.hpp, docs/MODBUS_PROTOCOL.md). READ-ONLY: this file issues no Modbus write
// function code at all. The register-54 actuator that legacy-300 built here was removed when
// dynamic LWT actuation was retired (legacy-294), so "no write" is a property of the code, not of a
// guard around it.
//
// Everything here is owned by ONE task (mb_task, below) exactly as hp_poll owns the X10A UART, and
// other tasks see only the mutex-guarded snapshots. The socket is opened once and reused; any read
// failure closes it so the next cycle reconnects — the self-healing shape hp_comm.cpp uses for the
// UART, applied to a socket.
//
// The task exists only while a saved address is active. A fresh device performs one bounded search
// before HTTP starts and persists even a miss; after that, empty configuration creates no task,
// socket, mDNS browse or HomeHub traffic. The dialog can still trigger a manual search.
#include <atomic>

#include "hp_modbus.hpp"
#include "checkup.hpp"
#include "config.hpp"
#include "logic/task_failure.hpp"
#include "def/homehub.hpp"
#include "diag_log.hpp"
#include "history.hpp"
#include "logic/history_persist.hpp" // allocation-free target fingerprint at source cutover
#include "net.hpp"
#include "ota_update.hpp"
#include "stack_watch.hpp"
#include "logic/detect_backoff.hpp" // the SAME backoff the X10A sweep uses on a silent bus
#include "logic/homehub_map.hpp"    // the concept a register pairs on
#include "logic/modbus_plan.hpp"    // WHICH requests a cycle issues — batching + the gate cadence
#include "logic/modbus_profile.hpp" // auto-detection state machine and extended registers
#include "logic/modbus_snapshot.hpp" // a cache is live only for the TCP session that committed it
#include "logic/x10a_snapshot.hpp"   // allocation-free in-place cache commit helper

#include "esp_netif.h"
#include "esp_netif_ip_addr.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "mdns.h"
#include "freertos/FreeRTOS.h"
#include "task_config.hpp" // TASK_PRIO_* — the firmware-wide priority table
#include "freertos/semphr.h"
#include "rtos_guard.hpp" // SemGuard — the ONE unwind-safe mutex guard
#include "freertos/task.h"
#include <sys/socket.h>
#include <netdb.h>
#include <fcntl.h>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <exception>
#include <new>
#include <string>
#include <vector>
#include "logic/ota_quiesce.hpp"
#include "ota_update.hpp"

namespace daik {

static constexpr size_t
    kMaxModbusCachedValues = def::HOMEHUB_REG_COUNT > def::ALTHERMA4_REG_COUNT
                                 ? static_cast<size_t>(def::HOMEHUB_REG_COUNT)
                                 : static_cast<size_t>(def::ALTHERMA4_REG_COUNT);

// Whole-reply budget for one register read. Each recv CALL is bounded by SO_RCVTIMEO below; this
// bounds the reassembly of the entire ADU, which is the part the Task Watchdog cares about (the
// poll task resets once per register, so one read must stay well inside the 20 s TWDT budget).
static constexpr int MB_READ_TIMEOUT_MS = 1500;
// send() can use one timeout; a final recv() can overrun the whole-reply deadline by one timeout.
// Allow that declared transport path while expiring a worker that makes no more network progress.
static constexpr uint32_t MB_REQUEST_BUDGET_MS = 3 * MB_READ_TIMEOUT_MS;
static constexpr uint32_t MB_REPLY_MAX_AGE_S =
    (MB_REQUEST_BUDGET_MS + 2 * POLL_INTERVAL_S * 1000 + 999) / 1000;
// The observed LAN advertises well over 20 HTTP services, while the old browse capped its result
// list at 20. Since mDNS ordering is not stable, that could omit a perfectly healthy HomeHub. Keep
// enough headroom for a busy home LAN and repeat a missed multicast query a few times, but stop the
// explicit button-triggered search after one bounded request.
static constexpr int MB_DISCOVERY_MAX_RESULTS = 64;
static constexpr int MB_DISCOVERY_ATTEMPTS    = 3;
static constexpr int MB_DISCOVERY_RETRY_MS    = 1000;
// Browse plus all missing A records share one attempt budget, not one timeout per responder.
static constexpr int MB_DISCOVERY_ATTEMPT_MS = 5000;

// ── Link state (read by /status + heartbeat)
// ──────────────────────────────────────────────────────
static SemaphoreHandle_t s_mtx = nullptr;       // guards s_status; created in mb_init()
static ModbusStatus      s_status;              // guarded by s_mtx
static uint32_t          s_link_generation = 0; // guarded by s_mtx; zero = no connected session yet
static int64_t           s_last_reply_ms = -1;  // guarded by s_mtx; this session's last valid reply
static bool    s_poll_observed        = false; // guarded by s_mtx; last attempted cycle completed
static int64_t s_full_cache_status_ms = -1;    // guarded by s_mtx; exact cache commit time mirror
static int64_t s_plant_gate_ms        = -1;    // guarded by s_mtx; successful input53 reply time
static int64_t s_space_route_ms       = -1;    // guarded by s_mtx; successful input37 reply time
static int64_t s_heating_mode_ms      = -1;    // guarded by s_mtx; successful input38 reply time
static int64_t s_plant_outdoor_ms     = -1;    // guarded by s_mtx; successful input44 reply time

static logic::ModbusCompStartsTracker s_comp_starts;              // guarded by s_mtx
static bool                           s_comp_starts_fast = false; // guarded by s_mtx

// ── Poll-task-owned socket state (no lock — single owner, exactly like hp_comm.cpp's s_rx/s_tx)
// ─────
static int         s_sock = -1; // open socket, or -1
static uint16_t    s_txn  = 0;  // Modbus transaction id (echoed by the reply; wraps freely)
static std::string s_req_host;  // the configured host this socket is for
static int         s_req_port = 0;
static int         s_unit     = 0;     // Modbus unit id addressed on this socket
static bool        s_have_req = false; // whether s_req_* describe the current socket
// The read cadence (logic/modbus_plan.hpp). Tick 0 is a FULL cycle, so a session that has just
// opened publishes the whole map rather than only the fast gate/context batches — which is why
// mb_session_reset() zeroes it on every new socket rather than letting it run across sessions.
static uint32_t s_cycle_tick = 0;
// Per-batch fallback to single-register reads. A Modbus EXCEPTION is a valid reply about ONE
// register, but a batched request cannot say which of its registers it was about — so a batch that
// excepts is re-read register by register, and stays that way for the SESSION. Sticky rather than
// per-cycle because the usual cause is permanent for this hub configuration (a register the unit
// does not implement); re-probing it as a batch every cycle would pay the exception forever and
// still fall back. Cleared on reconnect: a different hub, or the same hub reconfigured, deserves
// the cheap plan again.
static bool s_batch_split[def::ALTHERMA4_REG_COUNT] = {false};
// Currently detected or active Modbus profile. Starts in Auto, transitions affirmatively to
// Altherma4 on valid water pressure on probe register 79, or to HomeHub on Modbus Exception 02,
// sentinel unsupported, or bounded fallback on transient/unavailable/value retries. Managed
// across sessions by logic::ModbusProbeTracker.
static std::atomic<ModbusProfile> s_active_profile{ModbusProfile::Auto};
static logic::ModbusProbeTracker  s_probe_tracker;

// ── The value cache — this stack's own, deliberately NOT hp_poll's ──────────────────────────────
// Two independent sources need two caches: sharing one would mean a dead X10A bus wipes the HomeHub
// readings on its next commit, which is precisely the coupling this design exists to avoid.
static SemaphoreHandle_t        s_cache_mtx = nullptr;
static std::vector<CachedValue> s_cache;
static uint32_t s_cache_generation = 0; // guarded by s_cache_mtx; session that committed s_cache
static uint32_t s_cache_target_generation =
    0; // guarded by s_cache_mtx; configured HomeHub identity
static int64_t s_cache_commit_ms =
    -1; // guarded by s_cache_mtx; timestamp of last successful commit

// Task handle + the connect backoff. s_task is read/written under s_mtx so a /set_hp that lands
// while the old task is retiring cannot race it into starting two tasks. Discovery is never part of
// this loop; normal connect failures reuse the X10A sweep's host-tested policy.
static TaskHandle_t  s_task = nullptr;
static DetectBackoff s_backoff;
// The HTTP task never mutates s_backoff: it bumps the target generation and sends an atomic
// one-shot; the poll task alone consumes that request and resets its own backoff. This mirrors
// hp_poll.cpp and removes the former plain-int data race. The generation also invalidates a
// cycle/cache that belongs to the previous HomeHub before the poll task has had time to close that
// socket.
static std::atomic<int64_t>  s_next_try_us{0};
static std::atomic<bool>     s_reconfigure_reset{false};
static std::atomic<bool>     s_mb_task_running{false};
static std::atomic<bool>     s_ota_quiesced{false};
static std::atomic<uint32_t> s_mb_cache_revision{1};
static std::atomic<uint32_t> s_target_generation{1};
// Mirrors the persisted HomeHub enable decision. /set_hp stages this bool before its durable write,
// then mb_reconfigure() installs it without copying the string-owning Config after that boundary.
static std::atomic<bool> s_target_enabled{false};
static std::atomic<bool> s_network_quiesced{true};
static_assert(std::atomic<bool>::is_always_lock_free,
              "HomeHub network quiesce acknowledgement must remain allocation- and lock-free");

// Claim the allocation-rich part of one HomeHub cycle. OTA raises its flag first and then waits
// for this acknowledgement; the recheck immediately after construction closes the opposite race.
// The destructor restores quiescence even when the task's exception boundary catches an OOM.
struct MbNetworkActivity {
    MbNetworkActivity() { s_network_quiesced.store(false, std::memory_order_release); }
    ~MbNetworkActivity() { s_network_quiesced.store(true, std::memory_order_release); }
};

using logic::MbFailure;
using logic::MbFailureType;

// RAII guard around s_mtx (same idiom as hp_poll.cpp/config.cpp): releases on unwind so a
// std::bad_alloc thrown while copying strings out never strands the mutex.
namespace {
// The ONE unwind-safe mutex guard, shared by every file in this firmware (main/rtos_guard.hpp).
// This used to be a private copy here; nine of them had drifted into two different shapes.
using Lock = SemGuard;
} // namespace

static uint32_t mb_reply_age_locked() {
    return logic::modbus_observation_age_s(s_last_reply_ms, esp_timer_get_time() / 1000);
}

static void reset_observation_times_locked() {
    s_full_cache_status_ms = -1;
    s_plant_gate_ms        = -1;
    s_space_route_ms       = -1;
    s_heating_mode_ms      = -1;
    s_plant_outdoor_ms     = -1;
}

// ── Status writers. Strings are built BY THE CALLER and swapped in (noexcept) so nothing allocates
// under the lock — the rule hp_poll.cpp's commit follows for exactly the same reason.
// ──────────────
static bool status_target(std::string host, int port, int unit, bool discovering,
                          uint32_t expected_target_generation = 0) {
    Lock lk(s_mtx);
    if (expected_target_generation != 0 &&
        s_target_generation.load(std::memory_order_acquire) != expected_target_generation)
        return false;
    // Only a target change starts a new failure episode. Retrying the SAME target preserves the
    // active error across DNS/connect attempts so /status never drops the current fault mid-retry
    // and consecutive identical failures emit one diagnostic line per episode.
    if (s_status.host != host || s_status.port != port || s_status.unit_id != unit) {
        s_status.last_error_code.clear();
        s_status.last_error.clear();
        s_status.last_error_detail   = -1;
        s_status.last_error_register = 0;
    }
    s_status.host.swap(host);
    s_status.port        = port;
    s_status.unit_id     = unit;
    s_status.discovering = discovering;
    s_status.connected   = false;
    s_last_reply_ms      = -1;
    s_poll_observed      = false;
    reset_observation_times_locked();
    return true;
}
static bool status_error(std::string code, std::string msg, int detail = -1, int reg = 0,
                         bool link_down = true, uint32_t expected_target_generation = 0) {
    // `msg` is swapped under the mutex, so preserve the line to be logged in a fixed buffer first.
    // Logging while holding s_mtx would invert the status/diag mutex order and invite a deadlock.
    char log_line[192];
    std::snprintf(log_line, sizeof(log_line), "%s", msg.c_str());
    bool changed = false;
    {
        Lock lk(s_mtx);
        if (expected_target_generation != 0 &&
            s_target_generation.load(std::memory_order_acquire) != expected_target_generation)
            return false;
        changed = s_status.last_error_code != code || s_status.last_error != msg ||
                  s_status.last_error_detail != detail || s_status.last_error_register != reg;
        if (link_down) s_status.connected = false;
        s_status.discovering         = false;
        s_status.last_error_detail   = detail;
        s_status.last_error_register = reg;
        s_status.last_error_code.swap(code);
        s_status.last_error.swap(msg);
    }
    // One line per transition, not one per one-second retry. A clean poll clears the current error,
    // so the same fault is logged again if it genuinely returns after recovery.
    if (changed) diag_printf("modbus: %s\n", log_line);
    return true;
}

static bool status_recovered(uint32_t expected_target_generation = 0) {
    bool recovered = false;
    {
        Lock lk(s_mtx);
        if (expected_target_generation != 0 &&
            s_target_generation.load(std::memory_order_acquire) != expected_target_generation)
            return false;
        recovered = !s_status.last_error_code.empty() || !s_status.last_error.empty();
        s_status.last_error_code.clear();
        s_status.last_error.clear();
        s_status.last_error_detail   = -1;
        s_status.last_error_register = 0;
    }
    if (recovered) diag_printf("modbus: communication recovered\n");
    return true;
}

// A successful TCP connect starts a new SESSION, but does not make the old cache live. The link
// only becomes `connected` after this session has committed its first poll below. Reserving
// generation zero makes a pre-first-poll cache impossible to mistake for current even on the first
// connection.
static bool status_socket_open(std::string host, int port, int unit,
                               uint32_t expected_target_generation) {
    // A NEW SESSION STARTS A NEW READ CADENCE. Tick 0 is a full cycle, so the first poll of this
    // socket publishes the whole map instead of only the fast batches; and the per-batch fallback
    // to single reads is forgotten, because the reason for it (a register this hub does not
    // implement) is a property of the peer we may have just stopped talking to.
    s_cycle_tick = 0;
    for (bool& split : s_batch_split) split = false;
    const uint32_t      now_s = static_cast<uint32_t>(esp_timer_get_time() / 1000000ULL);
    const ModbusProfile prof  = s_probe_tracker.on_socket_open(host, port, unit, now_s);
    s_active_profile.store(prof, std::memory_order_release);
    Lock lk(s_mtx);
    if (s_target_generation.load(std::memory_order_acquire) != expected_target_generation)
        return false;
    s_status.host.swap(host);
    s_status.port      = port;
    s_status.unit_id   = unit;
    s_status.connected = false;
    s_last_reply_ms    = -1;
    s_poll_observed    = false;
    reset_observation_times_locked();
    s_status.discovering   = false;
    s_status.profile       = prof;
    s_status.profile_basis = s_probe_tracker.profile_basis;
    if (++s_link_generation == 0) ++s_link_generation; // zero stays the "no session" sentinel
    return true;
}

// ── Address resolution ──────────────────────────────────────────────────────────────────────────
// A ".local" name is resolved over mDNS (mdns_query_a wants the bare label, no ".local"); anything
// else — a dotted IP or an ordinary DNS hostname — goes through getaddrinfo. IPv4 only (the HomeHub
// is a LAN device and this whole path is trusted-LAN).
[[gnu::noinline]] bool mb_resolve_host(const char* host, int port,
                                       struct sockaddr_in& out) noexcept {
    memset(&out, 0, sizeof(out));
    if (!host || host[0] == '\0' || port < 1 || port > 65535) return false;
    out.sin_family                = AF_INET;
    out.sin_port                  = htons(static_cast<uint16_t>(port));
    static const char dot_local[] = ".local";
    const size_t      ll          = sizeof(dot_local) - 1;
    const size_t      host_len    = std::strlen(host);
    if (host_len > ll && std::strcmp(host + host_len - ll, dot_local) == 0) {
        char         name[256];
        const size_t label_len = host_len - ll;
        if (label_len >= sizeof(name)) return false;
        std::memcpy(name, host, label_len);
        name[label_len] = '\0';
        esp_ip4_addr_t a{};
        if (mdns_query_a(name, 2000, &a) != ESP_OK) return false;
        out.sin_addr.s_addr = a.addr;
        return true;
    }
    addrinfo hints{};
    hints.ai_family   = AF_INET;
    hints.ai_socktype = SOCK_STREAM;
    addrinfo* res     = nullptr;
    char      portbuf[8];
    std::snprintf(portbuf, sizeof(portbuf), "%d", port);
    if (getaddrinfo(host, portbuf, &hints, &res) != 0 || res == nullptr) return false;
    memcpy(&out, res->ai_addr, sizeof(sockaddr_in));
    out.sin_port = htons(static_cast<uint16_t>(port)); // keep the requested port explicitly
    freeaddrinfo(res);
    return true;
}

static bool resolve_host(const std::string& host, int port, sockaddr_in& out) {
    return mb_resolve_host(host.c_str(), port, out);
}

// mDNS-discover a HomeHub: browse _http._tcp (the service EKRHH advertises, guide §2.5), keep the
// first responder whose hostname is "homehub-*" (logic/modbus.hpp is_homehub_hostname — this browse
// also hears OUR OWN _http advert and unrelated HTTP devices, so the filter is mandatory), and take
// its first IPv4. `found` returns that numeric address for this session and /status — discovery
// uses the mDNS name to IDENTIFY the HomeHub, but the editable Host field must show the resolved
// IP. Distinguish a service failure (ESP-mDNS error) and an unresolved matching homehub-* responder
// from a clean browse with no HomeHub so boot does not permanently mark initial discovery "done"
// when mDNS or IPv4 resolution failed.
static MbDiscoveryResult discover_homehub(std::string& found) {
    const int64_t  deadline_us = esp_timer_get_time() + MB_DISCOVERY_ATTEMPT_MS * 1000;
    mdns_result_t* results     = nullptr;
    if (mdns_query_ptr("_http", "_tcp", 3000, MB_DISCOVERY_MAX_RESULTS, &results) != ESP_OK)
        return MbDiscoveryResult::ServiceError;
    bool ok         = false;
    int  matches    = 0;
    int  responders = 0;
    for (mdns_result_t* r = results; r != nullptr; r = r->next) {
        responders++;
        const char* name = r->hostname ? r->hostname : r->instance_name;
        if (name == nullptr || !is_homehub_hostname(name)) continue;
        matches++;
        if (ok) continue; // keep counting (to warn on multiples) but commit to the first match
        // Take the A RECORD, not the serial-derived hostname. The request that started discovery
        // had an empty Host field; once discovery succeeds that field must contain the concrete IP
        // the user can see, copy and diagnose. A result without an embedded A record gets one
        // explicit query before it is rejected.
        for (mdns_ip_addr_t* a = r->addr; a != nullptr; a = a->next) {
            if (a->addr.type == ESP_IPADDR_TYPE_V4 && a->addr.u_addr.ip4.addr != 0) {
                found = mb_ipv4_string(IP2STR(&a->addr.u_addr.ip4));
                ok    = !found.empty();
                break;
            }
        }
        if (!ok) {
            esp_ip4_addr_t a4{};
            const int64_t  remaining_ms = (deadline_us - esp_timer_get_time()) / 1000;
            const int      lookup_ms = remaining_ms > 2000 ? 2000 : static_cast<int>(remaining_ms);
            if (lookup_ms > 0 && mdns_query_a(name, lookup_ms, &a4) == ESP_OK && a4.addr != 0) {
                found = mb_ipv4_string(IP2STR(&a4));
                ok    = !found.empty();
            }
        }
    }
    mdns_query_results_free(results);
    // Several hubs on one LAN is unusual. Both automatic and manual discovery deliberately use the
    // first one that RESOLVED and say so, rather than silently picking among them. Gated on `ok` —
    // with nothing resolved there is no address to print, and "using " followed by nothing is
    // noise.
    if (ok && matches > 1)
        diag_printf("modbus: %d HomeHubs discovered via mDNS — using %s\n", matches, found.c_str());
    if (ok) return MbDiscoveryResult::Found;
    if (matches > 0) return MbDiscoveryResult::Unresolved;
    if (responders >= MB_DISCOVERY_MAX_RESULTS) return MbDiscoveryResult::Truncated;
    return MbDiscoveryResult::NotFound;
}

static MbDiscoveryResult discover_homehub_bounded(std::string& found, const char* origin) {
    bool any_clean_miss = false;
    bool saw_unresolved = false;
    bool saw_truncated  = false;
    for (int attempt = 1; attempt <= MB_DISCOVERY_ATTEMPTS; attempt++) {
        found.clear();
        const MbDiscoveryResult res = discover_homehub(found);
        if (res == MbDiscoveryResult::Found) {
            // The success line contains a private LAN IP and is covered by logic/redact.hpp.
            diag_printf("modbus: %s mDNS search found gateway %s\n", origin, found.c_str());
            return MbDiscoveryResult::Found;
        }
        if (res == MbDiscoveryResult::Unresolved) saw_unresolved = true;
        if (res == MbDiscoveryResult::NotFound) any_clean_miss = true;
        if (res == MbDiscoveryResult::Truncated) saw_truncated = true;
        if (attempt < MB_DISCOVERY_ATTEMPTS) {
            if (res == MbDiscoveryResult::ServiceError) {
                diag_printf("modbus: %s mDNS %d/%d service error; retrying\n", origin, attempt,
                            MB_DISCOVERY_ATTEMPTS);
            } else if (res == MbDiscoveryResult::Unresolved) {
                diag_printf("modbus: %s mDNS %d/%d HomeHub IPv4 unresolved; retrying\n", origin,
                            attempt, MB_DISCOVERY_ATTEMPTS);
            } else if (res == MbDiscoveryResult::Truncated) {
                diag_printf("modbus: %s mDNS %d/%d hit %d-result limit; retrying\n", origin,
                            attempt, MB_DISCOVERY_ATTEMPTS, MB_DISCOVERY_MAX_RESULTS);
            } else {
                diag_printf("modbus: %s mDNS %d/%d found no HomeHub; retrying\n", origin, attempt,
                            MB_DISCOVERY_ATTEMPTS);
            }
            vTaskDelay(pdMS_TO_TICKS(MB_DISCOVERY_RETRY_MS));
        }
    }
    if (saw_unresolved) {
        diag_printf("modbus: %s mDNS saw HomeHub but IPv4 resolution failed after %d attempts\n",
                    origin, MB_DISCOVERY_ATTEMPTS);
        return MbDiscoveryResult::Unresolved;
    }
    if (saw_truncated) {
        diag_printf("modbus: %s mDNS reached the %d-result limit without finding a HomeHub\n",
                    origin, MB_DISCOVERY_MAX_RESULTS);
        return MbDiscoveryResult::Truncated;
    }
    if (!any_clean_miss) {
        diag_printf("modbus: %s mDNS search failed after %d attempts\n", origin,
                    MB_DISCOVERY_ATTEMPTS);
        return MbDiscoveryResult::ServiceError;
    }
    diag_printf("modbus: no HomeHub via %s mDNS after %d attempts\n", origin,
                MB_DISCOVERY_ATTEMPTS);
    return MbDiscoveryResult::NotFound;
}

MbDiscoveryResult mb_discover_homehub(std::string& found) {
    return discover_homehub_bounded(found, "manual");
}

void mb_autodiscover_initial() {
    if (!config_modbus_should_search(config())) return;
    // A stored settings blob this build could not use (a newer layout after a rollback, damage, a
    // read error) leaves the running config on the fallback, whose pending search decision is not
    // the owner's. Persisting its outcome would replace that blob with the fallback image, so skip
    // the search entirely rather than spend it on a result that may not be written. The decision
    // stays pending and runs on the first networked boot after an explicit save.
    if (config_stored_blob_unreadable()) {
        diag_printf("modbus: initial search skipped; stored config unreadable\n");
        return;
    }
    // Do not consume the one-shot decision in the captive portal or before a LAN lease exists. The
    // next networked boot is still the device's first meaningful opportunity to see the HomeHub.
    const uint32_t lease_generation = net_lease_generation();
    if (!net_is_up()) {
        diag_printf("modbus: initial mDNS search deferred — no LAN lease\n");
        return;
    }

    std::string             found;
    const MbDiscoveryResult res = discover_homehub_bounded(found, "initial");
    // An interrupted mDNS browse can complete successfully with an empty result.
    if (!net_is_up() || net_lease_generation() != lease_generation) {
        diag_printf("modbus: LAN changed during initial mDNS search; deferred to next boot\n");
        return;
    }
    if (res != MbDiscoveryResult::Found && res != MbDiscoveryResult::NotFound) {
        diag_printf("modbus: initial mDNS search inconclusive; deferred to next boot\n");
        return;
    }
    const bool ok = (res == MbDiscoveryResult::Found);
    // This function is called before http_start(), so config_save's whole-blob write cannot race a
    // web save. Persist the decision even on a clean miss: later hubs are configured manually and
    // boot never becomes a continuous multicast scan loop.
    Config c = config();
    if (!config_modbus_should_search(c)) return;
    c.mb_discovery_done = true;
    if (ok) c.mb_host = found;
    if (!config_save(c)) {
        diag_printf("modbus: initial discovery save failed; HomeHub off\n");
        return;
    }
    if (ok)
        diag_printf("modbus: initial HomeHub address saved\n");
    else
        diag_printf("modbus: initial search found no HomeHub; future search manual\n");
}

// Non-blocking connect with a select() timeout (the tcp_port_probe idiom from http_config.cpp),
// then return to blocking with a per-read SO_RCVTIMEO for mb_read's recv loop. Returns the socket
// or -1; `out_err` preserves the error from the call that ACTUALLY failed (close() may change
// errno).
static int connect_socket(const sockaddr_in& addr, int timeout_ms, int& out_err) {
    out_err  = 0;
    int sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock < 0) {
        out_err = errno;
        return -1;
    }
    const int flags = fcntl(sock, F_GETFL, 0);
    if (flags < 0 || fcntl(sock, F_SETFL, flags | O_NONBLOCK) < 0) {
        out_err = errno;
        close(sock);
        return -1;
    }
    int r = connect(sock, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr));
    if (r < 0 && errno == EINPROGRESS) {
        fd_set w;
        FD_ZERO(&w);
        FD_SET(sock, &w);
        timeval tv{timeout_ms / 1000, (timeout_ms % 1000) * 1000};
        r = select(sock + 1, nullptr, &w, nullptr, &tv);
        if (r > 0) {
            int       so_err = 0;
            socklen_t l      = sizeof(so_err);
            if (getsockopt(sock, SOL_SOCKET, SO_ERROR, &so_err, &l) != 0) {
                out_err = errno;
                r       = -1;
            } else if (so_err != 0) {
                out_err = so_err;
                r       = -1;
            } else {
                r = 0;
            }
        } else if (r == 0) {
            out_err = ETIMEDOUT;
            r       = -1;
        } else {
            out_err = errno;
            r       = -1;
        }
    } else if (r < 0) {
        out_err = errno;
        r       = -1;
    }
    if (r != 0) {
        close(sock);
        return -1;
    }
    if (fcntl(sock, F_SETFL, flags) < 0) { // back to blocking
        out_err = errno;
        close(sock);
        return -1;
    }
    // Per-CALL recv timeout. recv_adu additionally bounds the WHOLE reply with MB_READ_TIMEOUT_MS —
    // this alone would not, since a peer trickling a byte per call keeps every call successful.
    timeval rt{MB_READ_TIMEOUT_MS / 1000, (MB_READ_TIMEOUT_MS % 1000) * 1000};
    if (setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &rt, sizeof(rt)) < 0 ||
        setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, &rt, sizeof(rt)) < 0) {
        out_err = errno;
        close(sock);
        return -1;
    }
    return sock;
}

static const char* connect_error_code(int err) {
    if (err == ETIMEDOUT) return "connect_timeout";
    if (err == ECONNREFUSED) return "connection_refused";
    if (err == ENETUNREACH) return "network_unreachable";
    if (err == EHOSTUNREACH) return "host_unreachable";
    return "connect_failed";
}

static std::string connect_error_message(int err) {
    switch (err) {
    case ETIMEDOUT:
        return "connection timed out";
    case ECONNREFUSED:
        return "connection refused (Modbus TCP port closed)";
    case ENETUNREACH:
        return "network unreachable";
    case EHOSTUNREACH:
        return "HomeHub unreachable";
    default: {
        char msg[128];
        std::snprintf(msg, sizeof(msg), "connection failed (errno %d: %s)", err,
                      std::strerror(err));
        return msg;
    }
    }
}

static void close_sock() {
    if (s_sock >= 0) {
        close(s_sock);
        s_sock = -1;
    }
    s_have_req = false;
}

static void mb_disconnect() {
    close_sock();
    status_target(std::string(), 0, 0, false);
}

static bool mb_ensure_connected(const std::string& host, int port, int unit_id,
                                uint32_t expected_target_generation) {
    if (s_target_generation.load(std::memory_order_acquire) != expected_target_generation)
        return false;
    // No address, nothing to dial. There is deliberately no discovery fallback here.
    if (host.empty()) {
        status_error(std::string("no_address"), std::string("no HomeHub address configured"), -1, 0,
                     true, expected_target_generation);
        return false;
    }
    // Reuse a healthy socket for the same target — a read failure will have close_sock()'d it, so
    // s_sock >= 0 here means the last cycle's link is still good.
    if (s_sock >= 0 && s_have_req && host == s_req_host && port == s_req_port &&
        unit_id == s_unit &&
        s_target_generation.load(std::memory_order_acquire) == expected_target_generation)
        return true;
    close_sock();
    // Announce the target before the blocking resolve, so /status shows what the device is
    // attempting rather than going silent for seconds. An unchanged target keeps its current error
    // until a clean full poll succeeds or the target changes.
    if (!status_target(host, port, unit_id, /*discovering=*/false, expected_target_generation))
        return false;

    sockaddr_in addr{};
    std::string resolved = host;
    esp_task_wdt_reset(); // DNS/mDNS resolution can take a couple of seconds
    if (!resolve_host(host, port, addr)) {
        status_error(std::string("resolve_failed"),
                     std::string("HomeHub address could not be resolved"), -1, 0, true,
                     expected_target_generation);
        return false;
    }
    if (s_target_generation.load(std::memory_order_acquire) != expected_target_generation)
        return false;
    int       connect_err = 0;
    const int sock        = connect_socket(addr, 2000, connect_err);
    esp_task_wdt_reset();
    if (sock < 0) {
        status_error(std::string(connect_error_code(connect_err)),
                     connect_error_message(connect_err), connect_err, 0, true,
                     expected_target_generation);
        return false;
    }
    struct SocketGuard {
        int fd;
        ~SocketGuard() {
            if (fd >= 0) close(fd);
        }
    } sock_guard{sock};
    if (s_target_generation.load(std::memory_order_acquire) != expected_target_generation)
        return false;
    std::string req_host = resolved;
    if (!status_socket_open(std::move(resolved), port, unit_id, expected_target_generation))
        return false;
    // Expose the new socket as reusable ONLY after profile initialization and session generation
    // commit without throwing (e.g. std::bad_alloc inside on_socket_open). All writes below are
    // noexcept, so a failed target switch can never leak a socket or pair it with the old profile.
    s_sock        = sock_guard.fd;
    sock_guard.fd = -1;
    s_req_host.swap(req_host);
    s_req_port = port;
    s_unit     = unit_id;
    s_have_req = true;
    return true;
}

// Read exactly `n` bytes, giving up at the absolute monotonic deadline `deadline_us`.
//
// SO_RCVTIMEO bounds each recv CALL, which is not the same as bounding the read: a peer that
// trickles one byte per timeout keeps every call "successful" and the loop runs as long as it
// likes. This task is Task-Watchdog-subscribed with a 20 s budget and resets once per register, so
// an unbounded read here is a reboot waiting for a slow or hostile peer. The deadline bounds the
// whole reassembly.
static bool recv_all(int sock, uint8_t* buf, int n, int64_t deadline_us, MbFailure& failure) {
    int got = 0;
    while (got < n) {
        if (esp_timer_get_time() >= deadline_us) {
            failure.type   = MbFailureType::ResponseTimeout;
            failure.detail = ETIMEDOUT;
            return false;
        }
        const int r = recv(sock, buf + got, n - got, 0);
        if (r == 0) {
            failure.type   = MbFailureType::ConnectionClosed;
            failure.detail = 0;
            return false;
        }
        if (r < 0) {
            const int err  = errno; // capture before close() or another libc call can overwrite it
            failure.detail = err;
            if (err == EAGAIN || err == EWOULDBLOCK || err == ETIMEDOUT)
                failure.type = MbFailureType::ResponseTimeout;
            else if (err == ECONNRESET || err == ENOTCONN || err == EPIPE)
                failure.type = MbFailureType::ConnectionClosed;
            else
                failure.type = MbFailureType::ReceiveFailed;
            return false;
        }
        got += r;
    }
    return true;
}

// Read one Modbus TCP ADU: the 6-byte MBAP prefix (txn, proto, length), then `length` more bytes
// (unit + PDU). Returns the total ADU length, or -1 on timeout / short read / an implausible
// length. The whole reply must land within MB_READ_TIMEOUT_MS of the request — see recv_all.
static int recv_adu(int sock, uint8_t* buf, int buflen, MbFailure& failure) {
    if (buflen < MBAP_LEN) {
        failure.type = MbFailureType::InvalidResponse;
        return -1;
    }
    const int64_t deadline = esp_timer_get_time() + MB_READ_TIMEOUT_MS * 1000;
    if (!recv_all(sock, buf, 6, deadline, failure)) return -1;
    const int len = (buf[4] << 8) | buf[5]; // bytes after the length field (unit + PDU)
    if (len < 2 || 6 + len > buflen) {      // >=2: at least unit + a 1-byte PDU
        failure.type = MbFailureType::InvalidResponse;
        return -1;
    }
    if (!recv_all(sock, buf + 6, len, deadline, failure)) return -1;
    return 6 + len;
}

// A read and the bytes it points into, as ONE object with ONE lifetime. `MbResponse::payload` is a
// pointer INTO the received ADU (logic/modbus.hpp parses in place), so the buffer may not belong to
// mb_read: it did, and every caller was therefore reading a dead stack frame the moment it
// extracted a register. It worked only because nothing was called between the read and the
// extraction — a property of the call sites of the day, not of the code, and the kind of thing an
// added esp_task_wdt_reset() or diag_printf() turns into a plausible WRONG register value with no
// error anywhere. The buffer now lives in the caller's frame, beside the response that borrows it.
struct MbRead {
    uint8_t    adu[MB_ADU_MAX];
    MbResponse resp;
    int64_t    observed_ms = -1; // successful parse time; shared by every word in this reply
};

static bool send_all_bounded(int sock, const uint8_t* data, int len, int& out_err) {
    const int64_t send_deadline_us =
        esp_timer_get_time() + static_cast<int64_t>(MB_READ_TIMEOUT_MS) * 1000;
    int total_sent = 0;
    while (total_sent < len) {
        const int sent = send(sock, data + total_sent, len - total_sent, 0);
        if (sent > 0) {
            total_sent += sent;
            if (total_sent < len && esp_timer_get_time() >= send_deadline_us) {
                out_err = ETIMEDOUT;
                return false;
            }
            continue;
        }
        const int err = sent < 0 ? errno : EIO;
        if (err == EINTR) {
            if (esp_timer_get_time() >= send_deadline_us) {
                out_err = ETIMEDOUT;
                return false;
            }
            continue;
        }
        out_err = err;
        return false;
    }
    out_err = 0;
    return true;
}

static bool mb_read(MbFunc space, uint16_t addr, uint16_t qty, MbRead& io, MbFailure& failure,
                    bool is_probe = false) {
    MbResponse& out = io.resp;
    out             = MbResponse{};
    io.observed_ms  = -1;
    failure         = MbFailure{};
    if (s_sock < 0) {
        failure.type   = MbFailureType::ConnectionClosed;
        failure.detail = ENOTCONN;
        return false;
    }
    uint8_t        req[16];
    const uint16_t txn  = ++s_txn;
    const uint8_t  unit = static_cast<uint8_t>(s_unit);
    const int      n    = mb_build_read(req, sizeof(req), txn, unit, space, addr, qty);
    if (n < 0) {
        failure.type = MbFailureType::RequestBuild;
        if (!is_probe) {
            Lock lk(s_mtx);
            s_status.rx_fail++;
        }
        return false;
    }
    // Every request owns a feed, including each single read after a batched exception and probes.
    // A batch-level feed alone leaves six slow fallback reads outside the 20 s watchdog budget.
    esp_task_wdt_reset();
    int err = 0;
    if (!send_all_bounded(s_sock, req, n, err)) {
        failure.detail = err;
        if (err == EAGAIN || err == EWOULDBLOCK || err == ETIMEDOUT)
            failure.type = MbFailureType::SendTimeout;
        else if (err == ECONNRESET || err == ENOTCONN || err == EPIPE)
            failure.type = MbFailureType::ConnectionClosed;
        else
            failure.type = MbFailureType::SendFailed;
        close_sock();
        {
            Lock lk(s_mtx);
            if (!is_probe) s_status.rx_fail++;
            s_status.connected = false;
        }
        return false;
    }
    const int got = recv_adu(s_sock, io.adu, sizeof(io.adu), failure);
    if (got < 0) {
        close_sock();
        {
            Lock lk(s_mtx);
            if (!is_probe) s_status.rx_fail++;
            s_status.connected = false;
        }
        return false;
    }
    const MbParse p = mb_parse_response(io.adu, got, txn, unit, space, qty, out);
    if (p == MbParse::Ok) {
        io.observed_ms = esp_timer_get_time() / 1000;
        Lock lk(s_mtx);
        s_status.rx_ok++;
        s_last_reply_ms = io.observed_ms;
        return true;
    }
    // An Exception is a VALID reply (the register is simply unreadable now) — count it but keep the
    // socket. Any framing / txn / desync error means the stream is out of step: drop the socket so
    // the next cycle reconnects rather than mis-parsing every following reply.
    if (!is_probe) {
        Lock lk(s_mtx);
        s_status.rx_fail++;
    }
    if (p == MbParse::Exception) {
        {
            Lock lk(s_mtx);
            s_last_reply_ms = esp_timer_get_time() / 1000;
        }
        failure.type   = MbFailureType::Exception;
        failure.detail = out.exc_code;
    } else {
        failure.type   = MbFailureType::InvalidResponse;
        failure.detail = static_cast<int>(p);
        close_sock();
        Lock lk(s_mtx);
        s_status.connected = false;
    }
    return false;
}

static const char* failure_code(MbFailureType type) {
    switch (type) {
    case MbFailureType::RequestBuild:
        return "request_failed";
    case MbFailureType::SendTimeout:
        return "send_timeout";
    case MbFailureType::SendFailed:
        return "send_failed";
    case MbFailureType::ResponseTimeout:
        return "response_timeout";
    case MbFailureType::ConnectionClosed:
        return "connection_closed";
    case MbFailureType::ReceiveFailed:
        return "receive_failed";
    case MbFailureType::InvalidResponse:
        return "invalid_response";
    case MbFailureType::Exception:
        return "modbus_exception";
    case MbFailureType::None:
        return "";
    }
    return "read_failed";
}

static std::string failure_message(const MbFailure& f) {
    char        msg[176];
    const char* reg_fmt = nullptr;
    const char* err_fmt = nullptr;
    switch (f.type) {
    case MbFailureType::RequestBuild:
        reg_fmt = "could not build Modbus request for register %u";
        break;
    case MbFailureType::SendTimeout:
        reg_fmt = "Modbus request send timed out at register %u";
        break;
    case MbFailureType::SendFailed:
        err_fmt = "Modbus request send failed at register %u (errno %d: %s)";
        break;
    case MbFailureType::ResponseTimeout:
        reg_fmt = "HomeHub response timed out at register %u";
        break;
    case MbFailureType::ConnectionClosed:
        reg_fmt = "HomeHub closed the connection at register %u";
        break;
    case MbFailureType::ReceiveFailed:
        err_fmt = "HomeHub receive failed at register %u (errno %d: %s)";
        break;
    case MbFailureType::InvalidResponse: {
        const char* reason = f.detail >= static_cast<int>(MbParse::TooShort) &&
                                     f.detail <= static_cast<int>(MbParse::QtyMismatch)
                                 ? mb_parse_reason(static_cast<MbParse>(f.detail))
                                 : "invalid MBAP length";
        std::snprintf(msg, sizeof(msg), "invalid Modbus response at register %u (%s)",
                      static_cast<unsigned>(f.reg), reason);
        break;
    }
    case MbFailureType::Exception:
        std::snprintf(msg, sizeof(msg), "HomeHub rejected register %u (Modbus exception %d: %s)",
                      static_cast<unsigned>(f.reg), f.detail,
                      mb_exception_reason(static_cast<uint8_t>(f.detail)));
        break;
    case MbFailureType::None:
        msg[0] = '\0';
        break;
    }
    if (reg_fmt) std::snprintf(msg, sizeof(msg), reg_fmt, static_cast<unsigned>(f.reg));
    if (err_fmt)
        std::snprintf(msg, sizeof(msg), err_fmt, static_cast<unsigned>(f.reg), f.detail,
                      std::strerror(f.detail));
    return msg;
}

// ── The read plan, resolved at COMPILE time ─────────────────────────────────────────────────────
// logic/modbus_plan.hpp is constexpr throughout, so the batching of def::HOMEHUB_REGS is settled by
// the compiler and lives in flash: no RAM for a table that cannot change, and — the part that
// matters more — its shape is asserted HERE, where it is used, rather than checked at runtime by
// code that would have no useful answer if the check failed.
namespace {
template <size_t N> struct MbPlanT {
    uint8_t        order[N] = {};
    logic::MbBatch batch[N] = {};
    int            count    = 0;
    bool           ok       = false;
};

template <size_t N> constexpr MbPlanT<N> mb_plan_make_from(const def::HomeHubReg (&regs)[N]) {
    MbPlanT<N> p;
    MbFunc     spaces[N]  = {};
    uint16_t   offsets[N] = {};
    for (size_t i = 0; i < N; i++) {
        spaces[i]  = regs[i].space;
        offsets[i] = regs[i].offset;
    }
    p.ok = logic::mb_plan_order(spaces, offsets, static_cast<int>(N), p.order);
    if (!p.ok) return p;
    p.count = logic::mb_plan_build(spaces, offsets, static_cast<int>(N), p.order, p.batch,
                                   static_cast<int>(N));
    p.ok    = p.count > 0;
    return p;
}

constexpr auto MB_PLAN = mb_plan_make_from<def::HOMEHUB_REG_COUNT>(def::HOMEHUB_REGS);
static_assert(MB_PLAN.ok, "HomeHub register table does not yield a usable read plan");
static_assert(MB_PLAN.count * 3 <= def::HOMEHUB_REG_COUNT,
              "batching no longer collapses the HomeHub map — re-check the register offsets");
static_assert(
    [] {
        for (int i = 0; i < MB_PLAN.count; ++i)
            if (MB_PLAN.batch[i].space == MbFunc::ReadDiscrete) return false;
        return true;
    }(),
    "Base HomeHub/Auto plan must never issue FC02 discrete reads");
static_assert(
    [] {
        for (const auto& reg : def::HOMEHUB_REGS) {
            if (reg.offset > logic::MODBUS_BASE_MAX_OFFSET) return false;
        }
        return true;
    }(),
    "Base HomeHub max offset invariant");

constexpr auto MB_PLAN_ALTHERMA4 = mb_plan_make_from<def::ALTHERMA4_REG_COUNT>(def::ALTHERMA4_REGS);
static_assert(MB_PLAN_ALTHERMA4.ok, "Altherma 4 register table does not yield a usable read plan");
static_assert(MB_PLAN_ALTHERMA4.count == 24,
              "Altherma 4 request budget changed — re-check the documented native map");
static_assert(MB_PLAN.count <= def::ALTHERMA4_REG_COUNT &&
                  MB_PLAN_ALTHERMA4.count <= def::ALTHERMA4_REG_COUNT,
              "s_batch_split must cover every planned Modbus batch");
static constexpr uint32_t MB_CACHE_MAX_AGE_S = logic::modbus_cache_max_age_s(
    logic::MB_FULL_CYCLE_TICKS, POLL_INTERVAL_S * 1000, MB_REQUEST_BUDGET_MS,
    logic::mb_plan_max_requests(MB_PLAN_ALTHERMA4.batch, MB_PLAN_ALTHERMA4.count, true),
    logic::mb_plan_max_requests(MB_PLAN_ALTHERMA4.batch, MB_PLAN_ALTHERMA4.count, false));
static_assert(MB_CACHE_MAX_AGE_S >=
                  logic::modbus_cache_max_age_s(
                      logic::MB_FULL_CYCLE_TICKS, POLL_INTERVAL_S * 1000, MB_REQUEST_BUDGET_MS,
                      logic::mb_plan_max_requests(MB_PLAN.batch, MB_PLAN.count, true),
                      logic::mb_plan_max_requests(MB_PLAN.batch, MB_PLAN.count, false, true, true)),
              "HomeHub heating sweep outgrew the full-cache age budget");
} // namespace

ModbusStatus mb_status() {
    if (!s_mtx) return ModbusStatus{};
    Lock          lk(s_mtx);
    ModbusStatus  s      = s_status;
    const int64_t now_ms = esp_timer_get_time() / 1000;
    const bool    observed =
        s.connected && s_poll_observed &&
        logic::modbus_observation_age_s(s_last_reply_ms, now_ms) <= MB_REPLY_MAX_AGE_S;
    if (!observed ||
        logic::modbus_observation_age_s(s_full_cache_status_ms, now_ms) > MB_CACHE_MAX_AGE_S)
        s.values = 0;
    // Link replies are not new measurements of previous-cycle inputs. Each input expires from
    // the response that actually supplied its word, even while another slow sweep makes progress.
    if (!observed ||
        logic::modbus_observation_age_s(s_plant_gate_ms, now_ms) > MB_REPLY_MAX_AGE_S) {
        s.plant_gate_known  = false;
        s.plant_gate_active = false;
    }
    if (!observed ||
        logic::modbus_observation_age_s(s_space_route_ms, now_ms) > MB_REPLY_MAX_AGE_S) {
        s.space_route_known  = false;
        s.space_route_active = false;
    }
    if (!observed ||
        logic::modbus_observation_age_s(s_heating_mode_ms, now_ms) > MB_REPLY_MAX_AGE_S) {
        s.heating_mode_known  = false;
        s.heating_mode_active = false;
    }
    if (!observed ||
        logic::modbus_observation_age_s(s_plant_outdoor_ms, now_ms) > MB_REPLY_MAX_AGE_S)
        s.plant_outdoor = logic::OutdoorEvidence{};
    return s;
}

logic::ModbusCompStartsSnapshot mb_comp_starts_snapshot() noexcept {
    if (!s_mtx) return logic::ModbusCompStartsSnapshot{};
    Lock lk(s_mtx);
    if (!s_status.enabled) return logic::ModbusCompStartsSnapshot{};
    const int64_t now_ms = esp_timer_get_time() / 1000;
    const uint8_t cadence_s =
        s_comp_starts_fast ? 1 : static_cast<uint8_t>(logic::MB_FULL_CYCLE_TICKS * POLL_INTERVAL_S);
    return s_comp_starts.snapshot(now_ms, s_status.connected, s_link_generation, cadence_s);
}

static void commit_comp_starts_locked(uint32_t cycle_target_generation, uint32_t cycle_generation,
                                      bool final_current_session, bool link_broken,
                                      bool comp_state_attempted, bool comp_state_valid,
                                      bool comp_state_running, int64_t comp_state_ms,
                                      int64_t commit_now_ms, bool diagnostics_enabled) noexcept {
    if (!mb_target_generation_matches(cycle_target_generation)) return;
    if (!final_current_session || link_broken) {
        s_comp_starts.on_link_break(cycle_target_generation, commit_now_ms);
    } else if (comp_state_attempted) {
        if (comp_state_valid) {
            s_comp_starts.observe_sample(cycle_target_generation, cycle_generation,
                                         comp_state_running,
                                         comp_state_ms >= 0 ? comp_state_ms : commit_now_ms);
        } else {
            s_comp_starts.observe_missing(cycle_target_generation, cycle_generation, commit_now_ms);
        }
    }
    s_comp_starts_fast = diagnostics_enabled && s_status.profile == ModbusProfile::HomeHub &&
                         s_status.profile_basis == ModbusProfileBasis::Affirmative;
}

// ── One poll cycle ───────────────────────────────────────────────────────────────────────────────
// Reads the HomeHub map into this stack's own cache. Structurally the twin of hp_poll's
// poll_once(): sized reserve up front, everything staged in locals, one non-allocating commit.
//
// TWO CADENCES (logic/modbus_plan.hpp). A FULL cycle reads every batch and commits a new cache; the
// cycles between it read only the batches carrying diagnosis gates or fast outdoor context and
// commit only those facts and the link state. The link used to issue one request per register per
// second — 31 MBAP round-trips a second at a hub that also serves the Onecta app, the MMI and evcc
// — for a map whose fastest-moving member is a water temperature.
static void mb_poll_once() {
    const uint32_t cycle_target_generation = s_target_generation.load(std::memory_order_acquire);
    const uint32_t consent_epoch           = checkup_consent_epoch();
    struct ModbusTargetConfig {
        int     mb_port             = 0;
        uint8_t mb_unit_id          = 0;
        bool    diagnostics_enabled = false;
    };
    std::string        target;
    ModbusTargetConfig c;
    with_config([&](const Config& cfg) {
        target                = config_modbus_host(cfg);
        c.mb_port             = cfg.mb_port;
        c.mb_unit_id          = cfg.mb_unit_id;
        c.diagnostics_enabled = cfg.diagnostics_enabled;
    });
    const uint32_t modbus_target_fp = logic::history_homehub_target_fingerprint(
        target.c_str(), static_cast<uint32_t>(c.mb_port), static_cast<uint32_t>(c.mb_unit_id));

    // The poll task owns the socket identity, so it is the final race-free authority for a target
    // change. /set_hp also requests this reset immediately to hide the old series from readers;
    // this second request covers an old cycle that happened to consume that flag before noticing
    // the new configuration. The reset keeps the boot-aligned raster and replaces old-target data
    // with gaps.
    if (s_have_req && (target != s_req_host || c.mb_port != s_req_port || c.mb_unit_id != s_unit)) {
        history_modbus_reset(logic::history_homehub_target_fingerprint(
            target.c_str(), static_cast<uint32_t>(c.mb_port), static_cast<uint32_t>(c.mb_unit_id)));
        checkup_modbus_reset();
    }
    if (s_have_req && (target != s_req_host || c.mb_port != s_req_port || c.mb_unit_id != s_unit)) {
        Lock lk(s_mtx);
        s_comp_starts.reset();
        s_comp_starts_fast = false;
    }
    // Capture after the task-owned target correction above. Capturing before it made the first full
    // cycle for every new HomeHub self-reject as stale and left an avoidable full-cadence gap.
    const uint32_t history_generation = history_modbus_generation();

    if (!mb_ensure_connected(target, c.mb_port, c.mb_unit_id, cycle_target_generation)) {
        // THE CACHE GOES WITH THE LINK. Keeping it was a real defect: /values kept serving the last
        // good readings, the browser had no way to tell they were minutes old, and it went on
        // printing them as the live second opinion — complete with a computed "difference" against
        // a live X10A value, which is a number about two instants presented as a number about two
        // instruments. Everything else in this firmware refuses exactly that (a held-over outdoor
        // reading blanks rather than being shown dimmer). The LIVE cache is therefore dropped; the
        // separate trend rings retain only timestamped past samples and receive an explicit gap for
        // this failed cycle. The value cache is otherwise refreshed by full cycles and remains
        // bounded by the full cadence, including the declared request and fallback budgets.
        {
            Lock lk(s_cache_mtx);
            s_cache.clear();
            s_cache_generation        = 0;
            s_cache_target_generation = 0;
            s_cache_commit_ms         = -1;
            s_mb_cache_revision.fetch_add(1, std::memory_order_release);
        }
        {
            Lock lk(s_mtx);
            s_status.values = 0;
            if (mb_target_generation_matches(cycle_target_generation)) {
                s_comp_starts.on_link_break(cycle_target_generation, esp_timer_get_time() / 1000);
            }
        }
        history_record_modbus(nullptr, 0, history_generation); // advance this identity with a gap
        checkup_record_modbus(nullptr, 0, s_active_profile.load(std::memory_order_acquire),
                              cycle_target_generation, consent_epoch, false);
        // Back off before retrying — see s_backoff. Applied by SKIPPING cycles, never by
        // lengthening the delay, so the top-of-loop watchdog reset keeps its cadence.
        s_next_try_us = esp_timer_get_time() +
                        static_cast<int64_t>(detect_backoff_step(s_backoff, false)) * 1000000;
        return; // mb_ensure_connected already set the status
    }
    detect_backoff_step(s_backoff, true); // connected — back to full cadence

    // Owned by this poll task. A reconnect cannot happen again until this cycle returns, while the
    // mutex makes the generation visible to concurrent /values snapshots without a data race.
    uint32_t cycle_generation = 0;
    {
        Lock lk(s_mtx);
        cycle_generation = s_link_generation;
    }

    // A FULL cycle rebuilds the cache; a fast cycle refreshes the gating facts plus input 44's
    // optional event context, and deliberately commits no partial value cache.
    const bool full = logic::mb_cycle_is_full(s_cycle_tick);

    std::vector<CachedValue> fresh;
    if (full) fresh.reserve(kMaxModbusCachedValues);
    MbFailure first_failure;
    // One capture in take_row instead of independent references. Keeping these small facts together
    // keeps mb_poll_once within its Xtensa stack budget.
    struct PlantGates {
        bool    plant_gate_known    = false;
        bool    plant_gate_active   = false;
        bool    space_route_known   = false;
        bool    space_route_active  = false;
        bool    heating_mode_known  = false;
        bool    heating_mode_active = false;
        int16_t flow_idx            = -1;
        int64_t plant_gate_ms       = -1;
        int64_t space_route_ms      = -1;
        int64_t heating_mode_ms     = -1;
        int64_t plant_outdoor_ms    = -1;
    } gates;
    bool    outdoor_row_answered  = false;
    double  outdoor_temperature_c = 0.0;
    bool    comp_state_attempted  = full;
    bool    comp_state_valid      = false;
    bool    comp_state_running    = false;
    int64_t comp_state_ms         = -1;

    // Preserve the first failure, but never let a harmless per-register exception hide a timeout:
    // if a later transport/protocol failure actually drops the link, that becomes the displayed
    // cause.
    const auto note_failure = [&](const MbFailure& f) {
        if (first_failure.type == MbFailureType::None ||
            (first_failure.type == MbFailureType::Exception && f.type != MbFailureType::Exception))
            first_failure = f;
    };

    // One register word: gates/fast context always, a cache row only on a full cycle. Gates are
    // read from the SAME word the row is built from — they are not a second read and cannot
    // disagree with it.
    const auto take_row = [&](const def::HomeHubReg& r, uint16_t raw, int64_t observed_ms) {
        // THE SPACE-OPERATION GATE — input register 53 explicitly covers heating AND cooling. It
        // does not exclude DHW routing: input 37 must independently report space, and input 38
        // distinguishes heating from cooling. A sentinel/out-of-range word leaves `known`
        // false: an unknown gate must never read as "inactive", which is an ordinary quiet plant.
        if (r.space == MbFunc::ReadInput && r.offset == 53 && !mb_is_special(raw) && raw <= 1) {
            gates.plant_gate_known  = true;
            gates.plant_gate_active = raw == 1;
            gates.plant_gate_ms     = observed_ms;
        }
        if (r.space == MbFunc::ReadInput && r.offset == 37 && !mb_is_special(raw) && raw <= 1) {
            gates.space_route_known  = true;
            gates.space_route_active = raw == 0;
            gates.space_route_ms     = observed_ms;
        }
        if (r.space == MbFunc::ReadInput && r.offset == 38 && !mb_is_special(raw) &&
            (raw == 1 || raw == 2 ||
             (raw == 0 && r.kind == def::HomeHubValueKind::Altherma4CurrentOperationMode))) {
            gates.heating_mode_known  = true;
            gates.heating_mode_active = raw == 1;
            gates.heating_mode_ms     = observed_ms;
        }
        if (r.space == MbFunc::ReadInput && r.offset == 31) {
            comp_state_valid = logic::mb_comp_state_from_raw(raw, comp_state_running);
            if (comp_state_valid) comp_state_ms = observed_ms;
        }
        // Input 44's 40..45 batch is explicitly selected on every fast cycle by modbus_plan.hpp.
        // Decode the exact reply word here; the current-session half of freshness is applied after
        // the sweep, once it is known. It remains context only — selecting the batch is not a gate.
        if (r.space == MbFunc::ReadInput && r.offset == 44) {
            MbValue decoded;
            if (def::homehub_decode(r, raw, decoded)) {
                outdoor_row_answered   = true;
                outdoor_temperature_c  = decoded.value;
                gates.plant_outdoor_ms = observed_ms;
            }
        }
        if (!full) return;
        CachedValue cv;
        cv.label = r.label;
        cv.unit  = r.unit;
        // The synthetic page, never the EKRHH offset: those collide with real X10A page numbers
        // (offset 16 == page 0x10). `off` carries the true offset, which is what
        // logic/homehub_map.hpp pairs on and what /values emits as the concept.
        cv.reg               = def::HOMEHUB_GROUP_REG;
        cv.off               = static_cast<uint8_t>(r.offset);
        cv.modbus_definition = def::homehub_definition_id(r);
        // conv only TYPES the value downstream (conv_is_binary for /values, published_kind for
        // MQTT). No X10A decode runs here — homehub_format already produced the string — so these
        // are BORROWED kinds, not claims that a HomeHub register is an X10A one: 204 for the Text16
        // error code, and a bit-flag id for a register the catalog marks Binary, which is
        // what makes /values emit `"binary":true` so the browser renders ON/OFF instead of a
        // bare 1. Named enums keep their raw numeric Modbus constants and deliberately carry no
        // binary marker. /values adds their semantic enum id separately, so the visual UI can name
        // them without turning MQTT's mode 2 into the text "Recommended on". API/MQTT resolve the
        // snapshot's definition token, including mixed base/probe sweeps. They never borrow a
        // different profile's row at the same offset.
        cv.conv = (r.type == MbType::Text16) ? 204 : def::homehub_is_binary(r) ? 300 : 0;
        cv.held = false; // no held-over concept on this link
        char buf[24];
        if (def::homehub_format(r, raw, buf, sizeof(buf))) cv.value = buf;
        if (r.space == MbFunc::ReadInput && r.offset == 49 &&
            fresh.size() <= static_cast<size_t>(INT16_MAX)) {
            gates.flow_idx = static_cast<int16_t>(fresh.size());
        }
        fresh.push_back(std::move(cv));
    };

    bool link_broken      = false; // a transport/framing failure ended the stream
    bool profile_promoted = false;
    {
        // One buffer for the whole sweep, declared where the RESPONSES are read rather than inside
        // mb_read: the response borrows these bytes (see MbRead), so they have to outlive the call
        // that filled them. Hoisted out of the loop because it is 260 bytes on a 6 KB task stack —
        // reused, not re-created per batch, and scoped before checkup/commit.
        MbRead io;

        const ModbusProfile cur_prof = s_active_profile.load(std::memory_order_acquire);
        const bool          heating_observation =
            c.diagnostics_enabled && cur_prof == ModbusProfile::HomeHub &&
            s_probe_tracker.profile_basis == ModbusProfileBasis::Affirmative;
        comp_state_attempted                = full || heating_observation;
        const bool            use_altherma4 = (cur_prof == ModbusProfile::Altherma4);
        const int             plan_count = use_altherma4 ? MB_PLAN_ALTHERMA4.count : MB_PLAN.count;
        const logic::MbBatch* plan_batches =
            use_altherma4 ? MB_PLAN_ALTHERMA4.batch : MB_PLAN.batch;
        const uint8_t* plan_orders = use_altherma4 ? MB_PLAN_ALTHERMA4.order : MB_PLAN.order;
        const def::HomeHubReg* active_regs =
            use_altherma4 ? def::ALTHERMA4_REGS : def::HOMEHUB_REGS;

        const auto read_reg_or_drop = [&](const def::HomeHubReg& r, uint8_t idx, uint16_t& raw) {
            if (r.space == MbFunc::ReadDiscrete) {
                bool bit = false;
                if (mb_discrete_at(io.resp, idx, bit)) {
                    raw = bit ? 1u : 0u;
                    return true;
                }
            } else if (mb_reg_at(io.resp, idx, raw)) {
                return true;
            }
            first_failure = MbFailure{MbFailureType::InvalidResponse,
                                      static_cast<int>(MbParse::Malformed), r.offset};
            close_sock();
            {
                Lock lk(s_mtx);
                s_status.connected = false;
            }
            link_broken = true;
            return false;
        };

        // Read the rows of one batch one register at a time. The fallback path, and the whole path
        // for a single-register batch. `break`s on anything but an exception, for the reason the
        // batch loop does: every other failure closed or desynced the stream, so continuing would
        // only overwrite the original cause with "not connected".
        const auto read_singly = [&](const logic::MbBatch& b, bool heating_only) {
            for (uint8_t k = 0; k < b.count; k++) {
                const def::HomeHubReg& r = active_regs[plan_orders[b.row_first + k]];
                if (heating_only && !logic::mb_offset_is_heating_witness(r.space, r.offset))
                    continue;
                uint16_t pdu = 0;
                if (!mb_pdu_address(r.offset, pdu)) continue;
                MbFailure failure;
                if (!mb_read(r.space, pdu, 1, io, failure)) {
                    failure.reg = r.offset;
                    note_failure(failure);
                    if (failure.type != MbFailureType::Exception) {
                        link_broken = true;
                        return;
                    }
                    continue; // an exception is about THIS register only
                }
                uint16_t raw = 0;
                if (!read_reg_or_drop(r, 0, raw)) return;
                take_row(r, raw, io.observed_ms);
            }
        };

        MbFailure step_failure;
        for (int bi = 0; bi < plan_count && !link_broken; bi++) {
            const logic::MbBatch& b            = plan_batches[bi];
            const bool            heating_only = !full && !logic::mb_batch_is_fast(b);
            if (heating_only && !(heating_observation && logic::mb_batch_is_fast(b, true)))
                continue;
            esp_task_wdt_reset(); // each request is a bounded LAN round-trip

            if (b.count <= 1 || s_batch_split[bi]) {
                read_singly(b, heating_only);
                continue;
            }

            uint16_t pdu = 0;
            if (!mb_pdu_address(b.first_offset, pdu)) {
                read_singly(b, heating_only);
                continue;
            }
            step_failure = MbFailure{};
            if (!mb_read(b.space, pdu, b.count, io, step_failure)) {
                step_failure.reg = b.first_offset;
                if (step_failure.type != MbFailureType::Exception) {
                    note_failure(step_failure);
                    link_broken = true;
                    continue;
                }
                // An exception is a valid reply about ONE register, and a batched request cannot
                // say which. Re-read this run singly — this cycle and, since the usual cause is a
                // register this hub simply does not implement, every cycle of this session. The
                // exception itself is NOT recorded here: the single reads are about to reproduce it
                // against the register it actually belongs to, which is the one worth naming on
                // /status.
                s_batch_split[bi] = true;
                diag_printf("modbus: batch %u..%u exception — reading singly\n",
                            static_cast<unsigned>(b.first_offset),
                            static_cast<unsigned>(b.first_offset + b.count - 1));
                read_singly(b, heating_only);
                continue;
            }
            for (uint8_t k = 0; k < b.count; k++) {
                const def::HomeHubReg& r   = active_regs[plan_orders[b.row_first + k]];
                uint16_t               raw = 0;
                // The parse already bound the reply to the requested quantity, so this is a
                // contradiction rather than a short reply — treat it exactly as the single-read
                // path does and drop the stream.
                if (!read_reg_or_drop(r, k, raw)) break;
                take_row(r, raw, io.observed_ms);
            }
        }

        // Extended capability probe: when running in Auto or when periodic backoff has elapsed,
        // probe a single extended register (MODBUS_PROBE_REGISTER = 79, Water pressure) at the end
        // of each full cycle.
        const uint32_t now_s = static_cast<uint32_t>(esp_timer_get_time() / 1000000ULL);
        const bool     can_probe =
            (cur_prof == ModbusProfile::Auto) || s_probe_tracker.should_probe(now_s);
        if (full && can_probe && !link_broken && s_sock >= 0) {
            uint16_t probe_pdu = 0;
            if (mb_pdu_address(logic::MODBUS_PROBE_REGISTER, probe_pdu)) {
                step_failure = MbFailure{};
                if (mb_read(MbFunc::ReadInput, probe_pdu, 1, io, step_failure, /*is_probe=*/true)) {
                    uint16_t raw = 0;
                    if (mb_reg_at(io.resp, 0, raw)) {
                        auto decision = s_probe_tracker.evaluate_probe(
                            logic::MbFailureType::None, 0, logic::MODBUS_PROBE_REGISTER, raw,
                            now_s);
                        if (decision.is_definitive) {
                            s_active_profile.store(decision.next_profile,
                                                   std::memory_order_release);
                            if (decision.next_profile == ModbusProfile::Altherma4) {
                                profile_promoted = cur_prof != ModbusProfile::Altherma4;
                                if (profile_promoted) {
                                    // The baseline was decoded as EKRHH. Do not publish its
                                    // profile-sensitive enums/labels or quiet activity after
                                    // learning this target is native.
                                    fresh.clear();
                                    for (bool& split : s_batch_split) split = false;
                                    gates.flow_idx = -1;
                                }
                                diag_printf("modbus: Altherma 4 via probe %u\n",
                                            static_cast<unsigned>(logic::MODBUS_PROBE_REGISTER));
                                if (const def::HomeHubReg* pr = def::altherma4_find(
                                        MbFunc::ReadInput, logic::MODBUS_PROBE_REGISTER)) {
                                    take_row(*pr, raw, io.observed_ms);
                                }
                            } else {
                                diag_printf("modbus: probe %u = %u -> HomeHub (%s)\n",
                                            static_cast<unsigned>(logic::MODBUS_PROBE_REGISTER),
                                            static_cast<unsigned>(raw),
                                            decision.is_affirmative ? "affirmative" : "fallback");
                            }
                        }
                    }
                } else {
                    step_failure.reg = logic::MODBUS_PROBE_REGISTER;
                    auto decision =
                        s_probe_tracker.evaluate_probe(step_failure.type, step_failure.detail,
                                                       logic::MODBUS_PROBE_REGISTER, 0, now_s);
                    if (decision.is_definitive) {
                        s_active_profile.store(decision.next_profile, std::memory_order_release);
                        for (bool& split : s_batch_split) split = false;
                        diag_printf("modbus: probe %u -> %s (%d/%d, %s)\n",
                                    static_cast<unsigned>(logic::MODBUS_PROBE_REGISTER),
                                    decision.next_profile == ModbusProfile::HomeHub ? "HomeHub"
                                                                                    : "Altherma4",
                                    static_cast<int>(step_failure.type), step_failure.detail,
                                    decision.is_affirmative ? "affirmative" : "fallback");
                    }
                    if (!decision.link_ok) {
                        close_sock();
                        {
                            Lock lk(s_mtx);
                            s_status.connected = false;
                        }
                        link_broken = true;
                    }
                    if (decision.count_failure) {
                        note_failure(step_failure);
                    }
                }
            }
        }
    }

    const ModbusProfile      resolved_prof  = s_active_profile.load(std::memory_order_acquire);
    const ModbusProfileBasis resolved_basis = s_probe_tracker.profile_basis;
    if (full && !profile_promoted && gates.flow_idx >= 0) {
        const bool flow_scale_unverified = !(resolved_prof == ModbusProfile::HomeHub &&
                                             resolved_basis == ModbusProfileBasis::Affirmative);
        fresh[static_cast<size_t>(gates.flow_idx)].modbus_flow_scale_unverified =
            flow_scale_unverified;
    }

    bool current_session = false;
    {
        Lock lk(s_mtx);
        // The task owns the socket and generation, so this answer cannot change before the cache
        // commit below. Resolve it while `fresh` is still available to the history recorder.
        current_session =
            s_sock >= 0 && s_link_generation == cycle_generation &&
            s_target_generation.load(std::memory_order_acquire) == cycle_target_generation;
    }
    const logic::OutdoorEvidence plant_outdoor = logic::outdoor_homehub_evidence(
        outdoor_row_answered, current_session, outdoor_temperature_c);
    const auto report_cycle_result = [&](bool final_current_session) {
        if (first_failure.type != MbFailureType::None) {
            const char* code = failure_code(first_failure.type);
            {
                Lock lk(s_mtx);
                if (s_target_generation.load(std::memory_order_acquire) !=
                        cycle_target_generation ||
                    (!s_status.discovering && s_status.last_error_code == code &&
                     s_status.last_error_detail == first_failure.detail &&
                     s_status.last_error_register == first_failure.reg))
                    return;
            }
            try {
                status_error(std::string(code), failure_message(first_failure),
                             first_failure.detail, first_failure.reg,
                             /*link_down=*/!final_current_session, cycle_target_generation);
            } catch (const std::bad_alloc&) {
                // The readings already committed. Keep the previous error text and leave the
                // completed cycle visible instead of routing this through the poll-gap handler.
            }
        } else if (logic::mb_cycle_proves_recovery(full, final_current_session)) {
            // One status error represents the WHOLE map. A fast cycle did not re-read the remaining
            // rows and therefore cannot prove that their last failure recovered.
            status_recovered(cycle_target_generation);
        }
    };
    // A FAST CYCLE COMMITS NO VALUE CACHE. Its partial sweep is not a history sample, and
    // committing it would make unread rows look like failures. The cache and the rings stay with
    // the last FULL cycle. Its age
    // includes both poll delays and bounded requests — and `values`/`connected` below still report
    // this cycle's link, so a hub that went away is visible within a second rather than within a
    // cadence.
    if (!full) {
        bool final_current_session = false;
        {
            Lock lk(s_mtx);
            final_current_session =
                s_sock >= 0 && s_link_generation == cycle_generation &&
                s_target_generation.load(std::memory_order_acquire) == cycle_target_generation;
            // Not `committed`: nothing was. A LIVE session keeps the count of the last full cycle,
            // because the rows it counts are still the rows /values will serve. A session that
            // ended reports 0 for the same reason the full path does — the cache is about to go
            // with it.
            if (!final_current_session) {
                s_status.values        = 0;
                s_full_cache_status_ms = -1;
            }
            s_status.connected = final_current_session;
            s_poll_observed    = final_current_session;
            if (s_target_generation.load(std::memory_order_acquire) == cycle_target_generation) {
                s_status.profile       = s_active_profile.load(std::memory_order_relaxed);
                s_status.profile_basis = s_probe_tracker.profile_basis;
            }
            s_status.plant_gate_known    = final_current_session && gates.plant_gate_known;
            s_status.plant_gate_active   = final_current_session && gates.plant_gate_active;
            s_status.space_route_known   = final_current_session && gates.space_route_known;
            s_status.space_route_active  = final_current_session && gates.space_route_active;
            s_status.heating_mode_known  = final_current_session && gates.heating_mode_known;
            s_status.heating_mode_active = final_current_session && gates.heating_mode_active;
            s_status.plant_outdoor =
                final_current_session ? plant_outdoor : logic::OutdoorEvidence{};
            s_plant_gate_ms    = final_current_session ? gates.plant_gate_ms : -1;
            s_space_route_ms   = final_current_session ? gates.space_route_ms : -1;
            s_heating_mode_ms  = final_current_session ? gates.heating_mode_ms : -1;
            s_plant_outdoor_ms = final_current_session ? gates.plant_outdoor_ms : -1;
            commit_comp_starts_locked(cycle_target_generation, cycle_generation,
                                      final_current_session, link_broken, comp_state_attempted,
                                      comp_state_valid, comp_state_running, comp_state_ms,
                                      esp_timer_get_time() / 1000, c.diagnostics_enabled);
        }
        // A failed status allocation cannot repeat this tick after its data were committed.
        s_cycle_tick++;
        report_cycle_result(final_current_session);
        return;
    }

    // Re-check immediately before committing the two externally visible stores. If /set_hp landed
    // after the session check, its generation/history-identity changes make both commits refuse the
    // old target rather than presenting A as the first sample of B.
    if (s_target_generation.load(std::memory_order_acquire) != cycle_target_generation)
        current_session = false;
    history_record_modbus(current_session ? fresh.data() : nullptr,
                          current_session ? fresh.size() : 0, history_generation);
    {
        const bool profile_settled =
            !profile_promoted && resolved_basis != ModbusProfileBasis::Probing &&
            (resolved_prof == ModbusProfile::HomeHub || resolved_prof == ModbusProfile::Altherma4);
        if (current_session && !link_broken && profile_settled) {
            checkup_modbus_confirm_source(resolved_prof, modbus_target_fp);
            checkup_record_modbus(fresh.data(), fresh.size(), resolved_prof,
                                  cycle_target_generation, consent_epoch, true, resolved_basis);
        } else if (!current_session || link_broken) {
            checkup_record_modbus(nullptr, 0, resolved_prof, cycle_target_generation, consent_epoch,
                                  false, resolved_basis);
        }
    }

    const int     committed       = static_cast<int>(fresh.size());
    const int64_t cache_commit_ms = esp_timer_get_time() / 1000;
    {
        Lock lk(s_cache_mtx);
        // Re-check while owning the store. A broken link or a target bump refuses partial cache
        // publication; if /set_hp bumps afterwards, mb_reconfigure waits and clears it itself.
        if (current_session && !link_broken &&
            s_target_generation.load(std::memory_order_acquire) == cycle_target_generation) {
            // Update in place; excess strings free outside the cache lock.
            logic::commit_cached_values_in_place(s_cache, fresh);
            s_cache_generation        = cycle_generation;
            s_cache_target_generation = cycle_target_generation;
            s_cache_commit_ms         = cache_commit_ms;
            s_mb_cache_revision.fetch_add(1, std::memory_order_release);
        } else {
            s_cache.clear();
            s_cache_generation        = 0;
            s_cache_target_generation = 0;
            s_cache_commit_ms         = -1;
            s_mb_cache_revision.fetch_add(1, std::memory_order_release);
        }
    }
    bool final_current_session = false;
    {
        Lock lk(s_mtx);
        // rx_ok/rx_fail are NOT touched here: mb_read already counts every read as it happens, and
        // a second tally added on top double-counted every successful one — a counter with two
        // owners is a counter nobody can reason about. There is no per-cycle tally at all now.
        //
        // `values` is the size of the cache just COMMITTED, not the catalog size and not the read
        // count. It answers "how many rows does this link have right now", so a partly-answering
        // hub reports the truth and a dropped link reports 0 (set in the failed-connect path above)
        // instead of the number of registers we would LIKE to have. Deliberately the COMMITTED size
        // rather than a count of successful reads: a read can succeed and still yield no row (a
        // reply whose register word does not extract), so a read count over-reports by exactly the
        // rows nobody can see. Same quantity hp_stats().values reports for the X10A cache.
        // Only a poll that still owns the current open socket can publish this session as live. A
        // framing/transport failure closes it in mb_read and keeps connected=false; Modbus
        // exception replies leave the socket open and commit the rows that really answered.
        final_current_session =
            s_sock >= 0 && s_link_generation == cycle_generation &&
            s_target_generation.load(std::memory_order_acquire) == cycle_target_generation;
        s_status.values    = final_current_session ? committed : 0;
        s_status.connected = final_current_session;
        s_poll_observed    = final_current_session;
        if (s_target_generation.load(std::memory_order_acquire) == cycle_target_generation) {
            s_status.profile       = s_active_profile.load(std::memory_order_relaxed);
            s_status.profile_basis = s_probe_tracker.profile_basis;
        }
        s_status.plant_gate_known    = final_current_session && gates.plant_gate_known;
        s_status.plant_gate_active   = final_current_session && gates.plant_gate_active;
        s_status.space_route_known   = final_current_session && gates.space_route_known;
        s_status.space_route_active  = final_current_session && gates.space_route_active;
        s_status.heating_mode_known  = final_current_session && gates.heating_mode_known;
        s_status.heating_mode_active = final_current_session && gates.heating_mode_active;
        s_status.plant_outdoor = final_current_session ? plant_outdoor : logic::OutdoorEvidence{};
        s_full_cache_status_ms = final_current_session ? cache_commit_ms : -1;
        s_plant_gate_ms        = final_current_session ? gates.plant_gate_ms : -1;
        s_space_route_ms       = final_current_session ? gates.space_route_ms : -1;
        s_heating_mode_ms      = final_current_session ? gates.heating_mode_ms : -1;
        s_plant_outdoor_ms     = final_current_session ? gates.plant_outdoor_ms : -1;
        commit_comp_starts_locked(cycle_target_generation, cycle_generation, final_current_session,
                                  link_broken, comp_state_attempted, comp_state_valid,
                                  comp_state_running, comp_state_ms, cache_commit_ms,
                                  c.diagnostics_enabled);
    }
    s_cycle_tick = profile_promoted ? 0 : s_cycle_tick + 1;
    report_cycle_result(final_current_session);
}

static void mb_task_start_if_enabled() noexcept;

static void mb_record_poll_gap(uint32_t target_generation, uint32_t consent_epoch) {
    // No Config or formatted error allocation on an OOM path. An incomplete full sweep can have
    // received replies before it threw; those replies prove a socket, not a refreshed value map.
    {
        Lock lk(s_mtx);
        s_poll_observed = false;
        if (mb_target_generation_matches(target_generation)) {
            s_comp_starts.on_link_break(target_generation, esp_timer_get_time() / 1000);
        }
    }
    checkup_record_modbus(nullptr, 0, s_active_profile.load(std::memory_order_acquire),
                          target_generation, consent_epoch, false);
}

// The task. Self-guarded like every other allocating FreeRTOS loop here (AGENTS.md → Memory,
// concurrency, and HTTP safety): an escaping std::bad_alloc would reach std::terminate and reboot
// the board over a SECOND, optional data source — the one failure this stack must never cause the
// other one.
//
// It exits itself when the HomeHub is disabled, which is what makes "no HomeHub, no stack" literal
// rather than a claim: the task, its 6 KB stack and the socket all go away.
static void mb_task(void*) {
    s_mb_task_running.store(true, std::memory_order_release);
    esp_task_wdt_add(NULL);
    OtaQuiesceState    ota_quiesce;
    bool               ota_quiesce_logged     = false;
    bool               ota_quiesce_cap_logged = false;
    TaskFailureEpisode failures;
    for (;;) {
        esp_task_wdt_reset();
        // Moved here from the end of the loop when the original four watched stacks got one sampler
        // (stack_watch.hpp): behaviourally identical, since the FreeRTOS mark is retrospective, and
        // it now sits at the same loop boundary — above the `break` that retires this task, so the
        // last cycle before a HomeHub is disabled is recorded like every other.
        stack_watch_sample(StackWatch::Modbus);
        // /set_hp installs this POD intent synchronously after its durable save. Check it before
        // every TLS-owner delay and before any Config copy: disabling must close the old socket and
        // retire this task even if the allocator is too fragmented to snapshot Config indefinitely.
        if (!s_target_enabled.load(std::memory_order_acquire)) break;

        const bool ota_active = ota_download_active();
        if (ota_quiesce_step(ota_quiesce, ota_active)) {
            s_ota_quiesced.store(true, std::memory_order_release);
            esp_task_wdt_reset();
            if (!ota_quiesce_logged) {
                diag_printf("modbus: holding off sweeps during OTA\n");
                ota_quiesce_logged = true;
            }
            vTaskDelay(pdMS_TO_TICKS(POLL_INTERVAL_S * 1000));
            continue;
        }
        s_ota_quiesced.store(false, std::memory_order_release);
        const bool ota_exhausted = ota_quiesce_exhausted(ota_quiesce, ota_active);
        if (ota_exhausted) {
            if (!ota_quiesce_cap_logged) {
                diag_printf("modbus: OTA hold-off ended after %u cycles\n",
                            static_cast<unsigned>(OTA_QUIESCE_MAX_CYCLES));
                ota_quiesce_cap_logged = true;
            }
        } else {
            ota_quiesce_logged     = false;
            ota_quiesce_cap_logged = false;
        }

        {
            MbNetworkActivity network_activity;
            bool              ota_recheck_hold = false;
            if (!ota_exhausted) {
                if (ota_download_active()) ota_recheck_hold = true;
            }
            if (ota_recheck_hold) {
                // Recheck closes the opposite race if OTA began right as we claimed network
                // activity while hold-off allowance remains. Once the hold-off cap is exhausted,
                // scheduled polling resumes even if the activity flag remains high.
            } else {
                const uint32_t cycle_target_generation =
                    s_target_generation.load(std::memory_order_acquire);
                const uint32_t cycle_consent_epoch = checkup_consent_epoch();
                try {
                    if (s_reconfigure_reset.exchange(false, std::memory_order_acq_rel)) {
                        s_backoff.silent = 0;
                        s_next_try_us.store(0, std::memory_order_release);
                    }
                    if (esp_timer_get_time() >= s_next_try_us) mb_poll_once();
                    failures.succeeded();
                } catch (const std::exception& e) {
                    // Keep the allocation guard allocation-free: constructing the UI error itself
                    // can throw when the exception was std::bad_alloc. Transport/protocol failures
                    // take the structured status_error() path before reaching this last-resort
                    // guard.
                    mb_record_poll_gap(cycle_target_generation, cycle_consent_epoch);
                    if (failures.first_failure())
                        diag_printf("modbus: cycle skipped (%s)\n", e.what());
                } catch (...) {
                    mb_record_poll_gap(cycle_target_generation, cycle_consent_epoch);
                    if (failures.first_failure()) diag_printf("modbus: cycle skipped (oom?)\n");
                }
            }
        }
        vTaskDelay(pdMS_TO_TICKS(POLL_INTERVAL_S * 1000));
    }
    mb_disconnect();
    // Complete every task-owned clear while s_task still excludes a successor. In particular an
    // old cache clear must never run after the replacement task has committed its first sample.
    {
        Lock lk(s_cache_mtx);
        s_cache.clear();
        s_cache_generation        = 0;
        s_cache_target_generation = 0;
        s_cache_commit_ms         = -1;
        s_mb_cache_revision.fetch_add(1, std::memory_order_release);
    }
    diag_printf("modbus: HomeHub disabled — stopped\n");
    esp_task_wdt_delete(NULL);
    // Retire this task's flags BEFORE a successor can exist. The successor sets s_mb_task_running
    // once, on entry — possibly on the other core before this task resumes — so clearing it after
    // the restart would leave hp_modbus_ota_quiesced() reporting a stopped stack for the
    // successor's whole life, and OTA admission would stop waiting for a live Modbus socket.
    {
        Lock lk(s_mtx);
        s_status.enabled = false;
        s_status.values  = 0;
        s_last_reply_ms  = -1;
        s_poll_observed  = false;
        reset_observation_times_locked();
        s_ota_quiesced.store(false, std::memory_order_release);
        s_mb_task_running.store(false, std::memory_order_release);
        s_task = nullptr; // publish the free slot LAST; no old-task shared writes follow
    }
    // /set_hp may have saved a new address after this task decided to retire but before it
    // cleared s_task. Its mb_reconfigure() correctly saw a task still alive and did not duplicate
    // it; now re-check the latest intent so that request is not lost in the teardown window.
    mb_task_start_if_enabled();
    vTaskDelete(nullptr);
}

// Create the task if the HomeHub is enabled and it is not already running. 6144, not hp_poll's 8192
// and not the 4096 the other diag_printf tasks take: this task runs getaddrinfo()/mdns_query_*()
// and the socket calls directly on its own stack, and syslog.cpp has already measured that same
// chain at 6144 with the note "4096 is too thin for that call chain". Its own locals are small (a
// 260 B ADU, a 23-row vector) — nothing like the /status builder that drove hp_poll's sizing. Start
// only when a persistent address is configured. Empty means no task, no browse, no requests.
static void mb_task_start_if_enabled() noexcept {
    if (!s_target_enabled.load(std::memory_order_acquire)) return;
    bool alloc_failed = false;
    {
        Lock lk(s_mtx);
        if (s_task) return;
        s_status.enabled = true;
        s_backoff.silent = 0;
        s_next_try_us    = 0;
        if (xTaskCreate(mb_task, "hp_modbus", 6144, nullptr, TASK_PRIO_MODBUS, &s_task) != pdPASS) {
            s_task           = nullptr;
            s_status.enabled = false;
            alloc_failed     = true;
        }
    }
    // Logged OUTSIDE s_mtx — the rule status_error() in this file states and enforces for exactly
    // this reason ("logging while holding s_mtx would invert the status/diag mutex order and invite
    // a deadlock"). No deadlock is reachable today, since nothing takes the diag mutex and then
    // this one, but a convention that holds everywhere except the failure path is not a convention.
    if (alloc_failed) diag_printf("modbus: task alloc failed; HomeHub disabled this boot\n");
}

bool mb_network_quiesced() { return s_network_quiesced.load(std::memory_order_acquire); }

bool mb_target_enabled() noexcept { return s_target_enabled.load(std::memory_order_acquire); }

void mb_start() {
    // The mutexes exist even when the stack does not, so /status can answer `enabled:false` rather
    // than an empty object before any task is created.
    if (!s_mtx) s_mtx = xSemaphoreCreateMutex();
    if (!s_cache_mtx) s_cache_mtx = xSemaphoreCreateMutex();
    if (!s_mtx || !s_cache_mtx) {
        diag_printf("modbus: mutex alloc failed; HomeHub disabled this boot\n");
        return;
    }
    // Pin HomeHub cache capacity in lower DRAM before mb_task and pausable sdk_mqtt start.
    try {
        std::vector<CachedValue> boot_cache;
        boot_cache.reserve(kMaxModbusCachedValues);
        Lock lk(s_cache_mtx);
        if (s_cache.capacity() < kMaxModbusCachedValues) s_cache.swap(boot_cache);
    } catch (const std::bad_alloc&) {
        diag_printf("modbus: boot cache reserve failed; lazy growth\n");
    }
    // Boot is still allowed to take a Config snapshot. The no-allocation requirement begins only
    // after a request has crossed its durable save boundary; mb_reconfigure() receives POD there.
    const Config c = config();
    s_target_enabled.store(config_modbus_enabled(c), std::memory_order_release);
    mb_task_start_if_enabled();
}

void mb_reconfigure(bool enabled) noexcept {
    if (!s_mtx || !s_cache_mtx) return;
    s_target_enabled.store(enabled, std::memory_order_release);
    s_reconfigure_reset.store(true, std::memory_order_release);
    s_next_try_us.store(0, std::memory_order_release);
    {
        // Generation and every target-bound status fact change under ONE lock. If an old poll owns
        // it first, this clear runs after its commit; if this request owns it first, every guarded
        // writer observes the new generation and refuses. There is no interval in which readers can
        // observe generation B with target A's connected/gates/error state.
        Lock     lk(s_mtx);
        uint32_t next = s_target_generation.load(std::memory_order_relaxed) + 1;
        if (next == 0) next = 1; // zero remains the pre-init/no-target sentinel
        s_target_generation.store(next, std::memory_order_release);
        s_status.last_error_code.clear();
        s_status.last_error.clear();
        s_status.last_error_detail   = -1;
        s_status.last_error_register = 0;
        s_status.connected           = false;
        s_last_reply_ms              = -1;
        s_poll_observed              = false;
        reset_observation_times_locked();
        s_status.profile             = ModbusProfile::Auto;
        s_status.profile_basis       = ModbusProfileBasis::Probing;
        s_status.values              = 0;
        s_status.plant_gate_known    = false;
        s_status.plant_gate_active   = false;
        s_status.space_route_known   = false;
        s_status.space_route_active  = false;
        s_status.heating_mode_known  = false;
        s_status.heating_mode_active = false;
        s_status.plant_outdoor       = logic::OutdoorEvidence{};
        s_comp_starts.reset();
        s_comp_starts_fast = false;
    }
    {
        Lock lk(s_cache_mtx);
        s_cache.clear();
        s_cache_generation        = 0;
        s_cache_target_generation = 0;
        s_cache_commit_ms         = -1;
        s_mb_cache_revision.fetch_add(1, std::memory_order_release);
    }
    mb_task_start_if_enabled();
    // Clearing the address is handled BY the task: its allocation-free atomic target flag is read
    // at the top of each cycle and retires it without another fallible Config snapshot. Nothing is
    // torn down from the httpd task here — the socket has exactly one owner and it stays that way.
}

size_t mb_values_capacity() { return static_cast<size_t>(def::ALTHERMA4_REG_COUNT); }

ModbusProfile mb_active_profile() {
    if (!s_mtx) return ModbusProfile::Auto;
    Lock lk(s_mtx);
    return s_status.profile;
}

bool mb_is_connected() noexcept {
    if (!s_mtx) return false;
    Lock lk(s_mtx);
    return s_status.connected;
}

size_t mb_values_snapshot(CachedValue* out, size_t max, bool& live) {
    live = false;
    if (!s_cache_mtx) return 0;
    size_t   n                       = 0;
    uint32_t cache_generation        = 0;
    uint32_t cache_target_generation = 0;
    uint32_t cache_age_s             = 0;
    {
        Lock lk(s_cache_mtx);
        n = s_cache.size() < max ? s_cache.size() : max;
        for (size_t i = 0; i < n; i++) out[i] = s_cache[i];
        cache_generation        = s_cache_generation;
        cache_target_generation = s_cache_target_generation;
        cache_age_s =
            logic::modbus_observation_age_s(s_cache_commit_ms, esp_timer_get_time() / 1000);
    }
    // The link is re-read AFTER the copy, and that order is what makes the payload invariant TRUE
    // rather than merely intended. The cache and the link state sit behind two different mutexes,
    // so a caller that checks `connected` and then copies has a window: mb_read can mark the link
    // down in between and the response still carries the previous session's last full-cycle rows as
    // though they belonged to a live session.
    //
    // Reading it afterwards closes the disconnect window without nesting the two locks. Comparing
    // generations closes the opposite RECONNECT window as well: if this copy came from session N
    // and session N+1 commits between the copy and this status read, connected may already be true
    // again, but the generations differ and the caller still omits these old rows.
    {
        Lock           lk(s_mtx);
        const uint32_t target_generation = s_target_generation.load(std::memory_order_acquire);
        const uint32_t reply_age_s       = mb_reply_age_locked();
        live = logic::modbus_cache_is_live(s_status.connected && s_poll_observed, s_link_generation,
                                           cache_generation, target_generation,
                                           cache_target_generation, cache_age_s, MB_CACHE_MAX_AGE_S,
                                           reply_age_s, MB_REPLY_MAX_AGE_S);
    }
    // Seqlock-style retry boundary: a target change overlapping the two-lock snapshot is never
    // live.
    if (live && cache_target_generation != s_target_generation.load(std::memory_order_acquire))
        live = false;
    return n;
}

bool mb_values_live() {
    // Same two-lock/generation/age decision as the copying accessor, without allocating a vector
    // merely to notice an expiry on the MQTT task's one-second tick.
    bool live = false;
    mb_values_snapshot(nullptr, 0, live);
    return live;
}

bool hp_modbus_ota_quiesced() {
    return !s_mb_task_running.load(std::memory_order_acquire) ||
           s_ota_quiesced.load(std::memory_order_acquire);
}

uint32_t mb_cache_generation() { return s_mb_cache_revision.load(std::memory_order_acquire); }

bool mb_target_generation_matches(uint32_t generation) noexcept {
    return generation != 0 && s_target_generation.load(std::memory_order_acquire) == generation;
}

} // namespace daik
