"""Source/caller contracts for the separately journalled stop observations.

The rules are an exact reviewed inventory, not an inferred call graph. Body leases keep an
unmeasured branch/allocation from entering the named paths merely because its ENTRY still fits.
"""
from __future__ import annotations

import hashlib
import json
import re
import struct
import tempfile
from functools import lru_cache
from pathlib import Path

from stop_observation_rules import SYMBOLS, UPDATED_LIMITS, PATHS, BODIES, HEADERS, CALLERS

EXTRA_SOURCES = tuple(HEADERS)
INLINED_INDEX_HELPERS = (
    'observation_identity_word', 'observation_index_note_loss', 'observation_index_incomplete',
    'flash_index_stop_observation_record', 'flash_journal_scan',
    'observation_append_owned',
    'history_journal_reserve_sequence',
)
INLINED_SUPPRESSION_HELPERS = ('stop_context_unavailable_report',)
INLINED_APPEND_HELPERS = ('flash_append_record_at', 'flash_prepare_next_slot',
                          'flash_note_append_failure', 'flash_note_append_success')
DHW_TRACE_HELPERS = ('copy_dhw_trace_locked', 'dhw_loss_step_traced', 'dhw_loss_step',
                     'apply_dhw_reset_locked', 'slot_start', 'slot_set_diagnostics',
                     'checkup_cycling_end_unix_s', 'dhw_loss_wall_anchor_s', 'mb_record_poll_gap',
                     'dhw_trace_wall_s', 'dhw_trace_wall_locked', 'arm_dhw_trace_barrier_locked',
                     'retire_dhw_trace_locked', 'checkup_dhw_trace_checkpoint',
                     'checkup_dhw_trace_restore', 'checkup_dhw_trace_restore_ready',
                     'checkup_dhw_trace_forget',
                     'checkup_dhw_trace_reset_pending', 'checkup_dhw_trace_checkpoint_appended',
                     'flash_build_next_dhw', 'history_restore_dhw_flash', 'flash_index_dhw_page',
                     'flash_dhw_owned', 'flash_dhw_appended', 'flash_note_barrier_fence',
                     'flash_region_erased', 'flash_record_physically_valid', 'time_synced',
                     'checkup_modbus_reset')
INDEX_POST_VALIDATION_FENCE = (
    '    if (s_forgotten.load(std::memory_order_acquire)) return;\n'
    '    observation_index_add('
)
INDEX_FENCE_MUTATIONS = (
    (INDEX_POST_VALIDATION_FENCE, '    observation_index_add('),
    (INDEX_POST_VALIDATION_FENCE,
     '    if (s_forgotten.load(std::memory_order_relaxed)) return;\n'
     '    observation_index_add('),
)
TOKEN = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|/\*.*?\*/|//[^\n]*', re.S)
DEFINITION = re.compile(r'\b([A-Za-z_]\w*)\s*\([^;{}]*?\)\s*(?:const\s*)?(?:noexcept\s*)?\{')
KEYWORDS = {'if', 'for', 'while', 'switch', 'catch', 'sizeof', 'alignof', 'decltype', 'static_assert'}


@lru_cache(maxsize=512)
def masked(source):
    source = TOKEN.sub(lambda m: ' ' * len(m[0]), source)
    return re.sub(r'__attribute__\s*\(\([^()]*\)\)', lambda m: ' ' * len(m[0]), source)


def normalized(source):
    # Preserve literal bytes (including diagnostic format arguments), ignore comments/formatting.
    parts, at = [], 0
    for match in TOKEN.finditer(source):
        parts.append(re.sub(r'\s+', '', source[at:match.start()]))
        if not match[0].startswith(('//', '/*')):
            parts.append(match[0])
        at = match.end()
    parts.append(re.sub(r'\s+', '', source[at:]))
    return ''.join(parts)


@lru_cache(maxsize=512)
def definitions(source):
    code = masked(source)
    spans = []
    for match in DEFINITION.finditer(code):
        if match[1] in KEYWORDS:
            continue
        depth, end = 1, match.end()
        while end < len(code) and depth:
            depth += (code[end] == '{') - (code[end] == '}')
            end += 1
        if depth:
            raise ValueError('unclosed source function ' + match[1])
        spans.append((match.start(1), match.end(), end, match[1]))
    return tuple(spans)


def body(source, name, error=ValueError):
    matches = [span for span in definitions(source) if span[3] == name]
    if len(matches) != 1:
        raise error('stop observation source: expected one function body for ' + name)
    _, start, end, _ = matches[0]
    return source[start:end - 1]


def digest(source):
    code = TOKEN.sub(lambda m: ' ' if m[0].startswith(('//', '/*')) else m[0], source)
    tokens = re.findall(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|[A-Za-z_]\w*|'
                        r'\d+|<<=|>>=|->|::|&&|\|\||==|!=|<=|>=|\+\+|--|<<|>>|'
                        r'\+=|-=|\*=|/=|%=|&=|\|=|\^=|\.\.\.|[^\s]', code)
    return hashlib.sha256('\0'.join(tokens).encode()).hexdigest()


@lru_cache(maxsize=512)
def caller_labels(source, search):
    # Most negative controls replace one file. A change to the file contents or
    # monitored pattern needs a fresh scan.
    spans = definitions(source)
    labels = []
    for match in search.finditer(masked(source)):
        owners = [span for span in spans if span[0] <= match.start() < span[2]]
        owner = min(owners, key=lambda span: span[0]) if owners else None
        label = '<declaration>' if owner is None else '<definition>' if match.start() == owner[0] else owner[3]
        labels.append((match[1], label))
    return tuple(labels)


def caller_inventory(sources, names):
    result = {name: {} for name in names}
    # Headers can introduce inline callers or callback aliases too. Include every bare
    # reference, with the existing declarations counted explicitly, not only call syntax.
    search = re.compile(r'\b(' + '|'.join(map(re.escape, names)) + r')\b')
    for path, source in sources.items():
        if not path.endswith(('.cpp', '.hpp')):
            continue
        for name, label in caller_labels(source, search):
            key = path + ':' + label
            counts = result[name]
            counts[key] = counts.get(key, 0) + 1
    return result


def validate_paths(budgets, error):
    for key, rule in SYMBOLS.items():
        if budgets['symbols'].get(key) != rule:
            raise error('stop observation frame: exact required symbol/cap changed: ' + key)
    for key, maximum in UPDATED_LIMITS.items():
        if budgets['symbols'].get(key, {}).get('max_bytes') != maximum:
            raise error('stop observation frame: reviewed measured limit changed: ' + key)
    if 'history_append_at' in budgets['symbols'] or any(
            'history_append_at' in path['symbols'] for path in budgets['paths'].values()):
        raise error('stop observation inlining: append_at cannot retain an invented outlined frame')
    tracked_symbols = set(SYMBOLS)
    monitored = {name for name, path in budgets['paths'].items()
                 if name in PATHS or '_stop_' in name or '_dhw_trace_' in name
                 or not tracked_symbols.isdisjoint(path['symbols'])}
    if monitored != set(PATHS):
        raise error('stop observation paths: exact caller/branch inventory changed')
    owners_by_path = {}
    for task, spec in budgets['tasks'].items():
        for name in set(spec['paths']):
            owners_by_path.setdefault(name, []).append(task)
    for name, (owner, rule) in PATHS.items():
        if budgets['paths'].get(name) != rule:
            raise error('stop observation path: exact members/allowance/cap changed: ' + name)
        if owners_by_path.get(name) != [owner]:
            raise error('stop observation path: exactly one reviewed task owner required: ' + name)


def shutdown_specs():
    return {name: (owner, rule['symbols'], rule['base_bytes'], rule['max_bytes'])
            for name, (owner, rule) in PATHS.items() if '_shutdown' in name}


