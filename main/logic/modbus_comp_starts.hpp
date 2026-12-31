#pragma once
// Standalone observed Modbus compressor start counter.
// Counts rising edges (0 -> 1) on FC04 Input 31 without requiring Plant Diagnostics,
// preserving the 5-second full-cycle cadence when diagnostics are disabled.
// Pure + IDF-free + zero heap allocation; bounded 24-hour ring in RAM only.
#include <cstddef>
#include <cstdint>
#include "modbus.hpp"

namespace daik::logic {

inline constexpr int64_t  MB_COMP_STARTS_MAX_GAP_MS      = 15000;
inline constexpr int64_t  MB_COMP_STARTS_HOUR_MS         = 3600000;
inline constexpr size_t   MB_COMP_STARTS_WINDOW_HOURS    = 24;
inline constexpr uint32_t MB_COMP_STARTS_PERSIST_MAGIC   = 0x5343424du; // "MBCS" little-endian
inline constexpr uint16_t MB_COMP_STARTS_PERSIST_VERSION = 1;
inline constexpr uint32_t MB_COMP_STARTS_JOURNAL_DT_S    = 3600;

struct CompStartsPackedBin {
    uint16_t starts;     // saturating hourly rising edges
    uint16_t gaps;       // saturating hourly continuity breaks
    uint16_t observed_s; // 0..3600 observed seconds in this hour
};
static_assert(sizeof(CompStartsPackedBin) == 6, "packed comp-starts hour bin must be 6 bytes");

// Wire/RAM persistence payload for ModbusCompStartsTracker. Trivially copyable with zero padding
// so it can sit in a .noinit union and in one 256-byte history flash journal record (160 <= 192).
// bins[0] is the newest (head) hour; bins[age] is `age` hours earlier.
struct CompStartsFlashPayload {
    uint32_t            magic;
    uint16_t            version;
    uint8_t             observed;
    uint8_t             reserved;
    uint32_t            starts_session;
    uint32_t            gaps_session;
    CompStartsPackedBin bins[MB_COMP_STARTS_WINDOW_HOURS];
};
static_assert(sizeof(CompStartsFlashPayload) == 160,
              "CompStartsFlashPayload must stay 160 bytes with no padding");

constexpr bool mb_comp_starts_payload_valid(const CompStartsFlashPayload& p) noexcept {
    if (p.magic != MB_COMP_STARTS_PERSIST_MAGIC || p.version != MB_COMP_STARTS_PERSIST_VERSION ||
        p.reserved != 0 || p.observed > 1)
        return false;
    for (size_t i = 0; i < MB_COMP_STARTS_WINDOW_HOURS; ++i) {
        if (p.bins[i].observed_s > 3600u) return false;
    }
    return true;
}

// Validate wire/flash bytes without copying a 160-byte payload onto tight task stacks.
constexpr bool mb_comp_starts_payload_valid_bytes(const uint8_t* raw, size_t len) noexcept {
    if (!raw || len < sizeof(CompStartsFlashPayload)) return false;
    const auto u16 = [&](size_t off) noexcept -> uint16_t {
        return static_cast<uint16_t>(static_cast<uint16_t>(raw[off]) |
                                     (static_cast<uint16_t>(raw[off + 1]) << 8));
    };
    const uint32_t magic = static_cast<uint32_t>(u16(0)) | (static_cast<uint32_t>(u16(2)) << 16);
    if (magic != MB_COMP_STARTS_PERSIST_MAGIC || u16(4) != MB_COMP_STARTS_PERSIST_VERSION ||
        raw[6] > 1 || raw[7] != 0)
        return false;
    for (size_t i = 0; i < MB_COMP_STARTS_WINDOW_HOURS; ++i) {
        if (u16(16 + i * 6 + 4) > 3600u) return false;
    }
    return true;
}

constexpr bool mb_comp_state_from_raw(uint16_t raw, bool& out_running) noexcept {
    // Rejects mb_is_special(raw) (32765..32767) and any non-binary raw value > 1.
    if (raw > 1) return false;
    out_running = (raw == 1);
    return true;
}

struct ModbusCompStartsSnapshot {
    uint32_t starts_session = 0;
    uint32_t starts_24h     = 0;
    uint32_t gaps_session   = 0;
    uint32_t gaps_24h       = 0;
    uint32_t observed_s_24h = 0;
    uint8_t  cadence_s      = 5;
    bool     observed       = false;
    bool     continuity_ok  = false;
};

class ModbusCompStartsTracker {
public:
    struct HourBin {
        uint32_t starts      = 0;
        uint32_t gaps        = 0;
        uint32_t observed_ms = 0;
    };

