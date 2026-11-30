#pragma once

#include "checkup.hpp"
#include "stop_context.hpp"

#ifdef __OPTIMIZE__
#define DAIK_OPT_INLINE [[gnu::always_inline]]
#else
#define DAIK_OPT_INLINE
#endif

namespace daik::logic {

inline DefrostStartRoute defrost_start_route(const StopContextSample& sample) {
    if (!sample.rps_known || !sample.rps_running) return DefrostStartRoute::Unknown;
    if (sample.route == StopContextRoute::Space && sample.mode == StopContextMode::Heating)
        return DefrostStartRoute::SpaceHeating;
    if (sample.route == StopContextRoute::Dhw &&
        (sample.mode == StopContextMode::Heating || sample.mode == StopContextMode::Dhw))
        return DefrostStartRoute::Dhw;
    return DefrostStartRoute::Unknown;
}

// One volatile witnessed start. The daily count, share and outdoor totals retain their own
// population and journal. A newer readable edge with missing context replaces the older edge.
struct DefrostStartTracker {
    DefrostStartReport last;
    int64_t            previous_us      = -1;
    uint32_t           generation       = 0;
    StopContextBit     previous_defrost = StopContextBit::Unknown;
    DefrostStartRoute  previous_route   = DefrostStartRoute::Unknown;
    bool               restored         = false;
    bool               dirty            = false;

    DAIK_OPT_INLINE void pause() noexcept {
        previous_us      = -1;
        previous_defrost = StopContextBit::Unknown;
        previous_route   = DefrostStartRoute::Unknown;
    }

    bool is_dirty() const noexcept { return dirty; }
    void clear_dirty() noexcept { dirty = false; }

    DAIK_OPT_INLINE void observe(const StopContextSample& sample, int outdoor_tenths,
                                 int64_t now_us, uint32_t unix_s, uint32_t source_generation) {
        if (generation != source_generation || now_us <= previous_us) {
            *this      = {};
            generation = source_generation;
        }
        if (!generation || now_us < 0) return;
        const auto route = defrost_start_route(sample);
        if (previous_us >= 0 && now_us - previous_us <= CHECKUP_MAX_GAP_S * 1000000LL &&
            previous_defrost == StopContextBit::Off && sample.defrost == StopContextBit::On) {
            last             = {};
            last.observed_us = now_us;
            last.unix_s      = unix_s;
            if (route != DefrostStartRoute::Unknown && route == previous_route) {
                last.route = route;
                if (outdoor_tenths >= -3276 && outdoor_tenths <= 3276)
                    last.outdoor_tenths = static_cast<int16_t>(outdoor_tenths);
            }
            restored = false;
            dirty    = true;
        }
        previous_us      = now_us;
        previous_defrost = sample.defrost;
        previous_route   = route;
    }

    DAIK_OPT_INLINE bool restore(uint32_t observed_unix_s, DefrostStartRoute route,
                                 int16_t outdoor_tenths, int64_t now_us, uint32_t now_unix_s,
                                 uint32_t source_generation) {
        if (!source_generation || now_us < 0 || !observed_unix_s || now_unix_s < observed_unix_s ||
            now_unix_s - observed_unix_s >= CHECKUP_WINDOW_S)
            return false;
        if (route != DefrostStartRoute::Unknown && route != DefrostStartRoute::SpaceHeating &&
            route != DefrostStartRoute::Dhw)
            return false;
        if (route == DefrostStartRoute::Unknown) {
            if (outdoor_tenths != CHECKUP_ABSENT) return false;
        } else if (outdoor_tenths != CHECKUP_ABSENT &&
                   (outdoor_tenths < -3276 || outdoor_tenths > 3276)) {
            return false;
        }
        if (generation != 0 && generation != source_generation) return false;
        if (generation == source_generation) {
            if (!restored && last.observed_us >= 0) return true;
            if (restored && last.unix_s >= observed_unix_s) return true;
        }

        generation       = source_generation;
        last             = {};
        last.observed_us = now_us - static_cast<int64_t>(now_unix_s - observed_unix_s) * 1000000LL;
        last.unix_s      = observed_unix_s;
        last.outdoor_tenths = outdoor_tenths;
        last.route          = route;
        restored            = true;
        dirty               = false;
        return true;
    }

    DAIK_OPT_INLINE DefrostStartReport snapshot(int64_t now_us, uint32_t source_generation) const {
        if (now_us < 0 || !generation || source_generation != generation ||
            (last.observed_us < 0 && !restored) || now_us < last.observed_us ||
            now_us - last.observed_us >= CHECKUP_WINDOW_US)
            return DefrostStartReport{};
        DefrostStartReport out = last;
        if (out.observed_us < 0) out.observed_us = 0;
        return out;
    }
};
static_assert(sizeof(DefrostStartTracker) == 32, "defrost start tracker footprint changed");

} // namespace daik::logic

#undef DAIK_OPT_INLINE