def validate_suppression(sources, error):
    store = sources['main/stop_observation_store.cpp']
    checkup = sources['main/checkup.cpp']
    compact = normalized(store)
    get = lambda name: normalized(body(store, name, error))
    interface = normalized(sources['main/stop_observation_store.hpp'])
    if (interface.count('boolstop_observation_suppressed();') != 1
            or 'std::atomic<SemaphoreHandle_t>s_mutex{nullptr};' not in compact
            or 'SemaphoreHandle_ts_start_mutex=nullptr;' not in compact
            or 'std::atomic<bool>s_forgotten{false};' not in compact
            or 'static_assert(std::atomic<SemaphoreHandle_t>::is_always_lock_free&&'
               'std::atomic<bool>::is_always_lock_free,' not in compact
            or get('stop_observation_suppressed') !=
               'returns_forgotten.load(std::memory_order_acquire);'):
        raise error('stop observation suppression: lock-free nullable publication/load changed')
    forget_prefix = ('s_forgotten.store(true,std::memory_order_release);'
                     'SemGuardlk(s_mutex.load(std::memory_order_acquire),0);if(!lk)return;')
    forget = get('stop_observation_forget')
    if (not forget.startswith(forget_prefix)
            or compact.count('s_forgotten.store(') != 1
            or re.search(r'\bs_forgotten\s*=(?!=)', masked(store))
            or not forget.endswith('s_enabled=false;s_confirmed=false;s_barrier_pending=false;'
                                   's_restore_blocked=true;s_restore_pending=false;')):
        raise error('stop observation suppression: permanent forget latch/zero-wait ordering changed')
    start = get('stop_observation_start')
    start_prefix = ('if(stop_observation_suppressed())return;'
                    'automutex=s_mutex.load(std::memory_order_acquire);if(!mutex){'
                    'if(!s_start_mutex)s_start_mutex=xSemaphoreCreateMutex();mutex=s_start_mutex;}'
                    'SemGuardlk(mutex);if(!lk||stop_observation_suppressed())return;clear_live();')
    if (not start.startswith(start_prefix)
            or not start.endswith('s_dropped=0;s_mutex.store(mutex,std::memory_order_release);')
            or compact.count('s_mutex.store(') != 1
            or compact.count('xSemaphoreCreateMutex(') != 1):
        raise error('stop observation suppression: sole creator/protected initialization/publication changed')
    fenced = (
        'stop_observation_bind', 'stop_observation_set_diagnostics',
        'stop_observation_record', 'stop_observation_seal', 'stop_observation_flash_index_reset',
        'stop_observation_flash_service', 'stop_observation_flash_appended',
        'stop_observation_flash_failed', 'apply_receipt',
    )
    if any(not get(name).startswith('if(stop_observation_suppressed())return;') for name in fenced):
        raise error('stop observation suppression: missing public/receipt entry fence')
    index = get('stop_observation_flash_index')
    if not index.startswith(
            'if(s_forgotten.load(std::memory_order_acquire))return;'
            'if(!observation_payload_valid(payload,bucket)){'
            'stop_observation_flash_index_incomplete();return;}'
            'if(s_forgotten.load(std::memory_order_acquire))return;observation_index_add('):
        raise error('stop observation suppression: post-validation index fence changed')
    if (not get('stop_observation_reset').startswith(
            'if(s_forgotten.load(std::memory_order_acquire))return;'
            'SemGuardlk(s_mutex.load(std::memory_order_acquire));'
            'if(!lk||s_forgotten.load(std::memory_order_acquire))return;')
            or get('stop_observation_reset').count('s_forgotten.load(std::memory_order_acquire)') != 2
            or index.count('s_forgotten.load(std::memory_order_acquire)') != 2
            or compact.count('s_forgotten.load(std::memory_order_acquire)') != 6
            or get('stop_observation_flash_index_incomplete') !=
            'if(s_forgotten.load(std::memory_order_acquire))return;'
            'observation_index_incomplete(s_index);s_rebuild=true;'):
        raise error('stop observation suppression: direct atomic reset/index fences changed')
    if (not get('stop_observation_flash_next').startswith('if(stop_observation_suppressed())returnfalse;')
            or get('stop_observation_flash_next').count('return!stop_observation_suppressed();') != 2
            or get('read_entry').count('!stop_observation_suppressed()') != 2
            or 'if(!lk||stop_observation_suppressed()||epoch!=s_epoch||' not in
               get('stop_observation_flash_service')):
        raise error('stop observation suppression: staged read/claim/publication fence changed')
    report = get('stop_observation_report')
    if ('constexprStopObservationReportkSuppressedReport=[]{StopObservationReportr;'
        'r.restore_pending=false;returnr;}();' not in compact
            or not report.startswith('StopObservationReportr;if(stop_observation_suppressed()){'
                                     'r=kSuppressedReport;returnr;}SemGuardlk('
                                     's_mutex.load(std::memory_order_acquire));'
                                     'if(stop_observation_suppressed()){r=kSuppressedReport;returnr;}'
                                     'if(!lk)returnr;')
            or report.count('r=kSuppressedReport;') != 5
            or report.count('returnr;') != 6
            or len(re.findall(r'\breturn\b', masked(body(store, 'stop_observation_report', error)))) != 6):
        raise error('stop observation suppression: empty pending flags/getter rechecks changed')
    helper = normalized(body(checkup, 'stop_context_suppressed_locked', error))
    if ('constexprlogic::StopContextStatekEmptyStopContext{};' not in normalized(checkup)
            or 'constexprCheckupStopContextReportkEmptyStopReport{};' not in normalized(checkup)
            or helper != 'if(!stop_observation_suppressed())returnfalse;'
                         's_stop_context=kEmptyStopContext;returntrue;'
            or any(span[3] == 'stop_context_unavailable_report' for span in definitions(checkup))):
        raise error('stop observation suppression: immutable producer reset/unavailable report changed')
    reducer = normalized(body(checkup, 'checkup_record', error))
    expiry = normalized(body(checkup, 'checkup_stop_context_expire', error))
    getter = normalized(body(checkup, 'checkup_stop_context_report', error))
    shutdown = normalized(body(checkup, 'checkup_reboot_save', error))
    defrost = reducer.find('s_defrost_start.observe(')
    stop_fence = reducer.find('if(now>=s_stop_read_fence_us){')
    if ('if(!stop_context_suppressed_locked()&&s_source_confirmed&&s_stop_inputs.schema_fp){' not in reducer
            or defrost < 0 or stop_fence <= defrost
            or reducer.find('stop_context_step(') <= stop_fence
            or 'if(stop_context_suppressed_locked())return;' not in expiry
            or getter.count('stop_context_suppressed_locked()') != 2
            or not getter.startswith('CheckupStopContextReportr;if(!s_mtx){'
                                     'r.observation.restore_pending=!stop_observation_suppressed();returnr;}'
                                     'Locklk(s_mtx);if(!lk){r.observation.restore_pending='
                                     '!stop_observation_suppressed();returnr;}')
            or 'r=kEmptyStopReport;r.observation.restore_pending=false;' not in getter
            or getter.count('returnr;') != 5
            or len(re.findall(r'\breturn\b', masked(body(checkup, 'checkup_stop_context_report', error)))) != 5
            or 'if(!stop_context_suppressed_locked()){' not in shutdown):
        raise error('stop observation suppression: producer/expiry/report/shutdown admission changed')


