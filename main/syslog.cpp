#include "syslog.hpp"
#include "config.hpp"
#include "logic/task_failure.hpp"
#include "stack_watch.hpp"
#include "net.hpp"
#include "ota_update.hpp"
#include "diag_crash.hpp"
#include "diag_log.hpp"
#include "heap_guard.hpp" // heap_guard_restarts — the boot record's heap_restarts=
#include "logic/redact.hpp"
#include "nvs_storage.hpp" // nvs_storage_available — the boot record's nvs=
#include "safe_mode.hpp"
#include "sntp_time.hpp"
#include "logic/bootlog.hpp"
#include "logic/syslog_policy.hpp"
#include "logic/timestamp.hpp"
#include "esp_app_desc.h"
#include "lwip/sockets.h"
#include "lwip/netdb.h"
#include "ping/ping_sock.h"
#include "lwip/ip_addr.h"
#include "lwip/etharp.h"
#include "lwip/netif.h"
#include "freertos/FreeRTOS.h"
#include "task_config.hpp"   // TASK_PRIO_* — the firmware-wide priority table
#include "freertos/queue.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "rtos_guard.hpp"   // SemGuard — the ONE unwind-safe mutex guard
#include <cerrno>
#include <cstring>
#include <cstdio>
#include <cstdint>
#include <fcntl.h>
#include <new>
#include <exception>
#include <atomic>
#include <string_view>

