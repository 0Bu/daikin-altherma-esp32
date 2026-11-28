#pragma once
// Checkup integrity, scoped handoff and absolute-age journal compatibility.
//
// Completed diagnosis hours are reconstructed from the history flash journal after clock sync
// and current-boot X10A source confirmation. Warm .noinit rings have no absolute ages and are
// always retired: repeated boots near an hourly seam must not rejuvenate an older assessment.
// RAM-only completed hours and undated open-hour counters can therefore be lost on a restart.
//
// Each journal payload carries the detected profile, the existing X10A profile/pins/protocol
// target fingerprint, independent circulation configuration, consent generation and exact interval
// end. A circulation change retires only the tank-cooling evidence. The layout fingerprint binds
// the bucket geometry, row locators and counting thresholds. Old unscoped records fail closed.
// A unit swap that leaves the detected profile and link unchanged remains indistinguishable.
//
// The RAM integrity predicate remains useful for a separately sealed, one-shot ongoing DHW
// level filter written at an intentional esp_restart. Startup consumes the checkpoint once,
// holds it only until current source confirmation. A carried candidate books the entire startup
// gap plus the restart allowance as blind time; a settle/charge-only handoff adds no candidate
// evidence. Undated completed pending counters are discarded. Edge state is never carried.
#include "logic/checkup.hpp"
#include "logic/availability.hpp"
#include "logic/conv_override.hpp"
#include "logic/convert.hpp"
#include "logic/config_store.hpp" // config_crc32_* — the firmware's ONE CRC implementation
#include "logic/history_persist.hpp" // history_reset_preserves_ram — ONE answer to "did DRAM survive?"
#include "logic/working_figure.hpp" // EnergyBucket / EnergyRing / WORKING_FIGURE_METHOD_VERSION

#include <algorithm> // std::rotate in checkup_journal_rebuild
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace daik::logic {

inline constexpr uint32_t CHECKUP_PERSIST_MAGIC        = 0x504b4843u; // "CHKP" little-endian
inline constexpr uint32_t CHECKUP_MODBUS_PERSIST_MAGIC = 0x4d4b4843u; // "CHKM" little-endian
// v2 adds the diagnostics consent generation to the warm-restart image.  A v1
// image must not be interpreted with the shifted v2 layout.  v3 seals the count of boots that
// adopted the window and have not completed an hour since (HIST-03/b): a v2 image cannot say
// whether its newest hour was ever aged, so it is refused as a whole.
// v4 binds the full X10A source; integrity permits only the separate scoped handoff.
// v5 adds the 24 h working-figure energy buckets and electrical source identity to the journal.
// v6 extends EnergyBucket to 64 bytes with route split, standstill honesty, and lift/Carnot fields.
// Completed hours are reconstructed exclusively from absolute-age flash records.
inline constexpr uint16_t CHECKUP_PERSIST_VERSION = 6;

// ── The verdict ─────────────────────────────────────────────────────────────────────────────────
// Internal integrity/refusal and public restoration vocabulary. Startup routes internal Accept
// to FlashPending; later journal selection can report Fresh or Flash. "wrong_layout" after an
// update is expected; "bad_crc" on a board that was never power-cycled is a memory fault worth
// seeing.
enum class CheckupRestore : uint8_t {
    Accept,       // integrity only; startup routes this to FlashPending
    NoRecord,     // magic absent — a fresh board, or DRAM that was never written
    PowerCycle,   // the reset reason does not preserve RAM
    WrongVersion, // this build's record layout differs
    WrongLayout,  // geometry, a row locator or a counting threshold moved
    BadCrc,       // present and current, but not intact
    ModelChanged, // an explicit reset or later detector changed the source contract
    SafeMode,     // latched boot-loop recovery: nothing will age the window, so nothing adopts it
    DiagnosticsDisabled, // explicit master switch is off: no observation or restore is allowed
    DiagnosticsChanged,  // evidence belongs to an earlier enable/disable generation
    NotCommitted,        // retained legacy integrity-counter refusal; no completed-hour age claim
    FlashPending,        // RAM hours retired; journal recovery pending, not proof of stored hours
    Fresh,               // no stored intervals selected, including live/capacity precedence
    Flash,               // selected stored intervals establish absolute-age journal reconstruction
    Unknown,             // the runtime snapshot could not be read
};

inline constexpr const char* checkup_restore_slug(CheckupRestore r) {
    switch (r) {
    case CheckupRestore::Accept:
        return "accept";
    case CheckupRestore::NoRecord:
        return "no_record";
    case CheckupRestore::PowerCycle:
        return "power_cycle";
    case CheckupRestore::WrongVersion:
        return "wrong_version";
    case CheckupRestore::WrongLayout:
        return "wrong_layout";
    case CheckupRestore::BadCrc:
        return "bad_crc";
    case CheckupRestore::ModelChanged:
        return "model_changed";
    case CheckupRestore::SafeMode:
        return "safe_mode";
    case CheckupRestore::DiagnosticsDisabled:
        return "diagnostics_disabled";
    case CheckupRestore::DiagnosticsChanged:
        return "diagnostics_changed";
    case CheckupRestore::NotCommitted:
        return "not_committed";
    case CheckupRestore::FlashPending:
        return "flash_pending";
    case CheckupRestore::Fresh:
        return "fresh";
    case CheckupRestore::Flash:
        return "flash";
    default:
        return "unknown";
    }
}

// Order is deliberate, and is why this is a function rather than a chain of ifs at the call site:
// the cheapest and most explanatory refusal must win. A power-cycled board holds garbage that will
// usually fail the magic check too, and reporting "bad_crc" for it sends a reader looking for a
// memory fault that is not there.
//
// Diagnostics-disabled and safe-mode refusals precede byte-integrity checks. Neither permits
// observation or restoration; startup retires completed RAM hours in every case. Safe mode also
// stops optional producers while the board recovers from a boot loop.
//
// NOT COMMITTED retains the sealed counter's legacy integrity refusal and is last because that
// counter means nothing until the record passes its other checks. It does not establish age or
// admit completed RAM hours: startup retires those hours regardless of this verdict. Integrity
// instead gates the separate one-shot DHW handoff. `Flash` is not a verdict of this function:
// later compatible absolute-age journal reconstruction reports it only after selecting evidence.
inline constexpr CheckupRestore checkup_restore_verdict(
    uint32_t reset_reason, uint32_t magic, uint16_t version, uint32_t layout_fp,
    uint32_t want_layout_fp, uint32_t stored_crc, uint32_t actual_crc, bool safe_mode = false,
    bool diagnostics_enabled = true, uint32_t stored_generation = 0, uint32_t wanted_generation = 0,
    uint32_t boots_since_commit = 0, uint32_t expected_magic = CHECKUP_PERSIST_MAGIC) {
    if (!diagnostics_enabled) return CheckupRestore::DiagnosticsDisabled;
    if (safe_mode) return CheckupRestore::SafeMode;
    if (!history_reset_preserves_ram(reset_reason)) return CheckupRestore::PowerCycle;
    if (magic != expected_magic) return CheckupRestore::NoRecord;
    if (version != CHECKUP_PERSIST_VERSION) return CheckupRestore::WrongVersion;
    if (layout_fp != want_layout_fp) return CheckupRestore::WrongLayout;
    if (stored_crc != actual_crc) return CheckupRestore::BadCrc;
    if (stored_generation != wanted_generation) return CheckupRestore::DiagnosticsChanged;
    if (boots_since_commit != 0) return CheckupRestore::NotCommitted;
    return CheckupRestore::Accept;
}

// Whether the one-shot DHW handoff of the previous boot's esp_restart is still believed. It rides
// the record but has its own seal, model and layout. Startup consumes it once and retires all
// completed RAM hours independently. The retained legacy NotCommitted counter follows the other
// integrity and consent checks and does not itself measure age, so it need not reject this separate
// handoff. Its own scope and seal still must pass, and applying it waits for current-source
// confirmation. Preserving a compatible settle timer prevents a candidate inside the charge guard;
// every other refusal clears the handoff as well.
inline constexpr bool checkup_restore_keeps_dhw_handoff(CheckupRestore r) {
    return r == CheckupRestore::Accept || r == CheckupRestore::NotCommitted;
}

// ── The fingerprints ────────────────────────────────────────────────────────────────────────────
inline uint32_t checkup_fp_u32(uint32_t crc, uint32_t v) {
    const uint8_t b[4] = {static_cast<uint8_t>(v), static_cast<uint8_t>(v >> 8),
                          static_cast<uint8_t>(v >> 16), static_cast<uint8_t>(v >> 24)};
    return config_crc32_update(crc, b, sizeof(b));
}

inline uint32_t checkup_fp_loc(uint32_t crc, const CheckupLocator& l) {
    crc = checkup_fp_u32(crc, l.reg);
    crc = checkup_fp_u32(crc, l.off);
    return checkup_fp_u32(crc, static_cast<uint32_t>(l.conv));
}

// Everything that decides what a stored counter MEANS. Geometry first (a bucket that changed size
// or a ring that changed length cannot be read at all), then the row locators (which sensor a
// counter was read from), then the constants that decide what gets counted — a DHW window length or
// a high-loss threshold moving makes yesterday's `high_windows` a different statistic under the
// same name, which is exactly the substitution a CRC cannot see. Bump for shared evidence changes
// that row metadata cannot express. Core-only counting or byte layout changes use
// CHECKUP_JOURNAL_LAYOUT_VERSION. Row-schema changes are bound separately.
inline constexpr uint32_t CHECKUP_EVIDENCE_METHOD_VERSION = 7;

inline uint32_t checkup_layout_fingerprint() {
    uint32_t crc = CONFIG_CRC32_INIT;
    // Method 7 rejects polls begun before a consent transition. Older records may include an
    // endpoint from the preceding consent interval and cannot prove the corrected admission rule.
    crc = checkup_fp_u32(crc, CHECKUP_EVIDENCE_METHOD_VERSION);
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(CheckupBucket)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(DhwLossBucket)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(CheckupRing)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(DhwLossRing)));
    crc = checkup_fp_u32(crc, CHECKUP_BUCKETS);
    crc = checkup_fp_u32(crc, CHECKUP_COMPLETED_BUCKETS);
    crc = checkup_fp_u32(crc, CHECKUP_DT_S);
    crc = checkup_fp_u32(crc, CHECKUP_MAX_GAP_S);
    crc = checkup_fp_u32(crc, CHECKUP_CYCLING_DHW_TAIL_S);
    crc = checkup_fp_u32(crc, CHECKUP_CYCLING_GAP_S);
    crc = checkup_fp_u32(crc, CHECKUP_CYCLING_CLASSIFIED_PCT);
    for (const CheckupLocator& l : CHECKUP_INPUT_LOCATORS) crc = checkup_fp_loc(crc, l);
    // The retry counters are addressed by a predicate rather than a table, so the fingerprint asks
    // it the same question the recorder does, over the page it answers for. A moved or added
    // counter changes the mapping and therefore the record.
    for (unsigned off = 0; off < 32; off++)
        for (int conv : {310, 311})
            crc = checkup_fp_u32(crc,
                                 static_cast<uint32_t>(checkup_retry_index(0x10u, off, conv) + 1));
    crc = checkup_fp_u32(crc, DHW_LOSS_WINDOW_S);
    crc = checkup_fp_u32(crc, DHW_LOSS_CLOSE_GRACE_S);
    crc = checkup_fp_u32(crc, DHW_LOSS_ENDPOINT_DELTA_TENTHS);
    crc = checkup_fp_u32(crc, DHW_LOSS_SETTLE_S);
    crc = checkup_fp_u32(crc, DHW_LOSS_DRAW_WINDOW_S);
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(DHW_LOSS_DRAW_DROP_TENTHS));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(DHW_LOSS_HIGH_TENTHS_K_H));
    crc = checkup_fp_u32(crc, DHW_LOSS_BLIND_RUN_MAX_S);
    crc = checkup_fp_u32(crc, DHW_LOSS_BLIND_MAX_PCT);
    // The charge minimum changes which events armed a settle and therefore which hours became
    // candidates. The semantic version above also binds a full day without any completed hour.
    crc = checkup_fp_u32(crc, DHW_LOSS_CHARGE_MIN_S);
    crc = checkup_fp_u32(crc, DHW_LOSS_CIRC_KNOWN_PCT);
    crc = checkup_fp_u32(crc, DHW_LOSS_CIRC_MIN_ON_S);
    crc = checkup_fp_u32(crc, DHW_LOSS_CIRC_OFF_SETTLE_S);
    crc = checkup_fp_u32(crc, CHECKUP_FLOW_RUNUP_S);
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(CHECKUP_BAR_WARN_TENTHS));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(CHECKUP_BAR_CRIT_TENTHS));
    crc = checkup_fp_u32(crc, CHECKUP_PRESSURE_CONFIRM_S);
    crc = checkup_fp_u32(crc, WORKING_FIGURE_METHOD_VERSION);
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(EnergyBucket)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(EnergyRing)));
    return config_crc32_final(crc);
}

