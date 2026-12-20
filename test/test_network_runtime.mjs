// Run complete production WiFi/syslog TUs, then remove targeted defenses in temporary sources.
// SDK adapters control event delivery, retained netif state, queue capacity and socket acceptance.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = {
  wifi: path.join(root, "main/wifi.cpp"),
  syslog: path.join(root, "main/syslog.cpp"),
  net_probe: path.join(root, "main/net_probe.cpp"),
  sntp: path.join(root, "main/sntp_time.cpp"),
  timestamp: path.join(root, "main/logic/timestamp.hpp"),
};
const sources = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, fs.readFileSync(file, "utf8")]));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daikin-network-runtime-"));
function execute(command, args, timeout = 30000) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", timeout, maxBuffer: 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.signal, null, `${command}: terminated\n${result.stdout}${result.stderr}`);
  return result;
}
function compile(name, overrides = {}) {
  const production = { ...files, ...overrides };
  const binary = path.join(dir, name);
  const result = execute(process.env.CXX || "c++", [
    "-std=c++17", "-Wall", "-Wextra", "-Werror",
    `-DWIFI_PRODUCTION_SOURCE=${JSON.stringify(production.wifi)}`,
    `-DSYSLOG_PRODUCTION_SOURCE=${JSON.stringify(production.syslog)}`,
    `-DNET_PROBE_PRODUCTION_SOURCE=${JSON.stringify(production.net_probe)}`,
    `-I${path.join(root, "test/network_runtime/stubs")}`,
    `-I${path.join(root, "main")}`, path.join(root, "test/network_runtime/fixture.cpp"), "-o", binary,
  ]);
  assert.equal(result.status, 0, `${name}: complete TUs must compile\n${result.stdout}${result.stderr}`);
  return binary;
}
function mutate(mutation) {
  const source = sources[mutation.file];
  const matches = typeof mutation.before === "string" ? source.split(mutation.before).length - 1
    : [...source.matchAll(new RegExp(mutation.before.source, mutation.before.flags + "g"))].length;
  assert.equal(matches, 1, `${mutation.name}: unique source anchor required`);
  const mutated = path.join(dir, `${mutation.name}.${mutation.file === "timestamp" ? "hpp" : "cpp"}`);
  fs.writeFileSync(mutated, source.replace(mutation.before, mutation.after));
  if (mutation.secondaryBefore) {
    assert.equal(source.split(mutation.secondaryBefore).length - 1, 1,
      `${mutation.name}: unique secondary defense anchor required`);
    fs.writeFileSync(mutated, fs.readFileSync(mutated, "utf8").replace(mutation.secondaryBefore, mutation.secondaryAfter));
  }
  if (mutation.file !== "timestamp") return { [mutation.file]: mutated };
  // Quoted includes from an original TU search its own directory first: bind the mutated header
  // explicitly rather than accidentally compiling the unmodified production timestamp helper.
  const connProbe = path.join(dir, `${mutation.name}-conn_probe.hpp`);
  const connProbeSrc = fs.readFileSync(path.join(root, "main/logic/conn_probe.hpp"), "utf8");
  fs.writeFileSync(connProbe, connProbeSrc.replace('"logic/timestamp.hpp"', JSON.stringify(mutated)));
  const netProbe = path.join(dir, `${mutation.name}-net_probe.cpp`);
  const netProbeHpp = path.join(dir, `${mutation.name}-net_probe.hpp`);
  fs.writeFileSync(
    netProbeHpp,
    fs.readFileSync(path.join(root, "main/net_probe.hpp"), "utf8")
      .replace('"logic/conn_probe.hpp"', JSON.stringify(connProbe)),
  );
  fs.writeFileSync(
    netProbe,
    sources.net_probe.replace('"net_probe.hpp"', JSON.stringify(netProbeHpp)),
  );
  const syslog = path.join(dir, `${mutation.name}-syslog.cpp`);
  fs.writeFileSync(
    syslog,
    sources.syslog
      .replace('"logic/timestamp.hpp"', JSON.stringify(mutated))
      .replace('"net_probe.hpp"', JSON.stringify(netProbeHpp))
      .replace('"logic/syslog_policy.hpp"', JSON.stringify(
        (() => {
          const sp = path.join(dir, `${mutation.name}-syslog_policy.hpp`);
          fs.writeFileSync(
            sp,
            fs.readFileSync(path.join(root, "main/logic/syslog_policy.hpp"), "utf8")
              .replace('"logic/conn_probe.hpp"', JSON.stringify(connProbe)),
          );
          return sp;
        })(),
      )),
  );
  return { syslog, net_probe: netProbe };
}
const mutations = [
  {
    name: "unconfigured-episode-reset", file: "syslog", scenario: "syslog_unconfigured_episode",
    before: "xQueueReceive(s_queue, &msg, pdMS_TO_TICKS(1000));\n                            failures.succeeded();\n                            continue;",
    after: "xQueueReceive(s_queue, &msg, pdMS_TO_TICKS(1000));\n                            continue;",
  },
  {
    name: "syslog-tcp-reachability-ignore-refused", file: "syslog", scenario: "syslog_tcp_reachability",
    before: "if (probe_res == ConnProbeResult::Ok) {\n                                    reachable = true;\n                                    set_status(true, true, \"\");\n                                } else if (probe_res != ConnProbeResult::Aborted) {\n                                    reachable = false;\n                                    set_status(true, false, conn_probe_error_text(probe_res));\n                                }",
    after: "reachable = true; set_status(true, true, \"\"); (void)probe_res;",
  },
  {
    name: "network-down-episode-reset", file: "syslog", scenario: "syslog_network_down_episode",
    before: "vTaskDelay(pdMS_TO_TICKS(2000));\n                            failures.succeeded();\n                            continue;",
    after: "vTaskDelay(pdMS_TO_TICKS(2000));\n                            continue;",
  },
  {
    name: "complete-cycle-episode-reset", file: "syslog", scenario: "syslog_complete_cycle_episode",
    before: "                        failures.succeeded();\n                    } catch (const std::exception& e) {",
    after: "                        /* mutation: retain the previous failure episode */\n                    } catch (const std::exception& e) {",
  },
  {
    name: "status-mutex-heap-allocation", file: "syslog", scenario: "status_mutex_failure",
    before: "static SemaphoreHandle_t s_status_mtx = xSemaphoreCreateMutexStatic(&s_status_mtx_storage);",
    after: "static SemaphoreHandle_t s_status_mtx = xSemaphoreCreateMutexStatic(&s_status_mtx_storage);",
    secondaryBefore: "void syslog_init() {",
    secondaryAfter: "void syslog_init() {\n    s_status_mtx = xSemaphoreCreateMutex();",
  },
  {
    name: "scan-record-capacity", file: "wifi", scenario: "scan_failure",
    before: /uint16_t\s+n = 20;/, after: "uint16_t n = 0;",
  },
  {
    name: "scan-record-result", file: "wifi", scenario: "scan_failure",
    before: "if (e == ESP_OK) e = esp_wifi_scan_get_ap_records(&n, recs);",
    after: "if (e == ESP_OK) esp_wifi_scan_get_ap_records(&n, recs);",
  },
  {
    name: "scan-list-cleanup", file: "wifi", scenario: "scan_failure",
    before: "(void)esp_wifi_clear_ap_list();", after: "/* mutation: leave the driver scan list pending */",
  },
  {
    name: "lost-ip-subscription", file: "wifi", scenario: "lost_lease",
    before: "esp_event_handler_instance_register(IP_EVENT, ESP_EVENT_ANY_ID, on_wifi, nullptr, &s_h_ip);",
    after: "esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi, nullptr, &s_h_ip);",
  },
  {
    name: "disconnect-wake-withdrawal", file: "wifi", scenario: "disconnect_retry",
    before: "s_wifi_connected = false;\n        xEventGroupClearBits(s_events, CONNECTED_BIT);",
    after: "s_wifi_connected = false; /* mutation: retain stale wake */",
  },
  {
    name: "foreign-netif", file: "wifi", scenario: "foreign_ip",
    before: "if (!e || e->esp_netif != s_sta_netif) return;", after: "if (!e) return;",
  },
  {
    name: "cached-netif", file: "wifi", scenario: "lost_lease",
    before: "if (s_wifi_connected && s_sta_netif && esp_netif_get_ip_info",
    after: "if (s_sta_netif && esp_netif_get_ip_info",
  },
  {
    name: "snapshot-withdrawal", file: "wifi", scenario: "snapshot_loss",
    before: "if (!s_wifi_connected || s_reconnects != lease) info = WifiInfo{};",
    after: "(void)lease; /* mutation: publish a withdrawn lease */",
  },
  {
    name: "snapshot-generation", file: "wifi", scenario: "snapshot_reacquisition",
    before: "if (!s_wifi_connected || s_reconnects != lease) info = WifiInfo{};",
    after: "(void)lease; if (!s_wifi_connected) info = WifiInfo{};",
  },
  {
    name: "current-boot-lease", file: "wifi", scenario: "stale_boot_wake",
    before: "wifi_boot_wake_connected(bits & CONNECTED_BIT, s_wifi_connected)",
    after: "wifi_boot_wake_connected(bits & CONNECTED_BIT, true)",
  },
  {
    name: "boot-window-remainder", file: "wifi", scenario: "stale_boot_timeout",
    before: "waited < window_ticks ? window_ticks - waited : 0", after: "((void)waited, window_ticks)",
  },
  {
    name: "known-good-retries", file: "wifi", scenario: "disconnect_retry",
    before: "if (!s_wifi_ever_connected && s_retry_num >= MAX_RETRY && !s_rollback_pending)",
    after: "if (s_retry_num >= MAX_RETRY && !s_rollback_pending)",
  },
  {
    name: "enqueue-accounting", file: "syslog", scenario: "queue_rejection",
    before: "if (xQueueSend(s_queue, &m, 0) != pdTRUE)", after: "if ((xQueueSend(s_queue, &m, 0), false))",
  },
  {
    name: "enqueue-status", file: "syslog", scenario: "queue_rejection",
    before: "copy.queue_dropped = s_queue_dropped.load(std::memory_order_relaxed);",
    after: "/* mutation: hide observed queue rejection */",
  },
  {
    name: "reentrant-loop-guard", file: "syslog", scenario: "reentrant_suppression",
    before: 'if (sv.find("syslog:") != std::string_view::npos)',
    after: 'if ((static_cast<void>(sv.find("syslog:")), false))',
  },
  {
    name: "counter-saturation", file: "syslog", scenario: "queue_saturation",
    before: "while (dropped != UINT32_MAX &&", after: "while (",
  },
  {
    // The exact-width check independently rejects year10000 too. Remove both paired defenses
    // for this profile negative control; conversion failure remains a separate one-guard test.
    name: "timestamp-profile-defense", file: "timestamp", scenario: "timestamp_framing",
    before: 'if (tm_utc.tm_year > 8099) return "";',
    after: "/* paired mutation: omit the explicit year bound */",
    secondaryBefore: 'if (n != 24) return "";',
    secondaryAfter: '(void)n; /* paired mutation: accept a truncated non-profile result */',
  },
  {
    name: "timestamp-conversion", file: "timestamp", scenario: "timestamp_framing",
    before: 'if (!gmtime_r(&t, &tm_utc)) return "";', after: "gmtime_r(&t, &tm_utc);",
  },
  {
    name: "watchdog-reassoc-count", file: "wifi", scenario: "watchdog_gateway_change",
    before: "(act == WdAction::Reassociate) ? WD_UNREACHABLE_TO_REASSOC : lw.unreachable",
    after: "lw.unreachable /* mutation: print post-reset 0/N on Reassociate */",
  },
  {
    name: "watchdog-unbaselined-log-gate", file: "wifi", scenario: "watchdog_unbaselined_from_boot",
    before: "if (has_baseline) {\n                // link_watch_step resets lw.unreachable to 0 before returning Reassociate; report",
    after: "if (true) {\n                // mutation: log no-LAN-connectivity without ICMP baseline",
  },
  {
    name: "watchdog-unbaselined-latch", file: "wifi", scenario: "watchdog_unbaselined_from_boot",
    before: "} else if (!passive_logged || gw_addr != passive_gw) {",
    after: "} else if (((void)passive_logged, (void)passive_gw, true)) { /* mutation: flood passive log every 30 s */",
  },
  {
    name: "watchdog-zero-gw-wording", file: "wifi", scenario: "watchdog_unbaselined_from_boot",
    before: 'gw_addr == 0 ? "no default gateway" : "gateway not answering ICMP"',
    after: '"gateway not answering ICMP" /* mutation: misreport missing gateway as silent ICMP */',
  },
  {
    name: "watchdog-blind-baseline-relatch", file: "wifi", scenario: "watchdog_blind_baseline_loss_and_zero_gw",
    before: "(!blind_logged || blind_logged_baseline != has_baseline)",
    after: "(!blind_logged && ((void)blind_logged_baseline, true)) /* mutation: keep stale acting-after log on baseline loss */",
  },
];
try {
  const binary = compile("production");
  const baseline = execute(binary, []);
  assert.equal(baseline.status, 0, `${baseline.stdout}${baseline.stderr}`);
  assert.match(baseline.stdout, /PASS total=24\b/);
  console.log(baseline.stdout.trim());
  for (const mutation of mutations) {
    const result = execute(compile(mutation.name, mutate(mutation)), [mutation.scenario]);
    assert.equal(result.status, 1, `${mutation.name}: oracle must reject mutation\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, new RegExp(`^FAIL ${mutation.scenario}:`, "m"));
    console.log(`negative control ${mutation.name}: rejected by ${mutation.scenario}`);
  }
  for (const [key, source] of Object.entries(sources)) {
    console.log(`network runtime ${key} sha256=${createHash("sha256").update(source).digest("hex")}`);
  }

  // Exercise esp_event_handler_instance_register failure and esp_wifi_sta_get_ap_info failure
  // directly against main/wifi.cpp without modifying the shared fixture.
  const extraDriver = path.join(dir, "extra_wifi_driver.cpp");
  fs.writeFileSync(extraDriver, String.raw`
#include "sdk.hpp"
#include <cstdarg>
#include <cstring>
#include <iostream>
#include <stdexcept>
namespace hook {
inline int fail_register_call = 0;
inline int reg_calls = 0;
inline int deinit_calls = 0;
inline int destroy_netif_calls = 0;
inline int event_delete_calls = 0;
inline esp_err_t ap_info_result = ESP_OK;
} // namespace hook
inline esp_err_t hook_register(esp_event_base_t b, int id,
                               void (*fn)(void*, esp_event_base_t, int32_t, void*),
                               void* arg, esp_event_handler_instance_t* out) {
    ++hook::reg_calls;
    if (hook::reg_calls == hook::fail_register_call) return ESP_FAIL;
    return esp_event_handler_instance_register(b, id, fn, arg, out);
}
inline esp_err_t hook_deinit() { ++hook::deinit_calls; return esp_wifi_deinit(); }
inline void hook_destroy_netif(esp_netif_t* p) {
    ++hook::destroy_netif_calls;
    esp_netif_destroy_default_wifi(p);
}
inline void hook_delete_events(EventGroupHandle_t p) {
    ++hook::event_delete_calls;
    vEventGroupDelete(p);
}
inline esp_err_t hook_get_ap_info(wifi_ap_record_t* p) {
    if (hook::ap_info_result != ESP_OK) {
        *p = wifi_ap_record_t{};
        p->rssi = -55;
        std::memset(p->bssid, 0xAA, 6);
        p->phy_11ax = true;
        return hook::ap_info_result;
    }
    return esp_wifi_sta_get_ap_info(p);
}
#define esp_event_handler_instance_register hook_register
#define esp_wifi_deinit hook_deinit
#define esp_netif_destroy_default_wifi hook_destroy_netif
#define vEventGroupDelete hook_delete_events
#define esp_wifi_sta_get_ap_info hook_get_ap_info
#include WIFI_PRODUCTION_SOURCE
#undef esp_event_handler_instance_register
#undef esp_wifi_deinit
#undef esp_netif_destroy_default_wifi
#undef vEventGroupDelete
#undef esp_wifi_sta_get_ap_info

namespace adapter {
daik::Config cfg;
int saves = 0;
std::vector<std::string> logs;
} // namespace adapter
namespace daik {
void stack_watch_sample(StackWatch) noexcept {}
Config config() { return adapter::cfg; }
bool config_save(const Config& c) { ++adapter::saves; adapter::cfg = c; return true; }
bool config_wifi_configured() { return !adapter::cfg.wifi_ssid.empty(); }
bool config_stored_blob_unreadable() { return false; }
namespace detail {
void config_lock() {}
void config_unlock() {}
const Config& config_ref_locked() { return adapter::cfg; }
} // namespace detail
bool nvs_storage_available() { return true; }
bool nvs_restart_held_by_factory_reset(const char*) { return false; }
void net_mdns_start() { ++sdk::mdns_starts; }
bool net_is_up() { return wifi_link_up(); }
void diag_printf(const char* format, ...) {
    char text[512];
    va_list args;
    va_start(args, format);
    std::vsnprintf(text, sizeof(text), format, args);
    va_end(args);
    adapter::logs.emplace_back(text);
}
} // namespace daik

#define CHECK_EX(c) do { if (!(c)) { std::cerr << "FAIL " << __func__ << ": " #c << '\n'; return 1; } } while (0)

static void reset_extra() {
    hook::fail_register_call = 0;
    hook::reg_calls = hook::deinit_calls = hook::destroy_netif_calls = hook::event_delete_calls = 0;
    hook::ap_info_result = ESP_OK;
    sdk::on_start = {};
    for (auto p : sdk::handlers) delete p;
    for (auto p : sdk::events) delete p;
    for (auto p : sdk::netifs) delete p;
    sdk::handlers.clear(); sdk::events.clear(); sdk::netifs.clear();
    sdk::restarts = sdk::mdns_starts = sdk::connects = 0;
    daik::s_events = nullptr; daik::s_sta_netif = nullptr;
    daik::s_h_wifi = daik::s_h_ip = nullptr;
    daik::s_retry_num = 0;
    daik::s_wifi_connected = daik::s_wifi_ever_connected = daik::s_rollback_pending = daik::s_sta_running = false;
    daik::s_reconnects = 0; daik::s_last_disco_reason = 0;
    adapter::cfg = daik::Config{};
    adapter::cfg.wifi_ssid = "test-wifi";
    adapter::cfg.wifi_pass = "password";
    adapter::saves = 0;
    adapter::logs.clear();
}

static int test_register_failure_no_rollback() {
    for (int fail_idx : {1, 2}) {
        reset_extra();
        adapter::cfg.wifi_rollback_active = true;
        adapter::cfg.wifi_ssid_backup = "fallback";
        adapter::cfg.wifi_pass_backup = "old-password";
        hook::fail_register_call = fail_idx;
        bool started = false;
        try {
            started = daik::wifi_start_sta();
        } catch (const RestartRequest&) {
            started = false;
        }
        CHECK_EX(!started);
        CHECK_EX(adapter::saves == 0);
        CHECK_EX(sdk::restarts == 0);
        CHECK_EX(adapter::cfg.wifi_rollback_active);
        CHECK_EX(!adapter::cfg.wifi_rolled_back);
        CHECK_EX(adapter::cfg.wifi_ssid == "test-wifi");
        CHECK_EX(sdk::handlers.empty());
        CHECK_EX(hook::deinit_calls == 1);
        CHECK_EX(hook::destroy_netif_calls == 1);
        CHECK_EX(hook::event_delete_calls == 1);
        CHECK_EX(daik::s_sta_netif == nullptr);
        CHECK_EX(daik::s_events == nullptr);
        CHECK_EX(!daik::wifi_running() && !daik::wifi_link_up());
        CHECK_EX(!daik::s_rollback_pending);
    }
    return 0;
}

static int test_ap_info_failure_clears_ap_valid() {
    reset_extra();
    sdk::on_start = [] {
        daik::s_sta_netif->ip.ip.addr = inet_addr("192.0.2.8");
        daik::s_sta_netif->ip.gw.addr = inet_addr("192.0.2.1");
        ip_event_got_ip_t event{daik::s_sta_netif, daik::s_sta_netif->ip};
        sdk::emit(IP_EVENT, IP_EVENT_STA_GOT_IP, &event);
    };
    CHECK_EX(daik::wifi_start_sta());
    hook::ap_info_result = ESP_FAIL;
    const daik::WifiInfo no_ap = daik::wifi_info();
    CHECK_EX(no_ap.connected && !no_ap.ap_valid);
    CHECK_EX(std::string(no_ap.ip) == "192.0.2.8");
    CHECK_EX(no_ap.rssi == 0 && no_ap.std[0] == '\0');
    for (uint8_t b : no_ap.bssid) CHECK_EX(b == 0);
    hook::ap_info_result = ESP_OK;
    const daik::WifiInfo with_ap = daik::wifi_info();
    CHECK_EX(with_ap.connected && with_ap.ap_valid);
    CHECK_EX(with_ap.rssi == -45 && std::string(with_ap.std) == "Wi-Fi 4");
    return 0;
}

int main(int argc, char** argv) {
    if (argc == 2 && std::string(argv[1]) == "register_failure")
        return test_register_failure_no_rollback();
    if (argc == 2 && std::string(argv[1]) == "ap_info_failure")
        return test_ap_info_failure_clears_ap_valid();
    if (test_register_failure_no_rollback() != 0) return 1;
    if (test_ap_info_failure_clears_ap_valid() != 0) return 1;
    std::cout << "PASS extra_wifi total=2\n";
    return 0;
}
`);
  function compileExtra(name, wifiPath) {
    const bin = path.join(dir, name);
    const res = execute(process.env.CXX || "c++", [
      "-std=c++17", "-Wall", "-Wextra", "-Werror",
      `-DWIFI_PRODUCTION_SOURCE=${JSON.stringify(wifiPath)}`,
      `-I${path.join(root, "test/network_runtime/stubs")}`,
      `-I${path.join(root, "main")}`, extraDriver, "-o", bin,
    ]);
    assert.equal(res.status, 0, `${name}: extra WiFi harness must compile\n${res.stdout}${res.stderr}`);
    return bin;
  }
  const extraBin = compileExtra("extra-wifi", files.wifi);
  const extraRes = execute(extraBin, []);
  assert.equal(extraRes.status, 0, `${extraRes.stdout}${extraRes.stderr}`);
  assert.match(extraRes.stdout, /PASS extra_wifi total=2\b/);
  console.log(extraRes.stdout.trim());

  const extraMutations = [
    {
      name: "ignore-ip-event-register-error",
      scenario: "register_failure",
      before: "if (ip_reg_err != ESP_OK) {",
      after: "if (false && ip_reg_err != ESP_OK) {",
    },
    {
      name: "always-mark-ap-valid",
      scenario: "ap_info_failure",
      before: "info.connected = true;",
      after: "info.connected = true; info.ap_valid = true;",
    },
  ];
  for (const m of extraMutations) {
    assert.equal(sources.wifi.split(m.before).length - 1, 1, `${m.name}: unique anchor required`);
    const mutatedWifi = path.join(dir, `${m.name}-wifi.cpp`);
    fs.writeFileSync(mutatedWifi, sources.wifi.replace(m.before, m.after));
    const negRes = execute(compileExtra(m.name, mutatedWifi), [m.scenario]);
    assert.equal(negRes.status, 1, `${m.name}: oracle must reject mutation\n${negRes.stdout}${negRes.stderr}`);
    console.log(`negative control ${m.name}: rejected by ${m.scenario}`);
  }
  // Exercise B02 late Ethernet DHCP promotion directly against complete production net.cpp +
  // provisioning.cpp (CONFIG_DAIKIN_ETH_ENABLED=1) with SDK-shaped SPI/Ethernet/WiFi adapters.
  const ethStubDir = path.join(dir, "eth_stubs");
  fs.mkdirSync(path.join(ethStubDir, "driver"), { recursive: true });
  fs.mkdirSync(path.join(ethStubDir, "freertos"), { recursive: true });
  fs.writeFileSync(path.join(ethStubDir, "eth_sdk.hpp"), String.raw`#pragma once
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <new>
#include <stdexcept>
#include <string>
#include <vector>

using esp_err_t = int;
using esp_event_base_t = const char*;
using UBaseType_t = unsigned;
using TickType_t = uint32_t;
using BaseType_t = int;
using EventBits_t = uint32_t;
using TaskHandle_t = void*;
using httpd_handle_t = void*;
constexpr esp_err_t ESP_OK = 0, ESP_FAIL = -1, ESP_ERR_INVALID_STATE = 0x103;
constexpr esp_err_t ESP_ERR_ESP_NETIF_DHCP_ALREADY_STOPPED = 0x5004;
constexpr esp_err_t ESP_ERR_WIFI_NOT_INIT = 0x3001, ESP_ERR_WIFI_NOT_STARTED = 0x3002;
constexpr int pdTRUE = 1, pdFALSE = 0, pdPASS = 1;
constexpr EventBits_t BIT0 = 1;
#define pdMS_TO_TICKS(ms) static_cast<TickType_t>(ms)
#define ESP_ERROR_CHECK(x) do { if ((x) != ESP_OK) throw std::runtime_error("ESP_ERROR_CHECK failed"); } while (0)
#define ESP_LOGI(tag, fmt, ...) do { (void)(tag); char _b[256]; std::snprintf(_b, sizeof(_b), fmt, ##__VA_ARGS__); } while (0)
#define ESP_LOGW(tag, fmt, ...) do { (void)(tag); char _b[256]; std::snprintf(_b, sizeof(_b), fmt, ##__VA_ARGS__); } while (0)
#define ESP_LOGE(tag, fmt, ...) do { (void)(tag); char _b[256]; std::snprintf(_b, sizeof(_b), fmt, ##__VA_ARGS__); } while (0)
#define CONFIG_DAIKIN_HOSTNAME "daikin-altherma-esp32"
#define CONFIG_DAIKIN_ETH_ENABLED 1
#define CONFIG_DAIKIN_ETH_SPI_SCLK 5
#define CONFIG_DAIKIN_ETH_SPI_CS 6
#define CONFIG_DAIKIN_ETH_SPI_MISO 7
#define CONFIG_DAIKIN_ETH_SPI_MOSI 8
#define CONFIG_DAIKIN_ETH_SPI_CLOCK_MHZ 16
#define CONFIG_DAIKIN_ETH_POLL_MS 10
#define CONFIG_DAIKIN_ETH_WAIT_S 1

constexpr esp_event_base_t ETH_EVENT = "ETH_EVENT", IP_EVENT = "IP_EVENT";
constexpr int32_t ESP_EVENT_ANY_ID = -1;
constexpr int32_t ETHERNET_EVENT_CONNECTED = 1, ETHERNET_EVENT_DISCONNECTED = 2;
constexpr int32_t IP_EVENT_ETH_GOT_IP = 10, IP_EVENT_ETH_LOST_IP = 11;
constexpr int ESP_MAC_ETH = 3;
constexpr int ESP_IPADDR_TYPE_V4 = 0;
constexpr int ESP_NETIF_DNS_MAIN = 0;
constexpr int ESP_NETIF_OP_SET = 1;
constexpr int ESP_NETIF_DOMAIN_NAME_SERVER = 6;
constexpr int ESP_NETIF_CAPTIVEPORTAL_URI = 114;
constexpr int WIFI_STORAGE_RAM = 0, WIFI_MODE_AP = 2, WIFI_IF_AP = 1, WIFI_AUTH_OPEN = 0;
constexpr int SPI2_HOST = 1, SPI_DMA_CH_AUTO = 3;
using spi_host_device_t = int;
using spi_device_handle_t = void*;
using esp_eth_handle_t = void*;
using esp_eth_netif_glue_handle_t = void*;
enum eth_speed_t { ETH_SPEED_10M = 0, ETH_SPEED_100M = 1 };
enum eth_duplex_t { ETH_DUPLEX_HALF = 0, ETH_DUPLEX_FULL = 1 };
enum eth_io_cmd_t { ETH_CMD_S_MAC_ADDR = 1, ETH_CMD_G_MAC_ADDR = 2, ETH_CMD_G_SPEED = 3, ETH_CMD_G_DUPLEX_MODE = 4 };
struct esp_ip4_addr_t { uint32_t addr = 0; };
struct esp_netif_ip_info_t { esp_ip4_addr_t ip{}; esp_ip4_addr_t gw{}; };
struct esp_netif_t { esp_netif_ip_info_t ip{}; std::string key; };
struct esp_ip_addr_t { int type = 0; struct { esp_ip4_addr_t ip4; } u_addr; };
struct esp_netif_dns_info_t { esp_ip_addr_t ip{}; };
struct esp_netif_inherent_config_t { int route_prio = 50; };
struct esp_netif_config_t { esp_netif_inherent_config_t* base = nullptr; };
#define ESP_NETIF_INHERENT_DEFAULT_ETH() esp_netif_inherent_config_t{}
#define ESP_NETIF_DEFAULT_ETH() esp_netif_config_t{}
#define ESP_IP4TOADDR(a,b,c,d) ((uint32_t)(a) | ((uint32_t)(b)<<8) | ((uint32_t)(c)<<16) | ((uint32_t)(d)<<24))
#define IPSTR "%u.%u.%u.%u"
#define IP2STR(p) static_cast<unsigned>((p)->addr & 255), static_cast<unsigned>(((p)->addr >> 8) & 255), static_cast<unsigned>(((p)->addr >> 16) & 255), static_cast<unsigned>(((p)->addr >> 24) & 255)
struct ip_event_got_ip_t { esp_netif_t* esp_netif = nullptr; esp_netif_ip_info_t ip_info{}; };
struct esp_app_desc_t { const char* version = "1.0.0-test"; };
inline const esp_app_desc_t* esp_app_get_description() { static esp_app_desc_t d{}; return &d; }
inline const char* esp_err_to_name(esp_err_t e) { return e == ESP_OK ? "ESP_OK" : "ESP_FAIL"; }
struct spi_bus_config_t { int mosi_io_num = -1, miso_io_num = -1, sclk_io_num = -1, quadwp_io_num = -1, quadhd_io_num = -1; };
struct spi_device_interface_config_t { int mode = 0, clock_speed_hz = 0, spics_io_num = -1, queue_size = 1; };
struct spi_transaction_t { size_t length = 0; const void* tx_buffer = nullptr; void* rx_buffer = nullptr; };
struct eth_w5500_config_t {
    struct { int int_gpio_num = -1; uint32_t poll_period_ms = 10; } base;
    spi_host_device_t spi_host_id = 0;
    const spi_device_interface_config_t* spi_devcfg = nullptr;
};
struct eth_mac_config_t {};
struct eth_phy_config_t { int reset_gpio_num = -1; };
struct esp_eth_mac_t { esp_err_t (*del)(esp_eth_mac_t*) = [](esp_eth_mac_t* p){ delete p; return ESP_OK; }; };
struct esp_eth_phy_t { esp_err_t (*del)(esp_eth_phy_t*) = [](esp_eth_phy_t* p){ delete p; return ESP_OK; }; };
struct esp_eth_config_t { esp_eth_mac_t* mac = nullptr; esp_eth_phy_t* phy = nullptr; };
#define ETH_W5500_DEFAULT_CONFIG(host, dev) eth_w5500_config_t{{}, (host), (dev)}
#define ETH_MAC_DEFAULT_CONFIG() eth_mac_config_t{}
#define ETH_PHY_DEFAULT_CONFIG() eth_phy_config_t{}
#define ETH_DEFAULT_CONFIG(m, p) esp_eth_config_t{(m), (p)}
struct wifi_init_config_t { bool nvs_enable = true; };
#define WIFI_INIT_CONFIG_DEFAULT() wifi_init_config_t{}
struct wifi_config_t { struct { uint8_t ssid[32] = {}; uint8_t ssid_len = 0; uint8_t max_connection = 4; int authmode = 0; } ap; };
struct mdns_txt_item_t { const char* key; const char* value; };
struct EventGroup { EventBits_t bits = 0; };
using EventGroupHandle_t = EventGroup*;

struct StopEthTask {};
namespace eth_sim {
struct Handler { esp_event_base_t base; int32_t id; void (*fn)(void*, esp_event_base_t, int32_t, void*); void* arg; };
inline std::vector<Handler> handlers;
inline std::vector<std::string> trace;
inline std::vector<std::string> logs;
inline esp_netif_t* ap_netif = nullptr;
inline esp_netif_t* eth_netif = nullptr;
inline void (*task_fn)(void*) = nullptr;
inline bool ap_radio_up = false;
inline bool fail_wifi_stop = false;
inline int fail_http_starts = 0;
inline int throw_http_starts = 0;
inline int fail_mdns_inits = 0;
inline bool http_running = false;
inline bool http_started_with_trusted_lan = false;
inline bool trusted_lan_started_while_ap_up = false;
inline int http_starts = 0, http_stops = 0, mdns_inits = 0, dns_starts = 0, dns_stops = 0;
inline int wait_calls = 0, delay_calls = 0;
inline std::function<void()> on_wait;
inline std::function<void()> on_delay;
inline std::function<void()> on_http_stop;
inline void reset() {
    handlers.clear(); trace.clear(); logs.clear();
    delete ap_netif; ap_netif = nullptr;
    delete eth_netif; eth_netif = nullptr;
    task_fn = nullptr;
    ap_radio_up = false; fail_wifi_stop = false;
    fail_http_starts = 0; throw_http_starts = 0; fail_mdns_inits = 0;
    http_running = false; http_started_with_trusted_lan = false; trusted_lan_started_while_ap_up = false;
    http_starts = http_stops = mdns_inits = dns_starts = dns_stops = wait_calls = delay_calls = 0;
    on_wait = {}; on_delay = {}; on_http_stop = {};
}
inline void emit(esp_event_base_t base, int32_t id, void* data = nullptr) {
    for (const auto& h : handlers)
        if (h.base == base && (h.id == ESP_EVENT_ANY_ID || h.id == id)) h.fn(h.arg, base, id, data);
}
} // namespace eth_sim

inline esp_err_t spi_bus_initialize(spi_host_device_t, const spi_bus_config_t*, int) { return ESP_OK; }
inline esp_err_t spi_bus_free(spi_host_device_t) { return ESP_OK; }
inline esp_err_t spi_bus_add_device(spi_host_device_t, const spi_device_interface_config_t*, spi_device_handle_t* out) { *out = reinterpret_cast<void*>(1); return ESP_OK; }
inline esp_err_t spi_bus_remove_device(spi_device_handle_t) { return ESP_OK; }
inline esp_err_t spi_device_polling_transmit(spi_device_handle_t, spi_transaction_t* t) {
    if (t && t->rx_buffer) static_cast<uint8_t*>(t->rx_buffer)[3] = 0x04; // W5500 VERSIONR
    return ESP_OK;
}
inline esp_eth_phy_t* esp_eth_phy_new_w5500(const eth_phy_config_t*) { return new esp_eth_phy_t{}; }
inline esp_eth_mac_t* esp_eth_mac_new_w5500(const eth_w5500_config_t*, const eth_mac_config_t*) { return new esp_eth_mac_t{}; }
inline esp_err_t esp_eth_driver_install(const esp_eth_config_t*, esp_eth_handle_t* out) { *out = reinterpret_cast<void*>(2); return ESP_OK; }
inline esp_err_t esp_eth_driver_uninstall(esp_eth_handle_t) { return ESP_OK; }
inline esp_err_t esp_eth_start(esp_eth_handle_t) { return ESP_OK; }
inline esp_err_t esp_eth_stop(esp_eth_handle_t) { return ESP_OK; }
inline esp_err_t esp_eth_ioctl(esp_eth_handle_t, eth_io_cmd_t, void*) { return ESP_OK; }
inline esp_err_t esp_read_mac(uint8_t* mac, int) { std::memset(mac, 0x22, 6); return ESP_OK; }
inline esp_eth_netif_glue_handle_t esp_eth_new_netif_glue(esp_eth_handle_t) { return reinterpret_cast<void*>(3); }
inline esp_err_t esp_eth_del_netif_glue(esp_eth_netif_glue_handle_t) { return ESP_OK; }
inline esp_netif_t* esp_netif_new(const esp_netif_config_t*) { eth_sim::eth_netif = new esp_netif_t{}; return eth_sim::eth_netif; }
inline void esp_netif_destroy(esp_netif_t* p) { if (p == eth_sim::eth_netif) eth_sim::eth_netif = nullptr; delete p; }
inline esp_err_t esp_netif_attach(esp_netif_t*, void*) { return ESP_OK; }
inline esp_err_t esp_netif_set_hostname(esp_netif_t*, const char*) { return ESP_OK; }
inline esp_err_t esp_netif_get_ip_info(esp_netif_t* n, esp_netif_ip_info_t* out) { if (!n) return ESP_FAIL; *out = n->ip; return ESP_OK; }
inline esp_netif_t* esp_netif_create_default_wifi_ap() { eth_sim::ap_netif = new esp_netif_t{{}, "WIFI_AP_DEF"}; return eth_sim::ap_netif; }
inline void esp_netif_destroy_default_wifi(void* p) { if (p == eth_sim::ap_netif) eth_sim::ap_netif = nullptr; delete static_cast<esp_netif_t*>(p); }
inline esp_netif_t* esp_netif_get_handle_from_ifkey(const char* k) { return (eth_sim::ap_netif && eth_sim::ap_netif->key == k) ? eth_sim::ap_netif : nullptr; }
inline esp_err_t esp_netif_dhcps_stop(esp_netif_t*) { return ESP_OK; }
inline esp_err_t esp_netif_dhcps_start(esp_netif_t*) { return ESP_OK; }
inline esp_err_t esp_netif_set_dns_info(esp_netif_t*, int, esp_netif_dns_info_t*) { return ESP_OK; }
inline esp_err_t esp_netif_dhcps_option(esp_netif_t*, int, int id, void*, size_t) {
    if (id == ESP_NETIF_CAPTIVEPORTAL_URI) {
        std::fprintf(stderr, "FAIL unexpected_dhcp_option_114_without_rfc8908_api\n");
        std::exit(1);
    }
    return ESP_OK;
}
inline esp_err_t esp_event_handler_register(esp_event_base_t b, int32_t id, void (*fn)(void*, esp_event_base_t, int32_t, void*), void* arg) {
    eth_sim::handlers.push_back({b, id, fn, arg}); return ESP_OK;
}
inline esp_err_t esp_event_handler_unregister(esp_event_base_t, int32_t, void (*)(void*, esp_event_base_t, int32_t, void*)) { return ESP_OK; }
inline EventGroupHandle_t xEventGroupCreate() { return new EventGroup{}; }
inline void vEventGroupDelete(EventGroupHandle_t g) { delete g; }
inline EventBits_t xEventGroupSetBits(EventGroupHandle_t g, EventBits_t b) { g->bits |= b; return g->bits; }
inline EventBits_t xEventGroupClearBits(EventGroupHandle_t g, EventBits_t b) { g->bits &= ~b; return g->bits; }
inline EventBits_t xEventGroupWaitBits(EventGroupHandle_t g, EventBits_t b, int, int, TickType_t) {
    ++eth_sim::wait_calls;
    if (eth_sim::on_wait) eth_sim::on_wait();
    return g->bits & b;
}
inline void vTaskDelay(TickType_t) {
    ++eth_sim::delay_calls;
    if (eth_sim::on_delay) eth_sim::on_delay();
}
inline BaseType_t xTaskCreate(void (*fn)(void*), const char*, uint32_t, void*, UBaseType_t, TaskHandle_t*) {
    eth_sim::task_fn = fn; return pdPASS;
}
inline esp_err_t esp_wifi_init(const wifi_init_config_t*) { return ESP_OK; }
inline esp_err_t esp_wifi_set_storage(int) { return ESP_OK; }
inline esp_err_t esp_wifi_set_mode(int) { return ESP_OK; }
inline esp_err_t esp_wifi_set_config(int, wifi_config_t*) { return ESP_OK; }
inline esp_err_t esp_wifi_start() { eth_sim::ap_radio_up = true; eth_sim::trace.push_back("esp_wifi_start"); return ESP_OK; }
inline esp_err_t esp_wifi_stop() {
    eth_sim::trace.push_back("esp_wifi_stop");
    if (eth_sim::fail_wifi_stop) return ESP_FAIL;
    eth_sim::ap_radio_up = false;
    return ESP_OK;
}
inline esp_err_t esp_wifi_deinit() { eth_sim::trace.push_back("esp_wifi_deinit"); return ESP_OK; }
inline esp_err_t mdns_init() {
    ++eth_sim::mdns_inits;
    if (eth_sim::fail_mdns_inits > 0) {
        --eth_sim::fail_mdns_inits;
        eth_sim::trace.push_back("mdns_init:fail");
        return ESP_FAIL;
    }
    eth_sim::trace.push_back("mdns_init");
    return ESP_OK;
}
inline esp_err_t mdns_hostname_set(const char*) { return ESP_OK; }
inline esp_err_t mdns_service_add(const char*, const char*, const char*, uint16_t, const mdns_txt_item_t*, size_t) { return ESP_OK; }
inline void esp_restart() { eth_sim::trace.push_back("esp_restart"); }
`);
  for (const h of [
    "sdkconfig.h", "esp_app_desc.h", "esp_err.h", "esp_event.h", "esp_log.h", "esp_mac.h",
    "esp_netif.h", "esp_system.h", "esp_wifi.h", "esp_http_server.h", "mdns.h",
    "esp_eth.h", "esp_eth_mac_w5500.h", "esp_eth_phy_w5500.h",
    "driver/spi_master.h", "freertos/FreeRTOS.h", "freertos/event_groups.h", "freertos/task.h",
  ]) {
    fs.writeFileSync(path.join(ethStubDir, h), '#pragma once\n#include "eth_sdk.hpp"\n');
  }
  const ethDriver = path.join(dir, "extra_eth_late_dhcp_driver.cpp");
  fs.writeFileSync(ethDriver, String.raw`
#include "eth_sdk.hpp"
#include <cstdarg>
#include <iostream>
#include "logic/http_surface.hpp"
#include "provisioning.hpp"
#include "http_server.hpp"
#include "captive_dns.hpp"
#include "net.hpp"
#include "config.hpp"
#include "ota_update.hpp"
#include "wifi.hpp"
#include "stack_watch.hpp"
#include "nvs_storage.hpp"
#include "diag_log.hpp"

#define TAG prov_TAG
#include PROV_PRODUCTION_SOURCE
#undef TAG
#define TAG net_TAG
#include NET_PRODUCTION_SOURCE
#undef TAG

namespace daik {
static Config g_cfg{};
Config config() { return g_cfg; }
namespace detail {
void config_lock() {}
void config_unlock() {}
const Config& config_ref_locked() { return g_cfg; }
} // namespace detail
bool nvs_storage_available() { return true; }
bool nvs_restart_held_by_factory_reset(const char*) { return false; }
void stack_watch_sample(StackWatch) noexcept {}
bool wifi_configured() { return false; }
bool wifi_running() { return false; }
bool wifi_link_up() { return false; }
uint32_t wifi_reconnect_count() { return 0; }
OtaStatus ota_status(OtaFeedUrls*) { return OtaStatus{}; }
void diag_printf(const char* fmt, ...) {
    char buf[256];
    va_list ap;
    va_start(ap, fmt);
    std::vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    eth_sim::logs.emplace_back(buf);
}
void captive_dns_start() { ++eth_sim::dns_starts; eth_sim::trace.push_back("captive_dns_start"); }
void captive_dns_stop() { ++eth_sim::dns_stops; eth_sim::trace.push_back("captive_dns_stop"); }
void http_start() {
    ++eth_sim::http_starts;
    if (eth_sim::throw_http_starts > 0) {
        --eth_sim::throw_http_starts;
        eth_sim::trace.push_back("http_start:throw");
        throw std::bad_alloc{};
    }
    if (eth_sim::fail_http_starts > 0) {
        --eth_sim::fail_http_starts;
        eth_sim::trace.push_back("http_start:fail");
        return;
    }
    eth_sim::http_running = true;
    const HttpSurface surface = http_surface_for(provisioning_ap_active());
    if (surface == HttpSurface::TrustedLan) {
        eth_sim::http_started_with_trusted_lan = true;
        if (eth_sim::ap_radio_up) eth_sim::trusted_lan_started_while_ap_up = true;
        eth_sim::trace.push_back("http_start:TrustedLan");
    } else {
        eth_sim::trace.push_back("http_start:SetupAp");
    }
}
bool http_stop() {
    ++eth_sim::http_stops;
    eth_sim::http_running = false;
    eth_sim::trace.push_back("http_stop");
    if (eth_sim::on_http_stop) eth_sim::on_http_stop();
    return true;
}
httpd_handle_t http_server_handle() { return eth_sim::http_running ? reinterpret_cast<void*>(1) : nullptr; }
} // namespace daik

#define CHECK_ETH(c) do { if (!(c)) { std::cerr << "FAIL " << __func__ << ": " #c << '\n'; return 1; } } while (0)

static void reset_eth() {
    eth_sim::reset();
    daik::s_mdns_started.store(false);
    daik::s_present.store(false);
    daik::s_link.store(false);
    daik::s_lease.store(false);
    daik::s_carried_boot.store(false);
    daik::s_eth_handle = nullptr;
    daik::s_eth_netif = nullptr;
    daik::s_eth_glue = nullptr;
    if (daik::s_events) { delete daik::s_events; daik::s_events = nullptr; }
    daik::s_ap_active.store(false);
    daik::s_ap_netif = nullptr;
    daik::s_last_stop_err = ESP_OK;
}

static int test_late_eth_dhcp_promotes_to_trusted_lan() {
    reset_eth();
    // 1. W5500 present, misses startup link/DHCP -> returns false, driver stays running.
    CHECK_ETH(!daik::net_eth_start());
    CHECK_ETH(daik::net_eth_present() && !daik::net_is_up());
    // 2. Setup AP and restricted SetupAp HTTP start.
    daik::provisioning_start_ap();
    CHECK_ETH(daik::provisioning_ap_active() && eth_sim::ap_radio_up);
    daik::http_start();
    CHECK_ETH(!eth_sim::http_started_with_trusted_lan);
    // 3. Watcher task starts because W5500 is present alongside open Setup AP.
    daik::net_eth_fallback_start();
    CHECK_ETH(eth_sim::task_fn != nullptr);
    const auto initial_lease = daik::net_lease_generation();
    // 4. Late DHCP arrives -> task tears down HTTP & open AP, then promotes to TrustedLan.
    eth_sim::trace.clear();
    eth_sim::on_wait = [] {
        eth_sim::on_wait = {};
        eth_sim::eth_netif->ip.ip.addr = ESP_IP4TOADDR(192, 0, 2, 42);
        ip_event_got_ip_t ev{eth_sim::eth_netif, eth_sim::eth_netif->ip};
        eth_sim::emit(IP_EVENT, IP_EVENT_ETH_GOT_IP, &ev);
    };
    eth_sim::on_delay = [] { throw StopEthTask{}; };
    try { eth_sim::task_fn(nullptr); } catch (const StopEthTask&) {}

    CHECK_ETH(!daik::provisioning_ap_active() && !eth_sim::ap_radio_up);
    CHECK_ETH(eth_sim::http_started_with_trusted_lan && !eth_sim::trusted_lan_started_while_ap_up);
    CHECK_ETH(eth_sim::mdns_inits == 1 && eth_sim::dns_stops == 1);
    CHECK_ETH(daik::net_kind() == daik::NetLink::Eth && daik::s_carried_boot.load());
    const std::vector<std::string> expected{
        "http_stop", "esp_wifi_stop", "captive_dns_stop", "esp_wifi_deinit",
        "mdns_init", "http_start:TrustedLan",
    };
    CHECK_ETH(eth_sim::trace == expected);
    const auto got_lease = daik::net_lease_generation();
    CHECK_ETH(got_lease != initial_lease);
    eth_sim::emit(IP_EVENT, IP_EVENT_ETH_LOST_IP, nullptr);
    CHECK_ETH(!daik::net_is_up() && daik::net_lease_generation() != got_lease);
    return 0;
}

static int test_late_eth_dhcp_ap_stop_failure_fails_closed() {
    reset_eth();
    CHECK_ETH(!daik::net_eth_start());
    daik::provisioning_start_ap();
    daik::http_start();
    daik::net_eth_fallback_start();
    CHECK_ETH(eth_sim::task_fn != nullptr);
    eth_sim::trace.clear();
    eth_sim::fail_wifi_stop = true;
    eth_sim::on_wait = [] {
        eth_sim::on_wait = {};
        eth_sim::eth_netif->ip.ip.addr = ESP_IP4TOADDR(192, 0, 2, 43);
        ip_event_got_ip_t ev{eth_sim::eth_netif, eth_sim::eth_netif->ip};
        eth_sim::emit(IP_EVENT, IP_EVENT_ETH_GOT_IP, &ev);
    };
    eth_sim::on_delay = [] { throw StopEthTask{}; };
    try { eth_sim::task_fn(nullptr); } catch (const StopEthTask&) {}

    // Fail closed: open AP could not be stopped -> provisioning_ap_active stays true, TrustedLan
    // NEVER starts, and SetupAp HTTP is restored.
    CHECK_ETH(daik::provisioning_ap_active() && eth_sim::ap_radio_up);
    CHECK_ETH(!eth_sim::http_started_with_trusted_lan && !eth_sim::trusted_lan_started_while_ap_up);
    CHECK_ETH(eth_sim::dns_stops == 0 && eth_sim::mdns_inits == 0);
    const std::vector<std::string> expected{
        "http_stop", "esp_wifi_stop", "http_start:SetupAp",
    };
    CHECK_ETH(eth_sim::trace == expected);
    return 0;
}

static int test_late_eth_dhcp_http_retry_after_throw() {
    reset_eth();
    CHECK_ETH(!daik::net_eth_start());
    daik::provisioning_start_ap();
    daik::http_start();
    daik::net_eth_fallback_start();
    CHECK_ETH(eth_sim::task_fn != nullptr);
    eth_sim::trace.clear();
    eth_sim::logs.clear();
    eth_sim::fail_mdns_inits = 1;
    eth_sim::throw_http_starts = 1;
    eth_sim::on_wait = [] {
        eth_sim::on_wait = {};
        eth_sim::eth_netif->ip.ip.addr = ESP_IP4TOADDR(192, 0, 2, 44);
        ip_event_got_ip_t ev{eth_sim::eth_netif, eth_sim::eth_netif->ip};
        eth_sim::emit(IP_EVENT, IP_EVENT_ETH_GOT_IP, &ev);
    };
    int delays = 0;
    eth_sim::on_delay = [&] {
        if (++delays >= 2) throw StopEthTask{};
    };
    try { eth_sim::task_fn(nullptr); } catch (const StopEthTask&) {}

    // Even if TrustedLan http_start() threw std::bad_alloc after provisioning_stop_ap() cleared
    // s_ap_active, the next loop cycle must still retry mDNS and TrustedLan HTTP instead of
    // leaving :80 permanently stopped.
    CHECK_ETH(!daik::provisioning_ap_active() && !eth_sim::ap_radio_up);
    CHECK_ETH(eth_sim::http_running && eth_sim::http_started_with_trusted_lan);
    CHECK_ETH(!eth_sim::trusted_lan_started_while_ap_up);
    CHECK_ETH(eth_sim::mdns_inits == 2);
    const std::vector<std::string> expected{
        "http_stop", "esp_wifi_stop", "captive_dns_stop", "esp_wifi_deinit",
        "mdns_init:fail", "http_start:throw", "mdns_init", "http_start:TrustedLan",
    };
    CHECK_ETH(eth_sim::trace == expected);
    return 0;
}

static int test_late_eth_dhcp_http_retry_after_oom_null() {
    reset_eth();
    CHECK_ETH(!daik::net_eth_start());
    daik::provisioning_start_ap();
    daik::http_start();
    daik::net_eth_fallback_start();
    CHECK_ETH(eth_sim::task_fn != nullptr);
    eth_sim::trace.clear();
    eth_sim::logs.clear();
    eth_sim::fail_http_starts = 1;
    eth_sim::on_wait = [] {
        eth_sim::on_wait = {};
        eth_sim::eth_netif->ip.ip.addr = ESP_IP4TOADDR(192, 0, 2, 45);
        ip_event_got_ip_t ev{eth_sim::eth_netif, eth_sim::eth_netif->ip};
        eth_sim::emit(IP_EVENT, IP_EVENT_ETH_GOT_IP, &ev);
    };
    bool checked_first_delay = false;
    bool first_delay_logged_active = false;
    bool first_delay_http_running = true;
    int delays = 0;
    eth_sim::on_delay = [&] {
        ++delays;
        if (delays == 1) {
            // Must NOT claim trusted-LAN UI is active while http_server_handle() is still null.
            for (const auto& line : eth_sim::logs)
                if (line.find("trusted-LAN UI active") != std::string::npos)
                    first_delay_logged_active = true;
            first_delay_http_running = eth_sim::http_running;
            checked_first_delay = true;
        } else if (delays >= 2) {
            throw StopEthTask{};
        }
    };
    try { eth_sim::task_fn(nullptr); } catch (const StopEthTask&) {}

    CHECK_ETH(checked_first_delay && !first_delay_logged_active && !first_delay_http_running);
    CHECK_ETH(!daik::provisioning_ap_active() && eth_sim::http_running &&
              eth_sim::http_started_with_trusted_lan);
    bool logged_active = false;
    for (const auto& line : eth_sim::logs)
        if (line.find("trusted-LAN UI active") != std::string::npos) logged_active = true;
    CHECK_ETH(logged_active);
    return 0;
}

static int test_late_eth_dhcp_setup_ap_http_restore_after_drop() {
    reset_eth();
    CHECK_ETH(!daik::net_eth_start());
    daik::provisioning_start_ap();
    daik::http_start();
    daik::net_eth_fallback_start();
    CHECK_ETH(eth_sim::task_fn != nullptr);
    eth_sim::trace.clear();
    eth_sim::fail_wifi_stop = true;
    eth_sim::fail_http_starts = 1;
    int waits = 0;
    eth_sim::on_wait = [&] {
        ++waits;
        if (waits == 1) {
            eth_sim::eth_netif->ip.ip.addr = ESP_IP4TOADDR(192, 0, 2, 46);
            ip_event_got_ip_t ev{eth_sim::eth_netif, eth_sim::eth_netif->ip};
            eth_sim::emit(IP_EVENT, IP_EVENT_ETH_GOT_IP, &ev);
        } else {
            throw StopEthTask{};
        }
    };
    eth_sim::on_delay = [] {
        // Ethernet lease disappears after AP teardown and initial SetupAp HTTP restore both failed.
        eth_sim::emit(IP_EVENT, IP_EVENT_ETH_LOST_IP, nullptr);
    };
    try { eth_sim::task_fn(nullptr); } catch (const StopEthTask&) {}

    // Even though the Ethernet lease dropped, SetupAp HTTP must be restored on the next cycle
    // while keeping provisioning_ap_active() true and never starting TrustedLan.
    CHECK_ETH(daik::provisioning_ap_active() && eth_sim::ap_radio_up);
    CHECK_ETH(eth_sim::http_running && !eth_sim::http_started_with_trusted_lan &&
              !eth_sim::trusted_lan_started_while_ap_up);
    const std::vector<std::string> expected{
        "http_stop", "esp_wifi_stop", "http_start:fail", "http_start:SetupAp",
    };
    CHECK_ETH(eth_sim::trace == expected);
    return 0;
}

static int test_late_eth_dhcp_lease_drop_before_ap_stop() {
    reset_eth();
    CHECK_ETH(!daik::net_eth_start());
    daik::provisioning_start_ap();
    daik::http_start();
    daik::net_eth_fallback_start();
    CHECK_ETH(eth_sim::task_fn != nullptr);
    eth_sim::trace.clear();
    int waits = 0;
    eth_sim::on_wait = [&] {
        ++waits;
        if (waits == 1) {
            eth_sim::eth_netif->ip.ip.addr = ESP_IP4TOADDR(192, 0, 2, 47);
            ip_event_got_ip_t ev{eth_sim::eth_netif, eth_sim::eth_netif->ip};
            eth_sim::emit(IP_EVENT, IP_EVENT_ETH_GOT_IP, &ev);
        } else {
            throw StopEthTask{};
        }
    };
    eth_sim::on_http_stop = [] {
        eth_sim::on_http_stop = {};
        // Lease disappears while SetupAp HTTP is closing: must NOT destroy the open AP.
        eth_sim::emit(IP_EVENT, IP_EVENT_ETH_LOST_IP, nullptr);
    };
    eth_sim::on_delay = [] { throw StopEthTask{}; };
    try { eth_sim::task_fn(nullptr); } catch (const StopEthTask&) {}

    CHECK_ETH(daik::provisioning_ap_active() && eth_sim::ap_radio_up);
    CHECK_ETH(eth_sim::http_running && !eth_sim::http_started_with_trusted_lan &&
              !eth_sim::trusted_lan_started_while_ap_up);
    CHECK_ETH(eth_sim::dns_stops == 0 && eth_sim::mdns_inits == 0);
    const std::vector<std::string> expected{
        "http_stop", "http_start:SetupAp",
    };
    CHECK_ETH(eth_sim::trace == expected);
    return 0;
}

static int test_late_eth_dhcp_repeated_failures_log_once() {
    reset_eth();
    CHECK_ETH(!daik::net_eth_start());
    daik::provisioning_start_ap();
    daik::http_start();
    daik::net_eth_fallback_start();
    CHECK_ETH(eth_sim::task_fn != nullptr);
    eth_sim::logs.clear();
    eth_sim::fail_wifi_stop = true;
    eth_sim::on_wait = [] {
        eth_sim::on_wait = {};
        eth_sim::eth_netif->ip.ip.addr = ESP_IP4TOADDR(192, 0, 2, 48);
        ip_event_got_ip_t ev{eth_sim::eth_netif, eth_sim::eth_netif->ip};
        eth_sim::emit(IP_EVENT, IP_EVENT_ETH_GOT_IP, &ev);
    };
    int delays = 0;
    eth_sim::on_delay = [&] {
        ++delays;
        if (delays == 3) {
            // Now let AP teardown succeed, but fail TrustedLan http_start() 3 times in a row.
            eth_sim::fail_wifi_stop = false;
            eth_sim::throw_http_starts = 3;
        } else if (delays >= 7) {
            throw StopEthTask{};
        }
    };
    try { eth_sim::task_fn(nullptr); } catch (const StopEthTask&) {}

    int ap_stop_logs = 0, promo_fail_logs = 0, restart_fail_logs = 0;
    for (const auto& line : eth_sim::logs) {
        if (line.find("prov: setup AP stop failed") != std::string::npos) ++ap_stop_logs;
        if (line.find("late Ethernet promotion failed") != std::string::npos) ++promo_fail_logs;
        if (line.find("late Ethernet HTTP restart failed") != std::string::npos) ++restart_fail_logs;
    }
    CHECK_ETH(ap_stop_logs == 1);
    CHECK_ETH(promo_fail_logs == 1);
    CHECK_ETH(restart_fail_logs == 1);
    CHECK_ETH(!daik::provisioning_ap_active() && eth_sim::http_running &&
              eth_sim::http_started_with_trusted_lan);
    return 0;
}

int main(int argc, char** argv) {
    if (argc == 2 && std::string(argv[1]) == "late_dhcp_promote")
        return test_late_eth_dhcp_promotes_to_trusted_lan();
    if (argc == 2 && std::string(argv[1]) == "late_dhcp_fail_closed")
        return test_late_eth_dhcp_ap_stop_failure_fails_closed();
    if (argc == 2 && std::string(argv[1]) == "late_dhcp_http_retry_after_throw")
        return test_late_eth_dhcp_http_retry_after_throw();
    if (argc == 2 && std::string(argv[1]) == "late_dhcp_http_retry_after_oom_null")
        return test_late_eth_dhcp_http_retry_after_oom_null();
    if (argc == 2 && std::string(argv[1]) == "late_dhcp_setup_ap_http_restore_after_drop")
        return test_late_eth_dhcp_setup_ap_http_restore_after_drop();
    if (argc == 2 && std::string(argv[1]) == "late_dhcp_lease_drop_before_ap_stop")
        return test_late_eth_dhcp_lease_drop_before_ap_stop();
    if (argc == 2 && std::string(argv[1]) == "late_dhcp_repeated_failures_log_once")
        return test_late_eth_dhcp_repeated_failures_log_once();
    if (test_late_eth_dhcp_promotes_to_trusted_lan() != 0) return 1;
    if (test_late_eth_dhcp_ap_stop_failure_fails_closed() != 0) return 1;
    if (test_late_eth_dhcp_http_retry_after_throw() != 0) return 1;
    if (test_late_eth_dhcp_http_retry_after_oom_null() != 0) return 1;
    if (test_late_eth_dhcp_setup_ap_http_restore_after_drop() != 0) return 1;
    if (test_late_eth_dhcp_lease_drop_before_ap_stop() != 0) return 1;
    if (test_late_eth_dhcp_repeated_failures_log_once() != 0) return 1;
    std::cout << "PASS extra_eth_late_dhcp total=7\n";
    return 0;
}
`);
  const netSourcePath = path.join(root, "main/net.cpp");
  const provSourcePath = path.join(root, "main/provisioning.cpp");
  const netSource = fs.readFileSync(netSourcePath, "utf8");
  const provSource = fs.readFileSync(provSourcePath, "utf8");
  function compileEth(name, netPath, provPath) {
    const bin = path.join(dir, name);
    const res = execute(process.env.CXX || "c++", [
      "-std=c++17", "-Wall", "-Wextra", "-Werror",
      `-DNET_PRODUCTION_SOURCE=${JSON.stringify(netPath)}`,
      `-DPROV_PRODUCTION_SOURCE=${JSON.stringify(provPath)}`,
      `-I${ethStubDir}`,
      `-I${path.join(root, "main")}`, ethDriver, "-o", bin,
    ]);
    assert.equal(res.status, 0, `${name}: extra Ethernet late-DHCP harness must compile\n${res.stdout}${res.stderr}`);
    return bin;
  }
  const ethBin = compileEth("extra-eth", netSourcePath, provSourcePath);
  const ethRes = execute(ethBin, []);
  assert.equal(ethRes.status, 0, `${ethRes.stdout}${ethRes.stderr}`);
  assert.match(ethRes.stdout, /PASS extra_eth_late_dhcp total=7\b/);
  console.log(ethRes.stdout.trim());

  const ethMutations = [
    {
      name: "omit-late-dhcp-watch",
      target: "net",
      scenario: "late_dhcp_promote",
      before: "net_eth_late_dhcp_watch_needed(s_present.load(), provisioning_ap_active())",
      after: "false",
    },
    {
      name: "clear-ap-flag-on-stop-failure",
      target: "prov",
      scenario: "late_dhcp_fail_closed",
      before: "return false;\n    }\n    s_last_stop_err = ESP_OK;\n    captive_dns_stop();",
      after: "s_ap_active.store(false, std::memory_order_release); return false;\n    }\n    s_last_stop_err = ESP_OK;\n    captive_dns_stop();",
    },
    {
      name: "drop-http-pending-on-throw",
      target: "net",
      scenario: "late_dhcp_http_retry_after_throw",
      before: 'if (http_server_handle() == nullptr) http_restart_pending = true;\n                if (promote_failures.first_failure())\n                    diag_printf("net: late Ethernet promotion failed (%s)',
      after: 'if (promote_failures.first_failure())\n                    diag_printf("net: late Ethernet promotion failed (%s)',
    },
    {
      name: "skip-setup-ap-http-restore",
      target: "net",
      scenario: "late_dhcp_setup_ap_http_restore_after_drop",
      before: "eth_retry_http_restart(http_restart_pending, /*setup_ap=*/true, restart_failures);",
      after: "(void)http_restart_pending;",
    },
    {
      name: "skip-lease-recheck-before-ap-stop",
      target: "net",
      scenario: "late_dhcp_lease_drop_before_ap_stop",
      before: "if (!s_lease.load()) {\n        http_start();\n        return false;\n    }",
      after: "/* mutation: tear down AP even after lease vanished */",
    },
  ];
  for (const m of ethMutations) {
    const baseSrc = m.target === "net" ? netSource : provSource;
    assert.equal(baseSrc.split(m.before).length - 1, 1, `${m.name}: unique anchor required`);
    const mutatedPath = path.join(dir, `${m.name}.cpp`);
    fs.writeFileSync(mutatedPath, baseSrc.replace(m.before, m.after));
    const bin = m.target === "net"
      ? compileEth(m.name, mutatedPath, provSourcePath)
      : compileEth(m.name, netSourcePath, mutatedPath);
    const negRes = execute(bin, [m.scenario]);
    assert.equal(negRes.status, 1, `${m.name}: oracle must reject mutation\n${negRes.stdout}${negRes.stderr}`);
    console.log(`negative control ${m.name}: rejected by ${m.scenario}`);
  }
  console.log(`production network runtime: 24 cases, ${mutations.length} negative controls (+2 extra WiFi cases, ${extraMutations.length} negative controls; +7 extra late-Ethernet cases, ${ethMutations.length} negative controls)`);

  // Exercise production sntp_time.cpp + net_probe.cpp periodic UDP-123 reachability, backoff,
  // OTA abort preservation, and synced-clock preservation.
  const sntpStubDir = path.join(dir, "sntp_stubs");
  fs.mkdirSync(path.join(sntpStubDir, "freertos"), { recursive: true });
  fs.writeFileSync(path.join(sntpStubDir, "sntp_sdk.hpp"), String.raw`#pragma once
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <sys/socket.h>
#include <netinet/in.h>
#include <netdb.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/time.h>

using esp_err_t = int;
constexpr esp_err_t ESP_OK = 0, ESP_FAIL = -1;
inline const char* esp_err_to_name(esp_err_t) { return "err"; }
using TickType_t = uint32_t;
using BaseType_t = int;
constexpr BaseType_t pdTRUE = 1, pdFALSE = 0;
constexpr TickType_t portMAX_DELAY = UINT32_MAX;
struct FakeSem { bool held = false; };
using SemaphoreHandle_t = FakeSem*;
using StaticSemaphore_t = FakeSem;
inline SemaphoreHandle_t xSemaphoreCreateMutexStatic(StaticSemaphore_t* s) { *s = {}; return s; }
inline BaseType_t xSemaphoreTake(SemaphoreHandle_t s, TickType_t) { s->held = true; return pdTRUE; }
inline BaseType_t xSemaphoreGive(SemaphoreHandle_t s) { s->held = false; return pdTRUE; }
struct esp_sntp_config_t {
  bool smooth_sync = false;
  void (*sync_cb)(struct timeval*) = nullptr;
  bool wait_for_sync = false;
  const char* server = nullptr;
};
#define ESP_NETIF_SNTP_DEFAULT_CONFIG(srv) esp_sntp_config_t{false, nullptr, false, srv}
namespace sntp_sim {
inline int64_t now_us = 1000000LL;
inline time_t wall_sec = 1797525106;
inline suseconds_t wall_usec = 123000;
inline bool ota_active = false;
inline bool dns_ok = true;
inline bool udp_reply = true;
inline bool valid_reply = true;
inline unsigned probe_sends = 0;
inline unsigned settime_calls = 0;
inline unsigned adjtime_calls = 0;
inline int64_t last_adjtime_us = 0;
inline int adjtime_ret = 0;
inline int last_sync_status = -1;
inline uint8_t last_nonce[8] = {};
inline sockaddr_in last_dest{};
inline bool pending = false;
inline esp_sntp_config_t last_cfg{};
inline std::string server = "pool.ntp.org";
} // namespace sntp_sim
inline int64_t esp_timer_get_time() { return sntp_sim::now_us; }
inline uint32_t esp_random() { return 0x13572468u; }
inline esp_err_t esp_netif_sntp_init(const esp_sntp_config_t* cfg) {
  sntp_sim::last_cfg = *cfg;
  return ESP_OK;
}
inline int sntp_gettimeofday(struct timeval* tv, void*) {
  tv->tv_sec = sntp_sim::wall_sec;
  tv->tv_usec = sntp_sim::wall_usec;
  return 0;
}
inline int sntp_settimeofday(const struct timeval* tv, const struct timezone*) {
  ++sntp_sim::settime_calls;
  sntp_sim::wall_sec = tv->tv_sec;
  sntp_sim::wall_usec = tv->tv_usec;
  return 0;
}
inline int sntp_adjtime(const struct timeval* delta, struct timeval*) {
  ++sntp_sim::adjtime_calls;
  if (sntp_sim::adjtime_ret != 0) return sntp_sim::adjtime_ret;
  sntp_sim::last_adjtime_us =
      static_cast<int64_t>(delta->tv_sec) * 1000000LL + static_cast<int64_t>(delta->tv_usec);
  return 0;
}
enum sntp_sync_status_t {
  SNTP_SYNC_STATUS_RESET = 0,
  SNTP_SYNC_STATUS_COMPLETED = 1,
  SNTP_SYNC_STATUS_IN_PROGRESS = 2,
};
inline void sntp_set_sync_status(sntp_sync_status_t st) {
  sntp_sim::last_sync_status = static_cast<int>(st);
}
inline int sntp_socket(int, int, int) { return 77; }
inline int sntp_fcntl(int, int, ...) { return 0; }
inline int sntp_close(int) { return 0; }
inline int sntp_connect(int, const sockaddr*, socklen_t) { return 0; }
inline int sntp_getsockopt(int, int, int, void*, socklen_t*) { return 0; }
inline int sntp_getaddrinfo(const char*, const char*, const addrinfo*, addrinfo** out) {
  if (!sntp_sim::dns_ok) { *out = nullptr; return EAI_FAIL; }
  static sockaddr_in addr{};
  static addrinfo res{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(0xC000027Bu);
  res.ai_addr = reinterpret_cast<sockaddr*>(&addr);
  res.ai_addrlen = sizeof(addr);
  *out = &res;
  return 0;
}
inline void sntp_freeaddrinfo(addrinfo*) {}
inline ssize_t sntp_sendto(int, const void* buf, size_t len, int, const sockaddr* dest, socklen_t dlen) {
  ++sntp_sim::probe_sends;
  if (len >= 48 && dest && dlen >= sizeof(sockaddr_in)) {
    std::memcpy(sntp_sim::last_nonce, static_cast<const uint8_t*>(buf) + 40, 8);
    std::memcpy(&sntp_sim::last_dest, dest, sizeof(sockaddr_in));
    sntp_sim::pending = true;
  }
  return static_cast<ssize_t>(len);
}
inline int sntp_select(int, fd_set*, fd_set*, fd_set*, timeval*) {
  return (sntp_sim::pending && sntp_sim::udp_reply) ? 1 : 0;
}
inline ssize_t sntp_recvfrom(int, void* buf, size_t len, int, sockaddr* from, socklen_t* flen) {
  if (!sntp_sim::pending || !sntp_sim::udp_reply || len < 48) return -1;
  sntp_sim::pending = false;
  auto* out = static_cast<uint8_t*>(buf);
  std::memset(out, 0, 48);
  if (sntp_sim::valid_reply) {
    out[0] = 0x24;
    out[1] = 2;
    std::memcpy(out + 24, sntp_sim::last_nonce, 8);
    const uint32_t tx_ntp = 2208988800u + 1797525106u;
    out[40] = static_cast<uint8_t>(tx_ntp >> 24);
    out[41] = static_cast<uint8_t>(tx_ntp >> 16);
    out[42] = static_cast<uint8_t>(tx_ntp >> 8);
    out[43] = static_cast<uint8_t>(tx_ntp);
  } else {
    out[0] = 0xe4;
    out[1] = 0;
  }
  if (from && flen && *flen >= sizeof(sockaddr_in)) {
    std::memcpy(from, &sntp_sim::last_dest, sizeof(sockaddr_in));
    *flen = sizeof(sockaddr_in);
  }
  return 48;
}
`);
  for (const h of ["esp_err.h", "esp_netif_sntp.h", "esp_random.h", "esp_sntp.h", "esp_timer.h", "sdkconfig.h",
    "freertos/FreeRTOS.h", "freertos/semphr.h"]) {
    fs.writeFileSync(path.join(sntpStubDir, h), '#pragma once\n#include "sntp_sdk.hpp"\n');
  }
  const sntpDriver = path.join(dir, "sntp_driver.cpp");
  fs.writeFileSync(sntpDriver, String.raw`
#include "sntp_sdk.hpp"
#include <iostream>
#define gettimeofday sntp_gettimeofday
#define settimeofday sntp_settimeofday
#define adjtime sntp_adjtime
#define socket sntp_socket
#define fcntl sntp_fcntl
#define close sntp_close
#define connect sntp_connect
#define getsockopt sntp_getsockopt
#define getaddrinfo sntp_getaddrinfo
#define freeaddrinfo sntp_freeaddrinfo
#define sendto sntp_sendto
#define select sntp_select
#define recvfrom sntp_recvfrom
#include NET_PROBE_PRODUCTION_SOURCE
#include SNTP_PRODUCTION_SOURCE
#undef gettimeofday
#undef settimeofday
#undef adjtime
#undef socket
#undef fcntl
#undef close
#undef connect
#undef getsockopt
#undef getaddrinfo
#undef freeaddrinfo
#undef sendto
#undef select
#undef recvfrom

namespace daik {
namespace detail {
void config_lock() {}
void config_unlock() {}
const Config& config_ref_locked() {
  static Config cfg;
  cfg.ntp_server = sntp_sim::server;
  return cfg;
}
} // namespace detail
void diag_printf(const char*, ...) {}
bool ota_download_active() { return sntp_sim::ota_active; }
} // namespace daik

#define CHECK_SNTP(c) do { if (!(c)) { std::cerr << "FAIL " << __func__ << ": " #c << '\n'; return 1; } } while (0)

static int test_sntp_probe_lifecycle() {
  // Before sntp_time_start(), sntp_probe_tick must be a safe no-op.
  daik::sntp_probe_tick(true);
  CHECK_SNTP(sntp_sim::probe_sends == 0 && daik::time_status().server.empty());

  daik::sntp_time_start();
  // First probe succeeds.
  daik::sntp_probe_tick(true);
  auto st = daik::time_status();
  CHECK_SNTP(sntp_sim::probe_sends == 1 && st.reachable && st.error.empty() && !st.synced);

  // Within healthy 15-minute interval -> no redundant UDP-123 probe.
  sntp_sim::now_us += 60LL * 1000LL * 1000LL;
  daik::sntp_probe_tick(true);
  CHECK_SNTP(sntp_sim::probe_sends == 1);

  // Simulate real SNTP sync landing.
  sntp_sim::last_cfg.sync_cb(nullptr);
  st = daik::time_status();
  CHECK_SNTP(st.synced && st.reachable && st.error.empty());

  // After 15 min, probe times out -> error reported, synced stays true!
  sntp_sim::now_us += 900LL * 1000LL * 1000LL;
  sntp_sim::udp_reply = false;
  daik::sntp_probe_tick(true);
  st = daik::time_status();
  CHECK_SNTP(sntp_sim::probe_sends == 2 && st.synced && !st.reachable &&
             st.error == "Connection timed out");

  // Backoff after 1 failure is 15 s; 14 s later must NOT re-probe.
  sntp_sim::now_us += 14LL * 1000LL * 1000LL;
  daik::sntp_probe_tick(true);
  CHECK_SNTP(sntp_sim::probe_sends == 2);

  // At 15 s, re-probe runs with invalid reply -> "Invalid NTP response", synced still true.
  sntp_sim::now_us += 1LL * 1000LL * 1000LL;
  sntp_sim::udp_reply = true;
  sntp_sim::valid_reply = false;
  daik::sntp_probe_tick(true);
  st = daik::time_status();
  CHECK_SNTP(sntp_sim::probe_sends == 3 && st.synced && !st.reachable &&
             st.error == "Invalid NTP response");

  // While OTA download is active, probe aborts cleanly without altering error state.
  sntp_sim::now_us += 300LL * 1000LL * 1000LL;
  sntp_sim::ota_active = true;
  daik::sntp_probe_tick(true);
  CHECK_SNTP(sntp_sim::probe_sends == 3);
  sntp_sim::ota_active = false;

  // Healthy recovery clears error and restores reachable.
  sntp_sim::valid_reply = true;
  daik::sntp_probe_tick(true);
  st = daik::time_status();
  CHECK_SNTP(sntp_sim::probe_sends == 4 && st.synced && st.reachable && st.error.empty());
  return 0;
}

static int test_sntp_sync_time_overflow_guard() {
  // Cold boot (1970 RTC uptime = 155 s) with valid 2026 reply must step immediately, not adjtime().
  sntp_sim::settime_calls = 0;
  sntp_sim::adjtime_calls = 0;
  sntp_sim::adjtime_ret = 0;
  sntp_sim::wall_sec = 155;
  sntp_sim::wall_usec = 0;
  struct timeval tv_valid { 1797777931, 250000 };
  sntp_sync_time(&tv_valid);
  CHECK_SNTP(sntp_sim::settime_calls == 1 && sntp_sim::adjtime_calls == 0);
  CHECK_SNTP(sntp_sim::last_sync_status == SNTP_SYNC_STATUS_COMPLETED);
  auto st = daik::time_status();
  CHECK_SNTP(st.synced && st.unix_time == 1797777931LL);

  // Subsequent small drift (+2 s) slews smoothly via adjtime().
  struct timeval tv_drift { 1797777933, 250000 };
  sntp_sync_time(&tv_drift);
  CHECK_SNTP(sntp_sim::settime_calls == 1 && sntp_sim::adjtime_calls == 1);
  CHECK_SNTP(sntp_sim::last_adjtime_us == 2000000LL);
  CHECK_SNTP(sntp_sim::last_sync_status == SNTP_SYNC_STATUS_IN_PROGRESS);
  CHECK_SNTP(daik::time_status().synced);

  // Subsequent implausible reply is ignored without clobbering the synced clock.
  struct timeval tv_bad { 155, 0 };
  sntp_sync_time(&tv_bad);
  CHECK_SNTP(sntp_sim::settime_calls == 1 && sntp_sim::adjtime_calls == 1);
  CHECK_SNTP(daik::time_status().synced && daik::time_status().unix_time == 1797777931LL);
  return 0;
}

int main() {
  if (test_sntp_probe_lifecycle() != 0) return 1;
  if (test_sntp_sync_time_overflow_guard() != 0) return 1;
  std::cout << "PASS extra_sntp_probe total=2\n";
  return 0;
}
`);
  function compileSntp(name, sntpPath) {
    const bin = path.join(dir, name);
    const res = execute(process.env.CXX || "c++", [
      "-std=c++17", "-Wall", "-Wextra", "-Werror",
      `-DNET_PROBE_PRODUCTION_SOURCE=${JSON.stringify(files.net_probe)}`,
      `-DSNTP_PRODUCTION_SOURCE=${JSON.stringify(sntpPath)}`,
      `-I${sntpStubDir}`, `-I${path.join(root, "main")}`, sntpDriver, "-o", bin,
    ]);
    assert.equal(res.status, 0, `${name}: sntp harness must compile\n${res.stdout}${res.stderr}`);
    return bin;
  }
  const sntpBin = compileSntp("extra-sntp", files.sntp);
  const sntpRes = execute(sntpBin, []);
  assert.equal(sntpRes.status, 0, `${sntpRes.stdout}${sntpRes.stderr}`);
  assert.match(sntpRes.stdout, /PASS extra_sntp_probe total=2\n/);
  console.log(sntpRes.stdout.trim());

  const sntpMutations = [
    {
      name: "sntp-probe-revokes-synced-on-failure",
      before: "s_reachable = false;\n            s_error     = err_text;",
      after: "s_synced.store(false, std::memory_order_release); s_reachable = false; s_error = err_text;",
    },
    {
      name: "sntp-probe-ignore-backoff",
      before: "if (!ntp_probe_due(have_checked, last_ok, failures, elapsed_ms)) return;",
      after: "(void)ntp_probe_due(have_checked, last_ok, failures, elapsed_ms);",
    },
  ];
  for (const m of sntpMutations) {
    assert.equal(sources.sntp.split(m.before).length - 1, 1, `${m.name}: unique anchor required`);
    const mutatedPath = path.join(dir, `${m.name}.cpp`);
    fs.writeFileSync(mutatedPath, sources.sntp.replace(m.before, m.after));
    const negRes = execute(compileSntp(m.name, mutatedPath), []);
    assert.equal(negRes.status, 1, `${m.name}: oracle must reject mutation\n${negRes.stdout}${negRes.stderr}`);
    console.log(`negative control ${m.name}: rejected by test_sntp_probe_lifecycle`);
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
