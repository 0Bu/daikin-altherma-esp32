// Improv Wi-Fi Serial v1 responder (first-time setup over USB only).
// Runs strictly on the existing main task while the open setup AP is active and no Wi-Fi
// credentials are stored in NVS. Normal operation never allocates this state, installs no
// extra task, and incurs zero runtime heap overhead.
//
// Compiled with -fno-exceptions: all transient state lives on the heap via new (std::nothrow),
// and atomic Config persistence delegates to config_save_wifi_nothrow() in config.cpp.
#include "improv_serial.hpp"

#include "config.hpp"
#include "logic/improv_serial.hpp"
#include "nvs_storage.hpp"
#include "provisioning.hpp"
#include "stack_watch.hpp"
#include "wifi.hpp"

#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <new>
#include <string_view>
#include <unistd.h>

#include "esp_app_desc.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_netif_defaults.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "esp_wifi_default.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sdkconfig.h"

#if defined(CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG) && CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
#include "driver/usb_serial_jtag_vfs.h"
#include "hal/usb_serial_jtag_ll.h"
#elif defined(CONFIG_ESP_CONSOLE_UART) && CONFIG_ESP_CONSOLE_UART
#include "driver/uart.h"
#include "driver/uart_vfs.h"
#endif

namespace daik {

namespace {

static const char* TAG = "improv";

#if defined(CONFIG_IDF_TARGET_ESP32S3)
constexpr std::string_view kImprovChipFamily = "ESP32-S3";
#elif defined(CONFIG_IDF_TARGET_ESP32C3)
constexpr std::string_view kImprovChipFamily = "ESP32-C3";
#elif defined(CONFIG_IDF_TARGET_ESP32C6)
constexpr std::string_view kImprovChipFamily = "ESP32-C6";
#else
constexpr std::string_view kImprovChipFamily = "ESP32";
#endif

void improv_zero_mem(void* ptr, size_t len) noexcept {
    volatile uint8_t* p = static_cast<volatile uint8_t*>(ptr);
    for (size_t i = 0; i < len; ++i) p[i] = 0;
}

struct ImprovSession {
    ImprovParser     parser{};
    uint8_t          tx_buf[kImprovMaxPacketBytes] = {};
    uint8_t          rx_buf[64]                    = {};
    wifi_config_t    sta_cfg{};
    char             ssid_buf[33] = {};
    char             pass_buf[65] = {};
    char             url_buf[96]  = {};
    esp_netif_t*     sta_netif    = nullptr;
    bool             sta_ready    = false;
    std::atomic<int> sta_got_ip{0};
    std::atomic<int> sta_disconnects{0};
    std::atomic<int> sta_last_reason{0};