// WHICH UNIT the stored window describes. Checked at DETECTION rather than at boot, because that is
// when the answer exists: the model is RAM-only by design and every boot re-runs the sweep, so at
// checkup_start() nothing yet knows what is on the bus.
//
// First detection confirms this boot's source for later journal admission and the scoped DHW
// filter handoff. Later source changes retire the old window.
inline uint32_t checkup_profile_name_crc(const char* profile_id) {
    uint32_t crc = CONFIG_CRC32_INIT;
    if (profile_id)
        crc = config_crc32_update(crc, reinterpret_cast<const uint8_t*>(profile_id),
                                  std::strlen(profile_id));
    const uint8_t nul = 0;
    return config_crc32_update(crc, &nul, 1);
}

// Preserve the pre-existing name-only dwell scope. This is NOT a diagnosis admission identity.
inline uint32_t checkup_profile_name_fingerprint(const char* profile_id) {
    return config_crc32_final(checkup_profile_name_crc(profile_id));
}

// Reuse the fixed locator contract and the production RPS/fault/retry predicates. Optional outdoor
// context belongs here even though it has no CheckupCoverage flag. Display text matters only via
// the RPS role and the applied availability rules.
inline bool checkup_consumes_row(const ValueDef& row) {
    for (const CheckupLocator& l : CHECKUP_INPUT_LOCATORS)
        if (checkup_row_matches(l, row.reg, row.offset, row.conv)) return true;
    return ou_is_rps_witness(row.label, row.reg) || checkup_is_fault_class(row.conv) ||
           checkup_retry_index(row.reg, row.offset, row.conv) >= 0;
}

inline uint32_t checkup_schema_row_key(const ValueDef& row) {
    return (static_cast<uint32_t>(row.reg) << 24) | (static_cast<uint32_t>(row.offset) << 16) |
           row.conv;
}

inline uint32_t checkup_schema_row_fingerprint(const ProfileView& view, const ValueDef& row) {
    uint32_t crc                 = checkup_fp_u32(CONFIG_CRC32_INIT, row.size);
    crc                          = checkup_fp_u32(crc, static_cast<uint32_t>(row.type));
    crc                          = checkup_fp_u32(crc, ou_is_rps_witness(row.label, row.reg));
    const AvailabilityRule* rule = availability_rule(row); // hp_format uses the adjudicated row
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(availability_policy(row)));
    if (rule && rule->policy == AvailabilityPolicy::AboveRangeIsAbsent) {
        static_assert(sizeof(double) == sizeof(uint64_t), "availability ceiling needs IEEE double");
        uint64_t bits;
        std::memcpy(&bits, &rule->ceiling, sizeof(bits));
        crc = checkup_fp_u32(crc, static_cast<uint32_t>(bits));
        crc = checkup_fp_u32(crc, static_cast<uint32_t>(bits >> 32));
    }
    const PageAbsenceRule* page = page_absence_rule(row.reg);
    crc = checkup_fp_u32(crc, page ? 1u + static_cast<uint32_t>(page->signature) : 0u);
    if (page) crc = checkup_fp_u32(crc, static_cast<uint32_t>(page->min_len));
    // hp_format's pressure plausibility searches the BASE table, not the overlay. A 405 twin
    // can change acceptance of zero even though checkup never consumes that twin itself.
    crc = checkup_fp_u32(crc, is_refrigerant_pressure(row, view.base, view.base_count));
    return config_crc32_final(crc);
}

