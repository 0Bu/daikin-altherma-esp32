#include "env3.hpp"

#include "config.hpp"
#include "diag_log.hpp"
#include "history.hpp"
#include "logic/env3.hpp"
#include "stack_watch.hpp"

#include "driver/i2c_master.h"
#include "esp_err.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "task_config.hpp"   // TASK_PRIO_* — the firmware-wide priority table
#include "freertos/task.h"

#include <cmath>
#include <cstring>

namespace daik {
namespace {

constexpr uint32_t POLL_MS = 10000;
constexpr int64_t FRESH_US = 30000000;
constexpr int I2C_TIMEOUT_MS = 100;

struct Runtime {
    Env3Status status;
    int64_t    sample_us   = 0;
    bool       i2c_claimed = false;
};

Runtime g_runtime;
portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;

void publish_error(const char* error) {
    portENTER_CRITICAL(&g_mux);
    g_runtime.status.started = true;
    g_runtime.status.connected = false;
    g_runtime.status.error = error;
    ++g_runtime.status.errors;
    portEXIT_CRITICAL(&g_mux);
    history_record_env3(false, 0.0f, 0.0f, 0.0f);
}

void publish_sample(float temperature_c, float humidity_pct, float pressure_hpa) {
    portENTER_CRITICAL(&g_mux);
    g_runtime.status.started = true;
    g_runtime.status.connected = true;
    g_runtime.status.temperature_c = temperature_c;
    g_runtime.status.humidity_pct = humidity_pct;
    g_runtime.status.pressure_hpa = pressure_hpa;
    g_runtime.status.error = "none";
    ++g_runtime.status.samples;
    g_runtime.sample_us = esp_timer_get_time();
    portEXIT_CRITICAL(&g_mux);
    history_record_env3(true, temperature_c, humidity_pct, pressure_hpa);
}

esp_err_t write_reg(i2c_master_dev_handle_t dev, uint8_t reg, uint8_t value) {
    const uint8_t bytes[2] = {reg, value};
    return i2c_master_transmit(dev, bytes, sizeof(bytes), I2C_TIMEOUT_MS);
}

esp_err_t read_reg(i2c_master_dev_handle_t dev, uint8_t reg, uint8_t* data, size_t size) {
    return i2c_master_transmit_receive(dev, &reg, 1, data, size, I2C_TIMEOUT_MS);
}

bool write_reg_verified(i2c_master_dev_handle_t dev, uint8_t reg, uint8_t value) {
    // QMP6988 configuration writes can ACK while the preceding internal operation is still being
    // committed. M5's reference driver leaves 20 ms after every individual setting. Verify the
    // stored byte as well, retrying twice instead of accepting an ACK for an ignored write.
    esp_err_t last_write = ESP_FAIL;
    esp_err_t last_read = ESP_FAIL;
    uint8_t stored = 0xff;
    for (int attempt = 0; attempt < 3; ++attempt) {
        last_write = write_reg(dev, reg, value);
        if (last_write == ESP_OK) {
            vTaskDelay(pdMS_TO_TICKS(20));
            last_read = read_reg(dev, reg, &stored, 1);
            if (last_read == ESP_OK && stored == value) return true;
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
    diag_printf("env3: qmp6988 config rejected reg=%02x wanted=%02x stored=%02x write=%s read=%s\n",
                reg, value, stored, esp_err_to_name(last_write), esp_err_to_name(last_read));
    return false;
}

struct SensorBus {
    i2c_master_bus_handle_t bus = nullptr;
    i2c_master_dev_handle_t sht = nullptr;
    i2c_master_dev_handle_t qmp = nullptr;
    Env3QmpCalibration calibration;
    uint8_t calibration_raw[25] = {};
    uint8_t implausible_logs = 0;
    bool initialized = false;
};

void hex_bytes(const uint8_t* bytes, size_t size, char* out, size_t capacity) {
    static constexpr char HEX[] = "0123456789abcdef";
    if (capacity < size * 2 + 1) {
        if (capacity) out[0] = '\0';
        return;
    }
    for (size_t i = 0; i < size; ++i) {
        out[i * 2] = HEX[bytes[i] >> 4];
        out[i * 2 + 1] = HEX[bytes[i] & 0x0f];
    }
    out[size * 2] = '\0';
}

bool add_device(i2c_master_bus_handle_t bus, uint8_t address, i2c_master_dev_handle_t& out) {
    i2c_device_config_t cfg = {};
    cfg.dev_addr_length = I2C_ADDR_BIT_LEN_7;
    cfg.device_address = address;
    // The ENV III's short transactions do not benefit meaningfully from Fast Mode. Standard Mode
    // gives Grove/side-header wiring and the module's level circuitry much more signal margin.
    cfg.scl_speed_hz = 100000;
    return i2c_master_bus_add_device(bus, &cfg, &out) == ESP_OK;
}

bool create_bus(SensorBus& sensor, int sda, int scl) {
    if (!sensor.bus) {
        i2c_master_bus_config_t cfg = {};
        cfg.i2c_port = I2C_NUM_0;
        cfg.sda_io_num = static_cast<gpio_num_t>(sda);
        cfg.scl_io_num = static_cast<gpio_num_t>(scl);
        cfg.clk_source = I2C_CLK_SRC_DEFAULT;
        cfg.glitch_ignore_cnt = 7;
        cfg.flags.enable_internal_pullup = true;
        if (i2c_new_master_bus(&cfg, &sensor.bus) != ESP_OK) return false;
    }
    return true;
}

void delete_bus(SensorBus& sensor) {
    if (sensor.qmp) {
        i2c_master_bus_rm_device(sensor.qmp);
        sensor.qmp = nullptr;
    }
    if (sensor.sht) {
        i2c_master_bus_rm_device(sensor.sht);
        sensor.sht = nullptr;
    }
    if (sensor.bus) {
        i2c_del_master_bus(sensor.bus);
        sensor.bus = nullptr;
    }
    sensor.initialized = false;
}

bool initialize(SensorBus& sensor, int sda, int scl) {
    if (!create_bus(sensor, sda, scl)) return false;
    // Device handles can fail independently (for example under low heap). Retry only the missing
    // handle on the next cycle; never call an I2C transaction with a null handle after a partial add.
    if (!sensor.sht && !add_device(sensor.bus, ENV3_SHT30_ADDR, sensor.sht)) return false;
    if (!sensor.qmp && !add_device(sensor.bus, ENV3_QMP6988_ADDR, sensor.qmp)) return false;

    uint8_t chip_id = 0;
    if (read_reg(sensor.qmp, 0xd1, &chip_id, 1) != ESP_OK || chip_id != 0x5c) return false;
    // Do not soft-reset on every recovery attempt. A partially started but reachable sensor can be
    // restored through the verified control writes below; repeatedly resetting it before those
    // writes can keep a slow/stuck part from ever leaving reset. Power-on reset still establishes
    // the documented defaults after a real power cycle.
    vTaskDelay(pdMS_TO_TICKS(20));
    if (read_reg(sensor.qmp, 0xa0, sensor.calibration_raw,
                 sizeof(sensor.calibration_raw)) != ESP_OK) return false;
    sensor.calibration = env3_qmp_calibration(sensor.calibration_raw);
    // Match M5's reference sequence exactly: enter normal mode first, then set filter, pressure
    // oversampling and temperature oversampling as separate, settled writes. A back-to-back F1/F4
    // pair was ACKed by the real ENV III while F4 remained 0x00, leaving the ADC asleep forever.
    if (!write_reg_verified(sensor.qmp, 0xf4, 0x03) ||  // normal; P/T initially skipped
        !write_reg_verified(sensor.qmp, 0xf1, 0x02) ||  // IIR coefficient 4
        !write_reg_verified(sensor.qmp, 0xf4, 0x13) ||  // pressure 8x
        !write_reg_verified(sensor.qmp, 0xf4, 0x33))    // temperature 1x
        return false;
    sensor.initialized = true;
    return true;
}

bool read_sample(SensorBus& sensor, float& temperature_c, float& humidity_pct,
                 float& pressure_hpa, const char*& error) {
    const uint8_t command[2] = {0x2c, 0x06};
    if (i2c_master_transmit(sensor.sht, command, sizeof(command), I2C_TIMEOUT_MS) != ESP_OK) {
        error = "sht30_write"; return false;
    }
    vTaskDelay(pdMS_TO_TICKS(20));
    uint8_t sht_raw[6] = {};
    if (i2c_master_receive(sensor.sht, sht_raw, sizeof(sht_raw), I2C_TIMEOUT_MS) != ESP_OK) {
        error = "sht30_read"; return false;
    }
    if (!env3_decode_sht30(sht_raw, temperature_c, humidity_pct)) {
        error = "sht30_crc"; return false;
    }
    uint8_t qmp_raw[6] = {};
    if (read_reg(sensor.qmp, 0xf7, qmp_raw, sizeof(qmp_raw)) != ESP_OK) {
        error = "qmp6988_read"; return false;
    }
    float qmp_temperature = 0.0f;
    env3_decode_qmp6988(sensor.calibration, qmp_raw, qmp_temperature, pressure_hpa);
    const char* implausibility = env3_sample_implausibility(
        temperature_c, humidity_pct, pressure_hpa);
    if (implausibility) {
        // A small, boot-bounded capture makes a real sensor's compensation failure reproducible
        // without turning a persistent fault into /diag + Syslog spam. These are sensor bytes only:
        // no configuration, network address or credential is included.
        if (sensor.implausible_logs < 3) {
            uint8_t qmp_status = 0xff;
            uint8_t qmp_control = 0xff;
            const esp_err_t status_read = read_reg(sensor.qmp, 0xf3, &qmp_status, 1);
            const esp_err_t control_read = read_reg(sensor.qmp, 0xf4, &qmp_control, 1);
            char sht_hex[sizeof(sht_raw) * 2 + 1];
            char qmp_hex[sizeof(qmp_raw) * 2 + 1];
            hex_bytes(sht_raw, sizeof(sht_raw), sht_hex, sizeof(sht_hex));
            hex_bytes(qmp_raw, sizeof(qmp_raw), qmp_hex, sizeof(qmp_hex));
            diag_printf("env3: implausible=%s sht=%s t=%.3fC h=%.3f%% qmp=%s qt=%.3fC p=%.3fhPa stat=%02x/%s ctrl=%02x/%s\n",
                        implausibility, sht_hex, static_cast<double>(temperature_c),
                        static_cast<double>(humidity_pct), qmp_hex,
                        static_cast<double>(qmp_temperature), static_cast<double>(pressure_hpa),
                        qmp_status, esp_err_to_name(status_read), qmp_control,
                        esp_err_to_name(control_read));
            if (sensor.implausible_logs == 0) {
                char calibration_hex[sizeof(sensor.calibration_raw) * 2 + 1];
                hex_bytes(sensor.calibration_raw, sizeof(sensor.calibration_raw),
                          calibration_hex, sizeof(calibration_hex));
                diag_printf("env3: qmp6988 calibration=%s\n", calibration_hex);
            }
            ++sensor.implausible_logs;
        }
        error = "implausible_sample"; return false;
    }
    return true;
}

struct TaskPins {
    int sda;
    int scl;
};

void task(void* argument) {
    const TaskPins pins = *static_cast<const TaskPins*>(argument);
    SensorBus sensor;
    for (;;) {
        stack_watch_sample(StackWatch::Env3);
        if (!sensor.initialized && !initialize(sensor, pins.sda, pins.scl)) {
            publish_error("sensor_not_found");
        } else {
            float temperature = 0.0f, humidity = 0.0f, pressure = 0.0f;
            const char* error = "read_failed";
            if (read_sample(sensor, temperature, humidity, pressure, error)) {
                publish_sample(temperature, humidity, pressure);
            } else {
                publish_error(error);
                // A compensated value can be invalid while the bus and both devices remain fully
                // reachable. Keep normal mode running so a not-yet-ready first QMP conversion gets
                // another observation instead of being trapped in a reset-before-first-sample loop.
                // Transaction/CRC failures still force the previous reinitialization path.
                if (std::strcmp(error, "implausible_sample") != 0) sensor.initialized = false;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(POLL_MS));
    }
}

} // namespace

Env3ProbeResult env3_probe(int sda, int scl) {
    portENTER_CRITICAL(&g_mux);
    if (g_runtime.i2c_claimed) {
        portEXIT_CRITICAL(&g_mux);
        return Env3ProbeResult::BusUnavailable;
    }
    g_runtime.i2c_claimed = true;
    portEXIT_CRITICAL(&g_mux);

    SensorBus sensor;
    const auto finish = [&](Env3ProbeResult result) {
        delete_bus(sensor);
        portENTER_CRITICAL(&g_mux);
        g_runtime.i2c_claimed = false;
        portEXIT_CRITICAL(&g_mux);
        return result;
    };
    if (!create_bus(sensor, sda, scl) ||
        !add_device(sensor.bus, ENV3_SHT30_ADDR, sensor.sht) ||
        !add_device(sensor.bus, ENV3_QMP6988_ADDR, sensor.qmp))
        return finish(Env3ProbeResult::BusUnavailable);

    // QMP6988 identifies itself as 0x5c at 0xd1.  Retry once so a single line disturbance cannot
    // turn a correctly wired sensor into a rejected save.
    bool qmp_ok = false;
    for (int attempt = 0; attempt < 2 && !qmp_ok; ++attempt) {
        uint8_t chip_id = 0;
        qmp_ok = read_reg(sensor.qmp, 0xd1, &chip_id, 1) == ESP_OK && chip_id == 0x5c;
    }
    if (!qmp_ok) return finish(Env3ProbeResult::Qmp6988Unavailable);

    // SHT30 has no chip-id register.  A successful single-shot transaction with both documented
    // CRC bytes valid is the positive identity/reachability proof instead of merely seeing 0x44 ACK.
    bool sht_ok = false;
    for (int attempt = 0; attempt < 2 && !sht_ok; ++attempt) {
        const uint8_t command[2] = {0x2c, 0x06};
        uint8_t raw[6] = {};
        if (i2c_master_transmit(sensor.sht, command, sizeof(command), I2C_TIMEOUT_MS) != ESP_OK)
            continue;
        vTaskDelay(pdMS_TO_TICKS(20));
        if (i2c_master_receive(sensor.sht, raw, sizeof(raw), I2C_TIMEOUT_MS) != ESP_OK)
            continue;
        float temperature = 0.0f, humidity = 0.0f;
        sht_ok = env3_decode_sht30(raw, temperature, humidity);
    }
    return finish(sht_ok ? Env3ProbeResult::Ok : Env3ProbeResult::Sht30Unavailable);
}

void env3_start() {
    const Config cfg = config();
    // config_load and POST /set_env3 enforce this too. Keep the task boundary fail-closed so a
    // future caller cannot start an M5Stack-only accessory from a stale or handcrafted Config.
    if (!cfg.env3_enabled || !env3_board_supported(cfg)) return;
    // This boot-only task owns I2C0 until reboot. Keep its pins in immutable static storage rather
    // than copying the allocating Config after entering the FreeRTOS C task boundary.
    static const TaskPins pins{cfg.env3_sda, cfg.env3_scl};
    portENTER_CRITICAL(&g_mux);
    if (g_runtime.i2c_claimed) {
        portEXIT_CRITICAL(&g_mux);
        return;
    }
    g_runtime.i2c_claimed    = true;
    g_runtime.status.started = true;
    g_runtime.status.error   = "collecting";
    portEXIT_CRITICAL(&g_mux);
    if (xTaskCreate(task, "env3", 4096, const_cast<TaskPins*>(&pins), TASK_PRIO_ENV3, nullptr) !=
        pdPASS) {
        portENTER_CRITICAL(&g_mux);
        g_runtime.i2c_claimed = false;
        portEXIT_CRITICAL(&g_mux);
        publish_error("task_start_failed");
        // /status names the state (task_start_failed); /diag and syslog (and serial, which
        // diag_printf echoes to) say when and why, which a board without a serial console
        // otherwise never learns.
        diag_printf("env3: task alloc FAILED — ENV III not read this boot\n");
        return;
    }
    ESP_LOGI("env3", "ENV III started: SDA=%d SCL=%d", cfg.env3_sda, cfg.env3_scl);
}

Env3Status env3_status() {
    portENTER_CRITICAL(&g_mux);
    Env3Status out = g_runtime.status;
    const int64_t sample_us = g_runtime.sample_us;
    portEXIT_CRITICAL(&g_mux);
    if (sample_us > 0) {
        const int64_t age_us = esp_timer_get_time() - sample_us;
        out.age_s = static_cast<uint32_t>(age_us > 0 ? age_us / 1000000 : 0);
        out.fresh = out.connected && age_us >= 0 && age_us <= FRESH_US;
    }
    return out;
}

} // namespace daik
