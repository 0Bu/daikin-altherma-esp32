#include "limit_deficit_store.hpp"
#include "logic/limit_deficit_payload.hpp"
#include "sntp_time.hpp"
#include "sdk.hpp"
#include <array>
#include <climits>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <string>

using namespace daik;
using namespace daik::logic;
namespace ld = limit_deficit;
namespace lh = limit_deficit_hourly;

constexpr int64_t S = 1000000LL, H = 3600000000LL, ORIGIN = 472222LL * H;
static unsigned   checks = 0;
#define CHECK(x)                                                                                   \
    do {                                                                                           \
        ++checks;                                                                                  \
        if (!(x)) {                                                                                \
            std::fprintf(stderr, "FAIL %d: %s\n", __LINE__, #x);                                   \
            std::exit(1);                                                                          \
        }                                                                                          \
    } while (0)

struct Record {
    HistoryJournalHeader header;
    uint8_t              payload[192];
};
static_assert(sizeof(Record) == 256);

static std::array<Record, HISTORY_JOURNAL_SLOT_COUNT> flash;
static std::array<bool, HISTORY_JOURNAL_SLOT_COUNT>   failures;
alignas(Record) static uint8_t scratch[4096];
static uint64_t               sequence = 1;
static uint16_t               cursor   = 0;
static LimitDeficitFlashPiece piece;
static uint8_t                wire[192];

bool daik::time_synced() { return sdk::synced; }
void daik::time_now(int64_t& seconds, int32_t& milliseconds) {
    const auto n = sdk::origin_us + sdk::now_us;
    seconds      = n / S;
    milliseconds = int32_t(n % S / 1000);
}

static void flash_init_erased() {
    std::memset(flash.data(), 0xff, sizeof(flash));
    failures.fill(false);
    sequence = 1;
    cursor   = 0;
}

static bool flash_load(const char* path) {
    FILE* f = std::fopen(path, "rb");
    if (!f) return false;
    const size_t got = std::fread(flash.data(), sizeof(Record), flash.size(), f);
    std::fclose(f);
    if (got != flash.size()) return false;
    sequence = 1;
    cursor   = 0;
    for (size_t i = 0; i < flash.size(); ++i) {
        if (flash[i].header.magic == HISTORY_JOURNAL_MAGIC &&
            flash[i].header.commit == HISTORY_JOURNAL_COMMITTED &&
            flash[i].header.sequence >= sequence) {
            sequence = flash[i].header.sequence + 1;
            cursor   = static_cast<uint16_t>((i + 1) % flash.size());
        }
    }
    return true;
}

static bool flash_save(const char* path) {
    FILE* f = std::fopen(path, "wb");
    if (!f) return false;
    const size_t put = std::fwrite(flash.data(), sizeof(Record), flash.size(), f);
    std::fclose(f);
    return put == flash.size();
}

static bool physical(const Record& r) {
    return history_journal_checkup_header_structural_matches(r.header, 3600) &&
           history_journal_payload_bytes(r.header) <= 192 &&
           r.header.crc == history_journal_crc_bytes(r.header, r.payload,
                                                     history_journal_payload_bytes(r.header));
}

static bool reader(uint16_t slot, lh::View& v) {
    CHECK(slot < flash.size());
    CHECK(!sdk::mutex || !sdk::mutex->owned);
    ++sdk::reads;
    if (failures[slot]) return false;
    auto* r = new (scratch) Record;
    std::memcpy(r, &flash[slot], sizeof(*r));
    v = {&r->header, r->payload, 192, physical(*r)};
    return true;
}

static void drain_flash(size_t max_writes = 64) {
    for (size_t s = 0; s < 128 && limit_deficit_status().restore_pending; ++s) {
        limit_deficit_flash_service(reader, LIMIT_DEFICIT_FLASH_MAX_READS);
    }
    limit_deficit_flash_service(reader, LIMIT_DEFICIT_FLASH_MAX_READS);
    for (size_t w = 0; w < max_writes; ++w) {
        std::memset(wire, 0xff, sizeof(wire));
        if (!limit_deficit_flash_next(reader, sequence, piece, wire, sizeof(wire))) break;
        const size_t per = HISTORY_FLASH_ERASE_BYTES / HISTORY_JOURNAL_SLOT_BYTES;
        if (cursor % per == 0) {
            const auto perm = limit_deficit_flash_erase_permission(reader, cursor);
            if (perm == LimitDeficitErasePermission::Protected) {
                cursor = static_cast<uint16_t>((cursor + per) % flash.size());
                limit_deficit_flash_deferred(piece);
                continue;
            }
            if (perm == LimitDeficitErasePermission::Pending) {
                limit_deficit_flash_deferred(piece);
                break;
            }
            std::memset(&flash[cursor], 0xff, HISTORY_FLASH_ERASE_BYTES);
            limit_deficit_flash_sector_erased(cursor);
        }
        Record rec;
        std::memset(&rec, 0xff, sizeof(rec));
        auto& h       = rec.header;
        h.magic       = HISTORY_JOURNAL_MAGIC;
        h.version     = HISTORY_JOURNAL_VERSION;
        h.source      = uint8_t(HistoryJournalSource::Checkup);
        h.flags       = 0;
        h.catalog_fp  = lh::fingerprint(piece.kind);
        h.value_count = uint16_t(piece.bytes / 2);
        h.slot_bytes  = HISTORY_JOURNAL_SLOT_BYTES;
        h.sequence    = piece.sequence;
        h.bucket      = piece.bucket;
        h.dt_s        = 3600;
        h.rings[0]    = TREND_COUNT;
        h.rings[1]    = HOMEHUB_HISTORY_COUNT;
        h.rings[2]    = ENV3_HISTORY_COUNT;
        std::memcpy(rec.payload, wire, piece.bytes);
        h.crc         = history_journal_crc_bytes(h, rec.payload, piece.bytes);
        h.commit      = HISTORY_JOURNAL_COMMITTED;
        flash[cursor] = rec;
        const lh::View readback{&flash[cursor].header, flash[cursor].payload, 192,
                                physical(flash[cursor])};
        limit_deficit_flash_appended(piece, cursor, readback);
        cursor = static_cast<uint16_t>((cursor + 1) % flash.size());
        ++sequence;
        limit_deficit_flash_service(reader, 0);
    }
}

static ld::Sample make_sample(bool sh, int16_t lwt, int16_t tgt, ld::Bit silent, ld::Bit pl,
                              uint8_t pl_mask = 0) {
    ld::Sample s{};
    s.space_heating_confirmed                         = sh;
    s.lwt_tenths                                      = lwt;
    s.target_tenths                                   = tgt;
    s.power_limit_steps_mask                          = pl_mask;
    s.limiter[size_t(ld::LimiterChannel::SilentMode)] = silent;
    s.limiter[size_t(ld::LimiterChannel::PowerLimit)] = pl;
    return s;
}

static void case_bootstrap_and_settle() {
    flash_init_erased();
    sdk::origin_us      = ORIGIN;
    sdk::now_us         = 10 * S;
    sdk::synced         = true;
    const uint16_t caps = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode) |
                          ld::limiter_mask(ld::LimiterChannel::PowerLimit);
    limit_deficit_start(true, 10);
    limit_deficit_bind(0x1111u, 0x2222u, 0x3333u, 1, caps, true);
    drain_flash();
    auto st = limit_deficit_status();
    CHECK(st.confirmed && st.dated && !st.restore_pending);
    sdk::now_us += S;

    // Walk 900 s settling + 100 s deficit (50 s unthrottled + 50 s SilentMode ON).
    for (int i = 0; i <= 90; ++i) {
        limit_deficit_record(sdk::now_us, make_sample(true, 310, 350, ld::Bit::Off, ld::Bit::Off));
        if (i < 90) sdk::now_us += 10 * S;
    }
    st = limit_deficit_status();
    CHECK(st.space_heating_us == 900 * uint64_t(S) && st.settled_us == 0);
    for (int i = 0; i < 5; ++i) {
        sdk::now_us += 10 * S;
        limit_deficit_record(sdk::now_us, make_sample(true, 310, 350, ld::Bit::Off, ld::Bit::Off));
    }
    // 10 s transition Off -> On -> unknown_limiter_deficit, then 40 s On -> On ->
    // any_limiter_deficit.
    for (int i = 0; i < 5; ++i) {
        sdk::now_us += 10 * S;
        limit_deficit_record(sdk::now_us, make_sample(true, 310, 350, ld::Bit::On, ld::Bit::Off));
    }
    LimitDeficitPayloadFields fields{};
    limit_deficit_payload(fields);
    CHECK(fields.confirmed && fields.dated && fields.has_observed);
    CHECK(fields.space_heating_s == 1000 && fields.settled_s == 100);
    CHECK(fields.deficit_s == 100 && fields.unthrottled_deficit_s == 50);
    CHECK(fields.any_limiter_deficit_s == 40 && fields.unknown_limiter_deficit_s == 10);
    CHECK(fields.min_deviation_tenths == -40);
    CHECK(!fields.deficit_notice && !fields.limited_deficit_notice);
}

