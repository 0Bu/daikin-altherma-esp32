// Complete production MQTT TU. SDK, scheduler, and unrelated service boundaries are host adapters.
#include "sdk.hpp"
#include "cJSON.h"
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <set>
#include <string>
namespace cleanup_witness {
bool early_ack = false;
int  enqueue(FakeMqtt*, const char*, const char*, int, int, int, bool);
} // namespace cleanup_witness
namespace cpp_witness {
// Arm only around a production preparation call. Long topics force each owned string to allocate.
int fail_after = -1, attempted = 0;
} // namespace cpp_witness
namespace json_witness {
int   parses = 0, deletes = 0, allocations = 0, frees = 0, live = 0;
bool  fail_next  = false;
int   fail_after = -1;
void* allocate(size_t size) {
    if (fail_next) {
        fail_next = false;
        return nullptr;
    }
    if (fail_after == 0) {
        fail_after = -1;
        return nullptr;
    }
    if (fail_after > 0) --fail_after;
    if (void* pointer = std::malloc(size)) {
        ++allocations;
        ++live;
        return pointer;
    }
    return nullptr;
}
void release(void* pointer) {
    if (pointer) {
        ++frees;
        --live;
        std::free(pointer);
    }
}
static cJSON* parse(const char* bytes, size_t length, const char** end, cJSON_bool terminate) {
    ++parses;
    return cJSON_ParseWithLengthOpts(bytes, length, end, terminate);
}
static void destroy(cJSON* root) {
    if (root) ++deletes;
    cJSON_Delete(root);
}
} // namespace json_witness
#define cJSON_ParseWithLengthOpts json_witness::parse
#define cJSON_Delete json_witness::destroy
#define esp_mqtt_client_enqueue cleanup_witness::enqueue
#ifndef MQTT_PRODUCTION_SOURCE
#error MQTT_PRODUCTION_SOURCE must identify the complete current production TU
#endif
#include MQTT_PRODUCTION_SOURCE
#undef esp_mqtt_client_enqueue

namespace cleanup_witness {
int enqueue(FakeMqtt* client, const char* topic, const char* bytes, int length, int qos,
            int retained, bool store) {
    const int id = esp_mqtt_client_enqueue(client, topic, bytes, length, qos, retained, store);
    if (early_ack && id >= 0) {
        esp_mqtt_event_t event{};
        event.msg_id = id;
        daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_PUBLISHED, &event);
    }
    return id;
}
} // namespace cleanup_witness

void* operator new(size_t size) {
    const bool staged_failure = cpp_witness::fail_after == 0;
    if (cpp_witness::fail_after >= 0) ++cpp_witness::attempted;
    if (cpp_witness::fail_after > 0) --cpp_witness::fail_after;
    if (staged_failure || sdk::fail_next_new || (sdk::fail_locked_new && sdk::locks > 0)) {
        cpp_witness::fail_after = -1;
        sdk::fail_locked_new = false;
        sdk::fail_next_new   = false;
        ++sdk::failed_news;
        sdk::allocation_fail_lock_depth = sdk::locks;
        throw std::bad_alloc();
    }
    if (void* pointer = std::malloc(size ? size : 1)) return pointer;
    throw std::bad_alloc();
}
void  operator delete(void* p) noexcept { std::free(p); }
void  operator delete(void* p, size_t) noexcept { std::free(p); }
void* operator new[](size_t size) { return ::operator new(size); }
void  operator delete[](void* p) noexcept { std::free(p); }
void  operator delete[](void* p, size_t) noexcept { std::free(p); }

namespace adapter {
daik::Config cfg;
int          config_locks = 0, skipped_logs = 0, retirement_logs = 0;
int64_t                                                            clock_shift_s = 0;
char         last_skip[256]{};
daik::HpStats               hp;
daik::WifiInfo              wifi{};
daik::ModbusStatus          modbus;
bool                           modbus_enabled = false, modbus_live = false;
bool                           ota_active        = false;
uint32_t                       modbus_generation = 0, x10a_generation = 0;
std::vector<daik::CachedValue> modbus_values;
daik::Env3Status               env;
void (*on_config)()                            = nullptr;
std::string                    x10a_payload;
daik::logic::CheckupCyclingEvidence                                cycling;
daik::logic::CheckupCyclingEvidence                                modbus_cycling;
daik::logic::ModbusCompStartsSnapshot                              modbus_comp_starts{};
daik::CheckupStopContextReport                                     stop_context;
daik::logic::heater_context::Totals                                heater_totals[2];
daik::logic::HeaterContextPayloadFields                            heater_last_snapshot;
daik::HeaterContextStatus                                          heater_meta;
daik::logic::WorkingFigureReport                                   working_figure_x10a;
daik::logic::WorkingFigureReport                                   working_figure_modbus;
unsigned                    heater_snapshot_calls = 0, heater_expire_calls = 0;
bool                        heater_expire_retires = false, heater_snapshot_before_expire = false;
bool                        heater_task_oom_once = false;
bool                        stop_task_oom_once   = false;
unsigned                    stop_snapshot_calls  = 0;
daik::CrashInfo             boot, live_crash;
daik::EthInfo               ethernet;
daik::NetLink               link            = daik::NetLink::None;
uint32_t                    wifi_reconnects = 0, poll_skips = 0;
std::array<uint32_t, static_cast<size_t>(daik::StackWatch::COUNT)> stack_minima = [] {
    std::array<uint32_t, static_cast<size_t>(daik::StackWatch::COUNT)> minima{};
    minima.fill(4096);
    return minima;
}();
} // namespace adapter
namespace retirement_witness {
daik::MqttRetirementRecord    durable;
daik::MqttRetirementStoreLoad result     = daik::MqttRetirementStoreLoad::Missing;
int                           load_calls = 0, save_calls = 0, save_failures = 0;
int                           expected_ack_count = 0, observed_ack_count = 0;
bool                          write_through_failure = false, reject_new_after_save = false;
bool                          save_before_retirement = false;
} // namespace retirement_witness
namespace daik {
MqttRetirementStoreLoad mqtt_retirement_store_load(MqttRetirementRecord& out) noexcept {
    ++retirement_witness::load_calls;
    if (retirement_witness::result == MqttRetirementStoreLoad::Ready)
        out = retirement_witness::durable;
    return retirement_witness::result;
}
bool mqtt_retirement_store_save(const MqttRetirementRecord& record) noexcept {
    ++retirement_witness::save_calls;
    retirement_witness::save_before_retirement |=
        retirement_witness::observed_ack_count < retirement_witness::expected_ack_count;
    const bool accepted = retirement_witness::save_failures == 0;
    if (!accepted) --retirement_witness::save_failures;
    if (accepted || retirement_witness::write_through_failure) {
        retirement_witness::durable = record;
        retirement_witness::result  = MqttRetirementStoreLoad::Ready;
    }
    if (accepted && retirement_witness::reject_new_after_save) {
        retirement_witness::reject_new_after_save = false;
        sdk::fail_next_new                        = true;
    }
    return accepted;
}
Config config() {
    if (void (*hook)() = adapter::on_config) {
        adapter::on_config = nullptr;
        hook();
    }
    return adapter::cfg;
}
std::string config_profile() { return adapter::cfg.profile; }
Protocol    config_x10a_protocol() { return adapter::cfg.proto; }
namespace detail {
void          config_lock() { ++adapter::config_locks; }
void          config_unlock() { --adapter::config_locks; }
const Config& config_ref_locked() { return adapter::cfg; }
} // namespace detail
bool ota_download_active() { return adapter::ota_active; }
void diag_printf(const char* format, ...) {
    // Production contract: diag_printf is bounded/no-throw and does not allocate.
    char    line[512];
    va_list args;
    va_start(args, format);
    std::vsnprintf(line, sizeof(line), format, args);
    va_end(args);
    if (std::strstr(line, "publish skipped")) {
        ++adapter::skipped_logs;
        std::snprintf(adapter::last_skip, sizeof(adapter::last_skip), "%.*s",
                      static_cast<int>(sizeof(adapter::last_skip) - 1), line);
    }
    if (std::strstr(line, "retirement metadata")) ++adapter::retirement_logs;
}
void stack_watch_sample(StackWatch slot) noexcept {
    if (slot == StackWatch::Mqtt) ++sdk::samples;
    if (slot == StackWatch::SdkMqtt) ++sdk::sdk_task_samples;
}
uint32_t stack_watch_min_free_bytes(StackWatch slot) noexcept {
    return adapter::stack_minima[static_cast<size_t>(slot)];
}
size_t            heap_largest_internal_block() { return 40000; }
uint8_t           heap_guard_restarts() { return 0; }
HpStats           hp_stats() { return adapter::hp; }
HpMqttSourceState hp_mqtt_source_state() {
    const bool recent = mqtt_x10a_available(adapter::hp.connected, adapter::hp.last_ok_s);
    return {adapter::hp.connected && recent, recent};
}
uint32_t        hp_cache_generation() { return adapter::x10a_generation; }
uint32_t        hp_skipped_cycles() { return adapter::poll_skips; }
HpX10aJsonProbe hp_values_x10a_json_probe(const char*, uint64_t) {
    if (!hp_mqtt_source_state().connected || adapter::x10a_payload.empty()) return {};
    return {true, adapter::x10a_payload.size(), adapter::x10a_generation + 1,
            adapter::x10a_generation};
}
HpX10aJsonCopyResult hp_values_x10a_json_copy(std::string& out, size_t, uint64_t, uint32_t,
                                              const char*, uint64_t) {
    if (!hp_mqtt_source_state().connected || adapter::x10a_payload.empty())
        return HpX10aJsonCopyResult::SourceMismatch;
    out = adapter::x10a_payload;
    return HpX10aJsonCopyResult::Ok;
}
bool          mb_target_enabled() noexcept { return adapter::modbus_enabled; }
ModbusStatus  mb_status() { return adapter::modbus; }
logic::ModbusCompStartsSnapshot mb_comp_starts_snapshot() noexcept {
    return adapter::modbus_comp_starts;
}
ModbusProfile mb_active_profile() { return adapter::modbus.profile; }
size_t       mb_values_capacity() { return adapter::modbus_values.size(); }
size_t       mb_values_snapshot(CachedValue* out, size_t capacity, bool& live) {
    live               = adapter::modbus_live;
    const size_t count = std::min(capacity, adapter::modbus_values.size());
    for (size_t i = 0; i < count; ++i) out[i] = adapter::modbus_values[i];
    return count;
}
bool                  mb_values_live() { return adapter::modbus_live; }
uint32_t              mb_cache_generation() { return adapter::modbus_generation; }
Env3Status            env3_status() {
    return adapter::env;
}
void                  history_record_circulation() {}
void                  history_circulation_reset() {}
void                  checkup_dhw_reset() {}
logic::CheckupCyclingEvidence checkup_cycling_evidence(DiagnosticsSource source) {
    return source == DiagnosticsSource::Modbus ? adapter::modbus_cycling : adapter::cycling;
}
CheckupStopContextReport checkup_stop_context_report() {
    ++adapter::stop_snapshot_calls;
    if (adapter::stop_task_oom_once) {
        adapter::stop_task_oom_once = false;
        sdk::fail_next_new          = true;
    }
    return adapter::stop_context;
}
void checkup_heater_context_expire() {
    ++adapter::heater_expire_calls;
    if (adapter::heater_expire_retires) adapter::heater_meta.confirmed = false;
}
void heater_context_payload(logic::HeaterContextPayloadFields& out) {
    ++adapter::heater_snapshot_calls;
    adapter::heater_snapshot_before_expire |=
        adapter::heater_snapshot_calls > adapter::heater_expire_calls;
    logic::heater_context_payload_project(out, adapter::heater_totals, adapter::heater_meta);
    adapter::heater_last_snapshot = out;
}
void checkup_limit_deficit_expire() {}
void limit_deficit_payload(logic::LimitDeficitPayloadFields& out) { out = {}; }
CheckupHydronicReport      checkup_hydronic_report() { return {}; }
logic::WorkingFigureReport checkup_working_figure_status(const Config&, DiagnosticsSource source) {
    return source == DiagnosticsSource::Modbus ? adapter::working_figure_modbus
                                               : adapter::working_figure_x10a;
}
CrashInfo             diag_crash_info() { return adapter::boot; }
CrashInfo             diag_crash_info_live() { return adapter::live_crash; }
WifiInfo              wifi_info() { return adapter::wifi; }
uint32_t              wifi_reconnect_count() { return adapter::wifi_reconnects; }
EthInfo               net_eth_info() { return adapter::ethernet; }
NetLink               net_kind() { return adapter::link; }
void                  time_now(int64_t& unix_s, int32_t& ms) {
    unix_s = 1700000000 + sdk::ticks / 1000 + adapter::clock_shift_s;
    ms     = sdk::ticks % 1000;
}
} // namespace daik