namespace daik {

struct SyslogMsg {
    char text[256];
    uint16_t len;
};

static QueueHandle_t s_queue = nullptr;
static std::atomic<uint32_t> s_queue_dropped{0};
static_assert(std::atomic<uint32_t>::is_always_lock_free,
              "Syslog enqueue loss accounting must remain allocation- and lock-free");
static StaticSemaphore_t s_status_mtx_storage;
static SemaphoreHandle_t s_status_mtx = xSemaphoreCreateMutexStatic(&s_status_mtx_storage);
// Status guarded by s_status_mtx. Stored as primitives + a string-LITERAL pointer, never a
// std::string: set_status runs on this task and the reader must be able to snapshot it without any
// allocation happening while the mutex is held (see the RAII Lock note below). host/port/configured
// are not kept here — syslog_status() reads them fresh from config().
static bool        s_resolved = false;
static bool        s_reachable = false;
static const char* s_error = "";   // string literal only — assigned by set_status without allocating
static std::atomic<bool> s_network_quiesced{true};
static_assert(std::atomic<bool>::is_always_lock_free,
              "Syslog network quiesce acknowledgement must remain allocation- and lock-free");

struct SyslogNetworkActivity {
    SyslogNetworkActivity() {
        s_network_quiesced.store(false, std::memory_order_release);
    }
    ~SyslogNetworkActivity() { release(); }
    void release() {
        if (!claimed) return;
        claimed = false;
        s_network_quiesced.store(true, std::memory_order_release);
    }
    bool claimed = true;
};

// RAII guard around s_status_mtx (same idiom as config.cpp / hp_poll.cpp). Replaces the raw
// take/give pairs so an exception on a reader can't strand the mutex — which would block every later
// syslog_status()/set_status() at portMAX_DELAY and wedge the device.
namespace {
// The ONE unwind-safe mutex guard, shared by every file in this firmware (main/rtos_guard.hpp).
// This used to be a private copy here; nine of them had drifted into two different shapes.
using Lock = SemGuard;
}  // namespace

// File-scope so the control block + semaphore outlive any in-flight esp_ping session: the ping's
// internal thread is NOT joined by esp_ping_delete_session() and calls the callback unconditionally
// once started. A per-call stack frame would be a use-after-free if take() timed out first; file-scope
// storage removes the window (a stale give is drained at the next probe). Mirrors wifi.cpp's s_wd.
struct PingCtl { SemaphoreHandle_t done; uint32_t received; };
static PingCtl s_ping = { nullptr, 0 };

// `error` is a string LITERAL (every call site passes one) — stored as a bare pointer so nothing
// allocates while the mutex is held. This runs on the syslog task, whose loop guard (below) turns an
// OOM into a skipped cycle; an allocating assignment here could still leave the lock stranded on an
// unwind, so it must not allocate at all.
static void set_status(bool resolved, bool reachable, const char* error) {
    Lock lk(s_status_mtx);
    s_resolved  = resolved;
    s_reachable = reachable;
    s_error     = error ? error : "";
}

SyslogStatus syslog_status() {
    SyslogStatus copy;
    with_config([&copy](const Config& c) {
        copy.configured = !c.syslog_host.empty();
        copy.host       = c.syslog_host;
        copy.port       = c.syslog_port;
    });
    copy.resolved = false;
    copy.reachable = false;
    const char* err = "";
    {
        Lock lk(s_status_mtx);
        copy.resolved  = s_resolved;
        copy.reachable = s_reachable;
        err            = s_error;   // pointer copy under the lock — no allocation
    }
    copy.error = err;               // std::string built from the literal OUTSIDE the lock
    copy.queue_dropped = s_queue_dropped.load(std::memory_order_relaxed);
    return copy;
}

static void syslog_on_ping_end(esp_ping_handle_t hdl, void* args) {
    auto* p = static_cast<PingCtl*>(args);
    uint32_t recv = 0;
    esp_ping_get_profile(hdl, ESP_PING_PROF_REPLY, &recv, sizeof(recv));
    p->received = recv;
    xSemaphoreGive(p->done);
}

// ADVISORY reachability probe — never a delivery gate (syslog is best-effort UDP, and a healthy
// collector routinely firewalls ICMP). ARP for a local-subnet host (L2, so it works even when the
// host drops ICMP), else an ICMP echo. Returns "could we confirm the host answers?" for the /status
// hint only; when it can't measure it returns false ("unverified"), and forwarding proceeds anyway.
static bool syslog_ping_host(const struct in_addr& ip) {
    struct netif* net = netif_default;
    if (net) {
        uint32_t mask     = ip_2_ip4(&net->netmask)->addr;
        bool     is_local = ((ip.s_addr & mask) == (ip_2_ip4(&net->ip_addr)->addr & mask));
        if (is_local) {
            // Provoke an ARP request with a 0-length datagram, then read the ARP cache back.
            int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_IP);
            if (sock >= 0) {
                struct sockaddr_in addr{};
                addr.sin_family = AF_INET;
                addr.sin_port = htons(514);
                addr.sin_addr = ip;
                char buf = 0;
                sendto(sock, &buf, 0, 0, (struct sockaddr*)&addr, sizeof(addr));
                close(sock);
            }
            vTaskDelay(pdMS_TO_TICKS(150)); // let the ARP reply land
            ip4_addr_t ipaddr; ipaddr.addr = ip.s_addr;
            struct eth_addr* eth_ret = nullptr;
            const ip4_addr_t* ip_ret = nullptr;
            if (etharp_find_addr(net, &ipaddr, &eth_ret, &ip_ret) >= 0) return true;
        }
    }

    // ICMP echo (remote host, or a local host not yet in the ARP cache).
    if (!s_ping.done) return false;   // probe not initialised → can't measure → advisory "unverified"
    ip_addr_t target{};
    ip_addr_set_ip4_u32(&target, ip.s_addr);

    esp_ping_config_t cfg = ESP_PING_DEFAULT_CONFIG();
    cfg.target_addr = target;
    cfg.count       = 2;
    cfg.timeout_ms  = 800;
    cfg.interval_ms = 200;

    esp_ping_callbacks_t cbs = {};
    cbs.cb_args     = &s_ping;
    cbs.on_ping_end = syslog_on_ping_end;

    esp_ping_handle_t hdl = nullptr;
    if (esp_ping_new_session(&cfg, &cbs, &hdl) != ESP_OK || !hdl) return false;

