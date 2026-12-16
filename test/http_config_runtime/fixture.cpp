// Full production configuration/OTA HTTP TUs with real cJSON, ingress and field validators.
// SDK/network/runtime services are recording adapters; persistence uses the accepted production
// config_save_transaction over atomic recording entries, never a private commit algorithm.
#include "sdk.hpp"
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>
#include <map>
#include <new>
#include <string_view>
#include <vector>
#define socket(...) config_fixture_socket(__VA_ARGS__)
#define connect(...) config_fixture_connect(__VA_ARGS__)
#define select(...) config_fixture_select(__VA_ARGS__)
#define getsockopt(...) config_fixture_getsockopt(__VA_ARGS__)
#define close(...) config_fixture_close(__VA_ARGS__)
#define fcntl(...) config_fixture_fcntl(__VA_ARGS__)
#define getaddrinfo(...) config_fixture_getaddrinfo(__VA_ARGS__)
#define freeaddrinfo(...) config_fixture_freeaddrinfo(__VA_ARGS__)
#define sendto(...) config_fixture_sendto(__VA_ARGS__)
#define recvfrom(...) config_fixture_recvfrom(__VA_ARGS__)
#ifndef CONFIG_HTTP_PRODUCTION_SOURCE
#error Bind the full production configuration translation unit
#endif
#ifndef NET_PROBE_PRODUCTION_SOURCE
#error Bind the full production network probe translation unit
#endif
#include CONFIG_HTTP_PRODUCTION_SOURCE
#include NET_PROBE_PRODUCTION_SOURCE
#undef socket
#undef connect
#undef select
#undef getsockopt
#undef close
#undef fcntl
#undef getaddrinfo
#undef freeaddrinfo
#undef sendto
#undef recvfrom
#include OTA_HTTP_PRODUCTION_SOURCE

namespace fixture {
daik::Config         current;
std::vector<uint8_t> service, link, gas;
const char*          oracle = "initial";
unsigned             checks = 0, saves = 0, service_writes = 0, link_writes = 0, gas_writes = 0,
         config_reads = 0;
unsigned reboots = 0, delays = 0, runtime_changes = 0, env_probes = 0, body_reads = 0;
unsigned mqtt_inits = 0, mqtt_starts = 0, mqtt_stops = 0, mqtt_destroys = 0, semaphore_deletes = 0;
unsigned dns_calls = 0, socket_calls = 0, socket_closes = 0;
unsigned post_write_allocations = 0, stale_attempts = 0, save_fault = 0;

unsigned detection_writes = 0, link_snapshot_reads = 0, restart_guard_calls = 0;
bool     detect_before_service_save = false, reset_latched = false, latch_during_delay = false;
bool     restart_guard_after_delay = false;
int      detected_rx = -1, detected_tx = -1;

daik::ConfigSaveOutcome last_save_outcome;

size_t live_arrays = 0, body_capacity = 0;
bool   fail_next_array    = false;
bool   deny_after_boot_id = false, deny_rejection_allocations = false;

bool tracking = false, durable_started = false, network = true, dns_ok = true, tcp_ok = true;
bool        tcp_timeout = false, ntp_ok = true, ntp_valid_reply = true;
bool        mb_resolve_ok = true, mb_connected = false;
uint8_t     ntp_last_nonce[8] = {};
sockaddr_in ntp_last_dest{};
bool        ntp_packet_pending = false;
bool semaphore_ok = true, mqtt_mac_ok = true, mqtt_init_ok = true, mqtt_connected = true,
     mqtt_error = false, mqtt_cert_error = false;
bool   mqtt_register_ok = true, mqtt_start_ok = true, mqtt_wait_ok = true, semaphore_given = false;
size_t largest_block            = 65536;
size_t free_internal            = 65536;
daik::Env3ProbeResult env_probe = daik::Env3ProbeResult::Ok;
daik::Env3Status      env_status;
void (*mqtt_callback)(void*, esp_event_base_t, int32_t, void*) = nullptr;
void*                    mqtt_context                          = nullptr;
int                      mqtt_token = 1, semaphore_token = 1;
esp_mqtt_client_config_t mqtt_config;
std::string              mqtt_client_id;
std::string              mqtt_init_uri;
unsigned mqtt_pauses = 0, mqtt_resumes = 0, mqtt_withdraws = 0, mqtt_quiesce_waits = 0;
bool                     mqtt_offline_refused        = false;
int                      mqtt_pause_depth            = 0;
int                      mqtt_pause_depth_at_reboot  = 0;
bool                     mqtt_withdraw_before_pause  = false;
int                      mqtt_quiesce_after          = 0;
bool                     mqtt_never_quiesces         = false;
int                      mqtt_publish_quiesce_after  = 0;
bool                     mqtt_publish_never_quiesces = false;
bool                     mqtt_paused_on_init         = false;
daik::MbDiscoveryResult  mb_discover_result          = daik::MbDiscoveryResult::Found;
unsigned                 ota_calls                   = 0;
bool                     ota_downgrade               = false;
// esp_random() adapter: the value the next draw returns and how often the TU drew one, plus the
// generation the handler handed to the live checkup producer.
uint32_t random_value = 0x10203040U, runtime_generation = 0;
unsigned random_calls = 0, runtime_generation_calls = 0;
unsigned modbus_checkup_resets       = 0;
unsigned profile_layout_preparations = 0, profile_layout_commits = 0;
bool     verify_profile_layout_staging = false;

[[noreturn]] void fail(const char* reason) {
    std::fprintf(stderr, "FAIL oracle=%s: %s\n", oracle, reason);
    std::exit(1);
}
void check(bool valid, const char* reason) {
    ++checks;
    if (!valid) fail(reason);
}
uint32_t random_draw() {
    ++random_calls;
    return random_value;
}
void checkup_generation(uint32_t generation) {
    ++runtime_changes;
    ++runtime_generation_calls;
    runtime_generation = generation;
}
struct Store {
    bool detection = false;
    int  write_blob(const char* key, const uint8_t* bytes, size_t size) {
        const bool is_service = std::strcmp(key, "cfg") == 0;
        const bool is_gas     = std::strcmp(key, "gas") == 0;
        if (detection) {
            if (is_service || is_gas) fail("detection wrote the HTTP service or gas domain");
            ++detection_writes;
        } else if (is_service)
            ++service_writes;
        else if (is_gas)
            ++gas_writes;
        else
            ++link_writes;
        if (reset_latched) return ESP_FAIL;
        if (save_fault == (is_service ? 1U : is_gas ? 3U : 2U)) return ESP_FAIL;
        auto& target = is_service ? service : is_gas ? gas : link;
        target.assign(bytes, bytes + size); // capacities were reserved before request execution
        // A detection cache commit is independent of the endpoint's first durable write. Its
        // transaction may publish while HTTP is still staging its own requested successor.
        if (!detection) durable_started = true;
        return ESP_OK;
    }
};
void reset() {
    tracking = durable_started = false;
    current                    = daik::Config{};
    current.rx_pin             = 44;
    current.tx_pin             = 43;
    current.profile            = "generic";
    current.board_user_set     = false;
    current.board_preset_id    = daik::BoardPresetId::Custom;
    current.led_gpio = current.btn_gpio = -1;
    current.env3_enabled                = false;
    current.wifi_ssid                   = "test-wifi";
    current.wifi_pass                   = "fixture-old-pass";
    current.mqtt_uri                    = "mqtts://old.invalid";
    current.mqtt_user                   = "old-user";
    current.mqtt_pass                   = "old-password";
    current.mqtt_base                   = "fixture-old-base";
    current.syslog_host                 = "old.invalid";
    current.syslog_port                 = 514;
    current.ntp_server                  = "old.pool.invalid";
    current.mb_host                     = "old-hh.invalid";
    current.mb_port                     = 502;
    current.mb_unit_id                  = 1;
    current.mb_discovery_done           = true;
    current.diagnostics_enabled         = true;
    current.diagnostics_generation      = 9;
    current.ota_channel                 = daik::OtaChannel::Release;
    current.ui_lang                     = daik::UiLang::Auto;
    service = daik::config_blob_serialize(daik::config_blob_from(current));
    link    = daik::link_blob_serialize({current.rx_pin, current.tx_pin,
                                         static_cast<char>(current.proto), current.x10a_identity_fp});
#ifndef HTTP_CONFIG_ORIGINAL_CONTROL
    gas = daik::gas_comparison_blob_serialize(
        {current.elec_price_tenth_mill, current.gas_price_tenth_mill, current.tariff_currency});
    gas.reserve(128);
#else
    gas.clear();
#endif
    service.reserve(16384);
    link.reserve(128);
    saves = service_writes = link_writes = gas_writes = config_reads = reboots = delays =
        runtime_changes                                                        = 0;
    env_probes = body_reads = mqtt_inits = mqtt_starts = mqtt_stops = mqtt_destroys = 0;
    semaphore_deletes = dns_calls = socket_calls = socket_closes = 0;
    post_write_allocations = stale_attempts = save_fault = 0;
    detection_writes = link_snapshot_reads = restart_guard_calls = 0;
    detect_before_service_save = reset_latched = latch_during_delay = false;
    restart_guard_after_delay                                       = false;
    detected_rx = detected_tx = -1;
    last_save_outcome         = {};
    body_capacity             = 0;
    fail_next_array           = false;
    deny_after_boot_id = deny_rejection_allocations = false;
    network = dns_ok = tcp_ok = semaphore_ok = mqtt_mac_ok = mqtt_init_ok = mqtt_connected = true;
    tcp_timeout                                                                            = false;
    ntp_ok                                                                                 = true;
    ntp_valid_reply                                                                        = true;
    mb_resolve_ok                                                                          = true;
    mb_connected                                                                           = false;
    ntp_packet_pending                                                                     = false;
    std::memset(ntp_last_nonce, 0, sizeof(ntp_last_nonce));
    ntp_last_dest = {};
    mqtt_client_id.clear();
    mqtt_init_uri.clear();
    mqtt_pauses = mqtt_resumes = mqtt_withdraws = mqtt_quiesce_waits = 0;
    mqtt_pause_depth = mqtt_pause_depth_at_reboot = mqtt_quiesce_after =
        mqtt_publish_quiesce_after                = 0;
    mqtt_offline_refused = mqtt_withdraw_before_pause = false;
    mqtt_never_quiesces = mqtt_publish_never_quiesces = mqtt_paused_on_init = false;
    mb_discover_result = daik::MbDiscoveryResult::Found;
    mqtt_register_ok = mqtt_start_ok = mqtt_wait_ok = true;
    mqtt_error = mqtt_cert_error = semaphore_given = false;
    largest_block                                  = 65536;
    free_internal                                  = 65536;
    env_probe                                      = daik::Env3ProbeResult::Ok;
    env_status                                     = {};
    env_status.connected = env_status.fresh = true;
    mqtt_callback                           = nullptr;
    mqtt_context                            = nullptr;
    ota_calls                               = 0;
    ota_downgrade                           = false;
    random_value                            = 0x10203040U;
    random_calls = runtime_generation = runtime_generation_calls = 0;
    modbus_checkup_resets                                        = 0;
    profile_layout_preparations = profile_layout_commits = 0;
    verify_profile_layout_staging                        = false;
}
using Handler = esp_err_t (*)(httpd_req_t*);
struct Route {
    const char* name;
    Handler     handler;
    const char* valid;
    bool        reboot;
};
const Route routes[] = {
    {"wifi", daik::set_wifi, R"({"ssid":"new-net","pass":"fixture-pass"})", true},
    {"mqtt", daik::set_mqtt,
     R"({"broker":"mqtts://fixture.invalid","user":"new-user","pass":"new-pass","base":"fixture-new-base"})",
     true},
    {"diagnostics", daik::set_diagnostics, R"({"enabled":false})", false},
    {"hp", daik::set_hp, R"({"rx":9,"tx":10})", false},
    {"homehub", daik::set_hp, R"({"mb_host":"fixture-hh.invalid","mb_port":1502,"mb_unit_id":2})",
     false},
    {"syslog", daik::set_syslog, R"({"host":"collector.invalid","port":1514})", true},
    {"ntp", daik::set_ntp, R"({"server":"new.pool.invalid"})", true},
    {"board", daik::set_board,
     R"({"preset_id":"custom","led_gpio":21,"led_type":0,"btn_gpio":-1,"env3_enabled":false})",
     true},
    {"env3", daik::set_env3, R"({"enabled":true,"sda":2,"scl":1})", true},
    {"ota", daik::set_ota, R"({"channel":"dev"})", false},
    {"lang", daik::set_lang, R"({"lang":"de"})", false},
};
const Route& route(const char* name) {
    for (const auto& candidate : routes)
        if (std::strcmp(name, candidate.name) == 0) return candidate;
    fail("unknown fixture route");
}
void prepare(const Route& candidate) {
    reset();
    if (std::strcmp(candidate.name, "env3") == 0) {
        current.board_user_set  = true;
        current.board_preset_id = daik::BoardPresetId::M5StackAtomS3Lite;
        service                 = daik::config_blob_serialize(daik::config_blob_from(current));
        service.reserve(16384);
    }
}
httpd_req_t invoke(Handler handler, std::string body, bool fail_body = false) {
    httpd_req_t request;
    request.body        = std::move(body);
    request.body_failed = fail_body;
    request.response.reserve(8192);
    request.status.reserve(128);
    request.content_type.reserve(128);
    tracking               = true;
    const esp_err_t result = handler(&request);
    tracking               = false;
    check(result == ESP_OK, "actual configuration handler failed to return its HTTP response");
    check(post_write_allocations == 0, "endpoint allocated after first successful durable write");
    return request;
}
std::string changed(const char* original, const char* field, const char* value) {
    daik::JsonGuard object(daik::json_parse_document(original));
    check(bool(object), "fixture valid body is not an object");
    cJSON* replacement = cJSON_Parse(value);
    check(replacement != nullptr, "fixture replacement is not valid JSON");
    if (cJSON_HasObjectItem(object, field))
        cJSON_ReplaceItemInObject(object, field, replacement);
    else
        cJSON_AddItemToObject(object, field, replacement);
    char* encoded = cJSON_PrintUnformatted(object);
    check(encoded != nullptr, "fixture JSON serializer failed");
    std::string body(encoded);
    cJSON_free(encoded);
    return body;
}
void rejection(const Route& candidate, const std::string& body,
               const char* status = "400 Bad Request", bool strict_no_work = false,
               const char* code = nullptr) {
    const auto old_service = service, old_link = link;
    const auto before  = daik::config_blob_serialize(daik::config_blob_from(current));
    const auto request = invoke(candidate.handler, body);
    if (request.status != status)
        std::fprintf(stderr, "fixture route=%s body=%s observed=%s expected=%s\n", candidate.name,
                     body.c_str(), request.status.c_str(), status);
    check(request.status == status, "invalid request is not the required HTTP rejection");
    daik::JsonGuard response(daik::json_parse_document(request.response));
    check(bool(response) && cJSON_IsFalse(cJSON_GetObjectItem(response, "ok")) &&
              cJSON_IsString(cJSON_GetObjectItem(response, "error")),
          "rejection has no stable JSON error");
    if (code) {
        const auto* error_code = cJSON_GetObjectItem(response, "code");
        check(cJSON_IsString(error_code) && std::strcmp(error_code->valuestring, code) == 0,
              "rejection has the wrong machine-readable code");
    }
    check(service == old_service && link == old_link &&
              daik::config_blob_serialize(daik::config_blob_from(current)) == before,
          "rejected request changed durable entries or live services");
    check(saves == 0 && reboots == 0 && runtime_changes == 0,
          "invalid request reached save/reboot/runtime mutation");
    if (strict_no_work)
        check(config_reads == 0 && env_probes == 0 && dns_calls == 0 && mqtt_inits == 0,
              "mistyped request reached snapshot, hardware or network preflight");
}
void success(const Route& candidate) {
    prepare(candidate);
    const auto response = invoke(candidate.handler, candidate.valid);
    check(response.status == "200 OK" && saves == 1, "valid setter does not save exactly once");
    daik::JsonGuard document(daik::json_parse_document(response.response));
    check(bool(document) && cJSON_IsTrue(cJSON_GetObjectItem(document, "ok")),
          "valid setter is not ok");
    check(reboots == static_cast<unsigned>(candidate.reboot), "valid setter reboot policy changed");
    check(delays == reboots, "only a reboot waits its 400 ms response window");
    const bool owns_link = std::strcmp(candidate.name, "hp") == 0;
    check(service_writes == (owns_link ? 0U : 1U) && link_writes == 1,
          "setter durability domains disagree with accepted CFG-03");
    if (std::strcmp(candidate.name, "mqtt") == 0)
        check(mqtt_inits == 1 && mqtt_starts == 1 && mqtt_stops == 1 && mqtt_destroys == 1 &&
                  semaphore_deletes == 1 && dns_calls == 1 && socket_closes == 1,
              "MQTT preflight resources did not complete before persistence");
}
} // namespace fixture