struct StopTask {};
int  checks = 0;
void require(bool condition, const char* assertion) {
    ++checks;
    if (!condition) {
        std::fprintf(stderr, "ASSERTION %s FAILED\n", assertion);
        std::exit(2);
    }
}
void feed(const char* topic, const char* payload, bool retained = false) {
    esp_mqtt_event_t e{};
    e.topic          = const_cast<char*>(topic);
    e.topic_len      = static_cast<int>(std::strlen(topic));
    e.data           = const_cast<char*>(payload);
    e.data_len       = static_cast<int>(std::strlen(payload));
    e.total_data_len = e.data_len;
    e.retain         = retained;
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DATA, &e);
}
void initial_config(const char* base = nullptr) {
    adapter::cfg.mqtt_uri = "mqtt://host-witness";
    if (base)
        adapter::cfg.mqtt_base = base;
    else
        adapter::cfg.mqtt_base.assign(80, 'm'); // ordinary Config copy must allocate
    adapter::cfg.profile                        = "auto";
    adapter::cfg.diagnostics_enabled            = true;
    adapter::cfg.circulation_name               = "DHW circulation";
    adapter::cfg.circulation_topic              = "circulation";
    adapter::cfg.circulation_power_path         = "power";
    adapter::cfg.circulation_time_path          = "time";
    adapter::cfg.circulation_max_age_s          = 600;
    adapter::cfg.circulation_confirm_s          = 1;
    daik::mqtt_ha_start();
    require(sdk::task_fn != nullptr, "MQTT_TASK_CREATED");
}
void check_cycle(TickType_t delay) {
    require(delay == 1000, "MQTT_NORMAL_ONE_SECOND_DELAY");
    require(daik::mqtt_publish_network_quiesced(), "MQTT_ACTIVITY_RELEASED_AT_DELAY");
    require(sdk::locks == 0 && !sdk::mutex.held, "MQTT_MUTEX_RELEASED_AT_DELAY");
    require(sdk::takes == sdk::gives, "MQTT_LOCK_OWNERSHIP_BALANCED");
    require(adapter::config_locks == 0, "CONFIG_LOCK_OWNERSHIP_BALANCED");
}
void startup_failure_recovery() {
    initial_config();
    sdk::start_failures = 2;
    sdk::on_delay       = [](TickType_t delay) {
        require(delay == 1000 && sdk::locks == 0 && !sdk::mutex.held && sdk::takes == sdk::gives &&
                          adapter::config_locks == 0,
                      "START_FAILURE_WAIT_RELEASES_LOCKS_AND_DELAYS_NORMALLY");
        require(sdk::destroy_calls == 0, "START_FAILURE_PRESERVES_REUSABLE_CLIENT");
        require(sdk::start_calls <= sdk::delays + 1, "START_FAILURE_RETRY_IS_RATE_BOUNDED");
        if (sdk::delays == 1)
            require(sdk::start_calls == 1, "INITIAL_START_FAILURE_DELAYS_FIRST_RETRY");
        if (sdk::delays == 3)
            require(sdk::start_calls == 2, "START_FAILURE_BACKOFF_RETAINS_WAIT_CYCLE");
        if (sdk::delays == 4) {
            check_cycle(delay);
            require(sdk::start_calls == 3 && daik::s_client_running.load() &&
                              daik::mqtt_status().connected,
                          "START_FAILURE_RECOVERS_WITHOUT_REBOOT");
            require(daik::s_circulation_status.subscribed,
                    "START_FAILURE_RECOVERY_SERVICES_INBOUND_WITHOUT_X10A");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {
    } catch (const std::runtime_error&) {
        require(false, "START_FAILURE_KEEPS_PUBLISH_TASK_ALIVE");
    }
}

void startup_preserves_concurrent_pause() {
    adapter::cfg.mqtt_uri = "mqtt://host-witness";
    adapter::on_config    = []() {
        adapter::ota_active = true;
        daik::mqtt_transport_withdraw_online_on_pause();
        daik::mqtt_transport_pause_for_network_heap();
    };
    daik::mqtt_ha_start();
    require(sdk::task_fn != nullptr, "MQTT_TASK_CREATED");
    require(daik::transport_pause_requested() &&
                (daik::s_transport_pause_state.load() & daik::TRANSPORT_PAUSE_WITHDRAW_ARMED) != 0,
            "STARTUP_PRESERVES_CONCURRENT_PAUSE_LEASE");
    sdk::on_delay = [](TickType_t delay) {
        require(delay == 1000 && sdk::locks == 0 && !sdk::mutex.held && sdk::takes == sdk::gives &&
                    adapter::config_locks == 0,
                "STARTUP_DEFERRED_WAIT_RELEASES_LOCKS");
        if (sdk::delays == 1) {
            require(sdk::start_calls == 0 && !daik::s_client_running.load() &&
                        daik::s_transport_paused.load(),
                    "STARTUP_DEFERS_CLIENT_START_WHILE_TLS_ACTIVE");
            require(daik::mqtt_publish_network_quiesced() &&
                        daik::mqtt_transport_network_quiesced(),
                    "STARTUP_DEFERRED_TRANSPORT_ACKNOWLEDGES_QUIESCE");
            daik::mqtt_transport_resume_after_network_heap();
            adapter::ota_active = false;
        } else if (sdk::delays == 2) {
            check_cycle(delay);
            require(sdk::start_calls == 1 && daik::s_client_running.load() &&
                        !daik::s_transport_paused.load() && daik::mqtt_status().connected,
                    "STARTUP_DEFERRED_TRANSPORT_RESUMES_AFTER_TLS_WINDOW");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}

void event_registration_failure() {
    adapter::cfg.mqtt_uri    = "mqtt://host-witness";
    sdk::registration_result = ESP_FAIL;
    daik::mqtt_ha_start();
    require(!sdk::task_fn && !daik::s_client && sdk::start_calls == 0,
            "REGISTRATION_FAILURE_CANNOT_START_UNOBSERVED_CLIENT");
    require(sdk::destroy_calls == 1 && sdk::locks == 0,
            "REGISTRATION_FAILURE_RELEASES_INITIALIZED_CLIENT");
    require(daik::mqtt_status().error == "event registration failed",
            "REGISTRATION_FAILURE_REPORTS_ITS_ACTUAL_CAUSE");
}

void circulation_oom_recovery() {
    initial_config();
    feed("circulation", R"({"power":50,"time":1700000100})");
    sdk::ticks += 1000;
    feed("circulation", R"({"power":50,"time":1700000101})");
    feed("circulation", R"({"power":"invalid","time":1700000101})");
    sdk::on_delay = [](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 1) {
            require(daik::s_circulation_status.has_value &&
                        daik::s_circulation_status.has_source_time &&
                        daik::s_circulation_status.power_w == 50 &&
                        daik::s_circulation_status.source_unix_s == 1700000101 &&
                        daik::s_circulation_status.error.size() > 32,
                    "CIRCULATION_ALLOCATING_SNAPSHOT_SEEDED");
            require(daik::s_circulation_status.state == daik::CirculationPowerState::On &&
                        daik::s_circulation_tracker.confirmed == daik::CirculationPowerState::On,
                    "CIRCULATION_CONFIRMED_ON_BASELINE_SEEDED");
            feed("circulation", R"({"power":99,"time":1700000102})");
            sdk::fail_locked_new = true;
        } else if (sdk::delays == 2) {
            require(sdk::failed_news == 1 && sdk::allocation_fail_lock_depth == 1,
                    "REAL_CPP_ALLOCATION_FAILED_UNDER_STATUS_LOCK");
            require(daik::mqtt_skip_stats().skipped == 1, "OOM_COUNTED_ONCE");
            require(daik::s_circulation_status.has_value &&
                        daik::s_circulation_status.has_source_time &&
                        daik::s_circulation_status.power_w == 50 &&
                        daik::s_circulation_status.source_unix_s == 1700000101 &&
                        daik::s_circulation_status.messages == 3 &&
                        daik::s_circulation_status.errors == 1,
                    "OOM_PRESERVES_LAST_GOOD_CIRCULATION_STATE");
            require(daik::s_circulation_status.state == daik::CirculationPowerState::On &&
                        daik::s_circulation_tracker.confirmed == daik::CirculationPowerState::On,
                    "OOM_PRESERVES_CIRCULATION_CONFIRMED_STATE_AND_TRACKER");
            require(!daik::s_circulation_source_time.allows(1700000100),
                    "OOM_PRESERVES_CIRCULATION_TIME_WATERMARK");
            feed("circulation", R"({"power":55,"time":1700000103})");
        } else if (sdk::delays == 3) {
            require(daik::s_circulation_status.power_w == 55 &&
                        daik::s_circulation_status.source_unix_s == 1700000103 &&
                        daik::s_circulation_status.messages == 4 &&
                        daik::s_circulation_status.error.empty(),
                    "CIRCULATION_RECOVERS_ON_NEXT_SUCCESSFUL_ITERATION");
            require(daik::mqtt_skip_stats().skipped == 1 && sdk::resets >= 3 && sdk::samples == 3,
                    "RECOVERY_RETAINS_COUNT_AND_FEEDS_WATCHDOG");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}
void failure_episodes() {
    initial_config();
    feed("circulation", R"({"power":20,"time":1700000100})");
    feed("circulation", R"({"power":"invalid","time":1700000100})");
    sdk::on_delay = [](TickType_t delay) {
        check_cycle(delay);
        switch (sdk::delays) {
        case 1:
            require(daik::s_circulation_status.has_value &&
                        daik::s_circulation_status.error.size() > 32,
                    "EPISODE_ALLOCATING_LAST_GOOD_STATE_SEEDED");
            feed("circulation", R"({"power":90,"time":1700000101})");
            sdk::fail_locked_new = true;
            break;
        case 2:
            require(sdk::failed_news == 1 && daik::mqtt_skip_stats().skipped == 1 &&
                        adapter::skipped_logs == 1,
                    "FIRST_FAILURE_COUNTS_AND_LOGS_EPISODE");
            require(daik::s_circulation_status.power_w == 20 &&
                        daik::s_circulation_status.source_unix_s == 1700000100,
                    "FIRST_FAILURE_PRESERVES_LAST_GOOD_STATE");
            feed("circulation", R"({"power":91,"time":1700000102})");
            sdk::fail_locked_new = true;
            break;
        case 3:
            require(sdk::failed_news == 2 && daik::mqtt_skip_stats().skipped == 2,
                    "CONSECUTIVE_FAILURES_COUNT_EACH_SKIPPED_CYCLE");
            require(adapter::skipped_logs == 1, "CONSECUTIVE_FAILURES_LOG_ONCE_PER_EPISODE");
            require(daik::s_circulation_status.power_w == 20 &&
                        daik::s_circulation_status.source_unix_s == 1700000100,
                    "CONSECUTIVE_FAILURES_PRESERVE_LAST_GOOD_STATE");
            feed("circulation", R"({"power":21,"time":1700000103})");
            break;
        case 4:
            require(daik::s_circulation_status.power_w == 21 &&
                        daik::s_circulation_status.source_unix_s == 1700000103,
                    "SUCCESSFUL_ITERATION_RECOVERS_AND_REARMS_EPISODE");
            feed("circulation", R"({"power":"invalid","time":1700000104})");
            feed("circulation", R"({"power":92,"time":1700000104})");
            sdk::fail_next_new = true;
            break;
        case 5:
            require(sdk::failed_news == 3 && daik::mqtt_skip_stats().skipped == 3 &&
                        adapter::skipped_logs == 2,
                    "NEW_FAILURE_EPISODE_LOGS_AGAIN_AFTER_RECOVERY");
            require(daik::s_circulation_status.power_w == 21 &&
                        daik::s_circulation_status.source_unix_s == 1700000103,
                    "NEW_FAILURE_EPISODE_PRESERVES_LAST_GOOD_STATE");
            feed("circulation", R"({"power":22,"time":1700000105})");
            break;
        case 6:
            require(daik::s_circulation_status.power_w == 22 &&
                        daik::s_circulation_status.source_unix_s == 1700000105 &&
                        daik::s_circulation_status.error.empty(),
                    "SECOND_EPISODE_RECOVERS_ON_SUCCESSFUL_ITERATION");
            require(daik::mqtt_skip_stats().skipped == 3 && adapter::skipped_logs == 2 &&
                        sdk::samples == 6,
                    "EPISODES_RETAIN_ALL_COUNTS_AND_SAMPLE_EVERY_ITERATION");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}
void reconfigure_config_oom() {
    initial_config();
    feed("circulation", R"({"power":50,"time":1700000100})");
    sdk::on_delay = [](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 1) {
            require(daik::circulation_source_status(adapter::cfg).has_value,
                    "CIRCULATION_BASELINE_PRESENT");
            daik::mqtt_circulation_reconfigure(true);
            require(!daik::circulation_source_status(adapter::cfg).has_value,
                    "RECONFIGURATION_WITHDRAWS_BEFORE_NEXT_TASK_ITERATION");
            sdk::fail_next_new = true;
        } else if (sdk::delays == 2) {
            require(sdk::failed_news == 1 && sdk::allocation_fail_lock_depth == 0,
                    "REAL_CPP_CONFIG_ALLOCATION_FAILED");
            require(daik::mqtt_skip_stats().skipped == 1 &&
                        std::strstr(adapter::last_skip, "config"),
                    "CONFIG_OOM_COUNTED_AND_REPORTED");
            require(!daik::circulation_source_status(adapter::cfg).has_value,
                    "CONFIG_OOM_DOES_NOT_REPUBLISH_WITHDRAWN_SOURCE_STATE");
            require(!daik::s_circulation_source_time.allows(1700000099),
                    "CONFIG_OOM_PRESERVES_CIRCULATION_TIME_WATERMARK");
            feed("room", R"({"temperature":21,"time":1700000102,"enabled":true})");
            feed("circulation", R"({"power":55,"time":1700000102})");
        } else if (sdk::delays == 3) {
            require(daik::circulation_source_status(adapter::cfg).power_w == 55 &&
                        daik::circulation_source_status(adapter::cfg).source_unix_s == 1700000102,
                    "CIRCULATION_RECONFIGURATION_RECOVERS_ON_SUCCESS");
            require(daik::mqtt_skip_stats().skipped == 1, "RECOVERY_DOES_NOT_INVENT_NEW_OOM");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}
void circulation_probe_postsubscribe_oom() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string synthetic_topic = "mem02-public-probe/" + std::string(120, 'p');
    {
        daik::Lock lk(daik::s_mtx);
        daik::s_circulation_probe.config.topic          = synthetic_topic;
        daik::s_circulation_probe.config.power_path     = "power";
        daik::s_circulation_probe.config.timestamp_path = "time";
        daik::s_circulation_probe.config.max_age_s      = 600;
        daik::s_circulation_probe.config.on_tenths_w    = 100;
        daik::s_circulation_probe.config.off_tenths_w   = 50;
        daik::s_circulation_probe.config.confirm_s      = 1;
        daik::s_circulation_probe.generation            = 42;
        daik::s_circulation_probe.active                = true;
        daik::s_circulation_probe.subscribed            = false;
    }
    std::string fresh_owner;
    daik::s_circulation_probe_subscribed_topic.swap(fresh_owner);
    daik::s_circulation_probe_task_generation = 0;
    require(daik::s_circulation_probe_subscribed_topic.empty() &&
                daik::s_circulation_probe_subscribed_topic.capacity() < synthetic_topic.size(),
            "CIRCULATION_PROBE_NO_PRIOR_OWNER_CAPACITY");
    const int before_subscribes     = sdk::subscribe_calls;
    sdk::reject_new_after_subscribe = true;
    bool threw                      = false;
    try {
        daik::service_circulation_probe_subscription(adapter::cfg);
    } catch (const std::bad_alloc&) {
        threw = true;
    }
    const bool allocation_refusal_still_armed = sdk::fail_next_new;
    sdk::fail_next_new                        = false;
    require(sdk::subscribe_calls == before_subscribes + 1 &&
                std::strcmp(sdk::last_subscribed_topic, synthetic_topic.c_str()) == 0,
            "CIRCULATION_PROBE_SUBSCRIBE_SUCCEEDED_FOR_EXACT_CANDIDATE");
    // Check the owner first: restoring the allocating assignment must fail this ownership oracle,
    // after the SDK side effect, without an uncaught exception or a compile failure.
    require(daik::s_circulation_probe_subscribed_topic == synthetic_topic &&
                daik::s_circulation_probe_task_generation == 42,
            "CIRCULATION_PROBE_SUBSCRIPTION_CLEANUP_OWNERSHIP");
    require(!threw && sdk::failed_news == 0 && allocation_refusal_still_armed,
            "CIRCULATION_PROBE_POSTSUBSCRIBE_COMMIT_DOES_NOT_ALLOCATE");
    require(daik::s_circulation_probe.subscribed && daik::s_circulation_probe.active,
            "CIRCULATION_PROBE_SUBSCRIBE_STATUS_RECORDED");
    require(sdk::locks == 0 && !sdk::mutex.held && sdk::takes == sdk::gives,
            "CIRCULATION_PROBE_POSTSUBSCRIBE_LOCKS_RELEASED");
    daik::s_circulation_probe.active = false;
    const int before_unsubscribes    = sdk::unsubscribe_calls;
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(sdk::unsubscribe_calls == before_unsubscribes + 1 &&
                std::strcmp(sdk::last_unsubscribed_topic, synthetic_topic.c_str()) == 0,
            "CIRCULATION_PROBE_INACTIVE_CLEANUP_UNSUBSCRIBES_EXACT_CANDIDATE_ONCE");
    require(daik::s_circulation_probe_subscribed_topic.empty() &&
                daik::s_circulation_probe_task_generation == 0,
            "CIRCULATION_PROBE_INACTIVE_CLEANUP_RELEASES_OWNERSHIP");
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(sdk::unsubscribe_calls == before_unsubscribes + 1,
            "CIRCULATION_PROBE_CLEANUP_DOES_NOT_REPEAT_UNSUBSCRIBE");
    require(sdk::locks == 0 && !sdk::mutex.held && sdk::takes == sdk::gives,
            "CIRCULATION_PROBE_CLEANUP_LOCKS_RELEASED");
}
void circulation_saved_postsubscribe_oom() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string topic        = "mem01-public-saved-circulation/" + std::string(100, 'c');
    adapter::cfg.circulation_topic = topic;
    std::string fresh_owner;
    daik::s_circulation_subscribed_topic.swap(fresh_owner);
    require(daik::s_circulation_subscribed_topic.capacity() < topic.size(),
            "SAVED_CIRCULATION_NO_PRIOR_OWNER_CAPACITY");
    const uint32_t epoch            = daik::s_circulation_requested_epoch.load();
    sdk::reject_new_after_subscribe = true;
    bool threw                      = false;
    try {
        daik::service_circulation_subscription(adapter::cfg, epoch);
    } catch (const std::bad_alloc&) {
        threw = true;
    }
    const bool refusal_still_armed = sdk::fail_next_new;
    sdk::fail_next_new             = false;
    require(sdk::subscribe_calls == 1 &&
                std::strcmp(sdk::last_subscribed_topic, topic.c_str()) == 0,
            "SAVED_CIRCULATION_SDK_ACCEPTED_EXACT_TOPIC");
    require(daik::s_circulation_subscribed_topic == topic,
            "SAVED_CIRCULATION_SUBSCRIPTION_CLEANUP_OWNERSHIP");
    require(!threw && sdk::failed_news == 0 && refusal_still_armed,
            "SAVED_CIRCULATION_POSTSUBSCRIBE_COMMIT_DOES_NOT_ALLOCATE");
    require(daik::s_circulation_status.subscribed, "SAVED_CIRCULATION_SUBSCRIBE_STATUS_RECORDED");
    require(sdk::locks == 0 && !sdk::mutex.held && sdk::takes == sdk::gives,
            "SAVED_CIRCULATION_POSTSUBSCRIBE_LOCKS_RELEASED");
    adapter::cfg.circulation_topic.clear();
    daik::mqtt_circulation_reconfigure(true);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::unsubscribe_calls == 1 &&
                std::strcmp(sdk::last_unsubscribed_topic, topic.c_str()) == 0,
            "SAVED_CIRCULATION_DISABLED_CLEANUP_UNSUBSCRIBES_EXACT_TOPIC_ONCE");
    require(daik::s_circulation_subscribed_topic.empty() && !daik::s_circulation_status.subscribed,
            "SAVED_CIRCULATION_DISABLED_CLEANUP_RELEASES_OWNERSHIP");
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::unsubscribe_calls == 1, "SAVED_CIRCULATION_CLEANUP_DOES_NOT_REPEAT_UNSUBSCRIBE");
}
void subscription_locks_released() {
    require(sdk::locks == 0 && !sdk::mutex.held && sdk::takes == sdk::gives &&
                adapter::config_locks == 0,
            "SAVED_SUBSCRIPTION_LOCK_OWNERSHIP_BALANCED");
}
void clean_broker_reconnect() {
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DISCONNECTED, nullptr);
    // Model a clean session: the broker has lost its subscriptions, while production cleanup
    // owners still identify the previously accepted topics on this same client handle.
    for (auto& topic : sdk::live_topics) topic.fill('\0');
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
}
void circulation_saved_reconnect_oom() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string topic        = "mem01-public-reconnect-circulation/" + std::string(80, 'c');
    adapter::cfg.circulation_topic = topic;
    const uint32_t epoch           = daik::s_circulation_requested_epoch.load();
    daik::service_circulation_subscription(adapter::cfg, epoch);
    require(daik::s_circulation_subscribed_topic == topic && sdk::topic_live(topic.c_str()) &&
                daik::s_circulation_status.subscribed && !daik::s_circulation_subscription_retry,
            "CIRCULATION_RECONNECT_OOM_ACCEPTED_UNCHANGED_OWNER_BASELINE");
    clean_broker_reconnect();
    const int before        = sdk::subscribe_calls;
    cpp_witness::attempted  = 0;
    cpp_witness::fail_after = 0; // prepared_owner, after the reconnect force is consumed
    bool threw              = false;
    try {
        daik::service_circulation_subscription(adapter::cfg, epoch);
    } catch (const std::bad_alloc&) {
        threw = true;
    }
    cpp_witness::fail_after = -1;
    require(threw && cpp_witness::attempted == 1 && sdk::failed_news == 1 &&
                sdk::allocation_fail_lock_depth == 0,
            "CIRCULATION_RECONNECT_OWNER_PREPARATION_REAL_BAD_ALLOC");
    require(sdk::subscribe_calls == before && !sdk::topic_live(topic.c_str()) &&
                daik::s_circulation_subscribed_topic == topic &&
                !daik::s_circulation_status.subscribed && !daik::s_circulation_reconfigure,
            "CIRCULATION_RECONNECT_OOM_RETAINS_OWNER_WITHOUT_BROKER_EFFECT");
    const bool retry_pending = daik::s_circulation_subscription_retry;
    subscription_locks_released();
    daik::service_circulation_subscription(adapter::cfg, epoch);
    require(sdk::subscribe_calls == before + 1 && sdk::topic_live(topic.c_str()) &&
                daik::s_circulation_subscribed_topic == topic &&
                daik::s_circulation_status.subscribed,
            "CIRCULATION_RECONNECT_OOM_NEXT_CYCLE_RESUBSCRIBES_TOPIC");
    require(retry_pending && !daik::s_circulation_subscription_retry,
            "CIRCULATION_RECONNECT_RETRY_SURVIVES_OOM_AND_CLEARS_AFTER_ACCEPTANCE");
    feed(topic.c_str(), R"({"power":58,"time":1700000100})");
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.has_value && daik::s_circulation_status.power_w == 58 &&
                daik::s_circulation_status.source_unix_s == 1700000100,
            "CIRCULATION_RECONNECT_ACCEPTED_SUBSCRIPTION_RECEIVES_CURRENT_WIRE_VALUE");
    subscription_locks_released();
}
void circulation_saved_epoch_change() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string topic        = "mem01-public-epoch-circulation/" + std::string(90, 'e');
    adapter::cfg.circulation_topic = topic;
    const uint32_t epoch           = daik::s_circulation_requested_epoch.load();
    sdk::on_subscribe              = [](const char*, int id) {
        require(id >= 0, "CIRCULATION_EPOCH_CONTROL_ACCEPTED_BY_SDK");
        daik::mqtt_circulation_reconfigure(true);
    };
    daik::service_circulation_subscription(adapter::cfg, epoch);
    sdk::on_subscribe = {};
    require(daik::s_circulation_requested_epoch.load() != epoch && sdk::topic_live(topic.c_str()),
            "CIRCULATION_EPOCH_CHANGED_AFTER_SDK_SIDE_EFFECT");
    require(daik::s_circulation_subscribed_topic == topic,
            "CIRCULATION_EPOCH_CHANGE_RETAINS_ACCEPTED_CLEANUP_OWNER");
    require(!daik::s_circulation_status.subscribed,
            "CIRCULATION_OLD_EPOCH_DOES_NOT_CLAIM_CURRENT_SUBSCRIPTION");
    subscription_locks_released();
    adapter::cfg.circulation_topic.clear();
    daik::mqtt_circulation_reconfigure(true);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::unsubscribe_count(topic.c_str()) == 1 && !sdk::topic_live(topic.c_str()),
            "CIRCULATION_EPOCH_CHANGE_LATER_CLEANUP_UNSUBSCRIBES_ONCE");
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::unsubscribe_count(topic.c_str()) == 1,
            "CIRCULATION_EPOCH_CHANGE_CLEANUP_DOES_NOT_REPEAT");
    subscription_locks_released();
}
void circulation_saved_retry() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string topic        = "mem01-public-retry-circulation/" + std::string(80, 'r');
    adapter::cfg.circulation_topic = topic;
    sdk::subscribe_failures[0]     = true;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(!sdk::topic_live(topic.c_str()) && daik::s_circulation_subscribed_topic.empty() &&
                !daik::s_circulation_status.subscribed,
            "CIRCULATION_FAILED_NEW_TOPIC_HAS_NO_OWNER_OR_FALSE_STATUS");
    subscription_locks_released();
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::subscribe_calls == 2 && sdk::topic_live(topic.c_str()) &&
                daik::s_circulation_subscribed_topic == topic &&
                daik::s_circulation_status.subscribed,
            "CIRCULATION_FAILED_NEW_SUBSCRIPTION_RECOVERS_ON_RETRY");
    daik::mqtt_circulation_reconfigure(true);
    sdk::subscribe_failures[sdk::subscribe_calls] = true;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::topic_live(topic.c_str()) && daik::s_circulation_subscribed_topic == topic,
            "CIRCULATION_FAILED_RESUBSCRIBE_RETAINS_LIVE_PRIOR_OWNER");
    require(!daik::s_circulation_status.subscribed,
            "CIRCULATION_FAILED_RESUBSCRIBE_DOES_NOT_CLAIM_SUCCESS");
    feed(topic.c_str(), R"({"power":57,"time":1700000100})");
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.has_value && daik::s_circulation_status.power_w == 57 &&
                daik::s_circulation_status.source_unix_s == 1700000100,
            "CIRCULATION_STILL_LIVE_SUBSCRIPTION_CAN_UPDATE_AFTER_FAILED_RESUBSCRIBE");
    subscription_locks_released();
    const int before_retry = sdk::subscribe_calls;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::subscribe_calls == before_retry + 1 && daik::s_circulation_status.subscribed,
            "CIRCULATION_PRIOR_OWNER_EQUALITY_DOES_NOT_BYPASS_RETRY");
    require(daik::s_circulation_status.has_value && daik::s_circulation_status.power_w == 57 &&
                daik::s_circulation_status.source_unix_s == 1700000100,
            "CIRCULATION_SUBSCRIBE_RETRY_PRESERVES_ACCEPTED_SOURCE_EVIDENCE");
    adapter::cfg.circulation_topic.clear();
    daik::mqtt_circulation_reconfigure(true);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::unsubscribe_count(topic.c_str()) == 1 && !sdk::topic_live(topic.c_str()),
            "CIRCULATION_RETRY_FINAL_CLEANUP_UNSUBSCRIBES_ONCE");
    subscription_locks_released();
}
void circulation_saved_replacement_failure() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string old_topic    = "mem01-public-replaced-circulation/" + std::string(70, 'o');
    const std::string new_topic    = "mem01-public-replacement-circulation/" + std::string(70, 'n');
    adapter::cfg.circulation_topic = old_topic;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    adapter::cfg.circulation_topic = new_topic;
    daik::mqtt_circulation_reconfigure(true);
    sdk::subscribe_failures[sdk::subscribe_calls] = true;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::unsubscribe_count(old_topic.c_str()) == 1 && !sdk::topic_live(old_topic.c_str()) &&
                !sdk::topic_live(new_topic.c_str()) &&
                daik::s_circulation_subscribed_topic.empty() &&
                !daik::s_circulation_status.subscribed,
            "CIRCULATION_FAILED_REPLACEMENT_RETIRES_OLD_OWNER_ONCE");
    subscription_locks_released();
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::topic_live(new_topic.c_str()) && daik::s_circulation_status.subscribed &&
                daik::s_circulation_subscribed_topic == new_topic &&
                sdk::unsubscribe_count(old_topic.c_str()) == 1,
            "CIRCULATION_REPLACEMENT_RETRY_DOES_NOT_UNSUBSCRIBE_RETIRED_OWNER_AGAIN");
    adapter::cfg.circulation_topic.clear();
    daik::mqtt_circulation_reconfigure(true);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::unsubscribe_count(new_topic.c_str()) == 1 &&
                sdk::unsubscribe_count(old_topic.c_str()) == 1,
            "CIRCULATION_REPLACEMENT_FINAL_CLEANUP_IS_EXACT");
    subscription_locks_released();
}
void circulation_unsubscribe_rejection(bool replacement) {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string old_topic    = "mem01-public-circulation-retire/" + std::string(60, 'o');
    const std::string new_topic    = "mem01-public-circulation-next/" + std::string(60, 'n');
    adapter::cfg.circulation_topic = old_topic;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    adapter::cfg.circulation_topic = replacement ? new_topic : "";
    daik::mqtt_circulation_reconfigure(true);
    const int before_subscribe                        = sdk::subscribe_calls;
    sdk::unsubscribe_failures[sdk::unsubscribe_calls] = true;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(daik::s_circulation_subscribed_topic == old_topic &&
                sdk::topic_live(old_topic.c_str()) && !daik::s_circulation_status.subscribed &&
                sdk::accepted_unsubscribe_count(old_topic.c_str()) == 0,
            "CIRCULATION_REJECTED_UNSUBSCRIBE_RETAINS_EXACT_LIVE_OWNER");
    require(sdk::subscribe_calls == before_subscribe,
            "CIRCULATION_REJECTED_RETIRE_STARTS_NO_NEW_SUBSCRIPTION");
    subscription_locks_released();
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::unsubscribe_count(old_topic.c_str()) == 2 &&
                sdk::accepted_unsubscribe_count(old_topic.c_str()) == 1 &&
                !sdk::topic_live(old_topic.c_str()),
            "CIRCULATION_REJECTED_RETIRE_RECOVERS_WITH_ONE_ACCEPTED_UNSUBSCRIBE");
    if (replacement) {
        require(daik::s_circulation_subscribed_topic == new_topic &&
                    sdk::topic_live(new_topic.c_str()) && daik::s_circulation_status.subscribed,
                "CIRCULATION_REPLACEMENT_STARTS_ONLY_AFTER_RETIRED_OWNER_RELEASED");
        adapter::cfg.circulation_topic.clear();
        daik::mqtt_circulation_reconfigure(true);
        daik::service_circulation_subscription(adapter::cfg,
                                               daik::s_circulation_requested_epoch.load());
        require(sdk::accepted_unsubscribe_count(new_topic.c_str()) == 1,
                "CIRCULATION_UNSUBSCRIBE_RETRY_NEW_OWNER_CLEANUP_EXACT");
    }
    require(daik::s_circulation_subscribed_topic.empty() &&
                sdk::accepted_unsubscribe_count(old_topic.c_str()) == 1,
            "CIRCULATION_UNSUBSCRIBE_RETRY_LEAVES_NO_STALE_OWNER");
    subscription_locks_released();
}
void circulation_probe_unsubscribe_rejection(bool diagnostics_disabled) {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string topic = "mem01-public-probe-retire/" + std::string(60, 'p');
    sdk::retain_topic(topic.c_str());
    daik::s_circulation_probe_subscribed_topic = topic;
    daik::s_circulation_probe.active           = false;
    if (diagnostics_disabled) adapter::cfg.diagnostics_enabled = false;
    sdk::unsubscribe_failures[sdk::unsubscribe_calls] = true;
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(daik::s_circulation_probe_subscribed_topic == topic && sdk::topic_live(topic.c_str()) &&
                sdk::accepted_unsubscribe_count(topic.c_str()) == 0,
            "PROBE_REJECTED_UNSUBSCRIBE_RETAINS_EXACT_LIVE_OWNER");
    subscription_locks_released();
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(daik::s_circulation_probe_subscribed_topic.empty() && !sdk::topic_live(topic.c_str()) &&
                sdk::unsubscribe_count(topic.c_str()) == 2 &&
                sdk::accepted_unsubscribe_count(topic.c_str()) == 1,
            "PROBE_REJECTED_RETIRE_RECOVERS_WITH_ONE_ACCEPTED_UNSUBSCRIBE");
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(sdk::unsubscribe_count(topic.c_str()) == 2,
            "PROBE_REJECTED_RETIRE_DOES_NOT_REPEAT_ACCEPTED_CLEANUP");
    subscription_locks_released();
}
void shared_subscription_owners() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string topic        = "mem01-public-shared-source/" + std::string(60, 's');
    adapter::cfg.circulation_topic = topic;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    daik::s_circulation_probe_subscribed_topic = topic;
    daik::s_circulation_probe.active           = false;
    adapter::cfg.circulation_topic.clear();
    daik::mqtt_circulation_reconfigure(true);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(daik::s_circulation_subscribed_topic.empty() &&
                daik::s_circulation_probe_subscribed_topic == topic &&
                sdk::topic_live(topic.c_str()) && sdk::unsubscribe_count(topic.c_str()) == 0,
            "CIRCULATION_RETIRE_PRESERVES_SHARED_PROBE_OWNER");
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(daik::s_circulation_probe_subscribed_topic.empty() && !sdk::topic_live(topic.c_str()) &&
                sdk::unsubscribe_count(topic.c_str()) == 1,
            "FINAL_SHARED_OWNER_RELEASE_UNSUBSCRIBES_EXACT_TOPIC_ONCE");
    subscription_locks_released();
}
void prepare_active_probe(const std::string& topic, uint32_t generation) {
    daik::Lock lk(daik::s_mtx);
    daik::s_circulation_probe.config.topic          = topic;
    daik::s_circulation_probe.config.power_path     = "power";
    daik::s_circulation_probe.config.timestamp_path = "time";
    daik::s_circulation_probe.config.max_age_s      = 600;
    daik::s_circulation_probe.config.on_tenths_w    = 100;
    daik::s_circulation_probe.config.off_tenths_w   = 50;
    daik::s_circulation_probe.config.confirm_s      = 1;
    daik::s_circulation_probe.generation            = generation;
    daik::s_circulation_probe.active                = true;
    daik::s_circulation_probe.subscribed            = false;
}
void probe_active_replacement(bool reject_retire) {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string old_topic = "mem01-public-old-active-probe/" + std::string(60, 'o');
    const std::string new_topic = "mem01-public-new-active-probe/" + std::string(60, 'n');
    prepare_active_probe(old_topic, 41);
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(daik::s_circulation_probe_subscribed_topic == old_topic &&
                sdk::topic_live(old_topic.c_str()),
            "PROBE_ACTIVE_REPLACEMENT_PRIOR_OWNER_SEEDED");
    // The next HTTP test can start before mqtt_task has observed the inactive old probe.
    prepare_active_probe(new_topic, 42);
    const int before_subscribe = sdk::subscribe_calls;
    if (reject_retire) sdk::unsubscribe_failures[sdk::unsubscribe_calls] = true;
    const auto before_new_subscribe = [&](const char* topic, int) {
        if (std::strcmp(topic, new_topic.c_str()) == 0)
            require(!sdk::topic_live(old_topic.c_str()),
                    "PROBE_ACTIVE_REPLACEMENT_RETIRES_OLD_OWNER_BEFORE_NEW_SUBSCRIBE");
    };
    if (!reject_retire) sdk::on_subscribe = before_new_subscribe;
    daik::service_circulation_probe_subscription(adapter::cfg);
    if (reject_retire) {
        require(daik::s_circulation_probe_subscribed_topic == old_topic &&
                    sdk::topic_live(old_topic.c_str()) &&
                    sdk::subscribe_calls == before_subscribe &&
                    !daik::s_circulation_probe.subscribed,
                "PROBE_ACTIVE_REJECTED_RETIRE_RETAINS_OWNER_AND_DEFERS_NEW_EFFECT");
        subscription_locks_released();
        sdk::on_subscribe = before_new_subscribe;
        daik::service_circulation_probe_subscription(adapter::cfg);
    }
    sdk::on_subscribe = {};
    require(daik::s_circulation_probe_subscribed_topic == new_topic &&
                sdk::topic_live(new_topic.c_str()) && !sdk::topic_live(old_topic.c_str()) &&
                sdk::accepted_unsubscribe_count(old_topic.c_str()) == 1 &&
                daik::s_circulation_probe.subscribed,
            "PROBE_ACTIVE_REPLACEMENT_COMMITS_ONLY_NEW_CLEANUP_OWNER");
    subscription_locks_released();
    daik::s_circulation_probe.active = false;
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(sdk::accepted_unsubscribe_count(new_topic.c_str()) == 1 &&
                sdk::accepted_unsubscribe_count(old_topic.c_str()) == 1 &&
                daik::s_circulation_probe_subscribed_topic.empty(),
            "PROBE_ACTIVE_REPLACEMENT_FINAL_CLEANUP_EXACT");
    subscription_locks_released();
}
void probe_saved_config_without_owner() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string topic        = "mem01-public-unaccepted-saved-probe/" + std::string(60, 'p');
    adapter::cfg.circulation_topic = topic;
    sdk::subscribe_failures[0]     = true;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(daik::s_circulation_subscribed_topic.empty() && !sdk::topic_live(topic.c_str()),
            "PROBE_SAVED_TOPIC_CONFIGURATION_HAS_NO_ACCEPTED_OWNER");
    prepare_active_probe(topic, 42);
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(daik::s_circulation_probe_subscribed_topic == topic && sdk::topic_live(topic.c_str()) &&
                daik::s_circulation_probe.subscribed,
            "PROBE_ACCEPTED_SAVED_CONFIG_TOPIC_RETAINS_OWN_CLEANUP_IDENTITY");
    daik::s_circulation_probe.active = false;
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(!sdk::topic_live(topic.c_str()) &&
                sdk::accepted_unsubscribe_count(topic.c_str()) == 1 &&
                daik::s_circulation_probe_subscribed_topic.empty(),
            "PROBE_CONFIGURED_BUT_UNOWNED_SAVED_TOPIC_IS_CLEANED_EXACTLY_ONCE");
    subscription_locks_released();
}
void probe_active_shared_prior_owner() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    const std::string old_topic = "mem01-public-shared-old-probe/" + std::string(60, 's');
    const std::string new_topic = "mem01-public-unshared-new-probe/" + std::string(60, 'n');
    adapter::cfg.circulation_topic = old_topic;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    daik::s_circulation_probe_subscribed_topic = old_topic;
    daik::s_circulation_probe_task_generation  = 41;
    prepare_active_probe(new_topic, 42);
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(daik::s_circulation_probe_subscribed_topic == new_topic &&
                sdk::topic_live(old_topic.c_str()) && sdk::topic_live(new_topic.c_str()) &&
                sdk::unsubscribe_count(old_topic.c_str()) == 0,
            "PROBE_ACTIVE_REPLACEMENT_PRESERVES_OTHER_ACTUAL_PRIOR_OWNER");
    daik::s_circulation_probe.active = false;
    daik::service_circulation_probe_subscription(adapter::cfg);
    adapter::cfg.circulation_topic.clear();
    daik::mqtt_circulation_reconfigure(false);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::accepted_unsubscribe_count(old_topic.c_str()) == 1 &&
                sdk::accepted_unsubscribe_count(new_topic.c_str()) == 1,
            "PROBE_ACTIVE_SHARED_REPLACEMENT_FINAL_CLEANUP_EXACT");
    subscription_locks_released();
}
daik::CirculationMqttFrame json_frame(const std::string& payload) {
    daik::CirculationMqttFrame frame{};
    require(payload.size() <= daik::CIRCULATION_PAYLOAD_MAX, "JSON_FIXTURE_FITS_PRODUCTION_FRAME");
    std::strcpy(frame.topic, "source");
    std::memcpy(frame.payload, payload.data(), payload.size());
    frame.payload_len     = payload.size();
    frame.received_unix_s = 1700000100;
    return frame;
}
void json_circulation(const std::string& payload, bool accepted,
                      const char* expected_error = nullptr) {
    const auto frame = json_frame(payload);
    const auto circ = daik::decode_circulation_frame(frame, "power", "time");
    require(circ.valid == accepted, "REAL_CJSON_CIRCULATION_EXPECTED_ACCEPTANCE");
    if (expected_error)
        require(circ.error && std::strstr(circ.error, expected_error),
                "REAL_CJSON_CIRCULATION_EXPECTED_REJECTION_REASON");
    require(json_witness::live == 0 && json_witness::allocations == json_witness::frees,
            "REAL_CJSON_CIRCULATION_OWNERSHIP_BALANCED");
}
void real_json_consumers() {
    const std::string valid = R"({"temperature":20,"power":50,"time":1700000100,"enabled":true})";
    json_circulation(valid, true);
    json_circulation(valid + " \t\r\n", true);
    json_circulation(valid + "junk", false, "trailing");
    json_circulation(valid + "{}", false, "trailing");
    json_circulation(valid + std::string("\0", 1) + "junk", false, "not valid");
    const std::string with_extra     = valid.substr(0, valid.size() - 1) + ",\"extra\":\"";
    const int         before_strings = json_witness::parses;
    json_circulation(with_extra + "a" + std::string(1, '\0') + "b\"}", false, "not valid");
    json_circulation(with_extra + R"(a\u0000b"})", false, "not valid");
    json_circulation(with_extra + "a\nb\"}", false, "not valid");
    require(json_witness::parses == before_strings,
            "UNREPRESENTABLE_STRINGS_REJECTED_BEFORE_REAL_CJSON_PARSE");
    for (const std::string_view escape : {"uZZZZ", "uZ000", "u0Z00", "u00Z0", "u000Z"}) {
        json_circulation(with_extra + "a\\" + std::string(escape) + "b\"}", false, "not valid");
        json_circulation(valid.substr(0, valid.size() - 1) + ",\"a\\" + std::string(escape) +
                             "b\":1}",
                         false, "not valid");
    }
    require(json_witness::parses == before_strings,
            "MALFORMED_UNICODE_REJECTED_BEFORE_REAL_CJSON_PARSE");
    json_circulation(with_extra + R"(a\u000"})", false, "not valid");
    json_circulation(with_extra + R"(a\\u0000b\n\t"})", true);
    json_circulation(with_extra + R"(a\u0041\u00Af"})", true);
    json_circulation(
        R"({"temperature":20,"power":50,"time":1700000100,"enabled":true,"literal":"{[\\\" ]}"})",
        true);
    const std::string suffix = ",\"extra\":";
    const std::string prefix = valid.substr(0, valid.size() - 1) + suffix;
    json_circulation(prefix + std::string(daik::JSON_MAX_DEPTH - 1, '[') + "0" +
                         std::string(daik::JSON_MAX_DEPTH - 1, ']') + "}",
                     true);
    const int parses = json_witness::parses;
    json_circulation(prefix + std::string(daik::JSON_MAX_DEPTH, '[') + "0" +
                         std::string(daik::JSON_MAX_DEPTH, ']') + "}",
                     false, "depth");
    require(json_witness::parses == parses, "EXCESS_DEPTH_REJECTED_BEFORE_REAL_CJSON_PARSE");
    json_circulation(R"({"temperature":20,"power":50,"time":1700000100,"enabled":true,)", false,
                     "not valid");
    json_circulation(R"({"temperature":"20","power":"50","time":1700000100})", false,
                     "not numeric");
    json_circulation(R"({"temperature":null,"power":false,"time":1700000100})", false,
                     "not numeric");
    json_circulation(R"({"time":1700000100})", false, "missing");
    json_circulation(R"({"temperature":20,"power":50,"time":"wrong type"})", false,
                     "Timestamp path");
    json_circulation("null", false, "missing");
    json_circulation("[]", false, "missing");
    const auto frame = json_frame(valid);
    for (int allowed : {1, 3, 5}) {
        json_witness::fail_after = allowed;
        const auto partial_circ  = daik::decode_circulation_frame(frame, "power", "time");
        require(!partial_circ.valid && json_witness::fail_after == -1,
                "REAL_CJSON_CIRCULATION_PARTIAL_TREE_ALLOC_FAILURE_FAILS_CLOSED");
        require(json_witness::live == 0 && json_witness::allocations == json_witness::frees,
                "REAL_CJSON_CIRCULATION_PARTIAL_TREE_ALLOC_FAILURE_RELEASED");
    }
    json_witness::fail_next = true;
    const auto circ         = daik::decode_circulation_frame(frame, "power", "time");
    require(!circ.valid && circ.error && std::strstr(circ.error, "not valid"),
            "REAL_CJSON_CIRCULATION_ALLOC_FAILURE_FAILS_CLOSED");
    require(!json_witness::fail_next && json_witness::live == 0,
            "REAL_CJSON_CIRCULATION_ALLOC_FAILURE_RELEASED");
    json_circulation(valid, true);
    require(json_witness::parses == 20, "CIRCULATION_DECODER_USED_REAL_CJSON");
    require(json_witness::live == 0 && json_witness::allocations == json_witness::frees,
            "REAL_CJSON_ALL_ALLOCATIONS_RELEASED");
}
void sdk_event_stack_owner() {
    initial_config();
    for (const int event : {MQTT_EVENT_BEFORE_CONNECT, MQTT_EVENT_CONNECTED, MQTT_EVENT_DATA}) {
        const int before = sdk::sdk_task_samples;
        daik::on_mqtt(nullptr, nullptr, event, nullptr);
        require(sdk::sdk_task_samples > before, "SDK_OWNER_EVENT_RECORDS_OWN_STACK");
    }
    const int before = sdk::sdk_task_samples;
    for (const int event :
         {MQTT_EVENT_ERROR, MQTT_EVENT_DISCONNECTED, MQTT_EVENT_PUBLISHED, MQTT_EVENT_DELETED}) {
        daik::on_mqtt(nullptr, nullptr, event, nullptr);
        require(sdk::sdk_task_samples == before, "CALLER_EVENT_DOES_NOT_MISFILE_SDK_STACK");
    }
    require(sdk::samples == 0, "SDK_EVENT_DOES_NOT_MISFILE_PUBLISHER_STACK");
}

