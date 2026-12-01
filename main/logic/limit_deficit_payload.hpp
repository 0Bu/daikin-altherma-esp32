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

inline constexpr uint32_t LimitDeficitPayloadFields::*kPayloadDurs[] = {
    &LimitDeficitPayloadFields::space_heating_s,
    &LimitDeficitPayloadFields::settled_s,
    &LimitDeficitPayloadFields::deficit_s,
    &LimitDeficitPayloadFields::any_limiter_deficit_s,
    &LimitDeficitPayloadFields::unthrottled_deficit_s,
    &LimitDeficitPayloadFields::unknown_limiter_deficit_s,
    &LimitDeficitPayloadFields::limiter_observed_s,
    &LimitDeficitPayloadFields::limiter_complete_s,
};
inline constexpr uint32_t LimitDeficitPayloadFields::*kPayloadSamples[] = {
    &LimitDeficitPayloadFields::samples,
    &LimitDeficitPayloadFields::settled_samples,
    &LimitDeficitPayloadFields::deficit_samples,
};
inline constexpr uint32_t (
    LimitDeficitPayloadFields::*kPayloadChDurs[])[limit_deficit::LIMITER_CHANNELS] = {
    &LimitDeficitPayloadFields::evaluable_s,
    &LimitDeficitPayloadFields::active_s,
    &LimitDeficitPayloadFields::evaluable_deficit_s,
    &LimitDeficitPayloadFields::overlap_deficit_s,
};
inline constexpr uint32_t (
    LimitDeficitPayloadFields::*kPayloadChSamples[])[limit_deficit::LIMITER_CHANNELS] = {
    &LimitDeficitPayloadFields::active_samples,
    &LimitDeficitPayloadFields::overlap_deficit_samples,
};

namespace detail {

[[gnu::noinline]] inline uint32_t payload_seconds(uint64_t us, bool& saturated) {
    const uint64_t value = us / 1000000ULL;
    if (value > UINT32_MAX) {
        saturated = true;
        return UINT32_MAX;
    }
    return static_cast<uint32_t>(value);
}

inline uint32_t payload_clamp_u32(uint64_t v, bool& saturated) {
    if (v > UINT32_MAX) {
        saturated = true;
        return UINT32_MAX;
    }
    return static_cast<uint32_t>(v);
}

template <class Meta>
inline void copy_payload_meta(LimitDeficitPayloadFields& out, const Meta& meta) {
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
}

} // namespace detail

template <class Meta>
inline void limit_deficit_payload_project(LimitDeficitPayloadFields&   out,
                                          const limit_deficit::Totals& totals, const Meta& meta) {
    detail::copy_payload_meta(out, meta);
    out.saturated = totals.saturated;
    out.has_observed =
        totals.samples > 0 || totals.limiter_observed_us > 0 || totals.space_heating_us > 0;
    out.min_deviation_tenths   = totals.min_deviation_tenths;
    out.power_limit_steps_mask = totals.power_limit_steps_mask;
    out.max_consecutive_deficit_s =
        detail::payload_seconds(totals.max_consecutive_deficit_us, out.saturated);
    for (size_t i = 0; i < 8; ++i)
        out.*kPayloadDurs[i] = detail::payload_seconds(
            totals.*limit_deficit::kCounterDurs<limit_deficit::Totals>[i], out.saturated);
    for (size_t i = 0; i < 3; ++i)
        out.*kPayloadSamples[i] = totals.*limit_deficit::kCounterSamples<limit_deficit::Totals>[i];
    out.deficit_notice         = limit_deficit::deficit_notice(totals);
    out.limited_deficit_notice = limit_deficit::limited_deficit_notice(totals);

    for (size_t k = 0; k < limit_deficit::LIMITER_CHANNELS; ++k) {
        for (size_t i = 0; i < 4; ++i)
            (out.*kPayloadChDurs[i])[k] = detail::payload_seconds(
                (totals.*limit_deficit::kCounterChDurs<limit_deficit::Totals>[i])[k],
                out.saturated);
        for (size_t i = 0; i < 2; ++i)
            (out.*kPayloadChSamples[i])[k] =
                (totals.*limit_deficit::kCounterChSamples<limit_deficit::Totals>[i])[k];
        if (limit_deficit::overlap_notice(totals, static_cast<limit_deficit::LimiterChannel>(k)))
            out.overlap_notice_mask |= static_cast<uint16_t>(1u << k);
    }
}

