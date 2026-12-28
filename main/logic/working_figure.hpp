#pragma once
// 24-hour rolling heat-pump working figure (Arbeitszahl = useful heat / electrical input) and
// break-even comparison against a condensing/standard gas boiler. Pure, IDF-free, allocation-free,
// and -fno-exceptions-safe so checkup accumulation, flash persistence and host tests share one
// rule.
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <numeric>
#include <type_traits>

#include "checkup.hpp"
#include "convert.hpp"
#include "cop_scope.hpp"
#include "gas_comparison.hpp"
#include "label_override.hpp"
#include "lwt_select.hpp"
#include "ou_stale.hpp"
#include "rwt_select.hpp"

namespace daik::logic {

inline constexpr uint32_t WORKING_FIGURE_METHOD_VERSION           = 3;
inline constexpr uint32_t WORKING_FIGURE_MIN_OBSERVED_S           = 7200; // 2 h minimum
inline constexpr uint32_t WORKING_FIGURE_MIN_HEAT_WH              = 1000; // 1.0 kWh
inline constexpr uint32_t WORKING_FIGURE_MIN_ELEC_WH              = 200;  // 0.2 kWh
inline constexpr uint8_t  WORKING_FIGURE_FULL_COVERAGE_PCT        = 90;
inline constexpr uint8_t  WORKING_FIGURE_NEUTRAL_BAND_PCT         = 20;
inline constexpr uint32_t WORKING_FIGURE_FULL_OBSERVED_S          = 77760; // 90% of 86400 s
inline constexpr int32_t  WORKING_FIGURE_CT_UNWIRED_RPS_TENTHS    = 100;   // > 10.0 rps
inline constexpr uint32_t WORKING_FIGURE_CT_UNWIRED_CONFIRM_S     = 30;
inline constexpr uint32_t WORKING_FIGURE_CT_REWIRED_CONFIRM_S     = 30;
inline constexpr int32_t  WORKING_FIGURE_MODBUS_BUH_DELTA_TENTHS  = 15; // 1.5 K LWT BUH - PHE rise
inline constexpr double   WORKING_FIGURE_MODBUS_POWER_MAX_W       = 50000.0;
inline constexpr double   WORKING_FIGURE_SINK_HX_OFFSET_K         = 2.0;
inline constexpr double   WORKING_FIGURE_AIR_SOURCE_HX_OFFSET_K   = -5.0;
inline constexpr double   WORKING_FIGURE_BRINE_SOURCE_HX_OFFSET_K = -3.0;

enum class EnergyPelKind : uint8_t {
    None    = 0,
    X10aCt  = 1,
    X10aInv = 2,
    Modbus  = 3,
};

inline constexpr const char* energy_pel_kind_name(EnergyPelKind k) noexcept {
    switch (k) {
    case EnergyPelKind::X10aCt:
        return "x10a_ct";
    case EnergyPelKind::X10aInv:
        return "x10a_inv";
    case EnergyPelKind::Modbus:
        return "modbus";
    case EnergyPelKind::None:
        return "none";
    }
    return "none";
}

enum class LiftSourceKind : uint8_t {
    None  = 0,
    Air   = 1,
    Brine = 2,
};

inline constexpr const char* energy_lift_source_name(LiftSourceKind k) noexcept {
    switch (k) {
    case LiftSourceKind::Air:
        return "air";
    case LiftSourceKind::Brine:
        return "brine";
    case LiftSourceKind::None:
        return "none";
    }
    return "none";
}

enum class CtWireState : uint8_t {
    Unknown = 0,
    Wired   = 1,
    Unwired = 2,
};

enum EnergyFlags : uint8_t {
    ENERGY_F_LIMITED_BUH  = 1u << 0, // compressor-only scope while BUH/BSH ran, or Modbus BUH rise
    ENERGY_F_UNPAIRED_BUH = 1u << 1, // whole-unit scope had active/unknown BUH without R2T
    ENERGY_F_CT_UNWIRED   = 1u << 2, // CT clamps read 0 A while compressor ran > 10 rps for >= 30 s
};

// One hour of energy evidence, packed to exactly 80 bytes with zero implicit padding so flash
// journal CRCs over raw bytes never observe uninitialized padding bits.
struct EnergyBucket {
    int32_t  heat_ws            = 0;
    uint32_t elec_ws            = 0;
    int32_t  outdoor_sum_tenths = 0;
    int32_t  dhw_heat_ws        = 0;
    uint32_t dhw_elec_ws        = 0;
    int32_t  lift_tenths_s      = 0;
    uint16_t observed_s         = 0;
    uint16_t unpairable_s       = 0;
    uint16_t defrost_s          = 0;
    uint16_t buh_s              = 0;
    uint16_t bsh_excluded_s     = 0;
    uint16_t cooling_excluded_s = 0;
    uint16_t outdoor_samples    = 0;
    int16_t  outdoor_min_tenths = 0; // meaningful only when outdoor_samples > 0; keeps zero-init
    uint16_t dhw_s              = 0;
    uint16_t idle_s             = 0;
    uint16_t idle_unknown_s     = 0;
    uint16_t lift_s             = 0;
    int16_t  defrost_heat_kj    = 0;
    uint16_t defrost_elec_kj    = 0;
    uint16_t idle_elec_kj       = 0;
    uint16_t carnot_heat_kj     = 0;
    uint16_t carnot_raw_work_kj = 0;
    uint16_t carnot_hx_work_kj  = 0;
    uint8_t  pel_kind           = 0;
    uint8_t  flags              = 0;
    uint8_t  lift_source_kind   = 0;
    uint8_t  reserved           = 0;
    // Keep the original 64-byte prefix decodable. Unclassified intervals contribute to total
    // energy, but must be subtracted before computing the space-heating residual.
    int32_t  unclassified_heat_ws = 0;
    uint32_t unclassified_elec_ws = 0;
    uint16_t unclassified_s       = 0;
    uint8_t  legacy_x10a_routes   = 0;
    uint8_t  reserved_tail[5]{};
};
static_assert(sizeof(EnergyBucket) == 80, "EnergyBucket must remain 80 bytes");
static_assert(alignof(EnergyBucket) == 4, "EnergyBucket must remain 4-byte aligned");
static_assert(std::has_unique_object_representations_v<EnergyBucket>,
              "EnergyBucket must have zero padding bytes");

// 23 completed hourly buckets; the 24th (open) hour lives in EnergyAccumulator::pending.
struct EnergyRing {
    EnergyBucket buf[CHECKUP_COMPLETED_BUCKETS]{};
    uint8_t      head  = 0;
    uint8_t      count = 0;

    void clear() noexcept {
        for (auto& b : buf) b = EnergyBucket{};
        head  = 0;
        count = 0;
    }

    void reset() noexcept { clear(); }

    void push(const EnergyBucket& b) noexcept {
        buf[head] = b;
        head      = static_cast<uint8_t>((head + 1) % CHECKUP_COMPLETED_BUCKETS);
        if (count < CHECKUP_COMPLETED_BUCKETS) ++count;
    }

    void commit(const EnergyBucket& pending, uint32_t skipped) noexcept {
        push(pending);
        for (uint32_t i = 0; i < skipped && i < CHECKUP_COMPLETED_BUCKETS; ++i)
            push(EnergyBucket{});
    }

    const EnergyBucket* oldest(size_t i) const noexcept {
        if (i >= count || i >= CHECKUP_COMPLETED_BUCKETS) return nullptr;
        const size_t start = count < CHECKUP_COMPLETED_BUCKETS ? 0 : head;
        return &buf[(start + i) % CHECKUP_COMPLETED_BUCKETS];
    }
};

struct EnergyCoverage {
    uint8_t        ct_rows = 0;
    CheckupLocator ct_locs[3]{};
    bool           is_modbus        = false;
    bool           has_modbus_power = false;
    bool           has_inv          = false;
    CheckupLocator inv_loc{};
    bool           has_rps               = false;
    bool           has_flow              = false;
    bool           has_lwt               = false;
    bool           has_rwt               = false;
    bool           has_post_buh          = false;
    bool           has_buh1              = false;
    bool           has_buh2              = false;
    bool           has_bsh               = false;
    bool           has_defrost           = false;
    bool           has_valve_dhw         = false;
    bool           has_iu_mode           = false;
    bool           has_outdoor           = false;
    bool           has_brine_leaving_r6t = false;
    bool           has_brine_inlet_21_6  = false;
    bool           has_air_hx_or_liquid  = false;
    bool           lift_conflict         = false;

