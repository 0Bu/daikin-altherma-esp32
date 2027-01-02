#pragma once
// Captive setup portal: SoftAP "daikin-altherma-esp32-setup" + a DNS catch-all so any request opens
// www/setup.html (served gzipped from the embedded setup.html.gz). Runs when no WiFi is
// configured; POST /set_wifi persists creds and reboots into STA.

namespace daik {

void provisioning_start_ap();

// Tear down the open SoftAP + captive DNS when a trusted wired LAN comes up after the portal
// started. Returns true ONLY after the SoftAP radio has been stopped and provisioning_ap_active()
// cleared; fails closed (keeping provisioning_ap_active() true) if esp_wifi_stop() fails.
bool provisioning_stop_ap();

// Is the OPEN setup SoftAP running right now? THE input to the HTTP trust surface
// (logic/http_surface.hpp's http_surface_for): the restricted route set exists because an
// unauthenticated radio client can associate, so it is this AP's existence that must decide —
// not the absence of a WiFi station, which a board carried by an Ethernet cable also has.
bool provisioning_ap_active();

// Lock-free guard serializing Improv Serial Wi-Fi operations (scan/trial connect) against late
// Ethernet AP teardown (provisioning_stop_ap). Returns false if the AP is inactive or stopping.
bool provisioning_improv_wifi_enter() noexcept;
void provisioning_improv_wifi_leave() noexcept;
bool provisioning_improv_wifi_busy() noexcept;

} // namespace daik