static void case_reboot_write(const char* flash_path) {
    flash_init_erased();
    sdk::origin_us      = ORIGIN;
    sdk::now_us         = 10 * S;
    sdk::synced         = true;
    const uint16_t caps = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode);
    limit_deficit_start(true, 10);
    limit_deficit_bind(0x1111u, 0x2222u, 0x3333u, 1, caps, true);
    drain_flash();
    sdk::now_us += S;

    // Feed 1900 s: 900 s settle + 1000 s deficit inside hour 0, then cross into hour 1 and seal.
    for (int i = 0; i <= 190; ++i) {
        limit_deficit_record(sdk::now_us,
                             make_sample(true, 300, 350, ld::Bit::On, ld::Bit::Unknown));
        if (i < 190) sdk::now_us += 10 * S;
    }
    sdk::now_us = H + 20 * S;
    limit_deficit_expire();
    limit_deficit_seal();
    drain_flash();
    const auto st = limit_deficit_status();
    CHECK(st.confirmed && st.observed_hours >= 1 && !st.persistence_pending);
    CHECK(st.deficit_us == 1000ULL * S && st.any_limiter_deficit_us == 1000ULL * S);
    CHECK(flash_save(flash_path));
}

static void case_reboot_restore(const char* flash_path) {
    CHECK(flash_load(flash_path));
    sdk::origin_us      = ORIGIN;
    sdk::now_us         = H + 60 * S;
    sdk::synced         = true;
    const uint16_t caps = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode);
    limit_deficit_start(true, 10);
    limit_deficit_bind(0x1111u, 0x2222u, 0x3333u, 1, caps, true);
    for (size_t s = 0; s < 128 && limit_deficit_status().restore_pending; ++s) {
        limit_deficit_flash_service(reader, LIMIT_DEFICIT_FLASH_MAX_READS);
    }

    LimitDeficitPayloadFields fields{};
    limit_deficit_payload(fields);
    CHECK(fields.confirmed && fields.dated && !fields.restore_pending);
    CHECK(fields.observed_hours >= 1);
    CHECK(fields.space_heating_s == 1900 && fields.settled_s == 1000 && fields.deficit_s == 1000);
    CHECK(fields.any_limiter_deficit_s == 1000);
    CHECK(fields.overlap_deficit_s[size_t(ld::LimiterChannel::SilentMode)] == 1000);
    CHECK(fields.min_deviation_tenths == -50);
}