    void reset() noexcept {
        tracked_target_gen_ = 0;
        tracked_link_gen_   = 0;
        last_valid_ms_      = 0;
        head_hour_          = 0;
        head_idx_           = 0;
        starts_session_     = 0;
        gaps_session_       = 0;
        observed_           = false;
        prev_known_         = false;
        prev_running_       = false;
        for (size_t i = 0; i < MB_COMP_STARTS_WINDOW_HOURS; ++i) bins_[i] = HourBin{};
    }

    void observe_sample(uint32_t target_gen, uint32_t link_gen, bool running,
                        int64_t now_ms) noexcept {
        if (target_gen == 0 || link_gen == 0 || now_ms < 0) return;
        if (!observed_ || target_gen != tracked_target_gen_) {
            reset();
            tracked_target_gen_ = target_gen;
            tracked_link_gen_   = link_gen;
            last_valid_ms_      = now_ms;
            head_hour_          = now_ms / MB_COMP_STARTS_HOUR_MS;
            observed_           = true;
            prev_known_         = true;
            prev_running_       = running;
            return;
        }
        if (now_ms < last_valid_ms_) return;

        const int64_t prev_hour = last_valid_ms_ / MB_COMP_STARTS_HOUR_MS;
        const int64_t curr_hour = now_ms / MB_COMP_STARTS_HOUR_MS;
        const int64_t dt_ms     = now_ms - last_valid_ms_;
        const bool    continuous =
            link_gen == tracked_link_gen_ && prev_known_ && dt_ms <= MB_COMP_STARTS_MAX_GAP_MS;

        if (continuous) {
            if (curr_hour > prev_hour) {
                const int64_t boundary_ms = curr_hour * MB_COMP_STARTS_HOUR_MS;
                add_observed_ms_(bins_[head_idx_], boundary_ms - last_valid_ms_);
                advance_hours_(curr_hour);
                add_observed_ms_(bins_[head_idx_], now_ms - boundary_ms);
            } else {
                add_observed_ms_(bins_[head_idx_], dt_ms);
            }
            if (!prev_running_ && running) {
                sat_inc_(starts_session_);
                sat_inc_(bins_[head_idx_].starts);
            }
        } else {
            advance_hours_(curr_hour);
            if (prev_known_) {
                sat_inc_(gaps_session_);
                sat_inc_(bins_[head_idx_].gaps);
            }
        }

        tracked_link_gen_ = link_gen;
        prev_known_       = true;
        prev_running_     = running;
        last_valid_ms_    = now_ms;
    }

    void observe_missing(uint32_t target_gen, uint32_t link_gen, int64_t now_ms) noexcept {
        (void)link_gen;
        on_link_break(target_gen, now_ms);
    }

    void on_link_break(uint32_t target_gen, int64_t now_ms) noexcept {
        if (!observed_ || target_gen != tracked_target_gen_ || now_ms < 0) return;
        advance_hours_(now_ms / MB_COMP_STARTS_HOUR_MS);
        if (prev_known_) {
            sat_inc_(gaps_session_);
            sat_inc_(bins_[head_idx_].gaps);
            prev_known_ = false;
        }
    }