void* operator new(size_t size) {
    if (fixture::deny_rejection_allocations) {
        fixture::deny_rejection_allocations = false;
        throw std::bad_alloc();
    }
    if (fixture::tracking && fixture::durable_started) {
        ++fixture::post_write_allocations;
        throw std::bad_alloc();
    }
    if (void* memory = std::malloc(size ? size : 1)) return memory;
    throw std::bad_alloc();
}
void* operator new[](size_t size) {
    if (fixture::fail_next_array) {
        fixture::fail_next_array = false;
        throw std::bad_alloc();
    }
    void* memory = ::operator new(size);
    ++fixture::live_arrays;
    return memory;
}
void operator delete(void* memory) noexcept { std::free(memory); }
void operator delete[](void* memory) noexcept {
    if (memory) --fixture::live_arrays;
    std::free(memory);
}
void operator delete(void* memory, size_t) noexcept { std::free(memory); }
void operator delete[](void* memory, size_t) noexcept { ::operator delete[](memory); }

namespace daik {
bool hp_probe_run(uint8_t, HpProbeReply&, int) {
    fixture::fail("malformed query reached a physical probe");
}
Config config() {
    ++fixture::config_reads;
    return fixture::current;
}
uint32_t           config_runtime_revision() { return fixture::current.runtime_revision; }
ConfigLinkSnapshot config_link_snapshot() {
    ++fixture::link_snapshot_reads;
    return {fixture::current.proto, fixture::current.rx_pin, fixture::current.tx_pin};
}
ConfigSaveResult save_service(const Config& requested, bool require_current) {
    ++fixture::saves;
    if (fixture::detect_before_service_save) {
        fixture::detect_before_service_save = false;
        fixture::Store detected_store{true};
        bool           link_saved         = false;
        uint32_t       committed_revision = 0;
        // Execute the real detection transaction at the boundary between the handler's snapshot
        // validation and its real service transaction, instead of fabricating a save failure.
        const bool committed = config_commit_detected_link_transaction(
            fixture::current, fixture::current.runtime_revision, fixture::detected_rx,
            fixture::detected_tx, Protocol::I, 0x51c07U, detected_store, link_saved,
            committed_revision);
        if (!committed || !link_saved || committed_revision != fixture::current.runtime_revision)
            fixture::fail("prepared concurrent detection did not commit its real transaction");
    }
    fixture::Store store;
    fixture::last_save_outcome =
        config_save_transaction(fixture::current, requested, false, store, {}, require_current);
    return fixture::last_save_outcome.result;
}
bool config_save(const Config& requested) {
    return save_service(requested, false) == ConfigSaveResult::Saved;
}
ConfigSaveResult config_save_if_current(const Config& requested) {
    return save_service(requested, true);
}
void http_boot_id(char (&out)[17]) noexcept {
    std::memcpy(out, "0123456789abcdef", sizeof(out));
    if (fixture::deny_after_boot_id) fixture::deny_rejection_allocations = true;
}
ConfigSaveResult config_save_link(const Config& requested) {
    ++fixture::saves;
    if (fixture::stale_attempts) {
        --fixture::stale_attempts;
        return ConfigSaveResult::Stale;
    }
    fixture::Store store;
    return config_save_transaction(fixture::current, requested, true, store).result;
}
#ifndef HTTP_CONFIG_ORIGINAL_CONTROL
bool config_save_gas_comparison(uint32_t elec_tm, uint32_t gas_tm, const std::string& currency) {
    ++fixture::saves;
    fixture::Store store;
    fixture::last_save_outcome = daik::config_save_gas_comparison_transaction(
        fixture::current, daik::GasComparisonBlob{elec_tm, gas_tm, currency}, store);
    return fixture::last_save_outcome.result == ConfigSaveResult::Saved;
}
#endif
bool nvs_restart_held_by_factory_reset(const char* who) {
    if (std::strcmp(who, "config") != 0) fixture::fail("restart guard has wrong caller identity");
    ++fixture::restart_guard_calls;
    fixture::restart_guard_after_delay = fixture::delays != 0;
    return fixture::reset_latched;
}
bool         config_diagnostics_enabled() { return fixture::current.diagnostics_enabled; }
bool         hw_octal_spi() { return false; }
ReservedPins net_eth_reserved_pins() { return {}; }
bool         net_is_up() { return fixture::network; }
size_t       heap_largest_internal_block() { return fixture::largest_block; }
size_t       heap_free_internal_bytes() { return fixture::free_internal; }
void         diag_printf(const char*, ...) {}
void         mqtt_request_modbus_cleanup() { ++fixture::runtime_changes; }
void         checkup_set_diagnostics(bool, uint32_t g) { fixture::checkup_generation(g); }
void         checkup_reset() { ++fixture::runtime_changes; }
void         checkup_modbus_reset() {
    ++fixture::modbus_checkup_resets;
    ++fixture::runtime_changes;
}
void checkup_profile_layout(const char*, CheckupProfileLayout& out) {
    if (fixture::verify_profile_layout_staging)
        fixture::check(!fixture::durable_started, "profile layout must stage before persistence");
    ++fixture::profile_layout_preparations;
    out          = {};
    out.model_fp = 0x48c0a231u;
}
void checkup_reset_on_detect(const CheckupProfileLayout& layout, uint32_t) {
    if (fixture::verify_profile_layout_staging)
        fixture::check(layout.model_fp == 0x48c0a231u, "commit did not receive prepared layout");
    ++fixture::profile_layout_commits;
    ++fixture::runtime_changes;
}
void     dwell_reset() { ++fixture::runtime_changes; }
void     dwell_reset_on_detect(const char*) { ++fixture::runtime_changes; }
void     history_reset() { ++fixture::runtime_changes; }
void     history_reset_on_detect(uint32_t) { ++fixture::runtime_changes; }
uint32_t history_x10a_identity(const char* profile, int32_t rx, int32_t tx, char proto) {
    return logic::history_x10a_target_fingerprint(profile, rx, tx, proto);
}
void        history_checkup_reset() { ++fixture::runtime_changes; }
void        history_set_diagnostics(bool) { ++fixture::runtime_changes; }
void        history_modbus_reset(uint32_t) noexcept { ++fixture::runtime_changes; }
void        hp_poll_reconfigure() { ++fixture::runtime_changes; }
void        mb_reconfigure(bool) noexcept { ++fixture::runtime_changes; }
std::string mqtt_board_client_id() {
    return fixture::mqtt_mac_ok ? std::string("daikin_altherma_esp32__board_020000000001")
                                : std::string();
}
void mqtt_transport_withdraw_online_on_pause() {
    ++fixture::mqtt_withdraws;
    if (fixture::mqtt_pauses == 0) fixture::mqtt_withdraw_before_pause = true;
}
void mqtt_transport_pause_for_network_heap() {
    ++fixture::mqtt_pauses;
    ++fixture::mqtt_pause_depth;
}
void mqtt_transport_resume_after_network_heap() {
    ++fixture::mqtt_resumes;
    --fixture::mqtt_pause_depth;
}
bool mqtt_publish_network_quiesced() {
    if (fixture::mqtt_publish_never_quiesces) return false;
    return fixture::mqtt_publish_quiesce_after <= 0;
}
bool mqtt_transport_offline_refused() { return fixture::mqtt_offline_refused; }
bool mqtt_transport_network_quiesced() {
    if (fixture::mqtt_never_quiesces) return false;
    return fixture::mqtt_quiesce_after <= 0;
}
MbDiscoveryResult mb_discover_homehub(std::string& found) {
    if (fixture::mb_discover_result == MbDiscoveryResult::Found) found = "192.0.2.12";
    return fixture::mb_discover_result;
}
bool mb_resolve_host(const char* host, int port, struct sockaddr_in& out) noexcept {
    std::memset(&out, 0, sizeof(out));
    if (!fixture::mb_resolve_ok || !fixture::dns_ok || !host || !*host || port < 1 || port > 65535)
        return false;
    out.sin_family      = AF_INET;
    out.sin_port        = htons(static_cast<uint16_t>(port));
    out.sin_addr.s_addr = htonl(0xC0000201u);
    return true;
}
bool            mb_is_connected() noexcept { return fixture::mb_connected; }
void            config_reset_detection() { ++fixture::runtime_changes; }
Env3Status      env3_status() { return fixture::env_status; }
Env3ProbeResult env3_probe(int, int) {
    ++fixture::env_probes;
    return fixture::env_probe;
}
esp_err_t http_send_json(httpd_req_t* request, const char* body) {
    // The harness records bytes in a string. Exclude that copy from the handler's budget.
    fixture::deny_rejection_allocations = false;
    request->content_type               = "application/json";
    request->response                   = body;
    return ESP_OK;
}
void http_set_nodelay(httpd_req_t*, bool) noexcept {}
int  http_read_body(httpd_req_t* request, char* buffer, size_t capacity) {
    ++fixture::body_reads;
    fixture::body_capacity = capacity;
    if (request->body_failed || request->body.size() >= capacity) return -1;
    std::memcpy(buffer, request->body.data(), request->body.size());
    buffer[request->body.size()] = '\0';
    return static_cast<int>(request->body.size());
}
uint32_t ota_update_async(uint32_t after, const char*, const char*, const char*, bool downgrade) {
    ++fixture::ota_calls;
    fixture::ota_downgrade = downgrade;
    return after + 1;
}
} // namespace daik