    xSemaphoreTake(s_ping.done, 0);   // drain a stale give from a prior timed-out probe
    s_ping.received = 0;
    esp_ping_start(hdl);
    // A take() timeout here is harmless because s_ping is persistent (see above).
    xSemaphoreTake(s_ping.done, pdMS_TO_TICKS(2200));
    esp_ping_stop(hdl);
    vTaskDelay(pdMS_TO_TICKS(50));    // let the ping task context exit before deletion
    esp_ping_delete_session(hdl);
    return s_ping.received > 0;
}

// Non-blocking TCP connect fallback on the configured syslog port when ARP + ICMP do not answer.
// Closed immediately after connect verification without SO_LINGER; callers hold a positive result
// for kSyslogTcpProbeHoldMs to avoid TIME_WAIT churn on lwIP's bounded socket pool.
[[gnu::noinline]] static bool syslog_tcp_probe_host(const struct in_addr& ip, int port) {
    if (!syslog_tcp_probe_port_valid(port) || ota_download_active()) return false;

    const int sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock < 0) return false;

    const int flags = fcntl(sock, F_GETFL, 0);
    if (flags < 0 || fcntl(sock, F_SETFL, flags | O_NONBLOCK) < 0) {
        close(sock);
        return false;
    }

    struct sockaddr_in addr {};
    addr.sin_family = AF_INET;
    addr.sin_port   = htons(static_cast<uint16_t>(port));
    addr.sin_addr   = ip;

    const int rc = connect(sock, reinterpret_cast<const struct sockaddr*>(&addr), sizeof(addr));
    const int connect_err = (rc < 0) ? errno : 0;
    int       sel         = 0;
    int       so_err      = 0;
    if (rc < 0 && connect_err == EINPROGRESS) {
        for (int waited_ms = 0; waited_ms < kSyslogTcpProbeTimeoutMs && !ota_download_active();
             waited_ms += 200) {
            fd_set fdsw;
            FD_ZERO(&fdsw);
            FD_SET(sock, &fdsw);
            const int      slice_ms = (kSyslogTcpProbeTimeoutMs - waited_ms) < 200
                                          ? (kSyslogTcpProbeTimeoutMs - waited_ms)
                                          : 200;
            struct timeval tv {};
            tv.tv_usec = slice_ms * 1000;
            sel        = select(sock + 1, nullptr, &fdsw, nullptr, &tv);
            if (sel != 0) break;
        }
        if (sel > 0) {
            socklen_t len = sizeof(so_err);
            if (getsockopt(sock, SOL_SOCKET, SO_ERROR, &so_err, &len) != 0) {
                so_err = errno ? errno : EIO;
            }
        }
    }

    close(sock);
    return syslog_tcp_probe_connected(rc, connect_err, sel, so_err);
}

struct SyslogTcpHoldState {
    uint32_t   ip         = 0;
    TickType_t checked_at = 0;
    uint16_t   port       = 0;
    bool       active     = false;
};

[[gnu::noinline]] static bool syslog_probe_reachable(const struct in_addr& ip, int port,
                                                     TickType_t now, SyslogTcpHoldState& hold) {
    const uint64_t ticks_per_sec = pdMS_TO_TICKS(1000) > 0 ? pdMS_TO_TICKS(1000) : 1;
    const uint64_t elapsed_ms_64 =
        (static_cast<uint64_t>(now - hold.checked_at) * 1000ULL) / ticks_per_sec;
    const uint32_t elapsed_ms =
        elapsed_ms_64 > UINT32_MAX ? UINT32_MAX : static_cast<uint32_t>(elapsed_ms_64);
    if (syslog_tcp_probe_hold_active(hold.active, hold.ip, hold.port, ip.s_addr, port,
                                     elapsed_ms)) {
        return true;
    }
    if (syslog_ping_host(ip)) {
        hold.active = false;
        return true;
    }
    if (syslog_tcp_probe_host(ip, port)) {
        hold.active     = true;
        hold.ip         = ip.s_addr;
        hold.port       = static_cast<uint16_t>(port);
        hold.checked_at = xTaskGetTickCount();
        return true;
    }
    hold.active = false;
    return false;
}