    ~ImprovSession() noexcept {
        improv_zero_mem(rx_buf, sizeof(rx_buf));
        improv_zero_mem(pass_buf, sizeof(pass_buf));
        improv_zero_mem(sta_cfg.sta.password, sizeof(sta_cfg.sta.password));
    }
};

void improv_console_init() noexcept {
#if defined(CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG) && CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
    // Keep binary TX intact (no \n -> \r\n expansion). RX bypasses VFS via usb_serial_jtag_ll
    // because ESP-IDF's non-driver VFS read() returns EWOULDBLOCK unconditionally under O_NONBLOCK.
    usb_serial_jtag_vfs_set_tx_line_endings(ESP_LINE_ENDINGS_LF);
#elif defined(CONFIG_ESP_CONSOLE_UART) && CONFIG_ESP_CONSOLE_UART
    const auto console_uart = static_cast<uart_port_t>(CONFIG_ESP_CONSOLE_UART_NUM);
    if (!uart_is_driver_installed(console_uart)) {
        if (uart_driver_install(console_uart, 512, 0, 0, nullptr, 0) == ESP_OK) {
            uart_vfs_dev_use_driver(CONFIG_ESP_CONSOLE_UART_NUM);
        }
    }
    (void)uart_vfs_dev_port_set_tx_line_endings(CONFIG_ESP_CONSOLE_UART_NUM, ESP_LINE_ENDINGS_LF);
#endif
}

ssize_t improv_read_rx(uint8_t* dst, size_t cap) noexcept {
#if defined(CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG) && CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
    return static_cast<ssize_t>(usb_serial_jtag_ll_read_rxfifo(dst, static_cast<uint32_t>(cap)));
#elif defined(CONFIG_ESP_CONSOLE_UART) && CONFIG_ESP_CONSOLE_UART
    const auto console_uart = static_cast<uart_port_t>(CONFIG_ESP_CONSOLE_UART_NUM);
    if (!uart_is_driver_installed(console_uart)) return 0;
    return static_cast<ssize_t>(uart_read_bytes(console_uart, dst, cap, 0));
#else
    (void)dst;
    (void)cap;
    return 0;
#endif
}

void improv_write_raw(const uint8_t* data, size_t len) noexcept {
    if (!data || len == 0) return;
    flockfile(stdout);
    (void)fflush(stdout);
    size_t sent    = 0;
    int    retries = 0;
    while (sent < len && retries < 20) {
        const ssize_t n = write(STDOUT_FILENO, data + sent, len - sent);
        if (n > 0) {
            sent += static_cast<size_t>(n);
            retries = 0;
            continue;
        }
        if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) {
            ++retries;
            vTaskDelay(pdMS_TO_TICKS(5));
            continue;
        }
        break;
    }
    funlockfile(stdout);
}

void improv_send_state(ImprovSession& s, ImprovState state) noexcept {
    const size_t n = improv_encode_state(state, s.tx_buf, sizeof(s.tx_buf));
    improv_write_raw(s.tx_buf, n);
}

void improv_send_error(ImprovSession& s, ImprovError err) noexcept {
    const size_t n = improv_encode_error(err, s.tx_buf, sizeof(s.tx_buf));
    improv_write_raw(s.tx_buf, n);
}

void improv_send_rpc_result(ImprovSession& s, ImprovRpc cmd, const std::string_view* strings,
                            size_t count) noexcept {
    const size_t n = improv_encode_rpc_result(cmd, strings, count, s.tx_buf, sizeof(s.tx_buf));
    improv_write_raw(s.tx_buf, n);
}

void improv_fail_ready(ImprovSession& s, ImprovError err) noexcept {
    improv_send_error(s, err);
    improv_send_state(s, ImprovState::Ready);
}

struct ImprovWifiGuard {
    bool active = false;
    ImprovWifiGuard() noexcept : active(provisioning_improv_wifi_enter()) {}
    ~ImprovWifiGuard() noexcept {
        if (active) provisioning_improv_wifi_leave();
    }
};

// Serializes RAM-only esp_wifi_set_config() against wifi_forget_persisted_config()'s temporary
// WIFI_STORAGE_FLASH window during factory reset so user credentials can never land in flash.
bool improv_set_sta_config_ram_only(wifi_config_t& cfg) noexcept {
    if (!wifi_ram_config_enter()) return false;
    struct RamGuard {
        ~RamGuard() noexcept { wifi_ram_config_leave(); }
    } ram_guard{};
    if (nvs_factory_reset_latched()) return false;
    return esp_wifi_set_config(WIFI_IF_STA, &cfg) == ESP_OK;
}

bool improv_ensure_sta(ImprovSession& s) noexcept {
    if (s.sta_ready) return true;
    esp_netif_t* netif   = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
    const bool   created = (netif == nullptr);
    if (created) {
        const esp_netif_config_t sta_config = ESP_NETIF_DEFAULT_WIFI_STA();
        netif                               = esp_netif_new(&sta_config);
        if (!netif) return false;
        if (esp_netif_attach_wifi_station(netif) != ESP_OK) {
            esp_netif_destroy_default_wifi(netif);
            return false;
        }
        (void)esp_netif_set_hostname(netif, CONFIG_DAIKIN_HOSTNAME);
    }
    if (esp_wifi_set_default_wifi_sta_handlers() != ESP_OK ||
        esp_wifi_set_mode(WIFI_MODE_APSTA) != ESP_OK) {
        if (created) esp_netif_destroy_default_wifi(netif);
        return false;
    }
    s.sta_netif = netif;
    s.sta_ready = true;
    return true;
}

void improv_sta_event_handler(void* arg, esp_event_base_t base, int32_t id, void* data) noexcept {
    auto* sess = static_cast<ImprovSession*>(arg);
    if (!sess) return;
    if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        const auto* ev = static_cast<const ip_event_got_ip_t*>(data);
        if (ev && ev->esp_netif == sess->sta_netif) sess->sta_got_ip.store(1);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        if (data) {
            const auto* ev = static_cast<const wifi_event_sta_disconnected_t*>(data);
            sess->sta_last_reason.store(static_cast<int>(ev->reason));
        }
        sess->sta_disconnects.fetch_add(1);
    }
}