cJSON* parse_wire(const sdk::PublishTrace& wire) {
    require(wire.length > 0 && static_cast<size_t>(wire.length) == std::strlen(wire.payload.data()),
            "OUTGOING_WIRE_HAS_EXACT_BOUNDED_PAYLOAD_LENGTH");
    const char* end = nullptr;
    cJSON* root = cJSON_ParseWithLengthOpts(wire.payload.data(), static_cast<size_t>(wire.length),
                                            &end, false);
    require(root && cJSON_IsObject(root) && end == wire.payload.data() + wire.length,
            "OUTGOING_WIRE_IS_COMPLETE_REAL_CJSON_OBJECT");
    return root;
}
void wire_number(cJSON* object, const char* key, double expected, const char* oracle) {
    const cJSON* item = cJSON_GetObjectItemCaseSensitive(object, key);
    require(cJSON_IsNumber(item) && item->valuedouble == expected, oracle);
}
void wire_text(cJSON* object, const char* key, const char* expected, const char* oracle) {
    const cJSON* item = cJSON_GetObjectItemCaseSensitive(object, key);
    require(cJSON_IsString(item) && std::strcmp(item->valuestring, expected) == 0, oracle);
}
void heater_setup() {
    using namespace daik::logic;
    for (auto& c : adapter::heater_totals) c = {};
    adapter::heater_meta = {};
    auto& m              = adapter::heater_meta;
    m.epoch              = 73;
    m.capabilities =
        heater_context::ALL ^ heater_context::mask(heater_context::Category::ColdOutdoor);
    m.supported_heaters = 3;
    m.confirmed = m.dated = true;
    m.restore_pending     = false;
    m.persistence_pending = true;
    m.flags               = heater_cohort::Partial | heater_cohort::Loss;
    m.dropped             = 3;
    for (unsigned h = 0; h < 2; ++h) {
        auto& c             = adapter::heater_totals[h];
        m.observed_hours[h] = uint8_t(h + 1);
        c.readable_us       = (h ? 20 : 10) * 1000000u;
        c.on_us             = (h ? 7 : 3) * 1000000u;
        c.off_us            = c.readable_us - c.on_us;
        c.samples = c.readable_samples = h ? 5 : 4;
        c.on_samples                   = h ? 3 : 2;
        c.unknown_context_us           = c.on_us;
        c.union_us                     = (h ? 5 : 3) * 1000000u;
        c.unclassified_us              = c.on_us - c.union_us;
        const auto emergency           = size_t(heater_context::Category::Emergency),
                   silent              = size_t(heater_context::Category::Silent);
        c.positive_us[emergency]       = (h ? 5 : 1) * 1000000u;
        c.evaluable_on_us[emergency] = c.evaluable_on_us[silent] = c.on_us;
        c.evaluable_on_samples[emergency] = c.evaluable_on_samples[silent] = c.on_samples;
        c.positive_samples[emergency]                                      = 1;
        if (!h) {
            c.positive_us[silent]      = 2000000;
            c.positive_samples[silent] = 1;
        }
        // Deliberately retained old counters: a withdrawn capability must hide them on the wire.
        const auto cold     = size_t(heater_context::Category::ColdOutdoor);
        c.positive_us[cold] = c.evaluable_on_us[cold] = c.on_us;
        c.positive_samples[cold] = c.evaluable_on_samples[cold] = c.on_samples;
    }
}
void heater_null(cJSON* doc, const char* name, const char* oracle) {
    require(cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(doc, name)), oracle);
}
int heater_pair() {
    const auto snapshots = adapter::heater_snapshot_calls, expires = adapter::heater_expire_calls;
    const int  first    = sdk::publish_calls;
    const bool activity = daik::mqtt_publish_network_quiesced();
    daik::publish_heater_context();
    require(adapter::heater_snapshot_calls == snapshots + 1 &&
                adapter::heater_expire_calls == expires + 1 &&
                !adapter::heater_snapshot_before_expire,
            "HEATER_ONE_ATOMIC_PAIR_SNAPSHOT_AFTER_EXPIRY");
    require(sdk::publish_calls == first + 2, "HEATER_EXACT_TWO_INDEPENDENT_MESSAGES");
    for (unsigned h = 0; h < 2; ++h) {
        const auto& trace = sdk::published[size_t(first) + h];
        require(trace.topic.data() == daik::s_base + (h ? "/heater/bsh" : "/heater/buh") &&
                    trace.qos == 0 && trace.retain == 0 && !trace.enqueued,
                "HEATER_OWN_TOPICS_QOS0_NONRETAINED");
        require(trace.length > 0 && trace.length <= 2048 &&
                    size_t(trace.length) == std::strlen(trace.payload.data()),
                "HEATER_MESSAGE_AT_MOST_2048_BYTES");
        std::string reference;
        daik::logic::append_heater_context_json(reference, adapter::heater_last_snapshot, true, h);
        require(reference == trace.payload.data(),
                "HEATER_SHARED_OUTPUT_MATCHES_ORIGINAL_SELECTED_BUILDER");
        daik::JsonGuard doc(parse_wire(trace));
        wire_number(doc.get(), "heater", h, "HEATER_CHANNEL_INDEX_MATCHES_TOPIC");
        wire_number(doc.get(), "max_gap_s", 15, "HEATER_PROJECT_GAP_ON_WIRE");
        wire_number(doc.get(), "recovery_s", 300, "HEATER_PROJECT_RECOVERY_ON_WIRE");
        wire_number(doc.get(), "notice_s", 900, "HEATER_PROJECT_NOTICE_ON_WIRE");
        wire_number(doc.get(), "mild_boundary_tenths_c", 20,
                    "HEATER_PROJECT_OUTDOOR_SPLIT_ON_WIRE");
        require(!cJSON_GetObjectItemCaseSensitive(doc.get(), "buh") &&
                    !cJSON_GetObjectItemCaseSensitive(doc.get(), "bsh"),
                "HEATER_MESSAGE_CONTAINS_ONE_FLAT_CHANNEL");
    }
    require(sdk::locks == 0 && sdk::takes == sdk::gives &&
                daik::mqtt_publish_network_quiesced() == activity,
            "HEATER_PUBLICATION_PRESERVES_CALLER_ACTIVITY_AND_LOCKS");
    return first;
}
void outgoing_heater_context() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    heater_setup();
    sdk::on_publish = [](const sdk::PublishTrace& trace) {
        if (std::strstr(trace.topic.data(), "/heater/buh")) {
            adapter::heater_meta.epoch      = 99;
            adapter::heater_totals[1].on_us = 99000000;
        }
    };
    const int first = heater_pair();
    sdk::on_publish = nullptr;
    for (unsigned h = 0; h < 2; ++h) {
        daik::JsonGuard doc(parse_wire(sdk::published[size_t(first) + h]));
        wire_number(doc.get(), "epoch", 73, "HEATER_BOTH_CHANNELS_KEEP_SAME_SNAPSHOT_EPOCH");
        wire_number(doc.get(), "on_s", h ? 7 : 3, "HEATER_INDEPENDENT_BUH_BSH_CLOCKS");
        wire_number(doc.get(), "silent_positive_s", h ? 0 : 2, "HEATER_EVALUABLE_ZERO_IS_NUMERIC");
        wire_number(doc.get(), "silent_evaluable_on_s", h ? 7 : 3,
                    "HEATER_OWN_EVALUABLE_ON_DENOMINATOR");
        wire_number(doc.get(), "cold_outdoor_supported", 0,
                    "HEATER_WITHDRAWN_CATEGORY_UNSUPPORTED");
        heater_null(doc.get(), "cold_outdoor_positive_s",
                    "HEATER_UNSUPPORTED_CATEGORY_CANNOT_LEAK_COUNTERS");
    }
    daik::JsonGuard heartbeat(cJSON_Parse(daik::build_heartbeat_payload().c_str()));
    require(!cJSON_GetObjectItemCaseSensitive(heartbeat.get(), "heater_context") &&
                !cJSON_GetObjectItemCaseSensitive(heartbeat.get(), "buh_on_s"),
            "HEATER_DOMAIN_DOES_NOT_EXPAND_TECHNICAL_HEARTBEAT");
}
void outgoing_heater_populations() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    for (unsigned mode = 0; mode < 3; ++mode) {
        heater_setup();
        if (mode == 0) adapter::heater_meta.confirmed = false;
        if (mode == 1)
            for (auto& c : adapter::heater_totals) c = {};
        if (mode == 2) adapter::heater_meta.supported_heaters = 0;
        const int first = heater_pair();
        for (unsigned h = 0; h < 2; ++h) {
            daik::JsonGuard doc(parse_wire(sdk::published[size_t(first) + h]));
            heater_null(doc.get(), "on_s", "HEATER_UNREAD_OR_UNSUPPORTED_ON_TIME_IS_NULL");
            heater_null(doc.get(), "emergency_positive_s",
                        "HEATER_UNREAD_OR_UNSUPPORTED_CATEGORY_IS_NULL");
            if (mode == 0) {
                heater_null(doc.get(), "epoch", "HEATER_UNCONFIRMED_EPOCH_IS_NULL");
                heater_null(doc.get(), "supported", "HEATER_UNCONFIRMED_CAPABILITY_IS_UNKNOWN");
            } else {
                wire_number(doc.get(), "supported", mode == 1 ? 1 : 0,
                            "HEATER_UNREADABLE_DIFFERS_FROM_UNSUPPORTED");
                if (mode == 1)
                    wire_number(doc.get(), "samples", 0, "HEATER_KNOWN_ZERO_SAMPLES_IS_NUMERIC");
                else
                    heater_null(doc.get(), "samples",
                                "HEATER_UNSUPPORTED_SAMPLE_POPULATION_IS_NULL");
            }
        }
    }
}
void outgoing_heater_seams() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    heater_setup();
    for (unsigned h = 0; h < 2; ++h) {
        auto& c       = adapter::heater_totals[h];
        c             = {};
        c.readable_us = c.on_us = c.union_us = c.unknown_context_us = (h ? 3 : 2) * 1000000u;
        c.positive_us[0] = c.evaluable_on_us[0] = c.on_us;
    }
    int first = heater_pair();
    for (unsigned h = 0; h < 2; ++h) {
        daik::JsonGuard doc(parse_wire(sdk::published[size_t(first) + h]));
        wire_number(doc.get(), "on_s", h ? 3 : 2, "HEATER_TIME_ONLY_SEAM_RETAINS_ON_TIME");
        wire_number(doc.get(), "emergency_positive_s", h ? 3 : 2,
                    "HEATER_TIME_ONLY_SEAM_RETAINS_QUALIFIED_TIME");
        wire_number(doc.get(), "emergency_evaluable_on_s", h ? 3 : 2,
                    "HEATER_TIME_ONLY_SEAM_RETAINS_DENOMINATOR");
        wire_number(doc.get(), "samples", 0, "HEATER_TIME_ONLY_SEAM_HAS_ZERO_LOCAL_ENDPOINTS");
    }
    for (auto& c : adapter::heater_totals) {
        c               = {};
        c.unreadable_us = 2000000;
    }
    first = heater_pair();
    for (unsigned h = 0; h < 2; ++h) {
        daik::JsonGuard doc(parse_wire(sdk::published[size_t(first) + h]));
        wire_number(doc.get(), "unreadable_s", 2, "HEATER_UNKNOWN_ONLY_SEAM_RETAINS_GAP_TIME");
        heater_null(doc.get(), "on_s", "HEATER_UNKNOWN_ONLY_SEAM_CANNOT_INVENT_OFF");
    }
    auto& c       = adapter::heater_totals[0];
    c             = {};
    c.readable_us = c.on_us = c.union_us = c.unknown_context_us = 500000;
    c.samples = c.readable_samples = c.on_samples = 2;
    c.positive_us[0] = c.evaluable_on_us[0] = 500000;
    c.positive_samples[0]                   = 1;
    c.evaluable_on_samples[0]               = 2;
    first                                   = heater_pair();
    daik::JsonGuard doc(parse_wire(sdk::published[size_t(first)]));
    wire_number(doc.get(), "on_s", 0, "HEATER_SUBSECOND_TIME_IS_NUMERIC_ZERO");
    wire_number(doc.get(), "emergency_positive_samples", 1,
                "HEATER_SUBSECOND_POSITIVE_SAMPLE_SURVIVES");
}
void outgoing_heater_maximum() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    heater_setup();
    adapter::heater_meta.epoch        = UINT32_MAX;
    adapter::heater_meta.capabilities = adapter::heater_meta.flags = adapter::heater_meta.dropped =
        UINT16_MAX;
    for (auto& c : adapter::heater_totals) {
        c.readable_us = c.on_us = c.off_us = c.transition_us = c.unreadable_us = UINT64_MAX;
        c.union_us = c.overlap_us = c.unknown_context_us = c.unclassified_us =
            c.complete_context_us                        = UINT64_MAX;
        c.samples = c.readable_samples = c.on_samples = UINT32_MAX;
        for (size_t k = 0; k < daik::logic::heater_context::CATEGORIES; ++k) {
            c.positive_us[k] = c.evaluable_on_us[k] = UINT64_MAX;
            c.positive_samples[k] = c.evaluable_on_samples[k] = UINT32_MAX;
        }
    }
    const int first = heater_pair();
    for (unsigned h = 0; h < 2; ++h) {
        daik::JsonGuard doc(parse_wire(sdk::published[size_t(first) + h]));
        wire_number(doc.get(), "on_s", UINT32_MAX, "HEATER_MAXIMUM_DURATION_IS_BOUNDED");
        wire_number(doc.get(), "saturated", 1, "HEATER_MAXIMUM_DURATION_IS_LOWER_BOUND");
    }
}
void outgoing_heater_failures() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    heater_setup();
    for (int failure = 0; failure < 2; ++failure) {
        const int  first        = sdk::publish_calls;
        const bool activity     = daik::mqtt_publish_network_quiesced();
        cpp_witness::attempted  = 0;
        cpp_witness::fail_after = failure;
        bool threw              = false;
        try {
            daik::publish_heater_context();
        } catch (const std::bad_alloc&) {
            threw = true;
        }
        cpp_witness::fail_after = -1;
        require(threw && cpp_witness::attempted == failure + 1 &&
                    sdk::publish_calls == first + failure,
                "HEATER_OOM_BEFORE_OR_BETWEEN_CHANNELS_HAS_NO_FABRICATED_SEND");
        require(sdk::locks == 0 && sdk::takes == sdk::gives &&
                    daik::mqtt_publish_network_quiesced() == activity,
                "HEATER_OOM_PRESERVES_CALLER_ACTIVITY_AND_LOCKS");
        (void)heater_pair();
    }
    const int first          = sdk::publish_calls;
    sdk::reject_next_publish = true;
    (void)heater_pair();
    require(!sdk::published[size_t(first)].accepted && sdk::published[size_t(first + 1)].accepted,
            "HEATER_REJECTION_NEVER_RETRIES_OR_SKIPS_INDEPENDENT_CHANNEL");
    adapter::heater_expire_retires = true;
    const int expired              = heater_pair();
    for (unsigned h = 0; h < 2; ++h) {
        daik::JsonGuard doc(parse_wire(sdk::published[size_t(expired) + h]));
        wire_number(doc.get(), "confirmed", 0, "HEATER_EXPIRY_PRECEDES_PUBLICATION");
        heater_null(doc.get(), "on_s", "HEATER_EXPIRED_COUNTERS_CANNOT_LEAK");
    }
}
void outgoing_heater_task_recovery() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    heater_setup();
    adapter::heater_task_oom_once = true;
    sdk::on_publish               = [](const sdk::PublishTrace& trace) {
        if (adapter::heater_task_oom_once && std::strstr(trace.topic.data(), "/heartbeat")) {
            adapter::heater_task_oom_once = false;
            sdk::fail_next_new = true; // first heater reserve, after actual heartbeat acceptance
        }
    };
    sdk::on_delay = [](TickType_t delay) {
        check_cycle(delay);
        unsigned channels = 0;
        for (int i = 0; i < sdk::publish_calls; ++i)
            if (std::strstr(sdk::published[size_t(i)].topic.data(), "/heater/")) ++channels;
        if (sdk::delays == 1) {
            require(adapter::heater_snapshot_calls == 1 && channels == 0,
                    "HEATER_TASK_CADENCE_EXECUTES_PUBLISHER_BEFORE_OOM");
            require(daik::mqtt_skip_stats().skipped == 1 && adapter::skipped_logs == 1,
                    "HEATER_TASK_OOM_COUNTS_AND_LOGS_ONE_EPISODE");
        } else {
            require(sdk::delays == 2 && adapter::heater_snapshot_calls == 2 && channels == 2 &&
                        daik::mqtt_skip_stats().skipped == 1 && adapter::skipped_logs == 1,
                    "HEATER_TASK_NEXT_NORMAL_ITERATION_RECOVERS_PAIR");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
    sdk::on_publish = nullptr;
}
const sdk::PublishTrace* last_accepted(const std::string& topic);
void                     reset_cleanup_trace();

void outgoing_working_figure() {
    using namespace daik::logic;
    initial_config("wf-test");
    adapter::cfg.fp_valid            = true;
    adapter::cfg.mb_host             = "192.0.2.50";
    adapter::cfg.diagnostics_enabled = true;

    adapter::working_figure_x10a                      = {};
    adapter::working_figure_x10a.supported            = true;
    adapter::working_figure_x10a.state                = WorkingFigureState::Measured;
    adapter::working_figure_x10a.pel_kind             = EnergyPelKind::X10aInv;
    adapter::working_figure_x10a.is_compressor_only   = true;
    adapter::working_figure_x10a.heat_kwh             = 14.4;
    adapter::working_figure_x10a.elec_kwh             = 4.0;
    adapter::working_figure_x10a.az                   = 3.6;
    adapter::working_figure_x10a.space_s              = 7200;
    adapter::working_figure_x10a.space_heat_kwh       = 14.4;
    adapter::working_figure_x10a.space_elec_kwh       = 4.0;
    adapter::working_figure_x10a.has_space_az         = true;
    adapter::working_figure_x10a.space_az             = 3.6;
    adapter::working_figure_x10a.idle_s               = 0;
    adapter::working_figure_x10a.idle_unknown_s       = 600;
    adapter::working_figure_x10a.idle_elec_known      = false;
    adapter::working_figure_x10a.lift_source          = LiftSourceKind::Air;
    adapter::working_figure_x10a.lift_observed_s      = 7200;
    adapter::working_figure_x10a.lift_coverage_pct    = 100;
    adapter::working_figure_x10a.has_lift_mean        = true;
    adapter::working_figure_x10a.lift_mean_k          = 35.0;
    adapter::working_figure_x10a.sink_hx_offset_k     = 2.0;
    adapter::working_figure_x10a.source_hx_offset_k   = -5.0;
    adapter::working_figure_x10a.has_carnot           = true;
    adapter::working_figure_x10a.carnot_cop_raw       = 7.2;
    adapter::working_figure_x10a.carnot_cop_hx        = 6.1;
    adapter::working_figure_x10a.carnot_ratio_raw_pct = 50.0;
    adapter::working_figure_x10a.carnot_ratio_hx_pct  = 59.0;

    adapter::working_figure_modbus                      = {};
    adapter::working_figure_modbus.supported            = true;
    adapter::working_figure_modbus.state                = WorkingFigureState::Limited;
    adapter::working_figure_modbus.flags                = ENERGY_F_LIMITED_BUH;
    adapter::working_figure_modbus.pel_kind             = EnergyPelKind::Modbus;
    adapter::working_figure_modbus.heat_kwh             = 10.0;
    adapter::working_figure_modbus.elec_kwh             = 2.5;
    adapter::working_figure_modbus.az                   = 4.0;
    adapter::working_figure_modbus.dhw_s                = 1800;
    adapter::working_figure_modbus.dhw_heat_kwh         = 3.0;
    adapter::working_figure_modbus.dhw_elec_kwh         = 1.0;
    adapter::working_figure_modbus.has_dhw_az           = true;
    adapter::working_figure_modbus.dhw_az               = 3.0;
    adapter::working_figure_modbus.idle_s               = 300;
    adapter::working_figure_modbus.idle_unknown_s       = 0;
    adapter::working_figure_modbus.idle_elec_known      = true;
    adapter::working_figure_modbus.idle_elec_kwh        = 0.015;
    adapter::working_figure_modbus.lift_source          = LiftSourceKind::Air;
    adapter::working_figure_modbus.lift_observed_s      = 7200;
    adapter::working_figure_modbus.lift_coverage_pct    = 100;
    adapter::working_figure_modbus.has_lift_mean        = true;
    adapter::working_figure_modbus.lift_mean_k          = 30.0;
    adapter::working_figure_modbus.sink_hx_offset_k     = 2.0;
    adapter::working_figure_modbus.source_hx_offset_k   = -5.0;
    adapter::working_figure_modbus.has_carnot           = true;
    adapter::working_figure_modbus.carnot_cop_raw       = 8.4;
    adapter::working_figure_modbus.carnot_cop_hx        = 7.0;
    adapter::working_figure_modbus.carnot_ratio_raw_pct = 47.6;
    adapter::working_figure_modbus.carnot_ratio_hx_pct  = 57.1;

    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    sdk::on_delay = [](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 1) {
            const sdk::PublishTrace* x10a_tr = last_accepted("wf-test/working_figure");
            const sdk::PublishTrace* mb_tr   = last_accepted("wf-test/modbus/working_figure");
            require(x10a_tr != nullptr && mb_tr != nullptr,
                    "WF_BOTH_TOPICS_PUBLISHED_WHEN_ENABLED");
            require(x10a_tr->qos == 0 && x10a_tr->retain == 0, "WF_X10A_TOPIC_QOS0_NON_RETAINED");
            require(mb_tr->qos == 0 && mb_tr->retain == 0, "WF_MODBUS_TOPIC_QOS0_NON_RETAINED");

            daik::JsonGuard xdoc(parse_wire(*x10a_tr));
            cJSON*          xpel = cJSON_GetObjectItemCaseSensitive(xdoc.get(), "pel_source");
            require(cJSON_IsString(xpel) && std::strcmp(xpel->valuestring, "x10a_inv") == 0,
                    "WF_X10A_TOPIC_ISOLATED_FROM_MODBUS");
            cJSON* xroutes = cJSON_GetObjectItemCaseSensitive(xdoc.get(), "routes");
            cJSON* xidle   = cJSON_GetObjectItemCaseSensitive(xroutes, "idle");
            wire_number(xidle, "unknown_s", 600, "WF_X10AINV_STANDSTILL_UNKNOWN_S");
            heater_null(xidle, "elec_kwh", "WF_X10AINV_STANDSTILL_ELEC_NULL");
            wire_number(xdoc.get(), "carnot_cop_raw", 7.2, "WF_X10A_CARNOT_RAW");

            daik::JsonGuard mdoc(parse_wire(*mb_tr));
            cJSON*          mpel = cJSON_GetObjectItemCaseSensitive(mdoc.get(), "pel_source");
            require(cJSON_IsString(mpel) && std::strcmp(mpel->valuestring, "modbus") == 0,
                    "WF_MODBUS_TOPIC_ISOLATED_FROM_X10A");
            cJSON* mroutes = cJSON_GetObjectItemCaseSensitive(mdoc.get(), "routes");
            cJSON* midle   = cJSON_GetObjectItemCaseSensitive(mroutes, "idle");
            wire_number(midle, "s", 300, "WF_MODBUS_STANDSTILL_ADMITTED");
            wire_number(mdoc.get(), "carnot_cop_raw", 8.4, "WF_MODBUS_CARNOT_RAW");

            // Disable diagnostics and verify next heartbeat suppresses both topics.
            adapter::cfg.diagnostics_enabled = false;
            reset_cleanup_trace();
        } else if (sdk::delays >= 12) {
            const sdk::PublishTrace* hb = last_accepted("wf-test/heartbeat");
            require(hb != nullptr, "WF_HEARTBEAT_RAN_WHILE_DIAGNOSTICS_OFF");
            require(last_accepted("wf-test/working_figure") == nullptr &&
                        last_accepted("wf-test/modbus/working_figure") == nullptr,
                    "WF_DIAGNOSTICS_OFF_SUPPRESSES_BOTH_TOPICS");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}

void outgoing_stop_context_output() {
    initial_config();
    adapter::stop_context.observation.confirmed   = true;
    adapter::stop_context.observation.readable_us = 60000000;
    adapter::stop_context.capability_mask         = daik::logic::STOP_CONTEXT_ALL;
    const auto  payload                           = daik::build_heartbeat_payload();
    std::string production_reference;
    daik::append_stop_context_json(production_reference,
                                   daik::stop_context_payload_fields(adapter::stop_context), true);
    require(payload.find(production_reference) != std::string::npos,
            "PRODUCTION_HEARTBEAT_USES_ORIGINAL_STOP_EMITTER_BYTES");
    for (unsigned mode = 0; mode < 32; ++mode) {
        daik::HeartbeatFields f;
        f.version             = "version\"\\\n";
        f.platform            = "esp32s3";
        f.uptime_ms           = mode ? UINT64_MAX : 0;
        auto& s               = f.stop_context;
        s.confirmed           = mode & 1;
        s.has_readable        = mode & 2;
        s.dated               = mode & 4;
        s.pending             = mode & 8;
        s.coverage_partial    = mode & 16;
        s.restore_pending     = !(mode & 8);
        s.persistence_pending = mode & 16;
        s.readable_s          = mode ? UINT32_MAX : 0;
        s.observed_hours = s.dropped     = mode ? UINT16_MAX : 0;
        s.capability_mask                = uint8_t(mode);
        auto& c                          = s.counters;
        c.witnessed_stops_recent_heating = UINT16_MAX;
        c.unclassified = c.unknown = c.partial = c.censored = c.target_changed = c.time_overflow =
            UINT16_MAX;
        c.saturated = mode & 4;
        for (size_t k = 0; k < daik::logic::STOP_CONTEXT_CATEGORIES; ++k)
            c.positive[k] = c.evaluable[k] = c.complete[k] = uint16_t(mode ? UINT16_MAX : 0);
        for (bool flat : {false, true}) {
            std::string original = flat ? "{\"prefix\":7" : "prefix:", shared = original;
            daik::append_stop_context_json(original, s, flat);
            auto sink = daik::detail::json_output(shared);
            daik::append_stop_context_json(sink, s, flat);
            require(original == shared, "STOP_SHARED_OUTPUT_MATCHES_ORIGINAL_BUILDER_BYTES");
            require(flat ? shared.find(",\"stop_context_confirmed\":") != std::string::npos
                         : shared.find("prefix:{\"confirmed\":") != std::string::npos,
                    "STOP_FLAT_PREFIX_COMMA_AND_BOOLEAN_FORM_PRESERVED");
        }
    }
    std::string digits;
    auto        sink = daik::detail::json_output(digits);
    sink += std::string_view("18446744073709551615");
    require(digits == "18446744073709551615", "SHARED_SINK_PRESERVES_FULL_UINT64_DECIMAL_VIEW");
    daik::HeartbeatFields f;
    f.stop_context          = daik::stop_context_payload_fields(adapter::stop_context);
    cpp_witness::attempted  = 0;
    cpp_witness::fail_after = INT_MAX;
    const auto baseline     = daik::build_heartbeat_json(f, daik::HYDRONIC_FLAT_JSON_MAX_BYTES);
    const int  allocations  = cpp_witness::attempted;
    cpp_witness::fail_after = -1;
    require(allocations > 0, "SHARED_HEARTBEAT_ALLOCATION_SWEEP_ENTERS_ACTUAL_BUILDER");
    for (int failure = 0; failure < allocations; ++failure) {
        cpp_witness::attempted  = 0;
        cpp_witness::fail_after = failure;
        bool threw              = false;
        try {
            (void)daik::build_heartbeat_json(f, daik::HYDRONIC_FLAT_JSON_MAX_BYTES);
        } catch (const std::bad_alloc&) {
            threw = true;
        }
        cpp_witness::fail_after = -1;
        require(threw && sdk::locks == 0 && sdk::takes == sdk::gives,
                "SHARED_STOP_HEARTBEAT_OOM_PROPAGATES_WITHOUT_RETAINED_LOCK");
        require(daik::build_heartbeat_json(f, daik::HYDRONIC_FLAT_JSON_MAX_BYTES) == baseline,
                "SHARED_STOP_HEARTBEAT_RECOVERS_AFTER_EVERY_ALLOCATION_FAILURE");
    }
}
void outgoing_stop_task_recovery() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    adapter::stop_task_oom_once = true;
    sdk::on_delay               = [](TickType_t delay) {
        check_cycle(delay);
        unsigned heartbeats = 0;
        for (int i = 0; i < sdk::publish_calls; ++i)
            if (std::strstr(sdk::published[size_t(i)].topic.data(), "/heartbeat")) ++heartbeats;
        if (sdk::delays == 1) {
            require(adapter::stop_snapshot_calls == 1 && heartbeats == 0 &&
                                      daik::mqtt_skip_stats().skipped == 1 && adapter::skipped_logs == 1,
                                  "SHARED_STOP_TASK_OOM_RETURNS_TO_NORMAL_DELAY");
        } else {
            require(sdk::delays == 2 && adapter::stop_snapshot_calls == 2 && heartbeats == 1 &&
                                      daik::mqtt_skip_stats().skipped == 1 && adapter::skipped_logs == 1,
                                  "SHARED_STOP_TASK_NEXT_CYCLE_RECOVERS_HEARTBEAT");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}
void outgoing_heartbeat() {
    initial_config();
    {
        daik::JsonGuard root(cJSON_Parse(daik::build_heartbeat_payload().c_str()));
        require(cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(root.get(),
                                                              "cycling_censored_unreadable_runs")),
                "CYCLING_ABSENT_EVIDENCE_NULL");
        require(
            cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(root.get(), "cycling_runtime_saturated")),
            "CYCLING_ABSENT_SATURATION_NULL");
        require(cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(
                    root.get(), "stop_context_witnessed_stops_recent_heating")),
                "STOP_CONTEXT_ABSENT_POPULATION_NULL");
        require(cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(
                    root.get(), "modbus_cycling_censored_unreadable_runs")),
                "MODBUS_CYCLING_ABSENT_EVIDENCE_NULL");
        require(cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(root.get(),
                                                              "modbus_cycling_runtime_saturated")),
                "MODBUS_CYCLING_ABSENT_SATURATION_NULL");
        require(cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(
                    root.get(), "modbus_observed_comp_starts_session")),
                "MODBUS_COMP_STARTS_ABSENT_SESSION_NULL");
        require(cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(
                    root.get(), "modbus_observed_comp_starts_continuity_ok")),
                "MODBUS_COMP_STARTS_ABSENT_CONTINUITY_NULL");
    }
    adapter::stop_context.observation.confirmed   = true;
    adapter::stop_context.observation.readable_us = 60000000;
    adapter::stop_context.capability_mask         = daik::logic::STOP_CONTEXT_ALL;
    {
        daik::JsonGuard root(cJSON_Parse(daik::build_heartbeat_payload().c_str()));
        wire_number(root.get(), "stop_context_witnessed_stops_recent_heating", 0,
                    "STOP_CONTEXT_READABLE_ZERO_POPULATION");
        wire_number(root.get(), "stop_context_readable_s", 60,
                    "STOP_CONTEXT_INDEPENDENT_READABLE_CLOCK");
    }
    adapter::cycling.cycling_censored_transition_runs = 1;
    adapter::cycling.cycling_censored_handover_runs   = 2;
    adapter::cycling.cycling_censored_unreadable_runs = 3;
    adapter::cycling.cycling_censored_restart_runs    = 4;
    adapter::cycling.cycling_censored_start_runs      = 0;
    adapter::cycling.cycling_classified_runtime_s     = 6696;
    adapter::cycling.cycling_censored_runtime_s       = 65535;
    adapter::cycling.cycling_runtime_saturated        = true;
    adapter::modbus_cycling.cycling_censored_transition_runs = 2;
    adapter::modbus_cycling.cycling_censored_handover_runs   = 1;
    adapter::modbus_cycling.cycling_censored_unreadable_runs = 4;
    adapter::modbus_cycling.cycling_censored_restart_runs    = 0;
    adapter::modbus_cycling.cycling_censored_start_runs      = 3;
    adapter::modbus_cycling.cycling_classified_runtime_s     = 1800;
    adapter::modbus_cycling.cycling_censored_runtime_s       = 120;
    adapter::modbus_cycling.cycling_runtime_saturated        = false;
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    sdk::ticks                  = 123456;
    adapter::cfg.proto          = daik::Protocol::S;
    adapter::hp.connected       = true;
    adapter::hp.last_ok_s       = 3;
    adapter::hp.registers       = 9;
    adapter::hp.values          = 11;
    adapter::hp.rx_ok           = 23;
    adapter::hp.rx_fail_total   = 4;
    adapter::hp.ou_freshness    = daik::logic::OuFreshness::HeldOver;
    adapter::wifi.connected     = true;
    adapter::wifi.ap_valid      = true;
    adapter::wifi.rssi          = -47;
    const uint8_t device_mac[6] = {0x02, 0, 0, 0, 0, 1};
    const uint8_t ap_mac[6]     = {0x02, 0, 0, 0, 0, 2};
    std::copy(std::begin(device_mac), std::end(device_mac), adapter::wifi.mac);
    std::copy(std::begin(ap_mac), std::end(ap_mac), adapter::wifi.bssid);
    adapter::wifi_reconnects = 7;
    adapter::poll_skips      = 13;
    adapter::boot.reason     = static_cast<uint32_t>(daik::CrashReason::PANIC);
    adapter::link            = daik::NetLink::Wifi;
    adapter::modbus.enabled = adapter::modbus.connected                 = true;
    adapter::modbus.rx_ok                                               = 19;
    adapter::modbus_comp_starts.observed                                = true;
    adapter::modbus_comp_starts.continuity_ok                           = true;
    adapter::modbus_comp_starts.starts_session                          = 5;
    adapter::modbus_comp_starts.starts_24h                              = 4;
    adapter::modbus_comp_starts.gaps_session                            = 1;
    adapter::modbus_comp_starts.gaps_24h                                = 0;
    adapter::modbus_comp_starts.observed_s_24h                          = 3600;
    adapter::modbus_comp_starts.cadence_s                               = 1;
    adapter::stack_minima[static_cast<size_t>(daik::StackWatch::Httpd)] = 2345;
    adapter::stack_minima[static_cast<size_t>(daik::StackWatch::Mqtt)]  = 0;
    daik::s_mqtt_pub_ok                                                 = 41;
    daik::s_mqtt_pub_fail                                               = 2;
    daik::s_mqtt_skipped                                                = 3;
    sdk::reject_new_after_publish                                       = true;
    daik::publish_heartbeat();
    const bool refusal_armed = sdk::fail_next_new;
    sdk::fail_next_new       = false;
    require(sdk::publish_calls == 1 && sdk::published[0].accepted && sdk::published[0].qos == 0 &&
                sdk::published[0].retain == 0 && !sdk::published[0].enqueued &&
                sdk::published[0].topic.data() == std::string(80, 'm') + "/heartbeat",
            "HEARTBEAT_USES_OWN_TOPIC_AND_NONRETAINED_PUBLISH");
    require(refusal_armed && sdk::failed_news == 0,
            "HEARTBEAT_EMIT_RETURNS_WITHOUT_CPP_ALLOCATION_AFTER_SDK_ACCEPT");
    {
        daik::JsonGuard root(parse_wire(sdk::published[0]));
        require(cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(root.get(), "hydronic_samples")),
                "HYDRONIC_ABSENT_SAMPLE_COUNT_NULL");
        wire_number(root.get(), "hydronic_settling_s", 600, "HYDRONIC_SETTLING_FILTER_ON_WIRE");
        wire_number(root.get(), "hydronic_target_supported", 0, "HYDRONIC_TARGET_NOT_AVAILABLE");
        wire_text(root.get(), "version", "host-witness", "HEARTBEAT_DEVICE_VERSION_ON_WIRE");
        wire_text(root.get(), "platform", "esp32s3", "HEARTBEAT_PLATFORM_ON_WIRE");
        wire_text(root.get(), "uptime", "000+00:02:03.456", "HEARTBEAT_UPTIME_ON_WIRE");
        wire_number(root.get(), "uptime_s", 123, "HEARTBEAT_UPTIME_SECONDS_ON_WIRE");
        wire_number(root.get(), "cycling_censored_transition_runs", 1,
                    "CYCLING_TRANSITION_ON_WIRE");
        wire_number(root.get(), "cycling_censored_handover_runs", 2, "CYCLING_HANDOVER_ON_WIRE");
        wire_number(root.get(), "cycling_censored_unreadable_runs", 3,
                    "CYCLING_UNREADABLE_ON_WIRE");
        wire_number(root.get(), "cycling_censored_restart_runs", 4, "CYCLING_RESTART_ON_WIRE");
        wire_number(root.get(), "cycling_censored_start_runs", 0, "CYCLING_ZERO_START_ON_WIRE");
        wire_number(root.get(), "cycling_classified_runtime_s", 6696,
                    "CYCLING_CLASSIFIED_TIME_ON_WIRE");
        wire_number(root.get(), "cycling_censored_runtime_s", 65535,
                    "CYCLING_CENSORED_TIME_ON_WIRE");
        wire_number(root.get(), "cycling_runtime_saturated", 1, "CYCLING_SATURATED_ON_WIRE");
        wire_number(root.get(), "modbus_cycling_censored_transition_runs", 2,
                    "MODBUS_CYCLING_TRANSITION_ON_WIRE");
        wire_number(root.get(), "modbus_cycling_censored_handover_runs", 1,
                    "MODBUS_CYCLING_HANDOVER_ON_WIRE");
        wire_number(root.get(), "modbus_cycling_censored_unreadable_runs", 4,
                    "MODBUS_CYCLING_UNREADABLE_ON_WIRE");
        wire_number(root.get(), "modbus_cycling_censored_restart_runs", 0,
                    "MODBUS_CYCLING_ZERO_RESTART_ON_WIRE");
        wire_number(root.get(), "modbus_cycling_censored_start_runs", 3,
                    "MODBUS_CYCLING_START_ON_WIRE");
        wire_number(root.get(), "modbus_cycling_classified_runtime_s", 1800,
                    "MODBUS_CYCLING_CLASSIFIED_TIME_ON_WIRE");
        wire_number(root.get(), "modbus_cycling_censored_runtime_s", 120,
                    "MODBUS_CYCLING_CENSORED_TIME_ON_WIRE");
        wire_number(root.get(), "modbus_cycling_runtime_saturated", 0,
                    "MODBUS_CYCLING_UNSATURATED_ON_WIRE");
        wire_number(root.get(), "free_heap", 100000, "HEARTBEAT_FREE_HEAP_ON_WIRE");
        wire_number(root.get(), "min_free_heap", 90000, "HEARTBEAT_MIN_FREE_HEAP_ON_WIRE");
        wire_number(root.get(), "max_alloc", 40000, "HEARTBEAT_LARGEST_INTERNAL_BLOCK_ON_WIRE");
        wire_number(root.get(), "httpd_stack_min_free_bytes", 2345,
                    "HEARTBEAT_HTTP_STACK_BYTES_ON_WIRE");
        require(
            cJSON_IsNull(cJSON_GetObjectItemCaseSensitive(root.get(), "mqtt_stack_min_free_bytes")),
            "HEARTBEAT_UNSAMPLED_STACK_REMAINS_NULL");
        wire_text(root.get(), "reset_reason", "panic", "HEARTBEAT_BOOT_REASON_TEXT_ON_WIRE");
        wire_number(root.get(), "reset_reason_code", 4, "HEARTBEAT_BOOT_REASON_CODE_ON_WIRE");
        wire_number(root.get(), "reset_fault", 1, "HEARTBEAT_BOOT_FAULT_ON_WIRE");
        wire_number(root.get(), "wifi_connected", 1, "HEARTBEAT_WIFI_CONNECTED_NUMERIC_ON_WIRE");
        wire_number(root.get(), "wifi_rssi", -47, "HEARTBEAT_WIFI_SIGNAL_ON_WIRE");
        wire_number(root.get(), "wifi_reconnects", 7, "HEARTBEAT_WIFI_RECONNECTS_ON_WIRE");
        wire_text(root.get(), "wifi_mac", "02:00:00:00:00:01", "HEARTBEAT_DEVICE_IDENTITY_ON_WIRE");
        wire_text(root.get(), "wifi_bssid", "02:00:00:00:00:02", "HEARTBEAT_AP_IDENTITY_ON_WIRE");
        wire_number(root.get(), "net_link", 1, "HEARTBEAT_TRANSPORT_ON_WIRE");
        wire_number(root.get(), "mqtt_connected", 1, "HEARTBEAT_MQTT_CONNECTION_ON_WIRE");
        wire_number(root.get(), "mqtt_count", 41, "HEARTBEAT_PUBLISH_COUNTER_SNAPSHOT_ON_WIRE");
        wire_number(root.get(), "mqtt_fails", 2, "HEARTBEAT_PUBLISH_FAILURES_ON_WIRE");
        wire_number(root.get(), "mqtt_skipped", 3, "HEARTBEAT_SKIPPED_CYCLES_ON_WIRE");
        wire_number(root.get(), "poll_skipped", 13, "HEARTBEAT_POLL_SKIPPED_CYCLES_ON_WIRE");
        wire_number(root.get(), "bus_connected", 1, "HEARTBEAT_X10A_CONNECTED_ON_WIRE");
        wire_text(root.get(), "bus_proto", "S", "HEARTBEAT_X10A_PROTOCOL_ON_WIRE");
        wire_number(root.get(), "bus_registers", 9, "HEARTBEAT_X10A_REGISTERS_ON_WIRE");
        wire_number(root.get(), "bus_values", 11, "HEARTBEAT_X10A_VALUES_ON_WIRE");
        wire_number(root.get(), "bus_rx_received", 23, "HEARTBEAT_X10A_RECEIVED_ON_WIRE");
        wire_number(root.get(), "bus_rx_fails", 4, "HEARTBEAT_X10A_FAILURES_ON_WIRE");
        wire_number(root.get(), "bus_tx_reads", 27, "HEARTBEAT_X10A_TOTAL_READS_ON_WIRE");
        wire_number(root.get(), "bus_ou_held_over", 1, "HEARTBEAT_X10A_HELD_SOURCE_ON_WIRE");
        wire_number(root.get(), "modbus_connected", 1, "HEARTBEAT_MODBUS_CONNECTED_ON_WIRE");
        wire_number(root.get(), "modbus_rx", 19, "HEARTBEAT_MODBUS_READS_ON_WIRE");
        wire_number(root.get(), "modbus_observed_comp_starts_session", 5,
                    "MODBUS_COMP_STARTS_SESSION_ON_WIRE");
        wire_number(root.get(), "modbus_observed_comp_starts_24h", 4,
                    "MODBUS_COMP_STARTS_24H_ON_WIRE");
        wire_number(root.get(), "modbus_observed_comp_starts_gaps_session", 1,
                    "MODBUS_COMP_STARTS_GAPS_SESSION_ON_WIRE");
        wire_number(root.get(), "modbus_observed_comp_starts_gaps_24h", 0,
                    "MODBUS_COMP_STARTS_GAPS_24H_ON_WIRE");
        wire_number(root.get(), "modbus_observed_comp_starts_observed_s_24h", 3600,
                    "MODBUS_COMP_STARTS_OBSERVED_S_24H_ON_WIRE");
        wire_number(root.get(), "modbus_observed_comp_starts_continuity_ok", 1,
                    "MODBUS_COMP_STARTS_CONTINUITY_OK_ON_WIRE");
    }
    require(json_witness::live == 0 && sdk::locks == 0 && sdk::takes == sdk::gives,
            "HEARTBEAT_WIRE_INSPECTION_RELEASES_JSON_AND_MUTEX_OWNERSHIP");
    require(daik::s_mqtt_pub_ok == 42 && daik::s_mqtt_pub_fail == 2 && sdk::resets == 1,
            "HEARTBEAT_ACCEPT_UPDATES_PUBLISH_COUNTER_AND_WATCHDOG");
}
void scalar_snapshot_helpers() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    adapter::hp.connected = true;
    adapter::hp.last_ok_s = 1;
    bool connected        = false;
    auto gate = daik::mqtt_cycle_gate(daik::MqttPublishGateState::Unavailable, connected);
    require(connected && gate.resumed && gate.publish_cycle &&
                gate.next == daik::MqttPublishGateState::Active,
            "SCALAR_HP_GATE_PRESERVES_FIRST_SOURCE_PERMISSION");
    gate = daik::mqtt_cycle_gate(daik::MqttPublishGateState::Active, connected);
    require(connected && gate.publish_cycle && !gate.publish_offline,
            "SCALAR_HP_GATE_PRESERVES_CURRENT_PUBLISH_PERMISSION");
    adapter::hp.connected = false;
    adapter::hp.last_ok_s = 16;
    gate                  = daik::mqtt_cycle_gate(daik::MqttPublishGateState::Active, connected);
    require(!connected && !gate.publish_cycle && gate.publish_offline &&
                gate.next == daik::MqttPublishGateState::Paused,
            "SCALAR_HP_GATE_PRESERVES_CONFIRMED_SOURCE_WITHDRAWAL");
    require(!daik::crash_publication_changed(), "SCALAR_CRASH_HELPER_UNCHANGED_NORMAL_BOOT");
    adapter::live_crash.reason = static_cast<uint32_t>(daik::CrashReason::PANIC);
    require(daik::crash_publication_changed(), "SCALAR_CRASH_HELPER_DETECTS_NEW_NOTABILITY");
    daik::s_crash_notable_pub = true;
    require(!daik::crash_publication_changed(), "SCALAR_CRASH_HELPER_ACCEPTED_NOTABILITY_STABLE");
    adapter::live_crash.coredump = true;
    require(daik::crash_publication_changed(), "SCALAR_CRASH_HELPER_DETECTS_NEW_DUMP");
    daik::s_crash_dump_pub = true;
    require(!daik::crash_publication_changed(), "SCALAR_CRASH_HELPER_ACCEPTED_DUMP_STABLE");
    adapter::live_crash.dismissed = true;
    require(daik::crash_publication_changed(), "SCALAR_CRASH_HELPER_DETECTS_DISMISSED_NOTABILITY");
}
std::array<std::string, 5> discovery_documents(const std::string& base,
                                               const std::string& board = "daikin_fixture") {
    const auto           node  = daik::device_node_id(base);
    const auto           state = daik::x10a_topic(base), avail = daik::availability_topic(base);
    const daik::ValueDef row{0x61, 10, 105, 2, 1, "DHW Tank Temp (R5T)"};
    return {
        daik::discovery_config(node, board, state, avail, row),
        daik::env3_discovery_config(node, board, daik::env3_topic(base), avail,
                                    daik::ENV3_HA_SENSORS[0]),
        daik::companion_discovery_config(node, board, state, avail, "hydronic",
                                         daik::FAULT_COMPANIONS[0]),
        daik::heartbeat_discovery_config(node, board, base + "/heartbeat", avail,
                                         daik::HEARTBEAT_SENSORS[0]),
        daik::crash_discovery_config(node, board, base + "/crash", avail, daik::CRASH_SENSORS[0])};
}
void discovery_topic_roundtrip() {
    // Literal ordinary documents measured on the original source before the escaping change.
    const std::string device =
        R"json("dev":{"ids":["daikin_altherma_esp32","daikin_fixture"],"name":"Daikin Altherma","mf":"Daikin","mdl":"Altherma X10A"})json";
    const char* prefixes[] = {
        R"json({"name":"DHW Tank Temp (R5T)","uniq_id":"daikin_altherma_esp32_hydronic_temps_dhw_tank_temp_r5t","stat_t":"daikin-altherma-esp32/x10a","val_tpl":"{{ value_json.get('hydronic_temps', {}).get('dhw_tank_temp_r5t', 'None') }}","availability":[{"topic":"daikin-altherma-esp32/status"},{"topic":"daikin-altherma-esp32/x10a/status"}],"availability_mode":"all","unit_of_meas":"°C","dev_cla":"temperature","stat_cla":"measurement",)json",
        R"json({"name":"ENV III Temperature","uniq_id":"daikin_altherma_esp32_env3_temperature","stat_t":"daikin-altherma-esp32/env3","val_tpl":"{{ value_json.get('temperature_c') }}","availability":[{"topic":"daikin-altherma-esp32/status"},{"topic":"daikin-altherma-esp32/env3","value_template":"{{ 'online' if value_json.get('temperature_c') is number else 'offline' }}"}],"availability_mode":"all","unit_of_meas":"°C","dev_cla":"temperature","stat_cla":"measurement",)json",
        R"json({"name":"Hydronic Error Active","uniq_id":"daikin_altherma_esp32_hydronic_error_active","stat_t":"daikin-altherma-esp32/x10a","val_tpl":"{{ value_json.get('hydronic', {}).get('error_active', 'None') }}","availability":[{"topic":"daikin-altherma-esp32/status"},{"topic":"daikin-altherma-esp32/x10a/status"}],"availability_mode":"all","pl_on":"1","pl_off":"0","dev_cla":"problem",)json",
        R"json({"name":"WiFi Signal","uniq_id":"daikin_altherma_esp32_wifi_signal","stat_t":"daikin-altherma-esp32/heartbeat","val_tpl":"{{ value_json.wifi_rssi }}","avty_t":"daikin-altherma-esp32/status","unit_of_meas":"dBm","dev_cla":"signal_strength","stat_cla":"measurement","ent_cat":"diagnostic",)json",
        R"json({"name":"Crash Dump Waiting","uniq_id":"daikin_altherma_esp32_coredump","stat_t":"daikin-altherma-esp32/crash","val_tpl":"{{ value_json.coredump | lower }}","pl_on":"true","pl_off":"false","avty_t":"daikin-altherma-esp32/status","dev_cla":"problem","ent_cat":"diagnostic",)json",
    };
    for (const std::string stored :
         {"", "plant\"one", "plant\\one", "plant\\nroom", "plant\"one\\room", "fixture/温度"}) {
        require(daik::mqtt_base_valid(stored),
                "DISCOVERY_BASE_IS_ACCEPTED_BY_PRODUCTION_VALIDATOR");
        const std::string base       = daik::mqtt_base_effective(stored, "daikin-altherma-esp32");
        const auto        documents  = discovery_documents(base);
        const char*       suffixes[] = {"/x10a", "/env3", "/x10a", "/heartbeat", "/crash"};
        for (size_t i = 0; i < documents.size(); ++i) {
            const auto&     bytes = documents[i];
            const char*     end   = nullptr;
            daik::JsonGuard object(
                cJSON_ParseWithLengthOpts(bytes.c_str(), bytes.size(), &end, false));
            require(object && cJSON_IsObject(object.get()) && end == bytes.data() + bytes.size(),
                    "DISCOVERY_IS_COMPLETE_JSON_FOR_ACCEPTED_TOPIC_BYTES");
            wire_text(object.get(), "stat_t", (base + suffixes[i]).c_str(),
                      "DISCOVERY_STATE_TOPIC_ROUNDTRIPS_EXACT_BYTES");
            if (i <= 2) {
                cJSON* availability =
                    cJSON_GetObjectItemCaseSensitive(object.get(), "availability");
                require(cJSON_IsArray(availability) && cJSON_GetArraySize(availability) == 2,
                        "ENV_DISCOVERY_RETAINS_BOTH_AVAILABILITY_AUTHORITIES");
                wire_text(cJSON_GetArrayItem(availability, 0), "topic", (base + "/status").c_str(),
                          "ENV_DISCOVERY_DEVICE_AVAILABILITY_TOPIC_ROUNDTRIPS");
                wire_text(cJSON_GetArrayItem(availability, 1), "topic",
                          (base + (i == 1 ? "/env3" : "/x10a/status")).c_str(),
                          "SOURCE_DISCOVERY_AVAILABILITY_TOPIC_ROUNDTRIPS");
            } else {
                wire_text(object.get(), "avty_t", (base + "/status").c_str(),
                          "DISCOVERY_AVAILABILITY_TOPIC_ROUNDTRIPS_EXACT_BYTES");
            }
            if (stored.empty())
                require(bytes == std::string(prefixes[i]) + device + '}',
                        "DISCOVERY_DEFAULT_DOCUMENT_REMAINS_BYTE_IDENTICAL");
        }
    }
}
void prepare_inbound() {
    initial_config();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
}
void fragment(const std::string& payload, int offset, int length, int total = -1) {
    esp_mqtt_event_t e{};
    e.topic               = offset == 0 ? const_cast<char*>("circulation") : nullptr;
    e.topic_len           = offset == 0 ? 11 : 0;
    e.data                = const_cast<char*>(payload.data() + offset);
    e.data_len            = length;
    e.total_data_len      = total < 0 ? static_cast<int>(payload.size()) : total;
    e.current_data_offset = offset;
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DATA, &e);
}
const std::string circulation_payload = R"({"power":20,"time":1700000100})";
void              callback_fragments() {
    prepare_inbound();
    fragment(circulation_payload, 0, 7);
    require(sdk::queue.count == 0 && !daik::s_circulation_status.has_value,
            "FRAGMENT_PREFIX_CANNOT_ENTER_SOURCE_OWNER");
    fragment(circulation_payload, 7, static_cast<int>(circulation_payload.size()) - 7);
    require(sdk::queue.count == 1, "COMPLETE_FRAGMENTED_FRAME_QUEUED_ONCE");
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.power_w == 20 && daik::s_circulation_status.messages == 1,
            "FRAGMENTED_FRAME_REACHES_PRODUCTION_SOURCE_OWNER");
    fragment(circulation_payload, 0, 7);
    fragment(circulation_payload, 8, static_cast<int>(circulation_payload.size()) - 8);
    require(!daik::s_inbound_rx_active && sdk::queue.count == 0, "GAPPED_FRAGMENT_RETIRES_CAPTURE");
    fragment(circulation_payload, 0, 7);
    fragment(circulation_payload, 6, static_cast<int>(circulation_payload.size()) - 6);
    require(!daik::s_inbound_rx_active && sdk::queue.count == 0,
            "OVERLAPPING_FRAGMENT_RETIRES_CAPTURE");
    feed("circulation", circulation_payload.c_str());
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.messages == 2, "CAPTURE_RECOVERS_AFTER_MALFORMED_FRAGMENT");
}
void callback_payload_bounds() {
    prepare_inbound();
    std::string maximum = circulation_payload;
    maximum.append(daik::CIRCULATION_PAYLOAD_MAX - maximum.size(), ' ');
    fragment(maximum, 0, 500);
    fragment(maximum, 500, static_cast<int>(maximum.size()) - 500);
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.messages == 1 && daik::s_circulation_status.power_w == 20,
            "EXACT_MAXIMUM_PAYLOAD_PASSES_COMPLETE_JSON_OWNER");
    maximum += ' ';
    fragment(maximum, 0, static_cast<int>(maximum.size()));
    require(!daik::s_inbound_rx_active && sdk::queue.count == 0,
            "OVERSIZED_PAYLOAD_NEVER_ENTERS_QUEUE");
}
void callback_epoch_cutover() {
    prepare_inbound();
    fragment(circulation_payload, 0, 7);
    daik::mqtt_circulation_reconfigure(true);
    fragment(circulation_payload, 7, static_cast<int>(circulation_payload.size()) - 7);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    daik::service_circulation_frames(adapter::cfg);
    require(!daik::s_circulation_status.has_value,
            "PREDECESSOR_FRAGMENT_EPOCH_CANNOT_SEED_SUCCESSOR");
    feed("circulation", circulation_payload.c_str());
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.has_value, "SUCCESSOR_EPOCH_ACCEPTS_ITS_OWN_CAPTURE");
}
void callback_queue_full() {
    prepare_inbound();
    for (size_t i = 0; i < daik::CIRCULATION_QUEUE_DEPTH; ++i)
        feed("circulation", circulation_payload.c_str());
    feed("circulation", R"({"power":21,"time":1700000101})");
    require(daik::s_inbound_dropped.load() == 1 && !daik::s_circulation_status.has_value,
            "QUEUE_FULL_CALLBACK_ONLY_COUNTS_DROP_WITHOUT_OWNER_STATUS_WRITE");
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.messages == daik::CIRCULATION_QUEUE_DEPTH &&
                daik::s_circulation_status.power_w == 20 && sdk::queue.count == 0,
            "QUEUE_OVERFLOW_PRESERVES_QUEUED_EVIDENCE_AND_NORMAL_DRAIN");

    // Max-size frames fill the static 3,584 B SPSC ring without padding waste; exceeding the ring
    // fails closed and advances s_inbound_dropped before wrap-around drain restores full capacity.
    std::string padded = R"({"power":22,"time":1700000102,"pad":")";
    padded.append(daik::CIRCULATION_PAYLOAD_MAX - padded.size() - 2, 'x');
    padded += "\"}";
    require(padded.size() == daik::CIRCULATION_PAYLOAD_MAX, "PADDED_MAX_FRAME_FITS_BOUND");
    for (int i = 0; i < 3; ++i) feed("circulation", padded.c_str());
    require(sdk::queue.count == 3 && daik::s_inbound_dropped.load() == 1,
            "THREE_MAX_FRAMES_FIT_SPSC_RING");
    feed("circulation", padded.c_str());
    require(sdk::queue.count == 3 && daik::s_inbound_dropped.load() == 2,
            "RING_FULL_DROPS_FOURTH_MAX_FRAME");
    daik::service_circulation_frames(adapter::cfg);
    require(sdk::queue.count == 0 &&
                daik::s_inbound_ring_consumed.load() == daik::s_inbound_ring_produced &&
                daik::s_circulation_status.power_w == 22,
            "RING_DRAIN_RELEASES_ALL_CONSUMED_BYTES");
    feed("circulation", R"({"power":24,"time":1700000103})");
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.messages == daik::CIRCULATION_QUEUE_DEPTH + 4 &&
                daik::s_circulation_status.power_w == 24,
            "RING_WRAP_PRESERVES_SUBSEQUENT_FRAME");

    // Overlapping network-heap pause owners must keep pause/withdrawal armed until the final owner
    // exits.
    daik::mqtt_transport_pause_for_network_heap();
    daik::mqtt_transport_withdraw_online_on_pause();
    daik::mqtt_transport_pause_for_network_heap();
    daik::mqtt_transport_resume_after_network_heap();
    require(daik::transport_pause_requested() &&
                (daik::s_transport_pause_state.load() & daik::TRANSPORT_PAUSE_WITHDRAW_ARMED) != 0,
            "OVERLAPPING_PAUSE_LEASE_KEEPS_WITHDRAWAL_WHILE_SECOND_OWNER_ACTIVE");
    daik::mqtt_transport_resume_after_network_heap();
    require(daik::s_transport_pause_state.load() == 0,
            "FINAL_PAUSE_OWNER_RELEASES_PAUSE_AND_WITHDRAWAL");

    // Preempted OTA acquisition between withdraw() and pause() must survive an exiting pause
    // owner without losing either pause_requested or the armed withdrawal intent.
    daik::mqtt_transport_pause_for_network_heap();
    daik::mqtt_transport_withdraw_online_on_pause();
    daik::mqtt_transport_resume_after_network_heap();
    require(!daik::transport_pause_requested() &&
                (daik::s_transport_pause_state.load() & daik::TRANSPORT_PAUSE_WITHDRAW_STAGED) != 0,
            "EXITING_OWNER_PRESERVES_STAGED_OTA_WITHDRAWAL");
    daik::mqtt_transport_pause_for_network_heap();
    require(daik::transport_pause_requested() &&
                (daik::s_transport_pause_state.load() & daik::TRANSPORT_PAUSE_WITHDRAW_ARMED) != 0,
            "PREEMPTED_OTA_ACQUIRE_PROMOTES_STAGED_WITHDRAWAL_WITHOUT_LOSS");
    daik::mqtt_ota_withdraw_online();
    require(daik::transport_pause_requested() && (daik::s_transport_pause_state.load() &
                                                  (daik::TRANSPORT_PAUSE_WITHDRAW_ARMED |
                                                   daik::TRANSPORT_PAUSE_WITHDRAW_STAGED)) == 0,
            "OTA_WITHDRAW_CONSUMES_ONLY_WITHDRAWAL_BITS");
    daik::mqtt_transport_resume_after_network_heap();
    require(daik::s_transport_pause_state.load() == 0,
            "FINAL_PREEMPTED_OTA_RESUME_CLEARS_PAUSE_STATE");
}
void callback_timestamp_order() {
    prepare_inbound();
    feed("circulation", circulation_payload.c_str());
    daik::service_circulation_frames(adapter::cfg);
    feed("circulation", R"({"power":"invalid","time":1700000101})");
    daik::service_circulation_frames(adapter::cfg);
    feed("circulation", R"({"power":21,"time":1700000099})");
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_source_time.last_unix_s == 1700000100 &&
                daik::s_circulation_status.power_w == 20 &&
                daik::s_circulation_status.error.find("backward") != std::string::npos,
            "PRODUCTION_INVALID_PAYLOAD_CANNOT_RESET_TIMESTAMP_HIGH_WATER");
    feed("circulation", R"({"power":22})", true);
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.power_w == 20 &&
                daik::s_circulation_status.error.find("Timestamp path") != std::string::npos,
            "RETAINED_WITHOUT_SOURCE_TIME_CANNOT_FABRICATE_FRESH_CIRCULATION_EVIDENCE");
}
void begin_probe(uint32_t generation, uint32_t max_age_s = 10) {
    auto& probe      = daik::s_circulation_probe;
    probe.config     = {"circulation", "power", "time", max_age_s, 100, 50, 1};
    probe.generation = generation;
    probe.active     = true;
    probe.passed     = false;
    probe.clock      = {};
    daik::s_circulation_probe_capture_generation.store(generation);
}
void probe_capture_generation() {
    prepare_inbound();
    feed("circulation", R"({"power":50,"time":1700000100})");
    begin_probe(42);
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_probe.active && !daik::s_circulation_probe.passed,
            "PRETEST_QUEUED_FRAME_CANNOT_PROVE_SUCCESSOR_TEST");
    feed("circulation", R"({"power":50,"time":1700000100})");
    daik::service_circulation_frames(adapter::cfg);
    require(daik::mqtt_circulation_test_proof_valid(42, daik::s_circulation_probe.config),
            "CURRENT_TEST_CAPTURE_PROVES_EXACT_MAPPING");
    require(!daik::mqtt_circulation_test_proof_valid(0, daik::s_circulation_probe.config),
            "ZERO_PROOF_IS_ALWAYS_REJECTED");
    begin_probe(43);
    feed("circulation", R"({"power":50,"time":1700000100})");
    begin_probe(44);
    daik::service_circulation_frames(adapter::cfg);
    require(!daik::s_circulation_probe.passed, "REPLACED_TEST_CAPTURE_CANNOT_PROVE_SUCCESSOR");
}
void probe_proof_expiry() {
    prepare_inbound();
    begin_probe(42);
    feed("circulation", R"({"power":50,"time":1700000098})", true);
    daik::service_circulation_frames(adapter::cfg);
    require(daik::mqtt_circulation_test_proof_valid(42, daik::s_circulation_probe.config),
            "FRESH_RETAINED_OBSERVATION_CAN_PROVE_CURRENT_MAPPING");
    sdk::ticks += 8000;
    require(daik::mqtt_circulation_test_proof_valid(42, daik::s_circulation_probe.config),
            "PROOF_IS_VALID_AT_EXISTING_INCLUSIVE_MAX_AGE");
    sdk::ticks += 1000;
    require(!daik::mqtt_circulation_test_proof_valid(42, daik::s_circulation_probe.config),
            "PROOF_EXPIRES_WITH_ORIGINAL_OBSERVATION");
    adapter::clock_shift_s = -10;
    require(!daik::mqtt_circulation_test_proof_valid(42, daik::s_circulation_probe.config),
            "CLOCK_ROLLBACK_CANNOT_EXTEND_ORIGINAL_PROOF_LIFETIME");
    adapter::clock_shift_s = 0;
    begin_probe(43);
    feed("circulation", R"({"power":50,"time":1700000109})");
    sdk::ticks += 11000;
    daik::service_circulation_frames(adapter::cfg);
    require(!daik::s_circulation_probe.passed, "QUEUE_DELAY_CANNOT_REFRESH_STALE_PROBE_EVIDENCE");
}
using daik::MqttCleanupDeliveryOutcome;
using daik::MqttRetirementOwner;

