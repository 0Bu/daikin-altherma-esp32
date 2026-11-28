#pragma once
// Independent limit-deficit hourly persistence in the existing 256-byte journal envelope.
// Stores one atomic Data record per UTC hour plus 32-byte retirement fences.
#include "checkup_persist.hpp"
#include "history_persist.hpp"
#include "limit_deficit.hpp"
#include <climits>
#include <cstddef>
#include <cstdint>
#include <type_traits>

namespace daik::logic::limit_deficit_hourly {

namespace ld = limit_deficit;

template <class T> inline void zero_object(T& object) noexcept {
    static_assert(std::is_trivially_copyable<T>::value && std::is_standard_layout<T>::value,
                  "only bounded plain staging objects may be cleared");
    static_assert(sizeof(T) <= 1024, "no unbounded clear or aggregate stack temporary");
    auto* bytes = reinterpret_cast<unsigned char*>(&object);
    for (size_t n = 0; n < sizeof(T); ++n) bytes[n] = 0;
}

constexpr uint8_t  METHOD      = 1;
constexpr size_t   DATA_BYTES  = 174;
constexpr size_t   FENCE_BYTES = 32;
constexpr size_t   HOURS       = 24;
constexpr size_t   FENCES      = 8;
constexpr int64_t  HOUR_US     = 3600000000LL;
constexpr uint32_t HOUR_MS     = 3600000u;
constexpr uint16_t HOUR_DS     = 36000u;
constexpr uint32_t DAY_MS      = 86400000u;
static_assert(DATA_BYTES == 66 + ld::LIMITER_CHANNELS * 12);
static_assert(ld::MAX_GAP_US < HOUR_US, "one interval crosses at most one hour seam");
static_assert(DATA_BYTES <= HISTORY_JOURNAL_PAYLOAD_BYTES && (DATA_BYTES % 2) == 0);
static_assert(FENCE_BYTES <= HISTORY_JOURNAL_PAYLOAD_BYTES && (FENCE_BYTES % 2) == 0);

enum class Kind : uint8_t { Unknown, Data, Fence };

enum ReportFlag : uint16_t {
    Partial       = 1,
    Loss          = 2,
    LatestFailure = 8,
    Clock         = 16,
    Incomplete    = 32,
    ScopeMismatch = 64,
    Future        = 128
};

enum WireFlag : uint8_t { WirePartial = 1, WireClock = 2, WireLoss = 4 };
constexpr uint8_t WIRE_FLAGS_MASK = WirePartial | WireClock | WireLoss;

struct Piece {
    int64_t  bucket          = -1;
    uint32_t first_offset_us = 0;
    uint32_t last_offset_us  = 0;
    uint32_t duration_us     = 0;
    bool     samples         = false;
};

struct Split {
    Piece    pieces[2];
    uint32_t interval_us = 0;
    uint8_t  count       = 0;
    bool     seeded      = false;
};
static_assert(sizeof(Split) <= 64, "bounded hour-boundary metadata");

inline bool split(ld::Admission admission, int64_t previous_wall_us, int64_t sample_wall_us,
                  Split& result) {
    if ((admission != ld::Admission::Seeded && admission != ld::Admission::Continued) ||
        sample_wall_us < 0)
        return false;
    Split         next{};
    const int64_t bucket = sample_wall_us / HOUR_US;
    const auto    offset = static_cast<uint32_t>(sample_wall_us % HOUR_US);
    if (admission == ld::Admission::Seeded) {
        next.pieces[0] = {bucket, offset, offset, 0, true};
        next.count     = 1;
        next.seeded    = true;
    } else {
        if (previous_wall_us < 0 || previous_wall_us >= sample_wall_us ||
            sample_wall_us - previous_wall_us > ld::MAX_GAP_US)
            return false;
        next.interval_us              = static_cast<uint32_t>(sample_wall_us - previous_wall_us);
        const int64_t previous_bucket = previous_wall_us / HOUR_US;
        const auto    previous_offset = static_cast<uint32_t>(previous_wall_us % HOUR_US);
        if (previous_bucket == bucket) {
            next.pieces[0] = {bucket, previous_offset, offset, next.interval_us, true};
            next.count     = 1;
        } else {
            const auto before = static_cast<uint32_t>(HOUR_US - previous_offset);
            next.pieces[0]    = {previous_bucket, previous_offset, static_cast<uint32_t>(HOUR_US),
                                 before, false};
            next.pieces[1]    = {bucket, 0, offset, next.interval_us - before, true};
            next.count        = 2;
        }
    }
    result = next;
    return true;
}

inline bool valid_split(const Split& plan) {
    if (!plan.count || plan.count > 2 || plan.interval_us > ld::MAX_GAP_US) return false;
    uint32_t total = 0;
    for (size_t i = 0; i < plan.count; ++i) {
        const auto& p = plan.pieces[i];
        if (p.bucket < 0 || p.first_offset_us >= HOUR_US || p.first_offset_us > p.last_offset_us ||
            p.last_offset_us > HOUR_US || p.bucket > (INT64_MAX - p.last_offset_us) / HOUR_US ||
            p.duration_us != p.last_offset_us - p.first_offset_us ||
            p.duration_us > plan.interval_us || p.samples != (i + 1 == plan.count) ||
            (p.samples && p.last_offset_us >= HOUR_US))
            return false;
        total += p.duration_us;
    }
    if (total != plan.interval_us) return false;
    if (plan.seeded) return plan.count == 1 && plan.interval_us == 0;
    if (!plan.interval_us) return false;
    if (plan.count == 2) {
        const auto& before = plan.pieces[0];
        const auto& after  = plan.pieces[1];
        if (after.bucket <= before.bucket || after.bucket - before.bucket != 1 ||
            before.last_offset_us != HOUR_US || after.first_offset_us != 0)
            return false;
    }
    return true;
}

inline bool valid_delta(const ld::Hour& d, uint32_t interval_us) {
    if (interval_us > ld::MAX_GAP_US || d.saturated) return false;
    if (d.samples > 1 || d.settled_samples > d.samples || d.deficit_samples > d.settled_samples)
        return false;
    if (d.space_heating_us != 0 && d.space_heating_us != interval_us) return false;
    if (d.settled_us > d.space_heating_us) return false;
    if (d.deficit_us != 0 && (d.settled_us != d.space_heating_us || d.deficit_us != interval_us))
        return false;
    const auto def_or_zero = [&d](uint32_t v) { return v == 0 || v == d.deficit_us; };
    if (!def_or_zero(d.any_limiter_deficit_us) || !def_or_zero(d.unthrottled_deficit_us) ||
        !def_or_zero(d.unknown_limiter_deficit_us) ||
        uint64_t(d.any_limiter_deficit_us) + d.unthrottled_deficit_us +
                d.unknown_limiter_deficit_us !=
            d.deficit_us)
        return false;
    if (d.deficit_us == 0) {
        if (d.max_consecutive_deficit_us != 0) return false;
    } else if (d.max_consecutive_deficit_us < d.deficit_us ||
               d.max_consecutive_deficit_us > uint64_t(24) * HOUR_US) {
        return false;
    }
    if ((d.limiter_observed_us != 0 && d.limiter_observed_us != interval_us) ||
        (d.limiter_complete_us != 0 && d.limiter_complete_us != interval_us) ||
        d.limiter_complete_us > d.limiter_observed_us)
        return false;
    if (d.settled_samples == 0) {
        if (d.min_deviation_tenths != INT16_MAX) return false;
    } else {
        if (d.min_deviation_tenths < -32767 || d.min_deviation_tenths > 32766) return false;
        if (d.deficit_samples > 0 && d.min_deviation_tenths > ld::DEFICIT_THRESHOLD_TENTHS)
            return false;
    }
    if ((d.power_limit_steps_mask & ~0x0Fu) != 0) return false;
    if (d.power_limit_steps_mask != 0 &&
        d.active_samples[size_t(ld::LimiterChannel::PowerLimit)] == 0)
        return false;
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        if ((d.evaluable_us[k] != 0 && d.evaluable_us[k] != interval_us) ||
            (d.active_us[k] != 0 && d.active_us[k] != interval_us) ||
            d.active_us[k] > d.evaluable_us[k] || !def_or_zero(d.evaluable_deficit_us[k]) ||
            !def_or_zero(d.overlap_deficit_us[k]) ||
            d.overlap_deficit_us[k] > d.evaluable_deficit_us[k] ||
            d.active_samples[k] > d.samples || d.overlap_deficit_samples[k] > d.deficit_samples ||
            d.overlap_deficit_samples[k] > d.active_samples[k])
            return false;
    }
    return true;
}

