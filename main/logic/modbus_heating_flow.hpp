#pragma once

#include "hydronic_hourly.hpp"
#include "modbus_heating_persist.hpp"

#include <cstdint>

namespace daik::logic {

struct ModbusHeatingFlowReport {
    HydronicMinimumWindows windows;
    uint16_t               minimum_tenths = 0;
    bool                   supported      = false;
};

// Only the rounded flow and its five-minute locations are needed. A dated RAM ring keeps this
// population independent of both the persisted X10A hydronic journal and the legacy pump minimum.
class ModbusHeatingFlow {
    struct Hour {
        uint32_t utc_hour       = 0;
        uint16_t minimum_tenths = 0;
        uint16_t slots          = 0;
    };
    Hour    hours_[HYDRONIC_WINDOW_HOURS]{};
    int64_t last_us_           = -1;
    int64_t clock_offset_us_   = -1;
    int64_t eligible_since_us_ = -1;
    bool    dirty_             = false;
    bool    clock_stepped_     = false;

    bool clock_matches(int64_t now_us, int64_t wall_us) const {
        if (last_us_ < 0 || now_us < last_us_ || wall_us < now_us) return false;
        const int64_t shift_us = wall_us - now_us - clock_offset_us_;
        return shift_us >= -2000000 && shift_us <= 2000000;
    }

    bool has_data() const noexcept {
        for (const auto& hour : hours_)
            if (hour.minimum_tenths > 0 && (hour.slots & 0x0fffu) != 0) return true;
        return false;
    }

public:
    void reset() {
        for (auto& hour : hours_) hour = {};
        last_us_           = -1;
        clock_offset_us_   = -1;
        eligible_since_us_ = -1;
        dirty_             = false;
        clock_stepped_     = false;
    }

    void break_run() { eligible_since_us_ = -1; }

    bool dirty() const noexcept { return dirty_; }
    void clear_dirty() noexcept { dirty_ = false; }

    bool consume_clock_stepped() noexcept {
        const bool stepped = clock_stepped_;
        clock_stepped_     = false;
        return stepped;
    }

    void record(int64_t now_us, int64_t started_us, int64_t wall_us, uint16_t flow_tenths) {
        if (now_us < 0 || wall_us <= 0 || wall_us < now_us || wall_us / 1000000 > UINT32_MAX) {
            break_run();
            return;
        }
        if (last_us_ >= 0) {
            if (!clock_matches(now_us, wall_us)) {
                const bool was_stepped = clock_stepped_;
                const bool had_data    = has_data();
                reset();
                clock_stepped_ = was_stepped || had_data;
            } else if (now_us - last_us_ > HYDRONIC_MAX_GAP_US) {
                break_run();
            }
        }
        if (clock_offset_us_ < 0) clock_offset_us_ = wall_us - now_us;
        last_us_ = now_us;
        if (started_us < 0 || started_us > now_us || now_us - started_us > HYDRONIC_MAX_GAP_US ||
            !flow_tenths) {
            break_run();
            return;
        }
        if (eligible_since_us_ < 0) eligible_since_us_ = now_us;
        if (now_us - eligible_since_us_ < HYDRONIC_SETTLE_US) return;

        const int64_t unix_s   = (now_us + clock_offset_us_) / 1000000;
        const auto    utc_hour = static_cast<uint32_t>(unix_s / 3600);
        const auto    bit      = static_cast<uint16_t>(1u << (unix_s % 3600 / 300));
        auto&         hour     = hours_[utc_hour % HYDRONIC_WINDOW_HOURS];
        if (hour.utc_hour != utc_hour || !hour.minimum_tenths ||
            flow_tenths < hour.minimum_tenths) {
            hour   = {utc_hour, flow_tenths, bit};
            dirty_ = true;
        } else if (hour.minimum_tenths == flow_tenths) {
            const uint16_t updated = static_cast<uint16_t>(hour.slots | bit);
            if (updated != hour.slots) {
                hour.slots = updated;
                dirty_     = true;
            }
        }
    }