    constexpr bool has_buh() const noexcept { return has_buh1 || has_buh2; }
    constexpr bool has_x10a_pel() const noexcept { return ct_rows > 0 || (has_inv && has_rps); }
    constexpr bool supported() const noexcept {
        if (is_modbus) {
            return has_flow && has_rwt && has_lwt && (has_valve_dhw || has_iu_mode) && has_rps &&
                   has_modbus_power;
        }
        return has_flow && has_rwt && (has_lwt || has_post_buh) && (has_valve_dhw || has_iu_mode) &&
               has_x10a_pel();
    }
};

inline constexpr LiftSourceKind energy_lift_source(const EnergyCoverage& cov) noexcept {
    if (!cov.supported() || cov.lift_conflict) return LiftSourceKind::None;
    if (cov.is_modbus) return cov.has_outdoor ? LiftSourceKind::Air : LiftSourceKind::None;
    if (cov.has_brine_leaving_r6t) {
        if (cov.has_air_hx_or_liquid || cov.has_brine_inlet_21_6) return LiftSourceKind::None;
        return LiftSourceKind::Brine;
    }
    if (cov.has_brine_inlet_21_6 && !cov.has_air_hx_or_liquid) return LiftSourceKind::Brine;
    if (cov.has_outdoor) return LiftSourceKind::Air;
    return LiftSourceKind::None;
}

// HomeHub (EKRHH) Modbus carries verified flow, PHE/post-BUH LWT, RWT, BSH, mode, valve and
// electrical power when probe-confirmed affirmatively. Probing/Fallback and native Altherma 4
// remain unsupported until Input 49 flow scaling is verified.
inline constexpr EnergyCoverage
energy_modbus_coverage(ModbusProfile      profile,
                       ModbusProfileBasis basis = ModbusProfileBasis::Affirmative) noexcept {
    EnergyCoverage c;
    if (profile != ModbusProfile::HomeHub || basis != ModbusProfileBasis::Affirmative) return c;
    c.is_modbus        = true;
    c.has_rps          = true;
    c.has_flow         = true;
    c.has_lwt          = true;
    c.has_post_buh     = true;
    c.has_rwt          = true;
    c.has_bsh          = true;
    // HomeHub Input 35 is a combined "Defrost / Restart" flag (see checkup_modbus_coverage); never
    // attribute energy or defrost runtime to it as an unambiguous reverse-cycle defrost.
    c.has_defrost      = false;
    c.has_valve_dhw    = true;
    c.has_iu_mode      = true;
    c.has_outdoor      = true;
    c.has_modbus_power = true;
    return c;
}

// Fold one publishable, adjudicated X10A profile row into EnergyCoverage.
// CT clamps are matched structurally by (0x63, 14..16, conv 161) so label variants such as
// "CT Sensor (L1)" and "Current measured by CT sensor of L1" both resolve identically.
inline void energy_cover_row(EnergyCoverage& cov, unsigned reg, unsigned off, int conv,
                             const char* label, const char* unit = nullptr) noexcept {
    if (reg == 0x63u && off >= 14u && off <= 16u && conv == 161) {
        bool seen = false;
        for (uint8_t i = 0; i < cov.ct_rows; ++i) {
            if (checkup_row_matches(cov.ct_locs[i], reg, off, conv)) {
                seen = true;
                break;
            }
        }
        if (!seen && cov.ct_rows < 3) {
            cov.ct_locs[cov.ct_rows++] =
                CheckupLocator{static_cast<uint8_t>(reg), static_cast<uint8_t>(off), conv};
        }
    }
    const bool inv_unit_ok = !unit || unit[0] == '\0' || (unit[0] == 'A' && unit[1] == '\0');
    if (reg == 0x21u && off == 0u && inv_unit_ok && !cov.has_inv) {
        cov.has_inv = true;
        cov.inv_loc = CheckupLocator{static_cast<uint8_t>(reg), static_cast<uint8_t>(off), conv};
    }
    if (ou_is_rps_witness(label, reg)) cov.has_rps = true;
    const bool flow_unit_ok = !unit || unit[0] == '\0' || checkup_text_equal(unit, "L/min") ||
                              checkup_text_equal(unit, "l/min");
    if (reg == 0x62u && off == 9u && flow_unit_ok) cov.has_flow = true;
    if (lwt_is_measurement(label)) cov.has_lwt = true;
    if (rwt_is_measurement(label)) cov.has_rwt = true;
    if (cop_is_post_buh(label, reg)) cov.has_post_buh = true;
    if (checkup_row_matches(CHECKUP_LOC_BUH1, reg, off, conv)) cov.has_buh1 = true;
    if (checkup_row_matches(CHECKUP_LOC_BUH2, reg, off, conv)) cov.has_buh2 = true;
    if (checkup_row_matches(CHECKUP_LOC_BSH, reg, off, conv)) cov.has_bsh = true;
    if (checkup_row_matches(CHECKUP_LOC_DEFROST, reg, off, conv)) cov.has_defrost = true;
    if (checkup_row_matches(CHECKUP_LOC_VALVE, reg, off, conv)) cov.has_valve_dhw = true;
    if (checkup_row_matches(CHECKUP_LOC_IU_MODE, reg, off, conv)) cov.has_iu_mode = true;
    if (checkup_row_matches(CHECKUP_LOC_OUTDOOR, reg, off, conv)) {
        if (cov.has_outdoor) cov.lift_conflict = true;
        cov.has_outdoor = true;
    }
    if (reg == 0x20u && off == 2u && conv == 105 && label &&
        (lwt_ci_contains(label, "heat exch") || lwt_ci_contains(label, "deicer")))
        cov.has_air_hx_or_liquid = true;
    if (reg == 0x20u && off == 10u && conv == 105 && label) {
        if (label_str_eq(label, "Leaving brine temp.(R6T)")) {
            if (cov.has_brine_leaving_r6t) cov.lift_conflict = true;
            cov.has_brine_leaving_r6t = true;
        } else if (lwt_ci_contains(label, "liquid")) {
            cov.has_air_hx_or_liquid = true;
        }
    }
    if (reg == 0x21u && off == 6u && conv == 105 && label &&
        label_str_eq(label, "Brine inlet temp.")) {
        if (cov.has_brine_inlet_21_6) cov.lift_conflict = true;
        cov.has_brine_inlet_21_6 = true;
    }
}

inline void energy_cover_row(EnergyCoverage& cov, const ValueDef& row) noexcept {
    energy_cover_row(cov, row.reg, row.offset, row.conv, row.label, unit_for_row(row));
}

struct EnergyAccumulator {
    EnergyBucket pending;
    CtWireState  ct_state                 = CtWireState::Unknown;
    bool         ct_switch_reset_pending  = false;
    bool         ct_rewired_reset_pending = false;
    bool         have_bucket              = false;
    uint32_t     bucket                  = 0;
    int64_t      ct_candidate_since_us    = -1;
    int64_t      last_us                 = -1;
    int64_t      first_sample_us         = -1;
    int64_t      latest_sample_us        = -1;
    // Exact open-hour accumulators so 1-second sub-kJ intervals round cleanly into EnergyBucket
    // without losing standby/defrost/Carnot fractions.
    int64_t  open_defrost_heat_ws     = 0;
    uint64_t open_defrost_elec_ws     = 0;
    uint64_t open_idle_elec_ws        = 0;
    int64_t  open_lift_tenths_s       = 0;
    uint64_t open_carnot_heat_ws      = 0;
    uint64_t open_carnot_raw_work_mws = 0;
    uint64_t open_carnot_hx_work_mws  = 0;
    bool     open_has_subhour         = false;

    void reset_continuity() noexcept {
        last_us               = -1;
        ct_candidate_since_us = -1;
    }

    void reset() noexcept { *this = EnergyAccumulator{}; }

    void clear_open_accumulators() noexcept {
        open_defrost_heat_ws     = 0;
        open_defrost_elec_ws     = 0;
        open_idle_elec_ws        = 0;
        open_lift_tenths_s       = 0;
        open_carnot_heat_ws      = 0;
        open_carnot_raw_work_mws = 0;
        open_carnot_hx_work_mws  = 0;
        open_has_subhour         = false;
    }

    void reset_pending() noexcept {
        pending = EnergyBucket{};
        clear_open_accumulators();
    }

    void reset_pending(uint32_t new_bucket, int64_t continuous_now_us) noexcept {
        pending = EnergyBucket{};
        clear_open_accumulators();
        bucket      = new_bucket;
        have_bucket = true;
        if (continuous_now_us >= 0) last_us = continuous_now_us;
    }

    void clear_all(EnergyRing& ring) noexcept {
        ring.clear();
        reset();
    }

    // Retire only CT buckets accumulated before the unwired switch so restored X10aInv hours from
    // flash survive reboot detection. Returns true if any completed ring bucket was cleared.
    bool acknowledge_ct_unwired_switch(EnergyRing& ring) noexcept {
        bool cleared_ring = false;
        for (size_t i = 0; i < CHECKUP_COMPLETED_BUCKETS; ++i) {
            if (ring.buf[i].pel_kind == static_cast<uint8_t>(EnergyPelKind::X10aCt)) {
                ring.buf[i]  = EnergyBucket{};
                cleared_ring = true;
            }
        }
        reset_pending();
        ct_switch_reset_pending = false;
        return cleared_ring;
    }

