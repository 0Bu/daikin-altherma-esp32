// Heat-pump poll engine. One task owns the X10A UART; each cycle it queries the active
// profile's registers, decodes the values, and publishes them to a thread-safe cache.
#include "hp_poll.hpp"
#include "checkup.hpp"
#include "state_dwell.hpp"
#include "config.hpp"
#include "logic/task_failure.hpp"
#include "def/overlay.hpp"
#include "def/registry.hpp"
#include "diag_log.hpp"
#include "hp_comm.hpp"
#include "hp_convert.hpp"
#include "heap_guard.hpp"
#include "hp_detect.hpp"
#include "history.hpp"
#include "stack_watch.hpp"
#include "logic/availability.hpp"
#include "logic/conv_override.hpp"
#include "logic/convert.hpp"
#include "logic/crc.hpp"
#include "logic/detect.hpp"    // detect_commit_no_match — the rule poll_detect applies to an empty match
#include "logic/detect_backoff.hpp"
#include "logic/feature_gate.hpp"
#include "logic/fault_state.hpp"
#include "logic/hexdump.hpp"
#include "logic/history.hpp"   // history_parse_tenths — the SAME parse history.cpp applies to the witness
#include "logic/history_persist.hpp"  // source identity fingerprint for durable X10A history
#include "logic/mqtt_group.hpp" // allocation-free grouped JSON probe/copy over the committed cache
#include "logic/mqtt_publish_gate.hpp" // one age boundary for MQTT and HTTP X10A observations
#include "logic/ou_stale.hpp"
#include "logic/ota_quiesce.hpp"
#include "logic/raw_capture.hpp"
#include "logic/refrigerant_service.hpp"
#include "logic/x10a_snapshot.hpp"
#include "http_handlers.hpp"
#include "ota_update.hpp"

#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "task_config.hpp"   // TASK_PRIO_* — the firmware-wide priority table
#include "freertos/semphr.h"
#include "rtos_guard.hpp"   // SemGuard — the ONE unwind-safe mutex guard
#include "freertos/task.h"
#include <atomic>
#include <cstdio>
#include <exception>
#include <new>
#include <utility>
#include <vector>