inline uint32_t checkup_nonzero_fp(uint32_t crc) {
    const uint32_t result = config_crc32_final(crc);
    return result ? result : 1u; // zero is never a confirmed decoder/source identity
}

// Bind the resolved consumer schema as well as the name. Canonical key order preserves harmless
// reordering; multiplicity stays explicit. Conflicting duplicate selectors or multiple distinct
// compressor witnesses fail closed instead of letting first-row order establish identity.
// No allocation, source text hash or borrowed transient readings are involved.
inline uint32_t checkup_model_fingerprint(const char* profile_id, const ProfileView& view) {
    if (!profile_id || !*profile_id || !view.profile_id ||
        std::strcmp(profile_id, view.profile_id) != 0 || std::strcmp(profile_id, "auto") == 0 ||
        (view.base_count && !view.base) || (view.extra_count && !view.extra) ||
        (view.extra2_count && !view.extra2))
        return 0;
    uint32_t crc               = checkup_profile_name_crc(profile_id);
    crc                        = checkup_fp_u32(crc, CHECKUP_EVIDENCE_METHOD_VERSION);
    const size_t count         = view.count();
    bool         have_previous = false, have_rps = false;
    uint32_t     previous = 0;
    for (;;) {
        size_t   selected = count;
        uint32_t key      = UINT32_MAX;
        for (size_t i = 0; i < count; ++i) {
            if (!row_publishable(view[i])) continue; // poll checks RAW publishability
            const ValueDef row = adjudicated(view, i);
            if (!checkup_consumes_row(row)) continue;
            const uint32_t candidate = checkup_schema_row_key(row);
            if ((!have_previous || candidate > previous) &&
                (selected == count || candidate < key)) {
                selected = i;
                key      = candidate;
            }
        }
        if (selected == count) break;
        const ValueDef row    = adjudicated(view, selected);
        const uint32_t row_fp = checkup_schema_row_fingerprint(view, row);
        uint32_t       copies = 0;
        for (size_t i = 0; i < count; ++i) {
            if (!row_publishable(view[i])) continue;
            const ValueDef other = adjudicated(view, i);
            if (!checkup_consumes_row(other) || checkup_schema_row_key(other) != key) continue;
            if (checkup_schema_row_fingerprint(view, other) != row_fp) return 0;
            ++copies;
        }
        if (ou_is_rps_witness(row.label, row.reg)) {
            if (have_rps) return 0;
            have_rps = true;
        }
        crc           = checkup_fp_u32(crc, key);
        crc           = checkup_fp_u32(crc, row_fp);
        crc           = checkup_fp_u32(crc, copies);
        previous      = key;
        have_previous = true;
    }
    return checkup_nonzero_fp(crc);
}

// Consumer schema identity for Modbus checkup sources (HomeHub vs Altherma 4). Templated on the
// register table entry type so main/logic/ keeps no direct def/ dependency.
template <typename Reg>
inline uint32_t checkup_modbus_model_fingerprint(ModbusProfile profile, const Reg* regs,
                                                 int count) {
    if ((profile != ModbusProfile::HomeHub && profile != ModbusProfile::Altherma4) || !regs ||
        count <= 0)
        return 0;
    const CheckupCoverage cov                = checkup_modbus_coverage(profile);
    constexpr uint16_t    kConsumedOffsets[] = {21, 30, 31, 32, 37, 38, 43, 44, 49};
    uint32_t              crc                = checkup_profile_name_crc("checkup-mb-v1");
    crc                                      = checkup_fp_u32(crc, CHECKUP_EVIDENCE_METHOD_VERSION);
    crc                                      = checkup_fp_u32(crc, static_cast<uint32_t>(profile));
    for (uint16_t off : kConsumedOffsets) {
        if (off == 49 && !cov.flow) continue;
        const Reg* r = nullptr;
        for (int i = 0; i < count; ++i) {
            if (regs[i].offset == off && regs[i].space == MbFunc::ReadInput) {
                r = &regs[i];
                break;
            }
        }
        if (!r) return 0;
        crc               = checkup_fp_u32(crc, r->offset);
        crc               = checkup_fp_u32(crc, static_cast<uint32_t>(r->space));
        crc               = checkup_fp_u32(crc, static_cast<uint32_t>(r->type));
        crc               = checkup_fp_u32(crc, static_cast<uint32_t>(r->scale));
        crc               = checkup_fp_u32(crc, static_cast<uint32_t>(r->kind));
        const char*  unit = r->unit ? r->unit : "";
        const size_t ulen = std::strlen(unit);
        if (ulen) crc = config_crc32_update(crc, reinterpret_cast<const uint8_t*>(unit), ulen);
        const uint8_t nul = 0;
        crc               = config_crc32_update(crc, &nul, 1);
    }
    return checkup_nonzero_fp(crc);
}

// The electrical circulation witness is independently configured. Its broker, value/time mapping
// and interpretation must survive a reboot unchanged before yesterday's correlation can return.
// A display name is intentionally absent: it changes neither the instrument nor its measurements.
// Null and empty strings represent the same unconfigured field. Delimit every string so adjacent
// field contents cannot alias; no allocation or credential copy is needed at the firmware caller.
inline uint32_t checkup_dhw_source_fingerprint(const char* broker, const char* topic,
                                               const char* power_path, const char* time_path,
                                               uint32_t max_age_s, uint16_t on_tenths_w,
                                               uint16_t off_tenths_w, uint32_t confirm_s) {
    uint32_t      crc = CONFIG_CRC32_INIT;
    const uint8_t nul = 0;
    for (const char* field : {broker, topic, power_path, time_path}) {
        size_t n = 0;
        if (field)
            while (field[n]) ++n;
        if (n) crc = config_crc32_update(crc, reinterpret_cast<const uint8_t*>(field), n);
        crc = config_crc32_update(crc, &nul, 1);
    }
    crc = checkup_fp_u32(crc, max_age_s);
    crc = checkup_fp_u32(crc, on_tenths_w);
    crc = checkup_fp_u32(crc, off_tenths_w);
    crc = checkup_fp_u32(crc, confirm_s);
    return checkup_nonzero_fp(crc);
}

// Stable non-zero identity for onboard X10A electrical power sources (CT clamps or INV+RPS),
// using a domain tag distinct from checkup_modbus_pel_source_fingerprint() so X10A and Modbus
// energy records never cross-admit. Returns 0 when the X10A profile provides neither source.
inline uint32_t checkup_x10a_pel_source_fingerprint(bool has_ct, bool has_inv_rps) {
    if (!has_ct && !has_inv_rps) return 0;
    uint32_t crc = checkup_profile_name_crc("x10a-pel-v1");
    crc          = checkup_fp_u32(crc, (has_ct ? 1u : 0u) | (has_inv_rps ? 2u : 0u));
    return checkup_nonzero_fp(crc);
}

// Stable non-zero identity for HomeHub (EKRHH) Modbus electrical power estimation. Returns 0 for
// Altherma4 (whose Input 49 flow scaling remains unverified) or Unknown.
inline uint32_t checkup_modbus_pel_source_fingerprint(ModbusProfile profile) {
    if (profile != ModbusProfile::HomeHub) return 0;
    uint32_t crc = checkup_profile_name_crc("modbus-pel-v1");
    crc          = checkup_fp_u32(crc, static_cast<uint32_t>(profile));
    return checkup_nonzero_fp(crc);
}

// ── Durable hourly journal payload ───────────────────────────────────────────────────────────────
// history_persist.hpp owns the common 256-byte slot/header protocol; this header owns what the
// diagnostic bytes MEAN.  `end_unix_s` is the exact end of the measured one-hour interval, not only
// floor(unix/3600): after a cold boot it lets full_span remain an elapsed-time statement and lets a
// record older than the rolling day be rejected even when the board was powered off for weeks.
struct CheckupJournalPayload {
    uint32_t model_fp  = 0;
    uint32_t source_fp = 0; // full detected X10A profile/link identity; zero is unsupported legacy
    uint32_t dhw_source_fp          = 0; // independent circulation source/mapping/interpretation
    uint32_t diagnostics_generation = 0;
    int64_t  end_unix_s             = -1;
    CheckupBucket checkup;
    DhwLossBucket dhw;
    uint32_t      pel_source_fp = 0; // independent electrical energy source identity
    EnergyBucket  energy;
};
static_assert(sizeof(CheckupJournalPayload) == 192,
              "CheckupJournalPayload must remain 192 bytes with zero padding");