inline bool merge_piece(ld::Hour& into, const ld::Hour& delta, const Split& plan, size_t index) {
    if (&into == &delta || !valid_split(plan) || index >= plan.count ||
        !valid_delta(delta, plan.interval_us))
        return false;
    const auto& p = plan.pieces[index];

    uint32_t piece_settled_us = 0;
    if (delta.settled_us == delta.space_heating_us) {
        piece_settled_us = delta.settled_us ? p.duration_us : 0;
    } else if (delta.settled_us > 0) {
        if (plan.count == 1) {
            piece_settled_us = delta.settled_us;
        } else {
            const uint32_t unsettled_prefix = delta.space_heating_us - delta.settled_us;
            const uint32_t p0_dur           = plan.pieces[0].duration_us;
            const uint32_t p0_settled = p0_dur > unsettled_prefix ? p0_dur - unsettled_prefix : 0;
            piece_settled_us          = (index == 0) ? p0_settled : (delta.settled_us - p0_settled);
        }
    }

    uint64_t piece_consec_us = 0;
    if (delta.deficit_us > 0) {
        if (plan.count == 2 && index == 0) {
            const uint32_t tail = plan.interval_us - p.duration_us;
            piece_consec_us     = delta.max_consecutive_deficit_us > tail
                                      ? delta.max_consecutive_deficit_us - tail
                                      : 0;
        } else {
            piece_consec_us = delta.max_consecutive_deficit_us;
        }
    }
    if (piece_consec_us > into.max_consecutive_deficit_us) {
        into.max_consecutive_deficit_us = piece_consec_us;
    }

#define LD_DUR(field) ld::add(into.field, delta.field ? p.duration_us : 0u, into.saturated)
    LD_DUR(space_heating_us);
    ld::add(into.settled_us, piece_settled_us, into.saturated);
    LD_DUR(deficit_us);
    LD_DUR(any_limiter_deficit_us);
    LD_DUR(unthrottled_deficit_us);
    LD_DUR(unknown_limiter_deficit_us);
    LD_DUR(limiter_observed_us);
    LD_DUR(limiter_complete_us);
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        LD_DUR(evaluable_us[k]);
        LD_DUR(active_us[k]);
        LD_DUR(evaluable_deficit_us[k]);
        LD_DUR(overlap_deficit_us[k]);
    }
