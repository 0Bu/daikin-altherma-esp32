// Captive setup portal: SoftAP "daikin-altherma-esp32-setup" so WiFi can be entered from a phone.
// This file brings up the SoftAP + a captive-portal DNS; the setup page (setup.html) and /set_wifi
// are served by the ONE shared :80 server (http_server.cpp / http_status.cpp), which serves
// setup.html while unprovisioned. Running a second httpd here would collide on port 80
// (EADDRINUSE). See provisioning.hpp.
#include "provisioning.hpp"
#include "captive_dns.hpp"
#include "diag_log.hpp"
#include "nvs_storage.hpp"
#include "logic/captive.hpp"

#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include <atomic>
#include <cstdio>
#include <cstring>

namespace daik {

// Set once the SoftAP is actually up; read by http_start() and request guards to pick the trust
// surface. Cleared ONLY after esp_wifi_stop() confirms the open SoftAP radio is off.
static std::atomic<bool> s_ap_active{false};
// Bit 0: provisioning_stop_ap() teardown in progress. Bits 1..31: active Improv Wi-Fi ops (step 2).
static std::atomic<uint32_t> s_ap_guard{0};
static esp_netif_t*          s_ap_netif      = nullptr;
static esp_err_t             s_last_stop_err = ESP_OK;

bool provisioning_ap_active() { return s_ap_active.load(std::memory_order_acquire); }

bool provisioning_improv_wifi_enter() noexcept {
    uint32_t cur = s_ap_guard.load(std::memory_order_acquire);
    while (true) {
        if ((cur & 1u) != 0 || !s_ap_active.load(std::memory_order_acquire)) return false;
        if (s_ap_guard.compare_exchange_weak(cur, cur + 2u, std::memory_order_acq_rel,
                                             std::memory_order_acquire)) {
            if (!s_ap_active.load(std::memory_order_acquire)) {
                s_ap_guard.fetch_sub(2u, std::memory_order_release);
                return false;
            }
            return true;
        }
    }
}

void provisioning_improv_wifi_leave() noexcept {
    s_ap_guard.fetch_sub(2u, std::memory_order_release);
}

bool provisioning_improv_wifi_busy() noexcept {
    return (s_ap_guard.load(std::memory_order_acquire) & ~1u) != 0;
}

static const char* TAG = "prov";

// Make the SoftAP DHCP hand out 192.168.4.1 as the DNS server, so every client resolves through
// our captive DNS (captive_dns.cpp) and its plain-HTTP connectivity probe lands on the 302
// redirect to the setup page.
//
// DHCP option 114 (RFC 8910) is deliberately NOT advertised: RFC 8908 §3 requires an HTTPS
// application/captive+json API endpoint, whereas this firmware runs an HTTP-only setup portal
// (CONFIG_MBEDTLS_TLS_CLIENT_ONLY=y). Pointing option 114 at http://192.168.4.1/ (HTML) violates
// the API contract on compliant clients; DNS + HTTP 302 redirection handles captive detection.
//
// Every step is CHECKED rather than fired and forgotten: a silent failure here IS the "portal
// doesn't pop" report.
//
// Failures go to diag_printf, which in AP mode reaches the serial console only — GET /diag is
// withheld from the setup-AP surface on purpose (logic/http_surface.hpp: the ring can carry
// WiFi/MQTT secrets and the radio is open) and syslog has no network yet. The ring is still the
// right sink: main.cpp also lands here when a first-boot STA connect fails, and that board keeps
// running, so the reason belongs in the same log as the WiFi failure that preceded it.
static void offer_self_as_dns() {
    esp_netif_t* ap = esp_netif_get_handle_from_ifkey("WIFI_AP_DEF");
    if (!ap) { diag_printf("prov: no AP netif — DHCP hands out no DNS, portal won't auto-pop\n"); return; }

    esp_netif_dns_info_t dns = {};
    dns.ip.type            = ESP_IPADDR_TYPE_V4;
    dns.ip.u_addr.ip4.addr = ESP_IP4TOADDR(CAPTIVE_PORTAL_OCTETS[0], CAPTIVE_PORTAL_OCTETS[1],
                                           CAPTIVE_PORTAL_OCTETS[2], CAPTIVE_PORTAL_OCTETS[3]);
    uint8_t offer_dns = 0x02;   // dhcps_offer_t OFFER_DNS — advertise the DNS option

    // The DHCP server must be STOPPED to accept option/DNS changes; restart it either way below.
    esp_err_t stop = esp_netif_dhcps_stop(ap);
    if (stop != ESP_OK && stop != ESP_ERR_ESP_NETIF_DHCP_ALREADY_STOPPED)
        diag_printf("prov: dhcps_stop failed (%s)\n", esp_err_to_name(stop));

    esp_err_t e = esp_netif_set_dns_info(ap, ESP_NETIF_DNS_MAIN, &dns);
    if (e != ESP_OK) diag_printf("prov: set_dns_info failed (%s)\n", esp_err_to_name(e));

    e = esp_netif_dhcps_option(ap, ESP_NETIF_OP_SET, ESP_NETIF_DOMAIN_NAME_SERVER,
                               &offer_dns, sizeof(offer_dns));
    if (e != ESP_OK)
        diag_printf("prov: DNS option not offered (%s) — portal won't auto-pop\n", esp_err_to_name(e));

    e = esp_netif_dhcps_start(ap);
    if (e != ESP_OK) diag_printf("prov: dhcps_start failed (%s) — clients get no lease\n", esp_err_to_name(e));
}

void provisioning_start_ap() {
    s_last_stop_err = ESP_OK;
    s_ap_netif      = esp_netif_create_default_wifi_ap();
    // AP-ONLY, deliberately. An earlier version ran APSTA with an idle station interface for one
    // reason: esp_wifi_scan_start() needs a STARTED STA, and the setup page filled its SSID dropdown
    // from GET /scan. The portal now takes the SSID as free text and never scans, so that interface
    // (and the channel-hopping blip a scan inflicts on the associated phone) buys nothing — and
    // AP-only keeps the open radio to exactly the one job it has here.
    wifi_init_config_t ic = WIFI_INIT_CONFIG_DEFAULT();
    ic.nvs_enable         = nvs_storage_available();
    ESP_ERROR_CHECK(esp_wifi_init(&ic));
    // Keep the setup AP configuration out of the driver's NVS too. `daik_cfg` is the one persistent
    // authority; the AP is reconstructed on every unprovisioned boot.
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));

    wifi_config_t ap = {};
    strcpy(reinterpret_cast<char*>(ap.ap.ssid), "daikin-altherma-esp32-setup");
    ap.ap.ssid_len       = strlen("daikin-altherma-esp32-setup");
    ap.ap.max_connection = 4;
    ap.ap.authmode       = WIFI_AUTH_OPEN;
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_AP));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap));
    ESP_ERROR_CHECK(esp_wifi_start());
    // Before the DNS/captive plumbing, not after: http_start() reads this to pick its trust
    // surface, and an AP that is radiating while the flag still says "no portal" is the one
    // ordering that would widen the surface on an open radio.
    s_ap_active.store(true, std::memory_order_release);

    offer_self_as_dns();
    captive_dns_start();   // resolves every lookup to 192.168.4.1 -> captive-portal auto-popup
    ESP_LOGI(TAG, "setup AP 'daikin-altherma-esp32-setup' up (http://%s)", CAPTIVE_PORTAL_IP);
    diag_printf("prov: setup AP up, portal at %s\n", CAPTIVE_PORTAL_URI);
    // HTTP (setup.html + /set_wifi + captive catch-all) is served by http_start().
}