static_assert(offsetof(CheckupJournalPayload, pel_source_fp) == 124,
              "pel_source_fp must occupy the 4-byte slot directly after dhw");
static_assert(offsetof(CheckupJournalPayload, energy) == 128,
              "energy must follow pel_source_fp cleanly");
static_assert(sizeof(CheckupJournalPayload) <= HISTORY_JOURNAL_PAYLOAD_BYTES,
              "CheckupJournalPayload must fit in one 192-byte history journal slot");

struct CheckupJournalRecord {
    int64_t               bucket = INT64_MIN;
    CheckupJournalPayload payload;
};

inline constexpr size_t CHECKUP_JOURNAL_WORD_BYTES = sizeof(uint16_t);
inline constexpr size_t CHECKUP_JOURNAL_WORDS =
    (sizeof(CheckupJournalPayload) + CHECKUP_JOURNAL_WORD_BYTES - 1) / CHECKUP_JOURNAL_WORD_BYTES;
inline constexpr size_t CHECKUP_JOURNAL_PAYLOAD_BYTES =
    CHECKUP_JOURNAL_WORDS * CHECKUP_JOURNAL_WORD_BYTES;
static_assert(CHECKUP_JOURNAL_WORDS == 96, "CheckupJournalPayload must occupy 96 uint16 words");

// The common journal version cannot name a change inside this source: its first three source ids
// must remain compatible with already-written trend records.  Fold the diagnostic wire shape into
// this source's identity instead, beside every threshold/locator already covered above.
// The two original layouts shared one fingerprint. Layout 2 cannot supply independently
// witnessed mode totals. Completed RAM hours retire at boot, and the DHW handoff stays compatible.
// Layout 4 requires 60 s confirmation before low/critical water pressure enters min_bar.
// Layout 5 embeds pel_source_fp and EnergyBucket (WORKING_FIGURE_METHOD_VERSION).
// Layout 6 packs the 5-bit per-counter retry increase mask into CheckupBucket.
// Layout 7 extends EnergyBucket to 64 B (WORKING_FIGURE_METHOD_VERSION = 2).
inline constexpr uint32_t CHECKUP_JOURNAL_LAYOUT_VERSION = 7;

inline uint32_t checkup_journal_fingerprint() {
    uint32_t crc = CONFIG_CRC32_INIT;
    crc          = checkup_fp_u32(crc, checkup_layout_fingerprint());
    crc          = checkup_fp_u32(crc, CHECKUP_JOURNAL_LAYOUT_VERSION);
    crc          = checkup_fp_u32(crc, WORKING_FIGURE_METHOD_VERSION);
    crc          = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(EnergyBucket)));
    crc          = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(CheckupJournalPayload)));
    crc          = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupBucket, defrosts)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupBucket, censored_runtime_s)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupBucket, cycling_outdoor)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, model_fp)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, source_fp)));
    crc =
        checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, dhw_source_fp)));
    crc = checkup_fp_u32(
        crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, diagnostics_generation)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, end_unix_s)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, checkup)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, dhw)));
    crc =
        checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, pel_source_fp)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(CheckupJournalPayload, energy)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, dhw_heat_ws)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, dhw_elec_ws)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, lift_tenths_s)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, dhw_s)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, idle_s)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, idle_unknown_s)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, lift_s)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, defrost_heat_kj)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, defrost_elec_kj)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, idle_elec_kj)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, carnot_heat_kj)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, carnot_raw_work_kj)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, carnot_hx_work_kj)));
    crc = checkup_fp_u32(crc, static_cast<uint32_t>(offsetof(EnergyBucket, lift_source_kind)));
    return config_crc32_final(crc);
}

// Separate envelope fingerprint inside HistoryJournalSource::Checkup so Modbus completed hours
// share the physical partition scan cleanly without ever mixing into X10A restore slots.
inline uint32_t checkup_modbus_journal_fingerprint() {
    uint32_t crc = checkup_profile_name_crc("checkup-mb-jnl");
    crc          = checkup_fp_u32(crc, checkup_journal_fingerprint());
    return config_crc32_final(crc);
}

inline constexpr int64_t checkup_journal_bucket(int64_t end_unix_s) {
    return end_unix_s >= 0 ? end_unix_s / static_cast<int64_t>(CHECKUP_DT_S) : INT64_MIN;
}

// Keep a whole completed interval only while its beginning remains inside the rolling day.
// This matches 23 completed slots plus one open slot, including when the producer stops.
// Future records are refused rather than slid to now. Derived results belong to the bucket
// where they are recorded; their contributing samples can precede that bucket (e.g. DHW cooling).
constexpr uint32_t    CHECKUP_RECORD_MAX_AGE_S = CHECKUP_WINDOW_S - CHECKUP_DT_S;
inline constexpr bool checkup_journal_in_window(int64_t end_unix_s, int64_t now_unix_s) {
    return end_unix_s >= 0 && now_unix_s >= 0 && end_unix_s <= now_unix_s &&
           end_unix_s > now_unix_s - static_cast<int64_t>(CHECKUP_RECORD_MAX_AGE_S);
}

// Only buckets completed in THIS boot have the current monotonic-to-wall-clock anchor. After a
// cold restore the first new completion need not be adjacent to the newest stored wall-clock bucket
// (the board may have been off for part of an hour), so jump to the oldest genuinely live bucket
// instead of relabelling a restored predecessor as the missing hour.
inline constexpr int64_t checkup_journal_next_live_bucket(int64_t after_bucket,
                                                          int64_t newest_live_bucket,
                                                          size_t  live_count) {
    if (!live_count || newest_live_bucket == INT64_MIN || after_bucket >= newest_live_bucket)
        return INT64_MIN;
    const int64_t oldest_live = newest_live_bucket - static_cast<int64_t>(live_count - 1);
    const int64_t target      = after_bucket == INT64_MIN ? oldest_live : after_bucket + 1;
    return target < oldest_live ? oldest_live : target;
}

// ── Late completions of already appended hours ───────────────────────────────────────────────────
// A run is booked into the hour in which it STARTED, but only when it stops. If that hour's record
// was appended while the run was still open, the record lacks the run. Re-append the revised hour
// and let the cursor replay every later live hour from there: append order then stays
// non-decreasing between rewinds, and the newest copy of each hour carries every later completion.
// A live revision is at most CHECKUP_COMPLETED_BUCKETS - 1 hours older than the newest live hour.
inline constexpr int64_t CHECKUP_JOURNAL_REVISION_SPAN =
    static_cast<int64_t>(CHECKUP_COMPLETED_BUCKETS) - 1;

// The wall-clock bucket of the completed monotonic hour `revised`; INT64_MIN while it is pending,
// unanchored or without live hours. `current` is the pending monotonic hour that
// `newest_live_bucket` immediately precedes. A revision older than this boot's `live_count`
// completed hours maps to the oldest live hour: its own hour has left RAM, but a later completion
// that relied on its replay still needs one.
inline constexpr int64_t checkup_journal_revision_bucket(int64_t  newest_live_bucket,
                                                         uint32_t current, uint32_t revised,
                                                         size_t live_count) {
    if (newest_live_bucket == INT64_MIN || revised >= current || !live_count) return INT64_MIN;
    const uint32_t age = current - 1 - revised;
    if (age >= live_count) return newest_live_bucket - static_cast<int64_t>(live_count - 1);
    return newest_live_bucket - static_cast<int64_t>(age);
}