    ModbusCompStartsSnapshot snapshot(int64_t now_ms, bool connected, uint32_t current_link_gen,
                                      uint8_t cadence_s) const noexcept {
        ModbusCompStartsSnapshot s;
        s.cadence_s = cadence_s;
        if (!observed_) return s;

        s.observed       = true;
        s.starts_session = starts_session_;
        s.gaps_session   = gaps_session_;
        s.continuity_ok  = connected && prev_known_ && current_link_gen != 0 &&
                          current_link_gen == tracked_link_gen_ && now_ms >= last_valid_ms_ &&
                          (now_ms - last_valid_ms_) <= MB_COMP_STARTS_MAX_GAP_MS;

        const int64_t curr_hour = now_ms >= 0 ? (now_ms / MB_COMP_STARTS_HOUR_MS) : head_hour_;
        const int64_t shift     = curr_hour > head_hour_ ? (curr_hour - head_hour_) : 0;
        if (shift < static_cast<int64_t>(MB_COMP_STARTS_WINDOW_HOURS)) {
            const size_t active_bins = MB_COMP_STARTS_WINDOW_HOURS - static_cast<size_t>(shift);
            uint32_t     total_ms    = 0;
            for (size_t age = 0; age < active_bins; ++age) {
                const size_t idx =
                    (head_idx_ + MB_COMP_STARTS_WINDOW_HOURS - age) % MB_COMP_STARTS_WINDOW_HOURS;
                s.starts_24h = sat_add_u32_(s.starts_24h, bins_[idx].starts);
                s.gaps_24h   = sat_add_u32_(s.gaps_24h, bins_[idx].gaps);
                total_ms     = sat_add_u32_(total_ms, bins_[idx].observed_ms);
            }
            const uint32_t obs_s = total_ms / 1000u;
            s.observed_s_24h     = obs_s > 86400u ? 86400u : obs_s;
        }
        return s;
    }

    void export_payload(int64_t now_ms, CompStartsFlashPayload& p) const noexcept {
        p          = CompStartsFlashPayload{};
        p.magic    = MB_COMP_STARTS_PERSIST_MAGIC;
        p.version  = MB_COMP_STARTS_PERSIST_VERSION;
        p.observed = observed_ ? 1 : 0;
        p.reserved = 0;
        if (!observed_) return;

        p.starts_session = starts_session_;
        p.gaps_session   = gaps_session_;

        const int64_t curr_hour = now_ms >= 0 ? (now_ms / MB_COMP_STARTS_HOUR_MS) : head_hour_;
        const int64_t shift     = curr_hour > head_hour_ ? (curr_hour - head_hour_) : 0;
        if (shift < static_cast<int64_t>(MB_COMP_STARTS_WINDOW_HOURS)) {
            const size_t active_bins = MB_COMP_STARTS_WINDOW_HOURS - static_cast<size_t>(shift);
            for (size_t age = 0; age < active_bins; ++age) {
                const size_t src_idx =
                    (head_idx_ + MB_COMP_STARTS_WINDOW_HOURS - age) % MB_COMP_STARTS_WINDOW_HOURS;
                const size_t dst_age = age + static_cast<size_t>(shift);
                const auto&  b       = bins_[src_idx];
                p.bins[dst_age].starts =
                    b.starts > UINT16_MAX ? UINT16_MAX : static_cast<uint16_t>(b.starts);
                p.bins[dst_age].gaps =
                    b.gaps > UINT16_MAX ? UINT16_MAX : static_cast<uint16_t>(b.gaps);
                p.bins[dst_age].observed_s = static_cast<uint16_t>(b.observed_ms / 1000u);
            }
        }
    }

