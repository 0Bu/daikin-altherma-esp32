#pragma once
// Single-page flash journal wire encoding for the last witnessed X10A defrost-start context.
//
// Each checkpoint fits inside one 256-byte HistoryJournalHeader + payload slot so power-loss
// atomicity relies solely on the ordinary journal commit word (`CMIT`). Barriers (`DFR1`) withdraw
// older snapshots when diagnostics are reset, disabled, clock-stepped, or replaced by a different
// source/model.
#include "logic/checkup.hpp"
#include "logic/defrost_start.hpp"
#include "logic/history_persist.hpp"

#include <cstddef>
#include <cstdint>

namespace daik::logic {

inline constexpr uint32_t DEFROST_START_SCHEMA         = 0x31534644u; // DFS1
inline constexpr uint32_t DEFROST_START_BARRIER_SCHEMA = 0x31524644u; // DFR1

struct DefrostStartPage {
    uint32_t model_fp               = 0;
    uint32_t source_fp              = 0;
    uint32_t diagnostics_generation = 0;
    uint32_t unix_s                 = 0;
    uint32_t observed_unix_s        = 0;
    int16_t  outdoor_tenths         = 0;
    uint8_t  route                  = 0;
    uint8_t  reserved[5]{};
};
static_assert(sizeof(DefrostStartPage) == 28 &&
                  sizeof(DefrostStartPage) <= HISTORY_JOURNAL_PAYLOAD_BYTES &&
                  sizeof(DefrostStartPage) % sizeof(HistorySample) == 0,
              "defrost start checkpoint page must fill whole journal words");

inline bool defrost_start_header_matches(const HistoryJournalHeader& h) {
    return h.source == static_cast<uint8_t>(HistoryJournalSource::Checkup) &&
           (h.catalog_fp == DEFROST_START_SCHEMA || h.catalog_fp == DEFROST_START_BARRIER_SCHEMA) &&
           history_journal_header_matches(
               h, h.catalog_fp,
               static_cast<uint16_t>(sizeof(DefrostStartPage) / sizeof(HistorySample)),
               CHECKUP_DT_S);
}

inline bool defrost_start_page_valid(const DefrostStartPage& page, bool barrier) {
    for (uint8_t byte : page.reserved)
        if (byte != 0) return false;
    if (barrier)
        return !page.model_fp && !page.source_fp && !page.diagnostics_generation && !page.unix_s &&
               !page.observed_unix_s && page.outdoor_tenths == 0 && page.route == 0;
    if (!page.model_fp || !page.source_fp || !page.diagnostics_generation || !page.unix_s ||
        !page.observed_unix_s || page.observed_unix_s > page.unix_s ||
        page.unix_s - page.observed_unix_s >= CHECKUP_WINDOW_S ||
        page.route > static_cast<uint8_t>(DefrostStartRoute::Dhw))
        return false;
    if (page.route == static_cast<uint8_t>(DefrostStartRoute::Unknown))
        return page.outdoor_tenths == CHECKUP_ABSENT;
    return page.outdoor_tenths == CHECKUP_ABSENT ||
           (page.outdoor_tenths >= -3276 && page.outdoor_tenths <= 3276);
}

inline bool defrost_start_restore(DefrostStartTracker& tracker, const DefrostStartPage& page,
                                  int64_t now_us, uint32_t now_unix_s, uint32_t source_generation) {
    if (page.unix_s > now_unix_s || !defrost_start_page_valid(page, false)) return false;
    return tracker.restore(page.observed_unix_s, static_cast<DefrostStartRoute>(page.route),
                           page.outdoor_tenths, now_us, now_unix_s, source_generation);
}

} // namespace daik::logic