// One wall-clock label per monotonic hour for the whole boot. Whole-second clocks place the end of
// a monotonic hour on either side of a wall-hour boundary from one call to the next when it lies
// within a second of it, and a replay under alternating labels would overwrite neighbouring hours.
// Latch the offset on first use and move it only for a real clock step of more than one bucket.
inline int64_t checkup_journal_latched_newest(int64_t& offset, int64_t computed_newest,
                                              uint32_t newest_monotonic) {
    if (computed_newest == INT64_MIN) return INT64_MIN;
    const int64_t monotonic = newest_monotonic;
    const int64_t drift     = offset == INT64_MIN ? 0 : computed_newest - (monotonic + offset);
    if (offset == INT64_MIN || drift > 1 || drift < -1) offset = computed_newest - monotonic;
    return monotonic + offset;
}

// A record's exact end, kept inside the bucket its latched label names (moved by at most the
// latch's tolerance, so a label never disagrees with its own end time).
inline constexpr int64_t checkup_journal_end_in_bucket(int64_t end_unix_s, int64_t bucket) {
    const int64_t first = bucket * static_cast<int64_t>(CHECKUP_DT_S);
    const int64_t last  = first + static_cast<int64_t>(CHECKUP_DT_S) - 1;
    return end_unix_s < first ? first : (end_unix_s > last ? last : end_unix_s);
}

// The record to append next. A revision that the cursor has not yet passed needs no rewind: its
// first append already carries the completion. A revision at or behind the cursor is appended
// again, but never while the cursor is ahead of the newest live hour: after a backward clock step
// the stored labels belong to other hours, and the journal waits exactly as before.
inline constexpr int64_t checkup_journal_next_target(int64_t after_bucket,
                                                     int64_t newest_live_bucket, size_t live_count,
                                                     int64_t revision_bucket) {
    if (revision_bucket != INT64_MIN && after_bucket != INT64_MIN &&
        revision_bucket <= after_bucket && live_count && newest_live_bucket != INT64_MIN &&
        after_bucket <= newest_live_bucket &&
        newest_live_bucket - revision_bucket < static_cast<int64_t>(live_count))
        return revision_bucket;
    return checkup_journal_next_live_bucket(after_bucket, newest_live_bucket, live_count);
}

// ── The open hour at a software restart ──────────────────────────────────────────────────────────
// A software restart (any esp_restart: OTA installation or rollback, a rebooting settings save, a
// network fallback, the heap watchdog) dates the open hour by its newest observed sample, so the
// bounded shutdown drain can try to journal it as a short hour. Like every record it is
// labelled with the wall-clock bucket of its end. When that bucket is still the newest completed
// hour's label, the open hour began and ended in the same wall-clock hour as the hour before it:
// a second record there could only replace that whole hour, so the open hour is lost as before.
// The next boot's first completed hour ends at least one hour after the restart, so it never
// shares the sealed label. Power loss, brownouts and panics, including task and interrupt watchdog
// resets, never reach the seal.

// The open hour's end in wall-clock seconds, or INT64_MIN. Its newest sample must lie in the open
// monotonic hour; an unsynchronised clock (`now_unix_s < 0`) dates nothing.
inline constexpr int64_t checkup_seal_end_unix_s(int64_t now_unix_s, int64_t now_us,
                                                 int64_t latest_sample_us, uint32_t open_bucket) {
    if (now_unix_s < 0 || latest_sample_us < 0 || now_us < latest_sample_us ||
        checkup_bucket(latest_sample_us) != open_bucket)
        return INT64_MIN;
    const int64_t end = now_unix_s - (now_us - latest_sample_us) / 1000000;
    return end >= 0 ? end : INT64_MIN;
}

// The sealed hour's label, or INT64_MIN when it must not be journaled: no date, no observed second,
// or the label of this boot's newest completed hour (`newest_live_bucket`, INT64_MIN without one).
inline constexpr int64_t checkup_seal_bucket(int64_t end_unix_s, int64_t newest_live_bucket,
                                             uint32_t covered_s) {
    const int64_t bucket = checkup_journal_bucket(end_unix_s);
    if (bucket == INT64_MIN || !covered_s) return INT64_MIN;
    if (newest_live_bucket != INT64_MIN && bucket <= newest_live_bucket) return INT64_MIN;
    return bucket;
}

// The writer offers the sealed hour only after every live hour is appended (the caller's order)
// and only ahead of the cursor, so it neither replaces a journaled hour nor repeats itself.
inline constexpr bool checkup_seal_emits(int64_t seal_bucket, int64_t after_bucket) {
    return seal_bucket != INT64_MIN && (after_bucket == INT64_MIN || seal_bucket > after_bucket);
}

// The oldest completed monotonic hour whose record the journal may have appended before a run that
// started in it completed. One is enough: the replay from it covers every later live hour.
// `emitted` is the wall-clock bucket handed to the writer for it, INT64_MIN while none is.
struct CheckupJournalRevision {
    bool     armed   = false;
    uint32_t bucket  = 0;
    int64_t  emitted = INT64_MIN;
};

// A fold just booked the run that was open before it and started in monotonic hour `run_start`.
inline void checkup_journal_revision_arm(CheckupJournalRevision& r, bool run_was_open,
                                         uint32_t run_start) {
    if (!run_was_open || (r.armed && run_start >= r.bucket)) return;
    r.armed   = true;
    r.bucket  = run_start;
    r.emitted = INT64_MIN;
}

// The wall-clock bucket to re-append on this writer call, or INT64_MIN. `acked` is the bucket of
// the last committed checkup append. A committed revision retires and the cursor replays the later
// live hours. One the journal has not appended yet (or that has nothing live to anchor it) is owned
// by the ordinary append. An emitted revision that never committed is offered again.
inline int64_t checkup_journal_revision_take(CheckupJournalRevision& r, int64_t acked,
                                             int64_t newest_live_bucket, uint32_t current,
                                             size_t live_count, int64_t after_bucket) {
    int64_t revision = INT64_MIN;
    if (r.armed && r.emitted != INT64_MIN && acked == r.emitted) {
        r.armed = false;
    } else if (r.armed) {
        revision =
            checkup_journal_revision_bucket(newest_live_bucket, current, r.bucket, live_count);
        if (revision == INT64_MIN || after_bucket == INT64_MIN || revision > after_bucket) {
            r.armed  = false;
            revision = INT64_MIN;
        }
    }
    if (!r.armed) r.emitted = INT64_MIN;
    return revision;
}

// Records that the writer was handed the revision; the caller then clears its commit confirmation,
// so only this append's commit retires it.
inline bool checkup_journal_revision_emit(CheckupJournalRevision& r, int64_t target,
                                          int64_t revision) {
    if (revision == INT64_MIN || target != revision) return false;
    r.emitted = target;
    return true;
}

// A DHW-only reset at monotonic hour `restart_bucket` emptied the DHW bucket of every hour
// completed before it. The record for the completed hour `age` hours older than the newest one (the
// pending hour is `current`) must then not carry the current circulation source's identity.
inline constexpr bool checkup_journal_dhw_withheld(bool restart_armed, uint32_t restart_bucket,
                                                   uint32_t current, size_t age) {
    return restart_armed && static_cast<int64_t>(current) - 1 - static_cast<int64_t>(age) <
                                static_cast<int64_t>(restart_bucket);
}

inline constexpr bool checkup_journal_energy_withheld(bool restart_armed, uint32_t restart_bucket,
                                                      uint32_t current, size_t age) {
    return restart_armed && static_cast<int64_t>(current) - 1 - static_cast<int64_t>(age) <
                                static_cast<int64_t>(restart_bucket);
}

// Boot index over checkup records visited newest-first. Every record appended before a record R is
// at most CHECKUP_JOURNAL_REVISION_SPAN hours newer than R, as long as no backward clock step of
// more than one bucket re-latched the labels (checkup_journal_latched_newest); a copy that such a
// step pushed beyond the span is skipped. The newest-sequence bucket (`anchor`) therefore bounds
// the restorable hours to anchor ± SPAN: a restart during a replay (planned shutdown flushes are
// bounded) can leave older-sequence copies beyond the anchor. Keep each hour's first, newest, copy.
// Once a bucket is more than twice the span older than the anchor, nothing earlier can still reach
// the final window, which ends at the newest kept hour.
inline constexpr size_t CHECKUP_JOURNAL_INDEX_CAP =
    2 * static_cast<size_t>(CHECKUP_JOURNAL_REVISION_SPAN) + 1;