// Frame one line as RFC 5424 and push it as a single UDP datagram. The one send path — used by the
// queue drain AND by the one-shot boot replay, so both get identical framing/error handling.
enum class SendResult { Ok, Empty, SocketFailed, SendFailed };

// `out_err` (optional) receives the errno CAPTURED AT THE FAILING CALL, before close(). The caller
// cannot read errno itself once this returns: close() is free to set errno, so a call site reading
// it afterwards may classify the close instead of the send — and this errno now decides whether the
// resolve throttle is cleared (logic/syslog_policy.hpp), so a wrong value costs a probe storm.
static SendResult syslog_sendto(int& sock, const struct sockaddr_in& dest, const char* text,
                                size_t len, int* out_err = nullptr) {
    if (out_err) *out_err = 0;
    while (len > 0 && (text[len - 1] == '\n' || text[len - 1] == '\r' || text[len - 1] == ' ')) {
        len--;
    }
    if (len == 0) return SendResult::Empty;

    if (sock < 0) {
        sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_IP);
        if (sock < 0) {
            if (out_err) *out_err = errno;
            return SendResult::SocketFailed;
        }
    }

    char packet[320];
    // RFC 5424: <PRI=14 user.info>1 SP TIMESTAMP HOSTNAME APP PROCID MSGID SD SP MSG.
    // TIMESTAMP is the SNTP wall clock (main/sntp_time.cpp) once synced, else the RFC 5424 NILVALUE
    // "-" — never a fabricated pre-epoch date. A collector conventionally substitutes its own
    // receive time for "-". These timestamps date transmission/reception, including a stored-dump
    // replay; they cannot establish when that dump was captured or which reset produced it.
    // rfc3339_utc() returns (a short-lived, heap-allocating) std::string. Caught HERE rather than
    // left to syslog_task's own top-level guard, which would be the wrong granularity: that guard
    // skips a whole cycle, and losing the datagram is a strictly worse answer than sending it with
    // the NILVALUE a collector already substitutes its own receive time for — and the once-per-boot
    // crash replay reaches this same function, where a skipped cycle would drop the crash record.
    const char* ts_str = "-";
    std::string ts;
    try {
        int64_t unix_s; int32_t ms;
        time_now(unix_s, ms);
        ts = rfc3339_utc(unix_s, ms);
        if (!ts.empty()) ts_str = ts.c_str();
    } catch (const std::bad_alloc&) {
        // ts_str stays "-"
    }
    // HOSTNAME must be the device's real network name (CONFIG_DAIKIN_HOSTNAME) so syslog entries
    // correlate with the host as seen over DHCP/mDNS — never a shortened alias.
    int pkt_len = std::snprintf(packet, sizeof(packet), "<14>1 %s " CONFIG_DAIKIN_HOSTNAME " - - - - %.*s",
                                ts_str, static_cast<int>(len), text);
    SendResult r = SendResult::Ok;
    if (pkt_len > 0) {
        // snprintf returns the length it WOULD have written; clamp to what fits or sendto reads OOB.
        if (pkt_len > static_cast<int>(sizeof(packet)) - 1) pkt_len = static_cast<int>(sizeof(packet)) - 1;
        if (sendto(sock, packet, pkt_len, 0, (struct sockaddr*)&dest, sizeof(dest)) < 0) {
            if (out_err) *out_err = errno;
            r = SendResult::SendFailed;
            close(sock);
            sock = -1;
        }
    }
    return r;
}