def validate_dhw_trace_sources(sources, error):
    """Bind optional detail to the locked HTTP snapshot, not a new automatic report buffer."""
    checkup = sources['main/checkup.cpp']
    compact = normalized(checkup)
    report = normalized(body(checkup, 'checkup_report', error))
    copy = normalized(body(checkup, 'copy_dhw_trace_locked', error))
    clock = normalized(body(checkup, 'dhw_trace_wall_s', error))
    anchor = normalized(body(checkup, 'dhw_trace_wall_locked', error))
    if ('logic::DhwLossTracedhw_trace{};std::atomic<bool>dhw_trace_forgotten{false};'
            'booldhw_trace_restore_allowed=false;uint32_tdhw_trace_clock_anchor_s=0;'
            'std::atomic<uint32_t>dhw_trace_barrier{0};'
            'std::atomic<uint32_t>dhw_trace_barrier_acked{0};'
            'std::atomic<uint32_t>dhw_trace_saved_end_s{0};'
            'CheckupSlot(' not in compact):
        raise error('stop observation DHW detail: appended slot storage/offset contract changed')
    signature = ('static__attribute__((noinline))voidcopy_dhw_trace_locked('
                 'CheckupSlot&slot,logic::DhwLossTimeline*dhw_trace,int64_tnow_us,boolsource_fresh)')
    suffix = 'logic::checkup_apply_freshness(report,source_fresh,source_age_s,span_s);returnreport;'
    if (compact.count(signature) != 1
            or not report.startswith('if(dhw_trace)dhw_trace->clear();')
            or not report.endswith(suffix)
            or report.count('copy_dhw_trace_locked(') != 1):
        raise error('stop observation DHW detail: noinline locked copy/early clear/terminal freshness changed')
    pending = ('if(dhw_trace)copy_dhw_trace_locked(slot,dhw_trace,now_us,source_fresh);'
               'constbooldhw_reset_pending=slot.dhw_reset_requested.load();'
               'if(dhw_reset_pending&&dhw_trace)dhw_trace->clear();'
               'logic::DhwLossWindowdhw=dhw_reset_pending?logic::DhwLossWindow{}:'
               'logic::dhw_loss_aggregate(slot.P().dhw);'
               'dhw.full_span=!dhw_reset_pending&&'
               'logic::dhw_loss_scope_full(window.full_span,slot.dhw_scope_us,now_us);')
    if (report.count(pending) != 1 or report.count('slot.dhw_reset_requested.load()') != 1
            or report.find('if(source_fresh&&!dhw_reset_pending){') < report.find(pending)):
        raise error('stop observation DHW detail: one post-clock pending reset must fence all DHW fields')
    admission = ('if(dhw_trace&&slot.source_confirmed&&!slot.dhw_reset_requested.load()&&'
                 '!slot.dhw_trace_forgotten.load(std::memory_order_acquire)&&slot.cov.r5t&&'
                 'slot.cov.valve&&slot.cov.pump&&slot.cov.bsh&&slot.dhw_trace.begun){'
                 'constuint32_tunix_s=dhw_trace_wall_locked(slot,static_cast<uint32_t>(now_us/1000000));'
                 'if(slot.dhw_trace.snapshot(*dhw_trace,now_us,logic::CHECKUP_MAX_GAP_S)){'
                 'dhw_trace->live=dhw_trace->live&&source_fresh;dhw_trace->unix_s=unix_s;}}')
    bracket = ('constint64_tbefore_us=esp_timer_get_time();int64_tunix_s=-1;int32_tms=0;'
               'time_now(unix_s,ms);returnlogic::dhw_loss_wall_anchor_s('
               'uptime_s,before_us,esp_timer_get_time(),unix_s,ms);')
    roll = ('slot.dhw_trace.discard_restored();slot.dhw_trace_clock_anchor_s=0;'
            'arm_dhw_trace_barrier_locked(slot);returnnow;')
    withdrawn = ('if(dhw_trace&&slot.dhw_trace_forgotten.load(std::memory_order_acquire))'
                 'dhw_trace->clear();')
    if (copy != admission + withdrawn or clock != bracket or not anchor.endswith(roll)
            or '[[gnu::noinline]]staticuint32_tdhw_trace_wall_s(uint32_tuptime_s)' not in compact
            or '[[gnu::noinline]]staticuint32_tdhw_trace_wall_locked(CheckupSlot&slot,uint32_tuptime_s)'
            not in compact):
        raise error('stop observation DHW detail: admission/clock bracket/post-clock withdrawal changed')
    checkpoint = normalized(body(checkup, 'checkup_dhw_trace_checkpoint', error))
    if not checkpoint.endswith(
            'if(slot.dhw_trace_forgotten.load(std::memory_order_acquire)||'
            'slot.dhw_reset_requested.load())returnfalse;'
            'if(!slot.dhw_trace_clock_anchor_s&&unix_s>=uptime_s)'
            'slot.dhw_trace_clock_anchor_s=unix_s-uptime_s;returntrue;'):
        raise error('stop observation DHW checkpoint: fresh data must latch its clock anchor')
    restore = normalized(body(sources['main/history.cpp'], 'history_restore_dhw_flash', error))
    ready = normalized(body(checkup, 'checkup_dhw_trace_restore_ready', error))
    if ('[[gnu::noinline]]boolcheckup_dhw_trace_restore_ready(DiagnosticsSourcesource)' not in compact
            or ready != 'if(!s_mtx)returnfalse;Locklk(s_mtx,0);'
                        'returnlk.acquired()&&slot_for(source).source_confirmed;'
            or not restore.startswith('constexprint64_tretry_us=10*1000000;')
            or 'if(!wait_ticks&&(esp_timer_get_time()<ds.restore_retry_us||'
               '!checkup_dhw_trace_restore_ready(source)))continue;'
               'constauto&indexed=ds.pages[ds.restore_index];'
               'auto&r=*new(s_flash_sector)FlashJournalRecord;'
               'constesp_err_te=flash_read_record(indexed.slot,r);' not in restore
            or not restore.endswith('!=CheckupFlashRestoreResult::Deferred;'
                                    'if(!ds.restore_done)ds.restore_retry_us=esp_timer_get_time()+retry_us;}')):
        raise error('stop observation DHW restore: poll reads require readiness and deferred backoff')
    logic = normalized(sources['main/logic/checkup.hpp'])
    pure = ('[[gnu::noinline]]inlinevoiddhw_loss_step(DhwLossState&st,DhwLossBucket&b,'
            'constCheckupSample&s,int64_tnow_us)')
    traced = ('[[gnu::noinline]]inlinevoiddhw_loss_step_traced(DhwLossState&st,DhwLossBucket&b,'
              'constCheckupSample&s,DhwLossTrace*trace,int64_tnow_us)')
    impl = ('template<boolTimed>[[gnu::always_inline]]inlinevoiddhw_loss_step_impl('
            'DhwLossState&st,DhwLossBucket&b,constCheckupSample&s,DhwLossTrace*trace,int64_tnow_us)')
    pure_body = normalized(body(sources['main/logic/checkup.hpp'], 'dhw_loss_step', error))
    traced_body = normalized(body(sources['main/logic/checkup.hpp'], 'dhw_loss_step_traced', error))
    impl_body = normalized(body(sources['main/logic/checkup.hpp'], 'dhw_loss_step_impl', error))
    if (logic.count(pure) != 1 or logic.count(traced) != 1 or logic.count(impl) != 1
            or pure_body != 'dhw_loss_step_impl<false>(st,b,s,nullptr,now_us);'
            or traced_body != ('if(!trace){dhw_loss_step(st,b,s,now_us);return;}'
                               'dhw_loss_step_impl<true>(st,b,s,trace,now_us);')
            or not impl_body.startswith('ifconstexpr(Timed)trace->observe(now_us,'
                                        's.r5t_ok&&s.r5t_tenths>=0&&s.r5t_tenths<=900&&'
                                        's.valve_known&&s.pump_known&&s.bsh_known);')
            or impl_body.count('ifconstexpr(Timed)') != 2
            or impl_body.count('ifconstexpr(Timed){if(!st.segment_carried_s)'
                               'trace->record(st.segment_start_us,now_us,loss_tenths_k_h,observed_s,'
                               'st.segment_pump_on,st.segment_draw_like,circ);}') != 1):
        raise error('stop observation DHW detail: shared forced-inline rule/real pure/null dispatch changed')
    logic_code = masked(sources['main/logic/checkup.hpp'])
    if (re.search(r'\bDhwLossTimeline\b', logic_code)
            or len(re.findall(r'\bDhwLossTrace\b', logic_code)) != 2):
        raise error('stop observation DHW detail: optional snapshot/ring entered shared report/header storage')
    producer = normalized(body(checkup, 'commit_and_fold_locked', error))
    call = ('if(!discard_dhw_sample){auto*constdhw_trace='
            'slot.dhw_trace_forgotten.load(std::memory_order_acquire)?nullptr:&slot.dhw_trace;'
            'logic::dhw_loss_step_traced(slot.dhw_state,slot.P().dhw.pending,s,dhw_trace,now);}')
    if producer.count(call) != 1:
        raise error('stop observation DHW detail: producer-local forgotten-gated trace calls changed')
    if any(re.search(r'\b(?:logic::)?DhwLossTimeline\s+[A-Za-z_]\w*\s*(?:[;={]|\[)',
                     masked(sources[path]))
           for path in ('main/checkup.cpp', 'main/http_status.cpp')):
        raise error('stop observation DHW detail: caller-owned output became a stack temporary')