#undef LD_DUR

    if (p.samples) {
        ld::add(into.samples, delta.samples, into.saturated);
        ld::add(into.settled_samples, delta.settled_samples, into.saturated);
        ld::add(into.deficit_samples, delta.deficit_samples, into.saturated);
        if (delta.min_deviation_tenths < into.min_deviation_tenths) {
            into.min_deviation_tenths = delta.min_deviation_tenths;
        }
        into.power_limit_steps_mask |= delta.power_limit_steps_mask;
        for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
            ld::add(into.active_samples[k], delta.active_samples[k], into.saturated);
            ld::add(into.overlap_deficit_samples[k], delta.overlap_deficit_samples[k],
                    into.saturated);
        }
    }
    return true;
}

struct Identity {
    uint32_t source = 0, model = 0, schema = 0, consent = 0;
};

inline bool equal(const Identity& a, const Identity& b) {
    return a.source == b.source && a.model == b.model && a.schema == b.schema &&
           a.consent == b.consent;
}

inline bool valid_identity(const Identity& i) { return i.source && i.model && i.schema; }

struct Data {
    Identity identity;
    ld::Hour counters;
    uint32_t first = 0, last = 0;
    uint16_t capabilities = 0, lost = 0;
    uint8_t  flags = 0; // WireFlag bits only
};

struct Fence {
    uint64_t sequence = 0;
    Identity identity;
    uint8_t  reason = 0, pad[3]{};
};

