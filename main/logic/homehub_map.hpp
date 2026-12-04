#pragma once
// WHICH X10A ROW A HOMEHUB REGISTER IS THE SAME QUANTITY AS — the link that lets the web UI print a
// Modbus reading beside the X10A one, and lets it stand in for that row when the X10A bus is
// silent. IDF-free + host-tested (test/test_logic.cpp).
//
// The two stacks are INDEPENDENT (docs/MODBUS_PROTOCOL.md): different wire, different framing,
// different register model, different failure modes, separate tasks and separate caches. The only
// thing they share is that both describe the same heat pump — and this header is the entirety of
// that sharing. Nothing else in the firmware pairs a HomeHub register with an X10A row.
//
// ── The pairing may NEVER be made on the label ──────────────────────────────────────────────────
// The catalog spells one quantity many ways across the 39 detection profiles — "[HPSU] Tv inflow
// Temp  (R1T)", "Leaving water temp. before BUH (R1T)", "Outlet Water Heat Exch", four spellings of
// leaving water alone, one of them with a DOUBLE space — and it also REUSES a tag for different
// quantities ("(R1T)" is both the outdoor air sensor on 0x20 and the indoor leaving-water sensor).
// A label match would therefore be both incomplete and wrong, and it is exactly the mistake
// logic/lwt_select.hpp and logic/ou_stale.hpp exist to prevent. A wrong pairing here is worse than
// a missing one: in the FALLBACK case the Modbus value stands alone under the X10A row's name, with
// nothing beside it to look implausible against.
//
// ── The vocabulary is logic/history.hpp's TREND IDS, deliberately reused ────────────────────────
// A trend is already "one physical quantity a human cares about, addressed STRUCTURALLY by
// (register page, byte offset, unit, plus converter for a shared bit byte)" — which is precisely
// the concept this pairing needs, and the catalog test already proves each locator resolves to
// exactly one row on every profile. Inventing a second concept vocabulary beside it would be two
// lists to keep in step for no gain, so a HomeHub register names a TREND ID and the X10A side
// resolves through trend_row_matches(). The set is asserted against TRENDS at compile time below,
// so a renamed or deleted trend is a build error rather than a pairing that silently stops
// happening.
//
// A HomeHub register with NO counterpart (the real power measurement, the Smart-Grid mode, the
// setpoint limits) carries a null concept and is simply never paired — it shows up as a Modbus-only
// reading. That is the honest outcome, not a gap to be filled by loosening the rule.
#include <cstddef>
#include <cstdio>
#include "history.hpp" // TRENDS / TrendDef / trend_row_matches — the shared concept vocabulary
#include "modbus.hpp"  // MbFunc / MbType — the codec vocabulary the history decode columns reuse