def validate_sources(budgets, sources, error):
    validate_paths(budgets, error)
    missing = (set(HEADERS) | set(BODIES)) - set(sources)
    if missing:
        raise error('stop observation source: missing explicit sources ' + ', '.join(sorted(missing)))
    if any(re.search(r'__attribute__\s*\(\([^;]*\b(?:alias|ifunc)\s*\(',
                     TOKEN.sub(lambda m: ' ' if m[0].startswith(('//', '/*')) else m[0], text))
           for text in sources.values()):
        raise error('stop observation inlining: unreviewed first-party alias/ifunc')
    actual = caller_inventory(sources, tuple(CALLERS))
    if actual != CALLERS:
        changed = [name for name in CALLERS if actual[name] != CALLERS[name]]
        raise error('stop observation caller inventory changed: ' + ', '.join(changed))
    history = sources['main/history.cpp']
    store = sources['main/stop_observation_store.cpp']
    validate_suppression(sources, error)
    validate_dhw_trace_sources(sources, error)
    if (not re.search(r'(?m)^ObservationHourlyPayload\s+s_flash_payload;', masked(store))
            or 'alignas(FlashJournalRecord)uint8_ts_flash_sector[logic::HISTORY_FLASH_ERASE_BYTES];'
            not in normalized(history)):
        raise error('stop observation scratch: single flash-owner payload/aligned sector changed')
    record = normalized(body(store, 'stop_observation_record', error))
    forget = normalized(body(store, 'stop_observation_forget', error))
    history_forget = normalized(body(history, 'history_flash_forget', error))
    if (not record.startswith('if(stop_observation_suppressed())return;'
                              'SemGuardlk(s_mutex.load(std::memory_order_acquire));'
                              'if(!lk||stop_observation_suppressed()||!s_enabled||!s_confirmed||s_sealed)return;')
            or 's_enabled=false;' not in forget or 's_confirmed=false;' not in forget
            or not history_forget.startswith('s_flash_forgotten.store(true);stop_observation_forget();')):
        raise error('stop observation button shortcut: forget/disabled admission changed')
    flash_start = normalized(body(history, 'history_flash_start', error))
    ready_publish = 'if(s_mtx)s_flash_forget_ready.store(true,std::memory_order_release);'
    if ('std::atomic<bool>s_flash_forget_ready{false};' not in normalized(history)
            or not history_forget.startswith('s_flash_forgotten.store(true);'
                                             'stop_observation_forget();'
                                             'hydronic_observation_forget();'
                                             'checkup_cycling_forget();'
                                             'checkup_dhw_trace_forget();'
                                             'checkup_modbus_heating_forget();'
                                             'checkup_defrost_start_forget();'
                                             'heater_context_forget();'
                                             'limit_deficit_forget();'
                                             'bump_history_epoch();'
                                             'if(!s_flash_forget_ready.load(std::memory_order_acquire))returnfalse;')
            or 's_flash_scan_ok=flash_journal_scan();' not in flash_start
            or not flash_start.endswith(ready_publish)):
        raise error('stop observation history forget readiness: publish after scan and acquire before pointer access')
    reader = normalized(body(history, 'flash_read_stop_observation', error))
    if (not reader.startswith('auto&record=*new(s_flash_sector)FlashJournalRecord;')
            or '!logic::observation_header_matches(record.header)' not in reader
            or 'record.header.crc!=logic::history_journal_crc_bytes(record.header,record.payload,logic::OBSERVATION_PAYLOAD_BYTES)' not in reader
            or 'std::memcpy(&payload,record.payload,sizeof(payload));' not in reader
            or not reader.endswith('returnlogic::observation_payload_valid(payload,bucket);')
            or 'flash_record_physically_valid' in reader):
        raise error('stop observation reader: exact header/CRC/copy/payload contract changed')
    restore = normalized(body(history, 'history_service_flash_restore', error))
    journal = normalized(body(history, 'history_flash_service_journal', error))
    callback = 'stop_observation_flash_service(flash_read_stop_observation);'
    positions = [restore.find('checkup_stop_context_expire('), restore.find('Lockflash_lk('),
                 restore.find(callback), restore.find('if(!flash_lk.acquired()'),
                 journal.find(callback), journal.find('if(!flash_lk.acquired()')]
    if (any(at < 0 for at in positions) or positions[0] > positions[1]
            or positions[2] < positions[3] or positions[4] < positions[5]
            or callback in normalized(body(history, 'flash_append_record_at', error))):
        raise error('stop observation flash owner: expiry/lock/append lifetime changed')
    service = normalized(body(store, 'stop_observation_flash_service', error))
    next_record = normalized(body(store, 'stop_observation_flash_next', error))
    admission = normalized(body(store, 'stop_observation_flash_index', error))
    incomplete = normalized(body(store, 'stop_observation_flash_index_incomplete', error))
    if ('observation_index_fence_sequence(s_index,identity)' not in service
            or 'observation_index_fence_sequence(s_index,payload.identity)' not in next_record
            or 'if(s_index.clipped_until_bucket==INT64_MAX)returnfalse;' not in next_record
            or 'stop_observation_flash_index_incomplete();' not in admission
            or incomplete != 'if(s_forgotten.load(std::memory_order_acquire))return;'
                             'observation_index_incomplete(s_index);s_rebuild=true;'):
        raise error('stop observation fence: exact snapshot/admission/unknown-write guard changed')
    collector = normalized(body(sources['main/logic/stop_context_input.hpp'], 'stop_context_collect', error))
    if (collector.count('std::strtod(text,&end)') != 1
            or 'end!=text+row->value.size()' not in collector
            or 'row->value.size()!=1' not in collector
            or "row->value[0]=='1'" not in collector or "row->value[0]=='0'" not in collector
            or 'history_parse_tenths(' in collector):
        raise error('stop observation collector: canonical bits/full numeric token contract changed')
    if re.search(r'\b(?:alloca|__builtin_alloca)\s*\(', '\n'.join(sources[p] for p in HEADERS)):
        raise error('stop observation source: unreviewed dynamic stack allocation')
    # Explicit body leases cover the complete success/error branches, not only convenient calls.
    for path, functions in BODIES.items():
        for name, expected in functions.items():
            if digest(body(sources[path], name, error)) != expected:
                raise error(f'stop observation source body changed: {path}:{name}')
    for path, expected in HEADERS.items():
        if digest(sources[path]) != expected:
            raise error('stop observation source header changed: ' + path)


def validate_inlining(disassembly, error):
    exact = {re.sub(r'\\(.)', r'\1', rule['pattern'][1:-1]) for rule in SYMBOLS.values()}
    # Monitor the structural overload shared by the DHW and physical record checks.
    dhw_header = re.sub(r'\\(.)', r'\1', SYMBOLS['dhw_trace_header_shape']['pattern'][1:-1])
    for name in re.findall(r'^\s*[0-9a-fA-F]+\s+<(.+)>:\s*$', disassembly, re.M):
        if (re.search(r'\bdhw_loss_step_impl(?:<[^;]*>)?\(', name)
                or re.match(r'^_Z.*18dhw_loss_step_impl', name)):
            raise error('stop observation DHW detail: forced-inline domain template/clone outlined')
        dhw = (re.match(r'^daik::logic::(?:DhwLossTrace|DhwLossTimeline)::', name)
               or re.match(r'^_ZNK?4daik5logic(?:12DhwLossTrace|15DhwLossTimeline)', name)
               or re.match(r'^daik::logic::dhw_loss_trace_', name)
               or re.match(r'^_Z.*\d+dhw_loss_trace_', name)
               or name.startswith(dhw_header)
               or re.match(r'^_ZN4daik5logic30history_journal_header_matchesERKNS0_20HistoryJournalHeaderEmtm', name)
               or re.match(r'^_Z.*12persist_wipeERNS0_11CheckupSlotE', name)
               or 'persist_wipe(daik::(anonymous namespace)::CheckupSlot&' in name
               or any(re.search(r'\b' + helper + r'\(', name) or
                      re.match(r'^_Z.*' + str(len(helper)) + helper, name)
                      for helper in DHW_TRACE_HELPERS))
        if dhw and name not in exact:
            raise error('stop observation DHW detail: unmeasured outlined helper/clone needs frame/path review: ' + name)
        if any(re.search(r'\b' + helper + r'\(', name) or
               re.match(r'^_Z.*' + str(len(helper)) + helper, name)
               for helper in INLINED_APPEND_HELPERS):
            raise error('stop observation inlining: newly outlined append helper requires frame/path review')
        if any(re.search(r'\b' + helper + r'\(', name) or
               re.match(r'^_Z.*' + str(len(helper)) + helper, name)
               for helper in INLINED_INDEX_HELPERS + INLINED_SUPPRESSION_HELPERS):
            raise error('stop observation inlining: newly outlined journal/index/scan helper needs frame/path review')
        if (re.match(r'^daik::logic::ObservationIndexEntry::(?:bucket|sequence|slot)\(', name)
                or re.match(r'^_ZNK4daik5logic21ObservationIndexEntry(?:6bucket|8sequence|4slot)E', name)):
            raise error('stop observation inlining: newly outlined index accessor needs frame/path review')
        if ((name.startswith('daik::logic::observation_index_') or
             re.match(r'^_Z.*\d+observation_index_', name)) and name not in exact):
            raise error('stop observation inlining: unreviewed outlined index function/clone')
        if (any(helper + '(' in name or
                re.match(r'^_Z.*' + str(len(helper)) + helper, name)
                for helper in ('stop_observation_suppressed', 'stop_context_suppressed_locked'))
                and name not in exact):
            raise error('stop observation suppression: unreviewed outlined bool/helper clone')
    headers = list(re.finditer(r'^\s*[0-9a-fA-F]+\s+<(.+)>:\s*$', disassembly, re.M))
    for i, match in enumerate(headers):
        if match[1] != 'daik::stop_observation_suppressed()':
            continue
        end = headers[i + 1].start() if i + 1 < len(headers) else len(disassembly)
        leaf = disassembly[match.end():end]
        if re.search(r'\b(?:callx?[048]|j|jx)\s', leaf):
            raise error('stop observation suppression: bool load gained a call/tail-call or hidden lock')


_PACKED_FUNCTION = re.compile(r'^\s*([0-9a-fA-F]+)\s+<(.+)>:\s*$')
_PACKED_INSTRUCTION = re.compile(r'^\s*([0-9a-fA-F]+):\s+([0-9a-fA-F]+)(?:\s+(.*))?$')
_PACKED_SECTION = re.compile(r'^Disassembly of section .+:$')
_PACKED_ENTRY = re.compile(r'entry\s+a1,\s*(0x[0-9a-fA-F]+|[0-9]+)')
_PACKED_WORD = re.compile(r'\.word\s+0x([0-9a-fA-F]{8})')
_PACKED_MOVSP = re.compile(r'movsp\s+a1\s*,')

