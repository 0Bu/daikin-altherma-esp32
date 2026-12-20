#pragma once
// Pure UTC timestamp formatting for the wall clock the SNTP client (main/sntp_time.cpp) establishes
// once synced. IDF-free (just <ctime>), so the framing is host-tested rather than only exercised
// once a real NTP reply lands on a board. Consumers: syslog.cpp's RFC 5424 TIMESTAMP field
// (else the "-" NILVALUE) and /status.ntp.time.
#include <cstdint>
#include <cstdio>
#include <ctime>
#include <limits>
#include <string>

namespace daik {

// Formats unix_s (seconds since epoch, UTC) + ms (0-999) as RFC 3339 / ISO 8601:
// "YYYY-MM-DDTHH:MM:SS.mmmZ" — the exact profile RFC 5424 §6.2.3 requires for its TIMESTAMP field,
// so the same string serves both callers. Returns "" for unix_s < 0 rather than rendering a garbage
// 1970-01-01 date: the caller's contract is "call this only once synced" (time_synced()), but a
// not-yet-synced sentinel must fail visibly, not silently mislabel every line as the epoch.
inline std::string rfc3339_utc(int64_t unix_s, int32_t ms = 0) {
    if (unix_s < 0) return "";
    if (ms < 0) ms = 0;
    if (ms > 999) ms = 999;
    // Nonnegative int64_t seconds fit every time_t with at least 63 value bits. Keep a range
    // check only on narrower platforms; the supported 64-bit time_t needs no runtime branch.
    if constexpr (std::numeric_limits<std::time_t>::digits < std::numeric_limits<int64_t>::digits) {
        if (unix_s > static_cast<int64_t>(std::numeric_limits<std::time_t>::max())) return "";
    }
    std::time_t t = static_cast<std::time_t>(unix_s);
    std::tm     tm_utc;
    if (!gmtime_r(&t, &tm_utc)) return ""; // UTC always; conversion failure is not a date
    // A successfully converted nonnegative Unix instant is at least 1970. RFC 3339's upper year
    // bound still needs a check before adding 1900, which can overflow for extreme timestamps.
    if (tm_utc.tm_year > 8099) return "";
    char buf[25]; // exactly 24 profile characters plus the terminator
    // ms cast to int for %d: int32_t is `long int` on the xtensa-esp32s3 toolchain (though plain
    // `int` on the host), so passing it through unchanged is a real type mismatch there even though
    // it's a no-op on the platforms where int32_t already IS int — caught by -Werror=format= in CI
    // (pinned on main/ in main/CMakeLists.txt), not by scripts/run-mock-tests.sh's host build.
    int n = std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ",
                          tm_utc.tm_year + 1900, tm_utc.tm_mon + 1, tm_utc.tm_mday,
                          tm_utc.tm_hour, tm_utc.tm_min, tm_utc.tm_sec, static_cast<int>(ms));
    if (n != 24) return ""; // failed conversion, truncation or a non-profile result
    return buf;
}

// Minimum plausible UTC Unix instant accepted from SNTP (2025-01-01T00:00:00Z) and upper bound
// fitting uint32_t journal timestamps and civil-calendar limits (2100-01-01T00:00:00Z).
inline constexpr int64_t SNTP_MIN_VALID_UNIX_S = 1735689600LL; // 2025-01-01T00:00:00Z
inline constexpr int64_t SNTP_MAX_VALID_UNIX_S = 4102444800LL; // 2100-01-01T00:00:00Z

inline constexpr bool sntp_wall_time_plausible(int64_t unix_s) {
    return static_cast<uint64_t>(unix_s) - static_cast<uint64_t>(SNTP_MIN_VALID_UNIX_S) <
           static_cast<uint64_t>(SNTP_MAX_VALID_UNIX_S - SNTP_MIN_VALID_UNIX_S);
}

// Maximum magnitude passed to adjtime() for smooth slewing (±30 min). Safely inside the 32-bit
// signed `long` microsecond range (±2,147,483,647 µs) on ESP32-S3, avoiding ESP-IDF 6.1's
// `delta->tv_sec * 1000000L` truncation inside adjtime() on large initial offsets.
inline constexpr int64_t SNTP_SMOOTH_MAX_DELTA_US = 1800LL * 1000000LL;

enum class SntpSyncAction : uint8_t {
    RejectImplausible,
    StepImmediate,
    SlewSmooth,
};

inline constexpr SntpSyncAction sntp_decide_sync_action(int64_t now_sec, int32_t now_usec,
                                                        int64_t target_sec, int32_t target_usec,
                                                        int64_t& delta_us) {
    if (!sntp_wall_time_plausible(target_sec)) return SntpSyncAction::RejectImplausible;
    if (!sntp_wall_time_plausible(now_sec)) return SntpSyncAction::StepImmediate;
    const int64_t sec_diff = target_sec - now_sec;
    if (sec_diff > 1801 || sec_diff < -1801) return SntpSyncAction::StepImmediate;
    const int64_t diff_us =
        sec_diff * 1000000LL + (static_cast<int64_t>(target_usec) - static_cast<int64_t>(now_usec));
    if (diff_us > SNTP_SMOOTH_MAX_DELTA_US || diff_us < -SNTP_SMOOTH_MAX_DELTA_US) {
        return SntpSyncAction::StepImmediate;
    }
    delta_us = diff_us;
    return SntpSyncAction::SlewSmooth;
}

} // namespace daik
