// SNTP client bring-up and gentle UDP-123 reachability probe. See sntp_time.hpp.
#include "sntp_time.hpp"
#include "config.hpp"
#include "diag_log.hpp"
#include "net_probe.hpp"
#include "ota_update.hpp"
#include "rtos_guard.hpp"
#include "logic/conn_probe.hpp"
#include "logic/redact.hpp"
#include "logic/timestamp.hpp"
#include "esp_err.h"
#include "esp_netif_sntp.h"
#include "esp_random.h"
#include "esp_sntp.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "sdkconfig.h"
#include <atomic>
#include <cstring>
#include <sys/time.h>

namespace daik {

// Backs the `const char*` the SNTP client is handed: lwip's sntp module stores the pointer itself
// (it does not copy the string), so it must stay valid for the client's whole lifetime — a
// function-local std::string from config().ntp_server would dangle the moment sntp_time_start()
// returns. File-scope static gives it process lifetime. Resolved once at startup from the runtime
// config (config.cpp already folds the NVS override / Kconfig default down to one non-empty string,
// same as syslog_host); POST /set_ntp changes it by rebooting into a fresh config_load(), not by
// mutating this live, so there's no reason to re-read config() anywhere below.
static std::string s_server;
// Set from the sync callback (an internal SNTP task), read from the httpd/diag/syslog tasks. An
// std::atomic<bool>, not volatile: volatile gives no cross-task visibility or ordering guarantee in
// the C++ memory model, so a cross-task flag is exactly what atomics are for. Once true it never
// reverts: a later resolve failure doesn't undo the settimeofday() the first successful sync applied,
// so the wall clock stays valid (if increasingly stale) rather than flapping back to "unsynced".
static std::atomic<bool> s_synced{false};
static std::atomic<bool> s_started{false};
static std::atomic<bool> s_implausible_logged{false};

static StaticSemaphore_t s_status_mtx_storage;
static SemaphoreHandle_t s_status_mtx    = xSemaphoreCreateMutexStatic(&s_status_mtx_storage);
static bool              s_reachable     = false;
static const char*       s_error         = "";
static bool              s_have_checked  = false;
static uint8_t           s_failures      = 0;
static int64_t           s_last_check_ms = 0;

void sntp_on_sync_internal(struct timeval*) {
    struct timeval tv {};
    gettimeofday(&tv, nullptr);
    const int64_t sec = static_cast<int64_t>(tv.tv_sec);
    if (!sntp_wall_time_plausible(sec)) {
        s_synced.store(false, std::memory_order_release);
        if (!s_implausible_logged.exchange(true, std::memory_order_acq_rel)) {
            diag_printf("sntp: ignoring implausible clock (%s): %lld\n",
                        DiagLogIdentifier(s_server).c_str(), static_cast<long long>(sec));
        }
        return;
    }
    s_implausible_logged.store(false, std::memory_order_relaxed);
    const int64_t now_ms = esp_timer_get_time() / 1000;
    {
        SemGuard lk(s_status_mtx);
        s_reachable     = true;
        s_error         = "";
        s_have_checked  = true;
        s_failures      = 0;
        s_last_check_ms = now_ms;
    }
    if (!s_synced.exchange(true, std::memory_order_acq_rel)) {
        diag_printf("sntp: time synced (%s)\n", DiagLogIdentifier(s_server).c_str());
    }
}

void sntp_log_implausible_target(int64_t sec) {
    if (!s_implausible_logged.exchange(true, std::memory_order_acq_rel)) {
        diag_printf("sntp: ignoring implausible clock (%s): %lld\n",
                    DiagLogIdentifier(s_server).c_str(), static_cast<long long>(sec));
    }
}

void sntp_time_start() {
    s_server              = with_config([](const Config& c) { return c.ntp_server; });
    esp_sntp_config_t cfg = ESP_NETIF_SNTP_DEFAULT_CONFIG(s_server.c_str());
    cfg.smooth_sync       = true;
    cfg.sync_cb           = sntp_on_sync_internal;
    cfg.wait_for_sync = false; // nobody blocks on the sync semaphore here — skip allocating one
    esp_err_t err = esp_netif_sntp_init(&cfg);
    s_started.store(true, std::memory_order_release);
    if (err != ESP_OK)
        diag_printf("sntp: init failed (%s): %s\n", DiagLogIdentifier(s_server).c_str(),
                    esp_err_to_name(err));
}

bool time_synced() { return s_synced; }

void time_now(int64_t& unix_s, int32_t& ms) {
    if (!s_synced) {
        unix_s = -1;
        ms     = 0;
        return;
    }
    // Read straight from newlib's clock rather than tracking our own uptime-since-sync offset: the
    // sync callback already drove it via settimeofday(), and re-deriving it here would just be a
    // second, driftable copy of what gettimeofday() already gives for free.
    struct timeval tv {};
    gettimeofday(&tv, nullptr);
    const int64_t sec = static_cast<int64_t>(tv.tv_sec);
    if (!sntp_wall_time_plausible(sec)) {
        unix_s = -1;
        ms     = 0;
        return;
    }
    unix_s = sec;
    ms     = static_cast<int32_t>(tv.tv_usec / 1000);
}

[[gnu::noinline]] void sntp_probe_tick(bool network_up) {
    if (!s_started.load(std::memory_order_acquire) || s_server.empty() || ota_download_active())
        return;
    const int64_t now_ms = esp_timer_get_time() / 1000;

    if (!network_up) {
        SemGuard lk(s_status_mtx);
        if (s_have_checked || s_synced.load(std::memory_order_acquire)) {
            s_reachable = false;
            s_error     = "Network disconnected";
        }
        return;
    }

    bool    have_checked = false;
    bool    last_ok      = false;
    uint8_t failures     = 0;
    int64_t last_ms      = 0;
    {
        SemGuard lk(s_status_mtx);
        have_checked = s_have_checked;
        last_ok      = s_reachable;
        failures     = s_failures;
        last_ms      = s_last_check_ms;
    }
    const int64_t  diff_ms = now_ms - last_ms;
    const uint32_t elapsed_ms =
        diff_ms <= 0 ? 0u : (diff_ms > UINT32_MAX ? UINT32_MAX : static_cast<uint32_t>(diff_ms));
    if (!ntp_probe_due(have_checked, last_ok, failures, elapsed_ms)) return;

    const ConnProbeResult res =
        net_probe_ntp_udp(s_server.c_str(), 1500, esp_random(), esp_random(), ota_download_active);
    if (res == ConnProbeResult::Aborted) return;

    const int64_t done_ms       = esp_timer_get_time() / 1000;
    bool          log_recovered = false;
    bool          log_failed    = false;
    const char*   err_text      = "";
    {
        SemGuard lk(s_status_mtx);
        if (res == ConnProbeResult::Ok) {
            log_recovered = s_have_checked && !s_reachable;
            s_reachable   = true;
            s_error       = "";
            s_failures    = 0;
        } else {
            err_text    = conn_probe_error_text(res);
            log_failed  = !s_have_checked || s_reachable || std::strcmp(s_error, err_text) != 0;
            s_reachable = false;
            s_error     = err_text;
            if (s_failures < 255) ++s_failures;
        }
        s_have_checked  = true;
        s_last_check_ms = done_ms;
    }
    if (log_recovered) {
        diag_printf("sntp: reachability recovered (%s)\n", DiagLogIdentifier(s_server).c_str());
    } else if (log_failed) {
        diag_printf("sntp: reachability check failed (%s): %s\n",
                    DiagLogIdentifier(s_server).c_str(), err_text);
    }
}

TimeStatus time_status() {
    TimeStatus s;
    if (!s_started.load(std::memory_order_acquire)) return s;
    s.server = s_server;
    int32_t ms;
    time_now(s.unix_time, ms);
    s.synced = s.unix_time >= 0;
    const char* err = "";
    {
        SemGuard lk(s_status_mtx);
        s.reachable = s_reachable;
        err         = s_error;
    }
    s.error = err ? err : "";
    return s;
}

} // namespace daik