// Compact 24-hour clean archive totals storing exact wire-quantized sums without uint64 array
// bloat.
struct CleanTotals {
    uint64_t max_consecutive_deficit_us = 0;
    uint32_t space_heating_ms = 0, settled_ms = 0, deficit_ms = 0;
    uint32_t any_limiter_deficit_ms = 0, unthrottled_deficit_ms = 0, unknown_limiter_deficit_ms = 0;
    uint32_t limiter_observed_ms = 0, limiter_complete_ms = 0;
    uint32_t evaluable_ds[ld::LIMITER_CHANNELS]{}, active_ds[ld::LIMITER_CHANNELS]{};
    uint32_t evaluable_deficit_ds[ld::LIMITER_CHANNELS]{},
        overlap_deficit_ds[ld::LIMITER_CHANNELS]{};
    uint32_t samples = 0, settled_samples = 0, deficit_samples = 0;
    uint32_t active_samples[ld::LIMITER_CHANNELS]{},
        overlap_deficit_samples[ld::LIMITER_CHANNELS]{};
    int16_t min_deviation_tenths   = INT16_MAX;
    uint8_t power_limit_steps_mask = 0;
    bool    saturated              = false;
};
static_assert(std::is_trivially_copyable<CleanTotals>::value && sizeof(CleanTotals) <= 288);

inline void reset_clean_totals(CleanTotals& c) {
    zero_object(c);
    c.min_deviation_tenths = INT16_MAX;
}

inline void reset_hour(ld::Hour& h) {
    zero_object(h);
    h.min_deviation_tenths = INT16_MAX;
}

inline void clean_add(CleanTotals& into, const ld::Hour& src) {
    const uint64_t consec_ms_us = uint64_t(src.max_consecutive_deficit_us / 1000u) * 1000ULL;
    if (consec_ms_us > into.max_consecutive_deficit_us) {
        into.max_consecutive_deficit_us = consec_ms_us;
    }
    if (src.min_deviation_tenths < into.min_deviation_tenths) {
        into.min_deviation_tenths = src.min_deviation_tenths;
    }
    into.power_limit_steps_mask |= src.power_limit_steps_mask;
    ld::add(into.space_heating_ms, src.space_heating_us / 1000u, into.saturated);
    ld::add(into.settled_ms, src.settled_us / 1000u, into.saturated);
    ld::add(into.deficit_ms, src.deficit_us / 1000u, into.saturated);
    ld::add(into.any_limiter_deficit_ms, src.any_limiter_deficit_us / 1000u, into.saturated);
    ld::add(into.unthrottled_deficit_ms, src.unthrottled_deficit_us / 1000u, into.saturated);
    ld::add(into.unknown_limiter_deficit_ms, src.unknown_limiter_deficit_us / 1000u,
            into.saturated);
    ld::add(into.limiter_observed_ms, src.limiter_observed_us / 1000u, into.saturated);
    ld::add(into.limiter_complete_ms, src.limiter_complete_us / 1000u, into.saturated);
    ld::add(into.samples, src.samples, into.saturated);
    ld::add(into.settled_samples, src.settled_samples, into.saturated);
    ld::add(into.deficit_samples, src.deficit_samples, into.saturated);
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        ld::add(into.evaluable_ds[k], src.evaluable_us[k] / 100000u, into.saturated);
        ld::add(into.active_ds[k], src.active_us[k] / 100000u, into.saturated);
        ld::add(into.evaluable_deficit_ds[k], src.evaluable_deficit_us[k] / 100000u,
                into.saturated);
        ld::add(into.overlap_deficit_ds[k], src.overlap_deficit_us[k] / 100000u, into.saturated);
        ld::add(into.active_samples[k], src.active_samples[k], into.saturated);
        ld::add(into.overlap_deficit_samples[k], src.overlap_deficit_samples[k], into.saturated);
    }
    into.saturated = into.saturated || src.saturated;
}