    // Retire X10aInv (and ENERGY_F_CT_UNWIRED-flagged) ring buckets when previously unwired CT
    // clamps are confirmed wired again so mixed electrical scopes never blend in one 24 h window.
    // Returns true if any completed ring bucket was cleared.
    bool acknowledge_ct_rewired_switch(EnergyRing& ring) noexcept {
        bool cleared_ring = false;
        for (size_t i = 0; i < CHECKUP_COMPLETED_BUCKETS; ++i) {
            if (ring.buf[i].pel_kind == static_cast<uint8_t>(EnergyPelKind::X10aInv) ||
                (ring.buf[i].flags & ENERGY_F_CT_UNWIRED) != 0) {
                ring.buf[i]  = EnergyBucket{};
                cleared_ring = true;
            }
        }
        reset_pending();
        ct_rewired_reset_pending = false;
        return cleared_ring;
    }

    int64_t live_span_us() const noexcept {
        return (first_sample_us >= 0 && latest_sample_us >= first_sample_us)
                   ? latest_sample_us - first_sample_us
                   : 0;
    }
};

enum class EnergyIuMode : uint8_t {
    Unknown            = 0,
    HeatingOrDhwOrStop = 1,
    CoolingOnly        = 2,
    CoolingDhw         = 3,
};

constexpr EnergyIuMode energy_parse_iu_mode(const char* text) noexcept {
    if (checkup_text_equal(text, "Heating") || checkup_text_equal(text, "DHW") ||
        checkup_text_equal(text, "Heating + DHW") || checkup_text_equal(text, "Stop"))
        return EnergyIuMode::HeatingOrDhwOrStop;
    if (checkup_text_equal(text, "Cooling")) return EnergyIuMode::CoolingOnly;
    if (checkup_text_equal(text, "Cooling + DHW")) return EnergyIuMode::CoolingDhw;
    return EnergyIuMode::Unknown;
}

struct EnergyStepInput {
    int64_t now_us                    = -1;
    double  modbus_power_w            = 0.0;
    int32_t flow_tenths               = 0;
    int32_t lwt_tenths                = 0;
    int32_t post_buh_tenths           = 0;
    int32_t rwt_tenths                = 0;
    int16_t ct_sum_tenths             = 0;
    int16_t inv_tenths                = 0;
    int16_t rps_tenths                = 0;
    int16_t outdoor_tenths            = 0;
    int16_t lift_air_tenths           = 0;
    int16_t lift_brine_r6t_tenths     = 0;
    int16_t lift_brine_inlet_tenths   = 0;
    uint8_t ct_valid_count            = 0;
    bool    source_ok                 = false;
    bool    modbus_power_known        = false;
    bool    inv_known                 = false;
    bool    rps_known                 = false;
    bool    rps_running               = false;
    bool    flow_known                = false;
    bool    lwt_known                 = false;
    bool    post_buh_known            = false;
    bool    rwt_known                 = false;
    bool    buh_known                 = false;
    bool    buh_on                    = false;
    bool    bsh_known                 = false;
    bool    bsh_on                    = false;
    bool    defrost_known             = false;
    bool    defrost_on                = false;
    bool    valve_dhw_known           = false;
    bool    valve_dhw_on              = false;
    bool    iu_cooling_only           = false;
    bool    iu_cooling_dhw            = false;
    bool    iu_heating_or_dhw_or_stop = false;
    bool    outdoor_known             = false;
    bool    lift_air_known            = false;
    bool    lift_air_conflict         = false;
    bool    lift_brine_r6t_known      = false;
    bool    lift_brine_r6t_conflict   = false;
    bool    lift_brine_inlet_known    = false;
    bool    lift_brine_inlet_conflict = false;

    void set_iu_mode(EnergyIuMode m) noexcept {
        iu_cooling_only           = (m == EnergyIuMode::CoolingOnly);
        iu_cooling_dhw            = (m == EnergyIuMode::CoolingDhw);
        iu_heating_or_dhw_or_stop = (m == EnergyIuMode::HeatingOrDhwOrStop);
    }