// Strong override for ESP-IDF's weak sntp_sync_time(): in ESP-IDF 6.1, adjtime() converts
// `delta->tv_sec * 1000000L` into a 32-bit signed `long`, which wraps large initial cold-boot
// offsets (~57 yr) into ±2,146,000,000 µs, returns 0, and skips settimeofday(). Decide in 64-bit
// arithmetic first and call adjtime() only for bounded ±30 min slews.
extern "C" void sntp_sync_time(struct timeval* tv) {
    if (tv == nullptr) return;
    struct timeval now {};
    gettimeofday(&now, nullptr);
    int64_t                    delta_us = 0;
    const daik::SntpSyncAction action   = daik::sntp_decide_sync_action(
        static_cast<int64_t>(now.tv_sec), static_cast<int32_t>(now.tv_usec),
        static_cast<int64_t>(tv->tv_sec), static_cast<int32_t>(tv->tv_usec), delta_us);
    if (action == daik::SntpSyncAction::RejectImplausible) {
        daik::sntp_log_implausible_target(static_cast<int64_t>(tv->tv_sec));
        return;
    }
    if (action == daik::SntpSyncAction::SlewSmooth) {
        struct timeval tv_delta {};
        tv_delta.tv_sec  = static_cast<time_t>(delta_us / 1000000LL);
        tv_delta.tv_usec = static_cast<suseconds_t>(delta_us % 1000000LL);
        if (adjtime(&tv_delta, nullptr) == 0) {
            sntp_set_sync_status(SNTP_SYNC_STATUS_IN_PROGRESS);
            daik::sntp_on_sync_internal(tv);
            return;
        }
    }
    settimeofday(tv, nullptr);
    sntp_set_sync_status(SNTP_SYNC_STATUS_COMPLETED);
    daik::sntp_on_sync_internal(tv);
}