# Exact reviewed stop_observation_store.cpp symbols whose .flash.text span can lose .xt.prop
# instruction coverage in objdump -d -C after surrounding layout shifts. Each must decode
# byte-for-byte via raw_body without movsp a1; only stop_observation_reset permits zero
# alignment padding right after retw.n.
PACKED_STOP_OBSERVATION = {
    '_ZN4daik12_GLOBAL__N_1L7enqueueExRKNS_5logic24ObservationHourlyPayloadE$isra$0': (
        '_ZN4daik12_GLOBAL__N_1L7enqueueExRKNS_5logic24ObservationHourlyPayloadE$isra$0', 't', 0x02, True, False),
    'daik::(anonymous namespace)::close_open()': (
        '_ZN4daik12_GLOBAL__N_1L10close_openEv', 't', 0x02, False, False),
    'daik::(anonymous namespace)::expire_live(long long)': (
        '_ZN4daik12_GLOBAL__N_1L11expire_liveEx', 't', 0x02, False, False),
    'daik::stop_observation_suppressed()': (
        '_ZN4daik27stop_observation_suppressedEv', 'T', 0x12, False, False),
    'daik::(anonymous namespace)::apply_receipt()': (
        '_ZN4daik12_GLOBAL__N_1L13apply_receiptEv', 't', 0x02, False, False),
    '_ZN4daik12_GLOBAL__N_1L10read_entryEPFbtRxRyRNS_5logic24ObservationHourlyPayloadEERKNS3_21ObservationIndexEntryES5_$constprop$0': (
        '_ZN4daik12_GLOBAL__N_1L10read_entryEPFbtRxRyRNS_5logic24ObservationHourlyPayloadEERKNS3_21ObservationIndexEntryES5_$constprop$0', 't', 0x02, False, False),
    'daik::stop_observation_start(bool, unsigned long)': (
        '_ZN4daik22stop_observation_startEbm', 'T', 0x12, False, False),
    'daik::stop_observation_bind(unsigned long, unsigned long, unsigned long, unsigned long, bool)': (
        '_ZN4daik21stop_observation_bindEmmmmb', 'T', 0x12, False, False),
    'daik::stop_observation_set_diagnostics(bool, unsigned long)': (
        '_ZN4daik32stop_observation_set_diagnosticsEbm', 'T', 0x12, False, False),
    'daik::stop_observation_reset()': (
        '_ZN4daik22stop_observation_resetEv', 'T', 0x12, False, True),
    'daik::stop_observation_record(long long, bool, daik::logic::StopContextEvent const&)': (
        '_ZN4daik23stop_observation_recordExbRKNS_5logic16StopContextEventE', 'T', 0x12, False, False),
    'daik::stop_observation_seal()': (
        '_ZN4daik21stop_observation_sealEv', 'T', 0x12, False, False),
}


def _packed_stop_code(data: bytes, nm_text: str, raw_name: str, nm_type: str,
                      elf_info: int, address: int, error: type[Exception]) -> bytes:
    rows = [line.split() for line in nm_text.splitlines()
            if line.split() and line.split()[-1] == raw_name]
    if (len(rows) != 1 or len(rows[0]) != 4 or rows[0][2] != nm_type
            or not all(re.fullmatch(r'[0-9a-fA-F]+', v) for v in rows[0][:2])):
        raise error(f'exactly one {nm_type} nm function is required')
    actual_address, size = (int(v, 16) for v in rows[0][:2])
    if actual_address != address or size < 4:
        raise error('nm entry address/size disagrees with disassembly')

    def bounded(offset: int, length: int) -> bytes:
        if offset < 0 or length < 0 or offset + length > len(data):
            raise error('truncated ELF range')
        return data[offset:offset + length]

    if len(data) < 52 or data[:7] != b'\x7fELF\x01\x01\x01':
        raise error('ELF32 little-endian image is required')
    header = struct.unpack('<16sHHIIIIIHHHHHH', bounded(0, 52))
    if (header[1:4] != (2, 94, 1) or header[8] != 52 or header[11] != 40
            or not header[12] or header[13] >= header[12]):
        raise error('unsupported Xtensa executable ELF header')
    sections = list(struct.iter_unpack('<IIIIIIIIII', bounded(header[6], 40 * header[12])))

    def section_data(index: int, kind: int) -> bytes:
        if index >= len(sections) or sections[index][1] != kind:
            raise error('missing ELF symbol/string section')
        sec = sections[index]
        return bounded(sec[4], sec[5])

    def zstr(table: bytes, offset: int) -> bytes:
        if offset >= len(table) or (end := table.find(b'\0', offset)) < 0:
            raise error('unterminated ELF name')
        return table[offset:end]

    section_names = section_data(header[13], 3)
    symbols = []
    for sec in sections:
        if sec[1] != 2:
            continue
        if sec[9] != 16 or sec[5] % 16:
            raise error('malformed ELF symbol table')
        names = section_data(sec[6], 3)
        for sym in struct.iter_unpack('<IIIBBH', bounded(sec[4], sec[5])):
            if zstr(names, sym[0]) == raw_name.encode('ascii'):
                symbols.append(sym)
    if (len(symbols) != 1 or symbols[0][1:3] != (address, size)
            or symbols[0][3] != elf_info or symbols[0][4] != 0
            or symbols[0][5] >= len(sections)):
        raise error('nm disagrees with the unique ELF function symbol')
    sec = sections[symbols[0][5]]
    if (sec[1] != 1 or (sec[2] & 6) != 6
            or zstr(section_names, sec[0]) not in (b'.text', b'.flash.text', b'.iram0.text')
            or address < sec[3] or address + size > sec[3] + sec[5]):
        raise error('function escapes executable text section')
    code = bounded(sec[4] + address - sec[3], size)
    first = int.from_bytes(code[:3], 'little')
    if (first & 0xfff) != 0x136 or (first >> 12) == 0:
        raise error('first ELF bytes are not a non-empty Xtensa ENTRY opcode')
    return code


def restore_packed_stop_observation(disassembly: str, data: bytes, elf, objdump: str,
                                    tool_output, raw_body, error: type[Exception]) -> str:
    """Raw-decode every present reviewed stop-observation body from exact ELF bounds."""
    lines = disassembly.splitlines(keepends=True)
    blocks = []
    seen = set()
    for start, line in enumerate(lines):
        header = _PACKED_FUNCTION.match(line)
        if not header or header.group(2) not in PACKED_STOP_OBSERVATION:
            continue
        name = header.group(2)
        if name in seen:
            raise error(f'packed stop_observation {name}: duplicate application function')
        seen.add(name)
        end = next((index for index in range(start + 1, len(lines))
                    if _PACKED_FUNCTION.match(lines[index]) or _PACKED_SECTION.match(lines[index])),
                   len(lines))
        blocks.append((start, end, name, int(header.group(1), 16)))
    if not blocks:
        return disassembly
    targets: dict[int, set[str]] = {}
    for line in lines:
        if (target := _PACKED_FUNCTION.match(line)):
            targets.setdefault(int(target.group(1), 16), set()).add(target.group(2))
    if not objdump.endswith('objdump'):
        raise error('packed stop_observation: cannot bind nm to objdump')
    nm_text = tool_output([objdump[:-len('objdump')] + 'nm', '-n', '-S', '--defined-only', str(elf)])
    replacements = []
    with tempfile.TemporaryDirectory(prefix='daikin-stack-packed-stop-') as temporary:
        for number, (start, end, name, address) in enumerate(blocks):
            raw_name, nm_type, elf_info, allow_j_align, allow_retw = PACKED_STOP_OBSERVATION[name]
            try:
                first = next((_PACKED_INSTRUCTION.match(line) for line in lines[start + 1:end]
                              if re.match(r'^\s*[0-9a-fA-F]+:', line)), None)
                if first is None or int(first.group(1), 16) != address:
                    raise error('first instruction is not at exact function entry')
                code = _packed_stop_code(data, nm_text, raw_name, nm_type, elf_info, address, error)
                mnemonic = (first.group(3) or '').strip()
                if len(first.group(2)) == 8 and (not mnemonic or _PACKED_WORD.fullmatch(mnemonic)):
                    word = int(first.group(2), 16)
                    if (word != int.from_bytes(code[:4], 'little')
                            or (mnemonic and word != int(_PACKED_WORD.fullmatch(mnemonic).group(1), 16))):
                        raise error('packed first word disagrees with ELF bytes')
                else:
                    entry = _PACKED_ENTRY.fullmatch(mnemonic)
                    frame = (int.from_bytes(code[:3], 'little') >> 12) * 8
                    if (len(first.group(2)) != 6 or entry is None or int(entry.group(1), 0) != frame
                            or int(first.group(2), 16) not in
                            (int.from_bytes(code[:3], 'little'), int.from_bytes(code[:3], 'big'))):
                        raise error('wrong first prologue before raw body decoding')
                if end < len(lines) and (following := _PACKED_FUNCTION.match(lines[end])):
                    if int(following.group(1), 16) < address + len(code):
                        raise error('nested symbol overlaps the complete function')
                raw_file = Path(temporary) / f'stop-{number}.raw'
                raw_file.write_bytes(code)
                decoded = tool_output([objdump, '-D', '-b', 'binary', '-m', 'xtensa',
                                       f'--adjust-vma=0x{address:x}', str(raw_file)])
                replacement = raw_body(
                    decoded, address, code,
                    allow_alignment=allow_j_align, allow_retw_alignment=allow_retw)
                first_line, newline, body = replacement.partition('\n')
                if first_line != f'{address:08x} <daik::hp_detect_run()>:' or not newline:
                    raise error('raw body decoder returned unexpected identity')
                if any(_PACKED_MOVSP.match((inst.group(3) or '').strip())
                       for line in body.splitlines() if (inst := _PACKED_INSTRUCTION.match(line))):
                    raise error('unreviewed dynamic stack adjustment (movsp a1)')

                def resolve(match: re.Match[str]) -> str:
                    target = int(match.group(2), 16)
                    if address <= target < address + len(code):
                        return match.group(0)
                    names = targets.get(target, set())
                    if len(names) != 1:
                        return match.group(0)
                    return match.group(1) + f'{target:x}' + ' <' + next(iter(names)) + '>'

                body = re.sub(
                    r'((?:call[0-9]+|j)\s+)((?:0x)?[0-9a-f]+)(?:\s+<[^\n]*>)?', resolve, body)
                replacements.append((start, end, f'{address:08x} <{name}>:\n' + body))
            except error as exc:
                raise error(f'packed stop_observation {name}: {exc}') from exc
    for start, end, replacement in reversed(replacements):
        lines[start:end] = [replacement]
    return ''.join(lines)