inline void clean_into_totals(ld::Totals& into, const CleanTotals& src) {
    if (src.max_consecutive_deficit_us > into.max_consecutive_deficit_us) {
        into.max_consecutive_deficit_us = src.max_consecutive_deficit_us;
    }
    if (src.min_deviation_tenths < into.min_deviation_tenths) {
        into.min_deviation_tenths = src.min_deviation_tenths;
    }
    into.power_limit_steps_mask |= src.power_limit_steps_mask;
    ld::add(into.space_heating_us, uint64_t(src.space_heating_ms) * 1000ULL, into.saturated);
    ld::add(into.settled_us, uint64_t(src.settled_ms) * 1000ULL, into.saturated);
    ld::add(into.deficit_us, uint64_t(src.deficit_ms) * 1000ULL, into.saturated);
    ld::add(into.any_limiter_deficit_us, uint64_t(src.any_limiter_deficit_ms) * 1000ULL,
            into.saturated);
    ld::add(into.unthrottled_deficit_us, uint64_t(src.unthrottled_deficit_ms) * 1000ULL,
            into.saturated);
    ld::add(into.unknown_limiter_deficit_us, uint64_t(src.unknown_limiter_deficit_ms) * 1000ULL,
            into.saturated);
    ld::add(into.limiter_observed_us, uint64_t(src.limiter_observed_ms) * 1000ULL, into.saturated);
    ld::add(into.limiter_complete_us, uint64_t(src.limiter_complete_ms) * 1000ULL, into.saturated);
    ld::add(into.samples, src.samples, into.saturated);
    ld::add(into.settled_samples, src.settled_samples, into.saturated);
    ld::add(into.deficit_samples, src.deficit_samples, into.saturated);
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        ld::add(into.evaluable_us[k], uint64_t(src.evaluable_ds[k]) * 100000ULL, into.saturated);
        ld::add(into.active_us[k], uint64_t(src.active_ds[k]) * 100000ULL, into.saturated);
        ld::add(into.evaluable_deficit_us[k], uint64_t(src.evaluable_deficit_ds[k]) * 100000ULL,
                into.saturated);
        ld::add(into.overlap_deficit_us[k], uint64_t(src.overlap_deficit_ds[k]) * 100000ULL,
                into.saturated);
        ld::add(into.active_samples[k], src.active_samples[k], into.saturated);
        ld::add(into.overlap_deficit_samples[k], src.overlap_deficit_samples[k], into.saturated);
    }
    into.saturated = into.saturated || src.saturated;
}

inline bool valid_data(const Data& p) {
    const auto& c = p.counters;
    if (!valid_identity(p.identity) || (p.capabilities & ~ld::ALL_CAPS) ||
        (p.flags & ~WIRE_FLAGS_MASK) || p.first > p.last || p.last > uint64_t(HOUR_US) ||
        (p.lost && ((p.flags & (WirePartial | WireLoss)) != (WirePartial | WireLoss))))
        return false;
    const uint32_t span_ms   = static_cast<uint32_t>((uint64_t(p.last) - p.first) / 1000u);
    const uint32_t space_ms  = c.space_heating_us / 1000u;
    const uint32_t set_ms    = c.settled_us / 1000u;
    const uint32_t def_ms    = c.deficit_us / 1000u;
    const uint32_t any_ms    = c.any_limiter_deficit_us / 1000u;
    const uint32_t unth_ms   = c.unthrottled_deficit_us / 1000u;
    const uint32_t unk_ms    = c.unknown_limiter_deficit_us / 1000u;
    const uint32_t obs_ms    = c.limiter_observed_us / 1000u;
    const uint32_t comp_ms   = c.limiter_complete_us / 1000u;
    const uint64_t consec_ms = c.max_consecutive_deficit_us / 1000u;
    if (space_ms > span_ms || set_ms > space_ms || def_ms > set_ms || obs_ms > span_ms ||
        comp_ms > obs_ms)
        return false;
    const uint64_t sum_ms = uint64_t(any_ms) + unth_ms + unk_ms;
    if (sum_ms > def_ms || uint64_t(def_ms) - sum_ms > 2u) return false;
    if (def_ms == 0) {
        if (consec_ms != 0) return false;
    } else if (consec_ms == 0 || consec_ms > DAY_MS) {
        return false;
    }
    if (c.settled_samples > c.samples || c.deficit_samples > c.settled_samples) return false;
    if (c.settled_samples == 0) {
        if (c.min_deviation_tenths != INT16_MAX) return false;
    } else {
        if (c.min_deviation_tenths < -32767 || c.min_deviation_tenths > 32766) return false;
        if (c.deficit_samples > 0 && c.min_deviation_tenths > ld::DEFICIT_THRESHOLD_TENTHS)
            return false;
    }
    const bool has_deficit = (p.capabilities & ld::CAP_DEFICIT) != 0;
    const bool has_lim     = (p.capabilities & ld::ALL_LIMITERS) != 0;
    if (!has_deficit &&
        (space_ms || set_ms || def_ms || consec_ms || any_ms || unth_ms || unk_ms ||
         c.settled_samples || c.deficit_samples || c.min_deviation_tenths != INT16_MAX))
        return false;
    if (!has_lim && (obs_ms || comp_ms || unth_ms || any_ms)) return false;
    if ((c.power_limit_steps_mask & ~0x0Fu) != 0) return false;
    if (!(p.capabilities & ld::limiter_mask(ld::LimiterChannel::PowerLimit)) &&
        c.power_limit_steps_mask != 0)
        return false;
    if (c.power_limit_steps_mask != 0 &&
        c.active_samples[size_t(ld::LimiterChannel::PowerLimit)] == 0)
        return false;
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        const uint32_t ev_ds  = c.evaluable_us[k] / 100000u;
        const uint32_t act_ds = c.active_us[k] / 100000u;
        const uint32_t ed_ds  = c.evaluable_deficit_us[k] / 100000u;
        const uint32_t ov_ds  = c.overlap_deficit_us[k] / 100000u;
        if (ev_ds > HOUR_DS || act_ds > ev_ds || uint64_t(ev_ds) * 100u > span_ms ||
            ed_ds > HOUR_DS || ov_ds > ed_ds || uint64_t(ed_ds) * 100u > def_ms ||
            uint64_t(ov_ds) * 100u > any_ms || c.active_samples[k] > c.samples ||
            c.overlap_deficit_samples[k] > c.deficit_samples ||
            c.overlap_deficit_samples[k] > c.active_samples[k])
            return false;
        if (!(p.capabilities & (1u << k)) && (ev_ds || act_ds || ed_ds || ov_ds ||
                                              c.active_samples[k] || c.overlap_deficit_samples[k]))
            return false;
        if (!has_deficit && (ed_ds || ov_ds || c.overlap_deficit_samples[k])) return false;
    }
    return true;
}

