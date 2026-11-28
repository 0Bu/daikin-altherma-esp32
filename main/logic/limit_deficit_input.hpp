#pragma once

#include "checkup_persist.hpp"
#include "history.hpp"
#include "instrument.hpp"
#include "limit_deficit.hpp"
#include <climits>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <type_traits>

namespace daik::logic::limit_deficit_input {

namespace ld = limit_deficit;

constexpr uint32_t INPUT_METHOD = 1;

enum class Input : uint8_t {
    Rps = 0,
    Route,
    Mode,
    Defrost,
    LwtPreBuh,
    TargetMain,
    DropDischarge,
    DropInvCurrent,
    DropHp,
    DropLp,
    DropFin,
    DropOther,
    SilentMode,
    LowNoise,
    PowerLimit1,
    PowerLimit2,
    PowerLimit3,
    PowerLimit4,
    Count
};
constexpr size_t            INPUTS        = size_t(Input::Count);
inline constexpr Instrument INSTRUMENTS[] = {
    Instrument::CompressorRps,
    Instrument::DhwValve,
    Instrument::IuOperationMode,
    Instrument::Defrost,
    Instrument::LeavingWaterPreBuh,
    Instrument::LwSetpointMain,
    Instrument::DropDischarge,
    Instrument::DropInvCurrent,
    Instrument::DropHp,
    Instrument::DropLp,
    Instrument::DropFin,
    Instrument::DropOther,
    Instrument::SilentMode,
    Instrument::LowNoise,
    Instrument::PowerLimit1,
    Instrument::PowerLimit2,
    Instrument::PowerLimit3,
    Instrument::PowerLimit4,
};
static_assert(sizeof(INSTRUMENTS) / sizeof(*INSTRUMENTS) == INPUTS);

inline constexpr Instrument RETRY_INSTRUMENTS[] = {
    Instrument::RetryDischarge, Instrument::RetryInvCurrent, Instrument::RetryHp,
    Instrument::RetryLp,        Instrument::RetryFin,
};

struct Layout {
    CheckupLocator  rows[INPUTS]{};
    InstrumentState states[INPUTS]{};
    uint32_t        schema_fp         = 0;
    bool            retries_supported = false;
};

inline bool has(const Layout& p, Input i) {
    return p.states[size_t(i)] == InstrumentState::Supported;
}

// Precompute from an immutable, already resolved profile OUTSIDE the HP/checkup locks.
[[gnu::noinline]] inline void fill_limit_deficit_layout(Layout& p, const char* id,
                                                        const ProfileView& view) {
    p = Layout{};
    if (!id || !*id || !view.profile_id || std::strcmp(id, view.profile_id) ||
        !std::strcmp(id, "auto") || (view.base_count && !view.base) ||
        (view.extra_count && !view.extra) || (view.extra2_count && !view.extra2))
        return;
    uint32_t crc = checkup_fp_u32(CONFIG_CRC32_INIT, 0x4C44494Eu); // independent LDIN domain
    crc          = checkup_fp_u32(crc, INPUT_METHOD);
    for (size_t i = 0; i < INPUTS; ++i) {
        const auto found = instrument_resolve(view, INSTRUMENTS[i]);
        p.states[i]      = found.state;
        crc              = checkup_fp_u32(crc, unsigned(found.state));
        if (found.state != InstrumentState::Supported) continue;
        const auto row = adjudicated(view, size_t(found.row));
        p.rows[i]      = {row.reg, row.offset, row.conv};
        crc            = checkup_fp_u32(crc, checkup_schema_row_key(row));
        crc            = checkup_fp_u32(crc, checkup_schema_row_fingerprint(view, row));
    }
    for (const Instrument retry_id : RETRY_INSTRUMENTS) {
        const auto found = instrument_resolve(view, retry_id);
        crc              = checkup_fp_u32(crc, unsigned(found.state));
        if (found.state == InstrumentState::Supported) {
            p.retries_supported = true;
            const auto row      = adjudicated(view, size_t(found.row));
            crc                 = checkup_fp_u32(crc, checkup_schema_row_key(row));
            crc                 = checkup_fp_u32(crc, checkup_schema_row_fingerprint(view, row));
        }
    }
    crc         = checkup_fp_u32(crc, p.retries_supported);
    p.schema_fp = config_crc32_final(crc);
    if (!p.schema_fp) p.schema_fp = 1;
}

inline Layout resolve_layout(const char* id, const ProfileView& view) {
    Layout p;
    fill_limit_deficit_layout(p, id, view);
    return p;
}

inline uint16_t capabilities(const Layout& p) {
    uint16_t m = 0;
    if (has(p, Input::DropDischarge)) m |= ld::limiter_mask(ld::LimiterChannel::DropDischarge);
    if (has(p, Input::DropInvCurrent)) m |= ld::limiter_mask(ld::LimiterChannel::DropInvCurrent);
    if (has(p, Input::DropHp)) m |= ld::limiter_mask(ld::LimiterChannel::DropHp);
    if (has(p, Input::DropLp)) m |= ld::limiter_mask(ld::LimiterChannel::DropLp);
    if (has(p, Input::DropFin)) m |= ld::limiter_mask(ld::LimiterChannel::DropFin);
    if (has(p, Input::DropOther)) m |= ld::limiter_mask(ld::LimiterChannel::DropOther);
    if (has(p, Input::SilentMode)) m |= ld::limiter_mask(ld::LimiterChannel::SilentMode);
    if (has(p, Input::LowNoise)) m |= ld::limiter_mask(ld::LimiterChannel::LowNoise);
    if (has(p, Input::PowerLimit1) || has(p, Input::PowerLimit2) || has(p, Input::PowerLimit3) ||
        has(p, Input::PowerLimit4))
        m |= ld::limiter_mask(ld::LimiterChannel::PowerLimit);
    if (has(p, Input::Rps) && has(p, Input::Route) && has(p, Input::Mode) &&
        has(p, Input::Defrost) && has(p, Input::LwtPreBuh) && has(p, Input::TargetMain))
        m |= ld::CAP_DEFICIT;
    if (p.retries_supported) m |= ld::CAP_RETRIES;
    return m;
}

template <class Row>
inline const Row* current_row(const CheckupLocator& key, const Row* rows, size_t n) {
    if (!rows) return nullptr;
    const Row* found = nullptr;
    for (size_t k = 0; k < n; ++k) {
        const auto& r = rows[k];
        if (!checkup_row_matches(key, r.reg, r.off, r.conv)) continue;
        if (found || r.held || r.held_unknown) return nullptr;
        found = &r;
    }
    return found;
}

struct Binding {
    uint32_t source_fp = 0, model_fp = 0, source_generation = 0;
    uint32_t consent_generation = 0, consent_epoch = 0;
};

inline bool same_binding(const Binding& a, const Binding& b) {
    return a.source_fp == b.source_fp && a.model_fp == b.model_fp &&
           a.source_generation == b.source_generation &&
           a.consent_generation == b.consent_generation && a.consent_epoch == b.consent_epoch;
}

struct Plan {
    Layout   inputs;
    Binding  binding;
    uint16_t capability_mask = 0;
    bool     valid           = false;
};

inline Plan bind_plan(const Layout& layout, const Binding& binding) noexcept {
    Plan p;
    p.inputs  = layout;
    p.binding = binding;
    if (!p.inputs.schema_fp) return p;
    p.capability_mask = capabilities(p.inputs);
    p.valid           = binding.source_fp && binding.model_fp && binding.source_generation;
    return p;
}

inline Plan make_plan(const char* id, const ProfileView& view, const Binding& binding) {
    return bind_plan(resolve_layout(id, view), binding);
}

inline bool same_lifecycle(const Plan& a, const Plan& b) {
    return a.valid && b.valid && same_binding(a.binding, b.binding) &&
           a.inputs.schema_fp == b.inputs.schema_fp && a.capability_mask == b.capability_mask;
}

struct Sweep {
    Binding binding;
    bool    diagnostics_enabled = false, source_confirmed = false, completed_sweep = false;
};

inline bool accepts(const Plan& p, const Sweep& current) {
    return p.valid && current.diagnostics_enabled && current.source_confirmed &&
           current.completed_sweep && same_binding(p.binding, current.binding);
}

struct Snapshot {
    ld::Sample sample;
    Binding    binding;
    uint32_t   schema_fp       = 0;
    uint16_t   capability_mask = 0;
    bool       admitted        = false;
};

inline bool still_current(const Plan& p, const Snapshot& s, const Sweep& current) {
    return s.admitted && accepts(p, current) && same_binding(s.binding, p.binding) &&
           s.schema_fp == p.inputs.schema_fp && s.capability_mask == p.capability_mask;
}

template <class Row> inline bool complete_text(const Row& r) {
    const char*  text   = r.value.data();
    const size_t length = r.value.size();
    if (!text || !length) return false;
    for (size_t k = 0; k < length; ++k)
        if (!text[k]) return false;
    return true;
}

template <class Row> inline bool copy_complete_cstr(const Row& r, char (&buf)[32]) {
    if (!complete_text(r) || r.value.size() >= sizeof(buf)) return false;
    std::memcpy(buf, r.value.data(), r.value.size());
    buf[r.value.size()] = '\0';
    return true;
}

template <class Row> inline ld::Bit binary(const Row* r) {
    if (!r || r->value.size() != 1) return ld::Bit::Unknown;
    if (r->value[0] == '1') return ld::Bit::On;
    if (r->value[0] == '0') return ld::Bit::Off;
    return ld::Bit::Unknown;
}

struct Number {
    int  tenths   = 0;
    bool negative = false, nonzero = false;
};

template <class Row> inline bool numeric(const Row* r, Number& out) {
    if (!r || !r->value.size()) return false;
    const char*  text   = r->value.data();
    const size_t length = r->value.size();
    if (!text) return false;
    size_t i        = 0;
    bool   negative = false, point = false, digit = false, nonzero = false;
    if (text[i] == '-' || text[i] == '+') negative = text[i++] == '-';
    uint32_t whole    = 0;
    unsigned decimals = 0, tenth = 0, hundredth = 0;
    for (; i < length; ++i) {
        const char c = text[i];
        if (c == '.' && !point) {
            point = true;
            continue;
        }
        if (c < '0' || c > '9') return false;
        const unsigned value = unsigned(c - '0');
        digit                = true;
        nonzero |= value != 0;
        if (!point) {
            if (whole > 3277u / 10u || whole * 10u + value > 3277u) return false;
            whole = whole * 10u + value;
        } else if (decimals == 0) {
            tenth = value;
            ++decimals;
        } else if (decimals == 1) {
            hundredth = value;
            ++decimals;
        }
    }
    if (!digit) return false;
    int tenths = int(whole * 10u + tenth + unsigned(hundredth >= 5));
    if (negative) tenths = -tenths;
    if (tenths <= int(HISTORY_HELD_OVER) || tenths > INT16_MAX) return false;
    out = {tenths, negative && nonzero, nonzero};
    return true;
}

template <class Row> inline bool temp_tenths(const Row* r, int16_t& out) {
    Number n;
    if (!numeric(r, n)) return false;
    if (n.tenths < -600 || n.tenths > 2000) return false;
    out = static_cast<int16_t>(n.tenths);
    return true;
}

template <class Row>
inline Snapshot collect(const Plan& p, const Row* rows, size_t count, const Sweep& current) {
    Snapshot out;
    if (!accepts(p, current)) return out;
    out.binding         = p.binding;
    out.schema_fp       = p.inputs.schema_fp;
    out.capability_mask = p.capability_mask;
    out.admitted        = true;
    auto&      s        = out.sample;
    const auto row      = [&](Input input) -> const Row* {
        if (!has(p.inputs, input)) return nullptr;
        return current_row(p.inputs.rows[size_t(input)], rows, count);
    };
    const auto bit = [&](Input input) { return binary(row(input)); };

    s.limiter[size_t(ld::LimiterChannel::DropDischarge)]  = bit(Input::DropDischarge);
    s.limiter[size_t(ld::LimiterChannel::DropInvCurrent)] = bit(Input::DropInvCurrent);
    s.limiter[size_t(ld::LimiterChannel::DropHp)]         = bit(Input::DropHp);
    s.limiter[size_t(ld::LimiterChannel::DropLp)]         = bit(Input::DropLp);
    s.limiter[size_t(ld::LimiterChannel::DropFin)]        = bit(Input::DropFin);
    s.limiter[size_t(ld::LimiterChannel::DropOther)]      = bit(Input::DropOther);
    s.limiter[size_t(ld::LimiterChannel::SilentMode)]     = bit(Input::SilentMode);
    s.limiter[size_t(ld::LimiterChannel::LowNoise)]       = bit(Input::LowNoise);

    bool any_pl_supported = false;
    bool any_pl_on        = false;
    bool all_pl_off       = true;
    for (size_t k = 0; k < 4; ++k) {
        const auto in = static_cast<Input>(size_t(Input::PowerLimit1) + k);
        if (!has(p.inputs, in)) continue;
        any_pl_supported = true;
        const ld::Bit b  = bit(in);
        if (b == ld::Bit::On) {
            any_pl_on = true;
            s.power_limit_steps_mask |= static_cast<uint8_t>(1u << k);
        }
        if (b != ld::Bit::Off) all_pl_off = false;
    }
    if (any_pl_on)
        s.limiter[size_t(ld::LimiterChannel::PowerLimit)] = ld::Bit::On;
    else if (any_pl_supported && all_pl_off)
        s.limiter[size_t(ld::LimiterChannel::PowerLimit)] = ld::Bit::Off;
    else
        s.limiter[size_t(ld::LimiterChannel::PowerLimit)] = ld::Bit::Unknown;

    if (p.capability_mask & ld::CAP_DEFICIT) {
        Number        rps;
        const bool    rps_running = numeric(row(Input::Rps), rps) && !rps.negative && rps.nonzero;
        const ld::Bit route       = bit(Input::Route);
        const ld::Bit defrost     = bit(Input::Defrost);
        char          text_buf[32]{};
        const auto*   mode_row = row(Input::Mode);
        const bool    heating  = mode_row && copy_complete_cstr(*mode_row, text_buf) &&
                             checkup_operating_mode(text_buf) == CheckupOperatingMode::Heating;
        int16_t    lwt_tenths = 0, target_tenths = 0;
        const bool lwt_ok    = temp_tenths(row(Input::LwtPreBuh), lwt_tenths);
        const bool target_ok = temp_tenths(row(Input::TargetMain), target_tenths);
        if (rps_running && route == ld::Bit::Off && heating && defrost == ld::Bit::Off && lwt_ok &&
            target_ok) {
            s.space_heating_confirmed = true;
            s.lwt_tenths              = lwt_tenths;
            s.target_tenths           = target_tenths;
        }
    }
    return out;
}

static_assert(std::is_trivially_copyable<Plan>::value && std::is_standard_layout<Plan>::value);
static_assert(std::is_trivially_copyable<Snapshot>::value &&
              std::is_standard_layout<Snapshot>::value);
static_assert(sizeof(Plan) <= 224 && sizeof(Snapshot) <= 48, "bounded limit-deficit inputs");

} // namespace daik::logic::limit_deficit_input