static void case_corrupt_and_torn() {
    flash_init_erased();
    sdk::origin_us = ORIGIN;
    sdk::now_us    = H + 60 * S;
    sdk::synced    = true;
    // Plant one torn uncommitted slot + one CRC-corrupt Data header in flash.
    Record torn{};
    std::memset(&torn, 0xff, sizeof(torn));
    torn.header.magic      = HISTORY_JOURNAL_MAGIC;
    torn.header.version    = HISTORY_JOURNAL_VERSION;
    torn.header.source     = uint8_t(HistoryJournalSource::Checkup);
    torn.header.catalog_fp = lh::fingerprint(lh::Kind::Data);
    torn.header.sequence   = 5;
    torn.header.bucket     = ORIGIN / H;
    torn.header.dt_s       = 3600;
    flash[0]               = torn;

    Record bad             = torn;
    bad.header.commit      = HISTORY_JOURNAL_COMMITTED;
    bad.header.value_count = lh::DATA_BYTES / 2;
    bad.header.slot_bytes  = HISTORY_JOURNAL_SLOT_BYTES;
    bad.header.sequence    = 6;
    bad.header.crc         = 0x12345678u; // invalid CRC
    flash[1]               = bad;

    const uint16_t caps = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode);
    limit_deficit_start(true, 10);
    limit_deficit_bind(0x1111u, 0x2222u, 0x3333u, 1, caps, true);
    drain_flash();

    const auto st = limit_deficit_status();
    CHECK(st.confirmed && st.restore_pending);
    CHECK((st.flags & lh::Incomplete) != 0);
    CHECK(st.space_heating_us == 0 && st.deficit_us == 0 && st.observed_hours == 0);
}

