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

} // namespace detail

template <typename JsonOut, typename EmitG6, typename EmitU64, typename EmitBool,
          typename EmitQuoted>
inline void append_working_figure_object_fields(JsonOut& j, const WorkingFigureReport& wf,
                                                EmitG6&& emit_g6, EmitU64&& emit_u64,
                                                EmitBool&& emit_bool, EmitQuoted&& emit_quoted) {
    const bool have_metrics = wf.supported && wf.state != WorkingFigureState::Collecting &&
                              wf.state != WorkingFigureState::Standby;
    const bool have_tariffs = wf.tariffs_configured;
    const bool have_costs   = have_metrics && have_tariffs;
    const bool have_lift    = wf.lift_source != LiftSourceKind::None;

    j += "\"kind\":\"observation\"";
    emit_bool(j, ",\"supported\":", wf.supported);
    emit_quoted(j, ",\"state\":", working_figure_state_name(wf.state));
    emit_bool(j, ",\"tariffs_configured\":", wf.tariffs_configured);
    emit_bool(j, ",\"full_window\":", wf.full_window);
    emit_bool(j, ",\"source_fresh\":", wf.source_fresh);
    emit_bool(j, ",\"is_estimate\":", wf.is_estimate);
    emit_bool(j, ",\"is_compressor_only\":", wf.is_compressor_only);
    emit_quoted(j, ",\"pel_source\":", energy_pel_kind_name(wf.pel_kind));
    emit_u64(j, ",\"span_s\":", wf.span_s);
    emit_u64(j, ",\"observed_s\":", wf.observed_s);
    emit_u64(j, ",\"unpairable_s\":", wf.unpairable_s);
    emit_u64(j, ",\"defrost_s\":", wf.defrost_s);
    emit_u64(j, ",\"buh_s\":", wf.buh_s);
    emit_u64(j, ",\"bsh_excluded_s\":", wf.bsh_excluded_s);
    emit_u64(j, ",\"cooling_excluded_s\":", wf.cooling_excluded_s);
    emit_u64(j, ",\"idle_unknown_s\":", wf.idle_unknown_s);
    emit_u64(j, ",\"coverage_pct\":", wf.coverage_pct);
    emit_u64(j, ",\"neutral_band_pct\":", wf.neutral_band_pct);
    emit_g6(j, ",\"heat_kwh\":", wf.supported, wf.heat_kwh);
    emit_g6(j, ",\"elec_kwh\":", wf.supported, wf.elec_kwh);
    emit_g6(j, ",\"az\":", have_metrics, wf.az);
    emit_u64(j, ",\"gas_efficiency_pct\":", wf.gas_efficiency_pct);
    emit_quoted(j, ",\"currency\":", std::string_view(wf.currency));
    emit_g6(j, ",\"elec_price\":", have_tariffs,
            static_cast<double>(wf.elec_price_tenth_mill) * 1e-4);
    emit_g6(j, ",\"gas_price\":", have_tariffs,
            static_cast<double>(wf.gas_price_tenth_mill) * 1e-4);
    emit_g6(j, ",\"break_even_az\":", have_tariffs, wf.break_even_az);
    emit_g6(j, ",\"gas_equiv_kwh\":", have_costs, wf.gas_equiv_kwh);
    emit_g6(j, ",\"cost_wp\":", have_costs, wf.cost_wp);
    emit_g6(j, ",\"cost_gas\":", have_costs, wf.cost_gas);
    emit_g6(j, ",\"cost_delta\":", have_costs, wf.cost_delta);
    emit_g6(j, ",\"cost_delta_pct\":", have_costs, wf.cost_delta_pct);
    emit_g6(j, ",\"outdoor_mean_c\":", wf.has_outdoor, wf.outdoor_mean_c);
    emit_g6(j, ",\"outdoor_min_c\":", wf.has_outdoor, wf.outdoor_min_c);
    emit_bool(j, ",\"limited_buh\":", (wf.flags & ENERGY_F_LIMITED_BUH) != 0);
    emit_bool(j, ",\"unpaired_buh\":", (wf.flags & ENERGY_F_UNPAIRED_BUH) != 0);
    emit_bool(j, ",\"ct_unwired\":", (wf.flags & ENERGY_F_CT_UNWIRED) != 0);

    // Stage A: per-route breakdown
    j += ",\"routes\":{\"space\":{";
    emit_u64(j, "\"s\":", wf.space_s);
    emit_g6(j, ",\"heat_kwh\":", wf.supported, wf.space_heat_kwh);
    emit_g6(j, ",\"elec_kwh\":", wf.supported, wf.space_elec_kwh);
    emit_g6(j, ",\"az\":", wf.has_space_az, wf.space_az);
    j += "},\"dhw\":{";
    emit_u64(j, "\"s\":", wf.dhw_s);
    emit_g6(j, ",\"heat_kwh\":", wf.supported, wf.dhw_heat_kwh);
    emit_g6(j, ",\"elec_kwh\":", wf.supported, wf.dhw_elec_kwh);
    emit_g6(j, ",\"az\":", wf.has_dhw_az, wf.dhw_az);
    j += "},\"defrost\":{";
    emit_u64(j, "\"s\":", wf.defrost_s);
    emit_g6(j, ",\"heat_kwh\":", wf.supported, wf.defrost_heat_kwh);
    emit_g6(j, ",\"elec_kwh\":", wf.supported, wf.defrost_elec_kwh);
    j += "},\"idle\":{";
    emit_u64(j, "\"s\":", wf.idle_s);
    emit_u64(j, ",\"unknown_s\":", wf.idle_unknown_s);
    emit_g6(j, ",\"elec_kwh\":", wf.idle_elec_known, wf.idle_elec_kwh);
    j += "}}";

    // Stage B: temperature lift & dual Carnot indices
    emit_quoted(j, ",\"lift_source\":", energy_lift_source_name(wf.lift_source));
    emit_u64(j, ",\"lift_observed_s\":", wf.lift_observed_s);
    emit_u64(j, ",\"lift_coverage_pct\":", wf.lift_coverage_pct);
    emit_g6(j, ",\"lift_mean_k\":", wf.has_lift_mean, wf.lift_mean_k);
    emit_g6(j, ",\"sink_hx_offset_k\":", have_lift, wf.sink_hx_offset_k);
    emit_g6(j, ",\"source_hx_offset_k\":", have_lift, wf.source_hx_offset_k);
    emit_g6(j, ",\"carnot_cop_raw\":", wf.has_carnot, wf.carnot_cop_raw);
    emit_g6(j, ",\"carnot_cop_hx\":", wf.has_carnot, wf.carnot_cop_hx);
    emit_g6(j, ",\"carnot_ratio_raw_pct\":", wf.has_carnot, wf.carnot_ratio_raw_pct);
    emit_g6(j, ",\"carnot_ratio_hx_pct\":", wf.has_carnot, wf.carnot_ratio_hx_pct);
}

[[gnu::noinline]] inline void append_working_figure_mqtt_json(daik::detail::JsonOutput   j,
                                                              const WorkingFigureReport& wf) {
    j += "{";
    append_working_figure_object_fields(
        j, wf,
        [](daik::detail::JsonOutput& out, const char* p, bool pres, double v) {
            detail::wf_emit_g6(out, p, pres, v);
        },
        [](daik::detail::JsonOutput& out, const char* p, uint64_t v) {
            detail::wf_emit_u64(out, p, v);
        },
        [](daik::detail::JsonOutput& out, const char* p, bool v) {
            detail::wf_emit_bool(out, p, v);
        },
        [](daik::detail::JsonOutput& out, const char* p, std::string_view v) {
            detail::wf_emit_quoted(out, p, v);
        });
    j += "}";
}

} // namespace daik::logic