template <class Meta>
inline void limit_deficit_payload_project_cells(LimitDeficitPayloadFields&               out,
                                                const limit_deficit_hourly::CleanTotals& clean,
                                                const limit_deficit::Hour* const*        hot,
                                                size_t hot_count, const Meta& meta) {
    detail::copy_payload_meta(out, meta);
    out.saturated              = clean.saturated;
    out.min_deviation_tenths   = clean.min_deviation_tenths;
    out.power_limit_steps_mask = clean.power_limit_steps_mask;

    uint64_t max_consec_us = clean.max_consecutive_deficit_us;
    for (size_t i = 0; i < hot_count; ++i) {
        const auto& h = *hot[i];
        out.saturated = out.saturated || h.saturated;
        if (h.max_consecutive_deficit_us > max_consec_us)
            max_consec_us = h.max_consecutive_deficit_us;
        if (h.min_deviation_tenths < out.min_deviation_tenths)
            out.min_deviation_tenths = h.min_deviation_tenths;
        out.power_limit_steps_mask |= h.power_limit_steps_mask;
    }
    out.max_consecutive_deficit_s = detail::payload_seconds(max_consec_us, out.saturated);
    out.deficit_notice            = max_consec_us >= limit_deficit::NOTICE_US;

    bool has_obs_dur = false;
    for (size_t i = 0; i < 8; ++i) {
        uint64_t us = uint64_t(clean.*limit_deficit_hourly::kCleanDurs[i]) * 1000ULL;
        for (size_t j = 0; j < hot_count; ++j)
            us += (*hot[j]).*limit_deficit::kCounterDurs<limit_deficit::Hour>[i];
        out.*kPayloadDurs[i] = detail::payload_seconds(us, out.saturated);
        if ((i == 0 || i == 6) && us > 0) has_obs_dur = true;
        if (i == 3) out.limited_deficit_notice = us >= limit_deficit::NOTICE_US;
    }
    for (size_t i = 0; i < 3; ++i) {
        uint64_t cnt = clean.*limit_deficit_hourly::kCleanSamples[i];
        for (size_t j = 0; j < hot_count; ++j)
            cnt += (*hot[j]).*limit_deficit::kCounterSamples<limit_deficit::Hour>[i];
        out.*kPayloadSamples[i] = detail::payload_clamp_u32(cnt, out.saturated);
    }
    out.has_observed = out.samples > 0 || has_obs_dur;

    for (size_t k = 0; k < limit_deficit::LIMITER_CHANNELS; ++k) {
        for (size_t i = 0; i < 4; ++i) {
            uint64_t us = uint64_t((clean.*limit_deficit_hourly::kCleanChDurs[i])[k]) * 100000ULL;
            for (size_t j = 0; j < hot_count; ++j)
                us += ((*hot[j]).*limit_deficit::kCounterChDurs<limit_deficit::Hour>[i])[k];
            (out.*kPayloadChDurs[i])[k] = detail::payload_seconds(us, out.saturated);
            if (i == 3 && us >= limit_deficit::NOTICE_US)
                out.overlap_notice_mask |= static_cast<uint16_t>(1u << k);
        }
        for (size_t i = 0; i < 2; ++i) {
            uint64_t cnt = (clean.*limit_deficit_hourly::kCleanChSamples[i])[k];
            for (size_t j = 0; j < hot_count; ++j)
                cnt += ((*hot[j]).*limit_deficit::kCounterChSamples<limit_deficit::Hour>[i])[k];
            (out.*kPayloadChSamples[i])[k] = detail::payload_clamp_u32(cnt, out.saturated);
        }
    }
}

namespace detail {

struct LdJsonWriter {
    daik::detail::JsonOutput& j;
    bool                      first = true;
    bool                      flat  = false;

    [[gnu::noinline]] void key(const char* name, const char* prefix = nullptr) {
        if (!first) j += ",";
        first = false;
        j += "\"";
        if (prefix) {
            j += prefix;
            j += "_";
        }
        j += name;
        j += "\":";
    }

    [[gnu::noinline]] void put_uint(uint32_t value) {
        char        digits[10];
        char* const end = digits + sizeof(digits);
        char*       at  = end;
        do {
            *--at = char('0' + value % 10u);
            value /= 10u;
        } while (value);
        j += std::string_view(at, size_t(end - at));
    }

    [[gnu::noinline]] void num(const char* name, uint32_t value, bool known = true,
                               const char* prefix = nullptr) {
        key(name, prefix);
        if (!known)
            j += "null";
        else
            put_uint(value);
    }

    [[gnu::noinline]] void snum(const char* name, int32_t value) {
        key(name);
        if (value < 0) {
            j += "-";
            put_uint(static_cast<uint32_t>(-int64_t(value)));
        } else {
            put_uint(static_cast<uint32_t>(value));
        }
    }

    [[gnu::noinline]] void tenths_dec(const char* name, int16_t value, bool known) {
        key(name);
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
    }

