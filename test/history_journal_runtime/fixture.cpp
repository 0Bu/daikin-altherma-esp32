// Compile the complete production History TU; physical flash and external services are host ports.
#include "sdk.hpp"
#include <algorithm>
#include <cstring>
#include <iostream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>
#ifndef HISTORY_PRODUCTION_SOURCE
#error "Bind complete production main/history.cpp"
#endif
#include HISTORY_PRODUCTION_SOURCE

namespace {
const esp_partition_t  partition{daik::logic::HISTORY_FLASH_PARTITION_OFFSET,
                                daik::logic::HISTORY_FLASH_PARTITION_BYTES};
const esp_partition_t* lookup_partition = &partition;
bool                   refuse_erases    = false;
} // namespace

const esp_partition_t* esp_partition_find_first(int, int, const char* label) {
    if (auto hook = std::exchange(journal_sdk::during_find, nullptr)) hook();
    return std::strcmp(label, "history") == 0 ? lookup_partition : nullptr;
}
esp_err_t esp_partition_read(const esp_partition_t* part, size_t offset, void* out, size_t bytes) {
    ++journal_sdk::reads;
    if (auto hook = std::exchange(journal_sdk::during_read, nullptr)) hook();
    if (journal_sdk::fail_read == journal_sdk::reads) return ESP_FAIL;
    if (part != &partition || offset > journal_sdk::flash.size() ||
        bytes > journal_sdk::flash.size() - offset)
        return ESP_ERR_INVALID_ARG;
    std::memcpy(out, journal_sdk::flash.data() + offset, bytes);
    return ESP_OK;
}
esp_err_t esp_partition_write(const esp_partition_t* part, size_t offset, const void* in,
                              size_t bytes) {
    ++journal_sdk::writes;
    const bool fail = journal_sdk::fail_write == journal_sdk::writes;
    if (fail && !journal_sdk::accept_then_fail) return ESP_FAIL;
    if (part != &partition || offset > journal_sdk::flash.size() ||
        bytes > journal_sdk::flash.size() - offset)
        return ESP_ERR_INVALID_ARG;
    const auto* data = static_cast<const uint8_t*>(in);
    for (size_t i = 0; i < bytes; ++i) {
        if ((journal_sdk::flash[offset + i] & data[i]) != data[i])
            throw std::runtime_error("flash adapter refuses zero-to-one program");
        journal_sdk::flash[offset + i] &= data[i];
    }
    return fail ? ESP_FAIL : ESP_OK;
}
esp_err_t esp_partition_erase_range(const esp_partition_t* part, size_t offset, size_t bytes) {
    ++journal_sdk::erases;
    journal_sdk::erased_ranges.emplace_back(offset, bytes);
    if (refuse_erases || journal_sdk::fail_erase == journal_sdk::erases) return ESP_FAIL;
    if (part != &partition || offset % daik::logic::HISTORY_FLASH_ERASE_BYTES ||
        bytes % daik::logic::HISTORY_FLASH_ERASE_BYTES || offset > journal_sdk::flash.size() ||
        bytes > journal_sdk::flash.size() - offset)
        return ESP_ERR_INVALID_ARG;
    std::memset(journal_sdk::flash.data() + offset, 0xff, bytes);
    return ESP_OK;
}
namespace daik {
namespace detail {
Config        cfg;
void          config_lock() {}
void          config_unlock() {}
const Config& config_ref_locked() { return cfg; }
} // namespace detail
Config config() { return detail::cfg; }
void   diag_printf(const char*, ...) {}
bool   safe_mode_active() { return false; }
bool   time_synced() { return journal_sdk::synced; }
void   time_now(int64_t& seconds, int32_t& ms) {
    seconds = journal_sdk::unix_origin + sdk::now_us / 1000000;
    ms      = static_cast<int32_t>(sdk::now_us % 1000000 / 1000);
}
size_t   heap_largest_internal_block() { return 30000; }
uint32_t hp_poll_generation() { return 7; }
bool     hp_poll_generation_matches(uint32_t generation) { return generation == 7; }
namespace {
using namespace daik::logic;
std::string active_case;
void        require(bool ok, const char* oracle) {
    if (!ok) throw std::runtime_error(oracle);
}
void boot(bool clear_flash = true) {
    if (clear_flash) journal_sdk::flash.assign(HISTORY_FLASH_PARTITION_BYTES, 0xff);
    daik::detail::cfg.board_preset_id  = BoardPresetId::M5StackAtomS3Lite;
    daik::detail::cfg.board_user_set   = true;
    daik::detail::cfg.env3_enabled     = true;
    daik::detail::cfg.profile          = "altherma_ebla_edla_d_series_4_8kw_monobloc";
    daik::detail::cfg.rx_pin           = 44;
    daik::detail::cfg.tx_pin           = 43;
    daik::detail::cfg.proto            = Protocol::I;
    daik::detail::cfg.x10a_identity_fp = history_x10a_identity(
        daik::detail::cfg.profile.c_str(), daik::detail::cfg.rx_pin, daik::detail::cfg.tx_pin, 'I');
    daik::detail::cfg.mb_host    = "homehub.local";
    daik::detail::cfg.mb_port    = 502;
    daik::detail::cfg.mb_unit_id = 1;
    history_start();
}

void seed_env3_bucket() {
    // Drain empty-flash restore first so the journal writer is armed, then advance across two
    // 5-minute buckets so ENV III has a committed live bucket ready to flush.
    for (int i = 0; i < 40; ++i) history_service_flash_restore();
    sdk::now_us = 1000000;
    history_record_env3(true, 21.5f, 48.0f, 1013.2f);
    sdk::now_us = 301000000;
    history_record_env3(true, 22.0f, 49.0f, 1012.8f);
}

void trend_sequence(const std::string& phase) {
    boot();
    seed_env3_bucket();
    // Flush the initial catalog manifest first so the next pending record is the ENV III data
    // record.
    require(history_flash_service_journal(1, 0) == 1u, "manifest_flushes_first");
    FlashJournalRecord record;
    FutureCursorNote   note{};
    require(flash_build_next_record(HistorySource::Env3, record, 0, note),
            "real_trend_builder_creates_sequence_request");
    const auto sequence = record.header.sequence;
    if (phase == "prepare")
        journal_sdk::fail_read = journal_sdk::reads + 1;
    else if (phase == "readback")
        journal_sdk::fail_read = journal_sdk::reads + 2;
    else if (phase == "commit_error") {
        journal_sdk::fail_write       = journal_sdk::writes + 2;
        journal_sdk::accept_then_fail = true;
    } else
        throw std::runtime_error("unknown_case");
    const bool accepted = phase == "commit_error";
    require((flash_append_record(record) == ESP_OK) == accepted,
            "verified_readback_is_commit_authority");
    require(s_flash_next_sequence == sequence + 1, "every_append_attempt_consumes_one_sequence");
    journal_sdk::fail_read = journal_sdk::fail_write = 0;
    journal_sdk::accept_then_fail                    = false;
    require(history_flash_service_journal(1, 0) == (accepted ? 0u : 1u),
            "real_service_retries_pending_trend_with_new_sequence");
    require(s_flash_next_sequence == sequence + (accepted ? 1 : 2),
            "trend_retry_reserves_distinct_sequence");
    require(history_flash_service_journal(1, 0) == 0u, "trend_retry_never_duplicates");
}

void sequence_rejections() {
    boot();
    seed_env3_bucket();
    require(history_flash_service_journal(1, 0) == 1u, "manifest_flushes_before_rejections");
    FlashJournalRecord record;
    FutureCursorNote   note{};
    require(flash_build_next_record(HistorySource::Env3, record, 0, note),
            "real_trend_builder_creates_rejection_control");
    const auto original = record;
    for (const uint64_t invalid : {uint64_t{0}, original.header.sequence + 1}) {
        record.header.sequence = invalid;
        const auto reads = journal_sdk::reads, writes = journal_sdk::writes,
                   erases = journal_sdk::erases;
        require(flash_append_record(record) == ESP_ERR_INVALID_ARG &&
                    s_flash_next_sequence == original.header.sequence,
                "zero_or_out_of_order_request_is_refused_without_consuming_sequence");
        require(journal_sdk::reads == reads && journal_sdk::writes == writes &&
                    journal_sdk::erases == erases,
                "sequence_rejection_precedes_all_flash_io");
    }
    record = original;
    require(flash_append_record(record) == ESP_OK,
            "exact_current_request_can_still_commit_after_rejections");
    const auto reads = journal_sdk::reads, writes = journal_sdk::writes,
               erases = journal_sdk::erases;
    require(flash_append_record(record) == ESP_ERR_INVALID_ARG &&
                s_flash_next_sequence == original.header.sequence + 1,
            "already_consumed_request_is_rejected_as_stale");
    require(journal_sdk::reads == reads && journal_sdk::writes == writes &&
                journal_sdk::erases == erases,
            "stale_request_has_no_flash_io");
}

void nor_contract() {
    boot();
    const uint8_t zero = 0, erased = 0xff;
    require(esp_partition_write(&partition, 7, &zero, 1) == ESP_OK, "nor_accepts_one_to_zero");
    bool refused = false;
    try {
        (void)esp_partition_write(&partition, 7, &erased, 1);
    } catch (const std::runtime_error&) {
        refused = true;
    }
    require(refused, "nor_refuses_zero_to_one_without_erase");
    require(esp_partition_erase_range(&partition, 1, HISTORY_FLASH_ERASE_BYTES) ==
                ESP_ERR_INVALID_ARG,
            "nor_refuses_unaligned_erase");
    require(esp_partition_erase_range(&partition, 0, HISTORY_FLASH_ERASE_BYTES) == ESP_OK &&
                journal_sdk::flash[7] == 0xff,
            "nor_erases_exact_aligned_sector");
}

enum class ForgetPoint {
    BeforeStart,
    DuringLookup,
    DuringScan,
    MissingPartition,
    WrongAddress,
    WrongSize,
    MissingHistoryMutex,
    MissingFlashMutex,
    Ready,
    AfterIncompleteScan,
};

bool forget_called = false;
bool forget_result = false;
void observe_forget() {
    const uint32_t epoch = history_epoch();
    forget_result        = history_flash_forget();
    forget_called        = true;
    require(s_flash_forgotten.load(), "forget_immediately_suppresses_history");
    require(history_epoch() != epoch, "forget_invalidates_history_reader_lease");
}

void forget_case(ForgetPoint point) {
    journal_sdk::flash.assign(HISTORY_FLASH_PARTITION_BYTES, 0xff);
    journal_sdk::flash.front()                            = 0x25;
    journal_sdk::flash[HISTORY_FLASH_PARTITION_BYTES / 2] = 0x4a;
    journal_sdk::flash.back()                             = 0x12;
    const auto      before                                = journal_sdk::flash;
    esp_partition_t incompatible                          = partition;
    switch (point) {
    case ForgetPoint::DuringLookup:
        journal_sdk::during_find = observe_forget;
        break;
    case ForgetPoint::DuringScan:
        journal_sdk::during_read = observe_forget;
        break;
    case ForgetPoint::MissingPartition:
        lookup_partition = nullptr;
        break;
    case ForgetPoint::WrongAddress:
        incompatible.address += HISTORY_FLASH_ERASE_BYTES;
        lookup_partition = &incompatible;
        break;
    case ForgetPoint::WrongSize:
        incompatible.size -= HISTORY_FLASH_ERASE_BYTES;
        lookup_partition = &incompatible;
        break;
    case ForgetPoint::MissingHistoryMutex:
        sdk::fail_mutex_create = 1;
        break;
    case ForgetPoint::MissingFlashMutex:
        sdk::fail_mutex_create = 2;
        break;
    case ForgetPoint::AfterIncompleteScan:
        journal_sdk::fail_read = 1;
        break;
    default:
        break;
    }
    if (point != ForgetPoint::BeforeStart) history_start();
    if (point == ForgetPoint::AfterIncompleteScan)
        require(journal_sdk::reads == 1 && !s_flash_scan_ok,
                "incomplete_scan_reaches_read_failure");
    const bool injected = point == ForgetPoint::DuringLookup || point == ForgetPoint::DuringScan;
    if (!injected) observe_forget();
    require(forget_called, "forget_interleaving_reached_real_entry");

    const bool ready = point == ForgetPoint::Ready || point == ForgetPoint::AfterIncompleteScan;
    if (!ready) {
        require(!forget_result, "unready_forget_refuses");
        require(journal_sdk::erases == 0 && journal_sdk::writes == 0 &&
                    journal_sdk::flash == before,
                "unready_forget_preserves_nor");
        if (!injected) return;
        // After the scan completes, the same boot can retry the physical part while suppressed.
        observe_forget();
    }

    require(forget_result, "ready_forget_succeeds");
    require(journal_sdk::erased_ranges ==
                    std::vector<std::pair<size_t, size_t>>{{0, HISTORY_FLASH_PARTITION_BYTES}} &&
                journal_sdk::writes == 0 &&
                std::all_of(journal_sdk::flash.begin(), journal_sdk::flash.end(),
                            [](uint8_t value) { return value == 0xff; }),
            "successful_forget_erases_entire_journal");
}

void restore_before_pending_bucket() {
    boot();
    journal_sdk::unix_origin = journal_sdk::unix_origin / HISTORY_DT_S * HISTORY_DT_S + 299;
    sdk::now_us              = 299000000;
    advance_raster_locked(sdk::now_us, 0);
    P().ring[0].ring.fold(430);

    sdk::now_us = 301500000;
    const auto stored_anchor =
        history_anchor_bucket(journal_sdk::unix_origin, 0, 0, HISTORY_DT_S, 0);
    const HistorySample stored[] = {400, 410};
    require(splice_locked(HistorySource::X10a, 0, stored, 2, 1, stored_anchor),
            "restore_splices_older_history");
    HistorySample samples[4] = {};
    HistoryMeta   meta;
    require(history_snapshot(0, samples, 4, nullptr, &meta) == 2 && meta.oldest_bucket == -2 &&
                meta.newest_age_s == 301 && meta.newest_commit_us == 0 && samples[0] == 400 &&
                samples[1] == 410,
            "restore_keeps_pending_bucket_open");
    advance_raster_locked(sdk::now_us, 1);
    require(history_snapshot(0, samples, 4, nullptr, &meta) == 3 && meta.oldest_bucket == -2 &&
                meta.newest_age_s == 1 && meta.newest_commit_us == 300000000 && samples[0] == 400 &&
                samples[1] == 410 && samples[2] == 430,
            "first_commit_preserves_restored_sample_identity");
    require(source_anchor_bucket_locked(HistorySource::X10a) == stored_anchor + 1,
            "late_first_commit_keeps_its_journal_bucket");
}

// Upgrade safety: legacy source-3 (RetiredCheckup) diagnostic records written by earlier firmware
// may sit interspersed with and NEWER than X10A/Modbus/ENV III 5-minute trend records in flash.
// Scanning must recognize them physically so s_flash_next_sequence and s_flash_next_slot advance
// past them, while trend restoration skips them and recovers all normal 24h sensor trends intact.
void legacy_checkup_skip() {
    journal_sdk::flash.assign(HISTORY_FLASH_PARTITION_BYTES, 0xff);
    const uint32_t x10a_fp =
        history_x10a_target_fingerprint("altherma_ebla_edla_d_series_4_8kw_monobloc", 44, 43, 'I');
    const uint32_t mb_fp        = history_homehub_target_fingerprint("homehub.local", 502, 1);
    const int64_t  now_bucket   = journal_sdk::unix_origin / HISTORY_DT_S;
    const int64_t  trend_bucket = now_bucket - 3;

    auto write_slot = [&](size_t slot, FlashJournalRecord& rec, size_t payload_bytes) {
        rec.header.commit = HISTORY_JOURNAL_ERASED;
        rec.header.crc    = history_journal_crc_bytes(rec.header, rec.payload, payload_bytes);
        rec.header.commit = HISTORY_JOURNAL_COMMITTED;
        require(esp_partition_write(&partition, history_journal_slot_offset(slot), &rec,
                                    sizeof(rec)) == ESP_OK,
                "seed_slot_write");
    };
    auto make_retired_checkup = [&](size_t slot, uint64_t seq, uint32_t catalog_fp, int64_t hour) {
        FlashJournalRecord rec;
        std::memset(&rec, 0xff, sizeof(rec));
        rec.header.magic       = HISTORY_JOURNAL_MAGIC;
        rec.header.version     = HISTORY_JOURNAL_VERSION;
        rec.header.source      = static_cast<uint8_t>(HistoryJournalSource::RetiredCheckup);
        rec.header.flags       = 0;
        rec.header.catalog_fp  = catalog_fp;
        rec.header.slot_bytes  = HISTORY_JOURNAL_SLOT_BYTES;
        rec.header.value_count = 32;
        rec.header.dt_s        = HISTORY_JOURNAL_RETIRED_CHECKUP_DT_S;
        rec.header.sequence    = seq;
        rec.header.bucket      = hour;
        rec.header.rings[0]    = static_cast<uint16_t>(TREND_COUNT);
        rec.header.rings[1]    = static_cast<uint16_t>(HOMEHUB_HISTORY_COUNT);
        rec.header.rings[2]    = static_cast<uint16_t>(ENV3_HISTORY_COUNT);
        rec.header.reserved    = 0;
        std::memset(rec.payload, 0x42, 32 * sizeof(HistorySample));
        write_slot(slot, rec, 32 * sizeof(HistorySample));
    };
    auto make_trend = [&](size_t slot, uint64_t seq, HistoryJournalSource src, uint32_t scope_fp,
                          HistorySample sample0) {
        FlashJournalRecord rec;
        std::memset(&rec, 0xff, sizeof(rec));
        const size_t count     = history_journal_source_rings(src);
        rec.header.magic       = HISTORY_JOURNAL_MAGIC;
        rec.header.version     = HISTORY_JOURNAL_VERSION;
        rec.header.source      = static_cast<uint8_t>(src);
        rec.header.flags       = scope_fp ? HISTORY_JOURNAL_FLAG_TARGET_SCOPED : 0;
        rec.header.catalog_fp  = history_catalog_fingerprint();
        rec.header.slot_bytes  = HISTORY_JOURNAL_SLOT_BYTES;
        rec.header.value_count = static_cast<uint16_t>(count);
        rec.header.dt_s        = HISTORY_DT_S;
        rec.header.sequence    = seq;
        rec.header.bucket      = trend_bucket;
        rec.header.rings[0]    = static_cast<uint16_t>(TREND_COUNT);
        rec.header.rings[1]    = static_cast<uint16_t>(HOMEHUB_HISTORY_COUNT);
        rec.header.rings[2]    = static_cast<uint16_t>(ENV3_HISTORY_COUNT);
        rec.header.reserved    = 0;
        if (scope_fp) history_journal_set_scope(rec.header, scope_fp);
        std::vector<HistorySample> vals(count, HISTORY_NO_READING);
        vals[0] = sample0;
        std::memcpy(rec.payload, vals.data(), count * sizeof(HistorySample));
        write_slot(slot, rec, count * sizeof(HistorySample));
    };

    // Slot 0: legacy diagnostic record before trends.
    make_retired_checkup(0, 10, 0x11223344u, journal_sdk::unix_origin / 3600 - 2);
    // Slots 1, 2, 3: real X10A, Modbus, ENV III 5-min trend records.
    make_trend(1, 11, HistoryJournalSource::X10a, x10a_fp, 355);
    make_trend(2, 12, HistoryJournalSource::Modbus, mb_fp, 412);
    make_trend(3, 13, HistoryJournalSource::Env3, 0, 215);
    // Slot 4: legacy diagnostic record NEWER than all trend records (seq 50).
    make_retired_checkup(4, 50, 0x55667788u, journal_sdk::unix_origin / 3600 - 1);

    boot(false);
    require(s_flash_scan_ok, "scan_succeeds_with_retired_checkup_records");
    require(s_flash_next_sequence == 51 && s_flash_next_slot == 5,
            "scan_advances_sequence_and_slot_past_retired_checkup");

    // Trigger trend restoration with synced clock and verify all 3 sensor trends came back intact.
    for (int i = 0; i < 40; ++i) history_service_flash_restore();
    HistorySample samples[8] = {};
    HistoryMeta   meta{};
    require(history_snapshot(0, samples, 8, nullptr, &meta) >= 1 && samples[0] == 355,
            "x10a_trend_survives_retired_checkup_records");
    require(history_modbus_snapshot(0, samples, 8, nullptr, &meta) >= 1 && samples[0] == 412,
            "modbus_trend_survives_retired_checkup_records");
    require(history_env3_snapshot(0, samples, 8, nullptr, &meta) >= 1 && samples[0] == 215,
            "env3_trend_survives_retired_checkup_records");

    // Verify next live append lands at slot 5 with sequence 51 without overwriting legacy records.
    seed_env3_bucket();
    require(history_flash_service_journal(2, 0) >= 1u, "live_append_after_retired_checkup");
    require(s_flash_next_sequence >= 52 && s_flash_next_slot >= 6,
            "live_append_uses_monotonic_sequence_past_retired_checkup");
}

void comp_starts_persist_across_ota() {
    boot();
    const uint32_t target_fp = current_mb_target_fp(daik::detail::cfg);
    require(target_fp != 0, "comp_starts_target_fp_nonzero");

    // 1. Record observed compressor starts and flush via the shutdown/OTA handler.
    ModbusCompStartsTracker tr;
    tr.observe_sample(1, 1, false, 10000);
    tr.observe_sample(1, 1, true, 15000);
    tr.observe_sample(1, 1, false, 20000);
    tr.observe_sample(1, 1, true, 25000);
    CompStartsFlashPayload saved{};
    tr.export_payload(25000, saved);
    history_comp_starts_update(saved, target_fp, true);
    history_flash_save();
    require(journal_sdk::writes > 0, "comp_starts_shutdown_writes_flash");

    // 2. Simulate an OTA reboot where .noinit did NOT survive and wall clock moved forward by 2 h.
    std::memset(&s_comp_starts_store, 0, sizeof(s_comp_starts_store));
    sdk::mutex_count         = 0;
    sdk::reset_reason        = 1;
    s_mtx                    = nullptr;
    s_flash_mtx              = nullptr;
    s_flash_shutdown_started = false;
    s_flash_forgotten        = false;
    s_flash_restore_done     = false;
    s_flash_scan_ok          = false;
    s_flash_restore_ring     = 0;
    journal_sdk::unix_origin += 2 * 3600;
    sdk::now_us = 1000000;
    boot(/*clear_flash=*/false);
    CompStartsFlashPayload restored{};
    uint32_t               age_hours = 99;
    require(!history_comp_starts_consume_restore(target_fp, restored, age_hours),
            "no_noinit_restore_when_ram_cleared");
    history_service_flash_restore();
    require(history_comp_starts_consume_restore(target_fp, restored, age_hours),
            "flash_restore_delivers_comp_starts_after_ota");
    require(age_hours == 2u && restored.observed == 1 && restored.starts_session == 2u &&
                restored.bins[0].starts == 2u && restored.bins[0].observed_s == 15u,
            "flash_restore_preserves_counts_and_wall_age");
    require(!history_comp_starts_consume_restore(target_fp, restored, age_hours),
            "flash_restore_consumed_once");

    // 3. Seal .noinit and simulate a power-preserving soft reboot (RAM survives immediately).
    history_comp_starts_update(restored, target_fp, false);
    sdk::mutex_count         = 0;
    sdk::reset_reason        = 3; // ESP_RST_SW (power-preserving reset)
    s_mtx                    = nullptr;
    s_flash_mtx              = nullptr;
    s_flash_shutdown_started = false;
    s_flash_forgotten        = false;
    s_flash_restore_done     = false;
    s_flash_scan_ok          = false;
    s_flash_restore_ring     = 0;
    journal_sdk::synced      = false; // .noinit must adopt even before SNTP sync
    boot(/*clear_flash=*/false);
    require(history_comp_starts_consume_restore(target_fp, restored, age_hours),
            "noinit_restores_comp_starts_before_sntp");
    require(age_hours == 0u && restored.starts_session == 2u,
            "noinit_restore_has_zero_age_and_counts");
    // Once SNTP syncs later, flash must not re-deliver a duplicate restore over .noinit.
    journal_sdk::synced = true;
    history_service_flash_restore();
    require(!history_comp_starts_consume_restore(target_fp, restored, age_hours),
            "noinit_adoption_suppresses_duplicate_flash_restore");

    // 4. Changing target / factory forget clears persisted state cleanly.
    const uint32_t other_fp = history_homehub_target_fingerprint("other.local", 502, 1);
    history_modbus_reset(other_fp);
    require(!history_comp_starts_consume_restore(target_fp, restored, age_hours),
            "target_reset_clears_old_comp_starts");
    require(history_flash_forget(), "factory_forget_erases_comp_starts");
}
} // namespace
} // namespace daik

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::string name = argv[1];
    daik::active_case      = name;
    try {
        if (name == "legacy_checkup_skip" && argc == 2)
            daik::legacy_checkup_skip();
        else if (name == "comp_starts_persist_across_ota" && argc == 2)
            daik::comp_starts_persist_across_ota();
        else if (name == "nor_contract" && argc == 2)
            daik::nor_contract();
        else if (name == "restore_before_pending_bucket" && argc == 2)
            daik::restore_before_pending_bucket();
        else if (name == "sequence_rejections" && argc == 2)
            daik::sequence_rejections();
        else if (name == "trend_sequence_prepare" && argc == 2)
            daik::trend_sequence("prepare");
        else if (name == "trend_sequence_readback" && argc == 2)
            daik::trend_sequence("readback");
        else if (name == "trend_sequence_commit_error" && argc == 2)
            daik::trend_sequence("commit_error");
        else if (name == "forget_before_start" && argc == 2)
            daik::forget_case(daik::ForgetPoint::BeforeStart);
        else if (name == "forget_during_lookup" && argc == 2)
            daik::forget_case(daik::ForgetPoint::DuringLookup);
        else if (name == "forget_during_scan" && argc == 2)
            daik::forget_case(daik::ForgetPoint::DuringScan);
        else if (name == "forget_missing_partition" && argc == 2)
            daik::forget_case(daik::ForgetPoint::MissingPartition);
        else if (name == "forget_wrong_address" && argc == 2)
            daik::forget_case(daik::ForgetPoint::WrongAddress);
        else if (name == "forget_wrong_size" && argc == 2)
            daik::forget_case(daik::ForgetPoint::WrongSize);
        else if (name == "forget_missing_history_mutex" && argc == 2)
            daik::forget_case(daik::ForgetPoint::MissingHistoryMutex);
        else if (name == "forget_missing_flash_mutex" && argc == 2)
            daik::forget_case(daik::ForgetPoint::MissingFlashMutex);
        else if (name == "forget_ready" && argc == 2)
            daik::forget_case(daik::ForgetPoint::Ready);
        else if (name == "forget_incomplete_scan" && argc == 2)
            daik::forget_case(daik::ForgetPoint::AfterIncompleteScan);
        else
            throw std::runtime_error("unknown_case");
    } catch (const std::exception& ex) {
        std::cout << "FAIL oracle=" << ex.what() << " case=" << name
                  << " reads=" << journal_sdk::reads << " writes=" << journal_sdk::writes
                  << " erases=" << journal_sdk::erases << "\n";
        return 1;
    }
    std::cout << "PASS case=" << name << " reads=" << journal_sdk::reads
              << " writes=" << journal_sdk::writes << " erases=" << journal_sdk::erases << "\n";
    return 0;
}
