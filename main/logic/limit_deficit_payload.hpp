#pragma once

#include "json_output.hpp"
#include "limit_deficit.hpp"
#include "limit_deficit_hourly.hpp"
#include <climits>
#include <cstddef>
#include <cstdint>
#include <string_view>
#include <type_traits>

namespace daik::logic {

inline constexpr const char* LIMITER_CHANNEL_IDS[] = {
    "drop_discharge", "drop_inv_current", "drop_hp",   "drop_lp",    "drop_fin",
    "drop_other",     "silent_mode",      "low_noise", "power_limit"};
static_assert(sizeof(LIMITER_CHANNEL_IDS) / sizeof(*LIMITER_CHANNEL_IDS) ==
              limit_deficit::LIMITER_CHANNELS);

struct LimitDeficitPayloadFields {
    uint32_t space_heating_s = 0, settled_s = 0, deficit_s = 0, max_consecutive_deficit_s = 0;
    uint32_t any_limiter_deficit_s = 0, unthrottled_deficit_s = 0, unknown_limiter_deficit_s = 0;
    uint32_t limiter_observed_s = 0, limiter_complete_s = 0;
    uint32_t samples = 0, settled_samples = 0, deficit_samples = 0;
    uint32_t evaluable_s[limit_deficit::LIMITER_CHANNELS]{};
    uint32_t active_s[limit_deficit::LIMITER_CHANNELS]{};
    uint32_t evaluable_deficit_s[limit_deficit::LIMITER_CHANNELS]{};
    uint32_t overlap_deficit_s[limit_deficit::LIMITER_CHANNELS]{};
    uint32_t active_samples[limit_deficit::LIMITER_CHANNELS]{};
    uint32_t overlap_deficit_samples[limit_deficit::LIMITER_CHANNELS]{};
    uint32_t epoch        = 0;
    uint16_t capabilities = 0, flags = 0, dropped = 0;
    uint16_t overlap_notice_mask    = 0;
    int16_t  min_deviation_tenths   = INT16_MAX;
    uint8_t  observed_hours         = 0;
    uint8_t  power_limit_steps_mask = 0;
    bool     confirmed = false, dated = false, partial = true;
    bool     restore_pending = true, persistence_pending = false;
    bool     saturated = false, has_observed = false;
    bool     deficit_notice = false, limited_deficit_notice = false;
};
static_assert(std::is_trivially_copyable<LimitDeficitPayloadFields>::value);
static_assert(sizeof(LimitDeficitPayloadFields) <= 512, "bounded atomic limit-deficit snapshot");

template <class Meta>
inline void limit_deficit_payload_project(LimitDeficitPayloadFields&   out,
                                          const limit_deficit::Totals& totals, const Meta& meta) {
    limit_deficit_hourly::zero_object(out);
    out.epoch               = meta.epoch;
    out.capabilities        = meta.capabilities;
    out.flags               = meta.flags;
    out.dropped             = meta.dropped;
    out.observed_hours      = meta.observed_hours;
    out.confirmed           = meta.confirmed;
    out.dated               = meta.dated;
    out.partial             = meta.partial;
    out.restore_pending     = meta.restore_pending;
    out.persistence_pending = meta.persistence_pending;
    out.saturated           = totals.saturated;
    out.has_observed =
        totals.samples > 0 || totals.limiter_observed_us > 0 || totals.space_heating_us > 0;
    out.min_deviation_tenths   = totals.min_deviation_tenths;
    out.power_limit_steps_mask = totals.power_limit_steps_mask;

    const auto seconds = [&out](uint64_t us) __attribute__((noinline)) {
        const uint64_t value = us / 1000000ULL;
        if (value > UINT32_MAX) {
            out.saturated = true;
            return UINT32_MAX;
        }
        return static_cast<uint32_t>(value);
    };

    out.space_heating_s           = seconds(totals.space_heating_us);
    out.settled_s                 = seconds(totals.settled_us);
    out.deficit_s                 = seconds(totals.deficit_us);
    out.max_consecutive_deficit_s = seconds(totals.max_consecutive_deficit_us);
    out.any_limiter_deficit_s     = seconds(totals.any_limiter_deficit_us);
    out.unthrottled_deficit_s     = seconds(totals.unthrottled_deficit_us);
    out.unknown_limiter_deficit_s = seconds(totals.unknown_limiter_deficit_us);
    out.limiter_observed_s        = seconds(totals.limiter_observed_us);
    out.limiter_complete_s        = seconds(totals.limiter_complete_us);
    out.samples                   = totals.samples;
    out.settled_samples           = totals.settled_samples;
    out.deficit_samples           = totals.deficit_samples;
    out.deficit_notice            = limit_deficit::deficit_notice(totals);
    out.limited_deficit_notice    = limit_deficit::limited_deficit_notice(totals);

    for (size_t k = 0; k < limit_deficit::LIMITER_CHANNELS; ++k) {
        out.evaluable_s[k]             = seconds(totals.evaluable_us[k]);
        out.active_s[k]                = seconds(totals.active_us[k]);
        out.evaluable_deficit_s[k]     = seconds(totals.evaluable_deficit_us[k]);
        out.overlap_deficit_s[k]       = seconds(totals.overlap_deficit_us[k]);
        out.active_samples[k]          = totals.active_samples[k];
        out.overlap_deficit_samples[k] = totals.overlap_deficit_samples[k];
        if (limit_deficit::overlap_notice(totals, static_cast<limit_deficit::LimiterChannel>(k)))
            out.overlap_notice_mask |= static_cast<uint16_t>(1u << k);
    }
}

template <class Meta>
inline void limit_deficit_payload_project_cells(LimitDeficitPayloadFields&               out,
                                                const limit_deficit_hourly::CleanTotals& clean,
                                                const limit_deficit::Hour* const*        hot,
                                                size_t hot_count, const Meta& meta) {
    limit_deficit_hourly::zero_object(out);
    out.epoch                  = meta.epoch;
    out.capabilities           = meta.capabilities;
    out.flags                  = meta.flags;
    out.dropped                = meta.dropped;
    out.observed_hours         = meta.observed_hours;
    out.confirmed              = meta.confirmed;
    out.dated                  = meta.dated;
    out.partial                = meta.partial;
    out.restore_pending        = meta.restore_pending;
    out.persistence_pending    = meta.persistence_pending;
    out.saturated              = clean.saturated;
    out.min_deviation_tenths   = clean.min_deviation_tenths;
    out.power_limit_steps_mask = clean.power_limit_steps_mask;

    uint64_t max_consec_us = clean.max_consecutive_deficit_us;
    uint64_t samples       = clean.samples;
    uint64_t settled_s_cnt = clean.settled_samples;
    uint64_t deficit_s_cnt = clean.deficit_samples;
    uint64_t space_us      = uint64_t(clean.space_heating_ms) * 1000ULL;
    uint64_t settled_us    = uint64_t(clean.settled_ms) * 1000ULL;
    uint64_t deficit_us    = uint64_t(clean.deficit_ms) * 1000ULL;
    uint64_t any_us        = uint64_t(clean.any_limiter_deficit_ms) * 1000ULL;
    uint64_t unth_us       = uint64_t(clean.unthrottled_deficit_ms) * 1000ULL;
    uint64_t unk_us        = uint64_t(clean.unknown_limiter_deficit_ms) * 1000ULL;
    uint64_t obs_us        = uint64_t(clean.limiter_observed_ms) * 1000ULL;
    uint64_t comp_us       = uint64_t(clean.limiter_complete_ms) * 1000ULL;

    for (size_t i = 0; i < hot_count; ++i) {
        const auto& h = *hot[i];
        out.saturated = out.saturated || h.saturated;
        if (h.max_consecutive_deficit_us > max_consec_us)
            max_consec_us = h.max_consecutive_deficit_us;
        if (h.min_deviation_tenths < out.min_deviation_tenths)
            out.min_deviation_tenths = h.min_deviation_tenths;
        out.power_limit_steps_mask |= h.power_limit_steps_mask;
        samples += h.samples;
        settled_s_cnt += h.settled_samples;
        deficit_s_cnt += h.deficit_samples;
        space_us += h.space_heating_us;
        settled_us += h.settled_us;
        deficit_us += h.deficit_us;
        any_us += h.any_limiter_deficit_us;
        unth_us += h.unthrottled_deficit_us;
        unk_us += h.unknown_limiter_deficit_us;
        obs_us += h.limiter_observed_us;
        comp_us += h.limiter_complete_us;
    }

    const auto seconds = [&out](uint64_t us) __attribute__((noinline)) {
        const uint64_t value = us / 1000000ULL;
        if (value > UINT32_MAX) {
            out.saturated = true;
            return UINT32_MAX;
        }
        return static_cast<uint32_t>(value);
    };
    const auto clamp_u32 = [&out](uint64_t v) {
        if (v > UINT32_MAX) {
            out.saturated = true;
            return UINT32_MAX;
        }
        return static_cast<uint32_t>(v);
    };

    out.space_heating_s           = seconds(space_us);
    out.settled_s                 = seconds(settled_us);
    out.deficit_s                 = seconds(deficit_us);
    out.max_consecutive_deficit_s = seconds(max_consec_us);
    out.any_limiter_deficit_s     = seconds(any_us);
    out.unthrottled_deficit_s     = seconds(unth_us);
    out.unknown_limiter_deficit_s = seconds(unk_us);
    out.limiter_observed_s        = seconds(obs_us);
    out.limiter_complete_s        = seconds(comp_us);
    out.samples                   = clamp_u32(samples);
    out.settled_samples           = clamp_u32(settled_s_cnt);
    out.deficit_samples           = clamp_u32(deficit_s_cnt);
    out.deficit_notice            = max_consec_us >= limit_deficit::NOTICE_US;
    out.limited_deficit_notice    = any_us >= limit_deficit::NOTICE_US;
    out.has_observed              = samples > 0 || obs_us > 0 || space_us > 0;

    for (size_t k = 0; k < limit_deficit::LIMITER_CHANNELS; ++k) {
        uint64_t ev_us   = uint64_t(clean.evaluable_ds[k]) * 100000ULL;
        uint64_t act_us  = uint64_t(clean.active_ds[k]) * 100000ULL;
        uint64_t ed_us   = uint64_t(clean.evaluable_deficit_ds[k]) * 100000ULL;
        uint64_t ov_us   = uint64_t(clean.overlap_deficit_ds[k]) * 100000ULL;
        uint64_t act_cnt = clean.active_samples[k];
        uint64_t ov_cnt  = clean.overlap_deficit_samples[k];
        for (size_t i = 0; i < hot_count; ++i) {
            const auto& h = *hot[i];
            ev_us += h.evaluable_us[k];
            act_us += h.active_us[k];
            ed_us += h.evaluable_deficit_us[k];
            ov_us += h.overlap_deficit_us[k];
            act_cnt += h.active_samples[k];
            ov_cnt += h.overlap_deficit_samples[k];
        }
        out.evaluable_s[k]             = seconds(ev_us);
        out.active_s[k]                = seconds(act_us);
        out.evaluable_deficit_s[k]     = seconds(ed_us);
        out.overlap_deficit_s[k]       = seconds(ov_us);
        out.active_samples[k]          = clamp_u32(act_cnt);
        out.overlap_deficit_samples[k] = clamp_u32(ov_cnt);
        if (ov_us >= limit_deficit::NOTICE_US)
            out.overlap_notice_mask |= static_cast<uint16_t>(1u << k);
    }
}

namespace detail {

__attribute__((noinline)) inline void
append_limit_deficit_json_impl(daik::detail::JsonOutput& j, const LimitDeficitPayloadFields& f,
                               bool flat = false) {
    bool first = true;
    auto key   = [&j, &first](const char* name, const char* prefix = nullptr) {
        if (!first) j += ",";
        first = false;
        j += "\"";
        if (prefix) {
            j += prefix;
            j += "_";
        }
        j += name;
        j += "\":";
    };
    auto put_uint = [&j](uint32_t value) {
        char        digits[10];
        char* const end = digits + sizeof(digits);
        char*       at  = end;
        do {
            *--at = char('0' + value % 10u);
            value /= 10u;
        } while (value);
        j += std::string_view(at, size_t(end - at));
    };
    auto number = [&j, &put_uint](uint32_t value, bool known = true) {
        if (!known) {
            j += "null";
            return;
        }
        put_uint(value);
    };
    auto snumber = [&j, &put_uint](int32_t value, bool known = true) {
        if (!known) {
            j += "null";
            return;
        }
        if (value < 0) {
            j += "-";
            put_uint(static_cast<uint32_t>(-int64_t(value)));
        } else {
            put_uint(static_cast<uint32_t>(value));
        }
    };
    auto tenths_dec = [&j, &put_uint](int16_t value, bool known) {
        if (!known) {
            j += "null";
            return;
        }
        if (value < 0) j += "-";
        const uint32_t mag = value < 0 ? uint32_t(-int32_t(value)) : uint32_t(value);
        put_uint(mag / 10u);
        j += ".";
        const char d = char('0' + (mag % 10u));
        j += std::string_view(&d, 1);
    };
    auto flag = [&j, flat](bool value, bool known = true) {
        j += !known ? "null" : flat ? (value ? "1" : "0") : (value ? "true" : "false");
    };

    namespace ld           = limit_deficit;
    namespace lh           = limit_deficit_hourly;
    const bool any_lim_cap = (f.capabilities & ld::ALL_LIMITERS) != 0;
    const bool deficit_cap = (f.capabilities & ld::CAP_DEFICIT) != 0;
    const bool retries_cap = (f.capabilities & ld::CAP_RETRIES) != 0;
    const bool observed    = f.confirmed && f.has_observed;
    const bool lim_obs     = observed && any_lim_cap;
    const bool def_obs     = observed && deficit_cap;
    const bool pl_obs =
        observed && (f.capabilities & ld::limiter_mask(ld::LimiterChannel::PowerLimit)) != 0;

    j += "{";
    key("confirmed");
    flag(f.confirmed);
    key("epoch");
    number(f.epoch, f.confirmed);
    key("dated");
    flag(f.dated);
    key("coverage_partial");
    flag(f.partial);
    key("restore_pending");
    flag(f.restore_pending);
    key("persistence_pending");
    flag(f.persistence_pending);
    key("archive_incomplete");
    flag((f.flags & lh::Incomplete) != 0);
    key("clock_uncertain");
    flag((f.flags & lh::Clock) != 0);
    key("storage_loss");
    flag((f.flags & lh::Loss) != 0);
    key("capability_mask");
    number(f.capabilities, f.confirmed);
    key("flags");
    number(f.flags, f.confirmed);
    key("dropped");
    number(f.dropped, f.confirmed);
    key("observed_hours");
    number(f.observed_hours, f.confirmed);
    key("samples");
    number(f.samples, f.confirmed);
    key("saturated");
    flag(f.saturated, f.confirmed);
    key("max_gap_s");
    number(static_cast<uint32_t>(ld::MAX_GAP_US / 1000000LL));
    key("settle_s");
    number(static_cast<uint32_t>(ld::SETTLE_US / 1000000LL));
    key("deficit_threshold_tenths_c");
    snumber(ld::DEFICIT_THRESHOLD_TENTHS);
    key("notice_s");
    number(static_cast<uint32_t>(ld::NOTICE_US / 1000000LL));
    key("retries_supported");
    flag(retries_cap, f.confirmed);
    key("deficit_supported");
    flag(deficit_cap, f.confirmed);
    key("limiter_observed_s");
    number(f.limiter_observed_s, lim_obs);
    key("limiter_complete_s");
    number(f.limiter_complete_s, lim_obs);
    key("power_limit_steps_mask");
    number(f.power_limit_steps_mask, pl_obs);
    key("space_heating_s");
    number(f.space_heating_s, def_obs);
    key("settled_s");
    number(f.settled_s, def_obs);
    key("settled_samples");
    number(f.settled_samples, def_obs);
    key("deficit_s");
    number(f.deficit_s, def_obs);
    key("deficit_samples");
    number(f.deficit_samples, def_obs);
    key("max_consecutive_deficit_s");
    number(f.max_consecutive_deficit_s, def_obs);
    key("any_limiter_deficit_s");
    number(f.any_limiter_deficit_s, def_obs && any_lim_cap);
    key("unthrottled_deficit_s");
    number(f.unthrottled_deficit_s, def_obs && any_lim_cap);
    key("unknown_limiter_deficit_s");
    number(f.unknown_limiter_deficit_s, def_obs);
    key("min_deviation_c");
    tenths_dec(f.min_deviation_tenths,
               def_obs && f.settled_samples > 0 && f.min_deviation_tenths != INT16_MAX);
    key("deficit_notice");
    flag(f.deficit_notice, def_obs);
    key("limited_deficit_notice");
    flag(f.limited_deficit_notice, def_obs && any_lim_cap);

    if (!flat) j += ",\"channels\":{";
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        const char* slug    = LIMITER_CHANNEL_IDS[k];
        const bool  capable = (f.capabilities & (1u << k)) != 0;
        const bool  ch_obs  = observed && capable;
        const bool  ch_def  = ch_obs && deficit_cap;
        if (!flat) {
            if (k) j += ",";
            j += "\"";
            j += slug;
            j += "\":{";
            first = true;
        }
        const auto ch_field = [&](const char* name) { key(name, flat ? slug : nullptr); };
        ch_field("supported");
        flag(capable, f.confirmed);
        ch_field("evaluable_s");
        number(f.evaluable_s[k], ch_obs);
        ch_field("active_s");
        number(f.active_s[k], ch_obs);
        ch_field("active_samples");
        number(f.active_samples[k], ch_obs);
        ch_field("evaluable_deficit_s");
        number(f.evaluable_deficit_s[k], ch_def);
        ch_field("overlap_deficit_s");
        number(f.overlap_deficit_s[k], ch_def);
        ch_field("overlap_deficit_samples");
        number(f.overlap_deficit_samples[k], ch_def);
        ch_field("overlap_notice");
        flag((f.overlap_notice_mask & (1u << k)) != 0, ch_def);
        if (!flat) j += "}";
    }
    if (!flat) j += "}";
    j += "}";
}

} // namespace detail

template <class JsonOut>
__attribute__((noinline)) inline void
append_limit_deficit_json(JsonOut& j, const LimitDeficitPayloadFields& f, bool flat = false) {
    auto sink = daik::detail::json_output(j);
    detail::append_limit_deficit_json_impl(sink, f, flat);
}

} // namespace daik::logic