bool improv_reason_is_fast_fail(int reason) noexcept {
    return reason == WIFI_REASON_AUTH_FAIL || reason == WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT ||
           reason == WIFI_REASON_HANDSHAKE_TIMEOUT || reason == WIFI_REASON_NO_AP_FOUND ||
           reason == WIFI_REASON_MIC_FAILURE;
}

void improv_handle_device_info(ImprovSession& s) noexcept {
    const esp_app_desc_t*  desc = esp_app_get_description();
    const std::string_view ver  = (desc && desc->version[0] != '\0') ? desc->version : "unknown";
    const std::string_view fields[4] = {
        CONFIG_DAIKIN_HOSTNAME,
        ver,
        kImprovChipFamily,
        CONFIG_DAIKIN_HOSTNAME,
    };
    improv_send_rpc_result(s, ImprovRpc::GetDeviceInfo, fields, 4);
}

void improv_scan_fail(ImprovSession& s) noexcept {
    improv_send_error(s, ImprovError::Unknown);
    improv_send_rpc_result(s, ImprovRpc::GetWifiNetworks, nullptr, 0);
}

void improv_handle_scan(ImprovSession& s) noexcept {
    static constexpr uint16_t kMaxScanAps = 12;
    ImprovWifiGuard           wifi_guard{};
    if (nvs_factory_reset_latched() || !wifi_guard.active || !improv_ensure_sta(s)) {
        improv_scan_fail(s);
        return;
    }

    wifi_scan_config_t scan_cfg{};
    scan_cfg.show_hidden = false;
    if (esp_wifi_scan_start(&scan_cfg, /*block=*/true) != ESP_OK) {
        improv_scan_fail(s);
        return;
    }

    uint16_t                            count = kMaxScanAps;
    std::unique_ptr<wifi_ap_record_t[]> aps(new (std::nothrow) wifi_ap_record_t[kMaxScanAps]);
    if (!aps || esp_wifi_scan_get_ap_records(&count, aps.get()) != ESP_OK) {
        (void)esp_wifi_clear_ap_list();
        improv_scan_fail(s);
        return;
    }

    char rssi_buf[8];
    for (uint16_t i = 0; i < count; ++i) {
        const char*  raw_ssid = reinterpret_cast<const char*>(aps[i].ssid);
        const size_t ssid_len = strnlen(raw_ssid, sizeof(aps[i].ssid));
        if (ssid_len == 0) continue;
        const std::string_view ssid(raw_ssid, ssid_len);
        const std::string_view rssi = improv_format_rssi(aps[i].rssi, rssi_buf, sizeof(rssi_buf));
        const std::string_view auth = (aps[i].authmode == WIFI_AUTH_OPEN) ? "NO" : "YES";
        const std::string_view entry[3] = {ssid, rssi, auth};
        improv_send_rpc_result(s, ImprovRpc::GetWifiNetworks, entry, 3);
    }
    improv_send_rpc_result(s, ImprovRpc::GetWifiNetworks, nullptr, 0);
}