void cleanup_fixture() {
    daik::s_weather_cleanup_requested = false; // scoped fixture, bypasses initial migration
    // These delivery fixtures operate the encoded custom namespace after its identity boundary.
    // Preserved-node retained admission is exercised separately through real event callbacks.
    daik::s_discovery_owner_required = false;
    daik::s_discovery_owner_state    = daik::DiscoveryOwnerState::Encoded;
    daik::s_client                 = &sdk::client;
    daik::s_mtx                    = &sdk::mutex;
    daik::s_connected              = true;
    daik::s_client_running         = true;
    daik::s_mqtt_client_epoch      = 17;
    daik::s_connected_client_epoch = 17;
    daik::s_prefix                 = "homeassistant";
    daik::s_node                   = "daikin_altherma_esp32_install";
    daik::s_board                  = "daikin_abcdef";
    daik::s_base                   = "daikin-altherma-esp32-install";
    daik::s_avail                  = "daikin-altherma-esp32-install/availability";
    daik::s_x10a                   = "daikin-altherma-esp32-install/x10a";
    daik::s_retired_forecast         = "daikin-altherma-esp32-install/weather/openmeteo/forecast";
    daik::s_modbus                 = "daikin-altherma-esp32-install/modbus";
    daik::s_env3                   = "daikin-altherma-esp32-install/env3";
    daik::s_legacy_state           = "daikin-altherma-esp32-install/state";
    daik::s_retired_modbus_status  = "daikin-altherma-esp32-install/modbus/status";
    daik::s_retired_weather        = "daikin-altherma-esp32-install/weather/forecast";
    daik::s_crash                  = "daikin-altherma-esp32-install/crash";
}