namespace daik::logic {

// One HomeHub register ↔ X10A concept pairing. `(space, offset)` is the composite Modbus key
// (def/homehub.hpp), `concept_id` a logic/history.hpp trend id.
struct HomeHubConcept {
    MbFunc      space;
    uint16_t    offset;
    const char* concept_id; // a logic/history.hpp trend id (`concept` is a C++20 keyword)
};

// The pairings. Derived from the EKRHH register semantics (guide §9.2 UC3) against what the X10A
// trend locators address — NOT from any resemblance between the two sides' label text.
//
// NOT PAIRED, and each for a stated reason rather than an oversight:
//   51 power          — the real electrical input. X10A has NO equivalent at all: the dashboard
//                       ESTIMATES it from CT clamps at an assumed 230 V. Deliberately unpaired —
//                       pairing a measurement with an estimate would hide which one is which.
//   1/2/6/7/10/57/58, 3, 4, 21/22/23 — setpoints, other modes and faults. No paired measurement
//                       concept exists for them (though setpoints, offsets, power limits and active
//                       operation states have independent Modbus histories below). Offsets 9 and 37
//                       are exact state pairs below; offset 56 is the unpaired Smart-Grid
//                       state-timeline exception.
inline constexpr HomeHubConcept HOMEHUB_CONCEPTS[] = {
    {MbFunc::ReadInput, 40, "leaving_water"},          // LWT PHE ↔ 0x61/2 pre-BUH outlet
    {MbFunc::ReadInput, 41, "leaving_water_post_buh"}, // LWT BUH ↔ 0x61/4 post-BUH outlet (R2T)
    {MbFunc::ReadInput, 42, "return_water"}, // return      ↔ 0x61/8  Inlet water temp. (R4T)
    {MbFunc::ReadInput, 43, "dhw_tank"},     // DHW tank    ↔ 0x61/10 DHW tank temp. (R5T)
    {MbFunc::ReadInput, 44, "outdoor_air"},  // outdoor air ↔ 0x20/0  R1T-Outdoor air temp.
    {MbFunc::ReadInput, 45, "refrigerant_liquid"}, // liquid refrigerant ↔ 0x61/6 R3T
    {MbFunc::ReadInput, 49, "flow"},               // flow        ↔ 0x62/9  Flow sensor (l/min)
    {MbFunc::ReadInput, 50, "room_temp"},    // room        ↔ 0x61/12 Indoor ambient temp. (R1T)
    {MbFunc::ReadInput, 32, "bsh_state"},    // booster run ↔ 0x60/12 conv 305 BSH
    {MbFunc::ReadInput, 37, "valve_dhw"},    // 3-way valve ↔ 0x60/12 conv 306 (1 = DHW)
    {MbFunc::ReadHolding, 9, "quiet_state"}, // Quiet mode  ↔ 0x60/2 conv 301 Silent Mode
};
inline constexpr size_t HOMEHUB_CONCEPT_COUNT =
    sizeof(HOMEHUB_CONCEPTS) / sizeof(HOMEHUB_CONCEPTS[0]);

// What a stored HomeHub sample MEANS, as far as the register definition decides it: the Modbus
// space it is read from, the codec that turns the raw word into a number, the extra divisor and the
// unit. These are exactly the `def::HomeHubReg` columns (def/homehub.hpp) that move the value
// history_record_modbus() parses back into tenths; the label and the presentation `kind` are not
// among them. logic/ takes no def/ dependency (def/homehub.hpp already includes logic/modbus.hpp),
// so the columns are repeated here and closed MECHANICALLY by homehub_history_decode_matches()
// below, which test_logic.cpp runs against both def/ tables: a decode fix in def/ that does not
// reach this table fails the host gate, and reaching it changes history_series_id(), so the
// samples recorded under the old meaning are never mapped onto the new one (HIST-01/d).
struct HomeHubDecode {
    MbFunc      space; // ReadInput (FC04) or ReadHolding (FC03)
    MbType      type;  // logic/modbus.hpp codec
    int16_t     scale; // divisor applied after the codec (Int16 flow is L/min x100 -> 100)
    const char* unit;  // display unit ("" = none)
};
inline constexpr HomeHubDecode HOMEHUB_DECODE_TEMP{MbFunc::ReadInput, MbType::Temp16, 1, "°C"};
inline constexpr HomeHubDecode HOMEHUB_DECODE_FLAG{MbFunc::ReadInput, MbType::Int16, 1, ""};
inline constexpr HomeHubDecode HOMEHUB_DECODE_HOLDING{MbFunc::ReadHolding, MbType::Int16, 1, ""};
inline constexpr HomeHubDecode HOMEHUB_DECODE_HOLDING_TEMP{MbFunc::ReadHolding, MbType::Int16, 1,
                                                           "°C"};
inline constexpr HomeHubDecode HOMEHUB_DECODE_HOLDING_OFFSET{MbFunc::ReadHolding, MbType::Int16, 1,
                                                             "K"};
inline constexpr HomeHubDecode HOMEHUB_DECODE_HOLDING_POW{MbFunc::ReadHolding, MbType::Pow16, 1,
                                                          "kW"};

// Histories are a slightly wider contract than source PAIRING. The eight measurements and three
// exact state flags/selectors above are still paired one-for-one, while Smart-Grid mode is
// assembled from TWO X10A contacts and
// therefore cannot honestly be attached to either source row as its twin. It can still share one
// history concept: both sources report the same documented 0..3 enum, and the UI draws their state
// tracks independently so a disagreement remains visible.
//
// Disinfection is different again: HomeHub input 33 names the actual operation, while X10A exposes
// only "Tank preheat". They receive separate ids and charts so correlation remains possible without
// turning a preparatory phase into false evidence that disinfection itself ran.
//
// Keep this explicit rather than accepting any HomeHub number by label or kind. Each numeric entry
// costs a 576-byte ring, each enum State8 costs 288 bytes, and each binary Bit2 costs 72 bytes in
// history.cpp's packed pool; only a real X10A counterpart also appears in TRENDS.
struct HomeHubHistory {
    uint16_t      offset;
    const char*   trend_id;
    bool          event    = false; // retain any observed ON within the open five-minute bucket
    bool          has_x10a = true; // id must exist in TRENDS and may be overlaid as a second source
    HomeHubDecode decode;          // see HomeHubDecode — part of the series identity, no default
    bool          base_only =
        false; // EKRHH-only history (9, 12, 57) absent/unhistoried on native Altherma 4
    HistoryRingEncoding encoding = HistoryRingEncoding::Int16;
};
inline constexpr HomeHubHistory HOMEHUB_HISTORIES[] = {
    {40, "leaving_water", false, true, HOMEHUB_DECODE_TEMP},
    {41, "leaving_water_post_buh", false, true, HOMEHUB_DECODE_TEMP},
    {42, "return_water", false, true, HOMEHUB_DECODE_TEMP},
    {43, "dhw_tank", false, true, HOMEHUB_DECODE_TEMP},
    {44, "outdoor_air", false, true, HOMEHUB_DECODE_TEMP},
    {45, "refrigerant_liquid", false, true, HOMEHUB_DECODE_TEMP},
    {49, "flow", false, true, {MbFunc::ReadInput, MbType::Int16, 100, "L/min"}},
    {50, "room_temp", false, true, HOMEHUB_DECODE_TEMP},
    {32, "bsh_state", true, true, HOMEHUB_DECODE_FLAG, false, HistoryRingEncoding::Bit2},
    {37, "valve_dhw", false, true, HOMEHUB_DECODE_FLAG, false, HistoryRingEncoding::Bit2},
    {9, "quiet_state", false, true, HOMEHUB_DECODE_HOLDING, true, HistoryRingEncoding::Bit2},
    {56, "smart_grid_mode", false, true, HOMEHUB_DECODE_HOLDING, false,
     HistoryRingEncoding::State8},
    {33, "disinfection_state", true, false, HOMEHUB_DECODE_FLAG, false, HistoryRingEncoding::Bit2},
    {31, "compressor_state", true, false, HOMEHUB_DECODE_FLAG, false, HistoryRingEncoding::Bit2},
    {51, "modbus_power", false, false, {MbFunc::ReadInput, MbType::Pow16, 1, "kW"}},
    {35, "modbus_defrost_state", true, false, HOMEHUB_DECODE_FLAG, false,
     HistoryRingEncoding::Bit2},
    {30, "pump_state", false, false, HOMEHUB_DECODE_FLAG, false, HistoryRingEncoding::Bit2},
    {36, "modbus_hot_start_state", true, false, HOMEHUB_DECODE_FLAG, false,
     HistoryRingEncoding::Bit2},
    {52, "modbus_dhw_state", false, false, HOMEHUB_DECODE_FLAG, false, HistoryRingEncoding::Bit2},
    {53, "modbus_space_state", false, false, HOMEHUB_DECODE_FLAG, false, HistoryRingEncoding::Bit2},
    {1, "modbus_lwt_heat_setpoint", false, false, HOMEHUB_DECODE_HOLDING_TEMP},
    {2, "modbus_lwt_cool_setpoint", false, false, HOMEHUB_DECODE_HOLDING_TEMP},
    {6, "modbus_room_heat_setpoint", false, false, HOMEHUB_DECODE_HOLDING_TEMP},
    {7, "modbus_room_cool_setpoint", false, false, HOMEHUB_DECODE_HOLDING_TEMP},
    {10, "modbus_dhw_setpoint", false, false, HOMEHUB_DECODE_HOLDING_TEMP},
    {13, "modbus_dhw_booster_state", true, false, HOMEHUB_DECODE_HOLDING, false,
     HistoryRingEncoding::Bit2},
    {54, "modbus_lwt_heat_offset", false, false, HOMEHUB_DECODE_HOLDING_OFFSET},
    {55, "modbus_lwt_cool_offset", false, false, HOMEHUB_DECODE_HOLDING_OFFSET},
    {57, "modbus_buffering_power_limit", false, false, HOMEHUB_DECODE_HOLDING_POW, true},
    {58, "modbus_general_power_limit", false, false, HOMEHUB_DECODE_HOLDING_POW},
    {38, "modbus_current_op_mode", false, false, HOMEHUB_DECODE_FLAG, false,
     HistoryRingEncoding::State8},
    {3, "modbus_op_mode", false, false, HOMEHUB_DECODE_HOLDING, false, HistoryRingEncoding::State8},
    {4, "modbus_space_enable_state", false, false, HOMEHUB_DECODE_HOLDING, false,
     HistoryRingEncoding::Bit2},
    {12, "modbus_dhw_reheat_state", false, false, HOMEHUB_DECODE_HOLDING, true,
     HistoryRingEncoding::Bit2},
    {21, "modbus_abnormality_state", true, false, HOMEHUB_DECODE_FLAG, false,
     HistoryRingEncoding::State8},
};
inline constexpr size_t HOMEHUB_HISTORY_COUNT =
    sizeof(HOMEHUB_HISTORIES) / sizeof(HOMEHUB_HISTORIES[0]);

constexpr size_t homehub_ring_offset(size_t idx) {
    size_t off = 0;
    for (size_t i = 0; i < idx && i < HOMEHUB_HISTORY_COUNT; ++i)
        off += history_ring_storage_bytes(HOMEHUB_HISTORIES[i].encoding);
    return off;
}
inline constexpr size_t HOMEHUB_POOL_BYTES = homehub_ring_offset(HOMEHUB_HISTORY_COUNT);
static_assert(HOMEHUB_POOL_BYTES == 12456, "HomeHub packed history pool should cost 12456 bytes");

// Does a register table (def::HOMEHUB_REGS or def::ALTHERMA4_REGS — either feeds these histories,
// depending on the detected gateway) decode every history register exactly as the columns above
// say? Templated on the register type so logic/ names no def/ type; a row needs `.offset`,
// `.space`, `.type`, `.scale` and `.unit`. A history register absent from the table fails too.
template <typename Reg>
constexpr bool homehub_history_row_matches(const HomeHubHistory& h, const Reg& r,
                                           bool quiet_activity = true) {
    return !(h.base_only && !quiet_activity) && r.offset == h.offset && r.space == h.decode.space &&
           r.type == h.decode.type && r.scale == h.decode.scale &&
           trend_cstr_eq(r.unit, h.decode.unit);
}

template <typename Reg>
constexpr bool homehub_history_decode_matches(const Reg* regs, int count,
                                              bool quiet_activity = true) {
    for (const auto& h : HOMEHUB_HISTORIES) {
        if (h.base_only && !quiet_activity) continue;
        const Reg* r = nullptr;
        for (int i = 0; i < count; i++)
            if (regs[i].space == h.decode.space && regs[i].offset == h.offset) {
                r = &regs[i];
                break;
            }
        if (!r || !homehub_history_row_matches(h, *r, quiet_activity)) return false;
    }
    return true;
}

// Stable ring index for one paired reading/state concept. The Modbus history recorder and
// GET /history?source=modbus both use this, so a concept can never be written into one slot and
// read back from another. Unknown and unpaired state concepts deliberately resolve to -1.
inline constexpr int homehub_concept_index(const char* concept_id) {
    for (size_t i = 0; i < HOMEHUB_CONCEPT_COUNT; i++)
        if (trend_cstr_eq(HOMEHUB_CONCEPTS[i].concept_id, concept_id)) return static_cast<int>(i);
    return -1;
}

// Stable ring index for every HomeHub history, including the unpaired Smart-Grid state timeline.
inline constexpr int homehub_history_index(const char* trend_id) {
    for (size_t i = 0; i < HOMEHUB_HISTORY_COUNT; i++)
        if (trend_cstr_eq(HOMEHUB_HISTORIES[i].trend_id, trend_id)) return static_cast<int>(i);
    return -1;
}

// History id carried by a HomeHub value row. Unlike `homehub_concept_for`, this includes honest
// Modbus-only timelines and therefore must never be used to pair or substitute an X10A value.
inline const char* homehub_history_for(MbFunc space, uint16_t offset, bool quiet_activity = true) {
    for (const auto& h : HOMEHUB_HISTORIES)
        if (h.decode.space == space && h.offset == offset)
            return (h.base_only && !quiet_activity) ? nullptr : h.trend_id;
    return nullptr;
}

// ── OTHER STATES: live pairings whose Modbus history stays separate ────────────────────────────
// BSH, the 3-way valve and Quiet belong above because their timelines pair with X10A. The remaining
// paired plant states — pump running (`pump_state`) and space heating/cooling operation
// (`modbus_space_state`) — keep independent Modbus-only history rings while pairing live here:
// both sources report them plainly, and a reader looking at a state is owed the gateway's answer
// too without merging the two instruments' histories.
//
// They need their own table because they need a WIDER KEY. `3way valve`, `2way valve`, `BSH`,
// `BUH Step1`, `BUH Step2` and `Water pump operation` all live in ONE dimensionless byte — 0x60/12
// — and differ ONLY in which bit their converter masks. The key here is therefore (reg, offset,
// CONVERTER), the same discriminator the BSH BinaryEvent trend and logic/checkup.hpp use.
//
// Measured over the detectable shipped catalog, each locator below appears on 39 profiles and no
// other row shares its triple; the catalog test asserts both, plus the resolved row's identity.
//
// NOT PAIRED, and this one is the interesting refusal:
//   52 DHW normal operation — X10A has no plain "is DHW running" flag. The nearest row is
//                       "Powerful DHW Operation. ON/OFF" (0x62/2 conv 304), which is the BOOST — a
//                       different fact that reads OFF through an ordinary hot-water cycle. Pairing
//                       them would put "off" beside a tank actively being charged, which is worse
//                       than the empty space it replaces. The gateway's flag stays Modbus-only, and
//                       it is what the fallback headline names the mode from.
struct HomeHubState {
    MbFunc      space;      // Modbus space (FC02/FC03/FC04)
    uint16_t    offset;     // EKRHH 1-based data-model offset (def/homehub.hpp)
    unsigned    reg;        // X10A register page
    unsigned    off;        // byte offset within that page
    unsigned    conv;       // converter id — the field that separates the six flags in 0x60/12
    const char* concept_id; // this pairing's own id; must not collide with a trend id (asserted)
};
inline constexpr HomeHubState HOMEHUB_STATES[] = {
    {MbFunc::ReadInput, 30, 0x60, 12, 301, "pump_running"}, // Circulation pump ↔ Water pump op.
    {MbFunc::ReadInput, 53, 0x62, 2, 303, "space_op"}, // Space h/c normal ↔ Space heating op.
};
inline constexpr size_t HOMEHUB_STATE_COUNT = sizeof(HOMEHUB_STATES) / sizeof(HOMEHUB_STATES[0]);

// Daikin Altherma 4 pairings. Extends the EKRHH/UC3 pairing catalog with native Altherma 4
// quantities (input 79 water_pressure ↔ X10A 0x62/11).
inline constexpr HomeHubConcept ALTHERMA4_CONCEPTS[] = {
    {MbFunc::ReadInput, 79, "water_pressure"}, // water pressure ↔ 0x62/11 Water pressure
};
inline constexpr size_t ALTHERMA4_CONCEPT_COUNT =
    sizeof(ALTHERMA4_CONCEPTS) / sizeof(ALTHERMA4_CONCEPTS[0]);

// The concept a HomeHub register carries, or nullptr when it has no X10A counterpart.
inline const char* homehub_concept_for(MbFunc space, uint16_t offset, bool quiet_activity = true) {
    if (space == MbFunc::ReadHolding && offset == 9 && !quiet_activity) return nullptr;
    for (const auto& c : HOMEHUB_CONCEPTS)
        if (c.space == space && c.offset == offset) return c.concept_id;
    for (const auto& a : ALTHERMA4_CONCEPTS)
        if (a.space == space && a.offset == offset) return a.concept_id;
    for (const auto& s : HOMEHUB_STATES)
        if (s.space == space && s.offset == offset) return s.concept_id;
    return nullptr;
}

// The concept an X10A row carries, or nullptr. TRENDED rows resolve through trend_row_matches() —
// the SAME predicate the trend rings use, so a row pairs here exactly when it is the row the trend
// buffers. STATES resolve on their own (reg, offset, conv) triple. Never keyed on the label (see
// the header note). The high-side trend is left out: which row it buffers depends on the whole
// profile (trend_select_high_side), and one row alone cannot say. It has no HomeHub counterpart
// either.
inline const char* x10a_concept_for(unsigned reg, unsigned off, const char* unit, int conv) {
    for (const auto& s : HOMEHUB_STATES)
        if (s.reg == reg && s.off == off && s.conv == static_cast<unsigned>(conv))
            return s.concept_id;
    for (const auto& d : TRENDS)
        if (!d.high_side && trend_row_matches(d, reg, off, unit, conv)) return d.id;
    return nullptr;
}

// Compile-time proof that every concept named above is a REAL trend id. Without this a renamed
// trend would leave a pairing pointing at nothing — the Modbus value would silently stop appearing
// beside its X10A row, with no error anywhere and nothing in the UI to notice it by.
namespace detail {
constexpr bool homehub_concepts_are_trends() {
    for (const auto& c : HOMEHUB_CONCEPTS) {
        bool found = false;
        for (const auto& d : TRENDS)
            if (trend_cstr_eq(c.concept_id, d.id)) {
                found = true;
                break;
            }
        if (!found) return false;
    }
    return true;
}
constexpr bool homehub_histories_are_valid() {
    // The first entries must reproduce every paired concept exactly. This makes the apparent
    // duplication above mechanically closed: changing a pairing without its history is a build
    // error, not a missing second line in the browser.
    if (HOMEHUB_HISTORY_COUNT < HOMEHUB_CONCEPT_COUNT) return false;
    for (size_t i = 0; i < HOMEHUB_CONCEPT_COUNT; i++) {
        if (HOMEHUB_HISTORIES[i].decode.space != HOMEHUB_CONCEPTS[i].space ||
            HOMEHUB_HISTORIES[i].offset != HOMEHUB_CONCEPTS[i].offset ||
            !trend_cstr_eq(HOMEHUB_HISTORIES[i].trend_id, HOMEHUB_CONCEPTS[i].concept_id))
            return false;
    }
    for (size_t i = 0; i < HOMEHUB_HISTORY_COUNT; i++) {
        bool trend = false;
        for (const auto& d : TRENDS)
            if (trend_cstr_eq(HOMEHUB_HISTORIES[i].trend_id, d.id)) {
                trend = true;
                break;
            }
        if (trend != HOMEHUB_HISTORIES[i].has_x10a) return false;
        for (size_t j = i + 1; j < HOMEHUB_HISTORY_COUNT; j++)
            if ((HOMEHUB_HISTORIES[i].decode.space == HOMEHUB_HISTORIES[j].decode.space &&
                 HOMEHUB_HISTORIES[i].offset == HOMEHUB_HISTORIES[j].offset) ||
                trend_cstr_eq(HOMEHUB_HISTORIES[i].trend_id, HOMEHUB_HISTORIES[j].trend_id))
                return false;
    }
    return true;
}
// The two vocabularies share ONE namespace — the browser matches an X10A row to a Modbus row on the
// concept string alone and cannot tell which table produced it. A state id that collided with a
// trend id would pair a temperature with a flag: the legacy-35–legacy-39 substitution shape,
// arriving through a name rather than a register. Also proves the ids are unique among themselves.
constexpr bool homehub_state_ids_are_distinct() {
    for (size_t i = 0; i < HOMEHUB_STATE_COUNT; i++) {
        for (const auto& d : TRENDS)
            if (trend_cstr_eq(HOMEHUB_STATES[i].concept_id, d.id)) return false;
        for (size_t j = i + 1; j < HOMEHUB_STATE_COUNT; j++)
            if (trend_cstr_eq(HOMEHUB_STATES[i].concept_id, HOMEHUB_STATES[j].concept_id))
                return false;
    }
    return true;
}
// One HomeHub (space, offset) key may name at most one concept: the two tables are searched in
// order, so a key in both would make the answer depend on that order rather than on the data.
constexpr bool homehub_keys_are_distinct() {
    for (const auto& c : HOMEHUB_CONCEPTS)
        for (const auto& s : HOMEHUB_STATES)
            if (c.space == s.space && c.offset == s.offset) return false;
    return true;
}
constexpr bool altherma4_concepts_are_trends() {
    for (const auto& a : ALTHERMA4_CONCEPTS) {
        bool found = false;
        for (const auto& d : TRENDS)
            if (trend_cstr_eq(a.concept_id, d.id)) {
                found = true;
                break;
            }
        if (!found) return false;
    }
    return true;
}
constexpr bool altherma4_keys_are_distinct() {
    for (size_t i = 0; i < ALTHERMA4_CONCEPT_COUNT; i++) {
        for (const auto& c : HOMEHUB_CONCEPTS)
            if (ALTHERMA4_CONCEPTS[i].space == c.space && ALTHERMA4_CONCEPTS[i].offset == c.offset)
                return false;
        for (const auto& s : HOMEHUB_STATES)
            if (ALTHERMA4_CONCEPTS[i].space == s.space && ALTHERMA4_CONCEPTS[i].offset == s.offset)
                return false;
        for (size_t j = i + 1; j < ALTHERMA4_CONCEPT_COUNT; j++)
            if (ALTHERMA4_CONCEPTS[i].space == ALTHERMA4_CONCEPTS[j].space &&
                ALTHERMA4_CONCEPTS[i].offset == ALTHERMA4_CONCEPTS[j].offset)
                return false;
    }
    return true;
}
} // namespace detail
static_assert(detail::homehub_concepts_are_trends(),
              "a HOMEHUB_CONCEPTS entry names a trend id that logic/history.hpp does not define");
static_assert(detail::homehub_histories_are_valid(),
              "HomeHub histories drifted from their paired concepts/X10A declarations");
static_assert(detail::homehub_state_ids_are_distinct(),
              "a HOMEHUB_STATES id collides with a trend id or another state id");
static_assert(detail::homehub_keys_are_distinct(),
              "a HomeHub (space, offset) appears in both HOMEHUB_CONCEPTS and HOMEHUB_STATES");
static_assert(
    detail::altherma4_concepts_are_trends(),
    "an ALTHERMA4_CONCEPTS entry names a trend id that logic/history.hpp does not define");
static_assert(detail::altherma4_keys_are_distinct(),
              "an ALTHERMA4_CONCEPTS (space, offset) collides with HOMEHUB_CONCEPTS, "
              "HOMEHUB_STATES, or itself");

} // namespace daik::logic
