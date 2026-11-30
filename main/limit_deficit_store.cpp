// Independent atomic single-stream hourly persistence for observed limiter flags and settled
// space-heating LWT deficit; scope fences and physical readback bind each complete revision.
#include "limit_deficit_store.hpp"
#include "esp_timer.h"
#include "logic/limit_deficit_payload.hpp"
#include "rtos_guard.hpp"
#include "sntp_time.hpp"
#include <climits>
#include <cstring>

namespace daik {
namespace ld_detail {
namespace ld = logic::limit_deficit;
namespace lh = logic::limit_deficit_hourly;

enum CellState : uint8_t {
    Occupied      = 1,
    Live          = 2,
    Dirty         = 4,
    BaseKnown     = 8,
    BasePresent   = 16,
    Refused       = 32,
    DurableSeen   = 64,
    RefSuperseded = 128
};

constexpr uint8_t  kHotCap   = 2;
constexpr uint8_t  kNoHot    = 3;
constexpr uint8_t  kNoOwner  = 0xff;
constexpr uint16_t kSlotMask = 0x3FFFu;
static_assert(logic::HISTORY_JOURNAL_SLOT_COUNT <= kSlotMask + 1u);

struct CellMeta {
    uint64_t revision = 0;
    uint32_t bucket   = 0;
    uint32_t first    = 0;
    uint32_t last     = 0;
    uint16_t slot_hot = 0; // bits 0..13: slot, bits 14..15: hot (kNoHot=3)
    uint8_t  flags    = 0;
    uint8_t  state    = 0;
    uint16_t slot() const { return static_cast<uint16_t>(slot_hot & kSlotMask); }
    uint8_t  hot() const { return static_cast<uint8_t>((slot_hot >> 14) & 3u); }
    void     set_slot(uint16_t s) {
        slot_hot = static_cast<uint16_t>((slot_hot & ~kSlotMask) | (s & kSlotMask));
    }
    void set_hot(uint8_t h) {
        slot_hot = static_cast<uint16_t>((slot_hot & kSlotMask) | ((uint16_t(h) & 3u) << 14));
    }
};
static_assert(sizeof(CellMeta) == 24, "24 compact hourly cell metadata entries");

struct HotCell {
    ld::Hour counters;
    uint32_t mutation = 0;
    uint8_t  owner    = kNoOwner;
    uint8_t  pad[3]{};
};
static_assert(sizeof(HotCell) <= 240, "bounded active/dirty hot-cell pool slot");

bool has_evidence(const ld::Hour& c) {
    return c.samples || c.limiter_observed_us || c.space_heating_us;
}

bool clean_meta_matches(const CellMeta& c, const lh::Data& d) {
    return c.first == d.first && c.last == d.last && c.flags == d.flags;
}

bool clean_reference_matches(const ld::Hour& counters, const CellMeta& c, const lh::Data& d) {
    return clean_meta_matches(c, d) && lh::same_wire_counters(counters, d.counters);
}

struct Retirement {
    lh::Identity identity;
    uint32_t     token  = 0;
    uint8_t      reason = 0;
};

struct KnownFence {
    lh::Identity identity;
    uint64_t     sequence = 0;
};

struct ClaimMeta {
    lh::Identity identity;
    uint16_t     capabilities = 0, lost = 0;
    uint8_t      flags = 0, reason = 0;
};

struct Scan {
    uint64_t mutation = 0, future = 0;
    int64_t  wall   = 0;
    uint32_t epoch  = 0;
    uint16_t next   = 0;
    uint8_t  replay = 0;
    bool     active = false, reading = false;
};

struct Erase {
    uint64_t                    mutation = 0, cutoff = 0;
    uint32_t                    epoch = 0;
    uint16_t                    first = 0, next = 0;
    uint8_t                     phase  = 0;
    LimitDeficitErasePermission result = LimitDeficitErasePermission::Pending;
};

StaticSemaphore_t s_ld_mutex_storage;
SemaphoreHandle_t s_ld_mutex = nullptr;
CellMeta          s_ld_cells[lh::HOURS];
HotCell           s_ld_hot[kHotCap];
lh::CleanTotals   s_ld_clean_totals;
Retirement        s_ld_retire[4];
KnownFence        s_ld_fences[lh::FENCES];
lh::Identity      s_ld_identity;
ld::State         s_ld_reducer;
union Work {
    struct {
        ld::Hour  delta;
        lh::Split split;
    } record;
    lh::Data  write;
    lh::Fence write_fence;
    constexpr Work() : record{} {}
} s_ld_work;
union ReadBuf {
    lh::Data  data;
    lh::Fence fence;
    constexpr ReadBuf() : data{} {}
} s_ld_read_buf;
ClaimMeta              s_ld_claim_meta;
uint8_t                s_ld_wire[lh::DATA_BYTES];
LimitDeficitFlashPiece s_ld_piece{0};
Scan                   s_ld_scan;
Erase                  s_ld_erase;
uint64_t               s_ld_highest = 0, s_ld_floor = 0, s_ld_physical = 0, s_ld_current_fence = 0;
uint32_t               s_ld_epoch = 0, s_ld_generation = 0, s_ld_token = 0, s_ld_claim_mutation = 0;
uint16_t               s_ld_caps = 0, s_ld_dropped = 0, s_ld_flags = 0, s_ld_clean_dropped = 0;
uint8_t                s_ld_clean_flags = 0, s_ld_clean_hours = 0, s_ld_clean_replay = 0;
bool s_ld_enabled = false, s_ld_confirmed = false, s_ld_sealed = false, s_ld_clock_bad = false,
     s_ld_hard     = false;
bool    s_ld_proof = false, s_ld_claim = false, s_ld_outstanding = false, s_ld_deferred = false;
int64_t s_ld_offset = 0, s_ld_last_mono = 0, s_ld_last_wall = 0, s_ld_sample = -1,
        s_ld_read_limit = -1, s_ld_retry = 0;
bool s_ld_anchored = false, s_ld_clean_dirty = false;

constexpr size_t kPrivateStaticBytes =
    sizeof(s_ld_cells) + sizeof(s_ld_hot) + sizeof(s_ld_clean_totals) + sizeof(s_ld_retire) +
    sizeof(s_ld_fences) + sizeof(s_ld_identity) + sizeof(s_ld_reducer) + sizeof(s_ld_work) +
    sizeof(s_ld_read_buf) + sizeof(s_ld_claim_meta) + sizeof(s_ld_wire) + sizeof(s_ld_piece) +
    sizeof(s_ld_scan) + sizeof(s_ld_erase) + sizeof(s_ld_mutex_storage) + sizeof(s_ld_mutex) +
    sizeof(s_ld_highest) * 4 + sizeof(s_ld_epoch) * 4 + sizeof(s_ld_caps) * 4 +
    sizeof(s_ld_clean_flags) * 3 + sizeof(s_ld_enabled) * 10 + sizeof(s_ld_offset) * 6 +
    sizeof(s_ld_anchored) * 2;
static_assert(kPrivateStaticBytes <= 2800,
              "limit deficit store static DRAM budget must remain <= 2800 B");

struct Slice {
    size_t  left;
    int64_t start;
    explicit Slice(size_t n) : left(n < 256 ? n : 256), start(esp_timer_get_time()) {}
    bool take() {
        const auto now = esp_timer_get_time();
        if (!left || now < 0 || start < 0 || now < start || now - start >= 5000) return false;
        --left;
        return true;
    }
};

[[gnu::noinline]] int64_t limit_wall_now() noexcept {
    if (!time_synced()) return -1;
    int64_t sec = -1;
    int32_t ms  = 0;
    time_now(sec, ms);
    return sec < 0 || sec > (INT64_MAX - 999999) / 1000000 || ms < 0 || ms > 999
               ? -1
               : sec * 1000000 + ms * 1000;
}

void loss() noexcept {
    if (s_ld_dropped < UINT16_MAX) ++s_ld_dropped;
    s_ld_flags |= lh::Loss;
}

[[gnu::noinline]] void hard_loss() noexcept {
    s_ld_hard = true;
    loss();
}

uint32_t token() noexcept {
    if (s_ld_token == UINT32_MAX) {
        s_ld_hard = true;
        return 0;
    }
    return ++s_ld_token;
}

void invalidate() noexcept {
    s_ld_proof = false;
    if (s_ld_physical == UINT64_MAX)
        s_ld_hard = true;
    else
        ++s_ld_physical;
}

[[gnu::noinline]] void invalidate_retry() noexcept {
    invalidate();
    s_ld_retry = 0;
}

void known_append() noexcept {
    if (s_ld_physical == UINT64_MAX) {
        s_ld_hard = true;
        return;
    }
    ++s_ld_physical;
    if (s_ld_proof && s_ld_scan.active && s_ld_scan.reading && s_ld_scan.epoch == s_ld_epoch)
        s_ld_scan.mutation = s_ld_physical;
    s_ld_erase.phase = 0;
}

void reset_cell(CellMeta& c) noexcept {
    lh::zero_object(c);
    c.set_hot(kNoHot);
}

void clear_cell_ref(CellMeta& c) noexcept {
    c.revision = 0;
    c.set_slot(0);
}

void init_hot_slot(uint8_t i, uint8_t owner) noexcept {
    lh::reset_hour(s_ld_hot[i].counters);
    s_ld_hot[i].mutation = 0;
    s_ld_hot[i].owner    = owner;
}

void release_hot(CellMeta& c) noexcept {
    const uint8_t h = c.hot();
    if (h < kHotCap) init_hot_slot(h, kNoOwner);
    c.set_hot(kNoHot);
}

[[gnu::noinline]] void drop_cell_and_hot(CellMeta& c) noexcept {
    release_hot(c);
    reset_cell(c);
}

void invalidate_clean() noexcept {
    s_ld_clean_dirty  = true;
    s_ld_clean_replay = 0;
}

[[gnu::noinline]] void reset_clean_state() noexcept {
    lh::reset_clean_totals(s_ld_clean_totals);
    s_ld_clean_hours   = 0;
    s_ld_clean_flags   = 0;
    s_ld_clean_dropped = 0;
}

uint16_t wire_report_flags(uint8_t wf) noexcept {
    return static_cast<uint16_t>((wf & lh::WireClock ? lh::Clock : 0) |
                                 (wf & lh::WireLoss ? lh::Loss : 0));
}

[[gnu::noinline]] void absorb_wire_meta(const lh::Data& d) noexcept {
    if (d.lost > s_ld_dropped) s_ld_dropped = d.lost;
    s_ld_flags |= wire_report_flags(d.flags);
}

void fold_clean_cell(size_t idx, const lh::Data& d, bool rebuilding = false) noexcept {
    auto& c = s_ld_cells[idx];
    c.flags |= d.flags;
    if (d.lost > s_ld_dropped) s_ld_dropped = d.lost;
    c.state = static_cast<uint8_t>((c.state & ~Live) | BaseKnown | BasePresent);
    c.set_hot(kNoHot);
    if (!s_ld_clean_dirty || rebuilding || s_ld_clean_replay > idx) {
        lh::clean_add(s_ld_clean_totals, d.counters);
        ++s_ld_clean_hours;
        s_ld_clean_flags |= c.flags;
        if (d.lost > s_ld_clean_dropped) s_ld_clean_dropped = d.lost;
    }
}

void demote_to_clean_locked(size_t idx) noexcept {
    auto&         c = s_ld_cells[idx];
    const uint8_t h = c.hot();
    if (h >= kHotCap) {
        c.set_hot(kNoHot);
        return;
    }
    const auto& hc = s_ld_hot[h].counters;
    if (!has_evidence(hc)) {
        drop_cell_and_hot(c);
        return;
    }
    if (!s_ld_clean_dirty || s_ld_clean_replay > idx) {
        lh::clean_add(s_ld_clean_totals, hc);
        ++s_ld_clean_hours;
        s_ld_clean_flags |= c.flags;
    }
    release_hot(c);
    c.state = static_cast<uint8_t>((c.state & ~Live) | BaseKnown | BasePresent);
}

[[gnu::noinline]] uint8_t alloc_hot_impl(uint8_t owner, int64_t wall, bool allow_evict) noexcept {
    for (uint8_t i = 0; i < kHotCap; ++i)
        if (s_ld_hot[i].owner == kNoOwner) {
            init_hot_slot(i, owner);
            return i;
        }
    uint8_t       clean_pick = kNoHot;
    const int64_t hour_now   = wall / lh::HOUR_US;
    for (uint8_t i = 0; i < kHotCap; ++i) {
        const uint8_t oidx = s_ld_hot[i].owner;
        const auto&   oc   = s_ld_cells[oidx];
        if (!(oc.state & Dirty) && (oc.state & BasePresent)) {
            if (int64_t(oc.bucket) < hour_now) {
                clean_pick = i;
                break;
            }
            if (allow_evict && clean_pick == kNoHot) clean_pick = i;
        }
    }
    if (clean_pick != kNoHot) {
        demote_to_clean_locked(s_ld_hot[clean_pick].owner);
        init_hot_slot(clean_pick, owner);
        return clean_pick;
    }
    if (!allow_evict) return kNoHot;
    uint8_t victim = 0;
    for (uint8_t i = 1; i < kHotCap; ++i) {
        const auto& vc = s_ld_cells[s_ld_hot[victim].owner];
        const auto& ic = s_ld_cells[s_ld_hot[i].owner];
        if (ic.bucket < vc.bucket ||
            (ic.bucket == vc.bucket && s_ld_hot[i].owner < s_ld_hot[victim].owner))
            victim = i;
    }
    drop_cell_and_hot(s_ld_cells[s_ld_hot[victim].owner]);
    loss();
    init_hot_slot(victim, owner);
    return victim;
}

[[gnu::noinline]] uint8_t try_alloc_open_hot(uint8_t owner, int64_t wall) noexcept {
    return alloc_hot_impl(owner, wall, false);
}

[[gnu::noinline]] uint8_t alloc_hot(size_t idx, int64_t wall) noexcept {
    return alloc_hot_impl(static_cast<uint8_t>(idx), wall, true);
}

void clear_cells() noexcept {
    for (auto& cell : s_ld_cells) reset_cell(cell);
    for (uint8_t i = 0; i < kHotCap; ++i) init_hot_slot(i, kNoOwner);
    reset_clean_state();
    s_ld_clean_dirty  = false;
    s_ld_clean_replay = 0;
    lh::zero_object(s_ld_reducer);
    ld::pause(s_ld_reducer);
    s_ld_sample = -1;
    s_ld_sealed = false;
    s_ld_proof  = false;
    s_ld_flags  = 0;
    if (s_ld_epoch == UINT32_MAX)
        s_ld_hard = true;
    else
        ++s_ld_epoch;
}

void retire(const lh::Identity& id, uint8_t reason) noexcept {
    if (!lh::valid_identity(id)) return;
    for (auto& r : s_ld_retire)
        if (r.token && lh::equal(r.identity, id)) {
            if (reason > r.reason) {
                r.reason = reason;
                r.token  = token();
            }
            return;
        }
    for (auto& r : s_ld_retire)
        if (!r.token) {
            r.identity = id;
            r.reason   = reason;
            r.token    = token();
            return;
        }
    hard_loss();
}

bool pending_fence(const lh::Identity& id) noexcept {
    for (const auto& r : s_ld_retire)
        if (r.token && lh::equal(r.identity, id)) return true;
    return false;
}

uint64_t fence_for(const lh::Identity& id) noexcept {
    for (const auto& f : s_ld_fences)
        if (f.sequence && lh::equal(f.identity, id)) return f.sequence;
    return 0;
}

bool add_fence(const lh::Fence& value) noexcept {
    for (auto& f : s_ld_fences)
        if (f.sequence && lh::equal(f.identity, value.identity)) {
            if (value.sequence > f.sequence) f.sequence = value.sequence;
            return true;
        }
    for (auto& f : s_ld_fences)
        if (!f.sequence) {
            f.identity = value.identity;
            f.sequence = value.sequence;
            return true;
        }
    return false;
}

void clock_failure(int64_t now) noexcept {
    if (s_ld_highest > s_ld_floor) s_ld_floor = s_ld_highest;
    retire(s_ld_identity, 2);
    clear_cells();
    s_ld_clock_bad = true;
    s_ld_anchored  = false;
    s_ld_flags |= lh::Clock | lh::Loss;
    if (now > s_ld_read_limit) s_ld_read_limit = now;
}

bool clock_ok(int64_t now, int64_t wall) noexcept {
    if (s_ld_clock_bad) return false;
    if (now < 0 ||
        (s_ld_anchored && (now < s_ld_last_mono || (wall >= 0 && wall < s_ld_last_wall)))) {
        clock_failure(now);
        return false;
    }
    if (wall < now || wall / lh::HOUR_US > int64_t(UINT32_MAX)) {
        ld::pause(s_ld_reducer);
        return false;
    }
    const auto offset = wall - now;
    if (s_ld_anchored &&
        (offset > s_ld_offset ? offset - s_ld_offset : s_ld_offset - offset) > 2000000) {
        clock_failure(now);
        return false;
    }
    if (!s_ld_anchored) s_ld_offset = offset;
    s_ld_anchored  = true;
    s_ld_last_mono = now;
    s_ld_last_wall = wall;
    return true;
}

void evict_cell(CellMeta& c, bool count_dirty_loss) noexcept {
    if (count_dirty_loss && (c.state & Dirty)) loss();
    if (c.hot() < kHotCap)
        release_hot(c);
    else if (c.state & BasePresent)
        invalidate_clean();
    reset_cell(c);
}

void pause_if_stale(int64_t now) noexcept {
    if (s_ld_sample >= 0 && now > s_ld_sample && now - s_ld_sample > ld::MAX_GAP_US)
        ld::pause(s_ld_reducer);
}

void expire_locked(int64_t now, int64_t wall) noexcept {
    if (now > s_ld_read_limit) s_ld_read_limit = now;
    pause_if_stale(now);
    if (!clock_ok(now, wall)) return;
    for (auto& c : s_ld_cells)
        if ((c.state & Occupied) && !lh::in_window(int64_t(c.bucket), wall)) evict_cell(c, true);
}

[[gnu::noinline]] int64_t expire_and_clock_wall_locked() noexcept {
    const auto now  = esp_timer_get_time();
    const auto wall = limit_wall_now();
    expire_locked(now, wall);
    return clock_ok(now, wall) ? wall : -1;
}

[[gnu::noinline]] void expire_now_locked() noexcept {
    expire_locked(esp_timer_get_time(), limit_wall_now());
}

bool current_scan() noexcept {
    return s_ld_scan.active && s_ld_scan.epoch == s_ld_epoch &&
           s_ld_scan.mutation == s_ld_physical && s_ld_enabled && s_ld_confirmed;
}

void scan_error(bool io, uint16_t extra = 0) noexcept {
    s_ld_scan.active = false;
    invalidate();
    s_ld_flags |= lh::Incomplete | lh::Loss | extra;
    const auto now = esp_timer_get_time();
    if (io)
        s_ld_retry = now < 0 || now > INT64_MAX - 1000000 ? INT64_MAX : now + 1000000;
    else
        s_ld_retry = INT64_MAX;
}

bool any_pending() noexcept {
    if (s_ld_claim) return true;
    for (const auto& r : s_ld_retire)
        if (r.token) return true;
    for (const auto& c : s_ld_cells)
        if (c.state & Dirty) return true;
    return false;
}

bool restore_pending() noexcept {
    if (!s_ld_enabled || !s_ld_confirmed || !(s_ld_caps & (ld::ALL_LIMITERS | ld::CAP_DEFICIT)))
        return false;
    if (!s_ld_proof || s_ld_clean_dirty) return true;
    for (const auto& c : s_ld_cells)
        if ((c.state & Occupied) && (!(c.state & BaseKnown) || (c.state & Refused))) return true;
    return false;
}

struct MetaSnapshot {
    uint32_t epoch        = 0;
    uint16_t capabilities = 0, flags = 0, dropped = 0;
    uint8_t  observed_hours = 0;
    bool     confirmed = false, dated = false, partial = true;
    bool     restore_pending = true, persistence_pending = false;
};

MetaSnapshot collect_meta_and_hot_locked(const ld::Hour* (&hot_ptrs)[kHotCap], size_t& hot_count,
                                         bool& include_clean) noexcept {
    MetaSnapshot m;
    hot_count             = 0;
    include_clean         = false;
    const int64_t wall    = expire_and_clock_wall_locked();
    const bool    dated   = wall >= 0;
    m.epoch               = s_ld_epoch;
    m.capabilities        = s_ld_caps;
    m.dropped             = s_ld_dropped;
    m.confirmed           = s_ld_enabled && s_ld_confirmed;
    m.dated               = m.confirmed && dated;
    m.restore_pending     = restore_pending();
    m.persistence_pending = any_pending();
    m.flags |= s_ld_flags;
    if (m.dropped) m.flags |= lh::Loss;
    if (s_ld_clock_bad || !m.dated) m.flags |= lh::Clock;
    if (s_ld_hard) m.flags |= lh::Incomplete | lh::Loss;
    if (!m.confirmed || !m.dated) return m;
    if (!s_ld_clean_dirty && s_ld_clean_hours) {
        include_clean    = true;
        m.observed_hours = static_cast<uint8_t>(m.observed_hours + s_ld_clean_hours);
        m.flags |= wire_report_flags(s_ld_clean_flags);
        if (s_ld_clean_dropped > m.dropped) m.dropped = s_ld_clean_dropped;
    }
    for (const auto& c : s_ld_cells) {
        const uint8_t h = c.hot();
        if (h < kHotCap && (c.state & (Live | BasePresent)) && has_evidence(s_ld_hot[h].counters) &&
            lh::in_window(int64_t(c.bucket), wall) &&
            lh::end_not_future(int64_t(c.bucket), c.last, wall)) {
            hot_ptrs[hot_count++] = &s_ld_hot[h].counters;
            ++m.observed_hours;
            m.flags |= wire_report_flags(c.flags);
        }
    }
    return m;
}

bool piece_same(const LimitDeficitFlashPiece& p) noexcept {
    return s_ld_claim && p.bucket == s_ld_piece.bucket && p.sequence == s_ld_piece.sequence &&
           p.token == s_ld_piece.token && p.epoch == s_ld_piece.epoch &&
           p.kind == s_ld_piece.kind && p.bytes == s_ld_piece.bytes && p.ordinal == 0 &&
           p.remaining == 1;
}

bool claim_current() noexcept {
    if (!s_ld_claim) return false;
    if (s_ld_piece.kind == lh::Kind::Fence) {
        for (const auto& r : s_ld_retire)
            if (r.token == s_ld_piece.token && lh::equal(r.identity, s_ld_claim_meta.identity))
                return true;
        return false;
    }
    return s_ld_piece.epoch == s_ld_epoch && s_ld_enabled && s_ld_confirmed && !s_ld_clock_bad &&
           !s_ld_hard && lh::equal(s_ld_claim_meta.identity, s_ld_identity) &&
           s_ld_claim_meta.capabilities == s_ld_caps;
}

bool ordinary_physical(const lh::View& v) noexcept {
    return v.header && v.payload && v.capacity >= logic::HISTORY_JOURNAL_PAYLOAD_BYTES &&
           v.physical && v.header->magic == logic::HISTORY_JOURNAL_MAGIC &&
           v.header->commit == logic::HISTORY_JOURNAL_COMMITTED;
}

[[gnu::noinline]] void clear_claim_locked() noexcept {
    s_ld_claim = s_ld_outstanding = s_ld_deferred = false;
}

void settle_claim_locked() noexcept {
    if (s_ld_claim && !claim_current()) clear_claim_locked();
}

[[gnu::noinline]] bool valid_wire_slot_data(int64_t bucket, int64_t wall) noexcept {
    return lh::equal(s_ld_read_buf.data.identity, s_ld_identity) &&
           s_ld_read_buf.data.capabilities == s_ld_caps &&
           lh::end_not_future(bucket, s_ld_read_buf.data.last, wall);
}

[[gnu::noinline]] void absorb_cell_meta(CellMeta& c) noexcept {
    c.flags |= s_ld_read_buf.data.flags;
    if (s_ld_read_buf.data.lost > s_ld_dropped) s_ld_dropped = s_ld_read_buf.data.lost;
    c.state |= BaseKnown | BasePresent;
}

template <typename Out> void copy_common_meta(const MetaSnapshot& m, Out& out) noexcept {
    out.epoch               = m.epoch;
    out.capabilities        = m.capabilities;
    out.flags               = m.flags;
    out.dropped             = m.dropped;
    out.observed_hours      = m.observed_hours;
    out.confirmed           = m.confirmed;
    out.dated               = m.dated;
    out.partial             = m.partial;
    out.restore_pending     = m.restore_pending;
    out.persistence_pending = m.persistence_pending;
}

template <typename Out>
bool collect_and_copy_meta_locked(Out& out, const ld::Hour* (&hot_ptrs)[kHotCap], size_t& hot_count,
                                  bool& include_clean) noexcept {
    const auto m = collect_meta_and_hot_locked(hot_ptrs, hot_count, include_clean);
    copy_common_meta(m, out);
    return m.confirmed && m.dated;
}

// ok==false on corrupt/unparseable slot; ok==true with kind==Unknown when erased or unknown.
struct SlotInspect {
    lh::Kind kind = lh::Kind::Unknown;
    bool     ok   = false;
};

[[gnu::noinline]] SlotInspect inspect_slot_view(const lh::View& v, bool track_highest) noexcept {
    SlotInspect res{};
    if (lh::slot_erased(v)) {
        res.ok = true;
        return res;
    }
    if (!ordinary_physical(v)) return res;
    const auto& head = *v.header;
    if (track_highest && head.sequence > s_ld_highest) s_ld_highest = head.sequence;
    res.kind = lh::kind(head);
    if (res.kind == lh::Kind::Unknown) {
        res.ok = true;
        return res;
    }
    if (!lh::typed(v, res.kind)) return res;
    res.ok = (res.kind == lh::Kind::Fence)
                 ? (lh::decode_fence_into(v.payload, lh::FENCE_BYTES, s_ld_read_buf.fence) &&
                    s_ld_read_buf.fence.sequence == head.sequence)
                 : lh::decode_data_into(v.payload, lh::DATA_BYTES, s_ld_read_buf.data);
    return res;
}

void select_slot(uint16_t slot, const lh::View& v) noexcept {
    const auto insp = inspect_slot_view(v, true);
    if (!insp.ok) {
        scan_error(false);
        return;
    }
    const lh::Kind kind = insp.kind;
    if (kind == lh::Kind::Unknown) return;
    if (kind == lh::Kind::Fence) {
        if (!add_fence(s_ld_read_buf.fence)) scan_error(false);
        return;
    }
    const auto& head = *v.header;
    if (!lh::equal(s_ld_read_buf.data.identity, s_ld_identity)) return;
    if (s_ld_read_buf.data.capabilities != s_ld_caps) {
        scan_error(false, lh::ScopeMismatch);
        return;
    }
    if (!lh::end_not_future(head.bucket, s_ld_read_buf.data.last, s_ld_scan.wall)) {
        if (head.bucket >= s_ld_scan.wall / lh::HOUR_US - 23 && head.sequence > s_ld_scan.future)
            s_ld_scan.future = head.sequence;
        return;
    }
    if (!lh::in_window(head.bucket, s_ld_scan.wall)) return;
    auto& c = s_ld_cells[size_t(head.bucket % lh::HOURS)];
    if (c.state & BaseKnown) {
        if (int64_t(c.bucket) != head.bucket) return;
        if (c.revision && head.sequence > c.revision) c.state |= RefSuperseded;
        const uint8_t h = c.hot();
        if (c.revision == head.sequence && c.slot() == slot &&
            ((c.state & Dirty) ||
             (h < kHotCap ? clean_reference_matches(s_ld_hot[h].counters, c, s_ld_read_buf.data)
                          : clean_meta_matches(c, s_ld_read_buf.data))))
            c.state |= DurableSeen;
        return;
    }
    if (!(c.state & Occupied) || int64_t(c.bucket) != head.bucket) {
        evict_cell(c, false);
        c.bucket = static_cast<uint32_t>(head.bucket);
        c.state  = Occupied;
    }
    if (head.sequence == c.revision && slot != c.slot()) {
        scan_error(false);
        return;
    }
    if (head.sequence > c.revision) {
        c.revision = head.sequence;
        c.set_slot(slot);
    }
}

void finish_scan_locked() noexcept {
    if (!current_scan()) return;
    const auto now = esp_timer_get_time(), wall = limit_wall_now();
    if (!clock_ok(now, wall) || wall < s_ld_scan.wall ||
        wall / lh::HOUR_US != s_ld_scan.wall / lh::HOUR_US) {
        s_ld_scan.active = false;
        return;
    }
    const uint64_t scanned_cutoff = fence_for(s_ld_identity);
    const uint64_t cutoff =
        scanned_cutoff > s_ld_current_fence ? scanned_cutoff : s_ld_current_fence;
    if (s_ld_scan.future > cutoff) {
        clock_failure(now);
        s_ld_flags |= lh::Future;
        s_ld_scan.active = false;
        return;
    }
    if (s_ld_floor && cutoff <= s_ld_floor) {
        s_ld_scan.active = false;
        s_ld_clock_bad   = true;
        retire(s_ld_identity, 2);
        return;
    }
    if (cutoff > s_ld_current_fence) {
        bool materialized = false;
        for (const auto& c : s_ld_cells) materialized |= (c.state & BasePresent) != 0;
        if (materialized) {
            clear_cells();
            loss();
            s_ld_current_fence = cutoff;
            s_ld_scan.active   = false;
            return;
        }
        s_ld_current_fence = cutoff;
    }
    for (auto& c : s_ld_cells) {
        const uint8_t h = c.hot();
        if (c.state & BaseKnown) {
            if (h < kHotCap) {
                if (!has_evidence(s_ld_hot[h].counters)) {
                    drop_cell_and_hot(c);
                    continue;
                }
                if (c.revision && (!(c.state & DurableSeen) || (c.state & RefSuperseded))) {
                    clear_cell_ref(c);
                    c.state |= Dirty;
                    s_ld_flags |= lh::Loss;
                }
            } else {
                if (!(c.state & BasePresent)) {
                    reset_cell(c);
                    continue;
                }
                if (!c.revision || !(c.state & DurableSeen) || (c.state & RefSuperseded)) {
                    reset_cell(c);
                    invalidate_clean();
                    loss();
                }
            }
        } else if ((c.state & Occupied) && c.revision <= cutoff) {
            clear_cell_ref(c);
            if (h >= kHotCap || !has_evidence(s_ld_hot[h].counters)) drop_cell_and_hot(c);
        }
    }
    s_ld_scan.reading = true;
    s_ld_scan.replay  = 0;
    s_ld_proof        = true;
    s_ld_retry        = 0;
    s_ld_flags &= static_cast<uint16_t>(~(lh::Incomplete | lh::Future | lh::ScopeMismatch));
}

[[gnu::noinline]] bool read_data_slot(LimitDeficitReader reader, uint16_t slot, uint64_t revision,
                                      int64_t bucket, bool& ok) {
    lh::View v;
    ok = reader && reader(slot, v);
    return ok && lh::typed(v, lh::Kind::Data) && v.header->sequence == revision &&
           v.header->bucket == bucket &&
           lh::decode_data_into(v.payload, lh::DATA_BYTES, s_ld_read_buf.data);
}

[[gnu::noinline]] void replay_cells(LimitDeficitReader reader, Slice& slice, bool rebuild) {
    while (true) {
        uint8_t  index;
        uint16_t slot;
        uint64_t revision;
        int64_t  bucket;
        uint32_t epoch;
        {
            SemGuard lock(s_ld_mutex, 0);
            if (!lock) return;
            if (rebuild) {
                if (!s_ld_clean_dirty || !s_ld_enabled || !s_ld_confirmed || !s_ld_proof ||
                    s_ld_clock_bad || s_ld_hard)
                    return;
                const int64_t wall = expire_and_clock_wall_locked();
                if (wall < 0 || !s_ld_clean_dirty || esp_timer_get_time() < s_ld_retry) return;
                if (s_ld_clean_replay == 0) reset_clean_state();
                if (s_ld_clean_replay == lh::HOURS) {
                    s_ld_clean_dirty  = false;
                    s_ld_clean_replay = 0;
                    return;
                }
                index   = s_ld_clean_replay;
                auto& c = s_ld_cells[index];
                if (!(c.state & Occupied) || c.hot() < kHotCap || !(c.state & BasePresent) ||
                    !c.revision || !lh::in_window(int64_t(c.bucket), wall)) {
                    ++s_ld_clean_replay;
                    continue;
                }
            } else {
                if (!current_scan() || !s_ld_scan.reading || !s_ld_proof) return;
                if (s_ld_scan.replay == lh::HOURS) {
                    s_ld_scan.active = false;
                    return;
                }
                index   = s_ld_scan.replay;
                auto& c = s_ld_cells[index];
                if (!(c.state & Occupied) || (c.state & BaseKnown)) {
                    ++s_ld_scan.replay;
                    continue;
                }
                if (!c.revision) {
                    c.state |= BaseKnown;
                    ++s_ld_scan.replay;
                    continue;
                }
            }
            const auto& c = s_ld_cells[index];
            slot          = c.slot();
            revision      = c.revision;
            bucket        = int64_t(c.bucket);
            epoch         = s_ld_epoch;
        }
        if (!slice.take()) return;
        bool       ok    = false;
        const bool valid = read_data_slot(reader, slot, revision, bucket, ok);
        SemGuard   lock(s_ld_mutex, 0);
        if (!lock) return;
        const int64_t wall     = expire_and_clock_wall_locked();
        const bool    ok_clock = wall >= 0;
        if (s_ld_epoch != epoch ||
            (rebuild ? (!s_ld_clean_dirty || !s_ld_enabled || !s_ld_confirmed || !s_ld_proof ||
                        s_ld_clock_bad || s_ld_hard || !ok_clock)
                     : !current_scan()))
            return;
        auto& replay = rebuild ? s_ld_clean_replay : s_ld_scan.replay;
        if (!valid) {
            if (rebuild) invalidate_clean();
            scan_error(!ok, lh::LatestFailure);
            return;
        }
        auto& c = s_ld_cells[index];
        if (!(c.state & Occupied) || int64_t(c.bucket) != bucket || c.revision != revision ||
            c.slot() != slot ||
            (rebuild && (replay != index || c.hot() < kHotCap || !(c.state & BasePresent))))
            continue;
        if (!valid_wire_slot_data(bucket, rebuild ? wall : s_ld_scan.wall) ||
            (rebuild && revision <= s_ld_current_fence)) {
            if (rebuild) invalidate_clean();
            scan_error(false, lh::LatestFailure);
            return;
        }
        if (!has_evidence(s_ld_read_buf.data.counters)) {
            absorb_wire_meta(s_ld_read_buf.data);
            if (!rebuild && (c.state & Live)) {
                clear_cell_ref(c);
                c.state |= BaseKnown;
            } else {
                reset_cell(c);
            }
            ++replay;
            continue;
        }
        if (rebuild) {
            fold_clean_cell(index, s_ld_read_buf.data, true);
        } else if (c.state & Live) {
            if (s_ld_read_buf.data.last >= c.first) {
                c.state |= Refused;
                s_ld_flags |= lh::Incomplete | lh::Loss;
                ++replay;
                continue;
            }
            ld::merge(s_ld_hot[c.hot()].counters, s_ld_read_buf.data.counters);
            c.first = s_ld_read_buf.data.first;
            absorb_cell_meta(c);
        } else {
            c.first                = s_ld_read_buf.data.first;
            c.last                 = s_ld_read_buf.data.last;
            const uint8_t open_hot = (bucket == s_ld_scan.wall / lh::HOUR_US && !s_ld_sealed)
                                         ? try_alloc_open_hot(index, s_ld_scan.wall)
                                         : kNoHot;
            if (open_hot != kNoHot) {
                s_ld_hot[open_hot].counters = s_ld_read_buf.data.counters;
                c.set_hot(open_hot);
                absorb_cell_meta(c);
            } else {
                fold_clean_cell(index, s_ld_read_buf.data);
            }
        }
        ++replay;
    }
}

[[gnu::noinline]] void materialize(LimitDeficitReader reader, Slice& slice) {
    replay_cells(reader, slice, false);
}

[[gnu::noinline]] void rebuild_clean(LimitDeficitReader reader, Slice& slice) {
    replay_cells(reader, slice, true);
}
} // namespace ld_detail
using namespace ld_detail;

void limit_deficit_start(bool enabled, uint32_t consent) {
    if (!s_ld_mutex) s_ld_mutex = xSemaphoreCreateMutexStatic(&s_ld_mutex_storage);
    SemGuard lock(s_ld_mutex);
    if (!lock) return;
    s_ld_epoch            = 0;
    s_ld_token            = 0;
    s_ld_hard             = false;
    s_ld_identity         = {};
    s_ld_identity.consent = consent;
    s_ld_generation       = 0;
    s_ld_caps             = 0;
    s_ld_enabled          = enabled;
    s_ld_confirmed        = false;
    s_ld_clock_bad        = false;
    s_ld_anchored         = false;
    s_ld_dropped          = 0;
    s_ld_flags            = 0;
    s_ld_highest = s_ld_floor = s_ld_physical = s_ld_current_fence = 0;
    s_ld_claim = s_ld_outstanding = s_ld_deferred = false;
    for (auto& r : s_ld_retire) lh::zero_object(r);
    for (auto& f : s_ld_fences) lh::zero_object(f);
    clear_cells();
    lh::zero_object(s_ld_scan);
    lh::zero_object(s_ld_erase);
    s_ld_retry      = 0;
    s_ld_read_limit = -1;
}

[[gnu::noinline]] void retire_and_clear_locked() noexcept {
    retire(s_ld_identity, 1);
    clear_cells();
    s_ld_confirmed  = false;
    s_ld_read_limit = esp_timer_get_time();
}

void limit_deficit_set_diagnostics(bool enabled, uint32_t consent) {
    SemGuard lock(s_ld_mutex);
    if (!lock) return;
    retire_and_clear_locked();
    if (consent != s_ld_identity.consent) {
        s_ld_dropped       = 0;
        s_ld_current_fence = 0;
    }
    s_ld_identity.consent = consent;
    s_ld_enabled          = enabled;
}

[[gnu::noinline]] void refresh_confirmed_locked() noexcept {
    s_ld_confirmed = s_ld_enabled && lh::valid_identity(s_ld_identity) && s_ld_generation &&
                     !(s_ld_caps & ~ld::ALL_CAPS);
}

void limit_deficit_set_enabled(bool enabled) {
    SemGuard lock(s_ld_mutex);
    if (!lock) return;
    ld::pause(s_ld_reducer);
    expire_now_locked();
    s_ld_enabled    = enabled;
    s_ld_read_limit = esp_timer_get_time();
    refresh_confirmed_locked();
}

void limit_deficit_bind(uint32_t source, uint32_t model, uint32_t schema, uint32_t generation,
                        uint16_t caps, bool restore) {
    SemGuard lock(s_ld_mutex);
    if (!lock) return;
    const lh::Identity next{source, model, schema, s_ld_identity.consent};
    const bool         changed =
        !lh::equal(next, s_ld_identity) || generation != s_ld_generation || caps != s_ld_caps;
    if (changed && s_ld_confirmed) retire_and_clear_locked();
    if (!lh::equal(next, s_ld_identity)) {
        s_ld_dropped       = 0;
        s_ld_current_fence = 0;
    }
    s_ld_identity   = next;
    s_ld_generation = generation;
    s_ld_caps       = caps;
    refresh_confirmed_locked();
    if (s_ld_confirmed && (!restore || s_ld_clock_bad)) retire(next, s_ld_clock_bad ? 2 : 1);
    if (changed) {
        s_ld_proof = false;
        s_ld_retry = 0;
    }
}

void limit_deficit_pause() {
    SemGuard lock(s_ld_mutex);
    if (lock) {
        ld::pause(s_ld_reducer);
        expire_now_locked();
    }
}

void limit_deficit_reset() {
    SemGuard lock(s_ld_mutex);
    if (lock) retire_and_clear_locked();
}

void limit_deficit_forget() {
    SemGuard lock(s_ld_mutex);
    if (lock) {
        retire_and_clear_locked();
        invalidate();
    }
}

void limit_deficit_expire() {
    SemGuard lock(s_ld_mutex);
    if (lock) expire_now_locked();
}

void limit_deficit_seal() {
    SemGuard lock(s_ld_mutex);
    if (lock) {
        expire_now_locked();
        s_ld_sealed = true;
        ld::pause(s_ld_reducer);
    }
}

void limit_deficit_record(int64_t sample, const ld::Sample& input) {
    SemGuard lock(s_ld_mutex);
    if (!lock || !s_ld_enabled || !s_ld_confirmed || s_ld_sealed || s_ld_clock_bad || s_ld_hard ||
        !(s_ld_caps & (ld::ALL_LIMITERS | ld::CAP_DEFICIT)))
        return;
    const auto now = esp_timer_get_time(), wall = limit_wall_now();
    if (!clock_ok(now, wall) || sample < 0 || sample > now || sample <= s_ld_read_limit ||
        (s_ld_sample >= 0 && sample <= s_ld_sample) || sample > INT64_MAX - s_ld_offset)
        return;
    const auto at = sample + s_ld_offset;
    const auto previous =
        s_ld_reducer.previous_us < 0 ? -1 : s_ld_reducer.previous_us + s_ld_offset;
    lh::reset_hour(s_ld_work.record.delta);
    const auto result = ld::step(s_ld_reducer, s_ld_work.record.delta, sample, s_ld_generation,
                                 s_ld_identity.schema, s_ld_caps, input);
    if (!lh::split(result, previous, at, s_ld_work.record.split)) {
        ld::pause(s_ld_reducer);
        return;
    }
    for (size_t i = 0; i < s_ld_work.record.split.count; ++i) {
        const auto& p = s_ld_work.record.split.pieces[i];
        if (!lh::in_window(p.bucket, wall)) continue;
        const size_t idx = static_cast<size_t>(p.bucket % lh::HOURS);
        auto&        c   = s_ld_cells[idx];
        if (!(c.state & Occupied) || int64_t(c.bucket) != p.bucket) {
            evict_cell(c, true);
            c.bucket = static_cast<uint32_t>(p.bucket);
            c.first  = p.first_offset_us;
            c.state  = Occupied;
            if (s_ld_proof) c.state |= BaseKnown;
        }
        if (c.hot() >= kHotCap) {
            if (c.state & BasePresent) {
                clear_cell_ref(c);
                c.state &= static_cast<uint8_t>(~BasePresent);
                invalidate_clean();
                loss();
            }
            c.set_hot(alloc_hot(idx, wall));
        }
        auto& hot = s_ld_hot[c.hot()];
        if (!(c.state & (Live | BasePresent))) c.first = p.first_offset_us;
        if (p.first_offset_us < c.first) c.first = p.first_offset_us;
        if (p.last_offset_us > c.last) c.last = p.last_offset_us;
        if (hot.mutation == UINT32_MAX) {
            hard_loss();
            return;
        }
        ++hot.mutation;
        if (!lh::merge_piece(hot.counters, s_ld_work.record.delta, s_ld_work.record.split, i)) {
            hard_loss();
            ld::pause(s_ld_reducer);
            return;
        }
        c.state |= Live | Dirty;
    }
    s_ld_sample = sample;
}

LimitDeficitStatus limit_deficit_status() {
    LimitDeficitStatus out;
    SemGuard           lock(s_ld_mutex);
    if (!lock) return out;
    const ld::Hour* hot_ptrs[kHotCap]{};
    size_t          hot_count     = 0;
    bool            include_clean = false;
    if (!collect_and_copy_meta_locked(out, hot_ptrs, hot_count, include_clean)) return out;
    uint64_t max_consec_us = include_clean ? s_ld_clean_totals.max_consecutive_deficit_us : 0;
    uint64_t samples       = include_clean ? s_ld_clean_totals.samples : 0;
    uint64_t dur_us[5]{};
    for (size_t k = 0; k < 5; ++k) {
        if (include_clean) dur_us[k] = uint64_t(s_ld_clean_totals.*lh::kCleanDurs[k]) * 1000ULL;
        for (size_t i = 0; i < hot_count; ++i)
            dur_us[k] += (*hot_ptrs[i]).*ld::kCounterDurs<ld::Hour>[k];
    }
    for (size_t i = 0; i < hot_count; ++i) {
        const auto& h = *hot_ptrs[i];
        if (h.max_consecutive_deficit_us > max_consec_us)
            max_consec_us = h.max_consecutive_deficit_us;
        samples += h.samples;
    }
    out.space_heating_us       = dur_us[0];
    out.settled_us             = dur_us[1];
    out.deficit_us             = dur_us[2];
    out.any_limiter_deficit_us = dur_us[3];
    out.unthrottled_deficit_us = dur_us[4];
    out.samples                = samples > UINT32_MAX ? UINT32_MAX : static_cast<uint32_t>(samples);
    out.deficit_notice         = max_consec_us >= ld::NOTICE_US;
    out.limited_deficit_notice = dur_us[3] >= ld::NOTICE_US;
    return out;
}

void limit_deficit_report(LimitDeficitReport& out) {
    SemGuard lock(s_ld_mutex);
    lh::zero_object(out);
    out.counters.min_deviation_tenths = INT16_MAX;
    out.partial = out.restore_pending = true;
    if (!lock) return;
    const ld::Hour* hot_ptrs[kHotCap]{};
    size_t          hot_count     = 0;
    bool            include_clean = false;
    if (!collect_and_copy_meta_locked(out, hot_ptrs, hot_count, include_clean)) return;
    if (include_clean) lh::clean_into_totals(out.counters, s_ld_clean_totals);
    for (size_t i = 0; i < hot_count; ++i) ld::merge(out.counters, *hot_ptrs[i]);
}

void limit_deficit_payload(logic::LimitDeficitPayloadFields& out) {
    SemGuard lock(s_ld_mutex);
    if (!lock) {
        lh::zero_object(out);
        out.min_deviation_tenths = INT16_MAX;
        out.partial = out.restore_pending = true;
        return;
    }
    const ld::Hour* hot_ptrs[kHotCap]{};
    size_t          hot_count     = 0;
    bool            include_clean = false;
    const auto      m             = collect_meta_and_hot_locked(hot_ptrs, hot_count, include_clean);
    const bool      ok            = m.confirmed && m.dated;
    lh::CleanTotals empty;
    if (!ok || !include_clean) lh::reset_clean_totals(empty);
    logic::limit_deficit_payload_project_cells(out,
                                               (ok && include_clean) ? s_ld_clean_totals : empty,
                                               ok ? hot_ptrs : nullptr, ok ? hot_count : 0, m);
}

bool limit_deficit_flash_scan_begin() {
    SemGuard lock(s_ld_mutex, 0);
    if (!lock) return false;
    const int64_t wall = expire_and_clock_wall_locked();
    if (wall < 0 || !s_ld_enabled || !s_ld_confirmed ||
        !(s_ld_caps & (ld::ALL_LIMITERS | ld::CAP_DEFICIT)) || s_ld_proof || s_ld_clock_bad ||
        s_ld_hard || esp_timer_get_time() < s_ld_retry || pending_fence(s_ld_identity))
        return false;
    if (current_scan()) return true;
    lh::zero_object(s_ld_scan);
    s_ld_scan.epoch    = s_ld_epoch;
    s_ld_scan.mutation = s_ld_physical;
    s_ld_scan.wall     = wall;
    s_ld_scan.active   = true;
    if (s_ld_clean_dirty) s_ld_clean_replay = 0;
    for (auto& f : s_ld_fences) lh::zero_object(f);
    for (auto& c : s_ld_cells) {
        c.state &= static_cast<uint8_t>(~(DurableSeen | RefSuperseded));
        if (!(c.state & BaseKnown)) {
            clear_cell_ref(c);
            c.state &= static_cast<uint8_t>(~Refused);
        }
    }
    return true;
}

void limit_deficit_flash_scan_slot(uint16_t slot, const lh::View& v, bool ok) {
    SemGuard lock(s_ld_mutex, 0);
    if (!lock || !current_scan() || s_ld_scan.reading) return;
    if (slot >= logic::HISTORY_JOURNAL_SLOT_COUNT || slot != s_ld_scan.next || !ok) {
        scan_error(!ok);
        return;
    }
    ++s_ld_scan.next;
    select_slot(slot, v);
}

void limit_deficit_flash_scan_finish() {
    SemGuard lock(s_ld_mutex, 0);
    if (lock && s_ld_scan.next == logic::HISTORY_JOURNAL_SLOT_COUNT) finish_scan_locked();
}

void limit_deficit_flash_index_invalidate() {
    SemGuard lock(s_ld_mutex);
    if (lock) invalidate_retry();
}

void limit_deficit_flash_sector_erased(uint16_t first) {
    SemGuard lock(s_ld_mutex);
    if (!lock) return;
    invalidate_retry();
    constexpr uint16_t per = logic::HISTORY_FLASH_ERASE_BYTES / logic::HISTORY_JOURNAL_SLOT_BYTES;
    if (first >= logic::HISTORY_JOURNAL_SLOT_COUNT || first % per) return;
    for (auto& c : s_ld_cells) {
        if (c.revision && c.slot() >= first && c.slot() < first + per) {
            const uint8_t h = c.hot();
            if (h < kHotCap) {
                clear_cell_ref(c);
                c.state &= static_cast<uint8_t>(~DurableSeen);
                if ((c.state & BaseKnown) && has_evidence(s_ld_hot[h].counters))
                    c.state |= Dirty;
                else if (!has_evidence(s_ld_hot[h].counters))
                    drop_cell_and_hot(c);
                else
                    s_ld_flags |= lh::LatestFailure | lh::Loss;
            } else {
                const bool was_clean = (c.state & BasePresent) != 0;
                reset_cell(c);
                if (was_clean) {
                    invalidate_clean();
                    s_ld_flags |= lh::Incomplete | lh::Loss;
                    loss();
                }
            }
        }
    }
}

void limit_deficit_flash_service(LimitDeficitReader reader, size_t budget) {
    Slice slice(budget);
    {
        SemGuard lock(s_ld_mutex, 0);
        if (!lock) return;
        expire_now_locked();
        settle_claim_locked();
    }
    if (!budget) return;
    (void)limit_deficit_flash_scan_begin();
    while (true) {
        uint16_t slot;
        {
            SemGuard lock(s_ld_mutex, 0);
            if (!lock || !current_scan() || s_ld_scan.reading) break;
            if (s_ld_scan.next == logic::HISTORY_JOURNAL_SLOT_COUNT) {
                finish_scan_locked();
                break;
            }
            slot = s_ld_scan.next;
        }
        if (!slice.take()) return;
        lh::View   v;
        const bool ok = reader && reader(slot, v);
        limit_deficit_flash_scan_slot(slot, v, ok);
        if (slot + 1 == logic::HISTORY_JOURNAL_SLOT_COUNT) limit_deficit_flash_scan_finish();
    }
    materialize(reader, slice);
    rebuild_clean(reader, slice);
}

bool limit_deficit_flash_next(LimitDeficitReader, uint64_t sequence, LimitDeficitFlashPiece& out,
                              uint8_t* payload, size_t capacity) {
    SemGuard lock(s_ld_mutex, 0);
    if (!lock || !payload || capacity < lh::DATA_BYTES) return false;
    const auto now = esp_timer_get_time(), wall = limit_wall_now();
    expire_locked(now, wall);
    if (wall < 0 || !sequence || sequence == UINT64_MAX || sequence <= s_ld_highest) return false;
    if (s_ld_claim) {
        if (!claim_current()) {
            clear_claim_locked();
            return false;
        }
        if ((s_ld_outstanding && !s_ld_deferred) || s_ld_piece.sequence != sequence) return false;
        if (s_ld_piece.kind == lh::Kind::Data && (!s_ld_proof || pending_fence(s_ld_identity)))
            return false;
        goto emit_claimed;
    }
    lh::zero_object(s_ld_piece);
    s_ld_piece.sequence  = sequence;
    s_ld_piece.epoch     = s_ld_epoch;
    s_ld_piece.remaining = 1;
    lh::zero_object(s_ld_claim_meta);
    {
        Retirement* retirement = nullptr;
        for (auto& r : s_ld_retire)
            if (r.token) {
                retirement = &r;
                break;
            }
        bool encoded = false;
        if (retirement) {
            lh::zero_object(s_ld_work.write_fence);
            s_ld_work.write_fence.identity = retirement->identity;
            s_ld_work.write_fence.reason   = retirement->reason;
            s_ld_work.write_fence.sequence = sequence;
            s_ld_claim_meta.identity       = retirement->identity;
            s_ld_claim_meta.reason         = retirement->reason;
            s_ld_piece.kind                = lh::Kind::Fence;
            s_ld_piece.bytes               = lh::FENCE_BYTES;
            s_ld_piece.token               = retirement->token;
            s_ld_piece.bucket              = wall / lh::HOUR_US;
            encoded = lh::encode_fence(s_ld_work.write_fence, s_ld_wire, lh::FENCE_BYTES);
        } else {
            if (!clock_ok(now, wall) || !s_ld_proof || !s_ld_enabled || !s_ld_confirmed ||
                s_ld_clock_bad || s_ld_hard || pending_fence(s_ld_identity))
                return false;
            const int64_t hour_now = wall / lh::HOUR_US;
            CellMeta*     chosen   = nullptr;
            for (auto& c : s_ld_cells) {
                const uint8_t h = c.hot();
                if ((c.state & (Occupied | Dirty | BaseKnown)) == (Occupied | Dirty | BaseKnown) &&
                    !(c.state & Refused) && h < kHotCap && has_evidence(s_ld_hot[h].counters) &&
                    lh::in_window(int64_t(c.bucket), wall) &&
                    lh::end_not_future(int64_t(c.bucket), c.last, wall) &&
                    (int64_t(c.bucket) < hour_now || s_ld_sealed) &&
                    (!chosen || c.bucket < chosen->bucket)) {
                    chosen = &c;
                }
            }
            if (!chosen) return false;
            const auto& hot = s_ld_hot[chosen->hot()];
            lh::zero_object(s_ld_work.write);
            s_ld_work.write.identity     = s_ld_identity;
            s_ld_work.write.capabilities = s_ld_caps;
            s_ld_work.write.first        = chosen->first;
            s_ld_work.write.last         = chosen->last;
            s_ld_work.write.counters     = hot.counters;
            s_ld_work.write.flags        = chosen->flags | lh::WirePartial;
            s_ld_work.write.lost         = s_ld_dropped;
            if (s_ld_work.write.lost) s_ld_work.write.flags |= lh::WireLoss;
            s_ld_claim_meta.identity     = s_ld_identity;
            s_ld_claim_meta.capabilities = s_ld_caps;
            s_ld_claim_meta.flags        = s_ld_work.write.flags;
            s_ld_claim_meta.lost         = s_ld_work.write.lost;
            s_ld_piece.kind              = lh::Kind::Data;
            s_ld_piece.bytes             = lh::DATA_BYTES;
            s_ld_piece.bucket            = int64_t(chosen->bucket);
            s_ld_piece.token             = token();
            if (!s_ld_piece.token) return false;
            s_ld_claim_mutation = hot.mutation;
            encoded             = lh::encode_data(s_ld_work.write, s_ld_wire, lh::DATA_BYTES);
        }
        if (!encoded) {
            hard_loss();
            return false;
        }
    }
emit_claimed:
    s_ld_claim = s_ld_outstanding = true;
    s_ld_deferred                 = false;
    std::memcpy(payload, s_ld_wire, s_ld_piece.bytes);
    out = s_ld_piece;
    return true;
}

void limit_deficit_flash_deferred(const LimitDeficitFlashPiece& p) {
    SemGuard lock(s_ld_mutex);
    if (lock && piece_same(p) && s_ld_outstanding) {
        s_ld_deferred    = true;
        s_ld_outstanding = false;
    }
}

void limit_deficit_flash_failed(const LimitDeficitFlashPiece& p) {
    SemGuard lock(s_ld_mutex);
    if (lock && piece_same(p)) {
        clear_claim_locked();
        loss();
        invalidate_retry();
    }
}

bool limit_deficit_flash_claim_pending() {
    SemGuard lock(s_ld_mutex, 0);
    if (!lock) return true;
    settle_claim_locked();
    return s_ld_claim;
}

void limit_deficit_flash_appended(const LimitDeficitFlashPiece& p, uint16_t slot,
                                  const lh::View& v) {
    SemGuard lock(s_ld_mutex);
    if (!lock || !piece_same(p) || !s_ld_outstanding) return;
    if (slot >= logic::HISTORY_JOURNAL_SLOT_COUNT || !lh::typed(v, p.kind) ||
        v.header->sequence != p.sequence || v.header->bucket != p.bucket ||
        std::memcmp(v.payload, s_ld_wire, p.bytes)) {
        s_ld_flags |= lh::Incomplete | lh::Loss;
        invalidate();
        clear_claim_locked();
        return;
    }
    if (p.sequence > s_ld_highest) s_ld_highest = p.sequence;
    known_append();
    if (!claim_current()) {
        if (p.kind == lh::Kind::Data) retire(s_ld_claim_meta.identity, 1);
        invalidate_retry();
        clear_claim_locked();
        return;
    }
    if (p.kind == lh::Kind::Fence) {
        s_ld_work.write_fence.sequence = p.sequence;
        s_ld_work.write_fence.identity = s_ld_claim_meta.identity;
        s_ld_work.write_fence.reason   = s_ld_claim_meta.reason;
        std::memset(s_ld_work.write_fence.pad, 0, sizeof(s_ld_work.write_fence.pad));
        if (!add_fence(s_ld_work.write_fence)) hard_loss();
        for (auto& r : s_ld_retire)
            if (r.token == p.token) lh::zero_object(r);
        if (lh::equal(s_ld_work.write_fence.identity, s_ld_identity)) {
            s_ld_current_fence = p.sequence;
            if (s_ld_work.write_fence.reason == 2 && p.sequence > s_ld_floor) {
                s_ld_clock_bad  = false;
                s_ld_anchored   = false;
                s_ld_read_limit = esp_timer_get_time();
                ld::pause(s_ld_reducer);
            }
        }
        if (!s_ld_proof) invalidate_retry();
    } else {
        const size_t idx = static_cast<size_t>(p.bucket % lh::HOURS);
        auto&        c   = s_ld_cells[idx];
        if ((c.state & Occupied) && int64_t(c.bucket) == p.bucket) {
            c.revision = p.sequence;
            c.set_slot(slot);
            c.flags |= s_ld_claim_meta.flags;
            const uint8_t h = c.hot();
            if (h < kHotCap && s_ld_hot[h].mutation == s_ld_claim_mutation) {
                c.state        = static_cast<uint8_t>((c.state & ~Dirty) | BasePresent);
                const auto now = esp_timer_get_time(), wall = limit_wall_now();
                pause_if_stale(now);
                const bool reducer_past =
                    s_ld_sealed || !s_ld_reducer.active ||
                    (s_ld_reducer.previous_us >= 0 &&
                     int64_t(c.bucket) < (s_ld_reducer.previous_us + s_ld_offset) / lh::HOUR_US);
                if (s_ld_sealed ||
                    (wall >= 0 && int64_t(c.bucket) < wall / lh::HOUR_US && reducer_past))
                    demote_to_clean_locked(idx);
            }
        }
    }
    clear_claim_locked();
}

LimitDeficitErasePermission limit_deficit_flash_erase_permission(LimitDeficitReader reader,
                                                                 uint16_t           first) {
    constexpr uint16_t per = logic::HISTORY_FLASH_ERASE_BYTES / logic::HISTORY_JOURNAL_SLOT_BYTES;
    if (!reader || first >= logic::HISTORY_JOURNAL_SLOT_COUNT || first % per)
        return LimitDeficitErasePermission::Protected;
    Slice slice(256);
    while (true) {
        uint16_t slot;
        uint32_t epoch;
        uint64_t mutation;
        {
            SemGuard lock(s_ld_mutex, 0);
            if (!lock) return LimitDeficitErasePermission::Pending;
            const int64_t wall         = expire_and_clock_wall_locked();
            const bool    synced_clock = wall >= 0;
            for (const auto& c : s_ld_cells)
                if ((c.state & Occupied) && c.hot() >= kHotCap && (c.state & BasePresent) &&
                    c.revision && c.slot() >= first && c.slot() < first + per &&
                    (!synced_clock || lh::in_window(int64_t(c.bucket), wall))) {
                    lh::zero_object(s_ld_erase);
                    return LimitDeficitErasePermission::Protected;
                }
            if (!s_ld_erase.phase || s_ld_erase.epoch != s_ld_epoch ||
                s_ld_erase.mutation != s_ld_physical || s_ld_erase.first != first) {
                lh::zero_object(s_ld_erase);
                s_ld_erase.first    = first;
                s_ld_erase.next     = first;
                s_ld_erase.epoch    = s_ld_epoch;
                s_ld_erase.mutation = s_ld_physical;
                s_ld_erase.phase    = 1;
            }
            if (s_ld_erase.phase == 3) return s_ld_erase.result;
            slot     = s_ld_erase.next;
            epoch    = s_ld_epoch;
            mutation = s_ld_physical;
        }
        if (!slice.take()) return LimitDeficitErasePermission::Pending;
        lh::View   v;
        const bool ok = reader(slot, v);
        SemGuard   lock(s_ld_mutex, 0);
        if (!lock || s_ld_epoch != epoch || s_ld_physical != mutation)
            return LimitDeficitErasePermission::Pending;
        bool protect = !ok;
        if (ok) {
            const auto insp = inspect_slot_view(v, false);
            if (!insp.ok) {
                protect = true;
            } else {
                if (insp.kind == lh::Kind::Fence && s_ld_erase.phase == 1 &&
                    s_ld_read_buf.fence.sequence > s_ld_erase.cutoff)
                    s_ld_erase.cutoff = s_ld_read_buf.fence.sequence;
                if (s_ld_erase.phase == 2 && insp.kind == lh::Kind::Data &&
                    v.header->sequence <= s_ld_erase.cutoff)
                    protect = true;
            }
        }
        bool done = false;
        if (!protect) {
            ++s_ld_erase.next;
            if (s_ld_erase.phase == 1 && s_ld_erase.next == first + per) {
                if (!s_ld_erase.cutoff)
                    done = true;
                else {
                    s_ld_erase.phase = 2;
                    s_ld_erase.next  = 0;
                }
            }
            if (s_ld_erase.phase == 2) {
                if (s_ld_erase.next == first) s_ld_erase.next = static_cast<uint16_t>(first + per);
                if (s_ld_erase.next == logic::HISTORY_JOURNAL_SLOT_COUNT) done = true;
            }
        }
        if (protect || done) {
            s_ld_erase.phase  = 3;
            s_ld_erase.result = protect ? LimitDeficitErasePermission::Protected
                                        : LimitDeficitErasePermission::Allowed;
            return s_ld_erase.result;
        }
    }
}

size_t limit_deficit_private_static_bytes() { return kPrivateStaticBytes; }

} // namespace daik