void cleanup_event(int                        id,
                   MqttCleanupDeliveryOutcome outcome = MqttCleanupDeliveryOutcome::Published,
                   uint32_t                   epoch   = 17) {
    if (epoch != 17) {
        require(daik::s_source_cleanup_evidence.push({epoch, id, outcome}),
                "CLEANUP_EVIDENCE_RING_HAS_ROOM");
        return;
    }
    esp_mqtt_event_t event{};
    event.msg_id = id;
    daik::on_mqtt(nullptr, "mqtt",
                  outcome == MqttCleanupDeliveryOutcome::Published ? MQTT_EVENT_PUBLISHED
                                                                   : MQTT_EVENT_DELETED,
                  &event);
}

void reset_cleanup_trace() {
    sdk::publish_calls = 0;
    sdk::published     = {};
}

const sdk::PublishTrace* last_accepted(const std::string& topic) {
    for (int i = sdk::publish_calls - 1; i >= 0; --i)
        if (sdk::published[i].accepted && topic == sdk::published[i].topic.data())
            return &sdk::published[i];
    return nullptr;
}

int accepted_count(const std::string& topic, const char* payload);

void discovery_guard_suback(int id) {
    esp_mqtt_event_t event{};
    char             granted = 1;
    event.data               = &granted;
    event.data_len           = 1;
    event.total_data_len     = 1;
    event.msg_id             = id;
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_SUBSCRIBED, &event);
}

void discovery_guard_fixture(bool bench = true) {
    initial_config(bench ? "daikin-altherma-esp32-bench" : "daikin-altherma-esp32");
    sdk::ticks = 100;
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    sdk::on_subscribe = [](const char*, int id) {
        if (id >= 0) discovery_guard_suback(id);
    };
    daik::service_discovery_owner_guard();
    require(!daik::discovery_mutation_allowed() && sdk::subscribe_calls == 2 &&
                daik::s_discovery_owner_ack_mask == 3,
            "DISCOVERY_PREFLIGHT_MATCHES_EARLY_SUBACKS_FOR_BOTH_NAMESPACES");
    require(std::strstr(sdk::subscribed_topics[1].data(), "_modbus/+/config") != nullptr,
            "DISCOVERY_PREFLIGHT_INCLUDES_RETIRED_MODBUS_NAMESPACE");
}

std::string discovery_guard_config(bool foreign = false, bool modbus = false) {
    const std::string base = foreign ? "daikin.altherma.esp32-bench" : daik::s_base;
    const std::string node = daik::s_node + (modbus ? "_modbus" : "");
    return "{\"stat_t\":\"" + base + "/heartbeat\",\"avty_t\":\"" + base +
           "/status\",\"dev\":{\"ids\":[\"" + node + "\",\"" + daik::s_board + "\"]}}";
}

void discovery_guard_require_blocked() {
    require(daik::s_discovery_owner_state == daik::DiscoveryOwnerState::Blocked &&
                (daik::mqtt_retirement_evidence() & daik::RETIRE_OPERATOR_MIGRATION),
            "DISCOVERY_FOREIGN_OR_UNPROVEN_NAMESPACE_REQUIRES_OPERATOR_MIGRATION");
    reset_cleanup_trace();
    cleanup_witness::early_ack = true;
    const std::string retired  = daik::retired_weather_discovery_topic(
        daik::s_prefix, daik::s_node, daik::RETIRED_WEATHER_HA_SENSORS[0]);
    require(daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, retired),
            "DISCOVERY_BLOCKED_CURSOR_USES_EXPLICIT_MIGRATION_BOUNDARY");
    daik::publish_heartbeat_discovery();
    daik::publish_env3_discovery();
    daik::publish_x10a_discovery();
    daik::publish_crash();
    require(sdk::publish_calls == 0,
            "DISCOVERY_FOREIGN_NAMESPACE_BLOCKS_ALL_REPLACEMENTS_AND_TOMBSTONES");
    require(daik::mqtt_publish(daik::s_heartbeat, "{}", 0, 0, 1) && sdk::publish_calls == 1,
            "DISCOVERY_BLOCKED_NAMESPACE_KEEPS_RAW_BASE_TELEMETRY_LIVE");
    daik::s_source_cleanup = {};
    daik::s_source_cleanup.reconstruct_for_client(daik::s_connected_client_epoch.load());
    cleanup_witness::early_ack = true;
    for (size_t i = 0; i < 80; ++i) daik::service_requested_topic_cleanup(adapter::cfg);
    for (int i = 1; i < sdk::publish_calls; ++i)
        require(!daik::mqtt_discovery_namespace_topic(sdk::published[i].topic.data(),
                                                      daik::s_prefix, daik::s_node),
                "DISCOVERY_SOURCE_CLEANUP_SKIPS_FOREIGN_CONFIGS_WITHOUT_SDK_WRITE");
    require(!daik::s_source_cleanup.suppress(daik::MqttCleanupSource::Weather) &&
                !daik::s_source_cleanup.suppress(daik::MqttCleanupSource::Modbus) &&
                !daik::s_source_cleanup.suppress(daik::MqttCleanupSource::Env3),
            "DISCOVERY_MIGRATION_BOUNDARY_DOES_NOT_WEDGE_SOURCE_WITHDRAWAL");
}

void discovery_guard_case(const char* mode) {
    discovery_guard_fixture(std::strcmp(mode, "default") != 0);
    const std::string topic =
        daik::s_prefix + "/binary_sensor/" + daik::s_node + "/weather_forecast_available/config";
    if (std::strncmp(mode, "denied", 6) == 0) {
        daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
        sdk::on_subscribe = [mode](const char*, int id) {
            char grant = std::strcmp(mode, "denied_qos") == 0 ? 2 : static_cast<char>(0x80);
            esp_mqtt_event_t event{};
            event.msg_id         = id;
            event.data           = &grant;
            event.data_len       = 1;
            event.total_data_len = 1;
            if (std::strcmp(mode, "denied_missing") == 0) event.data = nullptr;
            if (std::strcmp(mode, "denied_shape") == 0) event.total_data_len = 2;
            daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_SUBSCRIBED, &event);
        };
        daik::service_discovery_owner_guard();
        require(daik::s_discovery_owner_ack_mask == 0,
                "DISCOVERY_DENIED_OR_INVALID_SUBACK_NEVER_COUNTS_AS_ADMISSION");
        discovery_guard_require_blocked();
        return;
    }
    if (std::strcmp(mode, "inflight") == 0 || std::strcmp(mode, "migration_rearm") == 0 ||
        std::strcmp(mode, "session_binding") == 0) {
        sdk::ticks += 5000;
        daik::service_discovery_owner_guard();
        require(daik::discovery_mutation_allowed(),
                "DISCOVERY_PRECEDING_SESSION_WAS_ACTUALLY_ADMITTED");
        if (std::strcmp(mode, "session_binding") == 0) {
            const uint32_t old_session = daik::s_connected_session_epoch.load();
            daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
            // Model an old task's CAS racing the new CONNECTED reset. Its session is still stale.
            daik::s_discovery_owner_admitted_session.store(old_session);
            daik::s_discovery_owner_state.store(daik::DiscoveryOwnerState::Admitted);
            require(!daik::discovery_mutation_allowed(),
                    "DISCOVERY_OLD_ADMISSION_CANNOT_AUTHORIZE_NEW_SESSION");
            daik::service_discovery_owner_guard();
            require(daik::s_discovery_owner_state == daik::DiscoveryOwnerState::Pending,
                    "DISCOVERY_STALE_ADMISSION_RACE_REARMS_FRESH_PREFLIGHT");
            return;
        }
        if (std::strcmp(mode, "inflight") == 0) {
            require(!daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                        daik::s_retirement_delivery.busy(),
                    "DISCOVERY_PRECEDING_OWNED_TOMBSTONE_RETAINS_EXACT_INFLIGHT_ITEM");
            const int id = sdk::message_id;
            feed(topic.c_str(), discovery_guard_config(true).c_str(), true);
            const int writes = sdk::publish_calls;
            require(!daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                        daik::s_retirement_delivery.busy() && sdk::publish_calls == writes,
                    "DISCOVERY_LATE_COLLISION_NEVER_SKIPS_UNCONFIRMED_INFLIGHT_SLOT");
            cleanup_event(id);
            require(daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                        !daik::s_retirement_delivery.busy(),
                    "DISCOVERY_BLOCKED_NAMESPACE_STILL_DRAINS_ITS_PREVIOUS_EXACT_PUBACK");
            discovery_guard_require_blocked();
            return;
        }
        feed(topic.c_str(), discovery_guard_config(true).c_str(), true);
        discovery_guard_require_blocked();
        daik::s_legacy_fixed_retracted = true;
        daik::s_legacy_fixed_step      = 3;
        daik::s_stale_values_profile   = "previous";
        daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
        daik::service_discovery_owner_guard();
        sdk::ticks += 5000;
        daik::service_discovery_owner_guard();
        daik::service_discovery_admission_reset();
        require(daik::discovery_mutation_allowed() && !daik::s_discovery_owner_skipped &&
                    !daik::s_legacy_fixed_retracted && daik::s_legacy_fixed_step == 0 &&
                    daik::s_stale_values_profile.empty() && daik::s_periodic_discovery_pending,
                "DISCOVERY_OPERATOR_MIGRATION_READMISSION_REPLAYS_SKIPPED_LEDGERS");
        return;
    }
    if (std::strcmp(mode, "clean") == 0 || std::strcmp(mode, "default") == 0) {
        sdk::ticks += 4999;
        daik::service_discovery_owner_guard();
        require(!daik::discovery_mutation_allowed(),
                "DISCOVERY_CLEAN_REPLAY_WAITS_FULL_QUIET_BOUND");
        sdk::ticks += 1;
        daik::service_discovery_owner_guard();
        require(daik::discovery_mutation_allowed(),
                "DISCOVERY_EMPTY_BROKER_ADMITS_ONLY_AFTER_BOTH_SUBACKS_AND_QUIET");
        reset_cleanup_trace();
        daik::publish_env3_discovery();
        require(sdk::publish_calls == daik::ENV3_HA_SENSOR_COUNT,
                "DISCOVERY_ADMITTED_NAMESPACE_STILL_PUBLISHES_OWNED_CONFIGS");
        cleanup_witness::early_ack = true;
        require(daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                    accepted_count(topic, "") == 1,
                "DISCOVERY_ADMITTED_NAMESPACE_STILL_RETIRES_OWNED_CONFIG_WITH_PUBACK");
        return;
    }
    if (std::strcmp(mode, "owned_fragment") == 0 || std::strcmp(mode, "gap") == 0 ||
        std::strcmp(mode, "reconnect") == 0) {
        const auto       payload = discovery_guard_config();
        esp_mqtt_event_t event{};
        event.topic          = const_cast<char*>(topic.data());
        event.topic_len      = static_cast<int>(topic.size());
        event.data           = const_cast<char*>(payload.data());
        event.data_len       = 12;
        event.total_data_len = static_cast<int>(payload.size());
        event.retain         = 1;
        daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DATA, &event);
        sdk::ticks += 6000;
        daik::service_discovery_owner_guard();
        require(!daik::discovery_mutation_allowed(),
                "DISCOVERY_PARTIAL_REPLAY_CANNOT_ADMIT_AFTER_QUIET");
        if (std::strcmp(mode, "reconnect") == 0) {
            daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DISCONNECTED, nullptr);
            daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
            require(!daik::s_discovery_owner_fragment_pending &&
                        !daik::discovery_mutation_allowed(),
                    "DISCOVERY_RECONNECT_DISCARDS_PARTIAL_FRAME_AND_REARMS_AUTHORITY");
            daik::service_discovery_owner_guard();
            require(daik::s_discovery_owner_ack_mask == 3 && sdk::subscribe_calls == 4,
                    "DISCOVERY_RECONNECT_REQUIRES_FRESH_MATCHING_SUBACKS");
            sdk::ticks += 5000;
            daik::service_discovery_owner_guard();
            require(daik::discovery_mutation_allowed(),
                    "DISCOVERY_RECONNECT_CLEAN_REPLAY_READMITS");
            feed(topic.c_str(), discovery_guard_config(true).c_str(), false);
            discovery_guard_require_blocked();
            return;
        }
        event.topic               = nullptr;
        event.topic_len           = 0;
        event.current_data_offset = std::strcmp(mode, "gap") == 0 ? 13 : 12;
        event.data                = const_cast<char*>(payload.data() + 12);
        event.data_len            = static_cast<int>(payload.size() - 12);
        daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DATA, &event);
        if (std::strcmp(mode, "gap") == 0) {
            discovery_guard_require_blocked();
            return;
        }
        sdk::ticks += 5000;
        daik::service_discovery_owner_guard();
        require(daik::discovery_mutation_allowed(),
                "DISCOVERY_COMPLETE_OWNED_FRAGMENTED_REPLAY_ADMITS");
        return;
    }
    if (std::strcmp(mode, "suback") == 0) {
        daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
        sdk::on_subscribe                             = {};
        sdk::subscribe_failures[sdk::subscribe_calls] = true;
        daik::service_discovery_owner_guard();
        require(daik::s_discovery_owner_sub_ids[0] < 0,
                "DISCOVERY_REJECTED_SUBSCRIPTION_RETAINS_PENDING_OWNER");
        sdk::ticks += 10000;
        daik::service_discovery_owner_guard();
        discovery_guard_suback(9999);
        daik::service_discovery_owner_guard();
        require(!daik::discovery_mutation_allowed() && daik::s_discovery_owner_ack_mask == 0,
                "DISCOVERY_NO_ELAPSED_TIMEOUT_ADMITS_WITHOUT_MATCHING_SUBACKS");
        discovery_guard_suback(daik::s_discovery_owner_sub_ids[0]);
        discovery_guard_suback(daik::s_discovery_owner_sub_ids[1]);
        daik::service_discovery_owner_guard();
        require(!daik::discovery_mutation_allowed(),
                "DISCOVERY_QUIET_CLOCK_STARTS_AFTER_MATCHED_ACKS");
        sdk::ticks += 5000;
        daik::service_discovery_owner_guard();
        require(daik::discovery_mutation_allowed(),
                "DISCOVERY_RETRY_AND_DELAYED_ACK_CAN_COMPLETE_WITHIN_TOTAL_BOUND");
        daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
        daik::service_discovery_owner_guard();
        sdk::ticks += 30000;
        daik::service_discovery_owner_guard();
        discovery_guard_require_blocked();
        return;
    }
    if (std::strcmp(mode, "oversize") == 0) {
        const std::string payload(daik::DISCOVERY_OWNER_PAYLOAD_MAX + 1, 'x');
        feed(topic.c_str(), payload.c_str(), true);
    } else if (std::strcmp(mode, "count") == 0) {
        const auto payload = discovery_guard_config();
        for (uint32_t i = 0; i <= daik::DISCOVERY_OWNER_CONFIG_MAX; ++i)
            feed(topic.c_str(), payload.c_str(), true);
    } else if (std::strcmp(mode, "invalid") == 0) {
        feed(topic.c_str(), "{\"stat_t\":\"daikin-altherma-esp32-bench/heartbeat\",\"dev\":null}",
             true);
    } else if (std::strcmp(mode, "descendant") == 0 ||
               std::strcmp(mode, "availability_descendant") == 0) {
        const bool        state_foreign = std::strcmp(mode, "descendant") == 0;
        const std::string payload =
            "{\"stat_t\":\"" + daik::s_base + (state_foreign ? "/温度/heartbeat" : "/heartbeat") +
            "\",\"avty_t\":\"" + daik::s_base + (state_foreign ? "/status" : "/温度/status") +
            "\",\"dev\":{\"ids\":[\"" + daik::s_node + "\"]}}";
        feed(topic.c_str(), payload.c_str(), true);
    } else {
        std::string actual_topic = topic;
        if (std::strcmp(mode, "heartbeat") == 0)
            actual_topic = daik::s_prefix + "/sensor/" + daik::s_node + "/device_time/config";
        if (std::strcmp(mode, "unknown") == 0)
            actual_topic =
                daik::s_prefix + "/sensor/" + daik::s_node + "/unknown_historical_object/config";
        const bool modbus = std::strcmp(mode, "modbus") == 0;
        if (modbus)
            actual_topic = daik::s_prefix + "/sensor/" + daik::s_node + "_modbus/flow/config";
        const auto payload           = discovery_guard_config(true, modbus);
        const int  parses_before     = json_witness::parses,
                  allocations_before = json_witness::allocations;
        sdk::fail_next_new           = true;
        feed(actual_topic.c_str(), payload.c_str(), true);
        require(sdk::fail_next_new && json_witness::parses == parses_before &&
                    json_witness::allocations == allocations_before,
                "DISCOVERY_EVENT_OWNERSHIP_PARSE_NEVER_ALLOCATES_CPP_OR_CJSON");
        sdk::fail_next_new = false;
    }
    discovery_guard_require_blocked();
}

void discovery_guard_retry_abandon(bool stop) {
    discovery_guard_fixture();
    require(daik::start_current_client(), "DISCOVERY_RETRY_FIXTURE_STARTS_REAL_TRANSPORT_ADAPTER");
    daik::service_discovery_owner_guard();
    sdk::ticks += 5000;
    daik::service_discovery_owner_guard();
    const std::string topic =
        daik::s_prefix + "/binary_sensor/" + daik::s_node + "/weather_forecast_available/config";
    require(!daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                daik::s_retirement_delivery.in_flight(),
            "DISCOVERY_RETRY_FIXTURE_QUEUES_OWNED_EXACT_DISCOVERY");
    const int id = sdk::message_id;
    feed(topic.c_str(), discovery_guard_config(true).c_str(), true);
    const int writes = sdk::publish_calls;
    daik::service_requested_topic_cleanup(adapter::cfg);
    require(sdk::publish_calls == writes && !daik::s_source_cleanup.in_flight() &&
                daik::s_retirement_delivery.in_flight(),
            "DISCOVERY_RETRY_LIVE_ITEM_STILL_PROTECTS_GLOBAL_CLEANUP_SLOT");
    if (stop) {
        daik::mqtt_transport_pause_for_network_heap();
        daik::mqtt_transport_pause_if_requested();
        require(sdk::stop_calls == 1 && !daik::s_client_running &&
                    !daik::s_retirement_delivery.in_flight() && daik::s_retirement_delivery.busy(),
                "DISCOVERY_RETRY_STOP_JOINS_TRANSPORT_BEFORE_RELEASING_MESSAGE_ID");
    } else {
        cleanup_event(id, MqttCleanupDeliveryOutcome::Deleted);
        daik::service_source_cleanup_evidence();
        require(!daik::s_retirement_delivery.in_flight() && daik::s_retirement_delivery.busy(),
                "DISCOVERY_RETRY_DELETED_EVENT_RETAINS_UNCONFIRMED_OWNER");
    }
    require(
        daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
            !daik::s_retirement_delivery.busy() && sdk::publish_calls == writes &&
            !daik::s_retirement_delivery.take_confirmed(MqttRetirementOwner::PeriodicDiscovery) &&
            daik::s_discovery_owner_skipped &&
            (daik::mqtt_retirement_evidence() & daik::RETIRE_OPERATOR_MIGRATION),
        "DISCOVERY_BLOCKED_RETRY_ABANDONS_EXACT_OWNER_WITHOUT_WRITE_OR_FAKE_PUBACK");
    if (stop) {
        const std::string foreign = discovery_guard_config(true);
        sdk::on_subscribe         = [&topic, &foreign](const char* filter, int sub_id) {
            if (sub_id < 0) return;
            discovery_guard_suback(sub_id);
            if (daik::s_discovery_owner_filters[0] == filter)
                feed(topic.c_str(), foreign.c_str(), true);
        };
        daik::mqtt_transport_resume_after_network_heap();
        require(daik::start_current_client(), "DISCOVERY_RETRY_STOP_RESTARTS_SAME_CLIENT");
        daik::service_discovery_owner_guard();
        require(daik::s_discovery_owner_state == daik::DiscoveryOwnerState::Blocked,
                "DISCOVERY_RETRY_STOP_REPLAYS_FOREIGN_CONFIG_BEFORE_NEW_DISCOVERY");
    }
    reset_cleanup_trace();
    cleanup_witness::early_ack = true;
    for (int cycles = 0; cycles < 80; ++cycles) daik::service_requested_topic_cleanup(adapter::cfg);
    require(accepted_count(daik::s_retired_forecast, "") == 1 &&
                accepted_count(daik::s_modbus, "") == 1 && accepted_count(daik::s_env3, "") == 1 &&
                !daik::s_source_cleanup.suppress(daik::MqttCleanupSource::Weather) &&
                !daik::s_source_cleanup.suppress(daik::MqttCleanupSource::Modbus) &&
                !daik::s_source_cleanup.suppress(daik::MqttCleanupSource::Env3),
            "DISCOVERY_BLOCKED_RETRY_RELEASE_UNBLOCKS_ALL_RAW_SOURCE_WITHDRAWALS");
    for (int i = 0; i < sdk::publish_calls; ++i)
        require(!daik::mqtt_discovery_namespace_topic(sdk::published[i].topic.data(),
                                                      daik::s_prefix, daik::s_node),
                "DISCOVERY_BLOCKED_RETRY_NEVER_REQUEUES_FOREIGN_CONFIG_DELETION");
    sdk::on_subscribe = [](const char*, int sub_id) {
        if (sub_id >= 0) discovery_guard_suback(sub_id);
    };
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DISCONNECTED, nullptr);
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    daik::service_discovery_owner_guard();
    sdk::ticks += 5000;
    daik::service_discovery_owner_guard();
    daik::service_discovery_admission_reset();
    require(daik::discovery_mutation_allowed() && !daik::s_discovery_owner_skipped &&
                daik::s_periodic_discovery_pending && !daik::s_legacy_fixed_retracted,
            "DISCOVERY_ABANDONED_CURSOR_REARMS_AFTER_ACTUAL_CLEAN_ADMISSION");
}

void discovery_guard_retry_protected() {
    discovery_guard_fixture();
    sdk::ticks += 5000;
    daik::service_discovery_owner_guard();
    const std::string topic = daik::s_prefix + "/sensor/" + daik::s_node + "/device_time/config";
    require(!daik::retire_exact_topic(MqttRetirementOwner::LegacyFixed, topic),
            "DISCOVERY_PROTECTED_FIXTURE_STARTS_HELD_DISCOVERY_CURSOR");
    const int id = sdk::message_id;
    feed(topic.c_str(), discovery_guard_config(true).c_str(), true);
    require(!daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                daik::s_retirement_delivery.owner() == MqttRetirementOwner::LegacyFixed &&
                daik::s_retirement_delivery.in_flight() &&
                daik::s_retirement_delivery.msg_id() == id,
            "DISCOVERY_ABANDON_NEVER_RELEASES_DIFFERENT_LIVE_OWNER");
    cleanup_event(id);
    require(!daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                daik::s_retirement_delivery.owner() == MqttRetirementOwner::LegacyFixed &&
                daik::s_retirement_delivery.busy() && !daik::s_retirement_delivery.in_flight(),
            "DISCOVERY_ABANDON_NEVER_CONSUMES_DIFFERENT_CONFIRMED_OWNER");
    require(daik::retire_exact_topic(MqttRetirementOwner::LegacyFixed, topic) &&
                !daik::s_retirement_delivery.busy() && !daik::s_discovery_owner_skipped,
            "DISCOVERY_MATCHING_REAL_PUBACK_IS_DRAINED_BEFORE_MIGRATION_SKIP");
    require(!daik::retire_exact_topic(MqttRetirementOwner::LegacyProbe, daik::s_legacy_state),
            "DISCOVERY_BLOCKED_RAW_PROBE_REMAINS_AN_INDEPENDENT_RETIREMENT");
    cleanup_event(sdk::message_id, MqttCleanupDeliveryOutcome::Deleted);
    require(!daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                daik::s_retirement_delivery.owner() == MqttRetirementOwner::LegacyProbe &&
                !daik::s_retirement_delivery.in_flight() && daik::s_retirement_delivery.busy(),
            "DISCOVERY_MIGRATION_NEVER_ABANDONS_RETRYABLE_RAW_TOPIC_PROBE");
    const int writes = sdk::publish_calls;
    require(!daik::retire_exact_topic(MqttRetirementOwner::LegacyProbe, daik::s_legacy_state) &&
                sdk::publish_calls == writes + 1 && daik::s_retirement_delivery.in_flight(),
            "DISCOVERY_BLOCKED_RAW_PROBE_RETRIES_ITS_OWN_EXACT_TOPIC");
    cleanup_event(sdk::message_id);
    require(daik::retire_exact_topic(MqttRetirementOwner::LegacyProbe, daik::s_legacy_state),
            "DISCOVERY_BLOCKED_RAW_PROBE_STILL_REQUIRES_ITS_REAL_PUBACK");
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    daik::service_discovery_owner_guard();
    sdk::ticks += 5000;
    daik::service_discovery_owner_guard();
    require(!daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic),
            "DISCOVERY_PENDING_FIXTURE_QUEUES_CURRENT_OWNED_CURSOR");
    cleanup_event(sdk::message_id, MqttCleanupDeliveryOutcome::Deleted);
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    require(!daik::retire_exact_topic(MqttRetirementOwner::PeriodicDiscovery, topic) &&
                daik::s_retirement_delivery.busy() && !daik::s_retirement_delivery.in_flight() &&
                !daik::s_discovery_owner_skipped,
            "DISCOVERY_PENDING_ADMISSION_NEVER_ABANDONS_RETRYABLE_CURSOR");
}

void discovery_guard_retry_legacy_fixed() {
    discovery_guard_fixture();
    sdk::ticks += 5000;
    daik::service_discovery_owner_guard();
    require(!daik::retract_legacy_fixed() && daik::s_legacy_fixed_step == 0 &&
                daik::s_retirement_delivery.owner() == MqttRetirementOwner::LegacyFixed &&
                daik::s_retirement_delivery.in_flight(),
            "DISCOVERY_LEGACY_FIXED_HOLDS_ITS_UNCHANGED_EXACT_CURSOR");
    const std::string held = sdk::published[0].topic.data();
    require(daik::mqtt_discovery_namespace_topic(held, daik::s_prefix, daik::s_node),
            "DISCOVERY_LEGACY_FIXED_ACTUAL_CURSOR_IS_DISCOVERY_NOT_RAW_STATE");
    feed(held.c_str(), discovery_guard_config(true).c_str(), true);
    cleanup_event(sdk::message_id, MqttCleanupDeliveryOutcome::Deleted);
    require(daik::retract_legacy_fixed() && daik::s_legacy_fixed_retracted &&
                !daik::s_retirement_delivery.busy() && daik::s_discovery_owner_skipped &&
                sdk::publish_calls == 1,
            "DISCOVERY_BLOCKED_EXPIRED_LEGACY_FIXED_CURSOR_IS_MIGRATION_SKIPPED");
}

std::string discovery_owned_input_payload(const std::string& fields) {
    std::string payload = discovery_guard_config();
    payload.pop_back();
    payload += ',';
    payload += fields;
    payload += '}';
    return payload;
}