inline bool same_wire_counters(const ld::Hour& a, const ld::Hour& b) {
    if (a.max_consecutive_deficit_us / 1000u != b.max_consecutive_deficit_us / 1000u ||
        a.space_heating_us / 1000u != b.space_heating_us / 1000u ||
        a.settled_us / 1000u != b.settled_us / 1000u ||
        a.deficit_us / 1000u != b.deficit_us / 1000u ||
        a.any_limiter_deficit_us / 1000u != b.any_limiter_deficit_us / 1000u ||
        a.unthrottled_deficit_us / 1000u != b.unthrottled_deficit_us / 1000u ||
        a.unknown_limiter_deficit_us / 1000u != b.unknown_limiter_deficit_us / 1000u ||
        a.limiter_observed_us / 1000u != b.limiter_observed_us / 1000u ||
        a.limiter_complete_us / 1000u != b.limiter_complete_us / 1000u ||
        a.min_deviation_tenths != b.min_deviation_tenths || a.samples != b.samples ||
        a.settled_samples != b.settled_samples || a.deficit_samples != b.deficit_samples ||
        a.power_limit_steps_mask != b.power_limit_steps_mask || a.saturated != b.saturated)
        return false;
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        if (a.evaluable_us[k] / 100000u != b.evaluable_us[k] / 100000u ||
            a.active_us[k] / 100000u != b.active_us[k] / 100000u ||
            a.evaluable_deficit_us[k] / 100000u != b.evaluable_deficit_us[k] / 100000u ||
            a.overlap_deficit_us[k] / 100000u != b.overlap_deficit_us[k] / 100000u ||
            a.active_samples[k] != b.active_samples[k] ||
            a.overlap_deficit_samples[k] != b.overlap_deficit_samples[k])
            return false;
    }
    return true;
}

struct Put {
    uint8_t* p;
    size_t   at = 0;
    void     value(uint64_t v, size_t n) {
        for (size_t i = 0; i < n; ++i) p[at++] = uint8_t(v >> (i * 8));
    }
};

struct Get {
    const uint8_t* p;
    size_t         at = 0;
    uint64_t       value(size_t n) {
        uint64_t v = 0;
        for (size_t i = 0; i < n; ++i) v |= uint64_t(p[at++]) << (i * 8);
        return v;
    }
};

inline void put_identity(Put& w, const Identity& i) {
    w.value(i.source, 4);
    w.value(i.model, 4);
    w.value(i.schema, 4);
    w.value(i.consent, 4);
}

inline void get_identity(Get& r, Identity& i) {
    i.source  = uint32_t(r.value(4));
    i.model   = uint32_t(r.value(4));
    i.schema  = uint32_t(r.value(4));
    i.consent = uint32_t(r.value(4));
}