namespace daik {

static SemaphoreHandle_t        s_mtx = nullptr;
static StaticSemaphore_t        s_mtx_storage;
static std::vector<CachedValue> s_cache;
static const char*              s_cache_profile = "";  // static def::Profile::id, guarded by s_mtx
static uint64_t                 s_cache_identity_fp = 0; // same committed source, guarded by s_mtx
static uint32_t                 s_cache_revision = 0; // every cache/reconfigure commit, guarded by s_mtx
static uint32_t                          s_cache_source_generation = 0;
static HpStats               s_stats;
static int64_t               s_last_ok_us = -1;
static logic::RefrigerantServiceTracker  s_refrigerant_service;
static logic::RefrigerantServiceCoverage s_refrigerant_service_coverage;
// Poll-task-only fixed scratch. Keeping these objects static is deliberate: the live task has
// historically reached only ~520 B of stack headroom, so an observation feature must not spend
// another ~100 B in poll_task's inlined poll_once frame every second. No other task reads them.
static logic::RefrigerantServiceCoverage s_refrigerant_service_cycle_coverage;
static logic::RefrigerantServiceSample   s_refrigerant_service_cycle_sample;
static logic::HistoryDerivedCoverage     s_history_cycle_coverage;
static CheckupProfileLayout              s_detection_checkup_layout;
static uint8_t                           s_refrigerant_service_seen_registers[32];

// Auto-detect backoff state — poll-task-owned, RAM only (model/detection is never persisted: it is
// re-derived every boot). s_next_detect_us gates the next silent-bus sweep on the monotonic clock;
// s_detect_reset is the httpd->poll one-shot that forces a fast re-detect after POST /detect or
// POST /set_hp (cross-task, so it MUST be atomic, not a plain bool). See logic/detect_backoff.hpp.
static DetectBackoff         s_backoff;
static int64_t               s_next_detect_us = 0;
static std::atomic<bool>     s_detect_reset{false};

// Free-register-probe hand-off (hp_poll.hpp → hp_probe_run).
//
//   s_probe_gate    — ONE submitter at a time. Taken with zero timeout, so a second concurrent
//                     request is answered Busy immediately rather than queueing behind a bus that
//                     only serves one probe per second anyway.
//   s_probe_pending — the request: a TICKET packed above the register byte, 0 = none. Atomic
//                     because it crosses tasks.
//   s_probe_done    — the completion signal. A binary semaphore rather than a flag+poll: the httpd
//                     task must BLOCK (it is waiting on a physical round-trip up to a poll interval
//                     away), and spinning there would burn the one task with the deepest stack.
//   s_probe_reply / s_probe_reply_ticket — the answer and WHOSE it is.
//
// THE TICKET IS NOT BOOKKEEPING, it is the correctness argument. The gate serialises submitters,
// but it does NOT serialise a submitter against the poll task: a caller whose 3 s ran out releases
// the gate and walks away while the poll task may already be inside its 300 ms round-trip. Without
// a ticket the next caller would then (a) have its own register overwritten by the abandoned
// service's slot reset, and (b) be woken by that service's give and read the PREVIOUS register's
// reply as its own — the exact failure this feature exists to prevent, one layer up: a confident
// answer about a page nobody asked for. So the reply is stamped, the submitter accepts only its
// own stamp, and the poll task withdraws the request with a compare-exchange that clears only the
// request it actually served.
static SemaphoreHandle_t      s_probe_gate = nullptr;
static SemaphoreHandle_t      s_probe_done = nullptr;
static StaticSemaphore_t      s_probe_gate_storage;
static StaticSemaphore_t      s_probe_done_storage;
static std::atomic<uint32_t>  s_probe_pending{0};        // ticket << 8 | reg, 0 = no request
static std::atomic<uint32_t>  s_probe_ticket{0};         // last ticket handed out
static std::atomic<uint32_t>  s_probe_reply_ticket{0};   // whose answer s_probe_reply holds
static HpProbeReply           s_probe_reply;

// Poll cycles the OOM guard below dropped (legacy-380, hp_poll.hpp → hp_skipped_cycles). Written
// from the catch handler and read from the MQTT publish task, so it is atomic; relaxed is enough
// because nothing is ordered against it and a reader one cycle behind is reading a counter that
// moves once a second at worst. Not in s_stats: that mutex must not be taken on the path out of an
// OOM.
static std::atomic<uint32_t> s_cycles_skipped{0};
static std::atomic<uint32_t> s_target_generation{1};
static std::atomic<uint32_t> s_cache_generation{1};
static std::atomic<bool>     s_poll_task_running{false};
static std::atomic<bool>     s_network_quiesced{false};

// Consecutive bus-answering sweeps that matched no profile. Poll-task-owned, RAM only, like the
// backoff above. Falling back to `generic` costs ~46 rows including every derived figure, so it
// waits for corroboration rather than acting on one sweep (detect_commit_no_match, legacy-214).
static int                   s_no_match = 0;
static int                   s_incomplete_detect = 0;
static std::string           s_incomplete_profile;

// Raw page-dump budget for the RUNNING compressor (logic/raw_capture.hpp) — poll-task-owned, RAM
// only, never refilled within a boot. The detect-pass dump in hp_detect.cpp captures the same pages
// at REST; this one supplied legacy-194's decisive running-state evidence and remains available for
// the next converter/layout mismatch.
static logic::RawCaptureState s_raw_capture;
static uint32_t               s_raw_capture_generation = 0;

// The CROSS-PAGE saturation witness, carried from the PREVIOUS cycle (logic/availability.hpp).
// Poll-task-owned, RAM only, no mutex: poll_once() runs on poll_task alone and nothing else reads
// this.
//
// It has to be carried because the sweep reads pages in table order and the witness page (0x62,
// hydronic) comes AFTER the page it judges (0x20, outdoor) — so this cycle's witness does not exist
// yet when the outdoor rows decode. The three ways out were: read the witness page twice (a second
// bus round-trip every cycle, on the one resource this firmware is careful with), restructure the
// sweep into read-all-then-decode (moves every row's verdict out of value_available() and into a
// post-pass, so hp_poll and mqtt_ha could disagree about a row set — the one thing
// row_publishable() exists to prevent), or accept a witness that is one cycle old. The last is
// nearly free and the witness is reused only from the preceding completed sweep, within the
// existing 15 s source-age boundary. Wire time and scheduling gaps mean a cycle is not necessarily
// one second.
//
// It EXPIRES rather than persisting: every cycle overwrites it with what that cycle captured, so a
// witness page that stops answering leaves a default-constructed (ok=false) value. Unread cycles
// also retire it. Its timestamp is the pressure observation, not the later cache commit.
static SaturationWitness      s_sat_witness;
static uint32_t               s_sat_witness_generation = 0;  // poll-task-owned
static int64_t                s_sat_witness_us         = -1;

// When the compressor witness last read as stopped, and -1 once it reads as running: what a sweep
// without a readable speed is judged against (logic/ou_stale.hpp). Poll-task-owned, and bound by
// the same age limit as above.
static uint32_t s_rps_stopped_generation = 0;
static int64_t  s_rps_stopped_us         = -1;

static void retire_saturation_witness() noexcept {
    s_sat_witness            = SaturationWitness{};
    s_sat_witness_generation = 0;
    s_sat_witness_us         = -1;
}

static void reset_detect_confirmation() noexcept {
    s_no_match          = 0;
    s_incomplete_detect = 0;
    s_incomplete_profile.clear();
}

// RAII guard around s_mtx (same idiom as config.cpp), used by every take in this file. It matters
// most for the readers: they copy std::strings OUT of s_stats/s_cache under the lock, so they can
// throw std::bad_alloc mid-critical-section. Releasing on unwind makes that a skipped read (every
// caller guards — the HTTP handlers via handle_all, status_led_task/mqtt_task via their own)
// instead of a mutex left held, which would block the poll task on its next commit and
// wedge the device into a watchdog reboot — defeating poll_task's guard. The writers' commits are
// non-allocating and cannot throw, but they take it through Lock as well: it costs nothing, and it
// keeps a later edit that adds an allocating field to a commit from silently reintroducing the bug.
namespace {
// The ONE unwind-safe mutex guard, shared by every file in this firmware (main/rtos_guard.hpp).
// This used to be a private copy here; nine of them had drifted into two different shapes.
using Lock = SemGuard;
}  // namespace

static const CachedValue* refrigerant_service_find(const CachedValue* values, size_t count,
                                                   uint8_t reg, uint8_t off, int conv) {
    if (!values) return nullptr;
    for (size_t i = 0; i < count; i++)
        if (values[i].reg == reg && values[i].off == off && values[i].conv == conv)
            return &values[i];
    return nullptr;
}

static bool refrigerant_service_reading(const CachedValue* values, size_t count,
                                        uint8_t reg, uint8_t off, int conv, int& tenths) {
    const CachedValue* v = refrigerant_service_find(values, count, reg, off, conv);
    return v && !v->held && logic::history_parse_tenths(v->value.c_str(), tenths);
}

static bool refrigerant_service_unique_reading(const CachedValue* values, size_t count, uint8_t reg,
                                               uint8_t off, int conv, int& tenths) {
    if (!values) return false;
    const CachedValue* match   = nullptr;
    int                matches = 0;
    for (size_t i = 0; i < count; i++) {
        if (values[i].reg == reg && values[i].off == off && values[i].conv == conv) {
            match = &values[i];
            matches++;
        }
    }
    return matches == 1 && match && !match->held && !match->held_unknown &&
           logic::history_parse_tenths(match->value.c_str(), tenths);
}

static void refrigerant_service_flag(const CachedValue* values, size_t count,
                                     uint8_t reg, uint8_t off, int conv,
                                     bool& known, bool& on) {
    int value = 0;
    known = refrigerant_service_reading(values, count, reg, off, conv, value);
    on = known && value > 0;
}

static void refrigerant_service_sample(
    const CachedValue* values, size_t count, bool rps_known, bool rps_running,
    const logic::RefrigerantServiceCoverage& coverage,
    logic::RefrigerantServiceSample& s) {
    s = logic::RefrigerantServiceSample{};
    int value = 0;
    s.rps_known = rps_known && refrigerant_service_reading(values, count, 0x30, 0, 152, value);
    s.rps_running = s.rps_known && rps_running;
    s.rps_tenths = value;

    const CachedValue* mode = refrigerant_service_find(values, count, 0x60, 2, 315);
    if (mode && !mode->held)
        s.mode = logic::refrigerant_service_mode_from_text(mode->value.c_str());
    refrigerant_service_flag(values, count, 0x60, 12, 306, s.valve_known, s.valve_dhw);
    refrigerant_service_flag(values, count, 0x10, 1, 304, s.defrost_known, s.defrost_on);
    refrigerant_service_flag(values, count, 0x10, 1, 306, s.restart_known, s.restart_on);
    refrigerant_service_flag(values, count, 0x10, 1, 305, s.startup_known, s.startup_on);
    refrigerant_service_flag(values, count, 0x10, 1, 303, s.oil_return_known, s.oil_return_on);
    refrigerant_service_flag(values, count, 0x10, 1, 302,
                             s.pressure_equalizing_known, s.pressure_equalizing_on);

    uint8_t fault_rows_read = 0;
    for (size_t i = 0; values && i < count; i++) {
        if (values[i].conv != 203 || values[i].held) continue;
        const FaultClass fault = fault_class_from_text(values[i].value.c_str());
        if (fault == FaultClass::Unknown) continue;
        if (fault_rows_read < UINT8_MAX) fault_rows_read++;
        if (fault != FaultClass::Normal) s.fault_active = true;
    }
    s.fault_known = coverage.fault_rows > 0 && fault_rows_read == coverage.fault_rows;

    s.discharge_ok = refrigerant_service_reading(values, count, 0x20, 4, 105,
                                                  s.discharge_tenths);
    s.suction_ok = refrigerant_service_reading(values, count, 0x20, 6, 105,
                                                s.suction_tenths);
    s.liquid_ok = refrigerant_service_reading(values, count, 0x20, 10, 105,
                                               s.liquid_tenths);
    s.eev_ok = refrigerant_service_reading(values, count, 0x30, 3, 151, s.eev_tenths);
    // The profile's ONE high-side sensor, chosen by coverage rather than by which page answered:
    // a lost page leaves the side missing instead of splicing in the other transducer. Water
    // pressure is at 0x62/11 and can never be selected.
    const auto high = logic::refrigerant_service_high_pressure_row(coverage);
    s.high_pressure_ok =
        high.available &&
        refrigerant_service_reading(values, count, high.reg, high.off, 105, s.high_pressure_tenths);
    // An unpaired 0x20/14 row has no established pressure side: never read as the low side.
    s.low_pressure_ok =
        coverage.low_pressure &&
        refrigerant_service_reading(values, count, 0x20, 14, 105, s.low_pressure_tenths);
    s.outdoor_air_ok = refrigerant_service_reading(values, count, 0x20, 0, 105,
                                                    s.outdoor_air_tenths);
    s.outdoor_hx_ok = refrigerant_service_reading(values, count, 0x20, 2, 105,
                                                   s.outdoor_hx_tenths);
    const auto high_sat = logic::refrigerant_service_high_sat_row(coverage);
    s.high_sat_ok       = high_sat.available &&
                    refrigerant_service_unique_reading(values, count, high_sat.reg, high_sat.off,
                                                       405, s.high_sat_tenths);
    const auto low_sat = logic::refrigerant_service_low_sat_row(coverage);
    s.low_sat_ok = low_sat.available && refrigerant_service_unique_reading(values, count, 0x20, 14,
                                                                           405, s.low_sat_tenths);
    s.water_lwt_ok =
        coverage.water_lwt_rows == 1 &&
        refrigerant_service_unique_reading(values, count, 0x61, 2, 105, s.water_lwt_tenths);
    s.liquid_indoor_ok =
        coverage.liquid_indoor_rows == 1 &&
        refrigerant_service_unique_reading(values, count, 0x61, 6, 105, s.liquid_indoor_tenths);
}

static void refrigerant_service_record_poll_gap(uint32_t generation) {
    if (!s_mtx) return;
    Lock lk(s_mtx);
    if (s_target_generation.load(std::memory_order_acquire) != generation) return;
    logic::refrigerant_service_record_poll_gap(s_refrigerant_service, esp_timer_get_time(),
                                               generation);
}

static void checkup_record_poll_gap(uint32_t generation, bool profile_confirmed = false) {
    static constexpr logic::CheckupCoverage kEmptyCoverage{};
    checkup_record(nullptr, 0, false, false, kEmptyCoverage, generation, checkup_consent_epoch(),
                   profile_confirmed);
}

// Overlay sweep locals with the task's other branches instead of stacking both frames. The
// target stack gate rejects an outlined sweep, including optimizer-generated clones.
[[gnu::always_inline]] inline static void poll_once() {
    // Only the polling task owns this timestamp, including across its blocking register reads.
    static int64_t sweep_started_us;
    sweep_started_us                = esp_timer_get_time();
    const uint32_t consent_epoch    = checkup_consent_epoch();
    const uint32_t cycle_generation = hp_poll_generation();
    const Config&  c                = config();
    // The task-level branch is advisory: /detect can switch a concrete profile to "auto" after
    // that decision but before this function captures its own stable config snapshot. Refuse that
    // stale entry before profile lookup or UART work; a later switch is caught by the generation
    // barrier at commit time.
    if (c.profile == "auto") {
        retire_saturation_witness();
        return;
    }
    const auto&   prof = def::lookup(c.profile.c_str());
    // The generated rows plus every applicable hand-written overlay block (def/overlay.hpp). Everything below
    // iterates the VIEW; `prof` survives only for the two calls that need a flat contiguous array
    // (see the profile_refrigerant comment below).
    const auto    view = def::resolved(prof);
    // The BASE table, not the view: this scans for the profile's refrigerant row to pick the
    // conv-405 saturation curve, and the overlay blocks carry no pressure or conv-405 row —
    // static_asserts in def/overlay.hpp pin that, so this stays correct rather than merely true
    // today. Same reasoning for the table handed to hp_format() below.
    const int              rtype = profile_refrigerant(prof.values, prof.count);
    logic::CheckupCoverage checkup_coverage;
    auto&                  service_coverage = s_refrigerant_service_cycle_coverage;
    auto&                  history_coverage = s_history_cycle_coverage;
    service_coverage                        = logic::RefrigerantServiceCoverage{};
    history_coverage                        = logic::HistoryDerivedCoverage{};
    for (uint8_t& value : s_refrigerant_service_seen_registers) value = 0;
    uint32_t service_register_count = 0;
    for (size_t i = 0; i < view.count(); i++) {
        if (!row_publishable(view[i])) continue;
        const ValueDef row                  = logic::adjudicated(view, i);
        const uint8_t  service_register_bit = static_cast<uint8_t>(1U << (row.reg & 7U));
        if (!(s_refrigerant_service_seen_registers[row.reg >> 3U] & service_register_bit)) {
            s_refrigerant_service_seen_registers[row.reg >> 3U] |= service_register_bit;
            service_register_count++;
        }
        logic::checkup_cover_row(checkup_coverage, row.reg, row.offset, row.conv, row.label);
        logic::refrigerant_service_cover_row(service_coverage, row.reg, row.offset, row.conv,
                                             row.label, logic::fg_is_refrigerant_pressure(view, i));
        logic::history_cover_derived_row(history_coverage, row.label, unit_for_row(row), row.reg,
                                         row.offset, row.conv);
    }
    logic::refrigerant_service_cover_refrigerant(service_coverage, rtype);
    history_set_derived_coverage(history_coverage);
    // A healthy gap is the fixed sleep plus at most one transport timeout per queried page.  A
    // second poll interval is deliberate scheduling margin; unlike the former universal 3 s rule,
    // this scales with the actual profile and cannot punish a valid large sweep for having more pages.
    const int64_t service_max_gap_us =
        static_cast<int64_t>(2 * POLL_INTERVAL_S) * 1000000LL +
        static_cast<int64_t>(service_register_count) * HP_QUERY_TIMEOUT_US;
    // If the UART can't be brought up on these pins, do NOT sweep: every hp_query would then read an
    // uninstalled driver and report a missing reply per register. Name the real local cause once and
    // keep the last good cache. (validate()/config_load now reject
    // reserved pins, so this is a belt-and-braces guard rather than the common path.)
    if (!hp_uart_init(c.rx_pin, c.tx_pin)) {
        retire_saturation_witness();
        checkup_record(nullptr, 0, false, false, checkup_coverage, cycle_generation, consent_epoch);
        dwell_record(nullptr, 0, cycle_generation); // a cycle went by unread: blind, not unchanged
        char eb[48];
        snprintf(eb, sizeof(eb), "UART init failed (rx=%d tx=%d)", c.rx_pin, c.tx_pin);
        std::string err = eb;                              // built before the lock (allocates)
        {
            Lock lk(s_mtx);
            if (s_target_generation.load(std::memory_order_acquire) == cycle_generation) {
                s_stats.connected = false;
                s_stats.last_error.swap(err);              // noexcept — see the commit below
                s_refrigerant_service_coverage = service_coverage;
                s_refrigerant_service.max_gap_us = service_max_gap_us;
                s_refrigerant_service.coverage_evaluated = true;
                s_refrigerant_service.special_phases_known =
                    logic::refrigerant_service_special_phases_known(service_coverage);
                logic::refrigerant_service_record_poll_gap(
                    s_refrigerant_service, esp_timer_get_time(), cycle_generation);
            }
        }
        return;
    }

    std::vector<CachedValue> fresh;
    fresh.reserve(
        def::MAX_RESOLVED_PROFILE_ROWS); // match boot-pinned s_cache capacity for in-place commit
                                         // instead of ~log2(count) grow/free pairs + the transient
                                         // old+new buffer coexistence — lowers peak on the WIRED
                                         // path too. Still under poll_task's try/catch, so an OOM
                                         // here remains a skipped cycle.
    bool      any_ok = false;
    int       regs   = 0;
    uint8_t   seen[256] = {0};

    // Stat deltas are staged in locals and folded into s_stats under s_mtx at the end of the cycle.
    // NOTHING in the sweep may touch s_stats directly: hp_stats() readers (MQTT heartbeat, /status,
    // the status LED) copy it under the mutex, and an unlocked last_error assignment would
    // free the old std::string buffer while a reader is copying it — use-after-free on a flaky bus,
    // where this path runs every second.
    uint32_t    d_rx_ok = 0, d_rx_fail = 0, d_timeout = 0, d_crc = 0;
    std::string err;                                                   // last error text, if any

    // Raw payloads of the two pages whose LAYOUT is still an open question, kept for the run-time
    // dump below (see logic/raw_capture.hpp). Stack-resident and tiny; only written when the page
    // answers this cycle, so a page that went silent yields no dump rather than a stale one.
    uint8_t raw10[32]; int raw10_len = -1;
    uint8_t raw20[32]; int raw20_len = -1;

    // This cycle's saturation witness, captured as the witness page goes by and published to the
    // carry at the end of the sweep. The rows decoded THIS cycle are judged against the PREVIOUS
    // cycle's value (see s_sat_witness) — the witness page is read after the page it judges.
    SaturationWitness sat_in =
        s_sat_witness_generation == cycle_generation ? s_sat_witness : SaturationWitness{};
    SaturationWitness       sat_out;                  // default: not captured -> next cycle fails open
    int64_t                 sat_out_us = -1;
    // The BASE table, like rtype above: the witness is a generated pressure row and the overlays
    // carry no conv-405 row (def/overlay.hpp's static_asserts pin that).
    const bool has_sat_witness_row =
        profile_has_saturation_witness(prof.values, prof.count);

    for (size_t i = 0; i < view.count(); i++) {
        // Unpublishable rows never contribute a queryable register: a page whose rows are ALL
        // unpublishable is not read at all, saving one bus round-trip per cycle. The page still
        // counts toward the profile's DETECTION signature (def/signatures.hpp reads every row), which
        // is exactly why such a row is kept rather than deleted. Two reasons a row lands here — the
        // generator's detect-only flag and the availability ledger's Unproven verdict — and
        // row_publishable() is the one predicate that composes them, so this loop, the decode loop
        // below and mqtt_ha's discovery cannot disagree about the row set.
        if (!row_publishable(view[i])) continue;
        uint8_t reg = view[i].reg;
        if (seen[reg]) continue;
        seen[reg] = 1;
        regs++;
        // Feed the watchdog once per register: each hp_query blocks up to its serial timeout, so a
        // silent bus makes the whole sweep take (regs × timeout). Resetting per read keeps a
        // slow-but-progressing sweep from ever looking like a hang — only a genuinely stuck read trips.
        esp_task_wdt_reset();

        uint8_t             buf[64];
        const HpQueryResult query = hp_query_detailed(reg, c.proto, buf, sizeof(buf));
        if (query.kind != HpReplyKind::Ok) {
            d_rx_fail++;
            if (hp_reply_is_timeout(query.kind))
                d_timeout++;
            else if (query.kind == HpReplyKind::BadCrc)
                d_crc++;
            char eb[48];
            snprintf(eb, sizeof(eb), "reg 0x%02X %s", reg, hp_reply_error_name(query.kind));
            err = eb;
            continue;
        }
        const int n = query.received;
        d_rx_ok++;
        any_ok = true;
        const int      poff    = payload_offset(c.proto);
        const int      paylen  = n - poff - 1;                 // minus header, minus CRC byte
        const uint8_t* payload = buf + poff;
        // Stash the raw bytes of the two pages the run-time dump is about. Copied rather than
        // re-queried later: a second read would be a different instant, and the whole point is the
        // bytes BEHIND the decoded values this same cycle produced.
        if (reg == 0x10 || reg == 0x20) {
            uint8_t*   dst = (reg == 0x10) ? raw10 : raw20;
            int&       len = (reg == 0x10) ? raw10_len : raw20_len;
            const int  cap = paylen < 32 ? paylen : 32;
            for (int b = 0; b < cap; b++) dst[b] = payload[b];
            len = paylen;
        }

        // Capture the CROSS-PAGE saturation witness as its page goes by, for the NEXT cycle's
        // page-0x20 rows (logic/availability.hpp). Decoded through the ordinary converter with this
        // profile's own refrigerant curve, so the witness is the same number the row publishes —
        // never a second, looser decode of the same bytes. conv 405 refuses kgf/cm²G <= 0, so a
        // unit whose pressure sensor does not report leaves r.ok false and the witness stays
        // absent. GATED on the profile declaring the row: on a model that does not, these bytes are
        // whatever that model puts there, and a witness read off them would be invented.
        if (reg == SAT_WITNESS_REG && has_sat_witness_row &&
            SAT_WITNESS_OFFSET + 2 <= paylen) {
            const ValueDef w{SAT_WITNESS_REG, SAT_WITNESS_OFFSET, SAT_WITNESS_CONV, 2, 1, "sat"};
            const Reading  r = convert(w, payload + SAT_WITNESS_OFFSET, rtype);
            if (r.ok && !r.unimpl) {
                sat_out.ok     = true;
                sat_out.temp_c = r.value;
                sat_out_us     = esp_timer_get_time();
            }
        }

        // Judge freshness at use, after this register's wire wait. A long sweep cannot extend
        // the previous pressure observation by stamping it with the current cache commit time.
        if (!x10a_source_time_is_recent(esp_timer_get_time(), s_sat_witness_us))
            sat_in = SaturationWitness{};

        for (size_t k = 0; k < view.count(); k++) {
            if (view[k].reg != reg) continue;
            if (!row_publishable(view[k])) continue;   // decoded for nobody (see the loop above)
            // The row as it is actually encoded on the wire, not as the generator labelled it
            // (logic/conv_override.hpp). Applied HERE, at the point the row enters the pipeline, so
            // the decode, the cached converter id and everything downstream that keys on it —
            // published_kind, conv_is_binary, display_decimals — cannot disagree about one row.
            const ValueDef def = logic::adjudicated(view, k);
            CachedValue cv;
            cv.label = def.label;
            cv.unit  = unit_for_row(def);
            cv.reg   = def.reg;
            cv.off   = def.offset;
            cv.conv  = def.conv;
            std::string val;
            // The whole table goes along: reading_plausible needs it to tell a refrigerant pressure
            // (0 bar impossible) from the water one (0 bar = a drained system, and real). The BASE
            // table is the right argument here — see the profile_refrigerant note above.
            if (hp_format(def, payload, paylen, rtype, val, prof.values, prof.count, sat_in))
                cv.value = std::move(val);
            fresh.push_back(std::move(cv));
        }
    }

    // Publish this cycle's capture for the next one. Unconditional, so a witness page that went
    // silent expires within one cycle instead of authorizing a withholding forever.
    // ── SOURCE freshness: which of these readings is the outdoor unit still measuring?
    // ──────────── The outdoor unit refreshes its OWN pages (0x20 sensors, 0x21 inverter) only
    // while it RUNS; stopped, it answers with the last run's numbers (logic/ou_stale.hpp,
    // measured). The web UI has applied that rule since v1.0.13 — the FIRMWARE had not, so the MQTT
    // state topic kept republishing the last run's outdoor air in a freshly-timestamped payload,
    // and legacy-209 measured the consequence against a HomeHub reference: exact agreement at every
    // point while the compressor ran, a mean 1.19 K (max 2.0 K) error over the 195 points while it
    // rested.
    //
    // A held value is MARKED, not dropped. history.cpp needs the number to distinguish HELD_OVER
    // from NO_READING (a gap in the chart for the right reason), and the browser already renders
    // "—" on its own. What the mark buys is the MQTT bridge withholding it — a consumer that has no
    // compressor state cannot make that call for itself.
    // The parse is logic/history.hpp's own history_parse_tenths, not a local strtod: history.cpp
    // asks the same question of the same string one call later (its trends distinguish HELD_OVER
    // from NO_READING), and two parses that disagree about, say, a nonnumeric witness value would
    // make the trend ring and the MQTT bridge blank different rows. One function, one answer.
    bool rps_known = false, rps_running = false;
    for (const auto& cv : fresh) {
        if (!logic::ou_is_rps_witness(cv.label, cv.reg)) continue;
        int rps_tenths = 0;
        if (logic::history_parse_tenths(cv.value.c_str(), rps_tenths)) {
            rps_known   = true;                        // absent/unreadable stays UNKNOWN, not stopped
            rps_running = rps_tenths > 0;
        }
        break;
    }
    const int64_t witness_now_us   = esp_timer_get_time();
    const bool    recently_stopped = s_rps_stopped_generation == cycle_generation &&
                                  x10a_source_time_is_recent(witness_now_us, s_rps_stopped_us);
    if (rps_known) {
        s_rps_stopped_us         = rps_running ? -1 : witness_now_us;
        s_rps_stopped_generation = cycle_generation;
    }
    for (auto& cv : fresh) {
        cv.held         = logic::ou_reading_held_over(cv.reg, rps_known, rps_running);
        cv.held_unknown = logic::ou_reading_held_unknown(cv.reg, rps_known);
        // Non-allocating: the row stays, as for a value that failed to decode.
        if (logic::ou_reading_dropped(cv.reg, rps_known, recently_stopped)) cv.value.clear();
    }
    const logic::OuFreshness ou_freshness = logic::ou_unit_freshness(rps_known, rps_running);
    refrigerant_service_sample(fresh.data(), fresh.size(), rps_known, rps_running,
                               service_coverage, s_refrigerant_service_cycle_sample);

    // ── RAW page bytes WHILE THE COMPRESSOR RUNS (legacy-194 evidence, added by legacy-209)
    // ─────────────────── This supplied the wire evidence that separated legacy-194's wrong
    // converter scale from a wrong offset; hp_detect.cpp alone had covered only rest-state frames.
    // Keep the bounded running-state sampler for future converter/layout mismatches without
    // flooding the 6 KB diag ring.
    if (hp_poll_generation_matches(cycle_generation) &&
        s_raw_capture_generation != cycle_generation) {
        s_raw_capture            = logic::RawCaptureState{};
        s_raw_capture_generation = cycle_generation;
    }
    if (hp_poll_generation_matches(cycle_generation) &&
        logic::raw_capture_due(s_raw_capture, rps_running, esp_timer_get_time(),
                               raw10_len > 0 || raw20_len > 0)) {
        const struct { uint8_t reg; const uint8_t* buf; int len; } run_raw[] = {
            {0x10, raw10, raw10_len}, {0x20, raw20, raw20_len},
        };
        for (const auto& pg : run_raw) {
            if (pg.len <= 0) continue; // no page bytes this cycle — nothing to say
            char hex[104];                             // 32 B -> 95 chars + NUL; see logic/hexdump.hpp
            const int capped = pg.len < 32 ? pg.len : 32;
            hex_render(pg.buf, capped, hex, static_cast<int>(sizeof(hex)));
            diag_printf("poll: raw 0x%02X len=%d [%s] (running)\n", pg.reg, pg.len, hex);
        }
    }

    // Feed the trend rings BEFORE the commit and OUTSIDE the cache mutex: history.cpp takes its own
    // lock, and holding both would create a two-mutex order this file has no other reason to have.
    // `fresh` is still ours here — after the move below it is empty.
    history_record(fresh.data(), fresh.size(), cycle_generation);

    // The rolling plant diagnosis, on the same terms and for the same reason it is here rather than derived
    // later: compressor starts, defrosts and backup-heater minutes are EVENTS, and an event that
    // happens between two samples of a 5-minute trend ring leaves no trace in it at all — which is
    // precisely the short-run evidence the observation exists to preserve (logic/checkup.hpp). The compressor
    // state is handed over rather than re-derived, so the checkup and the held-over marking above
    // can never disagree about whether the unit was running.
    checkup_record(fresh.data(), fresh.size(), rps_known, rps_running, checkup_coverage,
                   cycle_generation, consent_epoch, true, true, sweep_started_us);

    // And how long each switched row has read what it reads (logic/state_dwell.hpp). Here for
    // the reasons above and one of its own: a row that did not answer is simply ABSENT from
    // `fresh`, which is exactly the evidence the dwell needs to book blind seconds rather than
    // extend a run it did not watch. Reading it anywhere else would see a cache that has already
    // forgotten which rows were missing this cycle.
    HpValuesIdentity pending_cache_identity;
    {
        Lock lk(s_mtx);
        if (s_target_generation.load(std::memory_order_acquire) != cycle_generation) return;
        pending_cache_identity = {prof.id, c.x10a_identity_fp, cycle_generation,
                                  s_cache_revision + 1};
    }
    // Publish the dwell fold as the SAME upcoming cache commit. A reader holding revision N
    // must refuse this N+1 table while the cache commit below is still pending.
    dwell_record(fresh.data(), fresh.size(), cycle_generation,
                 static_cast<uint32_t>((service_max_gap_us + 999999) / 1000000),
                 &pending_cache_identity);

    // One commit, one lock site, and deliberately non-allocating: the vector move-assign steals
    // fresh's buffer and last_error is swapped (noexcept) rather than assigned, so the critical
    // section cannot throw. Lock backs that up — keep both, the invariant is what makes this correct
    // and the guard is what keeps a future allocating field here from stranding the mutex. The
    // buffers swap hands back to `err`/`fresh` are freed after the give, when no reader can see them.
    {
        Lock lk(s_mtx);
        if (s_target_generation.load(std::memory_order_acquire) != cycle_generation) return;
        s_sat_witness = sat_out;
        s_sat_witness_generation = cycle_generation;
        s_sat_witness_us               = sat_out_us;
        s_refrigerant_service_coverage = service_coverage;
        logic::refrigerant_service_record(s_refrigerant_service, service_coverage,
                                          s_refrigerant_service_cycle_sample,
                                          esp_timer_get_time(), cycle_generation,
                                          service_max_gap_us);
        logic::commit_cached_values_in_place(s_cache, fresh);
        s_cache_profile    = prof.id;
        s_cache_identity_fp = c.x10a_identity_fp;
        ++s_cache_revision;
        s_cache_source_generation = cycle_generation;
        s_cache_generation.fetch_add(1, std::memory_order_release);
        s_stats.connected  = any_ok;
        s_stats.registers  = regs;
        s_stats.values     = static_cast<int>(s_cache.size());
        s_stats.ou_freshness = ou_freshness;
        s_stats.rx_ok         += d_rx_ok;
        s_stats.rx_fail_total += d_rx_fail;
        s_stats.timeout_err   += d_timeout;
        s_stats.crc_err       += d_crc;
        if (!err.empty()) s_stats.last_error.swap(err);
        if (any_ok) s_last_ok_us = esp_timer_get_time();
    }
}

// Auto-detection cycle: sweep protocol + fingerprint the unit, then apply proto/pins/profile to the
// in-RAM config (logic/detect.hpp, hp_detect.cpp). Runs in place of a normal cycle while
// config().profile == "auto". The MODEL (profile + fingerprint) is session-only, re-detected fresh
// every boot; the LINK cache (pins + protocol) is persisted, but only when it changed (a swapped
// wire self-corrects once, then subsequent boots confirm it with no NVS write). Only commits when
// the bus actually answered, so a not-yet-wired unit simply retries instead of being pinned to "generic".
static bool poll_detect() { // false only when an attempted sweep found no bus
    const uint32_t cycle_generation = hp_poll_generation();
    const Config   expected         = config();
    // Conversely, /set_hp can install a concrete profile after the task chose the auto branch but
    // before this function captures its expected snapshot. Do not sweep (and therefore cannot
    // commit) for that stale entry. Returning true avoids charging irrelevant detect backoff; the
    // concrete branch below can poll the installed profile in this same task cycle.
    if (expected.profile != "auto") return true;
    try {
        DetectResult d = hp_detect_run();
        if (!d.bus_ok) {
            std::string err = d.local_failure ? "local UART failure (detecting)"
                              : d.saw_crc_err ? "bad X10A CRC (detecting)"
                                              : "no usable X10A response (detecting)";
            {
                Lock lk(s_mtx);
                if (s_target_generation.load(std::memory_order_acquire) == cycle_generation) {
                    reset_detect_confirmation();
                    s_stats.connected = false;
                    s_stats.last_error.swap(err); // noexcept — see poll_once's commit
                    if (!d.local_failure) {
                        if (d.saw_crc_err)
                            s_stats.crc_err++;
                        else if (d.saw_timeout)
                            s_stats.timeout_err++;
                    }
                    s_stats.rx_fail_total++;
                }
            }
            return false; // keep "auto" — retry per backoff
        }
        // Commit ONLY the fields detection owns — the link (persisted) and the model (RAM). Never a
        // whole-Config write-back: the snapshot below is read on the poll task while the httpd task
        // may be saving credentials, and a whole-struct save would carry this snapshot's stale
        // wifi/mqtt fields over a /set_wifi that landed during the sweep — silently reverting it
        // after the user already got {"ok":true}. logic/config_model.hpp holds the ownership rule.
        // Read with the best-fit representative. The ranking is deterministic and — since
        // legacy-230 B — independent of the order the registry is written in (the last tie-break is
        // the lowest profile id), so a reordered table cannot move the entity ids and series this
        // unit publishes. Where the ranking genuinely ties, the survivors are NOT guaranteed to
        // decode alike: that tie is on the page count and the kW-class span, coarser than the row
        // tables (logic/detect.hpp carries the measurement), and the exact variant is not knowable
        // from bus data — which is why /status reports the candidate set and `ambiguous` rather
        // than asserting one model.
        //
        // Nothing matched, but the bus answered: that is either a unit this catalog does not know,
        // or a fingerprint with a page bit missing. The two are indistinguishable in a single sweep
        // and cost wildly different amounts — `generic` drops ~99 rows to 53 and loses leaving
        // water, compressor speed and every pressure — so it is not acted on until a SECOND sweep
        // agrees (detect_commit_no_match, logic/detect.hpp). Keeping "auto" means the next cycle
        // simply re-detects; the model is RAM-only either way, so nothing is persisted by waiting.
        std::string    detected_profile = d.best.empty() ? "generic" : d.best;
        checkup_profile_layout(detected_profile.c_str(), s_detection_checkup_layout);
        const uint32_t identity_fp =
            history_x10a_identity(detected_profile.c_str(), d.rx, d.tx, static_cast<char>(d.proto));
        bool     first_no_match    = false;
        bool     first_incomplete  = false;
        bool     generic_committed = false;
        bool     link_saved        = true;
        bool     committed         = false;
        uint32_t link_revision     = 0;
        int      no_match_count    = 0;
        int      incomplete_count  = 0;
        {
            // This is the detect/reconfigure commit barrier. The sweep itself stays unlocked, but
            // every side effect (NVS link, RAM model, identity resets) is conditional on the
            // captured target generation while holding the same mutex hp_poll_reconfigure uses to
            // advance it. The config helper adds a second compare-and-commit token so a /set_hp
            // save that landed just before its generation bump also wins deterministically.
            Lock lk(s_mtx);
            if (s_target_generation.load(std::memory_order_acquire) != cycle_generation)
                return true;

            const bool needs_confirmation =
                detect_needs_confirmation(d.transport_incomplete, d.silent_discriminating,
                                          expected.x10a_identity_fp, identity_fp);
            if (d.best.empty()) {
                s_incomplete_detect = 0;
                s_incomplete_profile.clear();
                no_match_count = ++s_no_match;
                if (!detect_commit_no_match(no_match_count)) {
                    // Do not cache either a generic identity or a changed link on the unconfirmed
                    // pass: one missing page is admissible and must not invalidate a valid 24 h
                    // scope.
                    first_no_match = true;
                } else {
                    generic_committed = true;
                }
            } else if (needs_confirmation) {
                s_no_match = 0;
                const bool confirmed =
                    detect_incomplete_step(s_incomplete_profile, s_incomplete_detect, d.best);
                incomplete_count = s_incomplete_detect;
                if (!confirmed) {
                    // Do not commit a model that might be an artifact of lost or silent pages
                    // without confirmation
                    first_incomplete = true;
                }
            } else {
                s_no_match          = 0;
                s_incomplete_detect = 0;
                s_incomplete_profile.clear();
            }

            if (first_incomplete) {
                // Unconfirmed incomplete sweep: transport errors might have obscured pages, do not
                // commit yet
            } else if (!first_no_match) {
                committed = config_commit_detected_link(expected, d.rx, d.tx, d.proto, identity_fp,
                                                        link_saved, link_revision);
                if (committed) {
                    // All observation resets are inside the same generation barrier as the detected
                    // config commit. An HTTP reconfigure therefore happens wholly before or after
                    // this block, never between the new identity and its reset boundary.
                    checkup_reset_on_detect(s_detection_checkup_layout, identity_fp);
                    dwell_reset_on_detect(detected_profile.c_str());
                    history_reset_on_detect(identity_fp);
                    // Both strings are already owned before persistence. Move them through the
                    // by-value API so a later copy cannot fail after the link/reset side effects.
                    committed = config_commit_detected_model(
                        link_revision, std::move(detected_profile), d.page_mask, d.kw_tenths,
                        d.iu_kw_tenths, std::move(d.eeprom));
                    if (committed) {
                        // config.fp_valid becomes visible before the first full profile sweep.
                        // Retire the unidentified-bus placeholder now so /status cannot call that
                        // unevaluated interval an unsupported detected profile. poll_once() marks
                        // coverage evaluated only when it commits the resolved profile's structural
                        // coverage below.
                        s_refrigerant_service            = logic::RefrigerantServiceTracker{};
                        s_refrigerant_service.generation = cycle_generation;
                        s_refrigerant_service_coverage   = logic::RefrigerantServiceCoverage{};
                    }
                }
            }
        }
        if (first_no_match) {
            diag_printf("detect: no profile matched (pass %d/%d) — re-detecting before falling "
                        "back to generic\n",
                        no_match_count, DETECT_NO_MATCH_CONFIRMATIONS);
            return true;
        }
        if (first_incomplete) {
            diag_printf("detect: sweep incomplete due to %s (pass %d/%d) — re-detecting "
                        "before committing model %s\n",
                        d.transport_incomplete ? "transport errors" : "unconfirmed silent pages",
                        incomplete_count, DETECT_INCOMPLETE_CONFIRMATIONS,
                        detected_profile.c_str());
            return true;
        }
        if (!committed) {
            diag_printf("detect: discarded stale sweep after configuration changed\n");
            return true;
        }
        if (!link_saved)
            diag_printf("detect: link cache write failed — pins %d/%d active this session, "
                        "re-detect next boot\n",
                        d.rx, d.tx);
        if (generic_committed)
            diag_printf(
                "detect: no profile matched on %d consecutive sweeps — reading with generic\n",
                no_match_count);
        // The profile/link now names a new observation identity. This is deliberately before the
        // same-cycle poll: both rolling observations consume the reset before accepting the newly
        // resolved unit, so neither can splice the prior physical identity into its first sample.
        //
        // All THREE take the DETECT-path entry rather than their plain reset, and for one reason:
        // detection resolves on every boot, so on a board whose state survived in .noinit the plain
        // reset fired seconds after it was adopted and threw the whole thing away again. The
        // *_on_detect() variants let that first detection defer to an identity check, which can
        // actually tell a re-detect of the same unit from a different one; every later call resets
        // exactly as before. The history checks per-row identity, the checkup and the state ages
        // the profile id.
        return true;
    } catch (...) {
        // An attempted sweep that could not finish is not an agreeing confirmation. Preserve
        // the generation barrier even on OOM; rethrow to the task's established failure boundary.
        Lock lk(s_mtx);
        if (s_target_generation.load(std::memory_order_acquire) == cycle_generation)
            reset_detect_confirmation();
        throw;
    }
}

// Serve one pending free-register probe, on the task that owns the UART. Allocation-free by
// construction: no Config copy escapes, no string is built, and the reply is a fixed struct — this
// runs at the tail of a cycle whose own OOM guard has already fired if the heap is exhausted, and
// it must still work then, because a probe is exactly what someone debugging that state reaches for.
static void poll_probe_service() {
    const uint32_t pending = s_probe_pending.load(std::memory_order_acquire);
    if (pending == 0) return;
    const uint8_t reg = probe_reg_of(pending);

    HpProbeReply r;
    const ConfigLinkSnapshot c = config_link_snapshot();
    r.proto  = c.proto;
    r.rx_pin = c.rx_pin;
    r.tx_pin = c.tx_pin;
    if (!hp_uart_init(c.rx_pin, c.tx_pin)) {
        r.status = ProbeStatus::NoLink;
    } else {
        // One more feed before a read that blocks up to the 300 ms serial timeout — the same rule
        // poll_once applies per register, for the same reason: a slow answer must never read as a hang.
        esp_task_wdt_reset();
        // IntegrityOnly, not All: a probe's whole job is to ask about pages this unit may not have,
        // so "no reply" and "0x15 0xEA" are ORDINARY outcomes here and logging each one would let a
        // user with a shell loop evict the boot's real evidence from a 6 KB ring. A checksum failure
        // or an impossible length still logs — those describe the LINK, not the page, and they are
        // the same defect whoever is watching /diag is there for.
        const HpQueryResult query = hp_query_detailed(reg, c.proto, r.frame, sizeof(r.frame),
                                                      HpQueryLogPolicy::IntegrityOnly);
        r.frame_len = query.received;
        if (query.kind != HpReplyKind::Ok) {
            r.status = probe_status_from_reply(query.kind);
        } else {
            r.payload_off = payload_offset(c.proto);
            r.payload_len = query.received - r.payload_off - 1; // minus header and checksum
            // A framing-valid reply that carries no payload is not an error of the transport, and
            // reporting it as one would send the user to check wiring that is demonstrably fine.
            r.status = r.payload_len > 0 ? ProbeStatus::Ok : ProbeStatus::ShortReply;
        }
    }

    s_probe_reply = r;
    // Publish the answer, THEN stamp it: a submitter reads the struct only after seeing its own
    // ticket, so the release store on the ticket is what makes the whole reply visible.
    s_probe_reply_ticket.store(probe_ticket_of(pending), std::memory_order_release);
    // Withdraw ONLY the request we just served. A submitter that gave up during the round-trip may
    // already have released the gate and let the next one arm its own register; an unconditional
    // reset would silently discard that request, and the caller would wait out its whole timeout
    // for a query that was never put on the bus.
    uint32_t served = pending;
    s_probe_pending.compare_exchange_strong(served, 0, std::memory_order_acq_rel,
                                            std::memory_order_relaxed);
    if (s_probe_done) xSemaphoreGive(s_probe_done);
}

// The cycle body allocates freely — poll_once builds one CachedValue per resolved profile row
// every second, hp_detect_run grows more — so the whole body is guarded like mqtt_task's: an OOM in
// a fragmented moment (concurrent MQTT TLS reconnect, /set_mqtt's probe client) must skip the cycle
// and keep the last good cache, not throw through this FreeRTOS task into std::terminate() and
// reboot.
//
// This task no longer PUBLISHES to the browser at all. It used to end each cycle in
// ws_broadcast_values() and every fourth in ws_broadcast_status(), which is how the /status builder
// came to run here (legacy-241) — the dashboard now polls /status and /values on the httpd task
// instead (docs/ARCHITECTURE.md "Push vs. poll"). What this task does is read the bus and commit
// the cache.
static void poll_task(void*) {
    s_poll_task_running.store(true, std::memory_order_release);
    esp_task_wdt_add(NULL);                                    // this task owns the link — watch it
    OtaQuiesceState network_quiesce;
    bool network_quiesce_logged = false;
    bool network_quiesce_cap_logged = false;
    TaskFailureEpisode failures;
    for (;;) {
        esp_task_wdt_reset();                                  // top of cycle; poll_once also resets per register
        // This task's own stack headroom — the budget that killed it in legacy-241 and that nothing
        // reported while the board was alive. The mark is RETROSPECTIVE (FreeRTOS keeps the lowest
        // free stack ever), so the top of the loop records the deepest frame of the PREVIOUS cycle
        // and no branch below can skip it. Outside the try: it allocates nothing and must still be
        // recorded for the cycle that threw, which is the one that went deepest.
        stack_watch_sample(StackWatch::Poll);
        // The trend history's sign of life (logic/history_persist.hpp, liveness record). Before
        // every branch below, so the cycles that do no work — the network hold-off, the silent-bus
        // detect backoff — are counted: a raster that stopped committing while this task lived is
        // exactly what the next boot weighs this against. Allocation-free, a try-lock and a few
        // dozen bytes of CRC: nothing for this task's heap, and a short call chain beside — not
        // on — the deepest one, so its stack peak does not move.
        history_liveness_touch();

        // OTA TLS and the Secure-Boot-v2 RSA verifier need the same scarce contiguous
        // internal heap that poll_once() uses for its vector and owned strings. Stand aside before
        // the first Config/cache allocation, not after a std::bad_alloc: the latter was the
        // live 1.0.0 failure mode and left only 632 B free at validation. The lock-free network
        // flag rises before TLS allocates; a sweep already in progress finishes, then this branch
        // acknowledges every subsequent cycle by doing no bus/cache work. Like MQTT, the hold is
        // bounded so a stuck flag cannot silence the heat-pump link forever.
        const bool network_active = ota_download_active();
        if (ota_quiesce_step(network_quiesce, network_active)) {
            retire_saturation_witness();
            s_network_quiesced.store(true, std::memory_order_release);
            const uint32_t generation = hp_poll_generation();
            checkup_record_poll_gap(generation);
            dwell_record(nullptr, 0, generation);
            refrigerant_service_record_poll_gap(generation);
            esp_task_wdt_reset();  // explicit on the held path; keep this true if code moves above it
            if (!network_quiesce_logged) {
                diag_printf("poll: holding off X10A sweeps during OTA\n");
                network_quiesce_logged = true;
            }
            vTaskDelay(pdMS_TO_TICKS(POLL_INTERVAL_S * 1000));
            continue;
        }
        s_network_quiesced.store(false, std::memory_order_release);
        if (ota_quiesce_exhausted(network_quiesce, network_active)) {
            if (!network_quiesce_cap_logged) {
                diag_printf("poll: network hold-off budget spent after %u cycles, polling again\n",
                            static_cast<unsigned>(OTA_QUIESCE_MAX_CYCLES));
                network_quiesce_cap_logged = true;
            }
        } else {
            network_quiesce_logged = false;
            network_quiesce_cap_logged = false;
        }
        try {
            // The BOARD's own memory trends, before any decision about the bus. They describe the
            // ESP32, not the heat pump, so they must not depend on a profile being resolved: folding
            // them inside history_record() (i.e. inside poll_once) meant a board whose X10A never
            // answers — wrong pins, unplugged cable, unit off — recorded no heap curve at all, on
            // exactly the board someone is debugging. Cheap: two counter reads and one mutex.
            history_record_board();
            // Same cadence, same reasoning, one step further: the trends RECORD the heap, this
            // decides what to do when it has been unusable for so long that no transient explains it
            // (logic/heap_watchdog.hpp). Here rather than in a task of its own because this site is
            // already unconditional, already 1 Hz and already reads the heap — and adding a resident
            // task to watch the largest contiguous block would spend the very resource it measures.
            heap_guard_sample();
            if (config_profile() == "auto") {
                retire_saturation_witness();
                // Keep the CHECKUP's clock running while the bus is unidentified. Startup retires
                // completed .noinit hours, and journal restoration requires this boot's confirmed
                // source. An unidentified bus therefore cannot revive the previous window. Empty
                // samples advance elapsed time without booking observed seconds; they also age any
                // current-boot evidence if identification is withdrawn. Coverage is empty while no
                // profile is resolved.
                //
                // Deliberately here rather than beside history_record_board() above — a resolved
                // profile must be fed by poll_once() alone, or two samples would share one instant.
                const uint32_t generation = hp_poll_generation();
                checkup_record_poll_gap(generation, true);
                // Same argument one feature over: a board whose X10A stops answering across a
                // reboot would otherwise present the FROZEN pre-reboot state ages as current.
                dwell_record(nullptr, 0, generation);
                {
                    Lock lk(s_mtx);
                    if (s_target_generation.load(std::memory_order_acquire) == generation) {
                        s_refrigerant_service_coverage = logic::RefrigerantServiceCoverage{};
                        logic::refrigerant_service_record(
                            s_refrigerant_service, s_refrigerant_service_coverage,
                            logic::RefrigerantServiceSample{}, esp_timer_get_time(),
                            generation);
                    }
                }
                // Silent-bus detect backoff: sweep at the poll floor at first, then stretch toward the
                // ceiling the longer the bus stays quiet (logic/detect_backoff.hpp). Applied by SKIPPING
                // sweep ticks — the top-of-loop esp_task_wdt_reset() above still fires every second, so
                // any ceiling is watchdog-safe. A resolved profile leaves "auto" and is polled below the
                // same cycle, exactly as before; a skipped cycle leaves the UART untouched (no churn).
                // A user-forced re-detect starts from a clean slate: the no-match tally is evidence
                // about the PREVIOUS sweeps, and carrying it over would let a fresh request inherit
                // a confirmation it never earned.
                if (s_detect_reset.exchange(false)) {
                    s_backoff.silent    = 0;
                    s_next_detect_us    = 0;
                    reset_detect_confirmation();
                }
                const int64_t now = esp_timer_get_time();
                if (now >= s_next_detect_us) {
                    const bool answered = poll_detect();
                    const int  wait_s   = detect_backoff_step(s_backoff, answered);
                    s_next_detect_us    = now + static_cast<int64_t>(wait_s) * 1000000;
                }
            }
            if (config_profile() != "auto") poll_once(); // then poll it (same cycle if resolved)
            failures.succeeded();
        } catch (const std::exception& e) {
            retire_saturation_witness();
            // Count every skipped cycle as unread, even when this failure episode
            // has already been logged. The bounded diagnostic ring does not allocate.
            s_cycles_skipped.fetch_add(1, std::memory_order_relaxed);
            const uint32_t generation = hp_poll_generation();
            checkup_record_poll_gap(generation);
            dwell_record(nullptr, 0, generation);
            refrigerant_service_record_poll_gap(generation);
            if (failures.first_failure()) diag_printf("poll: cycle skipped (%s)\n", e.what());
        } catch (...) {
            retire_saturation_witness();
            s_cycles_skipped.fetch_add(1, std::memory_order_relaxed);
            const uint32_t generation = hp_poll_generation();
            checkup_record_poll_gap(generation);
            dwell_record(nullptr, 0, generation);
            refrigerant_service_record_poll_gap(generation);
            if (failures.first_failure()) diag_printf("poll: cycle skipped (oom?)\n");
        }
        // Serve at most one free probe after the sweep. Its Config access is POD-only and normally
        // allocation-free, but keep a separate task-level boundary anyway: a future edit must turn
        // into a 503/no-link result rather than unwind through the FreeRTOS C task entry and reboot.
        try {
            poll_probe_service();
        } catch (...) {
            const uint32_t pending = s_probe_pending.load(std::memory_order_acquire);
            if (pending != 0) {
                s_probe_reply = HpProbeReply{};
                s_probe_reply.status = ProbeStatus::NoLink;
                s_probe_reply_ticket.store(probe_ticket_of(pending), std::memory_order_release);
                uint32_t failed = pending;
                s_probe_pending.compare_exchange_strong(failed, 0, std::memory_order_acq_rel,
                                                        std::memory_order_relaxed);
                if (s_probe_done) xSemaphoreGive(s_probe_done);
            }
        }
        vTaskDelay(pdMS_TO_TICKS(POLL_INTERVAL_S * 1000));     // fixed 1 s cadence
    }
}

void hp_poll_start() {
    s_mtx = xSemaphoreCreateMutexStatic(&s_mtx_storage);
    if (!s_mtx) diag_printf("hp_poll: cache mutex alloc failed — value snapshots return empty\n");
    // Probe hand-off primitives live in .bss rather than consuming/fragmenting internal heap before
    // the core poll task's 8 KiB stack is allocated. The null check remains defensive against a
    // FreeRTOS configuration that refuses static creation; only POST /hp/query is then disabled.
    s_probe_gate = xSemaphoreCreateMutexStatic(&s_probe_gate_storage);
    s_probe_done = xSemaphoreCreateBinaryStatic(&s_probe_done_storage);
    if (!s_probe_gate || !s_probe_done)
        diag_printf("hp_poll: probe semaphore init failed — POST /hp/query unavailable this boot\n");
    // Pin the X10A cache capacity in lower DRAM before poll_task and pausable sdk_mqtt start,
    // preventing post-boot poll_once() allocations from splitting SRAM2's 31 KiB OTA block.
    if (s_mtx) {
        try {
            std::vector<CachedValue> boot_cache;
            boot_cache.reserve(def::MAX_RESOLVED_PROFILE_ROWS);
            Lock lk(s_mtx);
            if (s_cache.capacity() < def::MAX_RESOLVED_PROFILE_ROWS) s_cache.swap(boot_cache);
        } catch (const std::bad_alloc&) {
            diag_printf("hp_poll: boot cache reserve failed — falling back to lazy growth\n");
        }
    }
    // The poll engine is the core of the device; if its task can't be created there is no heat-pump
    // polling at all. Report it loudly — the web UI + OTA still come up, so the board stays
    // fixable.
    //
    // 8192, and it STAYS 8192 because the HomeHub link is a separate task with its own stack.
    //
    // That is worth stating, because a previous revision of the Modbus work had this at 12288: it
    // polled both links from THIS task, which added getaddrinfo()/mdns_query_*()/socket calls to a
    // stack sized without them. syslog.cpp has measured that same chain at 6144 ("4096 is too thin
    // for that call chain"), so the raise was correct — but it charged 4 KB of heap to EVERY
    // device, including the majority with no HomeHub at all. Splitting the two sources into
    // independent stacks moved that call chain to hp_modbus.cpp's own task, which exists only when
    // a HomeHub is configured. The devices that do not have one pay nothing.
    //
    // What remains on this task is what it ran on for months: poll_once + hp_detect_run.
    // legacy-241's overflow was http_append_status_json() reached from the WebSocket broadcaster
    // that used to live here, and that is gone (docs/ARCHITECTURE.md "Push vs. poll"):
    //
    //     TCB             NAME PRIO C/B  STACK USED/FREE
    //     0x3fcc84cc   hp_poll      5/5      7664/520          <- died on the stack watchpoint
    //     0x3fcbf3b4     httpd      5/5     1456/10820
    //
    // The task table's USED/FREE column in the next core dump is where the exact figure lives
    // (AGENTS.md → Memory, concurrency, and HTTP safety), but this task no longer waits for one to
    // be readable: it
    // records its own high-water mark every cycle and the MQTT heartbeat publishes it as
    // poll_stack_min_free_bytes (main/stack_watch.hpp), so a shrinking margin is a falling line
    // months before it is a panic. If a future change gives this task a large builder or a deep
    // call chain again, raise it in the SAME commit — and note that a builder shared by two tasks
    // is only ever as safe as its smallest stack.
    if (xTaskCreate(poll_task, "hp_poll", 8192, nullptr, TASK_PRIO_POLL, nullptr) != pdPASS)
        diag_printf("hp_poll: poll task alloc failed — X10A polling disabled this boot\n");
}

// The MAXIMUM number of rows THIS cache can hold, so /values and the MQTT bridge size their
// snapshot buffers correctly. Under-sizing silently TRUNCATES rows out of a snapshot — the
// legacy-35–legacy-39 absent-value shape. The HomeHub is a separate stack with its own
// mb_values_capacity().
size_t hp_values_capacity(uint32_t* revision_out) {
    if (!s_mtx) {
        if (revision_out) *revision_out = 0;
        return def::lookup_view(config_profile().c_str()).count();
    }
    Lock lk(s_mtx);
    if (revision_out) *revision_out = s_cache_revision;
    const size_t n = s_cache.size();
    // Named, not a temporary: `config_profile().c_str()` inside the conditional would dangle once
    // the full-expression ends, and the empty-cache case (boot, after a profile reset) takes it.
    const bool        cached     = s_cache_profile && *s_cache_profile;
    const std::string configured = cached ? std::string{} : config_profile();
    const char*       prof       = cached ? s_cache_profile : configured.c_str();
    const size_t prof_cap = def::lookup_view(prof).count();
    return n > prof_cap ? n : prof_cap;
}

// Called only while s_mtx is held, so source time and cache identity are one snapshot decision.
static bool x10a_cache_recent_locked() {
    return x10a_source_time_is_recent(esp_timer_get_time(), s_last_ok_us);
}

size_t hp_values_snapshot(CachedValue* out, size_t max, size_t* total_out, uint32_t* revision_out,
                          HpValuesIdentity* identity_out) {
    if (identity_out) *identity_out = {};
    if (!s_mtx) {
        if (total_out) *total_out = 0;
        if (revision_out) *revision_out = 0;
        return 0;
    }
    Lock lk(s_mtx);
    if (revision_out) *revision_out = s_cache_revision;
    if (!x10a_cache_recent_locked()) {
        if (total_out) *total_out = 0;
        return 0;
    }
    if (total_out) *total_out = s_cache.size();
    if (identity_out)
        *identity_out = {s_cache_profile, s_cache_identity_fp, s_cache_source_generation,
                         s_cache_revision};
    size_t n = s_cache.size() < max ? s_cache.size() : max;
    for (size_t i = 0; i < n; i++) out[i] = s_cache[i];
    return n;
}

bool hp_values_snapshot_aligned(CachedValue* out, size_t count, const char* expected_profile,
                                uint64_t expected_identity_fp) {
    if (!s_mtx) return false;
    Lock lk(s_mtx);
    if (!x10a_cache_recent_locked()) return false;
    if (!logic::x10a_snapshot_source_matches(s_cache_profile, s_cache_identity_fp,
                                             expected_profile, expected_identity_fp))
        return false;
    return logic::x10a_snapshot_align(out, count, s_cache.data(), s_cache.size()) ==
           logic::X10aSnapshotAlignResult::Ok;
}

HpX10aJsonProbe hp_values_x10a_json_probe(const char* expected_profile,
                                          uint64_t expected_identity_fp) {
    HpX10aJsonProbe result;
    if (!s_mtx) return result;
    Lock lk(s_mtx);
    if (!x10a_cache_recent_locked()) return result;
    if (!logic::x10a_snapshot_source_matches(s_cache_profile, s_cache_identity_fp,
                                             expected_profile, expected_identity_fp)) return result;
    const X10aCacheJsonProbe probe = probe_x10a_cache_json(s_cache);
    result.source_matches = true;
    result.bytes = probe.bytes;
    result.digest = probe.digest;
    result.revision = s_cache_revision;
    return result;
}

HpX10aJsonCopyResult hp_values_x10a_json_copy(std::string& out, size_t expected_bytes,
                                              uint64_t expected_digest,
                                              uint32_t expected_revision,
                                              const char* expected_profile,
                                              uint64_t expected_identity_fp) {
    // Capacity is established by the caller before this lock. Refuse rather than growing while
    // holding the poll-cache mutex — an exception there would otherwise strand every reader.
    if (out.capacity() < expected_bytes) return HpX10aJsonCopyResult::BufferTooSmall;
    if (!s_mtx) return HpX10aJsonCopyResult::SourceMismatch;
    Lock lk(s_mtx);
    if (!x10a_cache_recent_locked()) return HpX10aJsonCopyResult::SourceMismatch;
    if (!logic::x10a_snapshot_source_matches(s_cache_profile, s_cache_identity_fp,
                                             expected_profile, expected_identity_fp))
        return HpX10aJsonCopyResult::SourceMismatch;
    if (s_cache_revision != expected_revision) return HpX10aJsonCopyResult::RevisionChanged;
    const X10aCacheJsonProbe probe = probe_x10a_cache_json(s_cache);
    if (probe.bytes != expected_bytes || probe.digest != expected_digest)
        return HpX10aJsonCopyResult::RevisionChanged;
    out.clear();
    append_x10a_cache_json(out, s_cache);
    return out.size() == expected_bytes ? HpX10aJsonCopyResult::Ok
                                        : HpX10aJsonCopyResult::RevisionChanged;
}

HpStats hp_stats() {
    HpStats st;
    if (!s_mtx) return st;
    Lock lk(s_mtx);
    st = s_stats;
    st.last_ok_s = s_last_ok_us < 0 ? -1
                 : static_cast<int32_t>((esp_timer_get_time() - s_last_ok_us) / 1000000);
    const bool recent = x10a_source_is_recent(st.last_ok_s);
    st.connected      = st.connected && recent;
    if (!recent) st.values = 0;
    // A frozen verdict is not a verdict: with no live link nothing says what the unit does now.
    if (!st.connected) st.ou_freshness = logic::OuFreshness::Unknown;
    return st;
}

logic::RefrigerantServiceSnapshot refrigerant_service_status() {
    if (!s_mtx) return {};
    Lock lk(s_mtx);
    return logic::refrigerant_service_snapshot(s_refrigerant_service, esp_timer_get_time(),
                                               s_refrigerant_service_coverage);
}

bool hp_link_connected() {
    if (!s_mtx) return false;
    Lock lk(s_mtx);
    return s_stats.connected && x10a_cache_recent_locked();
}

HpMqttSourceState hp_mqtt_source_state() {
    if (!s_mtx) return {};
    Lock       lk(s_mtx);
    const bool recent = x10a_cache_recent_locked();
    return {s_stats.connected && recent, recent};
}

uint32_t hp_skipped_cycles() { return s_cycles_skipped.load(std::memory_order_relaxed); }

bool hp_probe_run(uint8_t reg, HpProbeReply& out, int timeout_ms) {
    out = HpProbeReply{};
    if (!s_probe_gate || !s_probe_done) { out.status = ProbeStatus::NoLink; return false; }
    // ONE question at a time, refused rather than queued. The bus serves one probe per poll cycle,
    // so a queue would only convert a fast "busy" into a slow "busy" while holding an httpd worker.
    if (xSemaphoreTake(s_probe_gate, 0) != pdTRUE) { out.status = ProbeStatus::Busy; return false; }

    struct GateRelease {                       // unwind-safe: the OOM trampoline can throw past here
        SemaphoreHandle_t h;
        ~GateRelease() { xSemaphoreGive(h); }
    } release{s_probe_gate};

    if (!s_poll_task_running.load(std::memory_order_acquire)) {
        // Safe/minimal mode, or the task failed to start. Nothing will ever serve the request, so
        // say so now instead of making the caller wait out the full timeout for the same answer.
        out.status = ProbeStatus::NoLink;
        return false;
    }

    // Drain a completion left over from a submitter that gave up and walked away. Not required for
    // correctness — the ticket check below rejects a foreign reply anyway — but it saves this
    // caller one wasted wake-up on the task with the deepest stack in the firmware.
    while (xSemaphoreTake(s_probe_done, 0) == pdTRUE) { }

    // The packing, the never-zero rule and the match test are logic/hp_probe.hpp's — pure, so the
    // interleaving they exist for is asserted on the host rather than hoped for on a board.
    uint32_t raw_ticket;
    do {
        raw_ticket = s_probe_ticket.fetch_add(1, std::memory_order_relaxed) + 1;
    } while (!probe_ticket_usable(raw_ticket));
    const uint32_t ticket  = probe_ticket_normalize(raw_ticket);
    const uint32_t pending = probe_pack(ticket, reg);
    s_probe_pending.store(pending, std::memory_order_release);

    // Wait for OUR answer, not merely for an answer. A late give from an abandoned probe is
    // consumed and ignored rather than mistaken for this one; the deadline is absolute, so those
    // wake-ups cannot extend the wait past what the caller asked for.
    const int64_t deadline_us = esp_timer_get_time() + static_cast<int64_t>(timeout_ms) * 1000;
    for (;;) {
        const int64_t remaining_us = deadline_us - esp_timer_get_time();
        const bool woken = remaining_us > 0 &&
                           xSemaphoreTake(s_probe_done,
                                          pdMS_TO_TICKS(static_cast<int>(remaining_us / 1000) + 1))
                               == pdTRUE;
        if (woken && probe_reply_matches(s_probe_reply_ticket.load(std::memory_order_acquire),
                                         ticket)) break;
        if (remaining_us <= 0 || !woken) {
            // Withdraw our own request — and only ours, so a probe the poll task is already
            // executing for us is not confused with one a later caller armed.
            uint32_t mine = pending;
            s_probe_pending.compare_exchange_strong(mine, 0, std::memory_order_acq_rel,
                                                    std::memory_order_relaxed);
            out.status = ProbeStatus::Timeout;
            return false;
        }
    }
    out = s_probe_reply;
    return out.status == ProbeStatus::Ok;
}

bool hp_poll_network_quiesced() {
    return !s_poll_task_running.load(std::memory_order_acquire) ||
           s_network_quiesced.load(std::memory_order_acquire);
}

bool hp_poll_ota_quiesced() { return hp_poll_network_quiesced(); }

uint32_t hp_poll_generation() {
    return s_target_generation.load(std::memory_order_acquire);
}

bool hp_poll_generation_matches(uint32_t generation) {
    return generation != 0 && s_target_generation.load(std::memory_order_acquire) == generation;
}

uint32_t hp_cache_generation() { return s_cache_generation.load(std::memory_order_acquire); }

void hp_poll_reconfigure() {
    // POST /detect and POST /set_hp (new pins) run on the httpd task and put profile back to "auto".
    // Drop any accumulated detect backoff so a just-rewired bus is swept on the NEXT poll cycle, not
    // up to DETECT_MAX_INTERVAL_S later. Cross-task (httpd->poll), so it MUST be atomic — the poll
    // task consumes it via exchange() at the top of its auto branch. (Config itself is re-read there
    // every cycle already; this only resets the backoff timer.)
    s_detect_reset.store(true);
    if (!s_mtx) {
        uint32_t next = s_target_generation.fetch_add(1, std::memory_order_acq_rel) + 1;
        if (next == 0) s_target_generation.store(1, std::memory_order_release);
        return;
    }
    Lock lk(s_mtx);
    uint32_t next = s_target_generation.load(std::memory_order_relaxed) + 1;
    if (next == 0) next = 1;
    s_target_generation.store(next, std::memory_order_release);
    s_cache.clear();
    s_cache_profile = "";
    s_cache_identity_fp = 0;
    s_cache_source_generation = 0;
    ++s_cache_revision;
    s_cache_generation.fetch_add(1, std::memory_order_release);
    s_stats.connected = false;
    s_stats.registers = 0;
    s_stats.values = 0;
    s_stats.ou_freshness = logic::OuFreshness::Unknown;
    s_stats.last_error.clear();
    s_last_ok_us = -1;
    s_refrigerant_service = logic::RefrigerantServiceTracker{};
    s_refrigerant_service.generation = next;
    s_refrigerant_service_coverage = logic::RefrigerantServiceCoverage{};
}

} // namespace daik
