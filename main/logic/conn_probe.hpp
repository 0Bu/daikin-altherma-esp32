#pragma once
// Shared allocation-free network probe policy and NTP packet codec. Pure, IDF-free, host-tested
// (test/test_logic.cpp).
//
// Used by main/net_probe.cpp, main/syslog.cpp, main/sntp_time.cpp, and main/http_config.cpp so
// MQTT, Syslog, NTP, and HomeHub share one classification vocabulary and zero-ping reachability
// semantics without duplicating socket classification or NTP wire parsing.
#include <cerrno>
#include <cstddef>
#include <cstdint>

namespace daik {

enum class ConnProbeResult : uint8_t {
    Ok = 0,
    InvalidArg,
    DnsFailed,
    Timeout,
    Refused,
    NetUnreach,
    HostUnreach,
    InvalidReply,
    Aborted,
    Failed,
};

inline constexpr size_t   kNtpPacketBytes    = 48;
inline constexpr uint32_t kNtpUnixEpochDelta = 2208988800u;
inline constexpr uint32_t kNtpMinValidUnixS =
    1735689600u; // 2025-01-01T00:00:00Z, matches SNTP_MIN_VALID_UNIX_S

inline constexpr uint32_t kNtpProbeHealthyIntervalMs = 900000u;
inline constexpr uint32_t kNtpProbeRetryMinMs        = 15000u;
inline constexpr uint32_t kNtpProbeRetryMidMs        = 60000u;
inline constexpr uint32_t kNtpProbeRetryMaxMs        = 300000u;

inline bool conn_probe_port_valid(int port) { return port >= 1 && port <= 65535; }

inline ConnProbeResult conn_probe_classify_errno(int err) {
    switch (err) {
    case 0:
        return ConnProbeResult::Ok;
    case ECONNREFUSED:
        return ConnProbeResult::Refused;
    case ETIMEDOUT:
        return ConnProbeResult::Timeout;
    case ENETUNREACH:
        return ConnProbeResult::NetUnreach;
    case EHOSTUNREACH:
    case EHOSTDOWN:
        return ConnProbeResult::HostUnreach;
    default:
        return ConnProbeResult::Failed;
    }
}

inline ConnProbeResult conn_probe_classify_tcp(int connect_rc, int connect_err, int select_rc,
                                               int so_error) {
    if (connect_rc == 0) return ConnProbeResult::Ok;
    if (connect_err != EINPROGRESS) return conn_probe_classify_errno(connect_err);
    if (select_rc == 0) return ConnProbeResult::Timeout;
    if (select_rc < 0) return ConnProbeResult::Failed;
    return conn_probe_classify_errno(so_error);
}

inline const char* conn_probe_error_text(ConnProbeResult r) {
    switch (r) {
    case ConnProbeResult::Ok:
        return "";
    case ConnProbeResult::InvalidArg:
        return "Invalid address or port";
    case ConnProbeResult::DnsFailed:
        return "DNS lookup failed";
    case ConnProbeResult::Timeout:
        return "Connection timed out";
    case ConnProbeResult::Refused:
        return "Connection refused";
    case ConnProbeResult::NetUnreach:
        return "Network unreachable";
    case ConnProbeResult::HostUnreach:
        return "Host unreachable";
    case ConnProbeResult::InvalidReply:
        return "Invalid NTP response";
    case ConnProbeResult::Aborted:
        return "Device busy";
    case ConnProbeResult::Failed:
    default:
        return "Connection failed";
    }
}

inline const char* conn_probe_error_code(ConnProbeResult r) {
    switch (r) {
    case ConnProbeResult::Ok:
        return "";
    case ConnProbeResult::InvalidArg:
        return "invalid_arg";
    case ConnProbeResult::DnsFailed:
        return "dns_failed";
    case ConnProbeResult::Timeout:
        return "connect_timeout";
    case ConnProbeResult::Refused:
        return "connection_refused";
    case ConnProbeResult::NetUnreach:
        return "network_unreachable";
    case ConnProbeResult::HostUnreach:
        return "host_unreachable";
    case ConnProbeResult::InvalidReply:
        return "invalid_reply";
    case ConnProbeResult::Aborted:
        return "device_busy";
    case ConnProbeResult::Failed:
    default:
        return "connect_failed";
    }
}

inline uint32_t conn_probe_read_be32(const uint8_t* p) {
    return (static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) |
           (static_cast<uint32_t>(p[2]) << 8) | static_cast<uint32_t>(p[3]);
}

inline void conn_probe_write_be32(uint8_t* p, uint32_t v) {
    p[0] = static_cast<uint8_t>(v >> 24);
    p[1] = static_cast<uint8_t>(v >> 16);
    p[2] = static_cast<uint8_t>(v >> 8);
    p[3] = static_cast<uint8_t>(v);
}

inline void ntp_probe_build_request(uint8_t (&pkt)[kNtpPacketBytes], uint32_t nonce_sec,
                                    uint32_t nonce_frac) {
    for (size_t i = 0; i < kNtpPacketBytes; ++i) pkt[i] = 0;
    pkt[0] = 0x23; // LI=0, VN=4, Mode=3 (client)
    conn_probe_write_be32(pkt + 40, nonce_sec);
    conn_probe_write_be32(pkt + 44, nonce_frac);
}

inline bool ntp_probe_validate_reply(const uint8_t* pkt, size_t len, uint32_t expected_orig_sec,
                                     uint32_t expected_orig_frac) {
    if (!pkt || len < kNtpPacketBytes) return false;
    const uint8_t li      = static_cast<uint8_t>((pkt[0] >> 6) & 0x3u);
    const uint8_t mode    = static_cast<uint8_t>(pkt[0] & 0x7u);
    const uint8_t stratum = pkt[1];
    if (li == 3u) return false;
    if (mode != 4u && mode != 5u) return false;
    if (stratum == 0u || stratum > 15u) return false;
    if (conn_probe_read_be32(pkt + 24) != expected_orig_sec ||
        conn_probe_read_be32(pkt + 28) != expected_orig_frac)
        return false;
    const uint32_t tx_sec = conn_probe_read_be32(pkt + 40);
    if (tx_sec < kNtpUnixEpochDelta) return false;
    return (tx_sec - kNtpUnixEpochDelta) >= kNtpMinValidUnixS;
}

inline uint32_t ntp_probe_retry_delay_ms(uint8_t consecutive_failures) {
    if (consecutive_failures <= 1u) return kNtpProbeRetryMinMs;
    if (consecutive_failures == 2u) return kNtpProbeRetryMidMs;
    return kNtpProbeRetryMaxMs;
}

inline bool ntp_probe_due(bool have_checked, bool last_ok, uint8_t consecutive_failures,
                          uint32_t elapsed_ms) {
    if (!have_checked) return true;
    if (last_ok) return elapsed_ms >= kNtpProbeHealthyIntervalMs;
    return elapsed_ms >= ntp_probe_retry_delay_ms(consecutive_failures);
}

} // namespace daik