    void set_iu_mode(const char* text) noexcept { set_iu_mode(energy_parse_iu_mode(text)); }
};

inline int32_t wf_clamp_i32_add(int32_t base, int64_t delta) noexcept {
    const int64_t sum = static_cast<int64_t>(base) + delta;
    return static_cast<int32_t>(std::clamp<int64_t>(sum, INT32_MIN, INT32_MAX));
}

inline uint32_t wf_clamp_u32_add(uint32_t base, uint64_t delta) noexcept {
    if (delta >= UINT32_MAX || base > UINT32_MAX - delta) return UINT32_MAX;
    return static_cast<uint32_t>(base + delta);
}

inline int16_t wf_round_kj_i16(int64_t ws) noexcept {
    const int64_t kj = (ws >= 0) ? ((ws + 500LL) / 1000LL) : ((ws - 500LL) / 1000LL);
    return static_cast<int16_t>(std::clamp<int64_t>(kj, INT16_MIN, INT16_MAX));
}

inline uint16_t wf_round_kj_u16(uint64_t ws) noexcept {
    const uint64_t kj = (ws > UINT64_MAX - 500ULL) ? (ws / 1000ULL) : ((ws + 500ULL) / 1000ULL);
    return static_cast<uint16_t>(kj > UINT16_MAX ? UINT16_MAX : kj);
}

inline uint16_t wf_round_mws_kj_u16(uint64_t mws) noexcept {
    const uint64_t kj =
        (mws > UINT64_MAX - 500000ULL) ? (mws / 1000000ULL) : ((mws + 500000ULL) / 1000000ULL);
    return static_cast<uint16_t>(kj > UINT16_MAX ? UINT16_MAX : kj);
}

namespace detail {

[[gnu::noinline]] inline double wf_i64_to_kwh(int64_t ws) noexcept {
    return static_cast<double>(ws) / 3600000.0;
}

[[gnu::noinline]] inline double wf_u64_to_kwh(uint64_t ws) noexcept {
    return static_cast<double>(ws) / 3600000.0;
}

[[gnu::noinline]] inline void wf_add_carnot_mws(uint64_t& acc_mws, uint64_t q_ws, int64_t num_centi,
                                                int64_t den_centi) noexcept {
    const uint64_t unum      = static_cast<uint64_t>(num_centi);
    const uint64_t uden      = static_cast<uint64_t>(den_centi);
    uint64_t       delta_mws = 0;
    if (q_ws <= (UINT64_MAX - uden / 2ULL) / (1000ULL * unum)) {
        delta_mws = (q_ws * 1000ULL * unum + uden / 2ULL) / uden;
    } else {
        const double d = (static_cast<double>(q_ws) * 1000.0 * static_cast<double>(unum)) /
                         static_cast<double>(uden);
        delta_mws = (std::isfinite(d) && d > 0.0)
                        ? (d >= static_cast<double>(UINT64_MAX) ? UINT64_MAX
                                                                : static_cast<uint64_t>(d + 0.5))
                        : 0ULL;
    }
    acc_mws = (acc_mws > UINT64_MAX - delta_mws) ? UINT64_MAX : acc_mws + delta_mws;
}

} // namespace detail

inline void working_figure_step(EnergyAccumulator& acc, const EnergyCoverage& cov,
                                const EnergyStepInput& in, EnergyRing* ring = nullptr) noexcept {
    // 1. Source liveness & continuity gate: never bridge across gaps > CHECKUP_MAX_GAP_S or jumps.
    if (!in.source_ok || in.now_us < 0) {
        acc.reset_continuity();
        return;
    }
    if (acc.last_us >= 0 && in.now_us < acc.last_us) {
        acc.reset_continuity();
        acc.last_us = in.now_us;
        return;
    }
    if (acc.first_sample_us < 0) acc.first_sample_us = in.now_us;
    if (acc.latest_sample_us < 0 || in.now_us >= acc.latest_sample_us)
        acc.latest_sample_us = in.now_us;

    uint32_t dt         = 0;
    bool     continuous = false;
    if (acc.last_us >= 0) {
        const int64_t gap_us = in.now_us - acc.last_us;
        if (gap_us <= static_cast<int64_t>(CHECKUP_MAX_GAP_S) * 1000000LL) {
            dt         = static_cast<uint32_t>(in.now_us / 1000000 - acc.last_us / 1000000);
            continuous = true;
        }
    }

    const uint32_t current_bucket = checkup_bucket(in.now_us);
    if (ring != nullptr) {
        if (!acc.have_bucket) {
            acc.bucket      = current_bucket;
            acc.have_bucket = true;
        } else if (current_bucket != acc.bucket) {
            const uint32_t skipped = checkup_skipped(acc.bucket, current_bucket);
            ring->commit(acc.pending, skipped);
            acc.reset_pending(current_bucket, -1);
            if (continuous) dt = 0;
        }
    }
    acc.last_us = in.now_us;
    if (!continuous) acc.ct_candidate_since_us = -1;

    double        pel_w               = 0.0;
    EnergyPelKind pel_kind            = EnergyPelKind::None;
    bool          is_compressor_only  = false;
    bool          selected_lwt_known  = false;
    int32_t       selected_lwt_tenths = 0;

    // 2. Explicit IU_MODE filtering (never reject "DHW" or "Stop").
    if (in.iu_cooling_only) {
        acc.ct_candidate_since_us      = -1;
        acc.pending.cooling_excluded_s = checkup_add_u16(acc.pending.cooling_excluded_s, dt);
        return;
    }
    if (in.iu_cooling_dhw) {
        if (!in.valve_dhw_known) {
            acc.ct_candidate_since_us = -1;
            goto unpairable;
        }
        if (!in.valve_dhw_on) {
            acc.ct_candidate_since_us      = -1;
            acc.pending.cooling_excluded_s = checkup_add_u16(acc.pending.cooling_excluded_s, dt);
            return;
        }
    } else if (cov.has_iu_mode && !in.iu_heating_or_dhw_or_stop) {
        acc.ct_candidate_since_us = -1;
        goto unpairable;
    }

    // The first qualifying reading starts the clock. The preceding interval may have the
    // opposite sign, and whole-second integration would round a fractional start down.
    if (!cov.is_modbus && cov.ct_rows > 0) {
        const bool rewiring = acc.ct_state == CtWireState::Unwired;
        const bool qualifies =
            in.ct_valid_count >= cov.ct_rows &&
            (rewiring ? in.ct_sum_tenths > 0
                      : in.ct_sum_tenths == 0 && in.rps_known &&
                            in.rps_tenths > WORKING_FIGURE_CT_UNWIRED_RPS_TENTHS);
        const uint32_t confirm_s =
            rewiring ? WORKING_FIGURE_CT_REWIRED_CONFIRM_S : WORKING_FIGURE_CT_UNWIRED_CONFIRM_S;
        if (!qualifies) {
            acc.ct_candidate_since_us = -1;
        } else if (acc.ct_candidate_since_us < 0) {
            acc.ct_candidate_since_us = in.now_us;
        } else if (in.now_us - acc.ct_candidate_since_us >= confirm_s * 1000000LL) {
            acc.ct_candidate_since_us = -1;
            if (rewiring) {
                acc.ct_state                 = CtWireState::Wired;
                acc.ct_switch_reset_pending  = false;
                acc.ct_rewired_reset_pending = true;
                acc.reset_pending();
            } else {
                acc.ct_state = CtWireState::Unwired;
                acc.pending.flags |= ENERGY_F_CT_UNWIRED;
                if (cov.has_inv && cov.has_rps) acc.ct_switch_reset_pending = true;
            }
            goto unpairable;
        }
    }
    if (!continuous) return;

    // 3. Electrical source selection & strict no-fallback.
    if (cov.is_modbus) {
        if (!cov.has_modbus_power) return;
        if (!in.modbus_power_known || !std::isfinite(in.modbus_power_w) ||
            in.modbus_power_w < 0.0 || in.modbus_power_w > WORKING_FIGURE_MODBUS_POWER_MAX_W) {
            acc.pending.unpairable_s = checkup_add_u16(acc.pending.unpairable_s, dt);
            return;
        }
        pel_w    = in.modbus_power_w;
        pel_kind = EnergyPelKind::Modbus;
    } else if (cov.ct_rows > 0 && acc.ct_state != CtWireState::Unwired) {
        if (in.ct_valid_count < cov.ct_rows || in.ct_sum_tenths < 0) goto unpairable;
        if (in.ct_sum_tenths > 0) acc.ct_state = CtWireState::Wired;
        pel_w    = static_cast<double>(in.ct_sum_tenths) * 23.0;
        pel_kind = EnergyPelKind::X10aCt;
    } else if (cov.has_inv && cov.has_rps) {
        if (!in.rps_known) goto unpairable;
        if (!in.rps_running) {
            // Standstill honesty: inverter primary current cannot measure standby/pump/control/
            // heater power when the compressor is stopped. Never credit 0 W into
            // observed_s/elec_ws.
            acc.pending.pel_kind       = static_cast<uint8_t>(EnergyPelKind::X10aInv);
            acc.pending.idle_unknown_s = checkup_add_u16(acc.pending.idle_unknown_s, dt);
            if ((in.buh_known && in.buh_on) || (in.bsh_known && in.bsh_on))
                acc.pending.flags |= ENERGY_F_LIMITED_BUH;
            return;
        }
        if (!in.inv_known || in.inv_tenths < 0) goto unpairable;
        pel_w    = static_cast<double>(in.inv_tenths) * 23.0;
        pel_kind = EnergyPelKind::X10aInv;
    } else {
        return;
    }

    // 4. System boundary & BSH/BUH pairing.
    is_compressor_only = (pel_kind == EnergyPelKind::X10aInv);

    if (cov.is_modbus || !is_compressor_only) {
        if ((cov.has_bsh && !in.bsh_known) || (in.bsh_known && in.bsh_on)) {
            acc.pending.bsh_excluded_s = checkup_add_u16(acc.pending.bsh_excluded_s, dt);
            return;
        }
    }
    if (cov.is_modbus) {
        if (!in.lwt_known) goto unpairable;
        selected_lwt_known  = true;
        selected_lwt_tenths = in.lwt_tenths;
    } else if (!is_compressor_only) {
        if (cov.has_post_buh && in.post_buh_known) {
            selected_lwt_known  = true;
            selected_lwt_tenths = in.post_buh_tenths;
        } else if (!cov.has_post_buh && in.buh_known && !in.buh_on) {
            selected_lwt_known  = in.lwt_known;
            selected_lwt_tenths = in.lwt_tenths;
        } else {
            if ((in.buh_known && in.buh_on) || (cov.has_buh() && !in.buh_known))
                acc.pending.flags |= ENERGY_F_UNPAIRED_BUH;
            goto unpairable;
        }
    } else {
        selected_lwt_known  = in.lwt_known;
        selected_lwt_tenths = in.lwt_tenths;
    }

    // 5. Thermal standstill gate & signed dT (captures defrost withdrawal & valve transients).
    if (!in.flow_known || !in.rwt_known || !selected_lwt_known) goto unpairable;

    // When an X10A profile lacks an RPS witness (e.g., 17 X10A tables with CT metering), pump-only
    // standby can draw ~10-80 W; require >= 150 W (above pump/PCB draw) or active BUH to treat
    // flow as active thermal generation instead of standby drift. Modbus always requires RPS.
    {
        // On HomeHub Modbus, an active-flow rise > 1.5 K across the backup heater (Input 41 -
        // Input 40) always flags limited electrical/thermal scope — including BUH-only heating with
        // the compressor stopped, which must stay unpairable rather than inflating standstill
        // power.
        const bool modbus_buh_rise =
            cov.is_modbus && in.flow_tenths > 5 && in.post_buh_known &&
            (in.post_buh_tenths - in.lwt_tenths) > WORKING_FIGURE_MODBUS_BUH_DELTA_TENTHS;
        if (modbus_buh_rise) acc.pending.flags |= ENERGY_F_LIMITED_BUH;

        // Profiles with a compressor witness (HomeHub Modbus and RPS-capable X10A tables) must
        // treat a missing compressor reading as unpairable instead of misbooking electricity into
        // standstill.
        if ((cov.is_modbus || cov.has_rps) && !in.rps_known) goto unpairable;

        const bool compressor_running = in.rps_known && in.rps_running;
        if (modbus_buh_rise && !compressor_running) goto unpairable;
        const bool buh_active = !is_compressor_only && in.buh_known && in.buh_on;
        const bool heat_active =
            cov.is_modbus ? compressor_running
                          : ((cov.has_rps ? compressor_running
                                          : (in.rps_known ? in.rps_running : (pel_w >= 150.0))) ||
                             buh_active);
        const bool route_unknown  = cov.has_defrost && !in.defrost_known;
        const bool defrost_active = cov.has_defrost && in.defrost_on && !route_unknown;
        const bool is_standstill =
            !defrost_active && !compressor_running && !buh_active && !heat_active;
        if (!route_unknown && !defrost_active && !is_standstill && cov.has_valve_dhw &&
            !in.valve_dhw_known)
            goto unpairable;

        // 6. Accumulate energy, routes, auxiliary runtime, outdoor context & Stage B lift/Carnot.
        acc.pending.pel_kind   = static_cast<uint8_t>(pel_kind);
        acc.pending.observed_s = checkup_add_u16(acc.pending.observed_s, dt);
        acc.open_has_subhour   = true;

        if (is_compressor_only && ((in.buh_known && in.buh_on) || (in.bsh_known && in.bsh_on)))
            acc.pending.flags |= ENERGY_F_LIMITED_BUH;

        int64_t delta_ws = 0;
        if (heat_active && in.flow_tenths > 5 && dt > 0) {
            const int64_t dt_tenths =
                static_cast<int64_t>(selected_lwt_tenths) - static_cast<int64_t>(in.rwt_tenths);
            const int64_t abs_dt = dt_tenths < 0 ? -dt_tenths : dt_tenths;
            const int64_t flow_k =
                static_cast<int64_t>(in.flow_tenths) * 4186LL * static_cast<int64_t>(dt);
            // Guard against signed int64 overflow on malformed/extreme synthetic test inputs.
            if (abs_dt > 0) {
                if (flow_k > (INT64_MAX - 3000LL) / abs_dt) {
                    delta_ws = dt_tenths > 0 ? INT32_MAX : INT32_MIN;
                } else {
                    const int64_t num = flow_k * dt_tenths;
                    delta_ws = (num >= 0) ? ((num + 3000LL) / 6000LL) : ((num - 3000LL) / 6000LL);
                }
            }
            acc.pending.heat_ws = wf_clamp_i32_add(acc.pending.heat_ws, delta_ws);
        }

        uint64_t     elec_delta_u64 = 0;
        const double elec_delta_d   = pel_w * static_cast<double>(dt);
        if (std::isfinite(elec_delta_d) && elec_delta_d >= 0.0) {
            if (elec_delta_d >= static_cast<double>(UINT32_MAX)) {
                elec_delta_u64      = UINT32_MAX;
                acc.pending.elec_ws = UINT32_MAX;
            } else {
                elec_delta_u64 = static_cast<uint64_t>(elec_delta_d + 0.5);
                if (elec_delta_u64 > 0)
                    acc.pending.elec_ws = wf_clamp_u32_add(acc.pending.elec_ws, elec_delta_u64);
            }
        }

        if (route_unknown) {
            if (is_standstill)
                acc.pending.idle_unknown_s = checkup_add_u16(acc.pending.idle_unknown_s, dt);
            acc.pending.unclassified_s = checkup_add_u16(acc.pending.unclassified_s, dt);
            acc.pending.unclassified_heat_ws =
                wf_clamp_i32_add(acc.pending.unclassified_heat_ws, delta_ws);
            acc.pending.unclassified_elec_ws =
                wf_clamp_u32_add(acc.pending.unclassified_elec_ws, elec_delta_u64);
        } else if (defrost_active) {
            acc.pending.defrost_s = checkup_add_u16(acc.pending.defrost_s, dt);
            acc.open_defrost_heat_ws += delta_ws;
            acc.open_defrost_elec_ws += elec_delta_u64;
            acc.pending.defrost_heat_kj = wf_round_kj_i16(acc.open_defrost_heat_ws);
            acc.pending.defrost_elec_kj = wf_round_kj_u16(acc.open_defrost_elec_ws);
        } else if (is_standstill) {
            acc.pending.idle_s = checkup_add_u16(acc.pending.idle_s, dt);
            acc.open_idle_elec_ws += elec_delta_u64;
            acc.pending.idle_elec_kj = wf_round_kj_u16(acc.open_idle_elec_ws);
        } else if (in.valve_dhw_known && in.valve_dhw_on) {
            acc.pending.dhw_s       = checkup_add_u16(acc.pending.dhw_s, dt);
            acc.pending.dhw_heat_ws = wf_clamp_i32_add(acc.pending.dhw_heat_ws, delta_ws);
            acc.pending.dhw_elec_ws = wf_clamp_u32_add(acc.pending.dhw_elec_ws, elec_delta_u64);
        }

        if (!cov.is_modbus && in.buh_known && in.buh_on)
            acc.pending.buh_s = checkup_add_u16(acc.pending.buh_s, dt);

        if (dt > 0 && in.rps_known && in.rps_running && in.outdoor_known &&
            in.outdoor_tenths >= -3276 && in.outdoor_tenths <= 3276 &&
            acc.pending.outdoor_samples < UINT16_MAX) {
            const int16_t ot = static_cast<int16_t>(in.outdoor_tenths);
            acc.pending.outdoor_sum_tenths += in.outdoor_tenths;
            acc.pending.outdoor_samples++;
            if (acc.pending.outdoor_samples == 1 || ot < acc.pending.outdoor_min_tenths)
                acc.pending.outdoor_min_tenths = ot;
        }

        // Stage B: Temperature-Lift Proxy & Dual Carnot Comparison Index on admitted heating/DHW
        // running intervals with positive thermal production (dQ > 0) and fresh model-family
        // source.
        const LiftSourceKind lift_kind = energy_lift_source(cov);
        if (lift_kind != LiftSourceKind::None && heat_active && !route_unknown && !defrost_active &&
            delta_ws > 0 && dt > 0) {
            const bool    use_air    = (lift_kind == LiftSourceKind::Air);
            const bool    use_r6t    = !use_air && cov.has_brine_leaving_r6t;
            const bool    use_inlet  = !use_air && !use_r6t && cov.has_brine_inlet_21_6;
            const bool    src_ok     = use_air ? (!in.lift_air_conflict && in.lift_air_known)
                                       : use_r6t ? (!in.lift_brine_r6t_conflict && in.lift_brine_r6t_known)
                                       : use_inlet
                                           ? (!in.lift_brine_inlet_conflict && in.lift_brine_inlet_known)
                                           : false;
            const int32_t src_tenths = use_air   ? in.lift_air_tenths
                                       : use_r6t ? in.lift_brine_r6t_tenths
                                                 : in.lift_brine_inlet_tenths;
            if (src_ok) {
                const int64_t lwt_k_centi =
                    static_cast<int64_t>(selected_lwt_tenths) * 10LL + 27315LL;
                const int64_t src_k_centi    = static_cast<int64_t>(src_tenths) * 10LL + 27315LL;
                const int64_t sink_off_centi = 200LL; // +2.0 K
                const int64_t src_off_centi =
                    (lift_kind == LiftSourceKind::Brine) ? -300LL : -500LL; // -3.0 K / -5.0 K
                const int64_t lwt_hx_centi = lwt_k_centi + sink_off_centi;
                const int64_t src_hx_centi = src_k_centi + src_off_centi;
                if (lwt_k_centi > 20000LL && src_k_centi > 20000LL && lwt_k_centi > src_k_centi &&
                    lwt_hx_centi > src_hx_centi) {
                    acc.pending.lift_source_kind = static_cast<uint8_t>(lift_kind);
                    acc.pending.lift_s           = checkup_add_u16(acc.pending.lift_s, dt);
                    const int64_t lift_tenths    = static_cast<int64_t>(selected_lwt_tenths) -
                                                static_cast<int64_t>(src_tenths);
                    acc.open_lift_tenths_s += lift_tenths * static_cast<int64_t>(dt);
                    acc.pending.lift_tenths_s = static_cast<int32_t>(
                        std::clamp<int64_t>(acc.open_lift_tenths_s, INT32_MIN, INT32_MAX));

                    const uint64_t dq_ws    = static_cast<uint64_t>(delta_ws);
                    acc.open_carnot_heat_ws = (acc.open_carnot_heat_ws > UINT64_MAX - dq_ws)
                                                  ? UINT64_MAX
                                                  : acc.open_carnot_heat_ws + dq_ws;
                    detail::wf_add_carnot_mws(acc.open_carnot_raw_work_mws, dq_ws,
                                              lwt_k_centi - src_k_centi, lwt_k_centi);
                    detail::wf_add_carnot_mws(acc.open_carnot_hx_work_mws, dq_ws,
                                              lwt_hx_centi - src_hx_centi, lwt_hx_centi);
                    acc.pending.carnot_heat_kj = wf_round_kj_u16(acc.open_carnot_heat_ws);
                    acc.pending.carnot_raw_work_kj =
                        wf_round_mws_kj_u16(acc.open_carnot_raw_work_mws);
                    acc.pending.carnot_hx_work_kj =
                        wf_round_mws_kj_u16(acc.open_carnot_hx_work_mws);
                }
            }
        }
    }
    return;
unpairable:
    acc.pending.unpairable_s = checkup_add_u16(acc.pending.unpairable_s, dt);
}

struct WorkingFigureTariffs {
    uint32_t elec_price_tenth_mill = 0; // 1e-4 currency/kWh; 0 = unconfigured
    uint32_t gas_price_tenth_mill  = 0; // 1e-4 currency/kWh; 0 = unconfigured
    char     currency[4]           = "EUR";
};

enum class WorkingFigureState : uint8_t {
    Unsupported   = 0,
    Collecting    = 1,
    Standby       = 2,
    Partial       = 3,
    Limited       = 4,
    Cheaper       = 5,
    Similar       = 6,
    MoreExpensive = 7,
    Measured      = 8,
};

inline constexpr const char* working_figure_state_name(WorkingFigureState s) noexcept {
    switch (s) {
    case WorkingFigureState::Unsupported:
        return "unsupported";
    case WorkingFigureState::Collecting:
        return "collecting";
    case WorkingFigureState::Standby:
        return "standby";
    case WorkingFigureState::Partial:
        return "partial";
    case WorkingFigureState::Limited:
        return "limited";
    case WorkingFigureState::Cheaper:
        return "cheaper";
    case WorkingFigureState::Similar:
        return "similar";
    case WorkingFigureState::MoreExpensive:
        return "more_expensive";
    case WorkingFigureState::Measured:
        return "measured";
    }
    return "unsupported";
}

// `cost_delta` and `cost_delta_pct` use heat-pump minus gas-baseline (`cost_wp - cost_gas`), so
// negative values mean the heat pump cost less than gas and positive values mean more expensive.
struct WorkingFigureReport {
    bool               supported             = false;
    bool               tariffs_configured    = false;
    bool               full_window           = false;
    bool               source_fresh          = false;
    bool               is_estimate           = true;
    bool               is_compressor_only    = false;
    WorkingFigureState state                 = WorkingFigureState::Unsupported;
    EnergyPelKind      pel_kind              = EnergyPelKind::None;
    uint32_t           span_s                = 0;
    uint32_t           observed_s            = 0;
    uint32_t           unpairable_s          = 0;
    uint32_t           defrost_s             = 0;
    uint32_t           buh_s                 = 0;
    uint32_t           bsh_excluded_s        = 0;
    uint32_t           cooling_excluded_s    = 0;
    uint8_t            coverage_pct          = 0;
    uint8_t            neutral_band_pct      = WORKING_FIGURE_NEUTRAL_BAND_PCT;
    uint8_t            gas_efficiency_pct    = GAS_EFFICIENCY_PCT;
    uint32_t           elec_price_tenth_mill = 0;
    uint32_t           gas_price_tenth_mill  = 0;
    char               currency[4]           = "EUR";
    double             heat_kwh              = 0.0;
    double             elec_kwh              = 0.0;
    double             gas_equiv_kwh         = 0.0;
    double             az                    = 0.0;
    double             break_even_az         = 0.0;
    double             cost_wp               = 0.0;
    double             cost_gas              = 0.0;
    double             cost_delta            = 0.0;
    double             cost_delta_pct        = 0.0;
    bool               has_outdoor           = false;
    double             outdoor_mean_c        = 0.0;
    double             outdoor_min_c         = 0.0;
    uint8_t            flags                 = 0;
    // Stage A: Route Split & Standstill Honesty
    uint32_t space_s          = 0;
    double   space_heat_kwh   = 0.0;
    double   space_elec_kwh   = 0.0;
    bool     has_space_az     = false;
    double   space_az         = 0.0;
    uint32_t dhw_s            = 0;
    double   dhw_heat_kwh     = 0.0;
    double   dhw_elec_kwh     = 0.0;
    bool     has_dhw_az       = false;
    double   dhw_az           = 0.0;
    double   defrost_heat_kwh = 0.0;
    double   defrost_elec_kwh = 0.0;
    uint32_t idle_s           = 0;
    uint32_t idle_unknown_s   = 0;
    bool     idle_elec_known  = false;
    double   idle_elec_kwh    = 0.0;
    // Stage B: Temperature-Lift Proxy & Dual Carnot Comparison Index
    LiftSourceKind lift_source          = LiftSourceKind::None;
    uint32_t       lift_observed_s      = 0;
    uint8_t        lift_coverage_pct    = 0;
    bool           has_lift_mean        = false;
    double         lift_mean_k          = 0.0;
    bool           has_carnot           = false;
    double         sink_hx_offset_k     = 0.0;
    double         source_hx_offset_k   = 0.0;
    double         carnot_cop_raw       = 0.0;
    double         carnot_cop_hx        = 0.0;
    double         carnot_ratio_raw_pct = 0.0;
    double         carnot_ratio_hx_pct  = 0.0;
};

inline uint32_t energy_span_s(const EnergyAccumulator& acc, int64_t carried_span_us,
                              int64_t now_us) noexcept {
    int64_t live_us = acc.live_span_us();
    if (acc.first_sample_us >= 0 && now_us >= acc.first_sample_us &&
        now_us - acc.first_sample_us > live_us)
        live_us = now_us - acc.first_sample_us;
    const int64_t total_s = (live_us + std::max<int64_t>(0, carried_span_us)) / 1000000LL;
    return static_cast<uint32_t>(
        std::min<int64_t>(CHECKUP_WINDOW_S, std::max<int64_t>(0, total_s)));
}

inline bool energy_bucket_non_empty(const EnergyBucket& b) noexcept {
    return b.observed_s > 0 || b.heat_ws != 0 || b.elec_ws != 0 || b.unpairable_s > 0 ||
           b.bsh_excluded_s > 0 || b.cooling_excluded_s > 0 || b.idle_s > 0 ||
           b.idle_unknown_s > 0 || b.dhw_s > 0 || b.lift_s > 0;
}

inline bool energy_slot_expired(const int64_t* slot_expiry_us, size_t idx,
                                int64_t now_us) noexcept {
    if (!slot_expiry_us) return false;
    const int64_t exp = slot_expiry_us[idx];
    return exp < 0 || (exp > 0 && now_us >= 0 && now_us >= exp);
}

inline bool energy_ring_has_pel_kind(const EnergyRing& ring, EnergyPelKind kind,
                                     const int64_t* slot_expiry_us = nullptr,
                                     int64_t        now_us         = -1) noexcept {
    const size_t oldest = ring.count < CHECKUP_COMPLETED_BUCKETS ? 0 : ring.head;
    for (size_t i = 0; i < ring.count && i < CHECKUP_COMPLETED_BUCKETS; ++i) {
        const size_t idx = (oldest + i) % CHECKUP_COMPLETED_BUCKETS;
        if (energy_slot_expired(slot_expiry_us, idx, now_us)) continue;
        const EnergyBucket& b = ring.buf[idx];
        if (energy_bucket_non_empty(b) && b.pel_kind == static_cast<uint8_t>(kind)) return true;
    }
    return false;
}

inline bool energy_ring_implies_ct_unwired(const EnergyRing& ring, const EnergyCoverage& cov,
                                           const int64_t* slot_expiry_us = nullptr,
                                           int64_t        now_us         = -1) noexcept {
    if (cov.is_modbus || cov.ct_rows == 0 || !cov.has_inv || !cov.has_rps) return false;
    bool         saw_inv = false;
    const size_t oldest  = ring.count < CHECKUP_COMPLETED_BUCKETS ? 0 : ring.head;
    for (size_t i = 0; i < ring.count && i < CHECKUP_COMPLETED_BUCKETS; ++i) {
        const size_t idx = (oldest + i) % CHECKUP_COMPLETED_BUCKETS;
        if (energy_slot_expired(slot_expiry_us, idx, now_us)) continue;
        const EnergyBucket& b         = ring.buf[idx];
        const bool          non_empty = energy_bucket_non_empty(b);
        if (non_empty && b.pel_kind == static_cast<uint8_t>(EnergyPelKind::X10aCt)) return false;
        if ((non_empty && b.pel_kind == static_cast<uint8_t>(EnergyPelKind::X10aInv)) ||
            (b.flags & ENERGY_F_CT_UNWIRED) != 0) {
            saw_inv = true;
        }
    }
    return saw_inv;
}

inline WorkingFigureReport
working_figure_evaluate(const EnergyRing* ring, const EnergyAccumulator& acc,
                        const EnergyCoverage& cov, const WorkingFigureTariffs& tariffs,
                        bool source_fresh, uint32_t span_s, const int64_t* slot_expiry_us = nullptr,
                        int64_t now_us = -1) noexcept {
    WorkingFigureReport r;
    const bool          ct_unwired_dead =
        !cov.is_modbus && acc.ct_state == CtWireState::Unwired && !(cov.has_inv && cov.has_rps);
    r.supported    = cov.supported() && !ct_unwired_dead;
    r.source_fresh = source_fresh;
    r.span_s       = std::min<uint32_t>(span_s, CHECKUP_WINDOW_S);

    if (r.supported) {
        if (cov.is_modbus) {
            r.pel_kind = EnergyPelKind::Modbus;
        } else if (cov.ct_rows > 0 && acc.ct_state != CtWireState::Unwired) {
            r.pel_kind = EnergyPelKind::X10aCt;
        } else if (cov.has_inv && cov.has_rps) {
            r.pel_kind = EnergyPelKind::X10aInv;
        }
    }
    r.is_estimate        = true;
    r.is_compressor_only = (r.pel_kind == EnergyPelKind::X10aInv);

    const LiftSourceKind expected_lift_kind = energy_lift_source(cov);

    int64_t  heat_ws_sum         = 0;
    uint64_t elec_ws_sum         = 0;
    int64_t  dhw_heat_ws_sum     = 0;
    uint64_t dhw_elec_ws_sum     = 0;
    int64_t  defrost_heat_ws_sum = 0;
    uint64_t defrost_elec_ws_sum = 0;
    uint64_t idle_elec_ws_sum    = 0;
    int64_t  space_heat_ws_sum   = 0;
    uint64_t space_elec_ws_sum   = 0;
    int64_t  outdoor_sum         = 0;
    uint32_t outdoor_samples     = 0;
    int16_t  outdoor_min         = INT16_MAX;
    int64_t  lift_tenths_s_sum   = 0;
    uint64_t carnot_heat_mws     = 0;
    uint64_t carnot_raw_mws      = 0;
    uint64_t carnot_hx_mws       = 0;
    uint32_t inv_standstill_s    = 0;

    auto fold = [&](const EnergyBucket& b, bool is_open) {
        // Never mix completed/open buckets recorded under a different electrical measurement
        // source into the active report (e.g. restored X10aInv hours during an Unknown/Wired
        // X10aCt window after a delayed cold-start restore).
        if (b.pel_kind != static_cast<uint8_t>(EnergyPelKind::None) &&
            b.pel_kind != static_cast<uint8_t>(r.pel_kind))
            return;
        if (b.pel_kind == static_cast<uint8_t>(EnergyPelKind::None) &&
            r.pel_kind == EnergyPelKind::X10aCt && (b.flags & ENERGY_F_CT_UNWIRED) != 0)
            return;
        heat_ws_sum += static_cast<int64_t>(b.heat_ws);
        elec_ws_sum += static_cast<uint64_t>(b.elec_ws);
        r.observed_s += b.observed_s;
        r.unpairable_s += b.unpairable_s;
        r.defrost_s += b.defrost_s;
        r.idle_unknown_s += b.idle_unknown_s;
        inv_standstill_s += b.idle_unknown_s;
        r.buh_s += b.buh_s;
        r.bsh_excluded_s += b.bsh_excluded_s;
        r.cooling_excluded_s += b.cooling_excluded_s;
        r.flags = static_cast<uint8_t>(r.flags | b.flags);

        const int64_t  b_defrost_heat_ws = (is_open && acc.open_has_subhour)
                                               ? acc.open_defrost_heat_ws
                                               : static_cast<int64_t>(b.defrost_heat_kj) * 1000LL;
        const uint64_t b_defrost_elec_ws = (is_open && acc.open_has_subhour)
                                               ? acc.open_defrost_elec_ws
                                               : static_cast<uint64_t>(b.defrost_elec_kj) * 1000ULL;
        const uint64_t b_idle_elec_ws    = (is_open && acc.open_has_subhour)
                                               ? acc.open_idle_elec_ws
                                               : static_cast<uint64_t>(b.idle_elec_kj) * 1000ULL;

        if (b.outdoor_samples > 0) {
            outdoor_sum += static_cast<int64_t>(b.outdoor_sum_tenths);
            outdoor_samples += b.outdoor_samples;
            if (outdoor_min == INT16_MAX || b.outdoor_min_tenths < outdoor_min)
                outdoor_min = b.outdoor_min_tenths;
        }

        defrost_heat_ws_sum += b_defrost_heat_ws;
        defrost_elec_ws_sum += b_defrost_elec_ws;
        // A layout-9 X10A record cannot prove that the profile's dedicated defrost bit was
        // actually readable for heating, DHW, standby or lift. Explicit defrost remains valid.
        if (b.legacy_x10a_routes && cov.has_defrost) {
            r.idle_unknown_s += b.idle_s;
            return;
        }

        r.dhw_s += b.dhw_s;
        r.idle_s += b.idle_s;
        const uint32_t b_other_s = static_cast<uint32_t>(b.dhw_s) +
                                   static_cast<uint32_t>(b.defrost_s) +
                                   static_cast<uint32_t>(b.idle_s) + b.unclassified_s;
        const uint32_t b_space_s = b.observed_s > b_other_s ? (b.observed_s - b_other_s) : 0u;
        r.space_s += b_space_s;

        dhw_heat_ws_sum += static_cast<int64_t>(b.dhw_heat_ws);
        dhw_elec_ws_sum += static_cast<uint64_t>(b.dhw_elec_ws);
        idle_elec_ws_sum += b_idle_elec_ws;

        if (b_space_s > 0) {
            const int64_t b_space_heat_ws = static_cast<int64_t>(b.heat_ws) -
                                            static_cast<int64_t>(b.dhw_heat_ws) -
                                            b_defrost_heat_ws - b.unclassified_heat_ws;
            space_heat_ws_sum += b_space_heat_ws;
            const uint64_t non_space_elec_ws = static_cast<uint64_t>(b.dhw_elec_ws) +
                                               b_defrost_elec_ws + b_idle_elec_ws +
                                               b.unclassified_elec_ws;
            if (static_cast<uint64_t>(b.elec_ws) > non_space_elec_ws)
                space_elec_ws_sum += static_cast<uint64_t>(b.elec_ws) - non_space_elec_ws;
        }

        if (expected_lift_kind != LiftSourceKind::None &&
            b.lift_source_kind == static_cast<uint8_t>(expected_lift_kind) && b.lift_s > 0) {
            r.lift_observed_s += b.lift_s;
            lift_tenths_s_sum += (is_open && acc.open_has_subhour)
                                     ? acc.open_lift_tenths_s
                                     : static_cast<int64_t>(b.lift_tenths_s);
            if (is_open && acc.open_has_subhour) {
                carnot_heat_mws += acc.open_carnot_heat_ws * 1000ULL;
                carnot_raw_mws += acc.open_carnot_raw_work_mws;
                carnot_hx_mws += acc.open_carnot_hx_work_mws;
            } else {
                carnot_heat_mws += static_cast<uint64_t>(b.carnot_heat_kj) * 1000000ULL;
                carnot_raw_mws += static_cast<uint64_t>(b.carnot_raw_work_kj) * 1000000ULL;
                carnot_hx_mws += static_cast<uint64_t>(b.carnot_hx_work_kj) * 1000000ULL;
            }
        }
    };

    if (ring) {
        const size_t oldest = ring->count < CHECKUP_COMPLETED_BUCKETS ? 0 : ring->head;
        for (size_t i = 0; i < ring->count && i < CHECKUP_COMPLETED_BUCKETS; ++i) {
            const size_t idx = (oldest + i) % CHECKUP_COMPLETED_BUCKETS;
            if (slot_expiry_us) {
                const int64_t exp = slot_expiry_us[idx];
                if (exp < 0 || (exp > 0 && now_us >= 0 && now_us >= exp)) continue;
            }
            fold(ring->buf[idx], false);
        }
    }
    fold(acc.pending, true);
    if (acc.ct_state == CtWireState::Unwired) r.flags |= ENERGY_F_CT_UNWIRED;

    // On X10aInv, compressor-off standstill is witnessed (rps_known && !rps_running) and stored
    // exclusively in b.idle_unknown_s so 0 W is never credited into observed_s / elec_ws. Include
    // those disjoint witnessed standstill seconds in 24 h window coverage so inverter-only systems
    // with normal cycling can complete a 24 h window and pure standstill reaches Standby.
    const uint32_t window_observed_s =
        (r.pel_kind == EnergyPelKind::X10aInv) ? (r.observed_s + inv_standstill_s) : r.observed_s;
    r.coverage_pct = static_cast<uint8_t>(
        std::min<uint64_t>(100ULL, (static_cast<uint64_t>(window_observed_s) * 100ULL) /
                                       static_cast<uint64_t>(CHECKUP_WINDOW_S)));
    r.full_window =
        (r.span_s >= CHECKUP_WINDOW_S && window_observed_s >= WORKING_FIGURE_FULL_OBSERVED_S);

    r.heat_kwh         = detail::wf_i64_to_kwh(heat_ws_sum);
    r.elec_kwh         = detail::wf_u64_to_kwh(elec_ws_sum);
    r.az               = (elec_ws_sum > 0 && heat_ws_sum > 0)
                             ? (static_cast<double>(heat_ws_sum) / static_cast<double>(elec_ws_sum))
                             : 0.0;
    r.space_heat_kwh   = detail::wf_i64_to_kwh(space_heat_ws_sum);
    r.space_elec_kwh   = detail::wf_u64_to_kwh(space_elec_ws_sum);
    r.dhw_heat_kwh     = detail::wf_i64_to_kwh(dhw_heat_ws_sum);
    r.dhw_elec_kwh     = detail::wf_u64_to_kwh(dhw_elec_ws_sum);
    r.defrost_heat_kwh = detail::wf_i64_to_kwh(defrost_heat_ws_sum);
    r.defrost_elec_kwh = detail::wf_u64_to_kwh(defrost_elec_ws_sum);
    r.idle_elec_known =
        r.supported &&
        (r.pel_kind == EnergyPelKind::X10aCt || r.pel_kind == EnergyPelKind::Modbus) &&
        r.idle_unknown_s == 0;
    r.idle_elec_kwh = r.idle_elec_known ? detail::wf_u64_to_kwh(idle_elec_ws_sum) : 0.0;

    if (outdoor_samples > 0) {
        r.has_outdoor = true;
        r.outdoor_mean_c =
            (static_cast<double>(outdoor_sum) / static_cast<double>(outdoor_samples)) * 0.1;
        r.outdoor_min_c = static_cast<double>(outdoor_min) * 0.1;
    }

    r.elec_price_tenth_mill = tariffs.elec_price_tenth_mill;
    r.gas_price_tenth_mill  = tariffs.gas_price_tenth_mill;
    r.gas_efficiency_pct    = GAS_EFFICIENCY_PCT;
    if (tariff_currency_valid(tariffs.currency)) {
        std::memcpy(r.currency, tariffs.currency, 3);
        r.currency[3] = '\0';
    } else {
        std::memcpy(r.currency, "EUR", 4);
    }

    r.tariffs_configured = (tariffs.elec_price_tenth_mill > 0 && tariffs.gas_price_tenth_mill > 0 &&
                            gas_comparison_config_valid(tariffs.elec_price_tenth_mill,
                                                        tariffs.gas_price_tenth_mill, r.currency));
    if (r.tariffs_configured) {
        const double elec_price        = static_cast<double>(tariffs.elec_price_tenth_mill) * 1e-4;
        const double gas_price         = static_cast<double>(tariffs.gas_price_tenth_mill) * 1e-4;
        const double gas_eff           = static_cast<double>(GAS_EFFICIENCY_PCT) / 100.0;
        const double positive_heat_kwh = r.heat_kwh > 0.0 ? r.heat_kwh : 0.0;
        r.break_even_az                = (elec_price * gas_eff) / gas_price;
        r.gas_equiv_kwh                = positive_heat_kwh / gas_eff;
        r.cost_wp                      = r.elec_kwh * elec_price;
        r.cost_gas                     = r.gas_equiv_kwh * gas_price;
        r.cost_delta                   = r.cost_wp - r.cost_gas;
        r.cost_delta_pct = (r.cost_gas > 0.0) ? (r.cost_delta / r.cost_gas) * 100.0 : 0.0;
    }

    const bool limited =
        (r.bsh_excluded_s > 0) || ((r.flags & (ENERGY_F_LIMITED_BUH | ENERGY_F_UNPAIRED_BUH)) != 0);
    if (!r.supported) {
        r.state = WorkingFigureState::Unsupported;
    } else if (window_observed_s < WORKING_FIGURE_MIN_OBSERVED_S) {
        r.state = WorkingFigureState::Collecting;
    } else if (heat_ws_sum < static_cast<int64_t>(WORKING_FIGURE_MIN_HEAT_WH) * 3600LL ||
               elec_ws_sum < static_cast<uint64_t>(WORKING_FIGURE_MIN_ELEC_WH) * 3600ULL) {
        r.state = WorkingFigureState::Standby;
    } else if (!r.full_window) {
        r.state = WorkingFigureState::Partial;
    } else if (limited) {
        r.state = WorkingFigureState::Limited;
    } else if (!r.tariffs_configured) {
        r.state = WorkingFigureState::Measured;
    } else {
        // Compare watt-seconds and tariff units directly so both exact boundaries stay
        // neutral. Reduce 88% × (100% ± 20%) to 88/125 and 132/125 before multiplying.
        constexpr unsigned low  = GAS_EFFICIENCY_PCT * (100 - WORKING_FIGURE_NEUTRAL_BAND_PCT);
        constexpr unsigned high = GAS_EFFICIENCY_PCT * (100 + WORKING_FIGURE_NEUTRAL_BAND_PCT);
        constexpr unsigned gcd  = std::gcd(10000u, std::gcd(low, high));
        static_assert(UINT64_MAX / CHECKUP_BUCKETS / UINT32_MAX / TARIFF_PRICE_MAX_TENTH_MILL >=
                      std::max(10000u, high) / gcd);
        const uint64_t gas  = uint64_t(heat_ws_sum) * r.gas_price_tenth_mill * (10000u / gcd);
        const uint64_t elec = elec_ws_sum * r.elec_price_tenth_mill;
        if (gas > elec * (high / gcd)) {
            r.state = WorkingFigureState::Cheaper;
        } else if (gas < elec * (low / gcd)) {
            r.state = WorkingFigureState::MoreExpensive;
        } else {
            r.state = WorkingFigureState::Similar;
        }
    }

    const bool have_metrics = r.supported && r.state != WorkingFigureState::Collecting &&
                              r.state != WorkingFigureState::Standby;
    if (have_metrics && r.space_s > 0 && space_elec_ws_sum > 0 && space_heat_ws_sum > 0) {
        r.has_space_az = true;
        r.space_az =
            static_cast<double>(space_heat_ws_sum) / static_cast<double>(space_elec_ws_sum);
    }
    if (have_metrics && r.dhw_s > 0 && dhw_elec_ws_sum > 0 && dhw_heat_ws_sum > 0) {
        r.has_dhw_az = true;
        r.dhw_az     = static_cast<double>(dhw_heat_ws_sum) / static_cast<double>(dhw_elec_ws_sum);
    }

    // Stage B evaluation
    if (r.supported && expected_lift_kind != LiftSourceKind::None && r.lift_observed_s > 0) {
        r.lift_source                = expected_lift_kind;
        r.sink_hx_offset_k           = WORKING_FIGURE_SINK_HX_OFFSET_K;
        r.source_hx_offset_k         = (expected_lift_kind == LiftSourceKind::Brine)
                                           ? WORKING_FIGURE_BRINE_SOURCE_HX_OFFSET_K
                                           : WORKING_FIGURE_AIR_SOURCE_HX_OFFSET_K;
        const uint32_t active_prod_s = r.space_s + r.dhw_s;
        if (active_prod_s > 0) {
            r.lift_coverage_pct = static_cast<uint8_t>(std::min<uint64_t>(
                100ULL,
                (static_cast<uint64_t>(r.lift_observed_s) * 100ULL + (active_prod_s / 2ULL)) /
                    static_cast<uint64_t>(active_prod_s)));
        }
        // 1 Wh = 3600 Ws = 3,600,000 mWs -> 1000 Wh = 3.6e9 mWs (1.0 kWh).
        const uint64_t min_carnot_mws =
            static_cast<uint64_t>(WORKING_FIGURE_MIN_HEAT_WH) * 3600000ULL;
        if (have_metrics && r.az > 0.0 && r.lift_observed_s >= WORKING_FIGURE_MIN_OBSERVED_S &&
            carnot_heat_mws >= min_carnot_mws && carnot_raw_mws > 0 && carnot_hx_mws > 0) {
            r.has_lift_mean = true;
            r.lift_mean_k =
                (static_cast<double>(lift_tenths_s_sum) / static_cast<double>(r.lift_observed_s)) *
                0.1;
            r.has_carnot = true;
            r.carnot_cop_raw =
                static_cast<double>(carnot_heat_mws) / static_cast<double>(carnot_raw_mws);
            r.carnot_cop_hx =
                static_cast<double>(carnot_heat_mws) / static_cast<double>(carnot_hx_mws);
            if (r.carnot_cop_raw > 0.0) r.carnot_ratio_raw_pct = (r.az / r.carnot_cop_raw) * 100.0;
            if (r.carnot_cop_hx > 0.0) r.carnot_ratio_hx_pct = (r.az / r.carnot_cop_hx) * 100.0;
        }
    }
    return r;
}

inline WorkingFigureReport
working_figure_evaluate(const EnergyRing& ring, const EnergyAccumulator& acc,
                        const EnergyCoverage& cov, const WorkingFigureTariffs& tariffs,
                        bool source_fresh, uint32_t span_s, const int64_t* slot_expiry_us = nullptr,
                        int64_t now_us = -1) noexcept {
    return working_figure_evaluate(&ring, acc, cov, tariffs, source_fresh, span_s, slot_expiry_us,
                                   now_us);
}

} // namespace daik::logic
