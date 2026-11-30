#pragma once
// Split an MQTT broker URI into host + port + TLS flag. IDF-free and host-tested
// (test/test_logic.cpp) so the edge cases — default ports, a bare host, a scheme-only string, a
// trailing colon, an IPv6 literal — are asserted on the host instead of only discovered on-device.
//
// Used by the /set_mqtt save-time broker pre-flight (http_config.cpp): the parsed host/port feed the
// DNS lookup + TCP probe, and is_tls selects the CA-bundle path. The scheme/TLS policy mirrors
// mqtt_ha.cpp build_client() (mqtts://|wss:// => TLS) so the pre-flight and the live bridge parse a
// broker identically.
//
// The scheme defaults MUST match what esp-mqtt itself assumes, because the pre-flight probes a port
// the CLIENT will later connect to: a divergence means a save either passes on a port nothing
// listens on or fails on a port the client never uses. esp-mqtt defaults ws://->80 and wss://->443
// (the WebSocket transports are plain HTTP(S) ports), NOT the 1883/8883 the raw-TCP transports use.
#include <string>
#include <string_view>

namespace daik {

// Parse `uri` into (host, port, is_tls). Returns false — with `err` (optional) set to a UI-ready
// reason — if the explicit scheme is unsupported/non-lowercase, the authority embeds userinfo
// (`user:pw@`), the host is empty, the explicit port is not a plain number, or the port is outside
// the TCP range. Accepts a bare `host[:port]` or a lowercase `mqtt(s)://` / `ws(s)://` URL. An
// IPv6 literal is parsed with its brackets intact (the caller's AF_INET resolve then rejects it) —
// never mis-split.
inline bool parse_mqtt_uri(const std::string& uri, std::string& host, int& port, bool& is_tls,
                           const char** err = nullptr) {
    const auto fail = [&](const char* why) {
        if (err) *err = why;
        return false;
    };
    std::string_view sv(uri);
    is_tls             = false;
    bool         is_ws = false;
    const size_t pos   = sv.find("://");
    if (pos != std::string_view::npos) {
        const std::string_view scheme = sv.substr(0, pos);
        if (scheme == "mqtt") {
            is_tls = false;
        } else if (scheme == "mqtts") {
            is_tls = true;
        } else if (scheme == "ws") {
            is_ws = true;
        } else if (scheme == "wss") {
            is_ws  = true;
            is_tls = true;
        } else {
            return fail("Unsupported broker URI scheme (use lowercase mqtt://, mqtts://, ws://, or "
                        "wss://)");
        }
        sv.remove_prefix(pos + 3);
    }
    // Drop any path BEFORE the authority/port checks, or it lands in the port field: `/mqtt` is
    // the de-facto standard path for MQTT-over-WebSocket (`wss://host:8084/mqtt`), so this is the
    // normal shape of a ws(s) broker, not an edge case. Only host/port are taken here — the caller
    // hands esp-mqtt the FULL uri (path included), so nothing is lost by trimming it off the
    // pre-flight's copy.
    const size_t slash = sv.find('/');
    if (slash != std::string_view::npos) sv = sv.substr(0, slash);
    // Reject user:pw@ before port splitting so credentials never travel or persist in mqtt_uri and
    // preflight never resolves user:pw@host as a hostname.
    if (sv.find('@') != std::string_view::npos)
        return fail("Use username and password fields instead of credentials in the broker URI");
    // Split off an explicit :port only when the trailing colon is NOT inside an IPv6 literal's
    // brackets (i.e. no ']' at/after it) — otherwise treat the whole remainder as the host and apply
    // the scheme's default port.
    std::string_view host_sv = sv;
    const size_t     colon   = sv.rfind(':');
    if (colon != std::string_view::npos && sv.find(']', colon) == std::string_view::npos) {
        host_sv                         = sv.substr(0, colon);
        const std::string_view port_str = sv.substr(colon + 1);
        // Require ALL digits and check TCP range without std::stoi, which skips leading whitespace,
        // accepts a sign, stops at trailing garbage, and introduces exception-unwind branches.
        if (port_str.empty()) return fail("Invalid port");
        uint32_t parsed_port = 0;
        for (const unsigned char ch : port_str) {
            if (ch < '0' || ch > '9') return fail("Invalid port");
            parsed_port = parsed_port * 10u + static_cast<uint32_t>(ch - '0');
            if (parsed_port > 65535u) return fail("Invalid port");
        }
        if (parsed_port < 1u) return fail("Invalid port");
        port = static_cast<int>(parsed_port);
    } else {
        port = is_ws ? (is_tls ? 443 : 80) : (is_tls ? 8883 : 1883);
    }
    if (host_sv.empty()) return fail("Invalid broker URI");
    host.assign(host_sv.data(), host_sv.size());
    return true;
}

} // namespace daik