static void case_reset_fence_and_forget() {
    flash_init_erased();
    sdk::origin_us      = ORIGIN;
    sdk::now_us         = 10 * S;
    sdk::synced         = true;
    const uint16_t caps = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode);
    limit_deficit_start(true, 10);
    limit_deficit_bind(0x1111u, 0x2222u, 0x3333u, 1, caps, true);
    drain_flash();
    sdk::now_us += S;

    for (int i = 0; i <= 100; ++i) {
        limit_deficit_record(sdk::now_us,
                             make_sample(true, 300, 350, ld::Bit::On, ld::Bit::Unknown));
        if (i < 100) sdk::now_us += 10 * S;
    }
    CHECK(limit_deficit_status().settled_us == 100ULL * S);
    sdk::now_us = H + 20 * S;
    limit_deficit_expire();
    drain_flash();
    CHECK(sequence >= 2); // At least 1 Data record written.

    // Reset writes retirement fence; counters return to 0 and no persistence_pending remains after
    // drain.
    limit_deficit_reset();
    limit_deficit_bind(0x1111u, 0x2222u, 0x3333u, 2, caps, true);
    drain_flash();
    auto st = limit_deficit_status();
    CHECK(st.settled_us == 0 && st.deficit_us == 0 && !st.persistence_pending);

    // Forget wipes cleanly.
    limit_deficit_forget();
    st = limit_deficit_status();
    CHECK(!st.confirmed && st.observed_hours == 0);
}

static void case_hot_pool_and_erase_protect() {
    flash_init_erased();
    sdk::origin_us      = ORIGIN;
    sdk::now_us         = 10 * S;
    sdk::synced         = true;
    const uint16_t caps = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode);
    limit_deficit_start(true, 10);
    limit_deficit_bind(0x1111u, 0x2222u, 0x3333u, 1, caps, true);
    drain_flash();

    // Populate 4 distinct UTC hours (demoting beyond kHotCap=2 into CleanTotals).
    for (int hr = 0; hr < 4; ++hr) {
        sdk::now_us = hr * H + 10 * S;
        for (int s = 0; s < 10; ++s) {
            limit_deficit_record(sdk::now_us,
                                 make_sample(true, 300, 350, ld::Bit::Off, ld::Bit::Unknown));
            sdk::now_us += 10 * S;
        }
        sdk::now_us = (hr + 1) * H + 5 * S;
        limit_deficit_expire();
        drain_flash();
    }
    const auto st = limit_deficit_status();
    CHECK(st.observed_hours == 4 && !st.persistence_pending);
    // Sector 0 holds committed active 24h records -> MUST be Protected!
    CHECK(limit_deficit_flash_erase_permission(reader, 0) ==
          LimitDeficitErasePermission::Protected);
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::string name = argv[1];
    if (name == "bootstrap_and_settle")
        case_bootstrap_and_settle();
    else if (name == "reboot_write" && argc >= 3)
        case_reboot_write(argv[2]);
    else if (name == "reboot_restore" && argc >= 3)
        case_reboot_restore(argv[2]);
    else if (name == "corrupt_and_torn")
        case_corrupt_and_torn();
    else if (name == "reset_fence_and_forget")
        case_reset_fence_and_forget();
    else if (name == "hot_pool_and_erase_protect")
        case_hot_pool_and_erase_protect();
    else {
        std::fprintf(stderr, "unknown case %s\n", name.c_str());
        return 2;
    }
    CHECK(limit_deficit_private_static_bytes() <= 2800);
    CHECK(!sdk::mutex || !sdk::mutex->owned);
    std::printf("PASS %s %u checks static-bytes=%zu\n", name.c_str(), checks,
                limit_deficit_private_static_bytes());
    return 0;
}
