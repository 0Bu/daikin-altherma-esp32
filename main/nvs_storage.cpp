// Thin NVS helpers for the "daik_cfg" namespace. See nvs_storage.hpp. IDF's own nvs_* C
// functions are called with a leading :: so they don't collide with our daik::nvs_* wrappers.
#include "nvs_storage.hpp"
#include "diag_log.hpp" // diag_printf — the factory-reset restart hold is said once per boot
#include "nvs.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "rtos_guard.hpp"
#include <atomic>
#include <cstdlib>

namespace daik {

static const char* NS = "daik_cfg";
static StaticSemaphore_t s_write_mtx_storage;
static SemaphoreHandle_t s_write_mtx = nullptr;
static std::atomic<bool> s_writes_disabled{false};
static std::atomic<bool> s_initialized{false};

namespace {
using Lock = SemGuard;
}

void nvs_storage_init(bool initialized) {
    s_initialized.store(initialized, std::memory_order_release);
    if (s_write_mtx) return;
    s_write_mtx = xSemaphoreCreateMutexStatic(&s_write_mtx_storage);
    if (!s_write_mtx) {
        ESP_LOGE("nvs", "write mutex alloc failed — aborting (factory reset cannot be serialized)");
        abort();
    }
}

bool nvs_storage_available() { return s_initialized.load(std::memory_order_acquire); }

std::string nvs_get_str(const char* key, const std::string& def) {
    nvs_handle_t h;
    if (::nvs_open(NS, NVS_READONLY, &h) != ESP_OK) return def;
    size_t len = 0;
    std::string out = def;
    if (::nvs_get_str(h, key, nullptr, &len) == ESP_OK && len > 0) {
        out.resize(len);
        if (::nvs_get_str(h, key, out.data(), &len) == ESP_OK) {
            if (!out.empty() && out.back() == '\0') out.pop_back(); // drop NUL terminator
        } else {
            out = def;
        }
    }
    ::nvs_close(h);
    return out;
}

esp_err_t nvs_set_str(const char* key, const std::string& val) {
    Lock lk(s_write_mtx);
    if (!lk.acquired() || s_writes_disabled.load(std::memory_order_acquire))
        return ESP_ERR_INVALID_STATE;
    nvs_handle_t h;
    esp_err_t e = ::nvs_open(NS, NVS_READWRITE, &h);
    if (e != ESP_OK) return e;
    e = ::nvs_set_str(h, key, val.c_str());
    // The NVS API contract requires a commit and this wrapper honours it. On IDF v6.1 the set is
    // already durable (write-through) and the commit returns ESP_OK for a valid handle.
    if (e == ESP_OK) e = ::nvs_commit(h);
    ::nvs_close(h);
    return e;
}

int32_t nvs_get_i32(const char* key, int32_t def) {
    nvs_handle_t h;
    if (::nvs_open(NS, NVS_READONLY, &h) != ESP_OK) return def;
    int32_t v = def;
    ::nvs_get_i32(h, key, &v);
    ::nvs_close(h);
    return v;
}

esp_err_t nvs_set_i32(const char* key, int32_t val) {
    Lock lk(s_write_mtx);
    if (!lk.acquired() || s_writes_disabled.load(std::memory_order_acquire))
        return ESP_ERR_INVALID_STATE;
    nvs_handle_t h;
    esp_err_t e = ::nvs_open(NS, NVS_READWRITE, &h);
    if (e != ESP_OK) return e;
    e = ::nvs_set_i32(h, key, val);
    if (e == ESP_OK) e = ::nvs_commit(h);
    ::nvs_close(h);
    return e;
}

esp_err_t nvs_set_blob(const char* key, const void* data, size_t len) {
    Lock lk(s_write_mtx);
    if (!lk.acquired() || s_writes_disabled.load(std::memory_order_acquire))
        return ESP_ERR_INVALID_STATE;
    nvs_handle_t h;
    esp_err_t e = ::nvs_open(NS, NVS_READWRITE, &h);
    if (e != ESP_OK) return e;
    e = ::nvs_set_blob(h, key, data, len);
    if (e == ESP_OK) e = ::nvs_commit(h);   // one atomic entry: the old value survives a failed write
    ::nvs_close(h);
    return e;
}

esp_err_t nvs_erase_all() {
    Lock lk(s_write_mtx);
    if (!lk.acquired()) return ESP_ERR_NO_MEM;
    // The lock waits out any setter that passed its precondition before the button fired. Once this
    // flag is visible, every later setter fails before opening the namespace and the latch remains
    // set after a successful erase even if a later history/coredump wipe keeps this boot alive.
    s_writes_disabled.store(true, std::memory_order_release);
    nvs_handle_t h;
    esp_err_t e = ::nvs_open(NS, NVS_READWRITE, &h);
    // Nothing has ever been written to this namespace, so there is nothing to erase and the caller's
    // intent ("leave no stored config behind") is already satisfied — report success rather than
    // making a factory reset fail on a device that was already factory-fresh.
    if (e == ESP_ERR_NVS_NOT_FOUND) return ESP_OK;
    if (e != ESP_OK) {
        s_writes_disabled.store(false, std::memory_order_release);
        return e;
    }
    e = ::nvs_erase_all(h);
    // Same as every setter: the API requires the commit; on IDF v6.1 the erase is already durable.
    if (e == ESP_OK) e = ::nvs_commit(h);
    ::nvs_close(h);
    if (e != ESP_OK) s_writes_disabled.store(false, std::memory_order_release);
    return e;
}

bool nvs_factory_reset_latched() { return s_writes_disabled.load(std::memory_order_acquire); }

bool nvs_restart_held_by_factory_reset(const char* who) {
    // A plain load and store, not an exchange (a compare-and-swap loop on this core): two sites
    // held in the same instant could both say it, which costs one duplicate line and nothing else.
    static std::atomic<bool> s_said{false};
    if (!nvs_factory_reset_latched()) return false;
    if (!s_said.load(std::memory_order_relaxed)) {
        s_said.store(true, std::memory_order_relaxed);
        diag_printf("%s: restart held, factory reset in progress\n", who);
    }
    return true;
}

esp_err_t nvs_set_blob_after_factory_reset(const char* key, const void* data, size_t len) {
    Lock lk(s_write_mtx);
    if (!lk.acquired() || !s_writes_disabled.load(std::memory_order_acquire))
        return ESP_ERR_INVALID_STATE;
    nvs_handle_t h;
    esp_err_t    e = ::nvs_open(NS, NVS_READWRITE, &h);
    if (e != ESP_OK) return e;
    e = ::nvs_set_blob(h, key, data, len);
    if (e == ESP_OK) e = ::nvs_commit(h);
    ::nvs_close(h);
    return e;
}

NvsBlobRead nvs_read_blob(const char* key, std::vector<uint8_t>& out) {
    nvs_handle_t h;
    // A read-only open of a namespace that was never written reports NOT_FOUND: a fresh device.
    const esp_err_t open_err = ::nvs_open(NS, NVS_READONLY, &h);
    if (open_err == ESP_ERR_NVS_NOT_FOUND) return NvsBlobRead::NotFound;
    if (open_err != ESP_OK) return NvsBlobRead::Error;
    size_t len = 0;
    esp_err_t e = ::nvs_get_blob(h, key, nullptr, &len);   // query size first
    if (e == ESP_ERR_NVS_NOT_FOUND) {
        ::nvs_close(h);
        return NvsBlobRead::NotFound;
    }
    if (e != ESP_OK || len == 0) {
        ::nvs_close(h);
        return NvsBlobRead::Error;
    }
    out.resize(len);
    e = ::nvs_get_blob(h, key, out.data(), &len);
    ::nvs_close(h);
    return e == ESP_OK ? NvsBlobRead::Ok : NvsBlobRead::Error;
}

bool nvs_get_blob(const char* key, std::vector<uint8_t>& out) {
    return nvs_read_blob(key, out) == NvsBlobRead::Ok;
}

} // namespace daik