// One place for "a send just failed", so the sendto and socket-creation paths can't drift apart.
//
// Two things this must NOT do, both learned from a board that wedged itself:
//   * Clear the resolve throttle on a TRANSIENT error (logic/syslog_policy.hpp). Only a hard
//   routing
//     error justifies an immediate getaddrinfo() + 3×1 s ICMP probe; on ENOMEM — the ghost-
//     association case, where every datagram fails — doing that per failed line turns a chatty diag
//     stream into a probe storm that runs hardest exactly when the link is worst. Holding the
//     throttle costs nothing: the ordinary 10 s cadence still re-checks.
//   * Log per failure. At an X10A timeout every ~0.3 s that is several lines a second, which is how
//     the /diag ring ends up 100 % syslog-failure spam with the actual fault long overwritten. Log
//     the transition instead — one line when forwarding breaks, one when it recovers.
static void handle_send_failure(int err, const char* what, bool& resolved, bool& logged_state,
                                bool& have_checked, bool& send_failing, bool& tcp_reachable_hold) {
    const bool hard = syslog_error_is_hard(err);
    set_status(false, false, hard ? "Send failed" : "Send failed (transient)");
    if (hard) {
        resolved     = false; // re-resolve + re-probe now: the route/destination is implicated
        logged_state = false;
        have_checked = false;
        tcp_reachable_hold = false;
    }
    if (!send_failing) {
        send_failing = true;
        diag_printf("syslog: %s failed (error %d, %s) — forwarding paused\n", what, err,
                    hard ? "hard: re-resolving" : "transient: holding destination");
    }
}

// Replay the boot records ONCE, as soon as a collector is resolved. diag_crash_capture() runs at
// the top of app_main — before networking, before this task exists — so its crash line could only
// ever reach the in-RAM diag ring, which a chatty failure mode (an X10A timeout every ~0.3 s)
// overwrites within a minute. Result: the single most useful line for forensics was readable
// nowhere. The boot line goes out on every boot (build identity: without it a log stream cannot be
// tied to a binary); the crash records only for a current fault or stored dump
// (build_crash_log_lines returns 0 otherwise).
//
// Sent straight down syslog_sendto(), NOT via diag_printf(): by now the queue is typically full of
// the boot backlog (nothing drains it until a network + DNS are up), and syslog_send()'s enqueue is
// non-blocking — it would silently drop exactly the lines this exists to save. Returns false if a
// send failed, leaving the one-shot unlatched so the next resolve retries.
//
// Consequence of bypassing diag_printf: these lines carry no "[uptime]" prefix, unlike every other
// forwarded line. The head describes this boot's reset; summary/backtrace records describe a stored
// dump with unknown age and unknown relation to that reset, even when its ELF matches. Neither
// current uptime, syslog_sendto()'s RFC 5424 TIMESTAMP nor the collector's receive timestamp dates
// that incident. Those timestamps date only this replay/transmission/reception.
static bool syslog_replay_boot(int& sock, const struct sockaddr_in& dest) {
    // Best-effort diagnostics must never take the device down. The record builders allocate, and
    // an uncaught std::bad_alloc here would unwind through the FreeRTOS/C
    // task frames → std::terminate → reboot; because the replay re-runs on EVERY boot that would be
    // a boot LOOP, not a one-off crash. Latch the one-shot on OOM rather than retrying forever: a
    // device unable to allocate the temporary records has a worse problem than a missing log line.
    try {
        char elf_sha[65] = {0};
        esp_app_get_elf_sha256(elf_sha, sizeof(elf_sha));

        BootIdent id;
        id.version   = esp_app_get_description()->version;
        id.elf_sha   = elf_sha;
        id.reason    = diag_crash_info().reason;
        id.safe_mode = safe_mode_active();
        // The recovery state, settled at the top of app_main before this task existed — which is
        // why its own /diag lines never reach a collector and this record has to carry it.
        id.cause         = safe_mode_cause();
        id.crash_boots   = safe_mode_crash_boots();
        id.heap_restarts = heap_guard_restarts();
        id.nvs_ok        = nvs_storage_available();

        const std::string boot = build_boot_line(id);
        if (syslog_sendto(sock, dest, boot.data(), boot.size()) != SendResult::Ok) return false;

        // Short-lived and small (<= 5 lines, each below 200 bytes by construction — see
        // logic/bootlog.hpp). Allocation failure stays inside this replay's exception boundary.
        std::string lines[CRASH_LOG_LINE_MAX];
        const int n = build_crash_log_lines(diag_crash_info(), lines, CRASH_LOG_LINE_MAX);
        for (int i = 0; i < n; i++) {
            if (syslog_sendto(sock, dest, lines[i].data(), lines[i].size()) != SendResult::Ok)
                return false;
        }
        diag_printf("syslog: replayed boot record + %d crash line(s)\n", n);
        return true;
    } catch (const std::bad_alloc&) {
        diag_printf("syslog: boot replay skipped (out of memory)\n");
        return true;
    }
}