bool provisioning_stop_ap() {
    if (!s_ap_active.load(std::memory_order_acquire)) return true;
    uint32_t expected = 0;
    if (!s_ap_guard.compare_exchange_strong(expected, 1u, std::memory_order_acq_rel,
                                            std::memory_order_acquire)) {
        return false;
    }
    struct StopGuard {
        ~StopGuard() noexcept { s_ap_guard.fetch_and(~1u, std::memory_order_release); }
    } stop_guard{};
    // Stop the open radio FIRST. If esp_wifi_stop() fails, fail closed: keep s_ap_active true and
    // leave captive DNS intact so HTTP never exposes TrustedLan routes over an open SoftAP.
    const esp_err_t stop_err = esp_wifi_stop();
    if (stop_err != ESP_OK && stop_err != ESP_ERR_WIFI_NOT_INIT &&
        stop_err != ESP_ERR_WIFI_NOT_STARTED) {
        if (stop_err != s_last_stop_err) {
            s_last_stop_err = stop_err;
            diag_printf("prov: setup AP stop failed (%s) — keeping restricted HTTP surface\n",
                        esp_err_to_name(stop_err));
        }
        return false;
    }
    s_last_stop_err = ESP_OK;
    captive_dns_stop();
    if (s_ap_netif) {
        const esp_err_t dhcp_err = esp_netif_dhcps_stop(s_ap_netif);
        if (dhcp_err != ESP_OK && dhcp_err != ESP_ERR_ESP_NETIF_DHCP_ALREADY_STOPPED)
            diag_printf("prov: dhcps_stop failed (%s)\n", esp_err_to_name(dhcp_err));
    }
    const esp_err_t deinit_err = esp_wifi_deinit();
    if (deinit_err != ESP_OK && deinit_err != ESP_ERR_WIFI_NOT_INIT)
        diag_printf("prov: WiFi deinit failed (%s)\n", esp_err_to_name(deinit_err));
    if (esp_netif_t* sta = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF")) {
        esp_netif_destroy_default_wifi(sta);
    }
    if (s_ap_netif) {
        esp_netif_destroy_default_wifi(s_ap_netif);
        s_ap_netif = nullptr;
    }
    s_ap_active.store(false, std::memory_order_release);
    ESP_LOGI(TAG, "setup AP stopped");
    diag_printf("prov: setup AP stopped\n");
    return true;
}

} // namespace daik