def packed_self_test(error: type[Exception], raw_body) -> int:
    address = 0x42002000
    objdump = 'xtensa-esp32s3-elf-objdump'
    elf = Path('fixture.elf')
    code = bytes.fromhex('3661001df00000001df0')
    reset_name = 'daik::stop_observation_reset()'
    raw_name, nm_type, elf_info, allow_j_align, allow_retw = PACKED_STOP_OBSERVATION[reset_name]
    assert allow_retw is True and allow_j_align is False
    names = b'\0.flash.text\0.symtab\0.strtab\0.shstrtab\0'
    strings = b'\0' + raw_name.encode('ascii') + b'\0'
    data = bytearray(52)

    def append(value: bytes) -> int:
        offset = len(data)
        data.extend(value)
        return offset

    code_off = append(code)
    str_off = append(strings)
    shstr_off = append(names)
    sym_off = append(bytes(16) + struct.pack('<IIIBBH', 1, address, len(code), elf_info, 0, 1))
    secs = [
        (0,) * 10,
        (names.index(b'.flash.text'), 1, 6, address, code_off, len(code), 0, 0, 1, 0),
        (names.index(b'.symtab'), 2, 0, 0, sym_off, 32, 3, 1, 4, 16),
        (names.index(b'.strtab'), 3, 0, 0, str_off, len(strings), 0, 0, 1, 0),
        (names.index(b'.shstrtab'), 3, 0, 0, shstr_off, len(names), 0, 0, 1, 0),
    ]
    sec_off = append(b''.join(struct.pack('<IIIIIIIIII', *s) for s in secs))
    data[:52] = struct.pack('<16sHHIIIIIHHHHHH', b'\x7fELF\x01\x01\x01' + bytes(9), 2, 94, 1,
                            address, 0, sec_off, 0, 52, 0, 0, 40, len(secs), 4)
    word = int.from_bytes(code[:4], 'little')
    standard = f'{address:08x} <{reset_name}>:\n{address:x}: {word:08x}\n'
    nm_text = f'{address:08x} {len(code):08x} {nm_type} {raw_name}\n'
    decoded = (
        f'Disassembly of section .data:\n{address:08x} <.data>:\n'
        f'{address:x}: 366100 entry a1, 48\n'
        f'{address + 3:x}: 1df0 retw.n\n'
        f'{address + 5:x}: 000000 ill\n'
        f'{address + 8:x}: 1df0 retw.n\n'
    )

    def tool(args: list[str]) -> str:
        return nm_text if 'nm' in args[0] else decoded

    restored = restore_packed_stop_observation(
        standard, bytes(data), elf, objdump, tool, raw_body, error)
    assert f'{address + 3:x}: 1df0 retw.n' in restored
    controls = 1
    try:
        raw_body(decoded, address, code, allow_alignment=True)
    except error:
        controls += 1
    else:
        raise AssertionError('allow_alignment accepted zero alignment after retw.n')
    try:
        restore_packed_stop_observation(
            standard, bytes(data), elf, objdump,
            lambda args: nm_text.replace(f' {nm_type} ', ' t ') if 'nm' in args[0] else decoded,
            raw_body, error)
    except error:
        controls += 1
    else:
        raise AssertionError('accepted wrong nm binding type')
    return controls