void discovery_guard_ingress_burst() {
    discovery_guard_fixture();
    adapter::clock_shift_s = 100; // source fixture time, independent of the preflight's short clock
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    const std::string owned = discovery_guard_config();
    for (int phase = 0; phase < 2; ++phase) {
        const uint32_t drops_before = daik::s_inbound_dropped.load();
        for (int i = 0, input = 0; i < 159; ++i) {
            const std::string topic = daik::s_prefix + "/sensor/" + daik::s_node + "/fixture_" +
                                      std::to_string(i) + "/config";
            const int parses_before = json_witness::parses;
            sdk::fail_next_new      = true;
            feed(topic.c_str(), owned.c_str(), true);
            require(sdk::fail_next_new && json_witness::parses == parses_before,
                    "DISCOVERY_INGRESS_FILTER_AND_OWNERSHIP_CALLBACK_ALLOCATE_NOTHING");
            sdk::fail_next_new = false;
            if (i == 10 || i == 60 || i == 100) {
                const std::string time = std::to_string(1700000100 + phase * 3 + input);
                const std::string power =
                    "{\"power\":" + std::to_string(40 + input * 10) + ",\"time\":" + time + '}';
                feed("circulation", power.c_str());
                ++input;
            }
        }
        require(sdk::queue.count == 3 && daik::s_inbound_dropped.load() == drops_before,
                "DISCOVERY_159_CONFIG_BURST_NEVER_DISPLACES_THREE_INTERLEAVED_INPUTS");
        daik::service_circulation_frames(adapter::cfg);
        require(daik::s_circulation_status.messages == static_cast<uint32_t>((phase + 1) * 3) &&
                    daik::s_circulation_status.power_w == 60 &&
                    daik::s_circulation_status.errors == 0 &&
                    daik::s_circulation_status.source_unix_s == 1700000102 + phase * 3,
                "DISCOVERY_BURST_PRESERVES_CIRCULATION_VALUE_AND_SOURCE_TIMESTAMP_ORDER");
        if (phase == 0) {
            sdk::ticks += 5000;
            daik::service_discovery_owner_guard();
            require(daik::discovery_mutation_allowed(),
                    "DISCOVERY_INPUT_ISOLATION_APPLIES_DURING_PREFLIGHT_AND_OWN_REANNOUNCEMENT");
        }
    }
}

void discovery_guard_ingress_exact() {
    discovery_guard_fixture();
    adapter::clock_shift_s                  = 100;
    const std::string                prefix = daik::s_prefix + "/sensor/" + daik::s_node + '/';
    const std::array<std::string, 2> topics{prefix + "circulation/config", prefix + "probe/config"};
    const std::array<std::string, 2> payloads{
        discovery_owned_input_payload("\"power\":55,\"time\":1700000100"),
        discovery_owned_input_payload("\"power\":60,\"time\":1700000100")};
    adapter::cfg.circulation_topic              = topics[0];
    sdk::on_subscribe                           = [&topics, &payloads](const char* topic, int id) {
        if (id < 0) return;
        for (size_t i = 0; i < topics.size(); ++i) {
            if (topics[i] != topic) continue;
            const int parses_before = json_witness::parses;
            sdk::fail_next_new      = true;
            feed(topic, payloads[i].c_str(), true);
            require(sdk::fail_next_new && json_witness::parses == parses_before,
                                              "DISCOVERY_EXACT_INPUT_CALLBACK_BORROWS_BINDINGS_WITHOUT_ALLOCATING");
            sdk::fail_next_new = false;
        }
    };
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    require(sdk::queue.count == 1,
            "DISCOVERY_EXACT_SAVED_CIRCULATION_RECEIVES_EARLY_RETAINED_DATA");
    begin_probe(42);
    daik::s_circulation_probe.config.topic = topics[1];
    daik::service_circulation_probe_subscription(adapter::cfg);
    require(sdk::queue.count == 2, "DISCOVERY_EXACT_ACTIVE_PROBE_RECEIVES_EARLY_RETAINED_DATA");
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.has_value && daik::s_circulation_status.power_w == 55 &&
                daik::s_circulation_status.messages == 1 && daik::s_circulation_probe.passed,
            "DISCOVERY_EXACT_SAVED_WITNESS_AND_PROBE_KEEP_DISTINCT_SOURCE_OWNERS");
    require(daik::s_inbound_dropped.load() == 0 && sdk::queue.count == 0 && sdk::locks == 0 &&
                sdk::takes == sdk::gives,
            "DISCOVERY_EXPLICIT_INPUT_LIFECYCLE_RELEASES_QUEUE_AND_RAII_LOCK");
}

void discovery_guard_ingress_epoch() {
    discovery_guard_fixture();
    adapter::clock_shift_s  = 100;
    const std::string topic   = daik::s_prefix + "/sensor/" + daik::s_node + "/circulation/config";
    const std::string payload = discovery_owned_input_payload("\"power\":20,\"time\":1700000100");
    adapter::cfg.circulation_topic = topic;
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    feed(topic.c_str(), payload.c_str());
    require(sdk::queue.count == 1, "DISCOVERY_APPLIED_EXACT_INPUT_IS_CAPTURED");
    daik::service_circulation_frames(adapter::cfg);
    daik::mqtt_circulation_reconfigure(true);
    feed(topic.c_str(), payload.c_str());
    require(sdk::queue.count == 0 && !daik::s_circulation_status.has_value,
            "DISCOVERY_WITHDRAWN_INPUT_EPOCH_CANNOT_CONSUME_QUEUE_OR_RESTORE_OLD_VALUE");
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    feed(topic.c_str(), payload.c_str());
    daik::service_circulation_frames(adapter::cfg);
    require(daik::s_circulation_status.has_value,
            "DISCOVERY_CURRENT_SUCCESSOR_BINDING_RECEIVES_OWN_INPUT");
    adapter::cfg.diagnostics_enabled = false;
    daik::mqtt_circulation_reconfigure(true);
    daik::service_circulation_subscription(adapter::cfg,
                                           daik::s_circulation_requested_epoch.load());
    feed(topic.c_str(), payload.c_str());
    require(sdk::queue.count == 0 && !daik::s_circulation_status.has_value,
            "DISCOVERY_DISABLED_SAVED_MAPPING_IS_NOT_INGRESS_AUTHORITY");
}

void discovery_guard_crash_task(bool notable) {
    initial_config("daikin-altherma-esp32-bench");
    if (notable) {
        adapter::live_crash.reason   = static_cast<uint32_t>(daik::CrashReason::PANIC);
        adapter::live_crash.coredump = true;
    }
    cleanup_witness::early_ack = true;
    sdk::on_subscribe          = [notable](const char* topic, int id) {
        if (id < 0) return;
        if (std::strstr(topic, "/+/config")) {
            discovery_guard_suback(id);
            if (!std::strstr(topic, "_modbus/")) {
                const std::string foreign =
                    daik::s_prefix + "/sensor/" + daik::s_node + "/device_time/config";
                feed(foreign.c_str(), discovery_guard_config(true).c_str(), true);
            }
        } else if (!notable && daik::s_crash == topic) {
            feed(topic, "{\"coredump\":true}", true);
        }
    };
    sdk::on_delay = [notable](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 1) feed("circulation", R"({"power":20,"time":1700000100})");
        if (sdk::delays < 46) return;
        require(daik::s_discovery_owner_state == daik::DiscoveryOwnerState::Blocked &&
                    !daik::discovery_mutation_allowed(),
                "DISCOVERY_TASK_REAL_FOREIGN_REPLAY_BLOCKS_HA_PERMISSION");
        const auto* crash = last_accepted(daik::s_crash);
        if (notable)
            require(crash && crash->length > 0 &&
                        std::strstr(crash->payload.data(), "\"coredump\":true"),
                    "DISCOVERY_BLOCKED_TASK_STILL_PUBLISHES_CURRENT_NOTABLE_RAW_CRASH");
        else
            require(crash && crash->length == 0 && crash->enqueued && crash->qos == 1 &&
                        !daik::s_crash_probe_active && !daik::s_retirement_delivery.busy(),
                    "DISCOVERY_BLOCKED_NORMAL_BOOT_STILL_ACK_CLEANS_OLD_RAW_CRASH");
        require(last_accepted(daik::s_heartbeat) && last_accepted(daik::s_avail) &&
                    daik::s_circulation_status.has_value && daik::s_circulation_status.subscribed,
                "DISCOVERY_BLOCKED_TASK_KEEP_HEARTBEAT_AVAILABILITY_AND_INBOUND_LIVE");
        for (int i = 0; i < sdk::publish_calls; ++i)
            require(!daik::mqtt_discovery_namespace_topic(sdk::published[i].topic.data(),
                                                          daik::s_prefix, daik::s_node),
                    "DISCOVERY_BLOCKED_TASK_NEVER_MUTATES_FOREIGN_HA_NAMESPACE");
        throw StopTask{};
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}
int accepted_count(const std::string& topic, const char* payload = nullptr) {
    int count = 0;
    for (int i = 0; i < sdk::publish_calls; ++i) {
        const auto& row = sdk::published[i];
        if (row.accepted && topic == row.topic.data() &&
            (!payload || std::strcmp(payload, row.payload.data()) == 0))
            ++count;
    }
    return count;
}
void independent_sources_fixture() {
    adapter::cfg.env3_enabled    = true;
    adapter::cfg.board_user_set  = true;
    adapter::cfg.board_preset_id = daik::BoardPresetId::M5StackAtomS3Lite;
    adapter::modbus_enabled = adapter::modbus_live = true;
    adapter::modbus_generation                     = 8;
    daik::CachedValue row;
    row.modbus_definition = 1;
    row.off               = daik::def::homehub_definition(row.modbus_definition)->offset;
    row.value             = "1";
    adapter::modbus_values.push_back(row);
    adapter::env.fresh = adapter::env.connected = true;
    adapter::env.temperature_c                  = 17.25f;
    adapter::env.humidity_pct                   = 43;
    adapter::env.pressure_hpa                   = 1000;
    adapter::env.samples                        = 7;
    adapter::live_crash.reason   = static_cast<uint32_t>(daik::CrashReason::PANIC);
    adapter::live_crash.coredump = true;
    cleanup_witness::early_ack   = true;
    initial_config();
    // Inbound observations are independent of the X10A owner too.
    feed("circulation", R"({"power":20,"time":1700000100})");
}
void require_independent_fresh() {
    const auto* mb  = last_accepted(daik::s_modbus);
    const auto* env = last_accepted(daik::s_env3);
    require(mb && mb->length > 2 && mb->retain == 1,
            "NEVER_SEEN_X10A_PUBLISHES_TYPED_HOMEHUB_STATE");
    require(env && std::strstr(env->payload.data(), "\"temperature_c\":17.25") && env->retain == 1,
            "NEVER_SEEN_X10A_PUBLISHES_FRESH_ENV_STATE");
    require(last_accepted(daik::s_heartbeat) && last_accepted(daik::s_crash),
            "NEVER_SEEN_X10A_PUBLISHES_HEARTBEAT_AND_CRASH");
    const auto* forecast = last_accepted(daik::s_retired_forecast);
    require(forecast && forecast->length == 0 && forecast->retain == 1 && forecast->qos == 1 &&
                forecast->enqueued,
            "STARTUP_RETRACTS_RETIRED_FORECAST_WITH_TRACKED_TOMBSTONE");
    require(daik::s_circulation_status.has_value && daik::s_circulation_status.subscribed,
            "NEVER_SEEN_X10A_SERVICES_CIRCULATION_SUBSCRIPTION");
}
void transport_source_lifecycle() {
    independent_sources_fixture();
    int x10a_seed_count = 0;
    sdk::on_delay       = [&](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 45) {
            require_independent_fresh();
            require(accepted_count(daik::s_avail, "online") == 1 &&
                              accepted_count(daik::s_x10a_avail, "offline") == 1 &&
                              !last_accepted(daik::s_x10a),
                          "NEVER_SEEN_SOURCE_OFFLINE_TRANSPORT_ONLINE");
            require(std::strcmp(sdk::will_topic, daik::s_avail.c_str()) == 0 &&
                              std::strcmp(sdk::will_payload, "offline") == 0 && sdk::will_qos == 1 &&
                              sdk::will_retain == 1,
                          "INITIAL_TRANSPORT_ARMS_RETAINED_OFFLINE_LWT");
            adapter::cfg.profile = "altherma_gshp2";
            daik::s_stale_values_profile =
                adapter::cfg.profile; // earlier frozen cleanup is acknowledged
            adapter::hp.connected    = true;
            adapter::hp.last_ok_s    = 0;
            adapter::x10a_payload    = R"({"hydronic":{"flow_rate":9.0}})";
            adapter::x10a_generation = 11;
        } else if (sdk::delays == 46) {
            const auto* seed   = last_accepted(daik::s_x10a);
            const auto* online = last_accepted(daik::s_x10a_avail);
            require(seed && seed->length > 2 && online &&
                              std::strcmp(online->payload.data(), "online") == 0 && seed < online,
                          "SOURCE_ONLINE_FOLLOWS_ACCEPTED_FRESH_STATE_SEED");
            require(sdk::start_calls == 1 && sdk::init_calls == 1 && sdk::stop_calls == 0 &&
                              sdk::destroy_calls == 0,
                          "FIRST_X10A_EVIDENCE_KEEPS_SAME_LWT_TRANSPORT");
            x10a_seed_count       = accepted_count(daik::s_x10a);
            adapter::hp.connected = false;
            adapter::hp.last_ok_s = 14;
            adapter::x10a_payload.clear(); // a real empty sweep retains no new JSON
        } else if (sdk::delays == 47) {
            require(accepted_count(daik::s_x10a) == x10a_seed_count &&
                              std::strcmp(last_accepted(daik::s_x10a_avail)->payload.data(), "online") ==
                                  0,
                          "FOURTEEN_SECOND_EMPTY_SWEEP_NEITHER_FLAPS_NOR_RETAINS_EMPTY_X10A");
            adapter::hp.last_ok_s = 15;
            adapter::env.samples++;
            adapter::modbus_values[0].value = "2";
            adapter::modbus_generation++;
        } else if (sdk::delays == 48) {
            require(accepted_count(daik::s_x10a_avail, "offline") == 2 &&
                              accepted_count(daik::s_avail, "online") == 1 &&
                              accepted_count(daik::s_avail, "offline") == 0,
                          "EXACT_FIFTEEN_SECOND_OUTAGE_WITHDRAWS_ONLY_SOURCE");
            require(accepted_count(daik::s_modbus) >= 2 && accepted_count(daik::s_env3) >= 2,
                          "X10A_OUTAGE_CONTINUES_INDEPENDENT_SOURCE_PUBLICATION");
            adapter::hp.connected = true;
            adapter::hp.last_ok_s = 0;
            adapter::x10a_payload = R"({"hydronic":{"flow_rate":9.0}})";
        } else if (sdk::delays == 49) {
            require(accepted_count(daik::s_x10a) == x10a_seed_count + 1 &&
                              accepted_count(daik::s_x10a_avail, "online") == 2,
                          "RECOVERY_RESEEDS_UNCHANGED_REVISION_BEFORE_SOURCE_ONLINE");
            adapter::modbus_live = false;
            adapter::env.fresh   = false;
        } else if (sdk::delays == 50) {
            require(std::strcmp(last_accepted(daik::s_modbus)->payload.data(), "{}") == 0,
                          "HOMEHUB_EXPIRY_WITHOUT_REVISION_WITHDRAWS_RETAINED_VALUES");
            require(!std::strstr(last_accepted(daik::s_env3)->payload.data(), "temperature_c") &&
                              std::strstr(last_accepted(daik::s_env3)->payload.data(), "samples"),
                          "ENV_EXPIRY_WITHOUT_NEW_SAMPLE_WITHDRAWS_ONLY_READINGS");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}
void independent_source_reconnect() {
    independent_sources_fixture();
    sdk::on_delay = [](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 45) {
            require_independent_fresh();
            adapter::modbus_live = false;
            adapter::env.fresh   = false;
            daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DISCONNECTED, nullptr);
            daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
        } else if (sdk::delays == 46) {
            require(accepted_count(daik::s_avail, "online") == 2 &&
                        accepted_count(daik::s_x10a_avail, "offline") == 2 &&
                        accepted_count(daik::s_x10a_avail, "online") == 0,
                    "RECONNECT_RESEEDS_TRANSPORT_WITHOUT_FABRICATING_X10A_FRESHNESS");
            require(std::strcmp(last_accepted(daik::s_modbus)->payload.data(), "{}") == 0 &&
                        !std::strstr(last_accepted(daik::s_env3)->payload.data(), "temperature_c"),
                    "RECONNECT_CANNOT_RESEED_STALE_AUXILIARY_VALUES");
            require(sdk::init_calls == 1 && sdk::destroy_calls == 0 && sdk::start_calls == 1,
                    "BROKER_RECONNECT_PRESERVES_SINGLE_CLIENT_IDENTITY");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}
void independent_source_cutover() {
    independent_sources_fixture();
    int  mb_before = 0, env_before = 0;
    bool peer_started = false, peer_completed = false;
    sdk::on_delay = [&](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 45) {
            require_independent_fresh();
            mb_before                 = accepted_count(daik::s_modbus);
            env_before                = accepted_count(daik::s_env3);
            adapter::modbus_enabled   = false;
            adapter::cfg.env3_enabled = false;
            daik::mqtt_request_modbus_cleanup();
            cleanup_witness::early_ack = false;
        } else if (sdk::delays > 45 && !peer_started) {
            require(accepted_count(daik::s_modbus) - mb_before <= 1 &&
                        accepted_count(daik::s_env3) - env_before <= 1,
                    "DISABLED_SOURCES_CANNOT_RECREATE_RETAINED_EMPTY_OR_STALE_STATE");
            if (daik::s_source_cleanup.in_flight())
                cleanup_event(daik::s_source_cleanup.in_flight_id(),
                              MqttCleanupDeliveryOutcome::Published,
                              daik::s_mqtt_client_epoch.load());
            if (daik::s_modbus_disabled_cleaned && daik::s_env3_disabled_cleaned) {
                require(last_accepted(daik::s_modbus)->length == 0 &&
                            last_accepted(daik::s_env3)->length == 0,
                        "INDEPENDENT_DISABLE_FINISHES_ONLY_AFTER_SOURCE_CLEANUP_PUBACK");
                peer_started            = true;
                adapter::modbus_enabled = true;
                adapter::modbus_live    = false;
                daik::mqtt_request_modbus_cleanup();
                cleanup_witness::early_ack = true;
            }
        } else if (peer_started && !peer_completed &&
                   !daik::s_source_cleanup.suppress(daik::MqttCleanupSource::Modbus)) {
            // Completed-this-cycle is still suppressed; the next cycle may expose B's absence.
            if (last_accepted(daik::s_modbus)->length != 0) {
                require(std::strcmp(last_accepted(daik::s_modbus)->payload.data(), "{}") == 0,
                        "HOMEHUB_PEER_CHANGE_CANNOT_RESURRECT_PREDECESSOR_VALUES");
                adapter::modbus_values[0].value = "3";
                adapter::modbus_live            = true;
                adapter::modbus_generation++;
                peer_completed = true;
            }
        } else if (peer_completed) {
            require(last_accepted(daik::s_modbus)->length > 2 &&
                        accepted_count(daik::s_x10a_avail, "online") == 0,
                    "NEW_HOMEHUB_PEER_PUBLISHES_WITHOUT_X10A_PROOF");
            throw StopTask{};
        }
        require(sdk::delays < 150, "INDEPENDENT_SOURCE_CUTOVER_MAKES_BOUNDED_PROGRESS");
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}
void availability_retry_oom() {
    initial_config();
    adapter::hp.last_error.assign(80,
                                  'h'); // HpStats would allocate; POD withdrawal must not copy it
    sdk::fail_next_new       = true;
    sdk::reject_next_publish = true; // refuse the initial source-offline marker
    sdk::on_delay            = [](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 1) {
            require(daik::mqtt_skip_stats().skipped == 1 &&
                                   accepted_count(daik::s_x10a_avail, "offline") == 0,
                               "CONFIG_OOM_CANNOT_CONSUME_REJECTED_SOURCE_WITHDRAWAL");
            sdk::fail_next_new = true;
        } else if (sdk::delays == 2) {
            require(daik::mqtt_skip_stats().skipped == 2 &&
                                   accepted_count(daik::s_x10a_avail, "offline") == 1,
                               "SOURCE_WITHDRAWAL_RETRIES_BEFORE_CONFIG_COPY_OOM");
            daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DISCONNECTED, nullptr);
            daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
            std::strcpy(sdk::reject_publish_topic, daik::s_avail.c_str());
        } else if (sdk::delays == 3) {
            require(accepted_count(daik::s_avail, "online") == 1,
                               "REJECTED_TRANSPORT_ONLINE_DOES_NOT_ADVANCE_ACCEPTED_MARKER");
        } else if (sdk::delays == 4) {
            require(accepted_count(daik::s_avail, "online") == 2 &&
                                   accepted_count(daik::s_x10a_avail, "offline") == 2,
                               "TRANSPORT_ONLINE_RETRIES_AFTER_SDK_REJECTION");
            adapter::cfg.profile         = "altherma_gshp2";
            daik::s_stale_values_profile = daik::s_announced_profile = adapter::cfg.profile;
            adapter::hp.connected                                    = true;
            adapter::hp.last_ok_s                                    = 0;
            adapter::x10a_generation                                 = 2;
            adapter::x10a_payload = R"({"hydronic":{"flow_rate":9}})";
            std::strcpy(sdk::reject_publish_topic, daik::s_x10a.c_str());
        } else if (sdk::delays == 5) {
            require(accepted_count(daik::s_x10a_avail, "online") == 0 &&
                                   !daik::s_x10a_publish_proven.load(),
                               "REFUSED_X10A_SEED_CANNOT_CLAIM_SOURCE_ONLINE");
            std::strcpy(sdk::reject_publish_topic, daik::s_x10a_avail.c_str());
        } else if (sdk::delays == 6) {
            require(accepted_count(daik::s_x10a) == 1 &&
                                   accepted_count(daik::s_x10a_avail, "online") == 0,
                               "REFUSED_X10A_SEED_RETRIES_WITHOUT_NEW_REVISION");
        } else if (sdk::delays == 7) {
            require(accepted_count(daik::s_x10a) == 1 &&
                                   accepted_count(daik::s_x10a_avail, "online") == 1,
                               "SOURCE_ONLINE_RETRIES_REFUSED_MARKER_WITHOUT_DUPLICATING_ACCEPTED_SEED");
            adapter::x10a_generation = 3;
            adapter::x10a_payload    = R"({"hydronic":{"flow_rate":10}})";
            std::strcpy(sdk::reject_publish_topic, daik::s_x10a.c_str());
        } else if (sdk::delays == 8) {
            require(accepted_count(daik::s_x10a) == 1 && daik::s_last_x10a_cache_gen == 2,
                               "REFUSED_CHANGED_X10A_STATE_PRESERVES_ACCEPTED_GENERATION");
        } else if (sdk::delays == 9) {
            require(accepted_count(daik::s_x10a) == 2 && daik::s_last_x10a_cache_gen == 3,
                               "REFUSED_CHANGED_X10A_STATE_RETRIES_SAME_GENERATION");
            adapter::hp.connected = false;
            adapter::hp.last_ok_s = 15;
            std::strcpy(sdk::reject_publish_topic, daik::s_x10a_avail.c_str());
            sdk::fail_next_new = true;
            // A real in-flight ACK is drained even when Config cannot be copied this cycle.
            require(daik::s_source_cleanup.in_flight(), "CONFIG_OOM_ACK_WITNESS_HAS_INFLIGHT_ID");
            cleanup_event(daik::s_source_cleanup.in_flight_id(),
                                     MqttCleanupDeliveryOutcome::Published, daik::s_mqtt_client_epoch.load());
        } else if (sdk::delays == 10) {
            require(!daik::s_source_cleanup.in_flight() &&
                                   daik::s_source_cleanup_evidence.dropped() == 0,
                               "CONFIG_OOM_STILL_DRAINS_EXACT_CLEANUP_ACK_EVIDENCE");
            require(accepted_count(daik::s_x10a_avail, "offline") == 2,
                               "REFUSED_OUTAGE_WITHDRAWAL_KEEPS_RETRY_PENDING");
        } else if (sdk::delays == 11) {
            require(accepted_count(daik::s_x10a_avail, "offline") == 3,
                               "OUTAGE_WITHDRAWAL_RETRIES_AFTER_SDK_REJECTION_AND_OOM");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {
    } catch (const std::bad_alloc&) {
        require(false, "WITHDRAWAL_DOES_NOT_ALLOCATE_HP_STATS");
    }
}
void full_mac_identity() {
    initial_config();
    const std::string first           = sdk::client_id;
    const auto        first_documents = discovery_documents(daik::s_base, daik::s_board);
    const std::string first_device    = daik::device_json(daik::s_node, daik::s_board);
    require(first.find("daikin_altherma_esp32__board_020101010101") == 0,
            "CLIENT_ID_USES_COMPLETE_UNICAST_HARDWARE_MAC");
    esp_mqtt_client_destroy(daik::s_client); // fixture tears down the first unstarted SDK handle
    daik::s_client = nullptr;
    sdk::task_fn   = nullptr;
    sdk::mac[0]    = 4; // same final three bytes, distinct physical board
    daik::mqtt_ha_start();
    require(first != sdk::client_id &&
                first_device != daik::device_json(daik::s_node, daik::s_board),
            "MATCHING_MAC_SUFFIX_BOARDS_HAVE_DISTINCT_CLIENT_AND_DEVICE_IDS");
    for (const auto& bytes : first_documents)
        require(bytes.find(first) != std::string::npos,
                "ALL_DISCOVERY_FAMILIES_KEEP_HARDWARE_SECONDARY_DEVICE_IDENTIFIER");
    // Automatic cleanup may touch current-node frozen aliases, never either board namespace.
    daik::s_connected              = true;
    cleanup_witness::early_ack     = true;
    daik::s_connected_client_epoch = daik::s_mqtt_client_epoch.load();
    daik::retract_legacy_fixed();
    for (int i = 0; i < sdk::publish_calls; ++i)
        require(!std::strstr(sdk::published[i].topic.data(), "__board_") &&
                    !std::strstr(sdk::published[i].topic.data(), "/daikin_010101/"),
                "AUTOMATIC_RETIREMENT_NEVER_GUESSES_LEGACY_BOARD_NAMESPACE_OWNERSHIP");
}
void full_mac_read_failure() {
    adapter::cfg.mqtt_uri = "mqtt://host-witness";
    sdk::mac_result       = ESP_FAIL;
    daik::mqtt_ha_start();
    require(!sdk::task_fn && !daik::s_client && sdk::init_calls == 0 && sdk::start_calls == 0,
            "MAC_READ_FAILURE_CANNOT_START_FABRICATED_CLIENT_IDENTITY");
    require(daik::mqtt_status().error == "board MAC read failed",
            "MAC_READ_FAILURE_REPORTS_EXPLICIT_STARTUP_ERROR");
}

void legacy_retirement_delivery() {
    cleanup_fixture();
    sdk::reject_next_publish = true;
    require(!daik::retract_legacy_fixed() && !daik::s_legacy_fixed_retracted &&
                daik::s_legacy_fixed_step == 0,
            "LEGACY_REJECTED_ENQUEUE_RETAINS_CURSOR_AND_LATCH");
    require(!daik::retract_legacy_fixed() && daik::s_legacy_fixed_step == 0 &&
                !daik::s_legacy_fixed_retracted,
            "LEGACY_QUEUE_ADMISSION_IS_NOT_BROKER_ACK");
    const std::string first    = sdk::published[1].topic.data();
    const int         first_id = sdk::message_id;
    for (int i = 0; i < 4; ++i) daik::retract_legacy_fixed();
    require(sdk::publish_calls == 2, "LEGACY_MISSING_ACK_NEVER_DUPLICATES_OUTBOX_ITEM");
    cleanup_event(first_id + 100);
    cleanup_event(first_id, MqttCleanupDeliveryOutcome::Published, 16);
    daik::retract_legacy_fixed();
    require(daik::s_legacy_fixed_step == 0 && sdk::publish_calls == 2,
            "LEGACY_ONLY_EXACT_EPOCH_AND_ID_ADVANCE_CURSOR");
    daik::service_requested_topic_cleanup(adapter::cfg);
    require(sdk::publish_calls == 2 && !daik::s_source_cleanup.in_flight(),
            "SOURCE_CLEANUP_CANNOT_QUEUE_BESIDE_DISCOVERY_RETIREMENT");
    cleanup_event(first_id, MqttCleanupDeliveryOutcome::Deleted);
    daik::retract_legacy_fixed();
    require(sdk::publish_calls == 3 && sdk::published[2].topic.data() == first &&
                daik::s_legacy_fixed_step == 0,
            "LEGACY_DELETED_OUTBOX_RETRIES_SAME_CURSOR");
    const int retry_id = sdk::message_id;
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DISCONNECTED, nullptr);
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    daik::retract_legacy_fixed();
    require(sdk::publish_calls == 3, "LEGACY_SAME_CLIENT_RECONNECT_PRESERVES_OUTBOX_ITEM");
    daik::source_cleanup_outbox_cleared_after_transport_stop();
    daik::s_mqtt_client_epoch      = 18;
    daik::s_connected_client_epoch = 18;
    daik::retract_legacy_fixed();
    require(sdk::publish_calls == 4 && sdk::published[3].topic.data() == first &&
                daik::s_legacy_fixed_step == 0,
            "LEGACY_TRANSPORT_STOP_RETRIES_EXACT_UNCONFIRMED_TOPIC");
    cleanup_event(retry_id);
    daik::retract_legacy_fixed();
    require(daik::s_legacy_fixed_step == 0, "LEGACY_REPLACEMENT_IGNORES_OLD_CLIENT_ACK");
    daik::s_source_cleanup_evidence.push(
        {18, sdk::message_id, MqttCleanupDeliveryOutcome::Published});
    daik::retract_legacy_fixed();
    require(daik::s_legacy_fixed_step == 1 && !daik::s_legacy_fixed_retracted,
            "LEGACY_ACK_ADVANCES_ONLY_ONE_STEP");
    std::set<std::string> retired{first};
    for (int iterations = 0; iterations < 128 && !daik::s_legacy_fixed_retracted; ++iterations) {
        for (int i = 0; i < sdk::publish_calls; ++i) {
            const auto& row = sdk::published[i];
            require(row.length == 0 && row.qos == 1 && row.retain == 1 && row.enqueued,
                    "LEGACY_RETIREMENT_USES_TRACKED_RETAINED_QOS1");
            if (row.accepted && (std::strstr(row.topic.data(), "/device_time/config") ||
                                 std::strstr(row.topic.data(), "/wifi_quality/config") ||
                                 std::strstr(row.topic.data(), "/last_reset/config")))
                retired.insert(row.topic.data());
        }
        if (daik::s_retirement_delivery.in_flight())
            daik::s_source_cleanup_evidence.push(
                {18, daik::s_retirement_delivery.msg_id(), MqttCleanupDeliveryOutcome::Published});
        if (daik::s_source_cleanup.in_flight())
            daik::s_source_cleanup_evidence.push(
                {18, daik::s_source_cleanup.in_flight_id(), MqttCleanupDeliveryOutcome::Published});
        reset_cleanup_trace();
        daik::service_requested_topic_cleanup(adapter::cfg);
        daik::retract_legacy_fixed();
    }
    require(daik::s_legacy_fixed_retracted && !daik::s_retirement_delivery.busy(),
            "LEGACY_COMPLETE_SET_FINISHES_ONLY_AFTER_ALL_ACKS");
    require(retired.size() ==
                daik::RETIRED_HEARTBEAT_SENSOR_COUNT + daik::RETIRED_CRASH_SENSOR_COUNT,
            "LEGACY_ALL_FROZEN_HEARTBEAT_AND_CRASH_TOPICS_RETIRED");
    reset_cleanup_trace();
    daik::service_requested_topic_cleanup(adapter::cfg);
    daik::s_weather_cleanup_requested = true;
    daik::service_requested_topic_cleanup(adapter::cfg);
    require(sdk::publish_calls == 1 && daik::s_source_cleanup.in_flight(),
            "SOURCE_CLEANUP_RESUMES_AFTER_RETIREMENT");
    require(!daik::retire_exact_topic(MqttRetirementOwner::Profile, first) &&
                sdk::publish_calls == 1,
            "DISCOVERY_RETIREMENT_CANNOT_QUEUE_BESIDE_SOURCE_CLEANUP");
}

