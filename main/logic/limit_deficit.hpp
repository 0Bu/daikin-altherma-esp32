#pragma once

#include <algorithm>
#include <climits>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <type_traits>

namespace daik::logic::limit_deficit {

// Project observation and heuristic constants (not manufacturer limits).
// Bound into the journal rule fingerprint in limit_deficit_hourly.hpp.
constexpr int64_t  MAX_GAP_US = 15000000LL;          // 15 s max endpoint gap
constexpr int64_t  SETTLE_US  = 900000000LL;         // 900 s continuous confirmed space heating
constexpr int16_t  DEFICIT_THRESHOLD_TENTHS   = -20; // -2.0 K (lwt - target <= -2.0 K)
constexpr uint64_t NOTICE_US                  = 1800000000LL;   // 1800 s (30 min)
constexpr uint64_t MAX_CONSECUTIVE_DEFICIT_US = 86400000000ULL; // 24 h rolling window cap

constexpr size_t LIMITER_CHANNELS = 9;

enum class LimiterChannel : uint8_t {
    DropDischarge = 0,
    DropInvCurrent,
    DropHp,
    DropLp,
    DropFin,
    DropOther,
    SilentMode,
    LowNoise,
    PowerLimit,
    Count
};
static_assert(size_t(LimiterChannel::Count) == LIMITER_CHANNELS);

constexpr uint16_t limiter_mask(LimiterChannel c) {
    return static_cast<uint16_t>(1u << unsigned(c));
}
constexpr uint16_t ALL_LIMITERS = static_cast<uint16_t>((1u << LIMITER_CHANNELS) - 1u);
constexpr uint16_t CAP_DEFICIT  = static_cast<uint16_t>(1u << 9);
constexpr uint16_t CAP_RETRIES  = static_cast<uint16_t>(1u << 10);
constexpr uint16_t ALL_CAPS     = static_cast<uint16_t>(ALL_LIMITERS | CAP_DEFICIT | CAP_RETRIES);

enum class Bit : uint8_t { Unknown = 0, Off = 1, On = 2 };

struct Sample {
    Bit     limiter[LIMITER_CHANNELS]{};
    int16_t lwt_tenths              = 0;
    int16_t target_tenths           = 0;
    uint8_t power_limit_steps_mask  = 0;
    bool    space_heating_confirmed = false;
};

template <class Time, class Count> struct Counters {
    uint64_t max_consecutive_deficit_us = 0;
    Time     space_heating_us = 0, settled_us = 0, deficit_us = 0;
    Time     any_limiter_deficit_us = 0, unthrottled_deficit_us = 0, unknown_limiter_deficit_us = 0;
    Time     limiter_observed_us = 0, limiter_complete_us = 0;
    Time     evaluable_us[LIMITER_CHANNELS]{}, active_us[LIMITER_CHANNELS]{};
    Time     evaluable_deficit_us[LIMITER_CHANNELS]{}, overlap_deficit_us[LIMITER_CHANNELS]{};
    int16_t  min_deviation_tenths = INT16_MAX;
    Count    samples = 0, settled_samples = 0, deficit_samples = 0;
    Count    active_samples[LIMITER_CHANNELS]{}, overlap_deficit_samples[LIMITER_CHANNELS]{};
    uint8_t  power_limit_steps_mask = 0;
    bool     saturated              = false;
};

using Hour   = Counters<uint32_t, uint16_t>;
using Totals = Counters<uint64_t, uint32_t>;
static_assert(std::is_trivially_copyable<Hour>::value && std::is_trivially_copyable<Totals>::value,
              "nonallocating POD");
static_assert(sizeof(Hour) <= 232 && sizeof(Totals) <= 464, "limit-deficit representation bound");

template <class C>
inline constexpr decltype(&C::space_heating_us) kCounterDurs[] = {
    &C::space_heating_us,
    &C::settled_us,
    &C::deficit_us,
    &C::any_limiter_deficit_us,
    &C::unthrottled_deficit_us,
    &C::unknown_limiter_deficit_us,
    &C::limiter_observed_us,
    &C::limiter_complete_us,
};
template <class C>
inline constexpr decltype(&C::samples) kCounterSamples[] = {
    &C::samples,
    &C::settled_samples,
    &C::deficit_samples,
};
template <class C>
inline constexpr decltype(&C::evaluable_us) kCounterChDurs[] = {
    &C::evaluable_us,
    &C::active_us,
    &C::evaluable_deficit_us,
    &C::overlap_deficit_us,
};
template <class C>
inline constexpr decltype(&C::active_samples) kCounterChSamples[] = {
    &C::active_samples,
    &C::overlap_deficit_samples,
};

template <class T, class U> inline void add(T& into, U value, bool& saturated) {
    if (uint64_t(value) > uint64_t(std::numeric_limits<T>::max() - into)) {
        into      = std::numeric_limits<T>::max();
        saturated = true;
    } else {
        into = T(into + value);
    }
}

struct State {
    Sample   previous;
    int64_t  previous_us                    = -1;
    uint64_t settling_us                    = 0;
    uint64_t current_consecutive_deficit_us = 0;
    uint32_t generation                     = 0;
    uint32_t schema_fp                      = 0;
    uint16_t capability_mask                = 0;
    int16_t  active_target_tenths           = 0;
    bool     active                         = false;
    bool     settled                        = false;
    bool     prev_space_heating             = false;
    bool     prev_deficit                   = false;
};
static_assert(std::is_trivially_copyable<State>::value && std::is_standard_layout<State>::value &&
                  sizeof(State) <= 64 && sizeof(Sample) <= 16,
              "bounded nonallocating reducer");

enum class Admission : uint8_t { Paused, Seeded, Continued };

inline void reset_settling(State& s) {
    s.settling_us                    = 0;
    s.current_consecutive_deficit_us = 0;
    s.active_target_tenths           = 0;
    s.settled                        = false;
    s.prev_space_heating             = false;
    s.prev_deficit                   = false;
}

inline void pause(State& s) {
    s.active      = false;
    s.previous_us = -1;
    reset_settling(s);
}

inline int16_t clamp_deviation(int32_t diff) {
    if (diff < -32767) return -32767;
    if (diff > 32766) return 32766;
    return static_cast<int16_t>(diff);
}

inline Admission step(State& st, Hour& hour, int64_t now, uint32_t generation, uint32_t schema_fp,
                      uint16_t capability_mask, const Sample& s, bool enabled = true) {
    if (!enabled || now < 0 || !generation || !schema_fp || (capability_mask & ~ALL_CAPS)) {
        pause(st);
        return Admission::Paused;
    }
    const bool continuous = st.active && generation == st.generation && schema_fp == st.schema_fp &&
                            capability_mask == st.capability_mask && now > st.previous_us &&
                            uint64_t(now) - uint64_t(st.previous_us) <= uint64_t(MAX_GAP_US);
    if (!continuous) reset_settling(st);

    st.generation      = generation;
    st.schema_fp       = schema_fp;
    st.capability_mask = capability_mask;

    const uint16_t lim_mask = static_cast<uint16_t>(capability_mask & ALL_LIMITERS);
    Sample         sanitized{};
    for (size_t k = 0; k < LIMITER_CHANNELS; ++k) {
        if (lim_mask & (1u << k)) sanitized.limiter[k] = s.limiter[k];
    }
    if (sanitized.limiter[size_t(LimiterChannel::PowerLimit)] == Bit::On) {
        sanitized.power_limit_steps_mask = static_cast<uint8_t>(s.power_limit_steps_mask & 0x0Fu);
    }
    const bool cur_sh = (capability_mask & CAP_DEFICIT) != 0 && s.space_heating_confirmed;
    sanitized.space_heating_confirmed = cur_sh;
    if (cur_sh) {
        sanitized.lwt_tenths    = s.lwt_tenths;
        sanitized.target_tenths = s.target_tenths;
    }

    if (capability_mask & (ALL_LIMITERS | CAP_DEFICIT)) {
        add(hour.samples, 1u, hour.saturated);
    }
    hour.power_limit_steps_mask |= sanitized.power_limit_steps_mask;

    const uint32_t dt = continuous ? static_cast<uint32_t>(now - st.previous_us) : 0;
    if (lim_mask != 0) {
        bool any_readable = false;
        bool all_readable = true;
        for (size_t k = 0; k < LIMITER_CHANNELS; ++k) {
            if (!(lim_mask & (1u << k))) continue;
            const Bit cur_b = sanitized.limiter[k];
            if (cur_b == Bit::On) add(hour.active_samples[k], 1u, hour.saturated);
            if (!continuous) continue;
            const Bit prev_b = st.previous.limiter[k];
            if (prev_b != Bit::Unknown && cur_b != Bit::Unknown) {
                any_readable = true;
                add(hour.evaluable_us[k], dt, hour.saturated);
                if (prev_b == Bit::On && cur_b == Bit::On)
                    add(hour.active_us[k], dt, hour.saturated);
            } else {
                all_readable = false;
            }
        }
        if (continuous) {
            if (any_readable) add(hour.limiter_observed_us, dt, hour.saturated);
            if (all_readable) add(hour.limiter_complete_us, dt, hour.saturated);
        }
    }

    if (!cur_sh) {
        reset_settling(st);
    } else if (continuous && st.prev_space_heating &&
               sanitized.target_tenths == st.active_target_tenths) {
        add(hour.space_heating_us, dt, hour.saturated);
        const bool was_settled = st.settled;
        if (!st.settled) {
            const uint64_t rem = static_cast<uint64_t>(SETTLE_US) - st.settling_us;
            if (uint64_t(dt) >= rem) {
                st.settling_us         = static_cast<uint64_t>(SETTLE_US);
                st.settled             = true;
                const uint32_t post_dt = static_cast<uint32_t>(uint64_t(dt) - rem);
                add(hour.settled_us, post_dt, hour.saturated);
            } else {
                st.settling_us += dt;
            }
        } else {
            add(hour.settled_us, dt, hour.saturated);
        }

        if (st.settled) {
            add(hour.settled_samples, 1u, hour.saturated);
            const int16_t dev =
                clamp_deviation(int32_t(sanitized.lwt_tenths) - int32_t(sanitized.target_tenths));
            if (dev < hour.min_deviation_tenths) hour.min_deviation_tenths = dev;
            const bool cur_deficit = dev <= DEFICIT_THRESHOLD_TENTHS;
            if (cur_deficit) {
                add(hour.deficit_samples, 1u, hour.saturated);
                for (size_t k = 0; k < LIMITER_CHANNELS; ++k) {
                    if (sanitized.limiter[k] == Bit::On)
                        add(hour.overlap_deficit_samples[k], 1u, hour.saturated);
                }
                if (was_settled && st.prev_deficit) {
                    const uint32_t deficit_dt = dt;
                    add(hour.deficit_us, deficit_dt, hour.saturated);
                    if (deficit_dt >
                        MAX_CONSECUTIVE_DEFICIT_US - st.current_consecutive_deficit_us) {
                        st.current_consecutive_deficit_us = MAX_CONSECUTIVE_DEFICIT_US;
                    } else {
                        st.current_consecutive_deficit_us += deficit_dt;
                    }
                    if (st.current_consecutive_deficit_us > hour.max_consecutive_deficit_us) {
                        hour.max_consecutive_deficit_us = st.current_consecutive_deficit_us;
                    }
                    bool any_on  = false;
                    bool all_off = (lim_mask != 0);
                    for (size_t k = 0; k < LIMITER_CHANNELS; ++k) {
                        if (!(lim_mask & (1u << k))) continue;
                        const Bit prev_b = st.previous.limiter[k];
                        const Bit cur_b  = sanitized.limiter[k];
                        if (prev_b != Bit::Unknown && cur_b != Bit::Unknown) {
                            add(hour.evaluable_deficit_us[k], deficit_dt, hour.saturated);
                            if (prev_b == Bit::On && cur_b == Bit::On) {
                                any_on = true;
                                add(hour.overlap_deficit_us[k], deficit_dt, hour.saturated);
                            } else if (!(prev_b == Bit::Off && cur_b == Bit::Off)) {
                                all_off = false;
                            }
                        } else {
                            all_off = false;
                        }
                    }
                    if (any_on)
                        add(hour.any_limiter_deficit_us, deficit_dt, hour.saturated);
                    else if (all_off)
                        add(hour.unthrottled_deficit_us, deficit_dt, hour.saturated);
                    else
                        add(hour.unknown_limiter_deficit_us, deficit_dt, hour.saturated);
                }
            } else {
                st.current_consecutive_deficit_us = 0;
            }
            st.prev_deficit = cur_deficit;
        }
    } else {
        reset_settling(st);
        st.prev_space_heating   = true;
        st.active_target_tenths = sanitized.target_tenths;
    }

    st.previous    = sanitized;
    st.previous_us = now;
    st.active      = true;
    return continuous ? Admission::Continued : Admission::Seeded;
}

template <class A, class B> inline void merge(A& into, const B& src) {
    if (src.max_consecutive_deficit_us > into.max_consecutive_deficit_us) {
        into.max_consecutive_deficit_us = src.max_consecutive_deficit_us;
    }
    if (src.min_deviation_tenths < into.min_deviation_tenths) {
        into.min_deviation_tenths = src.min_deviation_tenths;
    }
    into.power_limit_steps_mask |= src.power_limit_steps_mask;
    for (size_t i = 0; i < 8; ++i)
        add(into.*kCounterDurs<A>[i], src.*kCounterDurs<B>[i], into.saturated);
    for (size_t i = 0; i < 3; ++i)
        add(into.*kCounterSamples<A>[i], src.*kCounterSamples<B>[i], into.saturated);
    for (size_t k = 0; k < LIMITER_CHANNELS; ++k) {
        for (size_t i = 0; i < 4; ++i)
            add((into.*kCounterChDurs<A>[i])[k], (src.*kCounterChDurs<B>[i])[k], into.saturated);
        for (size_t i = 0; i < 2; ++i)
            add((into.*kCounterChSamples<A>[i])[k], (src.*kCounterChSamples<B>[i])[k],
                into.saturated);
    }
    into.saturated = into.saturated || src.saturated;
}

inline bool deficit_notice(const Totals& t) { return t.max_consecutive_deficit_us >= NOTICE_US; }

inline bool limited_deficit_notice(const Totals& t) {
    return t.any_limiter_deficit_us >= NOTICE_US;
}

inline bool overlap_notice(const Totals& t, LimiterChannel ch) {
    const size_t k = size_t(ch);
    return k < LIMITER_CHANNELS && t.overlap_deficit_us[k] >= NOTICE_US;
}

} // namespace daik::logic::limit_deficit