def self_test(budgets, sources, error):
    validate_sources(budgets, sources, error)
    if 'main/http_handlers.hpp' not in sources:
        raise AssertionError('existing-header caller controls need the real loaded HTTP header')
    count = 0
    encoded_budget = json.dumps(budgets)
    def reject(changed_budget=budgets, changed_source=sources):
        nonlocal count
        try:
            validate_sources(changed_budget, changed_source, error)
        except (error, ValueError) as exc:
            if 'stop observation' not in str(exc):
                raise
            count += 1
        else:
            raise AssertionError('accepted stop observation source/path regression')
    for key in SYMBOLS:
        reject({**budgets, 'symbols': {k: v for k, v in budgets['symbols'].items() if k != key}})
        if key.startswith('dhw_trace_') or key in ('dhw_loss_step', 'checkup_cycling_anchor'):
            for field in ('pattern', 'max_bytes'):
                altered_sym = dict(budgets['symbols'][key])
                altered_sym[field] += '|unreviewed' if field == 'pattern' else 16
                reject({**budgets, 'symbols': {**budgets['symbols'], key: altered_sym}})
    for name, (owner, _) in PATHS.items():
        for field in ('symbols', 'base_bytes', 'max_bytes', 'multipliers', 'owner'):
            if field == 'owner':
                altered_task = {**budgets['tasks'][owner],
                                'paths': [p for p in budgets['tasks'][owner]['paths'] if p != name]}
                reject({**budgets, 'tasks': {**budgets['tasks'], owner: altered_task}})
                continue
            rule = dict(budgets['paths'][name])
            if field == 'symbols': rule[field] = rule[field][:-1]
            elif field == 'multipliers': rule[field] = {rule['symbols'][0]: 2}
            else: rule[field] += 16
            reject({**budgets, 'paths': {**budgets['paths'], name: rule}})
        if '_dhw_trace_' in name:
            reject({**budgets, 'paths': {k: v for k, v in budgets['paths'].items() if k != name}})
    reject({**budgets, 'paths': {**budgets['paths'], 'poll_dhw_trace_unreviewed': {
        'symbols': ['poll_task'], 'multipliers': {}, 'base_bytes': 1536, 'max_bytes': 7168}}})
    for path in HEADERS:
        altered = dict(sources)
        altered[path] += '\ninline void unreviewed_stack() { alloca(external_bytes); }\n'
        reject(changed_source=altered)
    mutations = [
        ('main/new_task.cpp', '', 'void new_caller() { stop_observation_record(0, false, {}); }'),
        ('main/history.cpp', 'stop_observation_flash_service(flash_read_stop_observation);',
         'stop_observation_flash_service(other_reader);'),
        ('main/history.cpp', 'stop_observation_flash_next(flash_read_stop_observation, bucket, payload)',
         'stop_observation_flash_next(other_reader, bucket, payload)'),
        ('main/history.cpp', 'logic::OBSERVATION_PAYLOAD_BYTES)', 'sizeof(record.payload))'),
        ('main/stop_observation_store.cpp', 's_enabled         = false;', 's_enabled = true;'),
        ('main/stop_observation_store.cpp',
         '!lk || stop_observation_suppressed() || !s_enabled || !s_confirmed || s_sealed', '!lk || s_sealed'),
        ('main/checkup.cpp', 'logic::stop_context_collect(s_stop_inputs, v, n, rps_known, rps_running)',
         'logic::stop_context_collect(s_stop_inputs, other_rows, n, rps_known, rps_running)'),
        ('main/checkup.cpp', 'if (event.valid)', 'if (false)'),
        ('main/recovery_button.cpp', '? history_flash_forget() : false', '? true : false'),
        ('main/history.cpp', 'stop_observation_forget();', ''),
        ('main/history.cpp', 's_flash_forget_ready.load(std::memory_order_acquire)',
         's_flash_forget_ready.load(std::memory_order_relaxed)'),
        ('main/history.cpp', 's_flash_forget_ready.store(true, std::memory_order_release);',
         's_flash_forget_ready.store(true, std::memory_order_relaxed);'),
        ('main/history.cpp', 's_flash_scan_ok = flash_journal_scan();',
         's_flash_scan_ok = true;'),
        ('main/new_alias.cpp', '', 'void fake() __attribute__((alias("_Z_stop_observation_record")));'),
        ('main/new_alias.cpp', '', 'void escape() { auto fn = &stop_observation_record; }'),
        ('main/new_alias.cpp', '', 'void escape() { auto p = &s_flash_payload; }'),
        ('main/http_handlers.hpp', '',
         'inline void new_header_caller() { stop_observation_record(0, false, {}); }'),
        ('main/logic/new_callback.hpp', '',
         'inline auto new_header_callback = &flash_read_stop_observation;'),
        ('main/http_handlers.hpp', '',
         'inline void new_header_alias() { auto fn = &stop_observation_record; }'),
        ('main/http_handlers.hpp', '',
         'inline bool new_sequence_caller(uint64_t& next) { return daik::logic::history_journal_reserve_sequence(next, next); }'),
        ('main/http_handlers.hpp', '',
         'inline auto new_sequence_callback = &daik::logic::history_journal_reserve_sequence;'),
        ('main/history.cpp',
         'logic::history_journal_reserve_sequence(s_flash_next_sequence, r.header.sequence)', 'true'),
        ('main/history.cpp',
         'if (!logic::history_journal_reserve_sequence(s_flash_next_sequence, r.header.sequence)) {\n'
         '        s_flash_seq_rejected = true;\n'
         '        return ESP_ERR_INVALID_ARG;\n    }\n    esp_err_t e = flash_prepare_next_slot(slot);',
         'esp_err_t e = flash_prepare_next_slot(slot);\n'
         '    if (!logic::history_journal_reserve_sequence(s_flash_next_sequence, r.header.sequence))\n'
         '        return ESP_ERR_INVALID_ARG;'),
        ('main/logic/history_persist.hpp', 'next = next == UINT64_MAX ? 0 : next + 1;', 'next++;'),
        ('main/stop_observation_store.cpp', 'observation_index_fence_sequence(s_index, identity)', '0'),
        ('main/stop_observation_store.cpp', 'observation_index_fence_sequence(s_index, payload.identity)', '0'),
        ('main/stop_observation_store.cpp', 's_index.clipped_until_bucket == INT64_MAX', 'false'),
        ('main/stop_observation_store.cpp', 'stop_observation_flash_index_incomplete();', ''),
        ('main/logic/observation_hourly.hpp', 'if (sequence > (fence ? e.words[2] : e.sequence()))',
         'if (true)'),
        ('main/logic/observation_hourly.hpp', 'e.words[0] != a || e.words[1] != b', 'e.words[0] != a'),
        ('main/logic/stop_context_input.hpp', 'row->value.size() != 1', 'row->value.size() < 1'),
        ('main/logic/stop_context_input.hpp', 'end != text + row->value.size()', 'false'),
        ('main/logic/stop_context_input.hpp', 'end != text + row->value.size()',
         'end != text + std::strlen(text)'),
        ('main/stop_observation_store.cpp', 's_forgotten.store(true, std::memory_order_release);', ''),
        ('main/stop_observation_store.cpp', 'void stop_observation_start(bool enabled, uint32_t consent_generation) {',
         'void stop_observation_start(bool enabled, uint32_t consent_generation) {'
         's_forgotten.store(false, std::memory_order_release);'),
        ('main/stop_observation_store.cpp', '    SemGuard lk(mutex);',
         '    s_mutex.store(mutex, std::memory_order_release);\n    SemGuard lk(mutex);'),
        ('main/stop_observation_store.cpp', 's_forgotten.load(std::memory_order_acquire)',
         's_forgotten.load(std::memory_order_relaxed)'),
        ('main/stop_observation_store.cpp',
         'SemGuard lk(s_mutex.load(std::memory_order_acquire), 0);',
         'SemGuard lk(s_mutex.load(std::memory_order_acquire));'),
        ('main/stop_observation_store.cpp', 'r.restore_pending = false;', 'r.restore_pending = true;'),
        ('main/stop_observation_store.hpp', 'bool stop_observation_suppressed();', ''),
        ('main/checkup.cpp', 'kEmptyStopContext{};', 'kEmptyStopContext{1};'),
        ('main/checkup.cpp', 'kEmptyStopReport{};', 'kEmptyStopReport{1};'),
        ('main/checkup.cpp', 'if (!stop_context_suppressed_locked()', 'if (true'),
        ('main/checkup.cpp', 'if (stop_context_suppressed_locked()) return;', ''),
        ('main/checkup.cpp', 'r.observation.restore_pending = !stop_observation_suppressed();',
         'r.observation.restore_pending = true;'),
        ('main/new_task.cpp', '', 'void new_caller() { (void)stop_observation_suppressed(); }'),
    ]
    mutations.extend([
        ('main/checkup.cpp', 'static __attribute__((noinline)) void copy_dhw_trace_locked',
         'static void copy_dhw_trace_locked'),
        ('main/checkup.cpp', 'dhw_trace{};', 'dhw_trace[2]{};'),
        ('main/logic/checkup.hpp', '[[gnu::always_inline]] inline void dhw_loss_step_impl',
         'inline void dhw_loss_step_impl'),
        ('main/logic/checkup.hpp', '[[gnu::noinline]] inline void dhw_loss_step(',
         'inline void dhw_loss_step('),
        ('main/logic/checkup.hpp', '[[gnu::noinline]] inline void dhw_loss_step_traced(',
         'inline void dhw_loss_step_traced('),
        ('main/logic/checkup.hpp', 'struct CheckupReport : CheckupCyclingEvidence {',
         'struct CheckupReport : CheckupCyclingEvidence { logic::DhwLossTimeline detail;'),
        ('main/logic/checkup.hpp', 'struct CheckupReport : CheckupCyclingEvidence {',
         'struct CheckupReport : CheckupCyclingEvidence { logic::DhwLossTrace detail;'),
        ('main/logic/dhw_loss_trace.hpp', 'DHW_LOSS_TRACE_CAPACITY = 24;',
         'DHW_LOSS_TRACE_CAPACITY = 48;'),
        ('main/new_dhw_callback.hpp', '',
         'inline auto unreviewed_true = &daik::logic::dhw_loss_step_impl<true>;'),
        ('main/new_dhw_callback.cpp', '',
         'inline auto unreviewed_false = &daik::logic::dhw_loss_step_impl<false>;'),
    ])
    for name in ('checkup_report', 'copy_dhw_trace_locked', 'dhw_loss_step_traced',
                 'dhw_loss_step_impl', 'dhw_loss_step', 'apply_dhw_reset_locked'):
        for path in ('main/new_dhw_callback.cpp', 'main/logic/new_dhw_callback.hpp',
                     'main/http_handlers.hpp'):
            mutations.append((path, '', 'inline auto unreviewed_dhw_callback = &' + name + ';'))
    mutations.extend(('main/stop_observation_store.cpp', before, after)
                     for before, after in INDEX_FENCE_MUTATIONS)
    for path, before, after in mutations:
        altered = dict(sources)
        if before:
            if before not in altered[path]:
                raise AssertionError('missing stop observation mutation anchor ' + before)
            altered[path] = altered[path].replace(before, after, 1)
        else:
            altered[path] = altered.get(path, '') + '\n' + after
        reject(changed_source=altered)
    dhw_mutations = [
        ('main/checkup.cpp', 'checkup_report', 'if (dhw_trace) dhw_trace->clear();', ''),
        ('main/checkup.cpp', 'checkup_report',
         'copy_dhw_trace_locked(slot, dhw_trace, now_us, source_fresh);', ''),
        ('main/checkup.cpp', 'checkup_report',
         'const bool dhw_reset_pending = slot.dhw_reset_requested.load();',
         'const bool dhw_reset_pending = false;'),
        ('main/checkup.cpp', 'checkup_report',
         'if (dhw_reset_pending && dhw_trace) dhw_trace->clear();', ''),
        ('main/checkup.cpp', 'checkup_report',
         'dhw_reset_pending ? logic::DhwLossWindow{}', 'false ? logic::DhwLossWindow{}'),
        ('main/checkup.cpp', 'checkup_report',
         '!dhw_reset_pending &&', 'true &&'),
        ('main/checkup.cpp', 'checkup_report',
         'if (source_fresh && !dhw_reset_pending)', 'if (source_fresh)'),
        ('main/checkup.cpp', 'checkup_report',
         'logic::checkup_apply_freshness(report, source_fresh, source_age_s, span_s);',
         'logic::checkup_apply_freshness(report, source_fresh, source_age_s, span_s); time_now(unix_s, ms);'),
        ('main/checkup.cpp', 'checkup_report',
         'if (dhw_trace) dhw_trace->clear();', 'logic::DhwLossTimeline temporary{};'),
        ('main/checkup.cpp', 'copy_dhw_trace_locked', 'slot.source_confirmed', 'true'),
        ('main/checkup.cpp', 'copy_dhw_trace_locked',
         '!slot.dhw_reset_requested.load()', 'true'),
        ('main/checkup.cpp', 'copy_dhw_trace_locked',
         '!slot.dhw_trace_forgotten.load(std::memory_order_acquire)', 'true'),
        ('main/checkup.cpp', 'copy_dhw_trace_locked',
         'slot.cov.valve && slot.cov.pump && slot.cov.bsh', 'true'),
        ('main/checkup.cpp', 'copy_dhw_trace_locked',
         'dhw_trace->live && source_fresh', 'dhw_trace->live'),
        ('main/checkup.cpp', 'dhw_trace_wall_s', 'time_now(unix_s, ms);', ''),
        ('main/checkup.cpp', 'dhw_trace_wall_s', '= esp_timer_get_time()', '= uptime_s'),
        ('main/checkup.cpp', 'dhw_trace_wall_s',
         'before_us, esp_timer_get_time()', 'before_us, before_us'),
        ('main/checkup.cpp', 'dhw_trace_wall_s', 'logic::dhw_loss_wall_anchor_s(', 'other_anchor('),
        ('main/checkup.cpp', 'dhw_trace_wall_locked', 'slot.dhw_trace.discard_restored();', ''),
        ('main/checkup.cpp', 'dhw_trace_wall_locked', 'arm_dhw_trace_barrier_locked(slot);', ''),
        ('main/checkup.cpp', 'checkup_dhw_trace_checkpoint',
         'slot.dhw_trace_clock_anchor_s = unix_s - uptime_s;', '(void)unix_s;'),
        ('main/history.cpp', 'history_restore_dhw_flash',
         '*new (s_flash_sector + sizeof(r)) logic::DhwLossTracePage', 'unreviewed_page'),
        ('main/history.cpp', 'history_restore_dhw_flash',
         '!checkup_dhw_trace_restore_ready(source)', 'false'),
        ('main/history.cpp', 'history_restore_dhw_flash',
         'esp_timer_get_time() < ds.restore_retry_us', 'false'),
        ('main/history.cpp', 'history_restore_dhw_flash',
         'if (!ds.restore_done) ds.restore_retry_us = esp_timer_get_time() + retry_us;', ''),
        ('main/checkup.cpp', 'checkup_dhw_trace_restore_ready',
         'Lock lk(s_mtx, 0);', 'Lock lk(s_mtx);'),
        ('main/history.cpp', 'history_flash_forget', 'checkup_dhw_trace_forget();', ''),
        ('main/checkup.cpp', 'copy_dhw_trace_locked',
         'if (dhw_trace && slot.dhw_trace_forgotten.load(std::memory_order_acquire))', 'if (dhw_trace)'),
        ('main/hp_modbus.cpp', 'mb_task',
         'mb_record_poll_gap(cycle_target_generation, cycle_consent_epoch);', ''),
        ('main/checkup.cpp', 'commit_and_fold_locked',
         'slot.dhw_trace_forgotten.load(std::memory_order_acquire)', 'false'),
        ('main/logic/checkup.hpp', 'dhw_loss_step_impl', 'if (!st.segment_carried_s)', 'if (true)'),
        ('main/logic/checkup.hpp', 'dhw_loss_step_impl', 'st.segment_draw_like, circ);', 'false, circ);'),
        ('main/logic/checkup.hpp', 'dhw_loss_step_impl', 's.r5t_ok', 'true'),
        ('main/logic/checkup.hpp', 'dhw_loss_step_impl', 'if constexpr (Timed)', 'if (trace)'),
        ('main/logic/checkup.hpp', 'dhw_loss_step', '<false>', '<true>'),
        ('main/logic/checkup.hpp', 'dhw_loss_step_traced', '<true>', '<false>'),
        ('main/logic/checkup.hpp', 'dhw_loss_step_traced',
         'dhw_loss_step(st, b, s, now_us);', ''),
    ]
    for path, name, before, after in dhw_mutations:
        original = body(sources[path], name, error)
        if before not in original:
            raise AssertionError('missing DHW detail mutation anchor ' + name + ':' + before)
        altered = dict(sources)
        altered[path] = sources[path].replace(original, original.replace(before, after, 1), 1)
        reject(changed_source=altered)
    # Each new full body lease rejects a same-frame unmeasured allocation/branch, not just the
    # convenient semantic anchors above. Existing leases and their mutation controls stay intact.
    for path, names in (
        ('main/hp_modbus.cpp', ('mb_record_poll_gap',)),
        ('main/history.cpp', ('flash_insert_ranked_slot',)),
        ('main/checkup.cpp', ('copy_dhw_trace_locked', 'commit_and_fold_locked', 'apply_dhw_reset_locked',
                              'persist_wipe', 'slot_start', 'slot_set_diagnostics')),
        ('main/logic/checkup.hpp', ('dhw_loss_step_impl', 'dhw_loss_step_traced',
                                    'dhw_loss_step', 'checkup_cycling_end_unix_s')),
        ('main/sntp_time.cpp', ('time_now',)),
    ):
        for name in names:
            original = body(sources[path], name, error)
            altered = dict(sources)
            altered[path] = sources[path].replace(original, ' unreviewed_allocation(); ' + original, 1)
            reject(changed_source=altered)
    for name in ('daik::(anonymous namespace)::flash_append_record_at(x)',
                 '_ZN4daik12_GLOBAL__N_1L22flash_append_record_atEclone$constprop$0'):
        try:
            validate_inlining('100 <' + name + '>:\n100: 004136 entry a1, 32\n', error)
        except error:
            count += 1
        else:
            raise AssertionError('accepted newly outlined append_at')
    for name in [
            candidate for helper in INLINED_INDEX_HELPERS + INLINED_SUPPRESSION_HELPERS + INLINED_APPEND_HELPERS
            for candidate in ('daik::logic::' + helper + '(x)', '_Z' + str(len(helper)) + helper + 'Eclone')
    ] + [
            'daik::logic::ObservationIndexEntry::' + method + '() const'
            for method in ('bucket', 'sequence', 'slot')
    ] + [
            '_ZNK4daik5logic21ObservationIndexEntry' + str(len(method)) + method + 'Ev'
            for method in ('bucket', 'sequence', 'slot')
    ] + ['daik::logic::observation_index_set(x) [clone .isra.9]',
         '_ZN4daik5logic21observation_index_setEclone$constprop$99']:
        try:
            validate_inlining('100 <' + name + '>:\n100: 004136 entry a1, 32\n', error)
        except error:
            count += 1
        else:
            raise AssertionError('accepted unmeasured outlined journal/index/scan helper ' + name)
    dhw_outlines = [
        'daik::logic::DhwLossTrace::observe(long long, bool)',
        'daik::logic::DhwLossTrace::record(long long, long long, int, unsigned long, bool, bool, daik::logic::DhwCircState)',
        'daik::logic::DhwLossTrace::snapshot(daik::logic::DhwLossTimeline&, long long, unsigned long)',
        'daik::logic::DhwLossTimeline::clear()',
        '_ZN4daik5logic12DhwLossTrace7observeExb',
        '_ZN4daik5logic15DhwLossTimeline5clearEv',
        'daik::logic::DhwLossTrace::expire(unsigned long) [clone .constprop.99]',
        '_ZN4daik5logic12DhwLossTrace5resetEv$constprop$99',
        'void daik::logic::dhw_loss_step_impl<true>(unreviewed)',
        'void daik::logic::dhw_loss_step_impl<false>(unreviewed)',
        'void daik::logic::dhw_loss_step_impl<true>(unreviewed) [clone .constprop.99]',
        '_ZN4daik5logic18dhw_loss_step_implILb1EEEvEclone',
        '_ZN4daik5logic18dhw_loss_step_implILb0EEEvEclone$isra$99',
    ]
    for helper in DHW_TRACE_HELPERS + ('dhw_loss_trace_record', 'dhw_loss_trace_observe'):
        dhw_outlines.extend(('daik::logic::' + helper + '(unreviewed)',
                             '_ZN4daik5logic' + str(len(helper)) + helper + 'Eclone$isra$99'))
    for key, rule in SYMBOLS.items():
        if key.startswith('dhw_trace_') or key in ('dhw_loss_step', 'checkup_cycling_anchor'):
            exact = re.sub(r'\\(.)', r'\1', rule['pattern'][1:-1])
            validate_inlining('100 <' + exact + '>:\n100: 004136 entry a1, 32\n', error)
            if key != 'dhw_trace_monotonic':
                dhw_outlines.append(exact + ' [clone .constprop.99]')
    for name in dhw_outlines:
        try:
            validate_inlining('100 <' + name + '>:\n100: 004136 entry a1, 32\n', error)
        except error:
            count += 1
        else:
            raise AssertionError('accepted unmeasured DHW detail outline/clone ' + name)
    for instruction in ('call8 200 <hidden_allocation>', 'callx8 a8', 'j 200 <hidden_lock>'):
        try:
            validate_inlining('100 <daik::stop_observation_suppressed()>:\n'
                              '100: 004136 entry a1, 32\n103: 000000 ' + instruction + '\n', error)
        except error:
            count += 1
        else:
            raise AssertionError('accepted suppression load with a hidden call/tail-call')
    for name in ('daik::stop_observation_suppressed() [clone .constprop.1]',
                 'daik::(anonymous namespace)::stop_context_suppressed_locked() [clone .isra.1]'):
        try:
            validate_inlining('100 <' + name + '>:\n100: 004136 entry a1, 32\n', error)
        except error:
            count += 1
        else:
            raise AssertionError('accepted unmeasured suppression helper clone')
    return count