void retirement_oom_recovery() {
    cleanup_fixture();
    daik::s_prefix     = std::string(90, 'p');
    sdk::fail_next_new = true;
    bool threw         = false;
    try {
        daik::retract_legacy_fixed();
    } catch (const std::bad_alloc&) {
        threw = true;
    }
    require(threw && sdk::publish_calls == 0 && daik::s_legacy_fixed_step == 0 &&
                !daik::s_legacy_fixed_retracted,
            "RETIREMENT_PREPARATION_OOM_RETAINS_UNSENT_CURSOR");
    sdk::reject_new_after_publish = true;
    daik::retract_legacy_fixed();
    require(sdk::publish_calls == 1 && sdk::fail_next_new &&
                daik::s_retirement_delivery.in_flight(),
            "RETIREMENT_ADMITTED_ID_COMMIT_DOES_NOT_ALLOCATE");
    threw = false;
    try {
        daik::retract_legacy_fixed();
    } catch (const std::bad_alloc&) {
        threw = true;
    }
    require(threw && sdk::publish_calls == 1 && daik::s_legacy_fixed_step == 0 &&
                daik::s_retirement_delivery.in_flight(),
            "RETIREMENT_LATER_OOM_CANNOT_LOSE_INFLIGHT_OWNER");
    cleanup_event(sdk::message_id);
    daik::retract_legacy_fixed();
    require(daik::s_legacy_fixed_step == 1 && sdk::publish_calls == 2,
            "RETIREMENT_RECOVERS_CURSOR_AFTER_OOM_AND_EXACT_ACK");
}

void retained_probe_delivery() {
    cleanup_fixture();
    sdk::subscribe_failures[0] = true;
    daik::start_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                       daik::s_legacy_probe_active,
                                       daik::s_legacy_probe_deadline_us, "legacy state");
    require(!daik::s_legacy_probe_active, "PROBE_REJECTED_SUBSCRIBE_IS_NOT_ACTIVE");
    daik::service_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                         daik::s_legacy_probe_active,
                                         daik::s_legacy_probe_deadline_us);
    require(daik::s_legacy_probe_active && sdk::subscribe_calls == 2,
            "PROBE_REJECTED_SUBSCRIBE_RETRIES_NEXT_SERVICE");
    feed(daik::s_legacy_state.c_str(), "old retained state", true);
    sdk::reject_next_publish = true;
    sdk::ticks += 10000;
    daik::service_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                         daik::s_legacy_probe_active,
                                         daik::s_legacy_probe_deadline_us);
    require(daik::s_legacy_state_seen && daik::s_legacy_probe_active && sdk::unsubscribe_calls == 0,
            "PROBE_REJECTED_DELETE_PRESERVES_SEEN_AND_OWNER_PAST_DEADLINE");
    daik::service_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                         daik::s_legacy_probe_active,
                                         daik::s_legacy_probe_deadline_us);
    const int id = sdk::message_id;
    daik::service_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                         daik::s_legacy_probe_active,
                                         daik::s_legacy_probe_deadline_us);
    require(sdk::publish_calls == 2 && sdk::unsubscribe_calls == 0 && daik::s_legacy_state_seen,
            "PROBE_QUEUE_ACCEPTANCE_WAITS_FOR_ACK_WITHOUT_DUPLICATE_DELETE");
    daik::start_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                       daik::s_legacy_probe_active,
                                       daik::s_legacy_probe_deadline_us, "legacy state");
    require(daik::s_legacy_state_seen, "PROBE_RECONNECT_CANNOT_CONSUME_PENDING_RETAINED_EVIDENCE");
    cleanup_event(id);
    sdk::unsubscribe_failures[0] = true;
    daik::service_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                         daik::s_legacy_probe_active,
                                         daik::s_legacy_probe_deadline_us);
    require(daik::s_legacy_probe_active && daik::s_legacy_state_seen && sdk::publish_calls == 2,
            "PROBE_REJECTED_UNSUBSCRIBE_PRESERVES_CONFIRMED_DELETE_OWNER");
    daik::service_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                         daik::s_legacy_probe_active,
                                         daik::s_legacy_probe_deadline_us);
    require(!daik::s_legacy_probe_active && !daik::s_legacy_state_seen && sdk::publish_calls == 2 &&
                sdk::accepted_unsubscribe_count(daik::s_legacy_state.c_str()) == 1,
            "PROBE_CONFIRMED_DELETE_RETIRES_OWNER_ON_ACCEPTED_UNSUBSCRIBE");
    daik::start_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                       daik::s_legacy_probe_active,
                                       daik::s_legacy_probe_deadline_us, "legacy state");
    sdk::ticks += 10000;
    daik::service_retained_cleanup_probe(daik::s_legacy_state, daik::s_legacy_state_seen,
                                         daik::s_legacy_probe_active,
                                         daik::s_legacy_probe_deadline_us);
    require(sdk::publish_calls == 2 && !daik::s_legacy_probe_active,
            "PROBE_CLEAN_BROKER_IS_READ_ONLY_AND_SILENT");
}

void stale_value_retirement() {
    cleanup_fixture();
    const std::string profile = "altherma_lt_11_16kw_hydrosplit_hydro_unit";
    sdk::reject_next_publish  = true;
    daik::retract_stale_values(profile);
    require(daik::s_stale_values_step == 0 && daik::s_stale_values_profile.empty(),
            "STALE_VALUES_REJECTED_DELETE_CANNOT_LATCH_PROFILE");
    daik::retract_stale_values(profile);
    require(daik::s_stale_values_step == 0 && daik::s_stale_values_profile.empty(),
            "STALE_VALUES_QUEUE_ADMISSION_CANNOT_LATCH_PROFILE");
    std::set<std::string> retired;
    bool                  done = false;
    for (int cycles = 0; cycles < 2048 && !done; ++cycles) {
        for (int i = 0; i < sdk::publish_calls; ++i) {
            const auto& row = sdk::published[i];
            require(row.length == 0 && row.qos == 1 && row.retain == 1 && row.enqueued,
                    "STALE_VALUES_EVERY_TOPIC_USES_TRACKED_TOMBSTONE");
            if (row.accepted) retired.insert(row.topic.data());
        }
        reset_cleanup_trace();
        if (daik::s_retirement_delivery.in_flight())
            cleanup_event(daik::s_retirement_delivery.msg_id());
        done = daik::retract_stale_values(profile);
    }
    require(done && daik::s_stale_values_profile == profile && !daik::s_retirement_delivery.busy(),
            "STALE_VALUES_COMPLETE_ONLY_AFTER_ALL_EXACT_ACKS");
    require(
        retired.count(
            "homeassistant/sensor/daikin_altherma_esp32_install/actuators_fan_1_10_rpm/config") &&
            retired.count(
                "homeassistant/sensor/daikin_altherma_esp32_install/fan_1_10_rpm/config") &&
            !retired.count("homeassistant/sensor/daikin_abcdef/actuators_fan_1_10_rpm/config") &&
            !retired.count(
                "homeassistant/sensor/daikin_altherma_esp32_install/actuators_fan_1_step/config"),
        "STALE_VALUES_FROZEN_LABEL_SHAPES_NEVER_DELETE_CURRENT_GROUPED_ID");
    for (const auto& topic : retired)
        require(topic.find("/daikin_altherma_esp32_install/") != std::string::npos,
                "STALE_VALUES_ONLY_PROVEN_CURRENT_INSTALLATION_NAMESPACE");
}

// A profile-scoped relabel (logic/label_override.hpp) retires its predecessor like the
// catalog-wide fan rename: the Monobloc CA's former low-side configs go, the neutral grouped ids
// it now announces stay.
void profile_scoped_label_retirement() {
    cleanup_fixture();
    const std::string     profile = "altherma_monobloc_ca_05_07kw";
    std::set<std::string> retired;
    bool                  done = false;
    for (int cycles = 0; cycles < 2048 && !done; ++cycles) {
        for (int i = 0; i < sdk::publish_calls; ++i) {
            const auto& row = sdk::published[i];
            require(row.length == 0 && row.qos == 1 && row.retain == 1 && row.enqueued,
                    "STALE_VALUES_EVERY_TOPIC_USES_TRACKED_TOMBSTONE");
            if (row.accepted) retired.insert(row.topic.data());
        }
        reset_cleanup_trace();
        if (daik::s_retirement_delivery.in_flight())
            cleanup_event(daik::s_retirement_delivery.msg_id());
        done = daik::retract_stale_values(profile);
    }
    const std::string base = "homeassistant/sensor/daikin_altherma_esp32_install/";
    require(done && retired.count(base + "outdoor_sensors_low_pressure/config") &&
                retired.count(base + "outdoor_sensors_low_pressure_t/config") &&
                !retired.count(base + "outdoor_sensors_pressure/config") &&
                !retired.count(base + "outdoor_sensors_pressure_t/config"),
            "STALE_VALUES_PROFILE_SCOPED_RELABEL_RETIRES_ITS_PREDECESSOR");
}

std::set<std::string> fixture_profile_topics(const std::string& profile) {
    std::set<std::string> topics;
    const auto            rows = daik::def::resolved(daik::def::lookup(profile.c_str()));
    for (size_t i = 0; i < rows.count(); ++i) {
        const auto row = daik::logic::adjudicated(rows, i);
        if (!daik::row_publishable(row) || !daik::conv_publishable(row.conv) ||
            daik::object_id(row.label).empty())
            continue;
        topics.insert(daik::discovery_topic(daik::s_prefix, daik::s_node, row));
        if (row.conv == 203)
            for (size_t k = 0; k < daik::FAULT_COMPANION_COUNT; ++k)
                topics.insert(daik::companion_discovery_topic(daik::s_prefix, daik::s_node,
                                                              daik::group_for_page(row.reg),
                                                              daik::FAULT_COMPANIONS[k].key));
    }
    return topics;
}

void profile_cutover_delivery() {
    cleanup_fixture();
    require(daik::mqtt_retirement_record_make(retirement_witness::durable, daik::s_base,
                                              daik::s_board, "altherma3_r_erga"),
            "PROFILE_FIXTURE_HAS_SCOPED_DURABLE_PREDECESSOR");
    retirement_witness::result = daik::MqttRetirementStoreLoad::Ready;
    daik::s_discovered_profile = "altherma3_r_erga";
    daik::s_announced_profile
        .clear(); // actual reconnect used to lose the only prior-profile record
    adapter::cfg.profile             = "protocol_s";
    daik::s_stale_values_profile     = adapter::cfg.profile;
    const auto            old_topics = fixture_profile_topics(daik::s_discovered_profile);
    const auto            new_topics = fixture_profile_topics(adapter::cfg.profile);
    std::set<std::string> expected;
    for (const auto& topic : old_topics)
        if (!new_topics.count(topic)) expected.insert(topic);
    require(!expected.empty(), "PROFILE_FIXTURE_HAS_REAL_OBSOLETE_GROUPED_CONFIGS");
    sdk::reject_next_publish = true;
    require(!daik::publish_x10a_discovery() && daik::s_discovered_profile == "altherma3_r_erga",
            "PROFILE_REJECTED_RETIREMENT_BLOCKS_REPLACEMENT_DISCOVERY");
    const auto old_rows = daik::def::resolved(daik::def::lookup("altherma3_r_erga"));
    require(daik::s_retiring_profile_row < old_rows.count() &&
                daik::s_retiring_profile_shape == 0 &&
                daik::discovery_topic(
                    daik::s_prefix, daik::s_node,
                    daik::logic::adjudicated(old_rows, daik::s_retiring_profile_row)) ==
                    sdk::published[0].topic.data(),
            "PROFILE_REJECTED_RETIREMENT_RETAINS_EXACT_CURSOR");
    require(sdk::publish_calls == 1 && sdk::published[0].length == 0,
            "PROFILE_REPLACEMENT_WAITING_EMITS_NO_CONFIG");
    std::set<std::string> deleted, published;
    bool                  complete = false;
    for (int cycles = 0; cycles < 1024 && !complete; ++cycles) {
        for (int i = 0; i < sdk::publish_calls; ++i) {
            const auto& row = sdk::published[i];
            if (row.length == 0) {
                require(row.qos == 1 && row.retain == 1 && row.enqueued,
                        "PROFILE_OBSOLETE_CONFIG_USES_TRACKED_QOS1_TOMBSTONE");
                if (row.accepted) deleted.insert(row.topic.data());
            } else {
                require(daik::s_current_profile_retired == adapter::cfg.profile &&
                            !daik::s_retirement_delivery.busy(),
                        "PROFILE_EVERY_REPLACEMENT_FOLLOWS_CONFIRMED_RETIREMENT");
                published.insert(row.topic.data());
            }
        }
        reset_cleanup_trace();
        if (daik::s_retirement_delivery.in_flight())
            cleanup_event(daik::s_retirement_delivery.msg_id());
        complete = daik::publish_x10a_discovery();
    }
    for (int i = 0; i < sdk::publish_calls; ++i)
        if (sdk::published[i].length != 0) published.insert(sdk::published[i].topic.data());
    require(complete && daik::s_discovered_profile == adapter::cfg.profile,
            "PROFILE_REPLACEMENT_DISCOVERY_COMPLETES_AFTER_ACKS");
    for (const auto& topic : expected)
        require(deleted.count(topic), "PROFILE_ALL_OBSOLETE_GROUPED_AND_COMPANION_CONFIGS_RETIRED");
    for (const auto& topic : new_topics)
        require(!deleted.count(topic), "PROFILE_COMMON_OR_NEW_CURRENT_CONFIG_IS_NEVER_RETRACTED");
    require(published == new_topics,
            "PROFILE_REPLACEMENT_PUBLISHES_COMPLETE_CURRENT_DISCOVERY_SET");
    require(deleted.count("homeassistant/binary_sensor/daikin_altherma_esp32_install/"
                          "outdoor_state_error_active/config"),
            "PROFILE_OBSOLETE_FAULT_COMPANION_IS_RETIRED");
}

void periodic_discovery_delivery() {
    cleanup_fixture();
    daik::s_source_cleanup.reconstruct_for_client(17);
    for (int id = 1;; ++id) {
        const auto action = daik::s_source_cleanup.next_action(true, false);
        if (!action) break;
        require(daik::s_source_cleanup.publish_queued(17, id) &&
                    daik::s_source_cleanup.acknowledge({17, id}),
                "PERIODIC_FIXTURE_STARTS_WITH_CONVERGED_SOURCE_SCHEDULER");
        daik::s_source_cleanup.take_completion();
    }
    daik::s_source_cleanup.begin_cycle();
    std::set<std::string> expected, deleted;
    for (const auto& row : daik::RETIRED_MODBUS_HA_SENSORS)
        expected.insert(daik::retired_modbus_discovery_topic(daik::s_prefix, daik::s_node, row));
    for (const auto& row : daik::RETIRED_WEATHER_HA_SENSORS)
        expected.insert(daik::retired_weather_discovery_topic(daik::s_prefix, daik::s_node, row));
    daik::request_periodic_discovery_retirement();
    sdk::reject_next_publish = true;
    daik::service_periodic_discovery_retirement();
    require(daik::s_periodic_discovery_step == 0 && daik::s_periodic_discovery_pending &&
                !daik::s_retirement_delivery.busy(),
            "PERIODIC_REJECTED_DELETE_CANNOT_ADVANCE_LEDGER");
    daik::service_periodic_discovery_retirement();
    const std::string first = sdk::published[1].topic.data();
    const int         id    = sdk::message_id;
    for (int i = 0; i < 4; ++i) daik::service_periodic_discovery_retirement();
    require(daik::s_periodic_discovery_step == 0 && sdk::publish_calls == 2 &&
                daik::s_retirement_delivery.in_flight(),
            "PERIODIC_QUEUE_ACCEPTANCE_WAITS_FOR_EXACT_PUBACK");
    cleanup_event(id + 100);
    cleanup_event(id, MqttCleanupDeliveryOutcome::Published, 16);
    daik::service_periodic_discovery_retirement();
    require(daik::s_periodic_discovery_step == 0 && sdk::publish_calls == 2,
            "PERIODIC_WRONG_ID_OR_EPOCH_NEVER_ADVANCES_LEDGER");
    cleanup_event(id, MqttCleanupDeliveryOutcome::Deleted);
    daik::service_periodic_discovery_retirement();
    require(daik::s_periodic_discovery_step == 0 && sdk::publish_calls == 3 &&
                sdk::published[2].topic.data() == first,
            "PERIODIC_OUTBOX_EXPIRY_RETRIES_SAME_EXACT_TOPIC");
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_DISCONNECTED, nullptr);
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    daik::service_periodic_discovery_retirement();
    require(sdk::publish_calls == 3 && daik::s_periodic_discovery_step == 0,
            "PERIODIC_SAME_CLIENT_RECONNECT_PRESERVES_INFLIGHT_CURSOR");
    daik::request_periodic_discovery_retirement();
    daik::s_env3_cleanup_requested = true;
    cleanup_event(sdk::message_id);
    daik::service_requested_topic_cleanup(adapter::cfg);
    require(daik::s_source_cleanup.in_flight() && !daik::s_retirement_delivery.in_flight() &&
                daik::s_periodic_discovery_pending && daik::s_periodic_discovery_step == 1,
            "PERIODIC_ACK_YIELDS_NEXT_SLOT_TO_SOURCE_WITHDRAWAL");
    reset_cleanup_trace();
    int source_acks = 0;
    for (int cycles = 0;
         cycles < 256 && (daik::s_periodic_discovery_pending || daik::s_source_cleanup.in_flight());
         ++cycles) {
        if (daik::s_retirement_delivery.in_flight())
            cleanup_event(daik::s_retirement_delivery.msg_id());
        if (daik::s_source_cleanup.in_flight()) {
            cleanup_event(daik::s_source_cleanup.in_flight_id());
            ++source_acks;
        }
        daik::service_requested_topic_cleanup(adapter::cfg);
        require(!daik::s_source_cleanup.in_flight() || !daik::s_retirement_delivery.in_flight(),
                "PERIODIC_AND_SOURCE_HAVE_ONE_GLOBAL_CLEANUP_OUTBOX_ITEM");
        for (int i = 0; i < sdk::publish_calls; ++i) {
            const auto& row = sdk::published[i];
            require(row.length == 0 && row.qos == 1 && row.retain == 1 && row.enqueued,
                    "PERIODIC_EVERY_RETIREMENT_IS_TRACKED_QOS1");
            const std::string topic = row.topic.data();
            if (expected.count(topic) && row.accepted)
                deleted.insert(topic);
            else
                require(topic == daik::s_env3 || topic.find("/env3_") != std::string::npos,
                        "PERIODIC_LEDGER_NEVER_DELETES_CURRENT_OR_FOREIGN_TOPIC");
        }
        reset_cleanup_trace();
    }
    require(!daik::s_periodic_discovery_pending && deleted == expected && source_acks == 4,
            "PERIODIC_FROZEN_HOMEHUB_WEATHER_LEDGER_AND_QUEUED_RECONNECT_COMPLETE");
    daik::request_periodic_discovery_retirement();
    daik::service_periodic_discovery_retirement();
    require(daik::s_retirement_delivery.in_flight(), "PERIODIC_STOP_FIXTURE_HAS_PENDING_ITEM");
    const std::string stopped = sdk::published[0].topic.data();
    daik::source_cleanup_outbox_cleared_after_transport_stop();
    daik::on_mqtt(nullptr, "mqtt", MQTT_EVENT_CONNECTED, nullptr);
    daik::service_periodic_discovery_retirement();
    require(sdk::publish_calls == 2 && sdk::published[1].topic.data() == stopped &&
                daik::s_periodic_discovery_step == 0,
            "PERIODIC_STOPPED_TRANSPORT_RETRIES_WITHOUT_FORGETTING_LEDGER");
}

void periodic_discovery_task_timer() {
    independent_sources_fixture();
    bool timer_seen = false;
    int  pending_id = -1;
    sdk::on_delay   = [&](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 290) cleanup_witness::early_ack = false;
        if (sdk::delays >= 290 &&
            daik::s_retirement_delivery.owner() == MqttRetirementOwner::PeriodicDiscovery) {
            if (!timer_seen) {
                timer_seen = true;
                pending_id = daik::s_retirement_delivery.msg_id();
                adapter::env.samples++;
                adapter::env.temperature_c = 18.25f;
            } else {
                require(daik::s_retirement_delivery.msg_id() == pending_id &&
                              daik::s_periodic_discovery_step == 0,
                          "PERIODIC_TASK_TIMER_RETAINS_MISSING_ACK_ITEM");
                require(last_accepted(daik::s_env3) != nullptr,
                          "PERIODIC_TASK_WAITING_ACK_STILL_PUBLISHES_CURRENT_SOURCE");
                throw StopTask{};
            }
        }
        if (sdk::delays == 350) {
            require(timer_seen, "PERIODIC_TASK_TIMER_REQUESTS_LEDGER_AFTER_INTERVAL");
            throw StopTask{};
        }
        reset_cleanup_trace();
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
    require(timer_seen, "PERIODIC_TASK_TIMER_REQUESTS_LEDGER_AFTER_INTERVAL");
}