bool improv_handle_wifi_settings(ImprovSession& s, std::string_view raw_ssid,
                                 std::string_view raw_pass) noexcept {
    struct SecretWipeGuard {
        ImprovSession& sess;
        ~SecretWipeGuard() noexcept {
            sess.parser.reset();
            improv_zero_mem(sess.rx_buf, sizeof(sess.rx_buf));
            improv_zero_mem(sess.pass_buf, sizeof(sess.pass_buf));
            improv_zero_mem(sess.sta_cfg.sta.password, sizeof(sess.sta_cfg.sta.password));
        }
    } wipe_guard{s};

    if (!improv_wifi_credentials_valid(raw_ssid, raw_pass)) {
        improv_fail_ready(s, ImprovError::InvalidRpc);
        return false;
    }
    // Copy out of the parser buffer before any subsequent read/parse work.
    std::memcpy(s.ssid_buf, raw_ssid.data(), raw_ssid.size());
    s.ssid_buf[raw_ssid.size()] = '\0';
    std::memcpy(s.pass_buf, raw_pass.data(), raw_pass.size());
    s.pass_buf[raw_pass.size()] = '\0';
    const std::string_view ssid(s.ssid_buf, raw_ssid.size());
    const std::string_view pass(s.pass_buf, raw_pass.size());

    improv_send_error(s, ImprovError::None);
    improv_send_state(s, ImprovState::Provisioning);

    ImprovWifiGuard wifi_guard{};
    if (nvs_factory_reset_latched() || !wifi_guard.active || !improv_ensure_sta(s)) {
        improv_fail_ready(s, ImprovError::Unknown);
        return false;
    }

    // Disconnect any lingering STA session before zeroing counters and registering callbacks
    // so asynchronous ASSOC_LEAVE events from an earlier attempt cannot pollute this trial.
    (void)esp_wifi_disconnect();
    vTaskDelay(pdMS_TO_TICKS(50));
    s.sta_got_ip.store(0);
    s.sta_disconnects.store(0);
    s.sta_last_reason.store(0);

    struct StaAttemptGuard {
        ImprovSession&               sess;
        esp_event_handler_instance_t wifi_h              = nullptr;
        esp_event_handler_instance_t ip_h                = nullptr;
        bool                         disconnect_on_exit  = true;
        bool                         wipe_driver_on_exit = false;
        void                         detach_events() noexcept {
            if (ip_h) {
                (void)esp_event_handler_instance_unregister(IP_EVENT, IP_EVENT_STA_GOT_IP, ip_h);
                ip_h = nullptr;
            }
            if (wifi_h) {
                (void)esp_event_handler_instance_unregister(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED,
                                                                                    wifi_h);
                wifi_h = nullptr;
            }
        }
        ~StaAttemptGuard() noexcept {
            detach_events();
            if (disconnect_on_exit) (void)esp_wifi_disconnect();
            if (wipe_driver_on_exit) {
                improv_zero_mem(&sess.sta_cfg, sizeof(sess.sta_cfg));
                (void)improv_set_sta_config_ram_only(sess.sta_cfg);
            }
        }
    } attempt_guard{s};

    if (esp_event_handler_instance_register(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED,
                                            improv_sta_event_handler, &s,
                                            &attempt_guard.wifi_h) != ESP_OK ||
        esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP, improv_sta_event_handler,
                                            &s, &attempt_guard.ip_h) != ESP_OK) {
        improv_fail_ready(s, ImprovError::Unknown);
        return false;
    }

    std::memset(&s.sta_cfg, 0, sizeof(s.sta_cfg));
    static_assert(sizeof(s.sta_cfg.sta.ssid) == 32 && sizeof(s.sta_cfg.sta.password) == 64);
    std::memcpy(s.sta_cfg.sta.ssid, ssid.data(), ssid.size());
    std::memcpy(s.sta_cfg.sta.password, pass.data(), pass.size());
    s.sta_cfg.sta.threshold.authmode = pass.empty() ? WIFI_AUTH_OPEN : WIFI_AUTH_WPA2_PSK;
    s.sta_cfg.sta.scan_method        = WIFI_ALL_CHANNEL_SCAN;
    s.sta_cfg.sta.sort_method        = WIFI_CONNECT_AP_BY_SIGNAL;
    s.sta_cfg.sta.sae_pwe_h2e        = WPA3_SAE_PWE_BOTH;

    if (!improv_set_sta_config_ram_only(s.sta_cfg)) {
        improv_fail_ready(s, ImprovError::UnableToConnect);
        return false;
    }
    attempt_guard.wipe_driver_on_exit = true;
    if (esp_wifi_connect() != ESP_OK) {
        improv_fail_ready(s, ImprovError::UnableToConnect);
        return false;
    }

    static constexpr int64_t kConnectTimeoutUs = 15LL * 1000LL * 1000LL;
    const int64_t            started_us        = esp_timer_get_time();
    int                      handled_disc      = 0;
    bool                     connected         = false;
    while ((esp_timer_get_time() - started_us) < kConnectTimeoutUs) {
        stack_watch_sample(StackWatch::Main);
        if (nvs_factory_reset_latched()) break;
        if (s.sta_got_ip.load() != 0) {
            connected = true;
            break;
        }
        const int disc = s.sta_disconnects.load();
        if (disc > handled_disc) {
            handled_disc     = disc;
            const int reason = s.sta_last_reason.load();
            if (handled_disc >= 2 && improv_reason_is_fast_fail(reason)) break;
            if (handled_disc >= 3) break;
            vTaskDelay(pdMS_TO_TICKS(400));
            if (nvs_factory_reset_latched()) break;
            if (s.sta_got_ip.load() != 0) {
                connected = true;
                break;
            }
            const esp_err_t rc = esp_wifi_connect();
            if (rc != ESP_OK && rc != ESP_ERR_WIFI_CONN) break;
        }
        vTaskDelay(pdMS_TO_TICKS(50));
    }

    if (!connected) {
        improv_fail_ready(s, ImprovError::UnableToConnect);
        return false;
    }

    if (nvs_restart_held_by_factory_reset("improv") || !config_save_wifi_nothrow(ssid, pass)) {
        improv_fail_ready(s, ImprovError::Unknown);
        return false;
    }
    attempt_guard.disconnect_on_exit  = false;
    attempt_guard.wipe_driver_on_exit = false;
    attempt_guard.detach_events();

    static constexpr std::string_view kHttpPrefix  = "http://";
    static constexpr std::string_view kLocalSuffix = ".local";
    constexpr std::string_view        host(CONFIG_DAIKIN_HOSTNAME);
    constexpr size_t url_len = kHttpPrefix.size() + host.size() + kLocalSuffix.size();
    static_assert(url_len < sizeof(s.url_buf));
    std::memcpy(s.url_buf, kHttpPrefix.data(), kHttpPrefix.size());
    std::memcpy(s.url_buf + kHttpPrefix.size(), host.data(), host.size());
    std::memcpy(s.url_buf + kHttpPrefix.size() + host.size(), kLocalSuffix.data(),
                kLocalSuffix.size());
    const std::string_view url_field[1] = {std::string_view(s.url_buf, url_len)};

    improv_send_state(s, ImprovState::Provisioned);
    improv_send_rpc_result(s, ImprovRpc::SendWifiSettings, url_field, 1);
    (void)fsync(STDOUT_FILENO);
    ESP_LOGI(TAG, "Improv Serial Wi-Fi saved; restarting into normal mode");
    return true;
}