void vTaskDelay(TickType_t delay) {
    if (delay == 50) {
        ++fixture::mqtt_quiesce_waits;
        if (fixture::mqtt_quiesce_after > 0) --fixture::mqtt_quiesce_after;
        if (fixture::mqtt_publish_quiesce_after > 0) --fixture::mqtt_publish_quiesce_after;
        return;
    }
    fixture::check(delay == 400, "reboot delay must remain bounded");
    ++fixture::delays;
    if (fixture::latch_during_delay) fixture::reset_latched = true;
}
void esp_restart() {
    fixture::mqtt_pause_depth_at_reboot = fixture::mqtt_pause_depth;
    ++fixture::reboots;
}
uint32_t          esp_random() { return fixture::random_draw(); }
SemaphoreHandle_t xSemaphoreCreateBinary() {
    return fixture::semaphore_ok ? &fixture::semaphore_token : nullptr;
}
BaseType_t xSemaphoreTake(SemaphoreHandle_t, TickType_t delay) {
    fixture::check(delay == 5000, "MQTT event wait is bounded");
    return fixture::mqtt_wait_ok && fixture::semaphore_given ? pdTRUE : pdFALSE;
}
BaseType_t xSemaphoreGive(SemaphoreHandle_t) {
    fixture::semaphore_given = true;
    return pdTRUE;
}
void                     vSemaphoreDelete(SemaphoreHandle_t) { ++fixture::semaphore_deletes; }
esp_err_t                esp_crt_bundle_attach(void*) { return ESP_OK; }
esp_mqtt_client_handle_t esp_mqtt_client_init(const esp_mqtt_client_config_t* config) {
    ++fixture::mqtt_inits;
    fixture::mqtt_config         = *config;
    fixture::mqtt_paused_on_init = fixture::mqtt_pause_depth > 0;
    fixture::mqtt_client_id =
        config->credentials.client_id ? std::string(config->credentials.client_id) : std::string();
    fixture::mqtt_init_uri =
        config->broker.address.uri ? std::string(config->broker.address.uri) : std::string();
    return fixture::mqtt_init_ok ? &fixture::mqtt_token : nullptr;
}
esp_err_t esp_mqtt_client_register_event(esp_mqtt_client_handle_t, int,
                                         void (*handler)(void*, esp_event_base_t, int32_t, void*),
                                         void* context) {
    fixture::mqtt_callback = handler;
    fixture::mqtt_context  = context;
    return fixture::mqtt_register_ok ? ESP_OK : ESP_FAIL;
}
esp_err_t esp_mqtt_client_start(esp_mqtt_client_handle_t) {
    ++fixture::mqtt_starts;
    if (!fixture::mqtt_start_ok) return ESP_FAIL;
    if (fixture::mqtt_error) {
        esp_mqtt_error_codes_t error;
        error.connect_return_code = MQTT_CONNECTION_REFUSE_BAD_USERNAME;
        if (fixture::mqtt_cert_error) {
            error.error_type                = MQTT_ERROR_TYPE_TCP_TRANSPORT;
            error.esp_tls_cert_verify_flags = 8;
        }
        esp_mqtt_event_t event{&error};
        fixture::mqtt_callback(fixture::mqtt_context, "MQTT", MQTT_EVENT_ERROR, &event);
    } else
        fixture::mqtt_callback(
            fixture::mqtt_context, "MQTT",
            fixture::mqtt_connected ? MQTT_EVENT_CONNECTED : MQTT_EVENT_DISCONNECTED, nullptr);
    return ESP_OK;
}
esp_err_t esp_mqtt_client_stop(esp_mqtt_client_handle_t) {
    ++fixture::mqtt_stops;
    return ESP_OK;
}
esp_err_t esp_mqtt_client_destroy(esp_mqtt_client_handle_t) {
    ++fixture::mqtt_destroys;
    return ESP_OK;
}
int config_fixture_getaddrinfo(const char*, const char*, const addrinfo*, addrinfo** out) {
    ++fixture::dns_calls;
    if (!fixture::dns_ok) {
        *out = nullptr;
        return EAI_FAIL;
    }
    static sockaddr_in address{};
    static addrinfo    result{};
    address.sin_family      = AF_INET;
    address.sin_addr.s_addr = htonl(0xC0000201u);
    result.ai_addr          = reinterpret_cast<sockaddr*>(&address);
    result.ai_addrlen       = sizeof(address);
    *out                    = &result;
    return 0;
}
void config_fixture_freeaddrinfo(addrinfo*) {}
int  config_fixture_socket(int, int, int) {
    ++fixture::socket_calls;
    return 4;
}
int config_fixture_connect(int, const sockaddr*, socklen_t) {
    if (fixture::tcp_timeout) {
        errno = EINPROGRESS;
        return -1;
    }
    errno = ECONNREFUSED;
    return fixture::tcp_ok ? 0 : -1;
}
int config_fixture_select(int, fd_set*, fd_set*, fd_set*, timeval*) {
    if (fixture::ntp_packet_pending && fixture::ntp_ok) return 1;
    return 0;
}
int config_fixture_getsockopt(int, int, int, void*, socklen_t*) { return -1; }
ssize_t config_fixture_sendto(int, const void* buf, size_t len, int, const sockaddr* dest,
                              socklen_t addrlen) {
    if (len >= 48 && dest && addrlen >= sizeof(sockaddr_in)) {
        const auto* bytes = static_cast<const uint8_t*>(buf);
        std::memcpy(fixture::ntp_last_nonce, bytes + 40, 8);
        std::memcpy(&fixture::ntp_last_dest, dest, sizeof(sockaddr_in));
        fixture::ntp_packet_pending = true;
    }
    return static_cast<ssize_t>(len);
}
ssize_t config_fixture_recvfrom(int, void* buf, size_t len, int, sockaddr* from,
                                socklen_t* fromlen) {
    if (!fixture::ntp_packet_pending || !fixture::ntp_ok || len < 48) {
        errno = EAGAIN;
        return -1;
    }
    fixture::ntp_packet_pending = false;
    auto* out                   = static_cast<uint8_t*>(buf);
    std::memset(out, 0, 48);
    if (fixture::ntp_valid_reply) {
        out[0] = 0x24; // LI=0, VN=4, Mode=4
        out[1] = 2;    // Stratum 2
        std::memcpy(out + 24, fixture::ntp_last_nonce, 8);
        const uint32_t tx_ntp = daik::kNtpUnixEpochDelta + 1797525106u;
        out[40]               = static_cast<uint8_t>(tx_ntp >> 24);
        out[41]               = static_cast<uint8_t>(tx_ntp >> 16);
        out[42]               = static_cast<uint8_t>(tx_ntp >> 8);
        out[43]               = static_cast<uint8_t>(tx_ntp);
    } else {
        out[0] = 0xe4; // LI=3 (alarm/unsynced)
        out[1] = 0;
    }
    if (from && fromlen && *fromlen >= sizeof(sockaddr_in)) {
        std::memcpy(from, &fixture::ntp_last_dest, sizeof(sockaddr_in));
        *fromlen = sizeof(sockaddr_in);
    }
    return 48;
}
int config_fixture_close(int) {
    ++fixture::socket_closes;
    return 0;
}
int       config_fixture_fcntl(int, int, ...) { return 0; }
size_t    httpd_req_get_url_query_len(httpd_req_t* request) { return request->query.size(); }
esp_err_t httpd_req_get_url_query_str(httpd_req_t* request, char* out, size_t capacity) {
    if (request->query.empty()) return ESP_ERR_NOT_FOUND;
    if (request->query.size() >= capacity) return ESP_ERR_HTTPD_RESULT_TRUNC;
    std::memcpy(out, request->query.c_str(), request->query.size() + 1);
    return ESP_OK;
}
esp_err_t httpd_query_key_value(const char* query, const char* key, char* out, size_t capacity) {
    const std::string_view whole(query);
    size_t                 offset = 0;
    while (offset < whole.size()) {
        const size_t end = whole.find('&', offset);
        const auto part  = whole.substr(offset, end == std::string_view::npos ? end : end - offset);
        const size_t equals = part.find('=');
        if (part.substr(0, equals) == key) {
            const auto value =
                equals == std::string_view::npos ? std::string_view{} : part.substr(equals + 1);
            if (value.size() >= capacity) return ESP_ERR_HTTPD_RESULT_TRUNC;
            std::memcpy(out, value.data(), value.size());
            out[value.size()] = '\0';
            return ESP_OK;
        }
        if (end == std::string_view::npos) break;
        offset = end + 1;
    }
    return ESP_ERR_NOT_FOUND;
}
size_t    httpd_req_get_hdr_value_len(httpd_req_t*, const char*) { return 0; }
esp_err_t httpd_req_get_hdr_value_str(httpd_req_t*, const char*, char*, size_t) {
    return ESP_ERR_NOT_FOUND;
}
esp_err_t httpd_resp_send_err(httpd_req_t* request, int, const char* text) {
    request->response = text;
    return ESP_OK;
}
esp_err_t httpd_resp_send(httpd_req_t* request, const char* bytes, int size) {
    request->response.assign(bytes ? bytes : "", size == HTTPD_RESP_USE_STRLEN
                                                     ? std::strlen(bytes)
                                                     : static_cast<size_t>(size));
    return ESP_OK;
}
esp_err_t httpd_resp_set_hdr(httpd_req_t*, const char*, const char*) { return ESP_OK; }