    // Adopt or merge a persisted snapshot across a reboot or OTA update. Always books the reboot
    // blind interval as one continuity gap and never synthesizes a compressor start. If this boot
    // already observed live samples before flash restore completed (e.g. while awaiting SNTP),
    // merges the persisted counts underneath without disturbing live continuity.
    bool restore_persisted(uint32_t target_gen, const CompStartsFlashPayload& saved,
                           uint32_t age_hours, int64_t now_ms) noexcept {
        if (target_gen == 0 || now_ms < 0 || !mb_comp_starts_payload_valid(saved) ||
            !saved.observed)
            return false;

        const int64_t curr_hour = now_ms / MB_COMP_STARTS_HOUR_MS;
        if (!observed_ || target_gen != tracked_target_gen_) {
            reset();
            tracked_target_gen_ = target_gen;
            tracked_link_gen_   = 0;
            last_valid_ms_      = now_ms;
            head_hour_          = curr_hour;
            head_idx_           = 0;
            observed_           = true;
            prev_known_         = false;
            prev_running_       = false;
            starts_session_     = saved.starts_session;
            gaps_session_       = sat_add_u32_(saved.gaps_session, 1u);
            for (size_t age = 0; age < MB_COMP_STARTS_WINDOW_HOURS; ++age) {
                const uint64_t dst_age = static_cast<uint64_t>(age) + age_hours;
                if (dst_age >= MB_COMP_STARTS_WINDOW_HOURS) continue;
                const size_t idx =
                    (head_idx_ + MB_COMP_STARTS_WINDOW_HOURS - static_cast<size_t>(dst_age)) %
                    MB_COMP_STARTS_WINDOW_HOURS;
                bins_[idx].starts      = saved.bins[age].starts;
                bins_[idx].gaps        = saved.bins[age].gaps;
                bins_[idx].observed_ms = static_cast<uint32_t>(saved.bins[age].observed_s) * 1000u;
            }
            sat_inc_(bins_[head_idx_].gaps);
            return true;
        }

        // Merge underneath already-live samples collected on this boot before flash restore ran.
        advance_hours_(curr_hour);
        starts_session_ = sat_add_u32_(starts_session_, saved.starts_session);
        gaps_session_   = sat_add_u32_(gaps_session_, sat_add_u32_(saved.gaps_session, 1u));
        for (size_t age = 0; age < MB_COMP_STARTS_WINDOW_HOURS; ++age) {
            const uint64_t dst_age = static_cast<uint64_t>(age) + age_hours;
            if (dst_age >= MB_COMP_STARTS_WINDOW_HOURS) continue;
            const size_t idx =
                (head_idx_ + MB_COMP_STARTS_WINDOW_HOURS - static_cast<size_t>(dst_age)) %
                MB_COMP_STARTS_WINDOW_HOURS;
            bins_[idx].starts = sat_add_u32_(bins_[idx].starts, saved.bins[age].starts);
            bins_[idx].gaps   = sat_add_u32_(bins_[idx].gaps, saved.bins[age].gaps);
            add_observed_ms_(bins_[idx], static_cast<int64_t>(saved.bins[age].observed_s) * 1000);
        }
        // Attribute the reboot blind gap to the hour this boot started (if still within 24 h).
        if (static_cast<uint64_t>(head_hour_) < MB_COMP_STARTS_WINDOW_HOURS) {
            const size_t boot_idx =
                (head_idx_ + MB_COMP_STARTS_WINDOW_HOURS - static_cast<size_t>(head_hour_)) %
                MB_COMP_STARTS_WINDOW_HOURS;
            sat_inc_(bins_[boot_idx].gaps);
        }
        return true;
    }

private:
    static constexpr void sat_inc_(uint32_t& v) noexcept {
        v += static_cast<uint32_t>(v < UINT32_MAX);
    }

    static constexpr uint32_t sat_add_u32_(uint32_t a, uint32_t b) noexcept {
        return a > UINT32_MAX - b ? UINT32_MAX : a + b;
    }

    static constexpr void add_observed_ms_(HourBin& bin, int64_t dt_ms) noexcept {
        if (dt_ms <= 0) return;
        const uint32_t cap  = static_cast<uint32_t>(MB_COMP_STARTS_HOUR_MS);
        const uint32_t inc  = dt_ms > cap ? cap : static_cast<uint32_t>(dt_ms);
        const uint32_t next = sat_add_u32_(bin.observed_ms, inc);
        bin.observed_ms     = next > cap ? cap : next;
    }

    void advance_hours_(int64_t curr_hour) noexcept {
        if (curr_hour <= head_hour_) return;
        const int64_t diff = curr_hour - head_hour_;
        if (diff >= static_cast<int64_t>(MB_COMP_STARTS_WINDOW_HOURS)) {
            for (size_t i = 0; i < MB_COMP_STARTS_WINDOW_HOURS; ++i) bins_[i] = HourBin{};
            head_idx_ = 0;
        } else {
            const size_t steps = static_cast<size_t>(diff);
            for (size_t i = 0; i < steps; ++i) {
                head_idx_        = (head_idx_ + 1) % MB_COMP_STARTS_WINDOW_HOURS;
                bins_[head_idx_] = HourBin{};
            }
        }
        head_hour_ = curr_hour;
    }

    uint32_t tracked_target_gen_ = 0;
    uint32_t tracked_link_gen_   = 0;
    int64_t  last_valid_ms_      = 0;
    int64_t  head_hour_          = 0;
    size_t   head_idx_           = 0;
    uint32_t starts_session_     = 0;
    uint32_t gaps_session_       = 0;
    bool     observed_           = false;
    bool     prev_known_         = false;
    bool     prev_running_       = false;
    HourBin  bins_[MB_COMP_STARTS_WINDOW_HOURS]{};
};

} // namespace daik::logic
