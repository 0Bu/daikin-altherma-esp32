#pragma once
// HTTP trust-surface policy. The device serves its HTTP API on one of two very different surfaces:
//
//   SetupAp    — the fallback provisioning SoftAP (provisioning.cpp), which is WIFI_AUTH_OPEN: ANY
//                radio client in range can associate, with no credential. So only the routes needed
//                to join a network may be exposed there.
//   TrustedLan — the configured home network (STA). The full read/config/OTA/MCP API is exposed;
//                the security boundary is the LAN itself (docs/SECURITY.md, no auth/TLS by design).
//
// The bug this closes (F01): http_start() registered EVERY route regardless of mode, so on the open
// setup AP a nearby client could fetch /coredump or /diag (which can carry WiFi/MQTT secrets), read
// live state, and reach service configuration, OTA and MCP. Restricting the AP to the provisioning
// surface is what keeps the open radio from being a full control plane.
//
// Pure + host-tested (test/test_logic.cpp) so the boundary is asserted, not scattered across the
// registration call sites. http_common.cpp's http_register_on() gates each route through here; the
// captive catch-all ("/*") is registered on BOTH surfaces separately (it only ever serves the setup
// page / SPA shell, never data), so it is intentionally not listed below.
#include <cstdint>
#include <string_view>

namespace daik {

enum class HttpSurface { SetupAp, TrustedLan };

// Required recovery routes per surface. OTA rollback probation commits an image only after
// httpd_start() succeeds AND every recovery route needed by the active surface registered cleanly;
// otherwise a broken update whose web UI or OTA endpoints failed to bind stays rollback-armed.
enum HttpRecoveryRoute : uint32_t {
    HTTP_RECOVERY_NONE       = 0u,
    HTTP_RECOVERY_INDEX      = 1u << 0, // GET /
    HTTP_RECOVERY_SET_WIFI   = 1u << 1, // POST /set_wifi
    HTTP_RECOVERY_CAPTIVE    = 1u << 2, // GET /*
    HTTP_RECOVERY_STATUS     = 1u << 3, // GET /status
    HTTP_RECOVERY_OTA_STATUS = 1u << 4, // GET /ota/status
    HTTP_RECOVERY_OTA_CHECK  = 1u << 5, // GET /ota/check
    HTTP_RECOVERY_OTA_UPDATE = 1u << 6, // POST /ota/update
    HTTP_RECOVERY_OTA_UPLOAD = 1u << 7, // POST /ota/upload
};

inline constexpr uint32_t http_recovery_route_bit(std::string_view path, bool is_post) noexcept {
    if (is_post) {
        if (path == "/set_wifi") return HTTP_RECOVERY_SET_WIFI;
        if (path == "/ota/update") return HTTP_RECOVERY_OTA_UPDATE;
        if (path == "/ota/upload") return HTTP_RECOVERY_OTA_UPLOAD;
        return HTTP_RECOVERY_NONE;
    }
    if (path == "/") return HTTP_RECOVERY_INDEX;
    if (path == "/*") return HTTP_RECOVERY_CAPTIVE;
    if (path == "/status") return HTTP_RECOVERY_STATUS;
    if (path == "/ota/status") return HTTP_RECOVERY_OTA_STATUS;
    if (path == "/ota/check") return HTTP_RECOVERY_OTA_CHECK;
    return HTTP_RECOVERY_NONE;
}

inline constexpr uint32_t http_recovery_routes_mask(HttpSurface surface) noexcept {
    if (surface == HttpSurface::SetupAp) {
        return HTTP_RECOVERY_INDEX | HTTP_RECOVERY_SET_WIFI | HTTP_RECOVERY_CAPTIVE;
    }
    return HTTP_RECOVERY_INDEX | HTTP_RECOVERY_STATUS | HTTP_RECOVERY_OTA_STATUS |
           HTTP_RECOVERY_OTA_CHECK | HTTP_RECOVERY_OTA_UPDATE | HTTP_RECOVERY_OTA_UPLOAD;
}

inline constexpr bool http_recovery_routes_ready(HttpSurface surface,
                                                 uint32_t    registered_mask) noexcept {
    const uint32_t required = http_recovery_routes_mask(surface);
    return (registered_mask & required) == required;
}

// WHICH surface this boot serves. The input is the one fact that actually decides it: is the OPEN
// provisioning SoftAP running (provisioning.cpp knows, because it started it)?
//
// This replaced a test on the WiFi MODE — `esp_wifi_get_mode(&m) == ESP_OK && m == WIFI_MODE_STA`,
// with every other answer falling to SetupAp. That was correct while WiFi was the only transport
// and became wrong in BOTH directions the moment a wire could carry the device:
//
//   • A board on Ethernet with no stored credentials never starts WiFi at all, so the mode reads
//     WIFI_MODE_NULL and the whole API — /status, /values, the config routes, OTA, MCP — would be
//     withheld from the LAN it is reachable on. The device would answer only the captive shell,
//     with no way to configure it and no radio to fix that through.
//   • The inverse, "a wire is up, therefore trust", is the F01 defect wearing a new hat: the setup
//     AP can be running at the same time (a cable plugged into a board that had already opened its
//     portal), and esp_http_server registers routes per SERVER, not per interface — so one open
//     radio client would reach everything.
//
// Keying on the AP itself is the only formulation that is right in both: the restricted surface
// exists because an unauthenticated radio can associate, so it is the AP's existence — not the
// absence of a station, and not the presence of a wire — that must decide. It also fails closed by
// construction rather than by a defensive `== ESP_OK`: there is no error case in a bool the
// firmware itself wrote.
// A THIRD shape was considered and deferred, so it is not re-derived: give the setup portal its
// OWN httpd with only the provisioning handlers and never create the full server in that boot, as
// the sibling firmware does (its provisioning_run() is documented as never returning). That is the
// stronger boundary — the full route set cannot be registered because it does not exist, so there
// is no flag to read wrongly and no assertion for a later refactor to simplify away. It is not what
// this firmware does because the portal here serves more than two handlers (the favicon, the
// captive catch-all, the SPA shell) and both surfaces have shared one server since F01 was fixed by
// gating REGISTRATION rather than by splitting the server. Revisit it as its own change, not as a
// rider on one that needs the runtime answer anyway.
inline HttpSurface http_surface_for(bool setup_ap_running) {
    return setup_ap_running ? HttpSurface::SetupAp : HttpSurface::TrustedLan;
}

// Does `surface` expose a route at `path` with the given method? On the trusted LAN, everything.
// On the open setup AP, ONLY: GET / , GET /index.html (setup.html), GET /favicon.ico (an inert
// static asset), and POST /set_wifi (submit credentials). Every other route —
// status/values/models/diag/coredump (including their POST clear routes), the remaining /set_*
// config, /detect, the /hp/query register probe, OTA and MCP — is withheld: an unregistered GET
// falls through to the captive catch-all (the setup page, never data), and an unregistered POST
// simply 404s.
//
// /scan is trusted-LAN-only, not part of this surface: the portal takes the SSID as free text and
// never scans, so serving a survey of every AP in range (SSIDs + RSSI, i.e. a location fingerprint)
// to any unauthenticated client that associates would buy nothing back.
inline bool http_surface_serves(HttpSurface surface, std::string_view path, bool is_post) {
    if (surface == HttpSurface::TrustedLan) return true;
    if (is_post) return path == "/set_wifi";
    return path == "/" || path == "/index.html" || path == "/favicon.ico";
}

}  // namespace daik