static_assert(CHECKUP_JOURNAL_INDEX_CAP <= 64, "one bit per candidate hour");

struct CheckupJournalIndex {
    int64_t  anchor                            = INT64_MIN;
    uint64_t seen                              = 0; // bit (bucket - anchor + SPAN)
    uint8_t  count                             = 0;
    int8_t   offset[CHECKUP_JOURNAL_INDEX_CAP] = {}; // bucket - anchor, in visit order
};

enum class CheckupJournalIndexStep : uint8_t { Keep, Skip, Stop };

inline CheckupJournalIndexStep checkup_journal_index_step(CheckupJournalIndex& ix, int64_t bucket) {
    // Records carry wall-clock hours; a negative bucket was never written by this firmware.
    if (bucket < 0) return CheckupJournalIndexStep::Skip;
    if (ix.anchor == INT64_MIN) ix.anchor = bucket;
    const int64_t span = CHECKUP_JOURNAL_REVISION_SPAN;
    if (bucket < ix.anchor && ix.anchor - bucket > 2 * span) return CheckupJournalIndexStep::Stop;
    if (bucket < ix.anchor ? ix.anchor - bucket > span : bucket - ix.anchor > span)
        return CheckupJournalIndexStep::Skip;
    // One bit per hour of the 45-hour range: `count` can never exceed the offset capacity.
    const int64_t  delta = bucket - ix.anchor;
    const uint64_t bit   = uint64_t{1} << static_cast<unsigned>(delta + span);
    if (ix.seen & bit) return CheckupJournalIndexStep::Skip;
    ix.seen |= bit;
    ix.offset[ix.count++] = static_cast<int8_t>(delta);
    return CheckupJournalIndexStep::Keep;
}

inline int64_t checkup_journal_index_newest(const CheckupJournalIndex& ix) {
    if (!ix.count) return INT64_MIN;
    int8_t newest = ix.offset[0];
    for (size_t i = 1; i < ix.count; ++i)
        if (ix.offset[i] > newest) newest = ix.offset[i];
    return ix.anchor + newest;
}

// Whether kept entry `i` lies in the restorable window ending at the newest kept hour.
inline bool checkup_journal_index_retained(const CheckupJournalIndex& ix, size_t i) {
    if (i >= ix.count) return false;
    return checkup_journal_index_newest(ix) - (ix.anchor + ix.offset[i]) <=
           CHECKUP_JOURNAL_REVISION_SPAN;
}

// ── Intentional-reboot DHW handoff ──────────────────────────────────────────────────────────────
// Separate from the completed-ring seal on purpose.  The normal seal must remain valid through an
// unexpected panic while the open buckets change. The best-effort intentional-restart checkpoint
// is consumed once at startup; applying its compatible filter waits for current-source
// confirmation.
inline constexpr uint32_t CHECKUP_DHW_HANDOFF_MAGIC   = 0x57484443u; // "CDHW" little-endian
inline constexpr uint16_t CHECKUP_DHW_HANDOFF_VERSION = 3;

struct DhwLossHandoffPayload {
    uint32_t      source_fp     = 0; // bound independently from profile and consent
    uint32_t      dhw_source_fp = 0; // bound to the circulation configuration across the restart
    DhwLossCarry  candidate;
    DhwLossBucket pending; // reserved layout field; undated completed counters retire on restart
};

inline uint32_t checkup_dhw_handoff_layout_fingerprint() {
    uint32_t crc = CONFIG_CRC32_INIT;
    crc          = checkup_fp_u32(crc, checkup_layout_fingerprint());
    crc          = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(DhwLossCarry)));
    crc          = checkup_fp_u32(crc, static_cast<uint32_t>(sizeof(DhwLossBucket)));
    crc          = checkup_fp_u32(crc, DHW_LOSS_REBOOT_BLIND_S);
    crc          = checkup_fp_u32(crc, DHW_LOSS_CARRY_SEGMENT);
    crc          = checkup_fp_u32(crc, DHW_LOSS_CARRY_DRAW);
    crc          = checkup_fp_u32(crc, DHW_LOSS_CARRY_DRAW_LIKE);
    crc          = checkup_fp_u32(crc, DHW_LOSS_CARRY_PUMP_ON);
    return config_crc32_final(crc);
}

// Field-wise rather than over raw structs: padding bytes are not evidence and must not decide
// whether a valid handoff survives a compiler update.
inline uint32_t checkup_dhw_handoff_crc(uint32_t model_fp, const DhwLossHandoffPayload& p) {
    uint32_t crc          = CONFIG_CRC32_INIT;
    crc                   = checkup_fp_u32(crc, model_fp);
    crc                   = checkup_fp_u32(crc, p.source_fp);
    crc                   = checkup_fp_u32(crc, p.dhw_source_fp);
    const DhwLossCarry& c = p.candidate;
    crc                   = checkup_fp_u32(crc, c.segment_elapsed_s);
    crc                   = checkup_fp_u32(crc, c.draw_anchor_age_s);
    crc                   = checkup_fp_u32(crc, c.segment_circulation_known_s);
    crc                   = checkup_fp_u32(crc, c.segment_circulation_on_s);
    crc                   = checkup_fp_u32(crc, c.settle_remaining_s);
    crc                   = checkup_fp_u32(crc, c.charge_run_s);
    crc                   = checkup_fp_u32(crc, c.segment_blind_s);
    crc                   = checkup_fp_u32(crc, c.blind_run_s);
    crc                   = checkup_fp_u32(crc, static_cast<uint16_t>(c.segment_start_tenths));
    crc                   = checkup_fp_u32(crc, static_cast<uint16_t>(c.draw_anchor_tenths));
    crc                   = checkup_fp_u32(crc, c.flags);

    const DhwLossBucket& b = p.pending;
    crc                    = checkup_fp_u32(crc, b.observed_s);
    crc                    = checkup_fp_u32(crc, b.circulation_known_s);
    crc                    = checkup_fp_u32(crc, b.circulation_on_s);
    crc                    = checkup_fp_u32(crc, static_cast<uint16_t>(b.max_loss_tenths_k_h));
    crc                    = checkup_fp_u32(crc, b.windows);
    crc                    = checkup_fp_u32(crc, b.high_windows);
    crc                    = checkup_fp_u32(crc, b.high_with_pump);
    crc                    = checkup_fp_u32(crc, b.high_pump_off);
    crc                    = checkup_fp_u32(crc, b.draw_windows);
    crc                    = checkup_fp_u32(crc, b.pump_windows);
    crc                    = checkup_fp_u32(crc, b.quiet_high_windows);
    crc                    = checkup_fp_u32(crc, b.best_aborted_s);
    crc                    = checkup_fp_u32(crc, b.aborts);
    crc                    = checkup_fp_u32(crc, b.abort_reasons);
    return config_crc32_final(crc);
}

inline bool checkup_dhw_handoff_valid(uint32_t magic, uint16_t version, uint32_t layout_fp,
                                      uint32_t model_fp, uint32_t expected_model_fp,
                                      uint32_t stored_crc, const DhwLossHandoffPayload& payload) {
    return magic == CHECKUP_DHW_HANDOFF_MAGIC && version == CHECKUP_DHW_HANDOFF_VERSION &&
           layout_fp == checkup_dhw_handoff_layout_fingerprint() && model_fp != 0 &&
           model_fp == expected_model_fp &&
           stored_crc == checkup_dhw_handoff_crc(model_fp, payload);
}

// Integrity and restoration are separate: a warm image never establishes completed-hour ages.
inline constexpr CheckupRestore checkup_restore_route(CheckupRestore integrity) {
    return integrity == CheckupRestore::Accept || integrity == CheckupRestore::NotCommitted
               ? CheckupRestore::FlashPending
               : integrity;
}

// An explicit source reset starts a new lifecycle in this boot, even if a manual selection
// subsequently names the same profile/link. Consuming the reset must not reload its old hours.
// Initial boot integrity and first automatic detection still permit compatible dated records.
inline constexpr bool checkup_flash_restore_retired(CheckupRestore state) {
    return state == CheckupRestore::ModelChanged;
}

