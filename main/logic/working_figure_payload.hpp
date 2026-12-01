#pragma once
// Shared OOM-safe JSON payload serializer for WorkingFigureReport (HTTP /status.working_figure and
// independent MQTT <base>/working_figure and <base>/modbus/working_figure). Pure, IDF-free.
#include "json_integer.hpp"
#include "json_output.hpp"
#include "working_figure.hpp"

#include <cmath>
#include <cstdio>
#include <string_view>

namespace daik::logic {

namespace detail {

[[gnu::noinline]] inline void wf_emit_raw(daik::detail::JsonOutput& j, const char* s) { j += s; }

[[gnu::noinline]] inline void wf_emit_u64(daik::detail::JsonOutput& j, const char* prefix,
                                          uint64_t value) {
    j += prefix;
    char   buf[24];
    size_t pos = sizeof(buf);
    do {
        buf[--pos] = static_cast<char>('0' + (value % 10ULL));
        value /= 10ULL;
    } while (value != 0ULL);
    j += std::string_view(buf + pos, sizeof(buf) - pos);
}

[[gnu::noinline]] inline void wf_emit_bool(daik::detail::JsonOutput& j, const char* prefix,
                                           bool value) {
    j += prefix;
    j += value ? "true" : "false";
}

[[gnu::noinline]] inline void wf_emit_quoted(daik::detail::JsonOutput& j, const char* prefix,
                                             std::string_view value) {
    j += prefix;
    j += "\"";
    for (char c : value) {
        if (c == '"' || c == '\\') j += "\\";
        j += std::string_view(&c, 1);
    }
    j += "\"";
}

[[gnu::noinline]] inline void wf_emit_g6(daik::detail::JsonOutput& j, const char* prefix,
                                         bool present, double value) {
    j += prefix;
    if (!present || !std::isfinite(value)) {
        j += "null";
        return;
    }
    char      buf[48];
    const int n = std::snprintf(buf, sizeof(buf), "%.6g", value);
    if (n > 0 && static_cast<size_t>(n) < sizeof(buf))
        j += std::string_view(buf, static_cast<size_t>(n));
    else
        j += "null";
}

[[gnu::noinline]] inline void wf_emit_route(daik::detail::JsonOutput& j, const char* hdr,
                                            uint32_t sec, bool sup, double heat, double elec,
                                            bool has_az, double az, bool emit_az) {
    j += hdr;
    wf_emit_u64(j, "\"s\":", sec);
    wf_emit_g6(j, ",\"heat_kwh\":", sup, heat);
    wf_emit_g6(j, ",\"elec_kwh\":", sup, elec);
    if (emit_az) wf_emit_g6(j, ",\"az\":", has_az, az);
}

} // namespace detail

[[gnu::noinline]] inline void append_working_figure_object_fields(daik::detail::JsonOutput&  j,
                                                                  const WorkingFigureReport& wf) {
    const bool have_metrics = wf.supported && wf.state != WorkingFigureState::Collecting &&
                              wf.state != WorkingFigureState::Standby;
    const bool have_tariffs = wf.tariffs_configured;
    const bool have_costs   = have_metrics && have_tariffs;
    const bool have_lift    = wf.lift_source != LiftSourceKind::None;

    enum Cond : uint8_t {
        CondAlways,
        CondSupported,
        CondHaveMetrics,
        CondHaveTariffs,
        CondHaveCosts,
        CondHasOutdoor,
        CondHaveLift,
        CondHasLiftMean,
        CondHasCarnot,
    };
    const bool conds[] = {
        true,           wf.supported, have_metrics,     have_tariffs,  have_costs,
        wf.has_outdoor, have_lift,    wf.has_lift_mean, wf.has_carnot,
    };

    struct WfBoolDesc {
        const char* prefix;
        bool WorkingFigureReport::*field;
    };
    static constexpr WfBoolDesc kBoolFields[] = {
        {",\"tariffs_configured\":", &WorkingFigureReport::tariffs_configured},
        {",\"full_window\":", &WorkingFigureReport::full_window},
        {",\"source_fresh\":", &WorkingFigureReport::source_fresh},
        {",\"is_estimate\":", &WorkingFigureReport::is_estimate},
        {",\"is_compressor_only\":", &WorkingFigureReport::is_compressor_only},
    };
    struct WfU32Desc {
        const char* prefix;
        uint32_t WorkingFigureReport::*field;
    };
    static constexpr WfU32Desc kU32Fields[] = {
        {",\"span_s\":", &WorkingFigureReport::span_s},
        {",\"observed_s\":", &WorkingFigureReport::observed_s},
        {",\"unpairable_s\":", &WorkingFigureReport::unpairable_s},
        {",\"defrost_s\":", &WorkingFigureReport::defrost_s},
        {",\"buh_s\":", &WorkingFigureReport::buh_s},
        {",\"bsh_excluded_s\":", &WorkingFigureReport::bsh_excluded_s},
        {",\"cooling_excluded_s\":", &WorkingFigureReport::cooling_excluded_s},
        {",\"idle_unknown_s\":", &WorkingFigureReport::idle_unknown_s},
    };
    struct WfG6Desc {
        const char* prefix;
        double WorkingFigureReport::*field;
        Cond                         cond;
    };
    static constexpr WfG6Desc kMidG6Fields[] = {
        {",\"break_even_az\":", &WorkingFigureReport::break_even_az, CondHaveTariffs},
        {",\"gas_equiv_kwh\":", &WorkingFigureReport::gas_equiv_kwh, CondHaveCosts},
        {",\"cost_wp\":", &WorkingFigureReport::cost_wp, CondHaveCosts},
        {",\"cost_gas\":", &WorkingFigureReport::cost_gas, CondHaveCosts},
        {",\"cost_delta\":", &WorkingFigureReport::cost_delta, CondHaveCosts},
        {",\"cost_delta_pct\":", &WorkingFigureReport::cost_delta_pct, CondHaveCosts},
        {",\"outdoor_mean_c\":", &WorkingFigureReport::outdoor_mean_c, CondHasOutdoor},
        {",\"outdoor_min_c\":", &WorkingFigureReport::outdoor_min_c, CondHasOutdoor},
    };
    static constexpr WfG6Desc kLiftG6Fields[] = {
        {",\"lift_mean_k\":", &WorkingFigureReport::lift_mean_k, CondHasLiftMean},
        {",\"sink_hx_offset_k\":", &WorkingFigureReport::sink_hx_offset_k, CondHaveLift},
        {",\"source_hx_offset_k\":", &WorkingFigureReport::source_hx_offset_k, CondHaveLift},
        {",\"carnot_cop_raw\":", &WorkingFigureReport::carnot_cop_raw, CondHasCarnot},
        {",\"carnot_cop_hx\":", &WorkingFigureReport::carnot_cop_hx, CondHasCarnot},
        {",\"carnot_ratio_raw_pct\":", &WorkingFigureReport::carnot_ratio_raw_pct, CondHasCarnot},
        {",\"carnot_ratio_hx_pct\":", &WorkingFigureReport::carnot_ratio_hx_pct, CondHasCarnot},
    };

    j += "\"kind\":\"observation\"";
    detail::wf_emit_bool(j, ",\"supported\":", wf.supported);
    detail::wf_emit_quoted(j, ",\"state\":", working_figure_state_name(wf.state));
    for (const auto& fd : kBoolFields) detail::wf_emit_bool(j, fd.prefix, wf.*fd.field);
    detail::wf_emit_quoted(j, ",\"pel_source\":", energy_pel_kind_name(wf.pel_kind));
    for (const auto& fd : kU32Fields) detail::wf_emit_u64(j, fd.prefix, wf.*fd.field);
    detail::wf_emit_u64(j, ",\"coverage_pct\":", wf.coverage_pct);
    detail::wf_emit_u64(j, ",\"neutral_band_pct\":", wf.neutral_band_pct);
    detail::wf_emit_g6(j, ",\"heat_kwh\":", wf.supported, wf.heat_kwh);
    detail::wf_emit_g6(j, ",\"elec_kwh\":", wf.supported, wf.elec_kwh);
    detail::wf_emit_g6(j, ",\"az\":", have_metrics, wf.az);
    detail::wf_emit_u64(j, ",\"gas_efficiency_pct\":", wf.gas_efficiency_pct);
    detail::wf_emit_quoted(j, ",\"currency\":", std::string_view(wf.currency));
    detail::wf_emit_g6(j, ",\"elec_price\":", have_tariffs,
                       static_cast<double>(wf.elec_price_tenth_mill) * 1e-4);
    detail::wf_emit_g6(j, ",\"gas_price\":", have_tariffs,
                       static_cast<double>(wf.gas_price_tenth_mill) * 1e-4);
    for (const auto& fd : kMidG6Fields)
        detail::wf_emit_g6(j, fd.prefix, conds[fd.cond], wf.*fd.field);
    detail::wf_emit_bool(j, ",\"limited_buh\":", (wf.flags & ENERGY_F_LIMITED_BUH) != 0);
    detail::wf_emit_bool(j, ",\"unpaired_buh\":", (wf.flags & ENERGY_F_UNPAIRED_BUH) != 0);
    detail::wf_emit_bool(j, ",\"ct_unwired\":", (wf.flags & ENERGY_F_CT_UNWIRED) != 0);

    // Stage A: per-route breakdown
    detail::wf_emit_route(j, ",\"routes\":{\"space\":{", wf.space_s, wf.supported,
                          wf.space_heat_kwh, wf.space_elec_kwh, wf.has_space_az, wf.space_az, true);
    detail::wf_emit_route(j, "},\"dhw\":{", wf.dhw_s, wf.supported, wf.dhw_heat_kwh,
                          wf.dhw_elec_kwh, wf.has_dhw_az, wf.dhw_az, true);
    detail::wf_emit_route(j, "},\"defrost\":{", wf.defrost_s, wf.supported, wf.defrost_heat_kwh,
                          wf.defrost_elec_kwh, false, 0.0, false);
    j += "},\"idle\":{";
    detail::wf_emit_u64(j, "\"s\":", wf.idle_s);
    detail::wf_emit_u64(j, ",\"unknown_s\":", wf.idle_unknown_s);
    detail::wf_emit_g6(j, ",\"elec_kwh\":", wf.idle_elec_known, wf.idle_elec_kwh);
    j += "}}";

    // Stage B: temperature lift & dual Carnot indices
    detail::wf_emit_quoted(j, ",\"lift_source\":", energy_lift_source_name(wf.lift_source));
    detail::wf_emit_u64(j, ",\"lift_observed_s\":", wf.lift_observed_s);
    detail::wf_emit_u64(j, ",\"lift_coverage_pct\":", wf.lift_coverage_pct);
    for (const auto& fd : kLiftG6Fields)
        detail::wf_emit_g6(j, fd.prefix, conds[fd.cond], wf.*fd.field);
}

[[gnu::noinline]] inline void append_working_figure_mqtt_json(daik::detail::JsonOutput   j,
                                                              const WorkingFigureReport& wf) {
    j += "{";
    append_working_figure_object_fields(j, wf);
    j += "}";
}

} // namespace daik::logic