inline bool encode_data(const Data& d, uint8_t* out, size_t n) {
    if (!out || n != DATA_BYTES || !valid_data(d)) return false;
    const auto&   c      = d.counters;
    const uint8_t packed = static_cast<uint8_t>((d.flags & WIRE_FLAGS_MASK) |
                                                ((c.power_limit_steps_mask & 0x0Fu) << 3) |
                                                (c.saturated ? 0x80u : 0u));
    Put           w{out};
    w.value(METHOD, 1);
    w.value(packed, 1);
    put_identity(w, d.identity);
    w.value(d.first, 4);
    w.value(d.last, 4);
    w.value(d.capabilities, 2);
    w.value(d.lost, 2);
    w.value(c.space_heating_us / 1000u, 3);
    w.value(c.settled_us / 1000u, 3);
    w.value(c.deficit_us / 1000u, 3);
    w.value(c.any_limiter_deficit_us / 1000u, 3);
    w.value(c.unthrottled_deficit_us / 1000u, 3);
    w.value(c.unknown_limiter_deficit_us / 1000u, 3);
    w.value(c.limiter_observed_us / 1000u, 3);
    w.value(c.limiter_complete_us / 1000u, 3);
    w.value(c.max_consecutive_deficit_us / 1000u, 4);
    w.value(static_cast<uint16_t>(c.min_deviation_tenths), 2);
    w.value(c.samples, 2);
    w.value(c.settled_samples, 2);
    w.value(c.deficit_samples, 2);
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        w.value(c.evaluable_us[k] / 100000u, 2);
        w.value(c.active_us[k] / 100000u, 2);
        w.value(c.evaluable_deficit_us[k] / 100000u, 2);
        w.value(c.overlap_deficit_us[k] / 100000u, 2);
        w.value(c.active_samples[k], 2);
        w.value(c.overlap_deficit_samples[k], 2);
    }
    return w.at == DATA_BYTES;
}

inline bool decode_data_into(const uint8_t* b, size_t n, Data& d) {
    if (!b || n != DATA_BYTES || b[0] != METHOD) return false;
    zero_object(d);
    Get r{b};
    (void)r.value(1);
    const uint8_t packed = static_cast<uint8_t>(r.value(1));
    d.flags              = static_cast<uint8_t>(packed & WIRE_FLAGS_MASK);
    get_identity(r, d.identity);
    d.first                  = static_cast<uint32_t>(r.value(4));
    d.last                   = static_cast<uint32_t>(r.value(4));
    d.capabilities           = static_cast<uint16_t>(r.value(2));
    d.lost                   = static_cast<uint16_t>(r.value(2));
    auto& c                  = d.counters;
    c.power_limit_steps_mask = static_cast<uint8_t>((packed >> 3) & 0x0Fu);
    c.saturated              = (packed & 0x80u) != 0;
    const auto ms_to_us      = [&r](uint32_t& out) {
        const uint32_t ms = static_cast<uint32_t>(r.value(3));
        if (ms > HOUR_MS) return false;
        out = ms * 1000u;
        return true;
    };
    if (!ms_to_us(c.space_heating_us) || !ms_to_us(c.settled_us) || !ms_to_us(c.deficit_us) ||
        !ms_to_us(c.any_limiter_deficit_us) || !ms_to_us(c.unthrottled_deficit_us) ||
        !ms_to_us(c.unknown_limiter_deficit_us) || !ms_to_us(c.limiter_observed_us) ||
        !ms_to_us(c.limiter_complete_us))
        return false;
    const uint64_t consec_ms = r.value(4);
    if (consec_ms > DAY_MS) return false;
    c.max_consecutive_deficit_us = consec_ms * 1000ULL;
    c.min_deviation_tenths       = static_cast<int16_t>(static_cast<uint16_t>(r.value(2)));
    c.samples                    = static_cast<uint16_t>(r.value(2));
    c.settled_samples            = static_cast<uint16_t>(r.value(2));
    c.deficit_samples            = static_cast<uint16_t>(r.value(2));
    const auto ds_to_us          = [&r](uint32_t& out) {
        const uint32_t ds = static_cast<uint32_t>(r.value(2));
        if (ds > HOUR_DS) return false;
        out = ds * 100000u;
        return true;
    };
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
        if (!ds_to_us(c.evaluable_us[k]) || !ds_to_us(c.active_us[k]) ||
            !ds_to_us(c.evaluable_deficit_us[k]) || !ds_to_us(c.overlap_deficit_us[k]))
            return false;
        c.active_samples[k]          = static_cast<uint16_t>(r.value(2));
        c.overlap_deficit_samples[k] = static_cast<uint16_t>(r.value(2));
    }
    return r.at == DATA_BYTES && valid_data(d);
}