[[gnu::noinline]] static void close_syslog_sock(int& sock) noexcept {
    if (sock >= 0) {
        close(sock);
        sock = -1;
    }
}

void syslog_init() {
    s_ping.done  = xSemaphoreCreateBinary();
    s_queue = xQueueCreate(32, sizeof(SyslogMsg));
    // The queue is load-bearing (syslog_send enqueues, the task drains); without it there is no
    // syslog, so bail. Status ownership uses static storage; only the ping semaphore is advisory.
    if (!s_ping.done) diag_printf("syslog: ping semaphore alloc failed — reachability degraded\n");
    if (!s_queue) {
        diag_printf("syslog: %s alloc failed — syslog forwarding disabled this boot\n",
                    "message queue");
        return;
    }

    if (pdPASS !=
        xTaskCreate(
            [](void*) {
                struct sockaddr_in dest_addr {};
                bool resolved  = false; // DNS resolved → dest_addr valid → forwarding lines
                bool reachable = false; // advisory probe result (see syslog_ping_host)
                std::string last_host;
                int         last_port    = -1;
                bool        logged_state = false; // one-shot log of the current resolve outcome
                bool have_checked = false; // false → re-resolve immediately (boot / config change /
                                           // HARD send error)
                bool send_failing =
                    false; // latch: forwarding is broken → log the transition, not every line
                bool replayed =
                    false; // one-shot: the boot/crash records have gone out (see
                           // syslog_replay_boot) — never re-sent on a re-resolve/reconnect
                TickType_t       last_check = 0;
                const TickType_t check_interval =
                    pdMS_TO_TICKS(10000); // re-resolve + re-probe cadence
                SyslogTcpHoldState tcp_hold{};

                int                sock = -1;
                TaskFailureEpisode failures;
                while (true) {
                    stack_watch_sample(StackWatch::Syslog);
                    // OTA diagnostics themselves wake this queue. Do not answer those lines with a
                    // Config copy, DNS/ping work or a fresh UDP socket beside the TLS handshake.
                    // The fixed queue is intentionally allowed to buffer/drop best-effort syslog
                    // while /diag and serial retain the authoritative local evidence.
                    if (ota_download_active()) {
                        vTaskDelay(pdMS_TO_TICKS(250));
                        continue;
                    }
                    SyslogNetworkActivity network_activity;
                    if (ota_download_active()) {
                        vTaskDelay(pdMS_TO_TICKS(250));
                        continue;
                    }
                    // Guard the whole cycle like mqtt_task/poll_task (AGENTS.md → Memory,
                    // concurrency, and HTTP safety): this loop runs getaddrinfo/last_host, and a
                    // FreeRTOS task entry is a C-frame boundary — an escaping std::bad_alloc would
                    // reach std::terminate and reboot, dropping the poll cycle + MQTT the reboot
                    // was supposed to preserve. Skip the cycle, keep the last state, delay so a
                    // starved task can't hot-spin. (The "syslog:" tag self-drops from forwarding;
                    // the line still reaches /diag + serial.)
                    bool skipped = false;
                    try {
                        std::string syslog_host;
                        int         syslog_port = 0;
                        with_config([&](const Config& c) {
                            syslog_host = c.syslog_host;
                            syslog_port = c.syslog_port;
                        });
                        const bool configured = !syslog_host.empty();
                        const bool network_up = net_is_up();

                        if (!configured) {
                            close_syslog_sock(sock);
                            tcp_hold = {};
                            if (resolved || reachable) {
                                resolved = reachable = false;
                                set_status(false, false, "");
                            }
                            // Release before blocking indefinitely so unconfigured syslog does not
                            // hold OTA quiesce when no collector is configured.
                            network_activity.release();
                            // Block until a line arrives, then drop it (nothing to forward) — no
                            // busy-spin.
                            SyslogMsg msg;
                            xQueueReceive(s_queue, &msg, portMAX_DELAY);
                            failures.succeeded();
                            continue;
                        }

                        if (!network_up) {
                            close_syslog_sock(sock);
                            tcp_hold.active = false;
                            if (resolved) {
                                resolved  = false;
                                reachable = false;
                                set_status(false, false, "Network disconnected");
                            }
                            network_activity.release();
                            vTaskDelay(pdMS_TO_TICKS(2000));
                            failures.succeeded();
                            continue;
                        }

                        // Config changed → re-resolve now.
                        if (syslog_host != last_host || syslog_port != last_port) {
                            close_syslog_sock(sock);
                            resolved     = false;
                            reachable    = false;
                            tcp_hold     = {};
                            last_host    = syslog_host;
                            last_port    = syslog_port;
                            logged_state = false;
                            have_checked = false;
                            set_status(false, false, "");
                            diag_printf("syslog: target set to %s:%d\n",
                                        DiagLogIdentifier(last_host).c_str(), last_port);
                        }

                        // Throttle the resolve+probe to check_interval. NOTE: gate on have_checked,
                        // NOT on !resolved — a persistently failing DNS/host must not re-run
                        // getaddrinfo()+ping every loop (that churned ~3 KB of ping-session heap
                        // every ~2.4 s, a fragmentation risk).
                        TickType_t now = xTaskGetTickCount();
                        if (!have_checked || (now - last_check >= check_interval)) {
                            last_check   = now;
                            have_checked = true;

                            struct addrinfo hints {
                            }, *res = nullptr;
                            hints.ai_family   = AF_INET;
                            hints.ai_socktype = SOCK_DGRAM;
                            char port_str[16];
                            std::snprintf(port_str, sizeof(port_str), "%d", syslog_port);
                            int err = getaddrinfo(syslog_host.c_str(), port_str, &hints, &res);
                            if (err == 0 && res != nullptr) {
                                std::memcpy(&dest_addr, res->ai_addr, sizeof(struct sockaddr_in));
                                freeaddrinfo(res);
                                resolved  = true; // DNS ok → forward regardless
                                reachable = syslog_probe_reachable(dest_addr.sin_addr, syslog_port,
                                                                   now, tcp_hold);
                                set_status(true, reachable, "");
                                if (!logged_state) {
                                    char ip_str[32];
                                    inet_ntop(AF_INET, &dest_addr.sin_addr, ip_str, sizeof(ip_str));
                                    diag_printf("syslog: forwarding to %s (%s), reachable=%s\n",
                                                DiagLogIdentifier(syslog_host).c_str(), ip_str,
                                                reachable ? "yes" : "no-ping-reply");
                                    logged_state = true;
                                }
                                // First reachable collector of this boot → replay what happened
                                // before it existed. Ahead of the queue drain, so the crash leads
                                // the backlog rather than trailing it.
                                if (!replayed) replayed = syslog_replay_boot(sock, dest_addr);
                            } else {
                                close_syslog_sock(sock);
                                resolved        = false;
                                reachable       = false;
                                tcp_hold.active = false;
                                set_status(false, false, "DNS lookup failed");
                                if (!logged_state) {
                                    diag_printf("syslog: DNS lookup failed for %s (error %d)\n",
                                                DiagLogIdentifier(syslog_host).c_str(), err);
                                    logged_state = true;
                                }
                            }
                        }

                        // Release while waiting in the queue; re-claim only when forwarding a
                        // datagram so idle wait does not hold OTA quiesce.
                        network_activity.release();

                        // Drain one line from the ring; non-blocking poll with timeout so a quiet
                        // bus doesn't spin. The queue is sized to survive network jitter without
                        // dropping lines.
                        SyslogMsg msg;
                        if (xQueueReceive(s_queue, &msg, pdMS_TO_TICKS(500)) == pdTRUE) {
                            if (resolved && !ota_download_active()) {
                                SyslogNetworkActivity send_activity;
                                if (!ota_download_active()) {
                                    int err = 0;
                                    switch (
                                        syslog_sendto(sock, dest_addr, msg.text, msg.len, &err)) {
                                    case SendResult::Ok:
                                        if (send_failing) { // first line through after an outage
                                            diag_printf("syslog: forwarding recovered\n");
                                            send_failing = false;
                                        }
                                        break;
                                    case SendResult::Empty: // nothing to send — neither success nor
                                                            // failure
                                        break;
                                    // Whether this clears the resolve throttle now depends on WHICH
                                    // error it was (logic/syslog_policy.hpp), not merely that one
                                    // occurred.
                                    case SendResult::SendFailed:
                                        handle_send_failure(err, "sendto", resolved, logged_state,
                                                            have_checked, send_failing,
                                                            tcp_hold.active);
                                        break;
                                    case SendResult::SocketFailed:
                                        handle_send_failure(err, "socket creation", resolved,
                                                            logged_state, have_checked,
                                                            send_failing, tcp_hold.active);
                                        break;
                                    }
                                }
                            }
                        }
                        failures.succeeded();
                    } catch (const std::exception& e) {
                        if (failures.first_failure())
                            diag_printf("syslog: task cycle skipped (%s)\n", e.what());
                        skipped = true;
                    } catch (...) {
                        if (failures.first_failure())
                            diag_printf("syslog: task cycle skipped (%s)\n", "oom?");
                        skipped = true;
                    }
                    if (skipped) {
                        network_activity.release();
                        close_syslog_sock(sock);
                        vTaskDelay(pdMS_TO_TICKS(1000));
                    }
                }
                // 6144: this task runs getaddrinfo() + raw socket()/sendto() directly on its own
                // stack (unlike esp-mqtt, whose socket work lives in an internal task). 4096 is too
                // thin for that call chain.
            },
            "syslog_task", 6144, nullptr, TASK_PRIO_SYSLOG, nullptr))
        diag_printf("syslog: %s alloc failed — syslog forwarding disabled this boot\n", "task");
}