bool improv_poll_once(ImprovSession& s) noexcept {
    // Bound RX work per tick so noisy/floating RX can never starve IDLE or trip the TWDT.
    static constexpr int kMaxReadsPerTick = 4;
    for (int reads = 0; reads < kMaxReadsPerTick; ++reads) {
        const ssize_t n = improv_read_rx(s.rx_buf, sizeof(s.rx_buf));
        if (n <= 0) break;
        for (ssize_t i = 0; i < n; ++i) {
            ImprovCommand          cmd{};
            const ImprovFeedStatus st = s.parser.feed(s.rx_buf[i], cmd);
            switch (st) {
            case ImprovFeedStatus::NeedMore:
                break;
            case ImprovFeedStatus::ChecksumError:
            case ImprovFeedStatus::InvalidPacket:
                improv_send_error(s, ImprovError::InvalidRpc);
                break;
            case ImprovFeedStatus::UnknownCommand:
                improv_send_error(s, ImprovError::UnknownRpc);
                break;
            case ImprovFeedStatus::ValidCommand:
                switch (cmd.command) {
                case ImprovRpc::GetCurrentState:
                    improv_send_state(s, ImprovState::Ready);
                    break;
                case ImprovRpc::GetDeviceInfo:
                    improv_handle_device_info(s);
                    break;
                case ImprovRpc::GetWifiNetworks:
                    improv_handle_scan(s);
                    break;
                case ImprovRpc::SendWifiSettings:
                    return improv_handle_wifi_settings(s, cmd.ssid, cmd.password);
                }
                break;
            }
        }
    }
    return false;
}

} // namespace

__attribute__((noinline)) void improv_serial_run() noexcept {
    std::unique_ptr<ImprovSession> improv(new (std::nothrow) ImprovSession{});
    if (!improv) {
        ESP_LOGW(TAG, "Improv Serial disabled this boot (session alloc failed)");
        return;
    }
    improv_console_init();
    bool want_restart = false;
    while (provisioning_ap_active() && !wifi_configured() && !nvs_factory_reset_latched()) {
        stack_watch_sample(StackWatch::Main);
        if (improv_poll_once(*improv)) {
            want_restart = true;
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    improv.reset();
    if (!want_restart) return;
    vTaskDelay(pdMS_TO_TICKS(300));
    stack_watch_sample(StackWatch::Main);
    if (nvs_restart_held_by_factory_reset("improv")) return;
    esp_restart();
    for (;;) vTaskDelay(pdMS_TO_TICKS(10000));
}

} // namespace daik