inline bool valid_fence(const Fence& f) {
    return valid_identity(f.identity) && f.sequence && (f.reason == 1 || f.reason == 2);
}

inline bool encode_fence(const Fence& f, uint8_t* out, size_t n) {
    if (!out || n != FENCE_BYTES || !valid_fence(f)) return false;
    Put w{out};
    w.value(METHOD, 1);
    w.value(f.reason, 1);
    w.value(0, 2);
    put_identity(w, f.identity);
    w.value(0, 4);
    w.value(f.sequence, 8);
    return w.at == n;
}

inline bool decode_fence_into(const uint8_t* b, size_t n, Fence& f) {
    if (!b || n != FENCE_BYTES || b[0] != METHOD || b[2] || b[3]) return false;
    zero_object(f);
    Get r{b};
    (void)r.value(1);
    f.reason = static_cast<uint8_t>(r.value(1));
    (void)r.value(2);
    get_identity(r, f.identity);
    if (r.value(4) != 0) return false;
    f.sequence = r.value(8);
    return r.at == FENCE_BYTES && valid_fence(f);
}

inline size_t wire_bytes(Kind k) {
    return k == Kind::Data ? DATA_BYTES : k == Kind::Fence ? FENCE_BYTES : 0;
}

inline uint32_t fingerprint(Kind k) {
    uint32_t crc = checkup_fp_u32(CONFIG_CRC32_INIT, 0x4C444852u); // "LDHR"
    for (uint32_t v :
         {uint32_t(METHOD), uint32_t(k), uint32_t(DATA_BYTES), uint32_t(FENCE_BYTES),
          uint32_t(ld::LIMITER_CHANNELS), uint32_t(ld::MAX_GAP_US), uint32_t(ld::SETTLE_US),
          static_cast<uint32_t>(ld::DEFICIT_THRESHOLD_TENTHS), uint32_t(ld::NOTICE_US)})
        crc = checkup_fp_u32(crc, v);
    const uint32_t fp = config_crc32_final(crc);
    return fp ? fp : 1;
}

inline Kind kind(const HistoryJournalHeader& h) {
    if (h.source != uint8_t(HistoryJournalSource::Checkup)) return Kind::Unknown;
    for (auto k : {Kind::Data, Kind::Fence})
        if (h.catalog_fp == fingerprint(k)) return k;
    return Kind::Unknown;
}

struct View {
    const HistoryJournalHeader* header   = nullptr;
    const uint8_t*              payload  = nullptr;
    size_t                      capacity = 0;
    bool                        physical = false;
};

inline bool slot_erased(const View& v) {
    if (!v.header || !v.payload || v.capacity < HISTORY_JOURNAL_PAYLOAD_BYTES) return false;
    const auto* header = reinterpret_cast<const uint8_t*>(v.header);
    for (size_t n = 0; n < sizeof(*v.header); ++n)
        if (header[n] != 0xff) return false;
    for (size_t n = 0; n < HISTORY_JOURNAL_PAYLOAD_BYTES; ++n)
        if (v.payload[n] != 0xff) return false;
    return true;
}

inline bool typed(const View& v, Kind k) {
    const size_t n = wire_bytes(k);
    return v.header && v.payload && n && v.capacity >= n && v.physical &&
           history_journal_header_matches(*v.header, fingerprint(k), uint16_t(n / 2), 3600) &&
           v.header->source == uint8_t(HistoryJournalSource::Checkup) &&
           v.header->crc == history_journal_crc_bytes(*v.header, v.payload, n);
}

inline bool in_window(int64_t bucket, int64_t now) {
    return now >= 0 && bucket >= 0 && bucket <= now / HOUR_US && bucket > now / HOUR_US - 24;
}

inline bool end_not_future(int64_t bucket, uint32_t offset, int64_t now) {
    return bucket >= 0 && now >= 0 && bucket <= INT64_MAX / HOUR_US &&
           offset <= uint64_t(HOUR_US) && int64_t(offset) <= INT64_MAX - bucket * HOUR_US &&
           bucket * HOUR_US + offset <= now;
}

} // namespace daik::logic::limit_deficit_hourly
