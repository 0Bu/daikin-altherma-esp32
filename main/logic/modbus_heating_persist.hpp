#pragma once
// Single-page flash journal wire encoding for the 24-hour Modbus heating minimum-flow window.
//
// Each checkpoint fits inside one 256-byte HistoryJournalHeader + payload slot so power-loss
// atomicity relies solely on the ordinary journal commit word (`CMIT`). Barriers (`MHR1`) withdraw
// older snapshots when diagnostics are reset, disabled, clock-stepped, or replaced by a different
// source/model.
#include "logic/history_persist.hpp"
#include "logic/hydronic_hourly.hpp"

#include <cstddef>
#include <cstdint>

namespace daik::logic {

inline constexpr uint32_t MODBUS_HEATING_FLOW_SCHEMA         = 0x3146484du; // MHF1
inline constexpr uint32_t MODBUS_HEATING_FLOW_BARRIER_SCHEMA = 0x3152484du; // MHR1

struct ModbusHeatingFlowPage {
    uint32_t model_fp               = 0;
    uint32_t source_fp              = 0;
    uint32_t diagnostics_generation = 0;
    uint32_t base_utc_hour          = 0;
    uint32_t unix_s                 = 0;
    uint16_t minimum_tenths[HYDRONIC_WINDOW_HOURS]{};
    uint16_t slots[HYDRONIC_WINDOW_HOURS]{};
    uint8_t  reserved[4]{};
};
static_assert(sizeof(ModbusHeatingFlowPage) == 120 &&
                  sizeof(ModbusHeatingFlowPage) <= HISTORY_JOURNAL_PAYLOAD_BYTES &&
                  sizeof(ModbusHeatingFlowPage) % sizeof(HistorySample) == 0,
              "modbus heating flow checkpoint page must fill whole journal words");

inline bool modbus_heating_flow_header_matches(const HistoryJournalHeader& h) {
    return h.source == static_cast<uint8_t>(HistoryJournalSource::Checkup) &&
           (h.catalog_fp == MODBUS_HEATING_FLOW_SCHEMA ||
            h.catalog_fp == MODBUS_HEATING_FLOW_BARRIER_SCHEMA) &&
           history_journal_header_matches(
               h, h.catalog_fp,
               static_cast<uint16_t>(sizeof(ModbusHeatingFlowPage) / sizeof(HistorySample)), 3600);
}

inline bool modbus_heating_flow_page_valid(const ModbusHeatingFlowPage& page, bool barrier) {
    for (uint8_t byte : page.reserved)
        if (byte != 0) return false;
    if (barrier) {
        if (page.model_fp || page.source_fp || page.diagnostics_generation || page.base_utc_hour ||
            page.unix_s)
            return false;
        for (size_t i = 0; i < HYDRONIC_WINDOW_HOURS; ++i)
            if (page.minimum_tenths[i] || page.slots[i]) return false;
        return true;
    }
    if (!page.model_fp || !page.source_fp || !page.diagnostics_generation || !page.unix_s ||
        page.base_utc_hour != page.unix_s / 3600)
        return false;
    bool any = false;
    for (size_t i = 0; i < HYDRONIC_WINDOW_HOURS; ++i) {
        if (!page.minimum_tenths[i]) {
            if (page.slots[i] != 0) return false;
            continue;
        }
        if (page.slots[i] == 0 || (page.slots[i] & ~0x0fffu) != 0) return false;
        any = true;
    }
    return any;
}

} // namespace daik::logic
