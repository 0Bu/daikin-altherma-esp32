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
  const syslog = path.join(dir, `${mutation.name}-syslog.cpp`);
  fs.writeFileSync(syslog, sources.syslog.replace('"logic/timestamp.hpp"', JSON.stringify(mutated)));
  return { syslog };
}
const mutations = [
  {
    name: "unconfigured-episode-reset", file: "syslog", scenario: "syslog_unconfigured_episode",
    before: "xQueueReceive(s_queue, &msg, portMAX_DELAY);\n                            failures.succeeded();\n                            continue;",
    after: "xQueueReceive(s_queue, &msg, portMAX_DELAY);\n                            continue;",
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
];
try {
  const binary = compile("production");
  const baseline = execute(binary, []);
  assert.equal(baseline.status, 0, `${baseline.stdout}${baseline.stderr}`);
  assert.match(baseline.stdout, /PASS total=19\b/);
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
        std::memset(p, 0, sizeof(*p));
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
  console.log(`production network runtime: 19 cases, ${mutations.length} negative controls (+2 extra WiFi cases, ${extraMutations.length} negative controls)`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
