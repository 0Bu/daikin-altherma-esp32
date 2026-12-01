#pragma once

#include "logic/limit_deficit_hourly.hpp"

namespace daik {
namespace logic {
struct LimitDeficitPayloadFields;
}

struct LimitDeficitStatus {
    uint64_t space_heating_us = 0, settled_us = 0, deficit_us = 0;
    uint64_t any_limiter_deficit_us = 0, unthrottled_deficit_us = 0;
    uint32_t epoch = 0, samples = 0;
    uint16_t capabilities = 0, flags = logic::limit_deficit_hourly::Partial, dropped = 0;
    uint8_t  observed_hours = 0;
    bool     confirmed = false, dated = false, partial = true;
    bool     restore_pending = true, persistence_pending = false;
    bool     deficit_notice = false, limited_deficit_notice = false;
};

struct LimitDeficitReport {
    logic::limit_deficit::Totals counters;
    uint32_t                     epoch          = 0;
    uint16_t                     capabilities   = 0;
    uint16_t                     flags          = logic::limit_deficit_hourly::Partial;
    uint16_t                     dropped        = 0;
    uint8_t                      observed_hours = 0;
    bool                         confirmed = false, dated = false, partial = true;
    bool                         restore_pending = true, persistence_pending = false;
};
static_assert(sizeof(LimitDeficitStatus) <= 80, "small all-caller projection");

void limit_deficit_start(bool enabled, uint32_t consent_generation);
void limit_deficit_set_diagnostics(bool enabled, uint32_t consent_generation);
void limit_deficit_set_enabled(bool enabled);
void limit_deficit_bind(uint32_t source_fp, uint32_t model_fp, uint32_t schema_fp,
                        uint32_t source_generation, uint16_t capabilities,
                        bool allow_restore = true);
void limit_deficit_pause();
void limit_deficit_reset();
void limit_deficit_forget();
void limit_deficit_record(int64_t sample_us, const logic::limit_deficit::Sample& sample);
void limit_deficit_seal();
void limit_deficit_expire();
LimitDeficitStatus limit_deficit_status();
void               limit_deficit_report(LimitDeficitReport& out);
void               limit_deficit_payload(logic::LimitDeficitPayloadFields& out);

using LimitDeficitReader = bool (*)(uint16_t slot, logic::limit_deficit_hourly::View& view);
constexpr size_t  LIMIT_DEFICIT_FLASH_MAX_READS = 256;
constexpr int64_t LIMIT_DEFICIT_FLASH_SLICE_US  = 5000;
constexpr int64_t LIMIT_DEFICIT_FLASH_RETRY_US  = 1000000;

struct LimitDeficitFlashPiece {
    int64_t                           bucket   = -1;
    uint64_t                          sequence = 0;
    uint32_t                          token = 0, epoch = 0;
    uint16_t                          bytes     = 0;
    uint8_t                           ordinal   = 0;
    uint8_t                           remaining = 0;
    logic::limit_deficit_hourly::Kind kind      = logic::limit_deficit_hourly::Kind::Unknown;
};

bool limit_deficit_flash_scan_begin();
void limit_deficit_flash_scan_slot(uint16_t slot, const logic::limit_deficit_hourly::View& view,
                                   bool read_ok);
void limit_deficit_flash_scan_finish();
void limit_deficit_flash_index_invalidate();
void limit_deficit_flash_sector_erased(uint16_t first_slot);
void limit_deficit_flash_service(LimitDeficitReader reader, size_t scan_budget = 0);
bool limit_deficit_flash_next(LimitDeficitReader reader, uint64_t next_global_sequence,
                              LimitDeficitFlashPiece& out, uint8_t* payload, size_t capacity);
void limit_deficit_flash_appended(const LimitDeficitFlashPiece& piece, uint16_t slot,
                                  const logic::limit_deficit_hourly::View& readback);
void limit_deficit_flash_failed(const LimitDeficitFlashPiece& piece);
void limit_deficit_flash_deferred(const LimitDeficitFlashPiece& piece);
bool limit_deficit_flash_claim_pending();

enum class LimitDeficitErasePermission : uint8_t { Allowed, Pending, Protected };
LimitDeficitErasePermission limit_deficit_flash_erase_permission(LimitDeficitReader reader,
                                                                 uint16_t           first_slot);
size_t                      limit_deficit_private_static_bytes();

} // namespace daik