inline bool checkup_journal_identity_matches(const CheckupJournalPayload& p, uint32_t model_fp,
                                             uint32_t source_fp, uint32_t generation) {
    return source_fp != 0 && p.source_fp == source_fp && p.model_fp == model_fp &&
           p.diagnostics_generation == generation;
}

// A changed circulation witness must not throw away unrelated X10A-backed checks. The caller can
// admit the dated record above and substitute an empty DHW bucket when this independent scope
// fails.
inline bool checkup_journal_dhw_identity_matches(const CheckupJournalPayload& p,
                                                 uint32_t                     dhw_source_fp) {
    return dhw_source_fp != 0 && p.dhw_source_fp == dhw_source_fp;
}

// A changed electrical meter/CT/INV identity retires only the energy buckets while preserving
// unrelated checkup and DHW observations.
inline bool checkup_journal_pel_identity_matches(const CheckupJournalPayload& p,
                                                 uint32_t                     pel_source_fp) {
    return pel_source_fp != 0 && p.pel_source_fp == pel_source_fp;
}

// Actual production admission for both stored and current-boot records. A cached startup scope
// and a withdrawn source are expectations, never confirmation; absent clock uses the -1 sentinel.
inline constexpr bool checkup_flash_source_ready(bool confirmed, uint32_t model_fp,
                                                 uint32_t source_fp, bool reset_requested) {
    return confirmed && model_fp != 0 && source_fp != 0 && !reset_requested;
}
inline bool checkup_journal_restore_admits(const CheckupJournalPayload& p, int64_t bucket,
                                           int64_t now_unix_s, bool confirmed, uint32_t model_fp,
                                           uint32_t source_fp, uint32_t generation,
                                           bool reset_requested) {
    return checkup_flash_source_ready(confirmed, model_fp, source_fp, reset_requested) &&
           checkup_journal_identity_matches(p, model_fp, source_fp, generation) &&
           bucket == checkup_journal_bucket(p.end_unix_s) &&
           checkup_journal_in_window(p.end_unix_s, now_unix_s);
}

// Select exactly one admissible record for a retained slot. Current-boot evidence wins only
// while it is itself valid; otherwise the newest valid stored duplicate wins. The restore passes
// no current-boot records here: checkup_journal_choose applies that precedence to the described
// live hours, then asks this selection for the stored duplicate.
inline const CheckupJournalRecord*
checkup_journal_select_slot(int64_t wanted, const CheckupJournalRecord* live, size_t live_count,
                            const CheckupJournalRecord* stored, size_t stored_count,
                            int64_t now_unix_s, bool confirmed, uint32_t model_fp,
                            uint32_t source_fp, uint32_t generation, bool reset_requested,
                            bool& from_flash) {
    from_flash = false;
    if ((!live && live_count) || (!stored && stored_count)) return nullptr;
    auto admits = [&](const CheckupJournalRecord& rec) {
        return rec.bucket == wanted &&
               checkup_journal_restore_admits(rec.payload, rec.bucket, now_unix_s, confirmed,
                                              model_fp, source_fp, generation, reset_requested);
    };
    for (size_t i = 0; i < live_count; ++i)
        if (admits(live[i])) return &live[i];
    for (size_t i = stored_count; i > 0; --i) {
        if (!admits(stored[i - 1])) continue;
        from_flash = true;
        return &stored[i - 1];
    }
    return nullptr;
}

// Positive deadlines are monotonic and independent of the next raster boundary and later SNTP
// corrections. Zero marks gaps. An expired slot keeps its position but has lost its evidence.
inline constexpr int64_t CHECKUP_EXPIRED_SLOT_US = -1;

inline constexpr bool checkup_restored_expired(int64_t expiry_us, int64_t now_us) {
    return expiry_us > 0 && now_us >= expiry_us;
}
inline constexpr int64_t checkup_live_expiry_us(int64_t start_us) {
    if (start_us < 0) return 0;
    return start_us > INT64_MAX - CHECKUP_WINDOW_US ? INT64_MAX : start_us + CHECKUP_WINDOW_US;
}
inline constexpr int64_t checkup_restore_expiry_us(int64_t end_unix_s, int64_t now_unix_s,
                                                   int64_t now_us) {
    if (now_us < 0 || !checkup_journal_in_window(end_unix_s, now_unix_s)) return 0;
    const int64_t remaining_us =
        (static_cast<int64_t>(CHECKUP_RECORD_MAX_AGE_S) - (now_unix_s - end_unix_s)) * 1000000LL;
    return now_us > INT64_MAX - remaining_us ? INT64_MAX : now_us + remaining_us;
}

// ── This boot's completed hours at restoration ───────────────────────────────────────────────────
// A restore that runs late (clock synchronization or source confirmation) can meet hours this boot
// already completed. They compete with stored records without being copied: they sit in the ring
// at consecutive slots, carry consecutive latched labels, and their identity is the current one by
// construction. Four numbers describe all of them.
struct CheckupJournalLiveSpan {
    size_t  count             = 0;         // completed hours of this boot still in the ring
    size_t  oldest_slot       = 0;         // ring slot of the oldest of them
    int64_t newest_label      = INT64_MIN; // latched wall-clock bucket of the newest
    int64_t newest_end_unix_s = -1;        // measured end of the newest, before label clamping
};

inline constexpr int64_t checkup_journal_live_label(const CheckupJournalLiveSpan& live, size_t k) {
    return live.newest_label - static_cast<int64_t>(live.count - 1 - k);
}
inline constexpr int64_t checkup_journal_live_end(const CheckupJournalLiveSpan& live, size_t k) {
    return checkup_journal_end_in_bucket(
        live.newest_end_unix_s - static_cast<int64_t>(live.count - 1 - k) * CHECKUP_DT_S,
        checkup_journal_live_label(live, k));
}
inline constexpr size_t checkup_journal_live_slot(const CheckupJournalLiveSpan& live, size_t k) {
    return (live.oldest_slot + k) % CHECKUP_COMPLETED_BUCKETS;
}

// The live hour labelled `wanted`, or SIZE_MAX. It meets checkup_journal_restore_admits: its
// identity is the expected one, so source readiness, its label and the rolling day decide.
inline constexpr size_t checkup_journal_live_index(const CheckupJournalLiveSpan& live,
                                                   int64_t wanted, int64_t now_unix_s,
                                                   bool confirmed, uint32_t model_fp,
                                                   uint32_t source_fp, bool reset_requested) {
    if (!live.count || live.newest_label == INT64_MIN) return SIZE_MAX;
    const int64_t oldest = live.newest_label - static_cast<int64_t>(live.count - 1);
    if (wanted < oldest || wanted > live.newest_label) return SIZE_MAX;
    const auto    k   = static_cast<size_t>(wanted - oldest);
    const int64_t end = checkup_journal_live_end(live, k);
    return checkup_flash_source_ready(confirmed, model_fp, source_fp, reset_requested) &&
                   wanted == checkup_journal_bucket(end) &&
                   checkup_journal_in_window(end, now_unix_s)
               ? k
               : SIZE_MAX;
}

// What a retained slot restores: the admissible live hour, else the newest admissible stored
// duplicate (checkup_journal_select_slot), else neither, an explicit gap.
struct CheckupJournalChoice {
    size_t                      live   = SIZE_MAX;
    const CheckupJournalRecord* stored = nullptr;
};
inline CheckupJournalChoice
checkup_journal_choose(int64_t wanted, const CheckupJournalLiveSpan& live,
                       const CheckupJournalRecord* stored, size_t stored_count, int64_t now_unix_s,
                       bool confirmed, uint32_t model_fp, uint32_t source_fp, uint32_t generation,
                       bool reset_requested) {
    CheckupJournalChoice c;
    c.live = checkup_journal_live_index(live, wanted, now_unix_s, confirmed, model_fp, source_fp,
                                        reset_requested);
    if (c.live == SIZE_MAX) {
        bool from_flash = false;
        c.stored = checkup_journal_select_slot(wanted, nullptr, 0, stored, stored_count, now_unix_s,
                                               confirmed, model_fp, source_fp, generation,
                                               reset_requested, from_flash);
    }
    return c;
}