    bool export_page(int64_t now_us, int64_t wall_us, ModbusHeatingFlowPage& out) const {
        out = {};
        if (!clock_matches(now_us, wall_us) || wall_us / 1000000 > UINT32_MAX) return false;
        const int64_t unix_s_i64 = (now_us + clock_offset_us_) / 1000000;
        if (unix_s_i64 <= 0 || unix_s_i64 > UINT32_MAX) return false;
        const auto unix_s   = static_cast<uint32_t>(unix_s_i64);
        const auto cur_hour = unix_s / 3600;
        if (cur_hour < HYDRONIC_WINDOW_HOURS - 1) return false;
        const uint32_t first = cur_hour - static_cast<uint32_t>(HYDRONIC_WINDOW_HOURS - 1);
        out.base_utc_hour    = cur_hour;
        out.unix_s           = unix_s;
        bool any             = false;
        for (uint32_t h = first; h <= cur_hour; ++h) {
            const auto& hour = hours_[h % HYDRONIC_WINDOW_HOURS];
            const auto  mask = static_cast<uint16_t>(hour.slots & 0x0fffu);
            if (hour.utc_hour == h && hour.minimum_tenths > 0 && mask != 0) {
                const size_t idx        = h - first;
                out.minimum_tenths[idx] = hour.minimum_tenths;
                out.slots[idx]          = mask;
                any                     = true;
            }
        }
        if (!any) out = {};
        return any;
    }

    bool restore_page(const ModbusHeatingFlowPage& page, int64_t now_us, int64_t wall_us) {
        if (now_us < 0 || wall_us <= 0 || wall_us < now_us || wall_us / 1000000 > UINT32_MAX ||
            !modbus_heating_flow_page_valid(page, false))
            return false;
        const auto now_unix_s = static_cast<uint32_t>(wall_us / 1000000);
        const auto cur_hour   = now_unix_s / 3600;
        if (page.unix_s > now_unix_s || page.base_utc_hour > cur_hour) return false;
        if (last_us_ >= 0 && !clock_matches(now_us, wall_us)) return false;

        const uint32_t first_hour =
            cur_hour >= HYDRONIC_WINDOW_HOURS - 1
                ? cur_hour - static_cast<uint32_t>(HYDRONIC_WINDOW_HOURS - 1)
                : 0;
        bool merged = false;
        for (size_t i = 0; i < HYDRONIC_WINDOW_HOURS; ++i) {
            if (!page.minimum_tenths[i]) continue;
            const uint32_t back = static_cast<uint32_t>(HYDRONIC_WINDOW_HOURS - 1 - i);
            if (page.base_utc_hour < back) continue;
            const uint32_t h = page.base_utc_hour - back;
            if (h < first_hour || h > cur_hour) continue;

            auto&          cur  = hours_[h % HYDRONIC_WINDOW_HOURS];
            const uint16_t mask = static_cast<uint16_t>(page.slots[i] & 0x0fffu);
            if (cur.utc_hour != h || !cur.minimum_tenths ||
                page.minimum_tenths[i] < cur.minimum_tenths) {
                cur = {h, page.minimum_tenths[i], mask};
            } else if (cur.minimum_tenths == page.minimum_tenths[i]) {
                cur.slots |= mask;
            }
            merged = true;
        }
        if (!merged) return false;
        if (last_us_ < 0) {
            clock_offset_us_ = wall_us - now_us;
            last_us_         = now_us;
        }
        return true;
    }

    ModbusHeatingFlowReport report(int64_t now_us, int64_t wall_us) const {
        ModbusHeatingFlowReport r;
        r.supported = true;
        if (!clock_matches(now_us, wall_us) || wall_us / 1000000 > UINT32_MAX) return r;
        const int64_t unix_s = (now_us + clock_offset_us_) / 1000000;

        const int64_t first = unix_s / 3600 - static_cast<int64_t>(HYDRONIC_WINDOW_HOURS) + 1;
        if (first < 0) return r;
        for (const auto& hour : hours_) {
            if (!hour.minimum_tenths || hour.utc_hour < first || hour.utc_hour > unix_s / 3600)
                continue;
            if (!r.minimum_tenths || hour.minimum_tenths < r.minimum_tenths) {
                r.minimum_tenths = hour.minimum_tenths;
                r.windows        = {};
            }
            if (hour.minimum_tenths == r.minimum_tenths)
                r.windows.masks[hour.utc_hour - first] = hour.slots;
        }
        if (r.minimum_tenths) r.windows.first_bucket = first;
        return r;
    }
};

} // namespace daik::logic