namespace test {
using namespace fixture;
struct Field {
    const char* route;
    const char* key;
    char        type;
};
const Field fields[] = {
    {"wifi", "ssid", 's'},
    {"wifi", "pass", 's'},
    {"mqtt", "broker", 's'},
    {"mqtt", "user", 's'},
    {"mqtt", "pass", 's'},
    {"mqtt", "base", 's'},
    {"mqtt", "clear_creds", 'b'},
    {"diagnostics", "enabled", 'b'},
    {"hp", "profile", 's'},
    {"hp", "rx", 'i'},
    {"hp", "tx", 'i'},
    {"homehub", "mb_host", 's'},
    {"homehub", "mb_port", 'i'},
    {"homehub", "mb_unit_id", 'i'},
    {"syslog", "host", 's'},
    {"syslog", "port", 'i'},
    {"ntp", "server", 's'},
    {"board", "preset_id", 's'},
    {"board", "led_gpio", 'i'},
    {"board", "led_type", 'i'},
    {"board", "led_inverted", 'b'},
    {"board", "btn_gpio", 'i'},
    {"board", "btn_active_low", 'b'},
    {"board", "env3_enabled", 'b'},
    {"board", "env3_sda", 'i'},
    {"board", "env3_scl", 'i'},
    {"env3", "enabled", 'b'},
    {"env3", "sda", 'i'},
    {"env3", "scl", 'i'},
    {"ota", "channel", 's'},
    {"lang", "lang", 's'},
};
void wrong_types() {
    for (const Field& field : fields) {
        const auto& candidate = route(field.route);
        for (const char* value : {"null", "[]", "{}", field.type == 's' ? "false" : "\"wrong\""}) {
            prepare(candidate);
            rejection(candidate, changed(candidate.valid, field.key, value), "400 Bad Request",
                      true);
        }
        if (field.type == 's' || field.type == 'b') {
            prepare(candidate);
            rejection(candidate, changed(candidate.valid, field.key, "1"), "400 Bad Request", true);
        }
    }
}
void integer_fields() {
    for (const Field& field : fields)
        if (field.type == 'i') {
            const auto& candidate = route(field.route);
            for (const char* value : {"1.9", "2147483648", "-2147483649", "1e100", "1e999"}) {
                prepare(candidate);
                // Insert the lexical value without PrintUnformatted rounding infinity back to null.
                const std::string body = std::string("{\"") + field.key + "\":" + value + "}";
                rejection(candidate, body);
            }
        }
}
void valid_setters() {
    for (const auto& candidate : routes) success(candidate);
}
void bounds_and_modes() {
    struct Bound {
        const char* route;
        const char* field;
        const char* value;
    };
    const Bound invalid[] = {
        {"wifi", "ssid", R"("")"},
        {"wifi", "pass", R"("seven12")"},
        {"mqtt", "base", R"("bad/#")"},
        {"mqtt", "broker", R"("mqtt://fixture.invalid")"},
        {"hp", "profile", R"("unknown-profile")"},
        {"hp", "rx", "10"},
        {"hp", "rx", "49"},
        {"hp", "rx", "0"},
        {"homehub", "mb_port", "0"},
        {"homehub", "mb_port", "65536"},
        {"homehub", "mb_unit_id", "0"},
        {"homehub", "mb_unit_id", "248"},
        {"syslog", "port", "0"},
        {"syslog", "port", "65536"},
        {"board", "led_gpio", "44"},
        {"board", "led_gpio", "49"},
        {"board", "led_type", "2"},
        {"board", "btn_gpio", "44"},
        {"board", "btn_gpio", "21"},
        {"env3", "sda", "1"},
        {"env3", "sda", "49"},
        {"env3", "scl", "49"},
        {"ota", "channel", R"("DEV")"},
        {"lang", "lang", R"("DE")"},
    };
    for (const auto& bound : invalid) {
        const auto& candidate = route(bound.route);
        prepare(candidate);
        rejection(candidate, changed(candidate.valid, bound.field, bound.value));
    }
    struct Length {
        const char* route;
        const char* field;
        unsigned    size;
    };
    for (const auto& bound : {Length{"wifi", "ssid", 33}, Length{"wifi", "pass", 64},
                              Length{"homehub", "mb_host", 513}}) {
        const auto& candidate = route(bound.route);
        prepare(candidate);
        const std::string value = "\"" + std::string(bound.size, 'a') + "\"";
        rejection(candidate, changed(candidate.valid, bound.field, value.c_str()));
    }
    for (const unsigned ssid_size : {1U, 32U})
        for (const unsigned password_size : {0U, 8U, 63U}) {
            prepare(route("wifi"));
            const std::string body = "{\"ssid\":\"" + std::string(ssid_size, 'a') +
                                     "\",\"pass\":\"" + std::string(password_size, 'b') + "\"}";
            check(invoke(daik::set_wifi, body).status == "200 OK" &&
                      current.wifi_ssid.size() == ssid_size &&
                      current.wifi_pass.size() == password_size,
                  "WiFi adjacent valid byte boundaries must be accepted exactly");
        }
    prepare(route("syslog"));
    check(invoke(daik::set_syslog, R"({"host":"","port":-5})").status == "400 Bad Request" &&
              saves == 0 && reboots == 0,
          "empty syslog host still rejects out-of-range port");
    prepare(route("syslog"));
    check(invoke(daik::set_syslog, R"({"host":"","port":0})").status == "400 Bad Request" &&
              saves == 0 && reboots == 0,
          "empty syslog host still rejects port zero");
    prepare(route("mqtt"));
    check(invoke(daik::set_mqtt, R"({"broker":"","user":"u","pass":"p"})").status ==
                  "400 Bad Request" &&
              saves == 0 && reboots == 0,
          "empty mqtt broker rejects inline credentials");
    prepare(route("mqtt"));
    check(invoke(daik::set_mqtt, R"({"broker":"","clear_creds":true,"base":""})").status ==
                  "200 OK" &&
              current.mqtt_uri.empty() && current.mqtt_user.empty() && current.mqtt_pass.empty() &&
              current.mqtt_base.empty() && mqtt_inits == 0,
          "explicit empty broker/credential clear/base reset must remain valid");
}
void unchanged() {
    for (const auto& candidate : routes) {
        success(candidate);
        const auto before_service = service, before_link = fixture::link;
        saves = service_writes = link_writes = reboots = delays = runtime_changes = 0;

        durable_started   = false;
        const auto result = invoke(candidate.handler, candidate.valid);
        check(result.status == "200 OK", "unchanged request must remain successful");
        if (std::strcmp(candidate.name, "wifi") == 0)
            check(saves == 1 && reboots == 1,
                  "unchanged WiFi request deliberately rearms rollback trial");
        else if (std::strcmp(candidate.name, "hp") == 0 ||
                 std::strcmp(candidate.name, "homehub") == 0)
            check(saves == 1 && reboots == 0 && runtime_changes == 0,
                  "unchanged HP patch keeps explicit-save contract without runtime reset");
        else {
            check(saves == 0 && service_writes == 0 && link_writes == 0 && reboots == 0 &&
                      service == before_service && fixture::link == before_link,
                  "unchanged setter wrote or rebooted");
            check(runtime_changes == (std::strcmp(candidate.name, "ref") == 0 ? 1U : 0U),
                  "only unchanged reference mapping deliberately rebinds");
        }
    }
}
void persistence_failure() {
    for (const auto& candidate : routes) {
        prepare(candidate);
        const auto before_service = service, before_link = fixture::link;
        const auto before_ram = daik::config_blob_serialize(daik::config_blob_from(current));
        save_fault            = std::strcmp(candidate.name, "hp") == 0 ? 2 : 1;
        const auto response   = invoke(candidate.handler, candidate.valid);
        check(response.status == "500 Internal Server Error",
              "route-owned failed save must reply HTTP 500");
        daik::JsonGuard document(daik::json_parse_document(response.response));
        check(bool(document) && cJSON_IsFalse(cJSON_GetObjectItem(document, "ok")),
              "failed save must not report ok");
        check(service == before_service && fixture::link == before_link &&
                  daik::config_blob_serialize(daik::config_blob_from(current)) == before_ram,
              "route-owned write failure changed live or durable config");
        check(reboots == 0 && runtime_changes == 0,
              "failed save rebooted or committed a runtime successor");
    }
    for (const auto& candidate : routes)
        if (std::strcmp(candidate.name, "hp") != 0) {
            prepare(candidate);
            save_fault          = 2;
            const auto response = invoke(candidate.handler, candidate.valid);
            check(response.status == "200 OK" && service_writes == 1 && link_writes == 1,
                  "best-effort link maintenance must not reject committed service change");
        }
}
void request_scratch() {
    struct RequestScope {
        Handler handler;
        size_t  capacity;
    };
    const RequestScope scopes[] = {
        {daik::set_wifi, 512},  {daik::set_mqtt, 512},       {daik::set_diagnostics, 128},
        {daik::set_hp, 2048},   {daik::set_syslog, 512},     {daik::set_ntp, 256},
        {daik::set_board, 512}, {daik::set_env3, 256},       {daik::set_ota, 128},
        {daik::set_lang, 128},  {daik::hp_query_probe, 192},
    };
    for (const auto& scope : scopes) {
        reset();
        check(live_arrays == 0, "previous request leaked bounded scratch");
        const auto  saved_service = service, saved_link = fixture::link;
        httpd_req_t request;
        request.body = "{}";
        request.response.reserve(8192);
        request.status.reserve(128);
        request.content_type.reserve(128);
        fail_next_array = true;
        bool caught     = false;
        try {
            scope.handler(&request);
        } catch (const std::bad_alloc&) {
            caught = true; // The independently tested common trampoline owns the clean 503.
        }
        fail_next_array = false;
        check(caught && live_arrays == 0 && body_reads == 0,
              "scratch OOM did not propagate before body parsing");
        check(service == saved_service && fixture::link == saved_link && saves == 0 &&
                  reboots == 0 && config_reads == 0 && runtime_changes == 0,
              "scratch OOM reached config, persistence or runtime mutation");
        reset();
        const auto invalid = invoke(scope.handler, "{");
        check(invalid.status == "400 Bad Request" && body_capacity == scope.capacity &&
                  live_arrays == 0 && saves == 0 && runtime_changes == 0,
              "invalid JSON changed capacity, leaked scratch or reached a mutation");
        reset();
        const auto failed_body = invoke(scope.handler, "{}", true);
        check(failed_body.status == "400 Bad Request" && body_capacity == scope.capacity &&
                  live_arrays == 0 && saves == 0 && runtime_changes == 0,
              "body failure changed capacity, leaked scratch or reached a mutation");
    }
}
void ingress() {
    for (const auto& candidate : routes) {
        for (const char* body :
             {"null", "[]", "true", "0", "\"{}\"", "{} {}", "{", R"({"unused":"a\u0000b"})"}) {
            prepare(candidate);
            rejection(candidate, body, "400 Bad Request", true);
        }
        prepare(candidate);
        rejection(candidate, std::string("{\"unused\":\"a\0b\"}", 16), "400 Bad Request", true);
        prepare(candidate);
        const auto response = invoke(candidate.handler, candidate.valid, true);
        check(response.status == "400 Bad Request" && saves == 0 && runtime_changes == 0,
              "body transport rejection reached a mutation");
    }
}
void missing_and_disabled() {
    for (const char* name : {"mqtt", "syslog", "ntp", "hp", "board", "env3"}) {
        const auto& candidate = route(name);
        prepare(candidate);
        const auto response = invoke(candidate.handler, "{}");
        check(response.status == "200 OK", "documented missing-field behavior changed");
        if (std::strcmp(name, "mqtt") == 0)
            check(current.mqtt_uri.empty() && current.mqtt_user == "old-user" &&
                      current.mqtt_base == "fixture-old-base",
                  "missing MQTT broker disables while credentials/base remain");
        if (std::strcmp(name, "syslog") == 0)
            check(current.syslog_host.empty() && current.syslog_port == 514,
                  "missing syslog host disables with default port");
        if (std::strcmp(name, "ntp") == 0)
            check(current.ntp_server.empty(),
                  "missing NTP server retains reset-to-default contract");
        if (std::strcmp(name, "hp") == 0)
            check(current.rx_pin == 44 && current.mb_host == "old-hh.invalid",
                  "empty HP patch keeps independent domains");
        if (std::strcmp(name, "env3") == 0)
            check(saves == 0 && reboots == 0, "empty ENV patch keeps state");
    }
    for (const char* name : {"wifi", "diagnostics", "ota", "lang"}) {
        const auto& candidate = route(name);
        prepare(candidate);
        rejection(candidate, "{}");
    }
    const auto& wifi = route("wifi");
    prepare(wifi);
    const auto open = invoke(wifi.handler, R"({"ssid":"ExampleNet"})");
    check(open.status == "200 OK" && current.wifi_pass.empty(),
          "missing WiFi pass keeps documented open-network meaning");
}
void special_chars() {
    prepare(route("wifi"));
    const auto response = invoke(daik::set_wifi, R"({"ssid":" \"é\\網 ","pass":"ääää"})");
    check(response.status == "200 OK" && current.wifi_ssid == " \"é\\網 " &&
              current.wifi_pass == "ääää",
          "SSID/password quote/backslash/space/Unicode bytes changed");
    for (const auto& candidate : routes) {
        prepare(candidate);
        const auto with_extra =
            changed(candidate.valid, "future_field", "\"quoted \\\" text \\\\ é\"");
        const auto result = invoke(candidate.handler, with_extra);
        check(result.status == "200 OK", "unknown-field forward compatibility changed");
    }
}
void preflight_failures() {
    const auto& mqtt = route("mqtt");
    for (unsigned fault = 0; fault < 10; ++fault) {
        prepare(mqtt);
        const char* status = "400 Bad Request";
        switch (fault) {
        case 0:
            network = false;
            break;
        case 1:
            dns_ok = false;
            break;
        case 2:
            tcp_ok = false;
            break;
        case 3:
            largest_block = 1;
            status        = "503 Service Unavailable";
            break;
        case 4:
            semaphore_ok = false;
            status       = "503 Service Unavailable";
            break;
        case 5:
            mqtt_init_ok = false;
            status       = "500 Internal Server Error";
            break;
        case 6:
            mqtt_register_ok = false;
            status           = "500 Internal Server Error";
            break;
        case 7:
            mqtt_start_ok = false;
            status        = "500 Internal Server Error";
            break;
        case 8:
            mqtt_wait_ok = false;
            break;
        case 9:
            mqtt_connected = false;
            mqtt_error     = true;
            break;
        }
        rejection(mqtt, mqtt.valid, status);
        check(mqtt_stops <= mqtt_starts && mqtt_destroys == (mqtt_init_ok ? mqtt_inits : 0U),
              "MQTT rejected preflight leaked client or stopped an unstarted client");
    }
    const auto& env = route("env3");
    prepare(env);
    env_probe = daik::Env3ProbeResult::BusUnavailable;
    rejection(env, env.valid, "503 Service Unavailable");
    prepare(env);
    env_probe = daik::Env3ProbeResult::Sht30Unavailable;
    rejection(env, env.valid, "422 Unprocessable Entity");
    prepare(env);
    env_probe = daik::Env3ProbeResult::Qmp6988Unavailable;
    rejection(env, env.valid, "422 Unprocessable Entity");

    const auto& syslog_r = route("syslog");
    for (int fault = 0; fault < 4; ++fault) {
        prepare(syslog_r);
        switch (fault) {
        case 0:
            network = false;
            break;
        case 1:
            dns_ok = false;
            break;
        case 2:
            tcp_ok = false;
            break;
        case 3:
            tcp_timeout = true;
            break;
        }
        rejection(syslog_r, syslog_r.valid, "400 Bad Request");
    }
    prepare(syslog_r);
    network = false;
    check(invoke(daik::set_syslog, R"({"host":"","port":514})").status == "200 OK" && saves == 1 &&
              reboots == 1,
          "empty syslog host disables without probing");

    const auto& ntp_r = route("ntp");
    for (int fault = 0; fault < 4; ++fault) {
        prepare(ntp_r);
        switch (fault) {
        case 0:
            network = false;
            break;
        case 1:
            dns_ok = false;
            break;
        case 2:
            ntp_ok = false;
            break;
        case 3:
            ntp_valid_reply = false;
            break;
        }
        rejection(ntp_r, ntp_r.valid, "400 Bad Request");
    }
    prepare(ntp_r);
    network = false;
    check(invoke(daik::set_ntp, R"({"server":""})").status == "200 OK" && saves == 1 &&
              reboots == 1,
          "empty NTP server resets to default without probing");

    const auto& hh_r = route("homehub");
    for (int fault = 0; fault < 4; ++fault) {
        prepare(hh_r);
        switch (fault) {
        case 0:
            network = false;
            break;
        case 1:
            mb_resolve_ok = false;
            break;
        case 2:
            tcp_ok = false;
            break;
        case 3:
            tcp_timeout = true;
            break;
        }
        rejection(hh_r, hh_r.valid, "400 Bad Request");
    }
    prepare(hh_r);
    network = false;
    check(invoke(daik::set_hp, R"({"mb_host":""})").status == "200 OK" && saves == 1 &&
              reboots == 0,
          "empty HomeHub host disables without probing");
    prepare(hh_r);
    tcp_ok       = false;
    mb_connected = true;
    check(invoke(daik::set_hp, R"({"mb_host":"old-hh.invalid","mb_port":502,"mb_unit_id":3})")
                      .status == "200 OK" &&
              saves == 1,
          "unit-id change on connected HomeHub skips TCP probe");
    prepare(hh_r);
    tcp_ok       = false;
    mb_connected = false;
    rejection(hh_r, R"({"mb_host":"old-hh.invalid","mb_port":502,"mb_unit_id":3})",
              "400 Bad Request");
}
void hp_revisions() {
    const auto& candidate = route("hp");
    prepare(candidate);
    stale_attempts    = 2;
    const auto result = invoke(candidate.handler, candidate.valid);
    check(result.status == "200 OK" && saves == 3 && service_writes == 0 && link_writes == 1,
          "HP stale revisions must rederive then write only link");
    prepare(candidate);
    stale_attempts      = 3;
    const auto response = invoke(candidate.handler, candidate.valid);
    check(response.status == "409 Conflict" && saves == 3 && service_writes == 0 &&
              link_writes == 0 && runtime_changes == 0,
          "HP stale retry limit must stop unchanged at three attempts");
    prepare(candidate);
    rejection(candidate, R"({"rx":9,"mb_host":"new.invalid"})");
}
void factory_reset_reboot() {
    for (const auto& candidate : routes) {
        if (!candidate.reboot) continue;
        for (const bool latch : {false, true}) {
            prepare(candidate);
            latch_during_delay  = latch;
            const auto response = invoke(candidate.handler, candidate.valid);
            check(response.status == "200 OK" && saves == 1 && service_writes == 1 &&
                      link_writes == 1,
                  "a reset starting in the response window must follow a completed setter save");
            check(delays == 1 && restart_guard_calls == 1 && restart_guard_after_delay,
                  "actual rebooting setter must check the reset latch after its response delay");
            check(reset_latched == latch && reboots == (latch ? 0U : 1U),
                  "setter reboot ignored the factory reset that latched during its delay");
            daik::JsonGuard document(daik::json_parse_document(response.response));
            check(bool(document) && cJSON_IsTrue(cJSON_GetObjectItem(document, "ok")) &&
                      cJSON_IsTrue(cJSON_GetObjectItem(document, "reboot")),
                  "a later factory reset must not rewrite the completed setter response");
        }
    }
    reset();
    reset_latched = true;
    daik::reboot_soon();
    check(delays == 1 && restart_guard_calls == 1 && restart_guard_after_delay && reboots == 0,
          "an already latched factory reset must keep the actual delayed restart held");
}
void local_pin_reconcile() {
    struct Scenario {
        const char* route;
        const char* body;
        int         collide_rx, collide_tx;
        int         allowed_rx, allowed_tx;
        bool        sensor;
    };
    const Scenario scenarios[] = {
        {"board", route("board").valid, 21, 22, 9, 10, false},
        {"board", route("board").valid, 22, 21, 9, 10, false},
        {"board", R"({"preset_id":"custom","led_gpio":-1,"btn_gpio":9})", 9, 10, 22, 23, false},
        {"board",
         R"({"preset_id":"m5stack_atoms3_lite","env3_enabled":true,"env3_sda":2,"env3_scl":1})", 2,
         1, 9, 10, true},
        {"env3", route("env3").valid, 2, 1, 9, 10, true},
        {"env3", route("env3").valid, 1, 2, 9, 10, true},
    };
    for (const auto& scenario : scenarios) {
        const auto& candidate = route(scenario.route);
        for (unsigned mode = 0; mode != 3; ++mode) {
            prepare(candidate);
            const auto before_service = service;
            const auto before_ram = daik::config_blob_serialize(daik::config_blob_from(current));
            const uint32_t before_revision = current.runtime_revision;
            detect_before_service_save     = true;
            detected_rx                    = mode == 0 ? scenario.collide_rx : scenario.allowed_rx;
            detected_tx                    = mode == 0 ? scenario.collide_tx : scenario.allowed_tx;
            if (mode == 2)
                save_fault = 1; // Real route-owned write failure after safe reconciliation.
            const auto response = invoke(candidate.handler, scenario.body);
            check(detection_writes == 1 && current.rx_pin == detected_rx &&
                      current.tx_pin == detected_tx && current.x10a_identity_fp == 0x51c07U,
                  "the actual detection transaction did not retain its independently owned link");
            check(saves == 1 && config_reads == 1 &&
                      env_probes == static_cast<unsigned>(scenario.sensor),
                  "local pin conflict must occur after one validated snapshot and required probe");
            if (mode == 1) {
                check(response.status == "200 OK" &&
                          last_save_outcome.result == daik::ConfigSaveResult::Saved &&
                          last_save_outcome.failed == daik::ConfigSaveStep::None,
                      "noncolliding detection must allow the actual service transaction");
                check(
                    service_writes == 1 && link_writes == 1 && link_snapshot_reads == 0 &&
                        reboots == 1 && delays == 1 && runtime_changes == 0 &&
                        current.runtime_revision ==
                            daik::config_next_revision(daik::config_next_revision(before_revision)),
                    "safe reconcile did not publish and reboot exactly one HTTP successor");
                check(service != before_service &&
                          daik::config_blob_serialize(daik::config_blob_from(current)) !=
                              before_ram,
                      "safe reconcile did not persist the validated local pin change");
            } else {
                check(response.status == (mode == 0 ? "409 Conflict" : "500 Internal Server Error"),
                      "local pin reconcile must distinguish a concurrent collision from a write "
                      "failure");
                check(last_save_outcome.result == (mode == 0 ? daik::ConfigSaveResult::Stale
                                                             : daik::ConfigSaveResult::Failed) &&
                          last_save_outcome.failed == (mode == 0
                                                           ? daik::ConfigSaveStep::None
                                                           : daik::ConfigSaveStep::ServiceWrite),
                      "local pin HTTP response did not follow the actual transaction outcome");
                check(service == before_service &&
                          daik::config_blob_serialize(daik::config_blob_from(current)) ==
                              before_ram &&
                          service_writes == (mode == 0 ? 0U : 1U) && link_writes == 0 &&
                          current.runtime_revision == daik::config_next_revision(before_revision),
                      "refused local pin save changed HTTP durability or RAM beyond detection");
                check(
                    link_snapshot_reads == 1 && reboots == 0 && delays == 0 && runtime_changes == 0,
                    "refused local pin save copied Config, rebooted or changed a runtime producer");
                daik::JsonGuard document(daik::json_parse_document(response.response));
                const cJSON*    error = cJSON_GetObjectItem(document, "error");
                check(bool(document) && cJSON_IsFalse(cJSON_GetObjectItem(document, "ok")) &&
                          cJSON_IsString(error) &&
                          std::strcmp(
                              error->valuestring,
                              mode == 0 ? "X10A link changed during save; check the pins and retry"
                                        : "config write failed") == 0,
                      "local pin save must return the stable JSON explanation for its outcome");
            }
        }
    }
}
void query_flags() {
    for (const char* value : {"", "0", "1", "true", "10", "1x", "2", "11111111"}) {
        reset();
        httpd_req_t request;
        request.query = std::string("after=7&channel=dev&version=1.0.1&sha256=") +
                        std::string(64, 'a') + "&downgrade=" + value;
        check(daik::ota_do(&request) == ESP_OK && ota_calls == 1 &&
                  ota_downgrade == (std::strcmp(value, "1") == 0),
              "actual OTA HTTP flag must grant downgrade only for exact literal 1");
    }
    reset();
    httpd_req_t missing;
    missing.query = std::string("after=7&channel=dev&version=1.0.1&sha256=") + std::string(64, 'a');
    check(daik::ota_do(&missing) == ESP_OK && ota_calls == 1 && !ota_downgrade,
          "missing downgrade flag must not inherit previous request permission");
}
uint32_t persisted_generation() {
    daik::ConfigBlob blob;
    check(daik::config_blob_deserialize(service.data(), service.size(), blob),
          "persisted service entry does not decode");
    return blob.diagnostics_generation;
}
// One actual /set_diagnostics transition from the stated generation with the given draw. Returns
// the generation the handler committed to RAM, the durable service entry and the live producer.
uint32_t transition(bool enabled, uint32_t draw, unsigned expected_draws) {
    saves = service_writes = link_writes = runtime_changes = 0;
    random_calls = runtime_generation_calls = 0;
    durable_started                         = false;
    random_value                            = draw;
    const auto response =
        invoke(daik::set_diagnostics, enabled ? R"({"enabled":true})" : R"({"enabled":false})");
    check(response.status == "200 OK" && saves == 1 && service_writes == 1,
          "diagnostics transition did not save exactly once");
    check(random_calls == expected_draws,
          "diagnostics transition drew esp_random() an unexpected number of times");
    check(current.diagnostics_enabled == enabled && runtime_generation_calls == 1,
          "diagnostics transition did not publish the requested consent");
    check(persisted_generation() == current.diagnostics_generation &&
              runtime_generation == current.diagnostics_generation,
          "durable, RAM and live producer generations disagree");
    return current.diagnostics_generation;
}
void diagnostics_generation() {
    // Default/migrated configuration: consent OFF at generation 0, as Config{} and pre-v19 load.
    const auto from_default = [] {
        reset();
        current.diagnostics_enabled    = false;
        current.diagnostics_generation = 0;
        service = daik::config_blob_serialize(daik::config_blob_from(current));
        service.reserve(16384);
        check(persisted_generation() == 0, "fixture must start from the default generation");
    };
    from_default();
    const uint32_t draw = 0x6d2b79f5U; // independent of the logic test's draw
    check(transition(true, draw, 1U) == draw,
          "first opt-in from generation 0 must persist the actual esp_random() draw");
    // Pausing and resuming keep the established generation without re-drawing or clearing data.
    check(transition(false, 0x0badf00dU, 0U) == draw,
          "pausing diagnostics must preserve the persisted generation");
    check(transition(true, 0U, 0U) == draw,
          "resuming diagnostics must preserve the persisted generation");
    saves = random_calls = runtime_generation_calls = 0;
    durable_started                                 = false;
    const auto unchanged = invoke(daik::set_diagnostics, R"({"enabled":true})");
    check(unchanged.status == "200 OK" && saves == 0 && random_calls == 0 &&
              runtime_generation_calls == 0 && persisted_generation() == draw,
          "an unchanged consent request must keep its generation without a draw");
    // A zero draw still leaves the default generation for a non-zero one.
    from_default();
    check(transition(true, 0U, 1U) == 1U, "a zero draw must still leave generation 0");
}
void board_draft_revision() {
    const auto& board = route("board");
    prepare(board);
    const auto bound = changed(board.valid, "boot_id", R"("0123456789abcdef")");
    const auto request =
        changed(bound.c_str(), "config_revision", std::to_string(current.runtime_revision).c_str());
    rejection(board, bound);
    rejection(board, changed(request.c_str(), "config_revision", "1.5"));
    rejection(board, changed(request.c_str(), "boot_id", R"("fedcba9876543210")"), "409 Conflict",
              false, "board_draft_stale");
    check(invoke(board.handler, request).status == "200 OK", "matching Board draft must save");
    saves = reboots = service_writes = link_writes = 0;
    durable_started                                = false;
    deny_after_boot_id                             = true;
    const auto config_reads_before                 = config_reads;
    try {
        rejection(board, request, "409 Conflict", false, "board_draft_stale");
    } catch (const std::bad_alloc&) {
        check(false, "stale Board draft refusal must not allocate");
    }
    deny_after_boot_id = false;
    check(config_reads == config_reads_before,
          "an already stale draft must not copy the configuration");

    prepare(board);
    const auto before = service;
    const auto sensor = changed(
        R"({"preset_id":"m5stack_atoms3_lite","env3_enabled":true,"env3_sda":2,"env3_scl":1})",
        "boot_id", R"("0123456789abcdef")");
    const auto sensor_request  = changed(sensor.c_str(), "config_revision",
                                         std::to_string(current.runtime_revision).c_str());
    detect_before_service_save = true;
    detected_rx                = 9;
    detected_tx                = 10;
    const auto refused         = invoke(board.handler, sensor_request);
    check(refused.status == "409 Conflict" &&
              refused.response.find("\"code\":\"board_draft_stale\"") != std::string::npos,
          "a draft that became stale during preflight must receive its specific rejection");
    check(
        env_probes == 1 && detection_writes == 1 && service_writes == 0 && link_writes == 0 &&
            reboots == 0 && service == before && current.rx_pin == 9 && current.tx_pin == 10,
        "detection at the save boundary must keep its link and reject a previously current draft");
}
void diagnostics_source() {
    reset();
    const auto send = [](Handler handler, const std::string& body) {
        saves = service_writes = link_writes = runtime_changes = 0;
        modbus_checkup_resets                                  = 0;
        durable_started                                        = false;
        return invoke(handler, body);
    };
    const auto persisted = [] {
        daik::ConfigBlob blob;
        check(daik::config_blob_deserialize(service.data(), service.size(), blob),
              "diagnostics source service blob must decode");
        check(blob.diagnostics_source == static_cast<uint8_t>(current.diagnostics_source) &&
                  blob.diagnostics_generation == current.diagnostics_generation,
              "diagnostics source durable and RAM state must agree");
        return blob;
    };

    check(send(daik::set_diagnostics, R"({"enabled":true,"source":"modbus"})").status == "200 OK" &&
              saves == 1 && service_writes == 1 &&
              current.diagnostics_source == daik::DiagnosticsSource::Modbus &&
              persisted().diagnostics_generation == 9 && runtime_changes == 0,
          "enabling or selecting modbus must persist source without advancing generation or "
          "clearing data");
    check(send(daik::set_diagnostics, R"({"source":"x10a"})").status == "200 OK" && saves == 1 &&
              current.diagnostics_source == daik::DiagnosticsSource::X10a &&
              persisted().diagnostics_generation == 9 && runtime_changes == 0,
          "source switch to x10a must omit enabled requirement and keep generation");
    check(send(daik::set_diagnostics, R"({"source":"x10a"})").status == "200 OK" && saves == 0 &&
              service_writes == 0 && persisted().diagnostics_generation == 9,
          "unchanged source switch must be a no-op");
    check(send(daik::set_diagnostics, R"({"source":"modbus"})").status == "200 OK" && saves == 1 &&
              current.diagnostics_source == daik::DiagnosticsSource::Modbus &&
              persisted().diagnostics_generation == 9 && runtime_changes == 0,
          "source switch back to modbus must keep generation and dual storage");
    check(send(daik::set_diagnostics, R"({"enabled":false})").status == "200 OK" && saves == 1 &&
              !current.diagnostics_enabled && persisted().diagnostics_generation == 9 &&
              runtime_changes > 0,
          "pausing diagnostics must preserve generation and pause producers");
    for (const char* bad :
         {R"({})", R"({"source":"bogus"})", R"({"enabled":"yes","source":"modbus"})"}) {
        check(send(daik::set_diagnostics, bad).status == "400 Bad Request" && saves == 0 &&
                  service_writes == 0 && !current.diagnostics_enabled &&
                  current.diagnostics_source == daik::DiagnosticsSource::Modbus &&
                  persisted().diagnostics_generation == 9,
              "invalid diagnostics payload must return 400 without mutating config");
    }
    check(send(daik::set_diagnostics, R"({"enabled":true,"source":"modbus"})").status == "200 OK" &&
              persisted().diagnostics_generation == 9,
          "re-enabling diagnostics with modbus source failed");
    check(send(daik::set_hp, R"({"mb_host":"new-hh.invalid"})").status == "200 OK" &&
              modbus_checkup_resets == 1,
          "changing HomeHub host must reset only modbus checkup state");
    check(send(daik::set_hp, R"({"mb_port":1502})").status == "200 OK" &&
              modbus_checkup_resets == 1,
          "changing HomeHub port must reset modbus checkup state");
    check(send(daik::set_hp, R"({"mb_unit_id":2})").status == "200 OK" &&
              modbus_checkup_resets == 1,
          "changing HomeHub unit id must reset modbus checkup state");
}
void gas_comparison() {
#ifdef HTTP_CONFIG_ORIGINAL_CONTROL
    fail("gas_comparison cannot run against original control");
#else
    reset();
    const auto initial_service = service;
    const auto initial_link    = fixture::link;
    const auto send            = [](Handler handler, const std::string& body) {
        saves = service_writes = link_writes = gas_writes = runtime_changes = 0;
        durable_started                                                     = false;
        return invoke(handler, body);
    };
    const auto persisted = [] {
        daik::GasComparisonBlob blob;
        check(daik::gas_comparison_blob_deserialize(gas.data(), gas.size(), blob),
              "gas comparison blob must decode");
        check(blob.elec_price_tenth_mill == current.elec_price_tenth_mill &&
                  blob.gas_price_tenth_mill == current.gas_price_tenth_mill &&
                  blob.tariff_currency == current.tariff_currency,
              "gas comparison durable and RAM state must agree");
        return blob;
    };

    // Valid save normalizes currency case, ignores legacy gas_efficiency_pct, and leaves cfg/link
    // intact.
    const auto first =
        send(daik::set_gas_comparison,
             R"({"elec_price":0.32,"gas_price":0.105,"currency":"chf","gas_efficiency_pct":50})");
    check(first.status == "200 OK" && saves == 1 && gas_writes == 1 && service_writes == 0 &&
              link_writes == 0 && service == initial_service && fixture::link == initial_link &&
              current.elec_price_tenth_mill == 3200 && current.gas_price_tenth_mill == 1050 &&
              current.tariff_currency == "CHF" && persisted().tariff_currency == "CHF" &&
              daik::GAS_EFFICIENCY_PCT == 88,
          "valid gas comparison save must persist standalone gas blob and keep cfg at v21");

    const auto same =
        send(daik::set_gas_comparison, R"({"elec_price":0.32,"gas_price":0.105,"currency":"CHF"})");
    check(same.status == "200 OK" && saves == 0 && gas_writes == 0 && service_writes == 0 &&
              same.response == R"({"ok":true,"saved":false,"reboot":false})",
          "omitted gas_efficiency_pct must compare identical and skip redundant NVS writes");

    for (const char* cur :
         {"EUR", "CHF", "GBP", "USD", "PLN", "CZK", "SEK", "NOK", "DKK", "UAH", "JPY", "CNY"}) {
        const std::string body =
            std::string(R"({"elec_price":0.30,"gas_price":0.10,"currency":")") + cur + "\"}";
        const auto ok = send(daik::set_gas_comparison, body);
        check(ok.status == "200 OK" && gas_writes == 1 && service_writes == 0 &&
                  current.tariff_currency == cur && persisted().tariff_currency == cur,
              "every curated currency must be accepted by /set_gas_comparison");
    }

    const auto before_gas = gas;
    for (const char* bad :
         {R"({"elec_price":0.32,"gas_price":0.105,"currency":"CAD"})",
          R"({"elec_price":0.32,"gas_price":0.105,"currency":"AUD"})",
          R"({"elec_price":0.32,"gas_price":0.105,"currency":"EU"})",
          R"({"elec_price":0.32,"gas_price":0,"currency":"EUR"})",
          R"({"elec_price":100.0,"gas_price":0.10,"currency":"EUR"})", R"({"currency":123})"}) {
        const auto rej = send(daik::set_gas_comparison, bad);
        check(rej.status == "400 Bad Request" && saves == 0 && gas_writes == 0 &&
                  service_writes == 0 && gas == before_gas && service == initial_service &&
                  current.tariff_currency == "CNY",
              "unsupported 3-letter currency or invalid tariff must reject 400 without mutating");
    }

    save_fault = 3;
    const auto fail_save =
        send(daik::set_gas_comparison, R"({"elec_price":0.31,"gas_price":0.11,"currency":"EUR"})");
    check(fail_save.status == "500 Internal Server Error" && gas == before_gas &&
              service == initial_service && current.elec_price_tenth_mill == 3000 &&
              current.tariff_currency == "CNY",
          "failed gas comparison NVS write must return 500 and leave RAM/durable intact");
    save_fault = 0;

    const auto cleared = send(daik::set_gas_comparison, R"({"clear":true})");
    check(cleared.status == "200 OK" && saves == 1 && gas_writes == 1 && service_writes == 0 &&
              service == initial_service && current.elec_price_tenth_mill == 0 &&
              current.gas_price_tenth_mill == 0 && persisted().elec_price_tenth_mill == 0 &&
              persisted().gas_price_tenth_mill == 0,
          "clear must zero both tariffs while keeping currency valid and cfg untouched");
#endif
}
void profile_layout_staging() {
    reset();
    verify_profile_layout_staging = true;
    durable_started               = false;
    check(invoke(daik::set_hp, R"({"rx":9,"tx":10})").status == "200 OK" &&
              profile_layout_preparations == 1 && profile_layout_commits == 1 &&
              post_write_allocations == 0,
          "X10A reconfiguration stages checkup profile layout before durable persistence");
    durable_started = false;
    save_fault      = 2;
    check(invoke(daik::set_hp, R"({"rx":10,"tx":9})").status == "500 Internal Server Error" &&
              profile_layout_preparations == 2 && profile_layout_commits == 1,
          "failed durable persistence skips runtime layout commit");
    durable_started = false;
    save_fault      = 0;
    check(invoke(daik::set_hp, R"({"mb_host":"staged-hh.invalid"})").status == "200 OK" &&
              profile_layout_preparations == 2 && profile_layout_commits == 1,
          "HomeHub reconfiguration does not touch X10A checkup layout");
}
void audit_regressions() {
    // 1. Empty / unknown-only POST /set_hp must return 200 OK without saving cfg/link or bumping
    //    runtime_revision (protects a preserved newer NVS schema after firmware downgrade).
    reset();
    const uint32_t rev_before = current.runtime_revision;
    for (const char* body : {"{}", R"({"unknown":123})"}) {
        saves = service_writes = link_writes = runtime_changes = 0;
        const auto res                                         = invoke(daik::set_hp, body);
        check(res.status == "200 OK" && res.response == "{\"ok\":true}",
              "empty /set_hp must return ok");
        check(saves == 0 && service_writes == 0 && link_writes == 0 && runtime_changes == 0 &&
                  current.runtime_revision == rev_before,
              "empty /set_hp must not write cfg/link or bump revision");
    }

    // 2. Repeated POST /set_wifi while a rollback trial is still pending (e.g. Ethernet boot)
    //    must preserve the last proven working backup instead of overwriting it with untested
    //    creds.
    reset();
    current.wifi_ssid            = "ExampleNet";
    current.wifi_pass            = "goodpass1";
    current.wifi_rollback_active = false;
    durable_started              = false;
    check(invoke(daik::set_wifi, R"({"ssid":"new-net","pass":"badpass11"})").status == "200 OK",
          "first wifi update must succeed");
    check(current.wifi_ssid == "new-net" && current.wifi_ssid_backup == "ExampleNet" &&
              current.wifi_pass_backup == "goodpass1" && current.wifi_rollback_active,
          "first wifi update must stash ExampleNet as backup");
    durable_started = false;
    check(invoke(daik::set_wifi, R"({"ssid":"test-wifi","pass":"badpass22"})").status == "200 OK",
          "second wifi update while pending must succeed");
    check(current.wifi_ssid == "test-wifi" && current.wifi_ssid_backup == "ExampleNet" &&
              current.wifi_pass_backup == "goodpass1" && current.wifi_rollback_active,
          "second wifi update must keep original ExampleNet backup intact");
    durable_started = false;
    check(invoke(daik::set_wifi, R"({"ssid":"ExampleNet","pass":"goodpass1"})").status == "200 OK",
          "reverting to backed-up wifi must succeed");
    check(current.wifi_ssid == "ExampleNet" && current.wifi_ssid_backup.empty() &&
              !current.wifi_rollback_active,
          "reverting to backed-up wifi must clear rollback state");

    // 3. Changing only rx via /set_hp must invalidate stale detected profile and fp_valid.
    reset();
    current.profile         = "altherma_erga_e_ehv_ehb_ehvz_e_ej_series_04_08kw";
    current.fp_valid        = true;
    current.fp_pages        = 0x1bff;
    current.fp_kw_tenths    = 80;
    current.fp_iu_kw_tenths = 80;
    current.fp_eeprom       = "01 50 29 63 07 02";
    check(invoke(daik::set_hp, R"({"rx":18})").status == "200 OK", "rx-only /set_hp must succeed");
    check(current.rx_pin == 18 && current.profile == "auto" && !current.fp_valid &&
              current.fp_pages == 0 && current.fp_kw_tenths == -1 && current.fp_eeprom.empty(),
          "rx-only pin change must clear stale detected profile and fingerprint");

    // 3b. Manual profile chosen after auto-detection must survive a subsequent rx-only change.
    reset();
    current.profile        = "altherma_erga_e_ehv_ehb_ehvz_e_ej_series_04_08kw";
    current.fp_valid       = true;
    current.profile_manual = false;
    current.fp_pages       = 0x1bff;
    current.fp_eeprom      = "01 50 29 63 07 02";
    check(invoke(daik::set_hp, R"({"profile":"altherma3_r_erga"})").status == "200 OK",
          "manual profile override after auto-detection must succeed");
    check(current.profile == "altherma3_r_erga" && current.fp_valid && current.profile_manual,
          "manual override must preserve same-pin fingerprint while marking profile manual");
    durable_started = false;
    check(invoke(daik::set_hp, R"({"rx":18})").status == "200 OK",
          "rx-only change after manual profile override must succeed");
    check(current.rx_pin == 18 && current.profile == "altherma3_r_erga" && !current.fp_valid &&
              current.profile_manual && current.fp_eeprom.empty(),
          "rx-only pin change must keep manual profile while clearing old unit fingerprint");

    // 4. MQTT preflight must withdraw retained online before pausing live MQTT transport, use the
    //    board-specific production client ID, hold the pause across the reboot delay on success,
    //    resume on exit, and fail closed on MAC error or unquiesced live transport.
    reset();
    mqtt_quiesce_after = 2;
    check(invoke(daik::set_mqtt, R"({"broker":"mqtts://new.invalid","user":"u","pass":"p"})")
                  .status == "200 OK",
          "valid MQTT preflight must succeed after live MQTT quiesces");
    check(mqtt_client_id == "daikin_altherma_esp32__board_020000000001",
          "MQTT preflight must authenticate with board-specific client id");
    check(mqtt_withdraws == 1 && mqtt_withdraw_before_pause && mqtt_pause_depth_at_reboot == 1,
          "MQTT broker switch must withdraw retained online before pause and hold pause through "
          "reboot");
    check(mqtt_pauses == 1 && mqtt_resumes == 1 && mqtt_pause_depth == 0 && mqtt_paused_on_init &&
              mqtt_quiesce_waits == 2,
          "MQTT preflight must pause live transport before probing and release lease cleanly");
    reset();
    mqtt_never_quiesces = true;
    check(invoke(daik::set_mqtt, R"({"broker":"mqtts://new.invalid","user":"u","pass":"p"})")
                  .status == "503 Service Unavailable",
          "unquiesced live MQTT transport must fail preflight closed with 503");
    check(mqtt_inits == 0 && saves == 0 && mqtt_pauses == 1 && mqtt_resumes == 1 &&
              mqtt_pause_depth == 0 && mqtt_quiesce_waits == 60,
          "unquiesced live MQTT must not initialize probe client and must release pause lease");
    reset();
    mqtt_offline_refused = mqtt_never_quiesces = true;
    const auto old_uri                         = current.mqtt_uri;
    const auto refused =
        invoke(daik::set_mqtt, R"({"broker":"mqtts://new.invalid","user":"u","pass":"p"})");
    check(refused.status == "503 Service Unavailable" &&
              refused.response.find("\"code\":\"mqtt_offline_refused\"") != std::string::npos &&
              refused.response.find("Old MQTT availability publish refused") != std::string::npos,
          "local refusal of the old broker's offline marker must reach the HTTP client");
    check(current.mqtt_uri == old_uri && saves == 0 && reboots == 0 && mqtt_inits == 0 &&
              mqtt_quiesce_waits == 60 && mqtt_resumes == 1 && mqtt_pause_depth == 0,
          "refused offline must leave the saved broker intact and release its bounded pause");
    reset();
    mqtt_mac_ok = false;
    check(invoke(daik::set_mqtt, R"({"broker":"mqtts://new.invalid","user":"u","pass":"p"})")
                  .status == "500 Internal Server Error",
          "missing board MAC must fail MQTT preflight closed");
    check(mqtt_pauses == 1 && mqtt_resumes == 1 && mqtt_pause_depth == 0,
          "missing board MAC failure must still release live MQTT pause lease");
    reset();
    mqtt_publish_quiesce_after = 3;
    check(invoke(daik::set_mqtt, R"({"broker":"mqtts://new.invalid","user":"u","pass":"p"})")
                  .status == "200 OK",
          "MQTT preflight must succeed once publish/connect cycle quiesces");
    check(mqtt_pauses == 1 && mqtt_resumes == 1 && mqtt_pause_depth == 0 && mqtt_paused_on_init &&
              mqtt_quiesce_waits == 3,
          "MQTT preflight must wait on publish/connect quiesce even if transport is paused");
    reset();
    mqtt_publish_never_quiesces = true;
    check(invoke(daik::set_mqtt, R"({"broker":"mqtts://new.invalid","user":"u","pass":"p"})")
                  .status == "503 Service Unavailable",
          "unquiesced MQTT publish/connect cycle must fail preflight closed with 503");
    check(mqtt_inits == 0 && saves == 0 && mqtt_pauses == 1 && mqtt_resumes == 1 &&
              mqtt_pause_depth == 0 && mqtt_quiesce_waits == 60,
          "unquiesced MQTT publish/connect cycle must not initialize probe client and must release "
          "lease");

    // 4b. TLS preflight must match the dynamic-buffer 56 KiB free / 24 KiB largest internal
    //     heap floor, canonicalize bare host:8883 to mqtts://, keep explicit mqtt://host:8883
    //     plaintext, and surface TLS certificate verification failures explicitly.
    reset();
    largest_block = 31744;
    free_internal = 69968;
    check(invoke(daik::set_mqtt, R"({"broker":"mqtts://new.invalid:8883","user":"u","pass":"p"})")
                  .status == "200 OK",
          "TLS preflight must succeed under realistic live-board internal heap headroom");
    check(mqtt_config.task.stack_size == 6144 &&
              mqtt_config.broker.verification.crt_bundle_attach == esp_crt_bundle_attach &&
              mqtt_init_uri == "mqtts://new.invalid:8883",
          "TLS preflight must pin sdk_mqtt stack size and attach the CA bundle");
    reset();
    largest_block = 31744;
    free_internal = 56u * 1024u - 1u;
    check(invoke(daik::set_mqtt, R"({"broker":"mqtts://new.invalid:8883","user":"u","pass":"p"})")
                  .status == "503 Service Unavailable",
          "TLS preflight must reject insufficient free internal heap without saving");
    check(mqtt_inits == 0 && saves == 0 && reboots == 0,
          "low free internal heap rejection must precede client init and persistence");
    reset();
    largest_block = 31744;
    free_internal = 65536;
    check(invoke(daik::set_mqtt, R"({"broker":"broker.invalid:8883","clear_creds":true})").status ==
              "200 OK",
          "bare host:8883 must default to TLS even without credentials");
    check(mqtt_init_uri == "mqtts://broker.invalid:8883" &&
              mqtt_config.broker.verification.crt_bundle_attach == esp_crt_bundle_attach &&
              current.mqtt_uri == "mqtts://broker.invalid:8883",
          "bare host:8883 must probe with CA bundle and persist canonical mqtts:// URI");
    reset();
    current.mqtt_uri = "mqtts://broker.invalid:8883";
    const auto resaved =
        invoke(daik::set_mqtt, R"({"broker":"broker.invalid:8883","base":"fixture-old-base"})");
    check(resaved.status == "200 OK" && resaved.response == R"({"ok":true,"reboot":false})" &&
              mqtt_inits == 0 && dns_calls == 0 && saves == 0,
          "resaving bare host:8883 when canonical mqtts://host:8883 is active must be unchanged");
    reset();
    check(invoke(daik::set_mqtt, R"({"broker":"broker.invalid:8883","user":"u","pass":"p"})")
                  .status == "200 OK",
          "bare host:8883 with credentials must be accepted as TLS");
    check(current.mqtt_uri == "mqtts://broker.invalid:8883" && current.mqtt_user == "u" &&
              current.mqtt_pass == "p",
          "bare host:8883 with credentials must persist canonical mqtts:// URI");
    reset();
    check(invoke(daik::set_mqtt, R"({"broker":"mqtt://broker.invalid:8883","user":"u","pass":"p"})")
                  .status == "400 Bad Request",
          "explicit mqtt://host:8883 must stay plaintext and refuse credentials");
    reset();
    mqtt_error      = true;
    mqtt_cert_error = true;
    const auto cert_fail =
        invoke(daik::set_mqtt, R"({"broker":"mqtts://broker.invalid:8883","user":"u","pass":"p"})");
    check(cert_fail.status == "400 Bad Request" &&
              cert_fail.response.find("TLS certificate verification failed") != std::string::npos &&
              saves == 0 && reboots == 0,
          "TLS certificate verification error must be reported explicitly without saving");

    // 5. /discover_homehub must distinguish clean miss (404) from mDNS / IPv4 resolution errors
    // (503).
    reset();
    mb_discover_result = daik::MbDiscoveryResult::Found;
    check(invoke(daik::discover_homehub_now, "{}").status == "200 OK",
          "manual HomeHub search returns 200 on Found");
    reset();
    mb_discover_result = daik::MbDiscoveryResult::NotFound;
    check(invoke(daik::discover_homehub_now, "{}").status == "404 Not Found",
          "manual HomeHub search returns 404 on clean NotFound");
    reset();
    for (const auto& [result, code] :
         {std::pair{daik::MbDiscoveryResult::Unresolved, "homehub_unresolved"},
          std::pair{daik::MbDiscoveryResult::ServiceError, "homehub_discovery_unavailable"},
          std::pair{daik::MbDiscoveryResult::Truncated, "homehub_search_incomplete"}}) {
        mb_discover_result = result;
        const auto reply   = invoke(daik::discover_homehub_now, "{}");
        check(reply.status == "503 Service Unavailable" &&
                  reply.response.find(std::string("\"code\":\"") + code + "\"") !=
                      std::string::npos,
              "manual HomeHub search must identify each incomplete search with its stable code");
    }
}
} // namespace test

int main(int argc, char** argv) {
    using namespace fixture;
    if (argc == 2 && std::strcmp(argv[1], "profile_layout_staging") == 0) {
        oracle = "profile_layout_staging";
        test::profile_layout_staging();
        std::printf("PASS profile_layout_staging assertions=%u\n", checks);
        return 0;
    }
    struct Case {
        const char* name;
        void (*run)();
    };
    const Case cases[] = {{"wrong_types", test::wrong_types},
                          {"integer_fields", test::integer_fields},
                          {"valid_setters", test::valid_setters},
                          {"bounds_and_modes", test::bounds_and_modes},
                          {"unchanged", test::unchanged},
                          {"persistence_failure", test::persistence_failure},
                          {"request_scratch", test::request_scratch},
                          {"ingress", test::ingress},
                          {"missing_and_disabled", test::missing_and_disabled},
                          {"special_chars", test::special_chars},
                          {"preflight_failures", test::preflight_failures},
                          {"hp_revisions", test::hp_revisions},
                          {"factory_reset_reboot", test::factory_reset_reboot},
                          {"local_pin_reconcile", test::local_pin_reconcile},
                          {"query_flags", test::query_flags},
                          {"diagnostics_generation", test::diagnostics_generation},
                          {"board_draft_revision", test::board_draft_revision},
                          {"diagnostics_source", test::diagnostics_source},
                          {"gas_comparison", test::gas_comparison},
                          {"audit_regressions", test::audit_regressions}};
    unsigned   ran     = 0;
    for (const auto& candidate : cases) {
        if (argc > 1 && std::strcmp(argv[1], candidate.name) != 0) continue;
        oracle = candidate.name;
        candidate.run();
        ++ran;
        std::printf("PASS %s\n", candidate.name);
    }
    check(ran != 0, "fixture case was not selected");
    std::printf("PASS total=%u assertions=%u\n", ran, checks);
    return 0;
}