struct CheckupJournalSlotTimes {
    int64_t expiry_us[CHECKUP_COMPLETED_BUCKETS] = {};
    // Zero denotes a slot without stored provenance. The largest value marks a stored hour whose
    // date is outside the HTTP timestamp range.
    uint32_t restored_end_unix_s[CHECKUP_COMPLETED_BUCKETS] = {};
};

// Rebuild all three completed-hour rings over [earliest, latest] IN PLACE. Selected live hours
// already hold their buckets, so the window is first laid out where each of them keeps its slot and
// only the other slots receive a stored hour or a gap; clearing the ring first would need every
// live hour copied beforehand. Every slot gets its restore deadline and any restored wall-clock
// end. The arrays are then rotated together so the window's oldest hour sits in slot 0 and `head`
// follows its newest: the layout of a cleared ring refilled in order, which checkup_aggregate,
// dhw_loss_aggregate and working_figure_evaluate assume while a ring is not full. A reversed or
// wider-than-ring window leaves the rings empty and every deadline zero. A circulation or
// electrical-source reconfiguration retires only its own bucket; `dhw_retired` (return value) and
// `energy_retired` tell the caller to restart those independent scopes.
inline constexpr uint16_t CHECKUP_SEL_EMPTY = 0xFFFFu;
inline constexpr uint16_t CHECKUP_SEL_LIVE  = 0xFFFEu;

struct CheckupJournalPlanCtx {
    const CheckupJournalLiveSpan* live;
    const CheckupJournalRecord*   stored;
    size_t                        stored_count;
    int64_t                       earliest;
    int64_t                       now_unix_s;
    uint32_t                      model_fp;
    uint32_t                      source_fp;
    uint32_t                      generation;
    bool                          confirmed;
    bool                          reset_requested;
};

[[gnu::noinline]] inline size_t checkup_journal_plan(uint16_t* sel, size_t n,
                                                     const CheckupJournalPlanCtx& ctx) {
    constexpr size_t kSlots = CHECKUP_COMPLETED_BUCKETS;
    size_t           start  = 0;
    for (size_t j = 0; j < n; ++j) {
        const size_t k = checkup_journal_live_index(
            *ctx.live, ctx.earliest + static_cast<int64_t>(j), ctx.now_unix_s, ctx.confirmed,
            ctx.model_fp, ctx.source_fp, ctx.reset_requested);
        if (k == SIZE_MAX) continue;
        start = (checkup_journal_live_slot(*ctx.live, k) + kSlots - j) % kSlots;
        break;
    }
    for (size_t j = 0; j < n; ++j) {
        const CheckupJournalChoice ch =
            checkup_journal_choose(ctx.earliest + static_cast<int64_t>(j), *ctx.live, ctx.stored,
                                   ctx.stored_count, ctx.now_unix_s, ctx.confirmed, ctx.model_fp,
                                   ctx.source_fp, ctx.generation, ctx.reset_requested);
        if (ch.live != SIZE_MAX) {
            sel[j] = CHECKUP_SEL_LIVE;
        } else if (ch.stored) {
            sel[j] = static_cast<uint16_t>(ch.stored - ctx.stored);
        } else {
            sel[j] = CHECKUP_SEL_EMPTY;
        }
    }
    return start;
}

#if defined(__clang__)
inline constexpr bool CHECKUP_REBUILD_NOEXCEPT = false;
#else
inline constexpr bool CHECKUP_REBUILD_NOEXCEPT = true;
#endif

[[gnu::noinline]] inline void
checkup_reset_gap_slot(CheckupBucket& c, DhwLossBucket& d,
                       EnergyBucket& e) noexcept(CHECKUP_REBUILD_NOEXCEPT) {
    c = CheckupBucket{};
    d = DhwLossBucket{};
    e = EnergyBucket{};
}

#if defined(__GNUC__) && !defined(__clang__) && defined(__XTENSA__)
[[gnu::optimize("no-tree-loop-im")]]
#endif
inline bool checkup_journal_rebuild(
    CheckupRing& ring, DhwLossRing& dhw, CheckupJournalSlotTimes& times,
    const CheckupJournalLiveSpan& live, const CheckupJournalRecord* stored, size_t stored_count,
    int64_t earliest, int64_t latest, int64_t now_unix_s, int64_t now_us, bool confirmed,
    uint32_t model_fp, uint32_t source_fp, uint32_t generation, bool reset_requested,
    uint32_t dhw_source_fp, bool dhw_reset_requested, EnergyRing& energy, uint32_t pel_source_fp,
    bool energy_reset_requested, bool& energy_retired) noexcept(CHECKUP_REBUILD_NOEXCEPT) {
    constexpr size_t   kSlots              = CHECKUP_COMPLETED_BUCKETS;
    constexpr uint16_t kSelEmpty           = CHECKUP_SEL_EMPTY;
    constexpr uint16_t kSelLive            = CHECKUP_SEL_LIVE;
    auto&              expiry_us           = times.expiry_us;
    auto&              restored_end_unix_s = times.restored_end_unix_s;
    const size_t       n = latest >= earliest && latest - earliest < static_cast<int64_t>(kSlots)
                               ? static_cast<size_t>(latest - earliest) + 1
                               : 0;
    uint16_t           sel[kSlots];
    size_t             start = 0;
    {
        const CheckupJournalPlanCtx ctx{&live,      stored,         stored_count, earliest,
                                        now_unix_s, model_fp,       source_fp,    generation,
                                        confirmed,  reset_requested};
        start = checkup_journal_plan(sel, n, ctx);
    }
    bool dhw_retired = false;
    energy_retired   = false;
    for (size_t j = 0; j < kSlots; ++j) {
        const size_t p         = (start + j) % kSlots;
        restored_end_unix_s[p] = 0;
        CheckupJournalChoice c;
        if (j < n && sel[j] != kSelEmpty) {
            if (sel[j] == kSelLive)
                c.live = 0;
            else
                c.stored = &stored[sel[j]];
        }
        if (c.live !=
            SIZE_MAX) { // already in slot p, under the current circulation/energy identity
            if (dhw_reset_requested || !dhw_source_fp) {
                dhw.buf[p]  = DhwLossBucket{};
                dhw_retired = true;
            }
            if (energy_reset_requested || !pel_source_fp) {
                energy.buf[p]  = EnergyBucket{};
                energy_retired = true;
            }
            // Keep the boot-local deadline or its gap/expired marker. The wall label used to
            // select this slot may have clamped its end into a different hour.
        } else if (c.stored) {
            const bool keep_dhw = !dhw_reset_requested && checkup_journal_dhw_identity_matches(
                                                              c.stored->payload, dhw_source_fp);
            const bool keep_energy =
                !energy_reset_requested &&
                checkup_journal_pel_identity_matches(c.stored->payload, pel_source_fp);
            ring.buf[p]    = c.stored->payload.checkup;
            dhw.buf[p]     = keep_dhw ? c.stored->payload.dhw : DhwLossBucket{};
            energy.buf[p]  = keep_energy ? c.stored->payload.energy : EnergyBucket{};
            dhw_retired    = dhw_retired || !keep_dhw;
            energy_retired = energy_retired || !keep_energy;
            expiry_us[p] =
                checkup_restore_expiry_us(c.stored->payload.end_unix_s, now_unix_s, now_us);
            const int64_t end = c.stored->payload.end_unix_s;
            restored_end_unix_s[p] =
                end > 0 && end < UINT32_MAX ? static_cast<uint32_t>(end) : UINT32_MAX;
        } else {
            checkup_reset_gap_slot(ring.buf[p], dhw.buf[p], energy.buf[p]);
            expiry_us[p] = 0;
        }
    }
    std::rotate(ring.buf, ring.buf + start, ring.buf + kSlots);
    std::rotate(dhw.buf, dhw.buf + start, dhw.buf + kSlots);
    std::rotate(energy.buf, energy.buf + start, energy.buf + kSlots);
    std::rotate(expiry_us, expiry_us + start, expiry_us + kSlots);
    std::rotate(restored_end_unix_s, restored_end_unix_s + start, restored_end_unix_s + kSlots);
    ring.count = dhw.count = energy.count = static_cast<uint8_t>(n);
    ring.head = dhw.head = energy.head = static_cast<uint8_t>(n % kSlots);
    return dhw_retired;
}
} // namespace daik::logic