void profile_return_during_retirement() {
    initial_config("daikin-altherma-esp32-install");
    const std::string prior       = "altherma_gshp2";
    const std::string replacement = "generic";
    require(daik::mqtt_retirement_record_make(retirement_witness::durable, daik::s_base,
                                              daik::s_board, prior),
            "PROFILE_RETURN_FIXTURE_HAS_DURABLE_REAL_GSHP_PREDECESSOR");
    retirement_witness::result = daik::MqttRetirementStoreLoad::Ready;
    daik::s_discovered_profile = daik::s_announced_profile = daik::s_current_profile_retired =
        prior;
    daik::s_stale_values_profile = prior;
    adapter::cfg.profile         = prior;
    adapter::hp.connected        = true;
    adapter::hp.last_ok_s        = 0;
    adapter::x10a_payload        = R"({"hydronic":{"flow_rate":9}})";
    adapter::x10a_generation     = 7;
    const std::string brine      = daik::s_prefix + "/sensor/" + daik::s_node +
                              "/outdoor_sensors_entering_brine_temp_r5t/config";
    const auto            expected    = fixture_profile_topics(prior);
    bool                  requested_q = false, switched_back = false, brine_deleted = false;
    bool                  brine_refused = false, source_check = false;
    std::set<std::string> reannounced;
    sdk::on_delay = [&](TickType_t delay) {
        check_cycle(delay);
        for (int i = 0; i < sdk::publish_calls; ++i) {
            const auto& row = sdk::published[i];
            if (row.accepted && row.length == 0 && brine == row.topic.data()) brine_deleted = true;
            if (requested_q && expected.count(row.topic.data()) && row.length > 0) {
                require(switched_back && daik::s_retiring_profile_target.empty(),
                        "PROFILE_RETURN_NEVER_REANNOUNCES_BEFORE_FROZEN_RETIREMENT_FINISHES");
                if (row.accepted)
                    reannounced.insert(row.topic.data());
                else if (brine == row.topic.data())
                    brine_refused = true;
            }
        }
        if (!requested_q && daik::s_announced_profile == prior) {
            adapter::cfg.profile         = replacement;
            daik::s_stale_values_profile = replacement;
            requested_q                  = true;
        }
        if (daik::s_source_cleanup.in_flight())
            cleanup_event(daik::s_source_cleanup.in_flight_id(),
                          MqttCleanupDeliveryOutcome::Published, daik::s_mqtt_client_epoch.load());
        if (daik::s_retirement_delivery.in_flight()) {
            const int id = daik::s_retirement_delivery.msg_id();
            if (!switched_back && brine_deleted) {
                adapter::cfg.profile         = prior;
                daik::s_stale_values_profile = prior;
                switched_back                = true;
                adapter::x10a_generation++;
                adapter::x10a_payload = R"({"hydronic":{"flow_rate":10}})";
                std::snprintf(sdk::reject_publish_topic, sizeof(sdk::reject_publish_topic), "%s",
                              brine.c_str());
                source_check = true;
                reset_cleanup_trace();
                return; // hold the queued brine delete's ACK across the return to P
            }
            if (switched_back && brine_deleted)
                require(reannounced.empty() && daik::s_retiring_profile_target == replacement,
                        "PROFILE_RETURN_CACHED_P_CANNOT_BYPASS_FROZEN_Q_JOB");
            if (source_check) {
                require(last_accepted(daik::s_x10a) != nullptr,
                        "PROFILE_RETURN_WAITING_DELETE_ACK_STILL_PUBLISHES_CURRENT_X10A");
                source_check = false;
            }
            cleanup_event(id, MqttCleanupDeliveryOutcome::Published,
                          daik::s_mqtt_client_epoch.load());
        }
        if (switched_back && daik::s_announced_profile == prior && brine_deleted) {
            require(reannounced == expected,
                    "PROFILE_RETURN_REANNOUNCES_ALL_P_CONFIGS_AFTER_DELAYED_DELETE_ACKS");
            require(brine_refused, "PROFILE_RETURN_REJECTED_BRINE_CONFIG_RETRIES_FULL_DISCOVERY");
            require(std::strcmp(retirement_witness::durable.profile_id, prior.c_str()) == 0,
                    "PROFILE_RETURN_JOURNAL_NEVER_FORGETS_LAST_POSSIBLY_ANNOUNCED_P");
            throw StopTask{};
        }
        require(sdk::delays < 1024, "PROFILE_RETURN_COMPLETES_WITH_BOUNDED_CURSOR_RETRIES");
        reset_cleanup_trace();
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
    require(brine_deleted && switched_back && reannounced.count(brine),
            "PROFILE_RETURN_REAL_ENTERING_BRINE_ENTITY_IS_RESTORED");
}

void profile_retirement_scan_bounds() {
    cleanup_fixture();
    const std::string previous = "altherma_erga_e_ehv_ehb_ehvz_e_ej_series_04_08kw";
    const std::string target   = "altherma_ebla_edla_d_series_4_8kw_monobloc";
    daik::s_discovered_profile = previous;
    auto prepare               = [&] {
        daik::s_retiring_profile_target        = target;
        daik::s_retiring_current_unpublishable = false;
        daik::s_retiring_profile_row           = 128;
        daik::s_retiring_profile_shape         = 0;
        daik::s_retiring_identity_ready        = false;
        daik::s_retiring_scan                  = {};
    };
    prepare();
    require(!daik::retract_profile_cutover(target) && daik::s_retiring_profile_row == 128 &&
                daik::s_retiring_scan.row == 127 &&
                daik::s_retiring_scan.result == daik::MqttRetirementPresence::Pending &&
                sdk::publish_calls == 0,
            "PROFILE_SCANNER_WORK_SLICE_CANNOT_DECLARE_PARTIAL_REPLACEMENT_ABSENT");
    prepare();
    sdk::fail_next_new = true;
    bool failed        = false;
    try {
        daik::retract_profile_cutover(target);
    } catch (const std::bad_alloc&) {
        failed = true;
    }
    const bool still_armed = sdk::fail_next_new;
    sdk::fail_next_new     = false;
    require(!failed && still_armed && sdk::publish_calls == 0 && daik::s_retiring_scan.row == 127,
            "PROFILE_SCANNER_PENDING_COMPARISONS_AND_PREPARATION_ALLOCATE_NOTHING");
    daik::retract_profile_cutover(target);
    require(daik::s_retiring_profile_row > 128 && sdk::publish_calls == 0,
            "PROFILE_SCANNER_RESUMES_AND_PRESERVES_LATE_COMMON_GROUPED_CONFIG");
}

void retirement_early_ack() {
    cleanup_fixture();
    cleanup_witness::early_ack = true;
    const std::string topic    = daik::s_legacy_state;
    require(daik::retire_exact_topic(MqttRetirementOwner::LegacyProbe, topic) &&
                !daik::s_retirement_delivery.busy() && sdk::publish_calls == 1,
            "RETIREMENT_ACK_BEFORE_ENQUEUE_RETURN_IS_PRESERVED");
    cleanup_witness::early_ack = false;
    daik::retire_exact_topic(MqttRetirementOwner::LegacyProbe, topic);
    for (int i = 0; i < 32; ++i) cleanup_event(sdk::message_id + 100 + i);
    cleanup_event(sdk::message_id);
    require(daik::s_source_cleanup_evidence_lost, "RETIREMENT_EVIDENCE_OVERFLOW_REPORTS_LOSS");
    daik::service_source_cleanup_evidence();
    require(daik::s_retirement_delivery.in_flight(),
            "RETIREMENT_LOST_ACK_NEVER_ADVANCES_OR_DUPLICATES");
    require(daik::mqtt_cleanup_evidence_recovery_step(1) &&
                !daik::s_retirement_delivery.in_flight(),
            "RETIREMENT_EVIDENCE_RECOVERY_STOPS_TRANSPORT_BEFORE_RETRY");
}

void retirement_after_gate_withdrawal() {
    cleanup_fixture();
    const std::string prior = "altherma3_r_erga";
    daik::retract_stale_values(prior);
    require(daik::s_retirement_delivery.in_flight(), "WITHDRAWAL_FIXTURE_HAS_STARTED_RETIREMENT");
    adapter::cfg.profile = "auto"; // replacement discovery cannot run while detection is pending
    bool interrupted     = false;
    int  source_acks     = 0;
    for (int cycles = 0; cycles < 512 && !daik::s_stale_values_pending_profile.empty(); ++cycles) {
        reset_cleanup_trace();
        if (daik::s_retirement_delivery.in_flight())
            cleanup_event(daik::s_retirement_delivery.msg_id());
        if (daik::s_source_cleanup.in_flight()) {
            cleanup_event(daik::s_source_cleanup.in_flight_id());
            ++source_acks;
        }
        daik::service_requested_topic_cleanup(
            adapter::cfg); // actual pre-publish-gate production step
        interrupted = interrupted || daik::s_source_cleanup.in_flight();
        require(!daik::s_source_cleanup.in_flight() || !daik::s_retirement_delivery.in_flight(),
                "WITHDRAWAL_CLEANUP_STILL_HAS_ONE_GLOBAL_OUTBOX_ITEM");
        for (int i = 0; i < sdk::publish_calls; ++i)
            require(sdk::published[i].length == 0,
                    "WITHDRAWAL_COMPLETION_DOES_NOT_EMIT_REPLACEMENT_DISCOVERY");
    }
    require(daik::s_stale_values_pending_profile.empty() && daik::s_stale_values_profile == prior &&
                !daik::s_retirement_delivery.busy() && interrupted &&
                source_acks == daik::MQTT_SOURCE_CLEANUP_MAX_STEPS,
            "WITHDRAWAL_FROZEN_RETIREMENT_FINISHES_AND_UNBLOCKS_SOURCE_CLEANUP");
}

void journal_seed(const char* profile, const char* base = nullptr, const char* board = nullptr) {
    require(daik::mqtt_retirement_record_make(retirement_witness::durable,
                                              base ? base : daik::s_base.c_str(),
                                              board ? board : daik::s_board.c_str(), profile),
            "JOURNAL_FIXTURE_RECORD_HAS_BOUNDED_VALID_FIELDS");
    retirement_witness::result = daik::MqttRetirementStoreLoad::Ready;
}

void journal_discovery_trace(const sdk::PublishTrace& row) {
    if (row.length == 0) return;
    require((daik::mqtt_retirement_evidence() & 0x080) != 0 &&
                retirement_witness::result == daik::MqttRetirementStoreLoad::Ready &&
                std::strcmp(retirement_witness::durable.profile_id, adapter::cfg.profile.c_str()) ==
                    0,
            "JOURNAL_CURRENT_RECORD_DURABLE_BEFORE_FIRST_DISCOVERY_SDK_EFFECT");
}

void journal_reboot_volatile_state() {
    // Emulate a fresh MQTT TU's volatile globals after producer stop; only the model's durable
    // record and broker ACKed tombstones survive. This is not a physical reboot/power-loss claim.
    daik::source_cleanup_outbox_cleared_after_transport_stop();
    daik::s_retirement_delivery = {};
    daik::s_source_cleanup      = {};
    daik::s_discovered_profile.clear();
    daik::s_announced_profile.clear();
    daik::s_retiring_profile_target.clear();
    daik::s_retiring_profile_row = daik::s_retiring_profile_shape = 0;
    daik::s_retiring_current_unpublishable                        = false;
    daik::s_retiring_identity_ready                               = false;
    daik::s_retiring_scan                                         = {};
    daik::s_periodic_discovery_pending = daik::s_periodic_discovery_again = false;
    daik::s_periodic_discovery_step                                       = 0;
    daik::s_current_profile_retired.clear();
    daik::s_stale_values_pending_profile.clear();
    daik::s_stale_values_profile.clear();
    daik::s_stale_values_step       = 0;
    daik::s_retirement_store_loaded = daik::s_retirement_store_scoped = false;
    daik::s_retirement_record = daik::s_retirement_staged = {};
    daik::s_retirement_load_retry_us = daik::s_retirement_save_retry_us = 0;
    daik::s_retirement_evidence                                         = 0;
    daik::s_retirement_log_state                                        = UINT32_MAX;
    daik::s_mqtt_client_epoch++;
    daik::s_connected_client_epoch = daik::s_mqtt_client_epoch.load();
    reset_cleanup_trace();
}

std::set<std::string> journal_obsolete_topics(const char* previous, const char* current) {
    const auto            old_topics = fixture_profile_topics(previous);
    const auto            new_topics = fixture_profile_topics(current);
    std::set<std::string> expected;
    for (const auto& topic : old_topics)
        if (!new_topics.count(topic)) expected.insert(topic);
    retirement_witness::expected_ack_count = static_cast<int>(expected.size());
    return expected;
}

void journal_ack_current(const std::set<std::string>& expected,
                         std::set<std::string>&       acknowledged) {
    if (!daik::s_retirement_delivery.in_flight()) return;
    const sdk::PublishTrace* trace = nullptr;
    for (int i = sdk::publish_calls - 1; i >= 0; --i)
        if (sdk::published[i].accepted && sdk::published[i].enqueued) {
            trace = &sdk::published[i];
            break;
        }
    require(trace != nullptr, "JOURNAL_ACK_MATCHES_ACTUALLY_ADMITTED_TOMBSTONE");
    const std::string topic = trace->topic.data();
    cleanup_event(daik::s_retirement_delivery.msg_id(), MqttCleanupDeliveryOutcome::Published,
                  daik::s_mqtt_client_epoch.load());
    if (expected.count(topic)) acknowledged.insert(topic);
    retirement_witness::observed_ack_count = static_cast<int>(acknowledged.size());
}

bool journal_drive(const std::set<std::string>& expected, std::set<std::string>& acknowledged) {
    for (int cycle = 0; cycle < 2048; ++cycle) {
        journal_ack_current(expected, acknowledged);
        reset_cleanup_trace();
        if (daik::publish_x10a_discovery()) return true;
        if (daik::mqtt_retirement_evidence() & 0x020) return false;
    }
    return false;
}

void journal_reboot_mid_retirement() {
    cleanup_fixture();
    journal_seed("altherma3_r_erga");
    adapter::cfg.profile           = "protocol_s";
    daik::s_stale_values_profile   = adapter::cfg.profile;
    const auto            expected = journal_obsolete_topics("altherma3_r_erga", "protocol_s");
    std::set<std::string> acknowledged;
    sdk::on_publish          = journal_discovery_trace;
    sdk::reject_next_publish = true;
    require(!daik::publish_x10a_discovery() && retirement_witness::save_calls == 0 &&
                (daik::mqtt_retirement_evidence() & 0x001),
            "JOURNAL_READY_PREDECESSOR_LOADED_BEFORE_REJECTED_RETIREMENT");
    require(adapter::cfg.profile == "protocol_s" &&
                daik::s_discovered_profile == "altherma3_r_erga",
            "JOURNAL_LOADED_PREDECESSOR_NEVER_RESTORES_ACTIVE_DETECTION");
    reset_cleanup_trace();
    daik::publish_x10a_discovery();
    journal_ack_current(expected, acknowledged);
    reset_cleanup_trace();
    daik::publish_x10a_discovery();
    require(!acknowledged.empty() && acknowledged.size() < expected.size() &&
                retirement_witness::save_calls == 0 &&
                std::strcmp(retirement_witness::durable.profile_id, "altherma3_r_erga") == 0,
            "JOURNAL_PARTIAL_ACK_CURSOR_CANNOT_REPLACE_DURABLE_PREDECESSOR");
    journal_reboot_volatile_state();
    daik::s_stale_values_profile = adapter::cfg.profile;
    require(journal_drive(expected, acknowledged),
            "JOURNAL_REBOOT_RELOAD_RESTARTS_IDEMPOTENT_PREDECESSOR_RETIREMENT");
    require(retirement_witness::load_calls == 2 && acknowledged == expected &&
                !retirement_witness::save_before_retirement && retirement_witness::save_calls == 1,
            "JOURNAL_ALL_PREDECESSOR_ACKS_PRECEDE_TARGET_SAVE_ACROSS_REBOOT");
    require((daik::mqtt_retirement_evidence() & 0x081) == 0x081 &&
                std::strcmp(retirement_witness::durable.profile_id, "protocol_s") == 0,
            "JOURNAL_REBOOT_LOAD_AND_CURRENT_DURABILITY_HAVE_SEPARATE_EVIDENCE");
}

void journal_reboot_after_save() {
    cleanup_fixture();
    adapter::cfg.profile         = "protocol_s";
    daik::s_stale_values_profile = adapter::cfg.profile;
    std::set<std::string> empty, acknowledged;
    sdk::on_publish                           = journal_discovery_trace;
    retirement_witness::reject_new_after_save = true;
    bool threw                                = false;
    try {
        journal_drive(empty, acknowledged);
    } catch (const std::bad_alloc&) {
        threw = true;
    }
    require(threw && retirement_witness::save_calls == 1 &&
                std::strcmp(retirement_witness::durable.profile_id, "protocol_s") == 0,
            "JOURNAL_SAVE_SURVIVES_FAILURE_BEFORE_FIRST_DISCOVERY_BUILD");
    require((daik::mqtt_retirement_evidence() & 0x001) == 0 &&
                (daik::mqtt_retirement_evidence() & 0x080),
            "JOURNAL_SAME_BOOT_SAVE_CANNOT_CLAIM_REBOOT_RESTORATION");
    journal_reboot_volatile_state();
    daik::s_stale_values_profile = adapter::cfg.profile;
    require(journal_drive(empty, acknowledged) && retirement_witness::save_calls == 1 &&
                (daik::mqtt_retirement_evidence() & 0x001),
            "JOURNAL_REBOOT_AFTER_SAVE_LOADS_TARGET_WITHOUT_ERASING_OR_REWRITING_IT");
    sdk::reject_next_publish = true;
    reset_cleanup_trace();
    require(!daik::publish_x10a_discovery(), "JOURNAL_REFUSED_DISCOVERY_REMAINS_UNANNOUNCED");
    reset_cleanup_trace();
    require(daik::publish_x10a_discovery() && retirement_witness::save_calls == 1,
            "JOURNAL_DISCOVERY_SDK_RETRY_DOES_NOT_REWRITE_DURABLE_METADATA");
}

void journal_commit_write_through_failure() {
    cleanup_fixture();
    journal_seed("altherma3_r_erga");
    adapter::cfg.profile           = "protocol_s";
    daik::s_stale_values_profile   = adapter::cfg.profile;
    const auto            expected = journal_obsolete_topics("altherma3_r_erga", "protocol_s");
    std::set<std::string> acknowledged;
    sdk::on_publish                           = journal_discovery_trace;
    retirement_witness::save_failures         = 1;
    retirement_witness::write_through_failure = true;
    require(!journal_drive(expected, acknowledged) && acknowledged == expected &&
                !retirement_witness::save_before_retirement,
            "JOURNAL_FAILED_COMMIT_WRITE_THROUGH_CANNOT_FORGET_UNRETIRED_PREDECESSOR");
    require((daik::mqtt_retirement_evidence() & 0x020) &&
                !(daik::mqtt_retirement_evidence() & 0x080) &&
                daik::s_discovered_profile == "altherma3_r_erga" &&
                std::strcmp(retirement_witness::durable.profile_id, "protocol_s") == 0,
            "JOURNAL_FAILED_COMMIT_BLOCKS_DISCOVERY_DESPITE_WRITE_THROUGH");
    const int saves = retirement_witness::save_calls;
    for (int i = 0; i < 20; ++i) {
        daik::publish_x10a_discovery();
        require(retirement_witness::save_calls == saves,
                "JOURNAL_FAILED_SAVE_RETRY_IS_TIME_BOUNDED");
    }
    require(retirement_witness::save_calls == saves, "JOURNAL_FAILED_SAVE_RETRY_IS_TIME_BOUNDED");
    journal_reboot_volatile_state();
    daik::s_stale_values_profile = adapter::cfg.profile;
    require(journal_drive(expected, acknowledged) && retirement_witness::save_calls == saves &&
                acknowledged == expected,
            "JOURNAL_REBOOT_AFTER_FAILED_COMMIT_NEEDS_NO_FORGOTTEN_PREDECESSOR_DELETES");
    adapter::cfg.profile          = "altherma3_r_erga";
    daik::s_stale_values_profile  = adapter::cfg.profile;
    const auto            reverse = journal_obsolete_topics("protocol_s", "altherma3_r_erga");
    std::set<std::string> reverse_acknowledged;
    retirement_witness::observed_ack_count    = 0;
    retirement_witness::save_failures         = 1;
    retirement_witness::write_through_failure = false;
    require(!journal_drive(reverse, reverse_acknowledged) &&
                std::strcmp(retirement_witness::durable.profile_id, "protocol_s") == 0,
            "JOURNAL_REJECTED_SAVE_PRESERVES_PRIOR_DURABLE_RECORD");
    sdk::ticks += 5000;
    require(journal_drive(reverse, reverse_acknowledged) &&
                !(daik::mqtt_retirement_evidence() & 0x020) &&
                std::strcmp(retirement_witness::durable.profile_id, "altherma3_r_erga") == 0,
            "JOURNAL_FAILED_SAVE_RECOVERS_AFTER_BOUNDED_RETRY_WITHOUT_REBOOT");
}

void journal_load_errors() {
    cleanup_fixture();
    adapter::cfg.profile       = "protocol_s";
    retirement_witness::result = daik::MqttRetirementStoreLoad::Error;
    for (int i = 0; i < 20; ++i)
        require(!daik::publish_x10a_discovery(), "JOURNAL_LOAD_ERROR_DEFERS_DISCOVERY");
    require(retirement_witness::load_calls == 1 && retirement_witness::save_calls == 0 &&
                sdk::publish_calls == 0 && adapter::retirement_logs == 1 &&
                (daik::mqtt_retirement_evidence() & 0x008),
            "JOURNAL_LOAD_ERROR_RETRIES_AND_LOGS_ONLY_AT_BOUNDED_TRANSITIONS");
    sdk::ticks += 5000;
    retirement_witness::result = daik::MqttRetirementStoreLoad::Incompatible;
    require(!daik::publish_x10a_discovery() && retirement_witness::save_calls == 0 &&
                (daik::mqtt_retirement_evidence() & 0x010),
            "JOURNAL_CORRUPTION_NEVER_INITIALIZES_OR_OVERWRITES_METADATA");
    sdk::ticks += 5000;
    journal_seed("unknown_retired_profile");
    require(!daik::publish_x10a_discovery() && retirement_witness::save_calls == 0 &&
                sdk::publish_calls == 0,
            "JOURNAL_UNKNOWN_PROFILE_NEVER_FALLS_BACK_TO_FABRICATED_GENERIC_RETIREMENT");
    sdk::ticks += 5000;
    journal_seed("altherma3_r_erga");
    daik::s_stale_values_profile   = adapter::cfg.profile;
    const auto            expected = journal_obsolete_topics("altherma3_r_erga", "protocol_s");
    std::set<std::string> acknowledged;
    require(journal_drive(expected, acknowledged) && !(daik::mqtt_retirement_evidence() & 0x018),
            "JOURNAL_LOAD_FAILURE_RECOVERS_WITHOUT_ERASING_OWNER_RECORD");
}

void journal_foreign_scope(bool board_only = false) {
    cleanup_fixture();
    journal_seed("altherma3_r_erga",
                 board_only ? daik::s_base.c_str() : "daikin-altherma-esp32-other",
                 board_only ? "daikin_altherma_esp32__board_040404040404" : daik::s_board.c_str());
    adapter::cfg.profile         = "protocol_s";
    daik::s_stale_values_profile = adapter::cfg.profile;
    std::set<std::string> empty, acknowledged;
    sdk::on_publish = journal_discovery_trace;
    require(journal_drive(empty, acknowledged),
            "JOURNAL_FOREIGN_OWNER_CAN_MIGRATE_ONLY_CURRENT_NAMESPACE");
    require((daik::mqtt_retirement_evidence() & 0x104) == 0x104 &&
                !(daik::mqtt_retirement_evidence() & 0x001) &&
                std::strcmp(retirement_witness::durable.base, daik::s_base.c_str()) == 0 &&
                std::strcmp(retirement_witness::durable.board_id, daik::s_board.c_str()) == 0,
            "JOURNAL_FOREIGN_BINDING_REMAINS_EXPLICIT_OPERATOR_MIGRATION_EVIDENCE");
    for (int i = 0; i < sdk::publish_calls; ++i)
        require(!std::strstr(sdk::published[i].topic.data(), "other") &&
                    !std::strstr(sdk::published[i].topic.data(), "040404040404") &&
                    !std::strchr(sdk::published[i].topic.data(), '#') &&
                    !std::strchr(sdk::published[i].topic.data(), '+'),
                "JOURNAL_FOREIGN_NAMESPACE_IS_NEVER_AUTOMATICALLY_RETRACTED");
}

void journal_bootstrap_auto() {
    cleanup_fixture();
    adapter::cfg.profile = "auto";
    require(daik::load_retirement_provenance() &&
                (daik::mqtt_retirement_evidence() & 0x102) == 0x102,
            "JOURNAL_MISSING_RECORD_HAS_EXPLICIT_UNKNOWN_UPGRADE_BOUNDARY");
    require(!daik::publish_x10a_discovery() && retirement_witness::save_calls == 0,
            "JOURNAL_AUTO_TARGET_NEVER_OVERWRITES_LAST_POSSIBLY_ANNOUNCED_PROFILE");
    journal_reboot_volatile_state();
    journal_seed("altherma3_r_erga");
    require(daik::load_retirement_provenance() && daik::s_discovered_profile == "altherma3_r_erga",
            "JOURNAL_SCOPED_PREDECESSOR_LOADS_WHILE_DETECTION_IS_AUTO");
    adapter::cfg.profile.clear();
    require(!daik::publish_x10a_discovery() && retirement_witness::save_calls == 0 &&
                std::strcmp(retirement_witness::durable.profile_id, "altherma3_r_erga") == 0,
            "JOURNAL_EMPTY_TARGET_PRESERVES_RETIREMENT_PROVENANCE");
}

void journal_load_oom_recovery() {
    cleanup_fixture();
    journal_seed("altherma_lt_11_16kw_hydrosplit_hydro_unit");
    sdk::fail_next_new = true;
    bool threw         = false;
    try {
        daik::load_retirement_provenance();
    } catch (const std::bad_alloc&) {
        threw = true;
    }
    require(threw && !daik::s_retirement_store_loaded && daik::s_discovered_profile.empty() &&
                !(daik::mqtt_retirement_evidence() & 0x001),
            "JOURNAL_LOAD_STRING_OOM_CANNOT_CONSUME_OR_CLAIM_PREDECESSOR");
    require(daik::load_retirement_provenance() && retirement_witness::load_calls == 2 &&
                daik::s_discovered_profile == "altherma_lt_11_16kw_hydrosplit_hydro_unit" &&
                (daik::mqtt_retirement_evidence() & 0x001),
            "JOURNAL_LOAD_OOM_RETRIES_AND_COMMITS_REAL_RESTORATION_WITHOUT_SDK_EFFECTS");
    require(sdk::publish_calls == 0 && retirement_witness::save_calls == 0,
            "JOURNAL_LOAD_IS_READ_ONLY_AND_NOT_DETECTION_AUTHORITY");
}

void journal_failure_live_metrics() {
    initial_config();
    retirement_witness::result = daik::MqttRetirementStoreLoad::Incompatible;
    adapter::cfg.profile       = "altherma_gshp2";
    adapter::hp.connected      = true;
    adapter::hp.last_ok_s      = 0;
    adapter::x10a_generation   = 7;
    adapter::x10a_payload      = R"({"hydronic":{"flow_rate":9}})";
    sdk::on_delay              = [](TickType_t delay) {
        check_cycle(delay);
        if (sdk::delays == 1) {
            require(accepted_count(daik::s_x10a) == 1 &&
                                     accepted_count(daik::s_x10a_avail, "online") == 1 &&
                                     retirement_witness::save_calls == 0 &&
                                     (daik::mqtt_retirement_evidence() & 0x010),
                                 "JOURNAL_FAILURE_CANNOT_BLOCK_CURRENT_X10A_METRICS_OR_TRUTHFUL_AVAILABILITY");
            adapter::x10a_generation = 8;
            adapter::x10a_payload    = R"({"hydronic":{"flow_rate":10}})";
        } else if (sdk::delays == 2) {
            require(accepted_count(daik::s_x10a) == 2 && daik::s_last_x10a_cache_gen == 8,
                                 "JOURNAL_FAILURE_STILL_PUBLISHES_CHANGED_CURRENT_METRICS");
            throw StopTask{};
        }
    };
    try {
        sdk::task_fn(nullptr);
    } catch (const StopTask&) {}
}

void journal_prior_quarantined_row() {
    cleanup_fixture();
    journal_seed("altherma_ebla_edla_d_series_4_8kw_monobloc");
    adapter::cfg.profile         = "protocol_s";
    daik::s_stale_values_profile = adapter::cfg.profile;
    auto expected =
        journal_obsolete_topics("altherma_ebla_edla_d_series_4_8kw_monobloc", "protocol_s");
    const std::string historical =
        "homeassistant/sensor/daikin_altherma_esp32_install/hybrid_be_cop/config";
    expected.insert(historical);
    retirement_witness::expected_ack_count = static_cast<int>(expected.size());
    std::set<std::string> acknowledged;
    require(journal_drive(expected, acknowledged) && acknowledged.count(historical),
            "JOURNAL_PREDECESSOR_QUARANTINE_CANNOT_HIDE_HISTORICAL_GROUPED_CONFIG");
    require(!retirement_witness::save_before_retirement,
            "JOURNAL_HISTORICAL_QUARANTINED_PREDECESSOR_IS_ACKED_BEFORE_TARGET_SAVE");
}

int main(int argc, char** argv) {
    const char* scenario = argc > 1 ? argv[1] : "ref_oom_recovery";
    try {
        cJSON_Hooks hooks{json_witness::allocate, json_witness::release};
        cJSON_InitHooks(&hooks);
        if (std::strcmp(scenario, "discovery_guard_retry_deleted") == 0)
            discovery_guard_retry_abandon(false);
        else if (std::strcmp(scenario, "discovery_guard_retry_stop") == 0)
            discovery_guard_retry_abandon(true);
        else if (std::strcmp(scenario, "discovery_guard_retry_protected") == 0)
            discovery_guard_retry_protected();
        else if (std::strcmp(scenario, "discovery_guard_retry_legacy_fixed") == 0)
            discovery_guard_retry_legacy_fixed();
        else if (std::strcmp(scenario, "discovery_guard_ingress_burst") == 0)
            discovery_guard_ingress_burst();
        else if (std::strcmp(scenario, "discovery_guard_ingress_exact") == 0)
            discovery_guard_ingress_exact();
        else if (std::strcmp(scenario, "discovery_guard_ingress_epoch") == 0)
            discovery_guard_ingress_epoch();
        else if (std::strcmp(scenario, "discovery_guard_raw_crash_cleanup") == 0)
            discovery_guard_crash_task(false);
        else if (std::strcmp(scenario, "discovery_guard_raw_crash_notable") == 0)
            discovery_guard_crash_task(true);
        else if (std::strncmp(scenario, "discovery_guard_", 16) == 0)
            discovery_guard_case(scenario + 16);
        else if (std::strcmp(scenario, "transport_source_lifecycle") == 0)
            transport_source_lifecycle();
        else if (std::strcmp(scenario, "independent_source_reconnect") == 0)
            independent_source_reconnect();
        else if (std::strcmp(scenario, "independent_source_cutover") == 0)
            independent_source_cutover();
        else if (std::strcmp(scenario, "availability_retry_oom") == 0)
            availability_retry_oom();
        else if (std::strcmp(scenario, "full_mac_identity") == 0)
            full_mac_identity();
        else if (std::strcmp(scenario, "full_mac_read_failure") == 0)
            full_mac_read_failure();
        else if (std::strcmp(scenario, "legacy_retirement_delivery") == 0)
            legacy_retirement_delivery();
        else if (std::strcmp(scenario, "retirement_oom_recovery") == 0)
            retirement_oom_recovery();
        else if (std::strcmp(scenario, "retained_probe_delivery") == 0)
            retained_probe_delivery();
        else if (std::strcmp(scenario, "stale_value_retirement") == 0)
            stale_value_retirement();
        else if (std::strcmp(scenario, "profile_scoped_label_retirement") == 0)
            profile_scoped_label_retirement();
        else if (std::strcmp(scenario, "profile_cutover_delivery") == 0)
            profile_cutover_delivery();
        else if (std::strcmp(scenario, "periodic_discovery_delivery") == 0)
            periodic_discovery_delivery();
        else if (std::strcmp(scenario, "periodic_discovery_task_timer") == 0)
            periodic_discovery_task_timer();
        else if (std::strcmp(scenario, "profile_return_during_retirement") == 0)
            profile_return_during_retirement();
        else if (std::strcmp(scenario, "profile_retirement_scan_bounds") == 0)
            profile_retirement_scan_bounds();
        else if (std::strcmp(scenario, "retirement_early_ack") == 0)
            retirement_early_ack();
        else if (std::strcmp(scenario, "retirement_after_gate_withdrawal") == 0)
            retirement_after_gate_withdrawal();
        else if (std::strcmp(scenario, "journal_reboot_mid_retirement") == 0)
            journal_reboot_mid_retirement();
        else if (std::strcmp(scenario, "journal_reboot_after_save") == 0)
            journal_reboot_after_save();
        else if (std::strcmp(scenario, "journal_commit_write_through_failure") == 0)
            journal_commit_write_through_failure();
        else if (std::strcmp(scenario, "journal_load_errors") == 0)
            journal_load_errors();
        else if (std::strcmp(scenario, "journal_foreign_scope") == 0)
            journal_foreign_scope();
        else if (std::strcmp(scenario, "journal_foreign_board_scope") == 0)
            journal_foreign_scope(true);
        else if (std::strcmp(scenario, "journal_bootstrap_auto") == 0)
            journal_bootstrap_auto();
        else if (std::strcmp(scenario, "journal_load_oom_recovery") == 0)
            journal_load_oom_recovery();
        else if (std::strcmp(scenario, "journal_failure_live_metrics") == 0)
            journal_failure_live_metrics();
        else if (std::strcmp(scenario, "journal_prior_quarantined_row") == 0)
            journal_prior_quarantined_row();
        else if (std::strcmp(scenario, "discovery_topic_roundtrip") == 0)
            discovery_topic_roundtrip();
        else if (std::strcmp(scenario, "callback_fragments") == 0)
            callback_fragments();
        else if (std::strcmp(scenario, "callback_payload_bounds") == 0)
            callback_payload_bounds();
        else if (std::strcmp(scenario, "callback_epoch_cutover") == 0)
            callback_epoch_cutover();
        else if (std::strcmp(scenario, "callback_queue_full") == 0)
            callback_queue_full();
        else if (std::strcmp(scenario, "callback_timestamp_order") == 0)
            callback_timestamp_order();
        else if (std::strcmp(scenario, "probe_capture_generation") == 0)
            probe_capture_generation();
        else if (std::strcmp(scenario, "probe_proof_expiry") == 0)
            probe_proof_expiry();
        else if (std::strcmp(scenario, "startup_failure_recovery") == 0)
            startup_failure_recovery();
        else if (std::strcmp(scenario, "startup_preserves_concurrent_pause") == 0)
            startup_preserves_concurrent_pause();
        else if (std::strcmp(scenario, "event_registration_failure") == 0)
            event_registration_failure();
        else if (std::strcmp(scenario, "circulation_oom_recovery") == 0)
            circulation_oom_recovery();
        else if (std::strcmp(scenario, "failure_episodes") == 0)
            failure_episodes();
        else if (std::strcmp(scenario, "reconfigure_config_oom") == 0)
            reconfigure_config_oom();
        else if (std::strcmp(scenario, "circulation_probe_postsubscribe_oom") == 0)
            circulation_probe_postsubscribe_oom();
        else if (std::strcmp(scenario, "circulation_saved_postsubscribe_oom") == 0)
            circulation_saved_postsubscribe_oom();
        else if (std::strcmp(scenario, "circulation_saved_epoch_change") == 0)
            circulation_saved_epoch_change();
        else if (std::strcmp(scenario, "circulation_saved_retry") == 0)
            circulation_saved_retry();
        else if (std::strcmp(scenario, "circulation_saved_reconnect_oom") == 0)
            circulation_saved_reconnect_oom();
        else if (std::strcmp(scenario, "circulation_saved_replacement_failure") == 0)
            circulation_saved_replacement_failure();
        else if (std::strcmp(scenario, "circulation_unsubscribe_rejection") == 0)
            circulation_unsubscribe_rejection(false);
        else if (std::strcmp(scenario, "circulation_replace_unsubscribe_rejection") == 0)
            circulation_unsubscribe_rejection(true);
        else if (std::strcmp(scenario, "probe_unsubscribe_rejection") == 0)
            circulation_probe_unsubscribe_rejection(false);
        else if (std::strcmp(scenario, "probe_disabled_unsubscribe_rejection") == 0)
            circulation_probe_unsubscribe_rejection(true);
        else if (std::strcmp(scenario, "shared_subscription_owners") == 0)
            shared_subscription_owners();
        else if (std::strcmp(scenario, "probe_active_replacement") == 0)
            probe_active_replacement(false);
        else if (std::strcmp(scenario, "probe_active_replacement_retire_rejection") == 0)
            probe_active_replacement(true);
        else if (std::strcmp(scenario, "probe_saved_config_without_owner") == 0)
            probe_saved_config_without_owner();
        else if (std::strcmp(scenario, "probe_active_shared_prior_owner") == 0)
            probe_active_shared_prior_owner();
        else if (std::strcmp(scenario, "sdk_event_stack_owner") == 0)
            sdk_event_stack_owner();
        else if (std::strcmp(scenario, "outgoing_heartbeat") == 0)
            outgoing_heartbeat();
        else if (std::strcmp(scenario, "outgoing_stop_context_output") == 0)
            outgoing_stop_context_output();
        else if (std::strcmp(scenario, "outgoing_stop_task_recovery") == 0)
            outgoing_stop_task_recovery();
        else if (std::strcmp(scenario, "outgoing_heater_context") == 0)
            outgoing_heater_context();
        else if (std::strcmp(scenario, "outgoing_heater_populations") == 0)
            outgoing_heater_populations();
        else if (std::strcmp(scenario, "outgoing_heater_seams") == 0)
            outgoing_heater_seams();
        else if (std::strcmp(scenario, "outgoing_heater_maximum") == 0)
            outgoing_heater_maximum();
        else if (std::strcmp(scenario, "outgoing_heater_failures") == 0)
            outgoing_heater_failures();
        else if (std::strcmp(scenario, "outgoing_heater_task_recovery") == 0)
            outgoing_heater_task_recovery();
        else if (std::strcmp(scenario, "outgoing_working_figure") == 0)
            outgoing_working_figure();
        else if (std::strcmp(scenario, "scalar_snapshot_helpers") == 0)
            scalar_snapshot_helpers();
        else if (std::strcmp(scenario, "real_json_consumers") == 0)
            real_json_consumers();
        else
            throw std::runtime_error("unknown scenario");
        std::printf("PASS %s (%d named checks)\n", scenario, checks);
    } catch (const std::exception& e) {
        std::fprintf(stderr, "UNCAUGHT %s\n", e.what());
        return 3;
    }
}