bool syslog_network_quiesced() { return s_network_quiesced.load(std::memory_order_acquire); }

void syslog_send(const char* msg, size_t len) {
    if (!s_queue) return;

    // Loop guard: the syslog task's own diagnostics all contain the "syslog:" module tag, so drop
    // them before enqueue (they still appear in /diag). A substring match — not a prefix — because
    // diag_printf prepends an uptime stamp ("[  123.456] syslog: …").
    std::string_view sv(msg, len);
    if (sv.find("syslog:") != std::string_view::npos) {
        return;
    }

    SyslogMsg m;
    if (len >= sizeof(m.text)) {
        len = sizeof(m.text) - 1;
    }
    std::memcpy(m.text, msg, len);
    m.text[len] = '\0';
    m.len = len;
    if (xQueueSend(s_queue, &m, 0) != pdTRUE) {
        // Nonblocking and silent: logging here would recurse through diag_printf/syslog_send.
        // Count queue rejection only, never claim whether any accepted UDP datagram was delivered.
        uint32_t dropped = s_queue_dropped.load(std::memory_order_relaxed);
        while (dropped != UINT32_MAX && !s_queue_dropped.compare_exchange_weak(
                                            dropped, dropped + 1, std::memory_order_relaxed)) {}
    }
}

} // namespace daik