    [[gnu::noinline]] void flag(const char* name, bool value, bool known = true,
                                const char* prefix = nullptr) {
        key(name, prefix);
        j += !known ? "null" : flat ? (value ? "1" : "0") : (value ? "true" : "false");
    }
};

__attribute__((noinline)) inline void
append_limit_deficit_json_impl(daik::detail::JsonOutput& j, const LimitDeficitPayloadFields& f,
                               bool flat = false) {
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

    LdJsonWriter w{j, true, flat};
    j += "{";
    w.flag("confirmed", f.confirmed);
    w.num("epoch", f.epoch, f.confirmed);
    w.flag("dated", f.dated);
    w.flag("coverage_partial", f.partial);
    w.flag("restore_pending", f.restore_pending);
    w.flag("persistence_pending", f.persistence_pending);
    w.flag("archive_incomplete", (f.flags & lh::Incomplete) != 0);
    w.flag("clock_uncertain", (f.flags & lh::Clock) != 0);
    w.flag("storage_loss", (f.flags & lh::Loss) != 0);
    w.num("capability_mask", f.capabilities, f.confirmed);
    w.num("flags", f.flags, f.confirmed);
    w.num("dropped", f.dropped, f.confirmed);
    w.num("observed_hours", f.observed_hours, f.confirmed);
    w.num("samples", f.samples, f.confirmed);
    w.flag("saturated", f.saturated, f.confirmed);
    w.num("max_gap_s", static_cast<uint32_t>(ld::MAX_GAP_US / 1000000LL));
    w.num("settle_s", static_cast<uint32_t>(ld::SETTLE_US / 1000000LL));
    w.snum("deficit_threshold_tenths_c", ld::DEFICIT_THRESHOLD_TENTHS);
    w.num("notice_s", static_cast<uint32_t>(ld::NOTICE_US / 1000000LL));
    w.flag("retries_supported", retries_cap, f.confirmed);
    w.flag("deficit_supported", deficit_cap, f.confirmed);
    w.num("limiter_observed_s", f.limiter_observed_s, lim_obs);
    w.num("limiter_complete_s", f.limiter_complete_s, lim_obs);
    w.num("power_limit_steps_mask", f.power_limit_steps_mask, pl_obs);

    struct TopU32Desc {
        const char* name;
        uint32_t LimitDeficitPayloadFields::*field;
        bool                                 need_lim;
    };
    static constexpr TopU32Desc kTopDefFields[] = {
        {"space_heating_s", &LimitDeficitPayloadFields::space_heating_s, false},
        {"settled_s", &LimitDeficitPayloadFields::settled_s, false},
        {"settled_samples", &LimitDeficitPayloadFields::settled_samples, false},
        {"deficit_s", &LimitDeficitPayloadFields::deficit_s, false},
        {"deficit_samples", &LimitDeficitPayloadFields::deficit_samples, false},
        {"max_consecutive_deficit_s", &LimitDeficitPayloadFields::max_consecutive_deficit_s, false},
        {"any_limiter_deficit_s", &LimitDeficitPayloadFields::any_limiter_deficit_s, true},
        {"unthrottled_deficit_s", &LimitDeficitPayloadFields::unthrottled_deficit_s, true},
        {"unknown_limiter_deficit_s", &LimitDeficitPayloadFields::unknown_limiter_deficit_s, false},
    };
    for (const auto& td : kTopDefFields)
        w.num(td.name, f.*td.field, def_obs && (!td.need_lim || any_lim_cap));

    w.tenths_dec("min_deviation_c", f.min_deviation_tenths,
                 def_obs && f.settled_samples > 0 && f.min_deviation_tenths != INT16_MAX);
    w.flag("deficit_notice", f.deficit_notice, def_obs);
    w.flag("limited_deficit_notice", f.limited_deficit_notice, def_obs && any_lim_cap);

    struct ChNumDesc {
        const char* name;
        const uint32_t (LimitDeficitPayloadFields::*arr)[ld::LIMITER_CHANNELS];
        bool need_def;
    };
    static constexpr ChNumDesc kChNumFields[] = {
        {"evaluable_s", &LimitDeficitPayloadFields::evaluable_s, false},
        {"active_s", &LimitDeficitPayloadFields::active_s, false},
        {"active_samples", &LimitDeficitPayloadFields::active_samples, false},
        {"evaluable_deficit_s", &LimitDeficitPayloadFields::evaluable_deficit_s, true},
        {"overlap_deficit_s", &LimitDeficitPayloadFields::overlap_deficit_s, true},
        {"overlap_deficit_samples", &LimitDeficitPayloadFields::overlap_deficit_samples, true},
    };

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
            w.first = true;
        }
        const char* pfx = flat ? slug : nullptr;
        w.flag("supported", capable, f.confirmed, pfx);
        for (const auto& cf : kChNumFields)
            w.num(cf.name, (f.*cf.arr)[k], cf.need_def ? ch_def : ch_obs, pfx);
        w.flag("overlap_notice", (f.overlap_notice_mask & (1u << k)) != 0, ch_def, pfx);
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
