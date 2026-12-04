// Contract test for the rolling plant-diagnostics card. Executes the production checkup renderer
// from the assembled production UI in a DOM-free VM so wording and null/evidence handling cannot drift into a
// whole-plant health claim while the C++ report remains technically conservative.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { readAppFragments, readUiLocale } from "../tools/ui/read_app_source.mjs";
import { cyclingPollStopped, withChromiumAppearanceSlot, withCyclingCleanup } from "./test_browser_cycling.mjs";

const i18nBase = readAppFragments(["i18n.js"]);
const shippedLocales = JSON.parse(i18nBase.match(/const UI_LANGS = Object.freeze\((\[[^\n]+\])\)/)[1]);
const i18nSource = i18nBase + shippedLocales.filter(l => l !== "en").map(readUiLocale).join("\n");
const dashboardSource = readAppFragments(["dashboard.js"]);
const explanationSource = readAppFragments(["descriptions.js", "history.js", "schematic.js"]);
const style = fs.readFileSync(new URL("../main/www/style.css", import.meta.url), "utf8");
const statusSource = fs.readFileSync(new URL("../main/http_status.cpp", import.meta.url), "utf8");
const checkupSource = fs.readFileSync(new URL("../main/checkup.cpp", import.meta.url), "utf8");
const pollSource = fs.readFileSync(new URL("../main/hp_poll.cpp", import.meta.url), "utf8");
const modbusPollSource = fs.readFileSync(new URL("../main/hp_modbus.cpp", import.meta.url), "utf8");
const configSource = fs.readFileSync(new URL("../main/http_config.cpp", import.meta.url), "utf8");
const hydronicSource = fs.readFileSync(new URL("../main/logic/hydronic_payload.hpp", import.meta.url), "utf8");

// The executable card navigation test covers diagnosis opt-in and its order before Model.
// GROUP_ORDER, independent of match precedence, determines the order of the live-value groups.
assert.match(dashboardSource, /const GROUP_ORDER = \["Operation"/s,
             "Operation must remain the first live-value group");
assert.doesNotMatch(dashboardSource, /checkup \+ service \+|refrigerantServiceCardHtml/,
                    "refrigerant service must not return as a separate dashboard card");
assert.match(dashboardSource,
             /return hp\.connected \? vcard\(t\("card\.model"\), model, "model"\) : "";/,
             "the Model card must follow plant diagnostics and precede Operation without reviving the removed outdoor card");
// Pin the existing /status.health surface plus its additive evidence fields at the actual serializer.
// The UI payloads below are synthetic by design; without this half, a C++ key drift could leave every
// renderer test green while the board sends a different contract.
const normalizedStatusSource = statusSource.replaceAll("\\\"", "\"");
for (const key of [
  "health", "covered_s", "checks",
  "span_s", "source_age_s", "source_fresh", "reason",
  "persist",
  "full_span", "available", "assessable", "evaluated", "evidence", "observed_s", "required_s",
  "starts", "mean_run_s", "count", "paired_count", "share_pct", "defrost_s", "run_s",
  "space_runs", "space_mean_run_s", "dhw_runs", "dhw_mean_run_s", "cooling_runs",
  "censored_runs", "censored_transition_runs", "censored_handover_runs",
  "censored_unreadable_runs", "censored_restart_runs", "censored_start_runs",
  "classified_runtime_s", "censored_runtime_s", "runtime_saturated", "split", "hours",
  "hours_epoch", "bucket", "end_unix_s", "elapsed_s", "space_s", "dhw_s",
  "outdoor_source", "outdoor_min_c", "outdoor_mean_c", "outdoor_samples",
  "min_bar", "current_bar", "min_unix_s", "confirmed_low", "confirmed_critical", "min_l_min",
  "buh_min", "bsh_min", "buh_s", "bsh_s", "buh_observed_s", "bsh_observed_s", "active", "seen", "counters",
  "latest", "base_code", "subcode", "ongoing", "stop_unknown", "start_unix_s", "secondary_code",
  "secondary_state", "timeline", "unix_s", "window_end_s", "observed_end_s", "boot_s", "live",
  "run_contexts", "flow_reference_fixed", "flow_typical_l_min",
  "segments",
  "max_k_h", "windows", "high_windows", "high_with_pump", "high_pump_off",
  "draw_windows", "pump_windows", "quiet_high_windows",
  "circulation_on_s", "circulation_known_s", "candidate_s", "settle_remaining_s",
  "aborts", "best_aborted_s", "blocked", "abort_reasons",
  "heating_minimum", "minimum_windows", "hour_masks", "locations_missing", "secondary_supply", "delta_k", "zone_context",
]) {
  assert.match(normalizedStatusSource, new RegExp(`"${key}"`),
               `missing /status.health key ${key}`);
}
assert.doesNotMatch(normalizedStatusSource, /"status":/,
                    "removed /status.health.status must not be serialized");
assert.match(statusSource,
             /case logic::CheckupCheck::Flow:\s*tenths\("min_l_min", ck\.a\);\s*append_hydronic_status\(j, diag_effective, c\.diagnostics_enabled, redact\);/,
             "flow check serializer must retain min_l_min and delegate hydronic details");
assert.match(normalizedStatusSource,
             /"heating_minimum":.*?;\s*if \(!enabled\)\s*\{\s*j \+= "null";/,
             "the selected heating minimum respects diagnostics consent");
assert.match(statusSource,
             /append_heating_windows\(j, use_modbus \? modbus\.windows : obs\.minimum_windows,\s*redact \|\| !observed\);/,
             "the selected minimum only locates recorded evidence from its own source in unredacted status");
assert.match(statusSource,
             /append_heating_windows\(j, windows,\s*redact \|\| !observation\.confirmed \|\| !observation\.dated \|\|\s*!observation\.totals\.samples\);/,
             "legacy flow windows require confirmed and dated measurements in unredacted status");
assert.match(statusSource,
             /if\s*\(diag_effective == DiagnosticsSource::Modbus\)\s*\{\s*report\s*=\s*\{\};\s*report\.observation\.partial\s*=\s*false;\s*report\.observation\.restore_pending\s*=\s*false;[\s\S]*?report\.reason\s*=\s*logic::HydronicReason::None;\s*\}/,
             "Modbus diagnostics mode keeps the legacy hydronic observation empty with reason_code 0");
for (const key of [
  "confirmed", "current", "dated", "coverage_partial", "restore_pending", "persistence_pending",
  "dropped", "observed_hours", "method", "window_s", "settling_s", "max_gap_s", "reason_code",
  "reason", "scope", "weighting", "settling_remaining_s", "source_generation", "schema_fp",
  "current_limitations_mask", "population_limitations_mask", "population_saturated",
  "observed_s", "candidate_s", "qualified_s", "samples", "command_samples",
  "first_evidence_unix_s", "last_evidence_unix_s", "first_accepted_unix_s", "last_accepted_unix_s",
  "target_delta_k", "target_supported",
  "stable_window_s", "max_drift_k", "min_flow_l_min", "r1_r4", "r2_r1", "supported", "windows", "delta_k",
]) {
  assert.match(hydronicSource,
               new RegExp(`(?:w\\.(?:flag|u64|sec|ts|key)|pw\\.(?:flag|u64|sec|range)|emit_pair|\\{)\\s*\\(?\\s*"${key}"`),
               `missing hydronic serializer key ${key}`);
}
assert.match(hydronicSource,
             /const bool\s+known\s*=\s*confirmed\s*&&\s*observation\.dated\s*&&\s*totals\.first_evidence_unix_us\s*>=\s*0;/,
             "hydronic JSON ranges and dates must stay gated on confirmed dated history");
assert.match(hydronicSource,
             /w\.range\("spread_k",\s*"spread",\s*"k",\s*totals\.spread,\s*totals\.samples,\s*known\)/);
assert.match(hydronicSource,
             /w\.range\("flow_l_min",\s*"flow",\s*"l_min",\s*totals\.flow,\s*totals\.samples,\s*known\)/);
assert.match(hydronicSource,
             /w\.range\("pump_command_pct",\s*"pump_command",\s*"pct",\s*totals\.command,\s*totals\.command_samples,\s*known\)/);
assert.match(statusSource, /if\s*\(v\s*<\s*0\)\s*\{\s*j\s*\+=\s*"null";\s*return;\s*\}/,
             "unestablished check numbers must serialize as null");
assert.match(style, /\.vrow-val\s*\{[^}]*color:\s*var\(--muted\)/s,
             "neutral value rows across all cards must use muted ink");
assert.match(style, /\.vrow-val\.dim\s*\{[^}]*color:\s*var\(--muted\)/s,
             "CHECKING/observation-only rows need a distinct neutral visual state");
assert.match(style, /\.vrow-val\.ok\s*\{[^}]*color:\s*var\(--ok\)/s,
             "ok value rows must keep semantic green ink");
assert.match(style, /\.vrow-val\.warn\s*\{[^}]*color:\s*var\(--warn\)/s,
             "warn value rows must keep semantic amber ink");
assert.match(style, /\.vrow-val\.err\s*\{[^}]*color:\s*var\(--err\)/s,
             "error value rows must keep semantic red ink");
assert.match(style, /\.vrow-val\.src-val-mb,\s*\.src-val-mb\s*\{[^}]*color:\s*var\(--src-mb\)/s,
             "Modbus value rows must keep petrol provenance ink");
assert.match(style, /\.conn-val\s*\{[^}]*color:\s*var\(--muted\)/s,
             "neutral connection rows must use muted ink");
assert.match(style, /\.conn-val\.dim\s*\{[^}]*color:\s*var\(--muted\)/s,
             "dimmed connection rows must use muted ink");
assert.match(style, /\.conn-val\.ok\s*\{[^}]*color:\s*var\(--ok\)/s,
             "ok connection rows must keep semantic green ink");
assert.match(style, /\.conn-val\.warn\s*\{[^}]*color:\s*var\(--warn\)/s,
             "warn connection rows must keep semantic amber ink");
assert.match(style, /\.conn-val\.err\s*\{[^}]*color:\s*var\(--err\)/s,
             "error connection rows must keep semantic red ink");
assert.match(style, /\.settings-split-action\s*\{[^}]*color:\s*var\(--muted\)/s,
             "neutral split Settings action values must use muted ink");
assert.match(style, /\.inspect-row span:last-child\s*\{[^}]*color:\s*var\(--muted\)/s,
             "neutral schematic inspector row values must use muted ink");
assert.match(style, /\.inspect-row\.mb-row span\s*\{[^}]*color:\s*var\(--src-mb\)/s,
             "Modbus inspector rows must keep petrol provenance ink");
assert.match(style, /\.checkup-diagnosis-result\s*\{[^}]*color:\s*var\(--muted\)/s,
             "neutral diagnosis panel result rows must use muted ink");
assert.match(style, /\.checkup-defrost-row span:last-child\s*\{[^}]*color:\s*var\(--muted\)/s,
             "neutral defrost measurement rows must use muted ink");
assert.match(style, /\.wf-fact-v\s*\{[^}]*color:\s*var\(--muted\)/s,
             "expanded working-figure fact values must use muted ink");
assert.match(style, /\.vname\s*\{[^}]*color:\s*var\(--fg\)/s,
             "model heading must remain foreground ink");
assert.match(style, /\.inspect-now\s*\{[^}]*color:\s*var\(--fg\)/s,
             "schematic inspector headline reading must remain foreground ink");
assert.match(style, /\.wf-kpi-val\s*\{[^}]*color:\s*var\(--fg\)/s,
             "working-figure KPI values must remain foreground ink");
assert.match(style, /\.mb-tag\s*\{[^}]*opacity:\s*\.5;/s,
             "Modbus source badge must stay visually subordinate to the reading");
assert.match(checkupSource, /if \(apply_reset_locked\(s_x10a\)\) return;/,
             "X10A record must discard the sample that consumes an identity reset");
assert.match(checkupSource, /if \(apply_reset_locked\(s_modbus\)\) return;/,
             "Modbus record must discard the sample that consumes an identity reset");
assert.match(checkupSource, /if \(slot\.reset_requested\.load\(\)\) return logic::CheckupReport\{\};/,
             "report must stay empty without consuming a pending identity reset");
assert.ok(pollSource.indexOf("checkup_reset_on_detect(") < pollSource.indexOf("config_commit_detected_model("),
          "automatic detection must request reset before publishing the resolved profile");
assert.ok(pollSource.indexOf("history_reset_on_detect(") < pollSource.indexOf("config_commit_detected_model("),
          "automatic detection must reset trend identity before publishing the resolved profile");
assert.match(pollSource,
             /Lock lk\(s_mtx\);[\s\S]*?s_target_generation\.load[\s\S]*?config_commit_detected_link\([\s\S]*?checkup_reset_on_detect\([\s\S]*?dwell_reset_on_detect\([\s\S]*?history_reset_on_detect\([\s\S]*?config_commit_detected_model\(/m,
             "detection config and observer resets must share the reconfigure generation barrier");
// THREE X10A-backed observations now share one identity: the checkup's 24-hour window, the trend
// rings and the per-row state ages (logic/state_dwell.hpp). All three are addressed by coordinates
// whose MEANING depends on the resolved unit, so a link or profile change must retire all of them
// together — one left behind would go on describing the previous physical identity under the new
// one's name.
assert.match(configSource,
             /set_hp_apply_x10a\(c, x10a, reset_checkup\)[\s\S]*?if \(reset_checkup\) \{\s*hp_poll_reconfigure\(\);\s*checkup_reset\(\);\s*dwell_reset\(\);\s*history_reset\(\);/m,
             "/set_hp must route the pure identity predicate into all three X10A reset requests");
assert.match(configSource,
             /static esp_err_t do_detect[\s\S]*?hp_poll_reconfigure\(\);\s*checkup_reset\(\);\s*dwell_reset\(\);\s*history_reset\(\);/m,
             "explicit /detect must invalidate old cycles before arming all three X10A resets");
assert.match(configSource,
             /homehub_history_identity_changed\([\s\S]*?const uint32_t modbus_target_fp[\s\S]*?const bool modbus_enabled[\s\S]*?config_save\([\s\S]*?if \(reset_mb_history\) \{\s*checkup_modbus_reset\(\);\s*history_modbus_reset\(modbus_target_fp\);[\s\S]*?mb_reconfigure\(modbus_enabled\);[\s\S]*?mqtt_request_modbus_cleanup\(\);\s*\}/m,
             "/set_hp must reset HomeHub history/checkup and reconfigure only when host, port or unit identity changes");
assert.match(modbusPollSource,
             /if \(s_have_req && \(target != s_req_host \|\| c\.mb_port != s_req_port \|\| c\.mb_unit_id != s_unit\)\) \{\s*history_modbus_reset\(logic::history_homehub_target_fingerprint\([\s\S]*?\);\s*checkup_modbus_reset\(\);\s*\}/m,
             "the Modbus task must close the race where an old cycle consumes the HTTP reset");

const context = {
  S: {
    status: null, descOpen: new Set(), faultCodes: new Set(), faultSnapKeys: null, faultHoverIdx: null,
    hist: new Map(), histOrder: [], histPin: new Map(), hiddenSeries: new Set(),
    cyclingSelection: null, cyclingExpandedRun: null, trendPointer: null, scrub: null, clickHold: false,
  },
  document: { getElementById: () => null },
  setTimeout, clearTimeout,
  renderCards: () => {}, renderInspect: () => {}, renderSettings: () => {},
  fetch: () => { throw new Error("unexpected fetch in checkup test"); },
  modbusFlowScaleUnverified: () => false,
  localStorage: { getItem: () => "en", setItem: () => {} },
  navigator: { language: "en" },
};
const sandbox = vm.createContext(context);
vm.runInContext(
  `${i18nSource}${dashboardSource}${explanationSource}
   this.__checkup = {
     value: checkupValue,
     metric: checkupMetricValue,
     status: checkupStatusText,
     detail: checkupDetailHtml,
     heaterReport: checkupHeaterReport,
     heaterBrief: checkupHeaterBriefHtml,
     limitDeficit: checkupLimitDeficitHtml,
     flowReport: checkupFlowReport,
     flowBrief: checkupFlowBriefHtml,
     dhwReport: checkupDhwReport,
     dhwBrief: checkupDhwBriefHtml,
     dhwExplain: checkupDhwCoolingExplanation,
     burstReport: (c, health, allowCache = false) => checkupCyclingReport(c, health, allowCache),
     hourSummary: cyclingHourSummary,
     hourHeader: cyclingHourHeaderText,
     hourDetails: cyclingHourDetailHtml,
     rangeSlot: cyclingRangeSlot,
     hourIndex: cyclingHourIndex,
     setRangeOverlay: setCyclingRangeOverlay,
     drag: cyclingDrag,
     selectHour: selectCyclingHour,
     stepHour: stepCyclingHour,
     clearSelection: clearCyclingSelection,
     chartChrome: cyclingChartChrome,
     scrubEnd,
     state: S,
     setRenderCards: (fn) => { renderCards = fn; renderInspect = () => {}; renderSettings = () => {}; },
     selectionGroups: cyclingSelectionGroups,
     visibleBursts: cyclingVisibleBursts,
     extractRuns: extractCyclingRuns,
     extractBursts: extractCyclingBursts,
     setStatus: (st) => { S.status = st; },
     setExpandedRun: (key) => { S.cyclingExpandedRun = key; },
     card: checkupCardHtml,
     ready: checkupSourceReadyFor,
     copy: I18N,
     duration: (lang, seconds) => { LANG = lang; return checkupDuration(seconds); },
     text: (lang, key, ...args) => { LANG = lang; return t(key, ...args); },
     setLang: (lang) => { LANG = lang; },
   };`,
  sandbox,
  { filename: "main/www/app.sources" },
);
const ui = sandbox.__checkup;
const locales = Object.keys(ui.copy);
ui.setLang("en");
assert.equal(ui.text("en", "card.checkup"), "Plant diagnostics · 24 h");
assert.equal(ui.text("de", "card.checkup"), "Anlagendiagnose · 24 h");
ui.setLang("en");

for (const c of [
  { id: "cycling", starts: null }, { id: "defrost", count: null },
]) assert.equal(ui.metric({ verdict: "collecting", ...c }), "");

// Collecting cycling fixture reused across the diagnosis cases.
const collecting = {
  id: "cycling", verdict: "collecting", evidence: "heuristic", reason: "input_coverage",
  starts: 2, observed_s: 77759, required_s: 77760,
};
let detail;

// A first-hour flow observation needs eligible pump operation, not the rest of a calendar day.
// Exercise localized details to keep instant and eligible-window observations scoped.
const partialReport = { span_s: 900, source_age_s: 1, source_fresh: true };
const collectingFlow = {
  id: "flow", verdict: "collecting", evidence: "observation", reason: "input_coverage",
  observed_s: 0, required_s: 0, min_l_min: null,
};
for (const lang of locales) {
  const horizon = ui.duration(lang, 85500);
  const period = `${ui.text(lang, "check.detail.period_label")} 15 min`;
  const ageLabel = ui.text(lang, "check.detail.age_label");
  const flowDetail = ui.detail(collectingFlow, false, partialReport);
  assert.ok(!flowDetail.includes(horizon), `${lang} flow must not require a full day`);
  assert.ok(flowDetail.includes(period), `${lang} flow must retain its observed period`);
  assert.ok(!flowDetail.includes(ageLabel), `${lang} fresh flow need not repeat source age`);
  assert.ok(flowDetail.includes(ui.text(lang, "check.detail.collecting_unknown")),
    `${lang} flow must retain its actual collection state`);
  for (const id of ["fault", "dhw_loss", "retries"]) {
    assert.ok(!ui.detail({ ...collectingFlow, id, windows: 0 }, false, partialReport).includes(horizon),
      `${lang}/${id} observations must not inherit a daily prerequisite`);
  }
  const staleDetail = ui.detail({ ...collectingFlow, reason: "source_stale" }, false,
    { ...partialReport, source_fresh: false, source_age_s: 120 });
  assert.ok(staleDetail.includes(ui.text(lang, "check.detail.source_stale")),
    `${lang} flow must retain the stale-source explanation`);
  assert.ok(staleDetail.includes(ageLabel), `${lang} stale flow must retain source age`);
  assert.ok(!staleDetail.includes(horizon), `${lang} a stale source is not a missing day`);
}
ui.setLang("en");

// DHW tank cooling moved into the Tank inspector: /status.health still carries the dhw_loss
// observation, while the browser derives only the inspector brief and 4-cause explanation from it.
const dhw = {
  id: "dhw_loss", verdict: "ok", evidence: "observation", reason: "observation_only",
  max_k_h: 1.2, windows: 6, high_windows: 2, high_with_pump: 2, high_pump_off: 0,
  draw_windows: 1, pump_windows: 2, quiet_high_windows: 1, blocked: false,
};
const withDhwStatus = (checkPatch, healthPatch = {}, diagPatch = {}, statePatch = {}) => {
  const prevStatus = context.S.status;
  const prevOta = context.S.otaCached;
  const prevTransport = context.S.transportUnavailable;
  try {
    context.S.otaCached = false;
    context.S.transportUnavailable = null;
    Object.assign(context.S, statePatch);
    context.S.status = {
      diagnostics: { enabled: true, source: "x10a", effective_source: "x10a", ...diagPatch },
      health: {
        source: "x10a", source_fresh: true, persist: "fresh",
        checks: [{ ...dhw, ...checkPatch }],
        ...healthPatch,
      },
    };
    return ui.dhwReport();
  } finally {
    context.S.status = prevStatus;
    context.S.otaCached = prevOta;
    context.S.transportUnavailable = prevTransport;
  }
};
assert.equal(withDhwStatus({}, {}, { enabled: false }), null, "disabled diagnostics hides tank cooling");
assert.equal(withDhwStatus({}, {}, {}, { otaCached: true }), null, "OTA cache hides tank cooling");
assert.equal(withDhwStatus({}, {}, {}, { transportUnavailable: "status" }), null, "unavailable status hides tank cooling");
assert.equal(withDhwStatus({}, { persist: "unknown" }), null, "unknown persist hides tank cooling");
assert.equal(withDhwStatus({}, { checks: [] }), null, "missing dhw_loss hides tank cooling");
assert.equal(withDhwStatus({}, { source: "env3" }, { effective_source: "env3" }), null, "non-tank source returns null");

const zeroDhwReport = withDhwStatus({ max_k_h: 0, windows: 1 });
assert.equal(zeroDhwReport.maxRate, 0, "zero cooling rate with completed window stays distinct from null");
assert.match(ui.dhwBrief(zeroDhwReport, false), /0 °C\/h/);
assert.ok(!ui.dhwBrief(zeroDhwReport, false).includes(ui.text("en", "check.dhw.locations_missing")),
  "< 0.8 K/h must not claim missing cooling-band locations");

for (const invalid of [null, undefined, NaN, Infinity, -1, "1.2"]) {
  assert.equal(withDhwStatus({ max_k_h: invalid }).maxRate, null, `invalid max_k_h (${String(invalid)}) must not fabricate a rate`);
}
assert.equal(withDhwStatus({ windows: 0 }).maxRate, null, "zero windows cannot establish a maximum rate");
assert.equal(withDhwStatus({ verdict: "unavailable" }).maxRate, null);
assert.equal(withDhwStatus({ blocked: true }).maxRate, null);

const activeDhw = withDhwStatus({ max_k_h: 1.2, windows: 6 });
assert.match(ui.dhwBrief(activeDhw, true), /Strongest tank cooling · X10A.*1\.2 °C\/h/);
assert.ok(!ui.dhwBrief(activeDhw, true).includes(ui.text("en", "check.dhw.locations_missing")));
assert.ok(!ui.dhwBrief(activeDhw, true).includes(ui.text("en", "check.dhw.stale")));
assert.ok(ui.dhwBrief(activeDhw, false).includes(ui.text("en", "check.dhw.locations_missing")),
  "maxRate >= 0.8 without visible bands explains missing locations");
assert.ok(ui.dhwBrief(withDhwStatus({}, { source_fresh: false }), true).includes(ui.text("en", "check.dhw.stale")));
assert.ok(ui.dhwBrief(withDhwStatus({ reason: "source_stale" }), true).includes(ui.text("en", "check.dhw.stale")));
assert.ok(ui.dhwBrief(withDhwStatus({
  timeline: { epoch: 1, window_end_s: 10000, since_s: 0, observed_end_s: 9000, live: false, windows: [] },
}), true).includes(ui.text("en", "check.dhw.stale")));

assert.equal(ui.dhwBrief(withDhwStatus({ verdict: "unavailable", blocked: true, max_k_h: null, windows: 0 }), false),
  `<div class="checkup-diagnosis-result"><span>DHW tank cooling · X10A</span><strong class="num">—</strong></div><p>${ui.text("en", "check.dhw.no_window")}</p>`);
assert.equal(ui.dhwBrief(withDhwStatus({ verdict: "unavailable", blocked: false, max_k_h: null, windows: 0 }), false),
  `<div class="checkup-diagnosis-result"><span>DHW tank cooling · X10A</span><strong class="num">${ui.text("en", "check.status.unavailable")}</strong></div>`);
assert.equal(ui.dhwBrief(withDhwStatus({ verdict: "collecting", blocked: false, max_k_h: null, windows: 0 }), false),
  `<div class="checkup-diagnosis-result"><span>DHW tank cooling · X10A</span><strong class="num">${ui.text("en", "check.status.collecting")}</strong></div><p>${ui.text("en", "check.dhw.waiting")}</p>`);
assert.equal(ui.dhwBrief(null, false), "");

for (const lang of locales) {
  ui.setLang(lang);
  const causes = [];
  for (const pump_marker of [true, false]) {
    for (const draw_marker of [true, false]) {
      for (const circulation of ["unknown", "on", "off", "off_settled"]) {
        const text = ui.dhwExplain({ pump_marker, draw_marker, circulation });
        causes.push(text);
        assert.ok(text.trim(), `${lang}: DHW cause explanation must be non-empty`);
        const sentences = text.split(/[.!?。！？]+/).filter(s => s.trim());
        const expected = (circulation === "on" || circulation === "off_settled") ? 3 : 2;
        assert.equal(sentences.length, expected,
          `${lang}: DHW cause explanation (${circulation}) must be ${expected} sentences (saw ${sentences.length})`);
      }
    }
  }
  assert.equal(new Set(causes).size, 12, `${lang}: distinct combinations without settled-off collapse to 12`);
}
ui.setLang("en");

// Starts and completed runs have separate populations. Each mean belongs only to its own purpose.
const cycling = {
  id: "cycling", verdict: "info", evidence: "heuristic", starts: 18, mean_run_s: 830,
  split: true, space_runs: 12, space_mean_run_s: 300,
  dhw_runs: 2, dhw_mean_run_s: 900, cooling_runs: 0, censored_runs: 4,
};
const escapeText = text => String(text).replace(/[&<>"]/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const runRow = (lang, label, count, mean) => {
  const value = ui.text(lang, "check.cycling.runs", count) +
    (mean == null ? "" : " · " + ui.text(lang, "check.cycling.mean", mean));
  return "<span>" + escapeText(ui.text(lang, label)) + "</span><span>" + escapeText(value) + "</span>";
};
const hasAssessment = (html, lang, key) => {
  const message = escapeText(ui.text(lang, "check.cycling." + key));
  const assessment = html.match(/<[^>]*class="[^"]*\bcheckup-cycling-assessment\b[^"]*"[^>]*>.*?<\/div>/s);
  assert.ok(assessment?.[0].includes(message), lang + "/" + key + ": expected a short assessment");
};

const hourSlotFor = (rpt, secFrom, secTo = secFrom + 3600) => ({
  ageH: 1,
  secFrom,
  secTo,
  unixFrom: rpt?.wall ? Math.round(rpt.wall(secFrom) / 1000) : null,
  unixTo: rpt?.wall ? Math.round(rpt.wall(secTo) / 1000) : null,
});

assert.equal(ui.metric(cycling), "≥18 starts");
detail = ui.detail(cycling);
assert.match(detail, /≥18 starts in the last 24 hours\./);
assert.doesNotMatch(detail, /checkup-cycling-grid|checkup-cycling-explain|checkup-cycling-bursts|0 runs|830|project hint|90%|&lt;10 min/i);
assert.ok(detail.indexOf("checkup-cycling-state") < detail.indexOf("<!--desc-chart-->"));
assert.ok(detail.indexOf("<!--desc-chart-->") < detail.indexOf("checkup-cycling-normal"));
assert.ok(detail.indexOf("≥18 starts in the last 24 hours.") < detail.indexOf("checkup-cycling-assessment"));
assert.match(detail, /Heating runs are short on average\./);
assert.match(detail, /checkup-cycling-normal"><span class="vdesc-n">Normal:<\/span> There is no fixed normal number of starts\./);

const evictedReport = ui.burstReport({
  id: "cycling", verdict: "ok",
  timeline: {
    unix_s: 1794582660, window_end_s: 86400, observed_end_s: 86400, run_edges: true,
    records: [
      1 * 8 + 1, 82810 * 8 + 5, 82810 * 8 + 3, 83000 * 8 + 1, 83000 * 8 + 6,
      83600 * 8 + 5, 83600 * 8 + 3, 83900 * 8 + 1, 83900 * 8 + 6,
    ],
  },
  run_contexts: [{ at: 83600, stop: 83900, mode: "space", start_kind: "request_on", stop_kind: "normal" }],
});
assert.equal(evictedReport.bursts.length, 1);
assert.equal(evictedReport.runs.length, 2);
assert.ok(evictedReport.readable.length > 0);
const evictedRunHtml = ui.hourDetails(hourSlotFor(evictedReport, 82800), evictedReport);
assert.match(evictedRunHtml, /Reason not recorded/);
assert.match(evictedRunHtml, /Stopped by control/);
assert.doesNotMatch(evictedRunHtml.split("data-run-row")[0], /Stopped by control/);

const mixedRunsReport = ui.burstReport({
  id: "cycling", verdict: "ok",
  timeline: {
    unix_s: 1794582660, window_end_s: 86400, observed_end_s: 86400, run_edges: true,
    records: [
      [1, 1],
      [70000, 5], [70000, 3], [70240, 1], [70240, 6],
      [71000, 0], [72000, 1],
      [73000, 5], [73000, 3], [75400, 1], [75400, 6],
      [76000, 5], [76000, 4], [76900, 1], [76900, 6],
      [86000, 5], [86000, 3],
    ].map(([at, kind]) => at * 8 + kind),
  },
  run_contexts: [
    { at: 70000, stop: 70240, mode: "space", start_kind: "cooldown_restart", stop_kind: "request_withdrawal",
      start_lwt_c: 32.0, start_target_c: 35.0, lwt_c: 35.4, rwt_c: 32.8, target_c: 35.0, flow_l_min: 14.0 },
  ],
}, { source: "x10a" });
assert.equal(mixedRunsReport.bursts.length, 0);
assert.equal(mixedRunsReport.runs.length, 4);
assert.deepEqual(Array.from(mixedRunsReport.runs, r => [r.resolvedMode, r.stop != null]), [
  ["space", true],
  ["space", true],
  ["dhw", true],
  ["space", false],
]);
assert.deepEqual(Array.from(mixedRunsReport.readable, span => Array.from(span)), [[1, 71000], [72000, 86400]]);

// Pre-reboot / gap-bridging run details contracts
{
  const preBootTrace = {
    unix_s: 1794582660, window_end_s: 86400, observed_end_s: 86400, boot_s: 2000, live: true, run_edges: true,
    records: [
      1 * 8 + 1, 79500 * 8 + 5, 79500 * 8 + 3, 79800 * 8 + 1, 79800 * 8 + 6,
      80100 * 8 + 5, 80100 * 8 + 3, 80300 * 8 + 1, 80300 * 8 + 6,
      86000 * 8 + 5, 86000 * 8 + 3, 86010 * 8 + 0, 86015 * 8 + 3, 86120 * 8 + 1, 86120 * 8 + 6,
      86140 * 8 + 5, 86140 * 8 + 3, 86240 * 8 + 1, 86240 * 8 + 6,
      86260 * 8 + 5, 86260 * 8 + 3, 86270 * 8 + 0, 86290 * 8 + 3, 86350 * 8 + 1, 86350 * 8 + 6,
    ],
  };
  const x10aPreBootRpt = ui.burstReport({ id: "cycling", verdict: "ok", timeline: preBootTrace }, { source: "x10a" });
  const x10aPreBootNoCtx = ui.hourDetails(hourSlotFor(x10aPreBootRpt, 79200), x10aPreBootRpt);
  assert.match(x10aPreBootNoCtx, /No saved start or stop details are available for these older runs\./);
  const mbPreBootRpt = ui.burstReport({ id: "cycling", verdict: "ok", timeline: preBootTrace }, { source: "modbus" });
  const mbPreBootHtml = ui.hourDetails(hourSlotFor(mbPreBootRpt, 79200), mbPreBootRpt);
  assert.doesNotMatch(mbPreBootHtml, /saved start or stop details/);
  assert.match(mbPreBootHtml, /Modbus reports compressor on\/off states only/);
  const postBootRpt = ui.burstReport({
    id: "cycling", verdict: "ok", timeline: preBootTrace,
    run_contexts: [{ at: 86000, stop: 86120, mode: "space", start_kind: "request_on", stop_kind: "normal" }],
  }, { source: "x10a" });
  assert.equal(postBootRpt.bursts.length, 2, "<=15s intra-boot gap bridges short run while >15s gap drops interrupted run");
  const withCtxPostBoot = ui.hourDetails(hourSlotFor(postBootRpt, 82800), postBootRpt);
  assert.match(withCtxPostBoot, /2 min.*Stopped by control/);
  assert.match(withCtxPostBoot, /Reason not recorded/);
  assert.match(withCtxPostBoot, /<td class="checkup-run-dur">—<\/td>/, "gap-severed run renders placeholder duration without fabricating elapsed time");
  assert.doesNotMatch(withCtxPostBoot, /Running|Stop unknown/, "gap-severed runs never display as Running");

  const severedCheck = {
    id: "cycling", verdict: "ok",
    timeline: {
      unix_s: 1794582660, window_end_s: 86400, observed_end_s: 86400, live: true, run_edges: true,
      records: [
        [1, 1],
        [75600, 5], [75600, 3], [75700, 0], [78000, 1],
        [83300, 5], [83300, 4],
      ].map(([at, kind]) => at * 8 + kind),
    },
  };
  const severedRpt = ui.burstReport(severedCheck, { source: "x10a" });
  const startHourHtml = ui.hourDetails(hourSlotFor(severedRpt, 75600), severedRpt);
  const nextHourHtml = ui.hourDetails(hourSlotFor(severedRpt, 79200), severedRpt);
  const liveHourHtml = ui.hourDetails(hourSlotFor(severedRpt, 82800), severedRpt);
  assert.match(startHourHtml, /<td>—<\/td><td class="checkup-run-dur">—<\/td>/);
  assert.doesNotMatch(startHourHtml, /Running/);
  assert.match(nextHourHtml, /Compressor off — no starts in this hour\./, "gap-severed run does not bleed into later hours");
  assert.match(liveHourHtml, /Running/, "live run with r.latest displays Running");
}

// Restored explanations must match both edges and keep the comparison recorded for each run.
{
  const timeline = {
    unix_s: 1794582660, window_end_s: 86400, observed_end_s: 86400,
    boot_s: 2000, live: true, run_edges: true,
    records: [
      [1, 1],
      [79500, 5], [79500, 3], [79680, 1], [79680, 6],
      [79800, 5], [79800, 3], [79980, 1], [79980, 6],
      [80000, 5], [80000, 3], [80180, 1], [80180, 6],
      [81000, 5], [81000, 3], [81060, 0], [84400, 1],
    ].map(([at, kind]) => at * 8 + kind),
  };
  const ctx = {
    restored: true, flow_reference_fixed: true, mode: "space",
    start_kind: "request_on", stop_kind: "low_rps_above_target", min_rps: 18,
  };
  const hasReference = { ...ctx, at: 79500, stop: 79680, flow_l_min: 10, flow_typical_l_min: 20 };
  const lacksReference = { ...ctx, at: 79800, stop: 79980, flow_l_min: 1 };
  const mismatch = { ...ctx, at: 80000, stop: 80190, stop_kind: "request_withdrawal" };
  const missingStop = { ...ctx, at: 81000, stop: 81180, stop_kind: "request_withdrawal" };
  const rpt = ui.burstReport({
    id: "cycling", verdict: "ok", timeline,
    flow_typical_l_min: 30, run_contexts: [hasReference, lacksReference, mismatch, missingStop],
  }, { source: "x10a" });
  const html = ui.hourDetails(hourSlotFor(rpt, 79200), rpt);
  assert.match(html, /Short runs, low flow:<\/span>.*10\.0 L\/min.*typ\. ~20\.0 L\/min/);
  assert.match(html, /Flow too warm · low flow/);
  assert.match(html, /Flow too warm · low output/);
  assert.match(html, /Reason not recorded/);
  assert.equal([...html.matchAll(/data-run-row=/g)].length, 2, "only matching restored runs are expandable");
  assert.doesNotMatch(html, /30\.0 L\/min/);
  const noFixedRpt = ui.burstReport({
    id: "cycling", verdict: "ok", timeline, flow_typical_l_min: 30,
    run_contexts: [{ ...hasReference, flow_typical_l_min: undefined }, lacksReference],
  }, { source: "x10a" });
  const withoutFixedReference = ui.hourDetails(hourSlotFor(noFixedRpt, 79200), noFixedRpt);
  assert.match(withoutFixedReference, /Short runs, low output/);
  assert.doesNotMatch(withoutFixedReference, /Short runs, low flow|typ\. ~30\.0 L\/min/);
  const zeroStopRpt = ui.burstReport({
    id: "cycling", verdict: "ok", timeline, flow_typical_l_min: 30,
    run_contexts: [{ ...hasReference, flow_l_min: 0 }, lacksReference],
  }, { source: "x10a" });
  const zeroAtStop = ui.hourDetails(hourSlotFor(zeroStopRpt, 79200), zeroStopRpt);
  assert.match(zeroAtStop, /Short runs, low output/);
  assert.doesNotMatch(zeroAtStop, /Short runs, low flow|Flow too warm · low flow/);
}

const makeRollingCheck = (shift) => ({
  id: "cycling",
  verdict: "ok",
  hours_epoch: 1,
  timeline: {
    boot_s: 6000 + shift,
    live: true,
    unix_s: 1794582660 + shift,
    window_end_s: 86400,
    observed_end_s: 86400,
    run_edges: true,
    records: [
      [1, 1],
      [79260 - shift, 5], [79260 - shift, 3], [79440 - shift, 1], [79440 - shift, 6],
      [83600 - shift, 5], [83600 - shift, 3], [83900 - shift, 1], [83900 - shift, 6],
    ].map(([at, kind]) => at * 8 + kind),
  },
  run_contexts: [
    { at: 79260 - shift, stop: 79440 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
    { at: 83600 - shift, stop: 83900 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
  ],
});
try {
  // Two runs spaced by 4160s > 1800s only merge if spacing <= 1800s; use 1000s pause in burst test:
  const makeBurstRolling = (shift) => ({
    ...makeRollingCheck(shift),
    timeline: {
      ...makeRollingCheck(shift).timeline,
      records: [
        [1, 1],
        [79260 - shift, 5], [79260 - shift, 3], [79440 - shift, 1], [79440 - shift, 6],
        [80200 - shift, 5], [80200 - shift, 3], [80500 - shift, 1], [80500 - shift, 6],
        [83600 - shift, 5], [83600 - shift, 3], [83900 - shift, 1], [83900 - shift, 6],
      ].map(([at, kind]) => at * 8 + kind),
    },
    run_contexts: [
      { at: 79260 - shift, stop: 79440 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
      { at: 80200 - shift, stop: 80500 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
      { at: 83600 - shift, stop: 83900 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
    ],
  });
  const initialCheck = makeBurstRolling(0);
  const shiftedCheck = makeBurstRolling(8);
  const assertRowOpen = (html, rowKey, label) => {
    assert.match(html, new RegExp(`data-run-row="${rowKey}"[^>]*aria-expanded="true"`), `${label}: row ${rowKey} expanded`);
    assert.match(html, new RegExp(`data-run-sub="${rowKey}"><td`), `${label}: subrow ${rowKey} visible`);
  };
  const renderRollingBurst = (checkObj, allowCache = false) => {
    const rpt = ui.burstReport(checkObj, { source: "x10a" }, allowCache);
    return ui.burstDetails(rpt.bursts[0], rpt);
  };
  ui.setExpandedRun("b:3100");
  const shiftedBKey = `b:${83600 - 8 + 6008 - 86400}`;
  // Actually 80200 + 6000 - 86400 = -200 (pre-boot), whereas 83600 is post-boot b:3200; test boot run 83600 alongside a short 84100 run:
  assert.ok(shiftedBKey === "b:3200");
  const bootPair = (shift) => ({
    id: "cycling", verdict: "ok", hours_epoch: 1,
    timeline: {
      boot_s: 6000 + shift, live: true, unix_s: 1794582660 + shift,
      window_end_s: 86400, observed_end_s: 86400, run_edges: true,
      records: [
        [1, 1],
        [79260 - shift, 5], [79260 - shift, 3], [79440 - shift, 1], [79440 - shift, 6],
        [79800 - shift, 5], [79800 - shift, 3], [80000 - shift, 1], [80000 - shift, 6],
        [83600 - shift, 5], [83600 - shift, 3], [83800 - shift, 1], [83800 - shift, 6],
        [84100 - shift, 5], [84100 - shift, 3], [84300 - shift, 1], [84300 - shift, 6],
      ].map(([at, kind]) => at * 8 + kind),
    },
    run_contexts: [
      { at: 79260 - shift, stop: 79440 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
      { at: 79800 - shift, stop: 80000 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
      { at: 83600 - shift, stop: 83800 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
      { at: 84100 - shift, stop: 84300 - shift, mode: "space", start_kind: "request_on", stop_kind: "normal" },
    ],
  });
  const initPair = bootPair(0), shiftPair = bootPair(8);
  ui.setExpandedRun("b:3200");
  let rptInit = ui.burstReport(initPair, { source: "x10a" });
  let rptShift = ui.burstReport(shiftPair, { source: "x10a" });
  assertRowOpen(ui.hourDetails(hourSlotFor(rptInit, 82800), rptInit), "b:3200", "initial boot run");
  assertRowOpen(ui.hourDetails(hourSlotFor(rptShift, 82800), rptShift), "b:3200", "shifted boot run");

  const restoredKey = `u:${1794582660 + 79260 - 86400}`;
  ui.setExpandedRun(restoredKey);
  assertRowOpen(ui.hourDetails(hourSlotFor(rptInit, 79200), rptInit), restoredKey, "initial restored run");
  assertRowOpen(ui.hourDetails(hourSlotFor(rptShift, 79200), rptShift), restoredKey, "shifted restored run");

  ui.setExpandedRun("b:3200");
  ui.setStatus({ boot_id: "rolling-omit-test", uptime_s: 6008, health: { source: "x10a" }, history: { epoch: 1 } });
  rptShift = ui.burstReport(shiftPair, { source: "x10a" }, true);
  assertRowOpen(ui.hourDetails(hourSlotFor(rptShift, 82800), rptShift), "b:3200", "live burst before omission");
  ui.setStatus({ boot_id: "rolling-omit-test", uptime_s: 6016, health: { source: "x10a" }, history: { epoch: 1 } });
  const rptOmit = ui.burstReport({ id: "cycling", verdict: "ok", hours_epoch: 1 }, { source: "x10a" }, true);
  assertRowOpen(ui.hourDetails(hourSlotFor(rptOmit, 82800), rptOmit), "b:3200", "extrapolated burst during omission");
} finally {
  ui.setStatus(null);
  ui.setExpandedRun(null);
}

const fluentCheck = {
  id: "cycling",
  verdict: "ok",
  hours_epoch: 1,
  flow_typical_l_min: 17.6,
  timeline: {
    unix_s: 1794582660,
    window_end_s: 86400,
    observed_end_s: 86400,
    run_edges: true,
    records: [
      [1, 1],
      [79260, 5], [79260, 3], [79428, 1], [79428, 6],
      [79600, 5], [79600, 3], [79750, 1], [79750, 6],
      [79900, 5], [79900, 3], [80080, 1], [80080, 6],
      [80200, 5], [80200, 3], [80380, 1], [80380, 6],
      [80500, 5], [80500, 3], [80680, 1], [80680, 6],
      [80800, 5], [80800, 2], [80920, 1], [80920, 6],
      [81100, 5], [81100, 3], [81280, 1], [81280, 6],
      [82900, 5], [82900, 3], [83100, 1], [83100, 6],
      [83300, 5], [83300, 4],
    ].map(([at, kind]) => at * 8 + kind),
  },
  run_contexts: [
    { at: 79260, stop: 79428, mode: "space", start_kind: "cooldown_restart", stop_kind: "request_withdrawal",
      start_lwt_c: 39.1, start_target_c: 41.1, lwt_c: 45.1, rwt_c: 41.9, target_c: 41.1, flow_l_min: 15.0 },
    { at: 79600, stop: 79750, mode: "space", start_kind: "target_raised", stop_kind: "target_changed",
      start_lwt_c: 38.6, start_target_c: 40.0, start_target_prev_c: 39.5, lwt_c: 43.7, rwt_c: 41.0, target_c: 39.5, target_prev_c: 40.0, flow_l_min: 15.4 },
    { at: 79900, stop: 80080, mode: "space", start_kind: "request_on", stop_kind: "low_rps_above_target",
      start_lwt_c: 29.0, start_target_c: 32.0, lwt_c: 35.1, rwt_c: 33.6, target_c: 32.0, flow_l_min: 8.2, min_rps: 18.0 },
    { at: 80200, stop: 80380, mode: "space", start_kind: "after_defrost", stop_kind: "low_rps_above_target",
      start_lwt_c: 30.0, start_target_c: 33.0, lwt_c: 36.2, rwt_c: 34.4, target_c: 33.0, flow_l_min: 17.2, min_rps: 19.0 },
    { at: 80500, stop: 80680, mode: "space", start_kind: "after_dhw", stop_kind: "normal",
      start_lwt_c: 31.0, start_target_c: 34.0, lwt_c: 34.2, rwt_c: 31.5, target_c: 34.0, flow_l_min: 16.8 },
    { at: 80800, stop: 80920, mode: "other", start_kind: "defrost_start", stop_kind: "defrost",
      lwt_c: 24.0, rwt_c: 23.0, flow_l_min: 18.0 },
    { at: 81100, stop: 81280, mode: "space", start_kind: "request_on", stop_kind: "defrost",
      start_lwt_c: 31.0, start_target_c: 34.0, lwt_c: 33.0, rwt_c: 30.5, target_c: 34.0, flow_l_min: 17.0 },
    { at: 82900, stop: 83100, mode: "space", start_kind: "unknown", stop_kind: "dhw_transition",
      start_lwt_c: 32.0, start_target_c: 35.0, lwt_c: 35.0, rwt_c: 32.1, target_c: 35.0, flow_l_min: 16.2 },
    { at: 83300, mode: "dhw", start_kind: "dhw_start", start_lwt_c: 41.0 },
  ],
};
const extractRunFlows = html => [...html.matchAll(/<div class="cycling-rail">([\s\S]*?)<\/div><\/td><\/tr>/g)]
  .map(([, inner]) => ({
    steps: [...inner.matchAll(/class="cycling-rail-step"/g)].length,
    lines: [...inner.matchAll(/class="cycling-rail-line"/g)].length,
    text: inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
  }));
try {
  for (const lang of locales) {
    ui.setLang(lang);
    const rpt = ui.burstReport(fluentCheck, { source: "x10a" });
    assert.equal(rpt.bursts.length, 2, `${lang}: non-space run splits 2 bursts`);
    const flows = extractRunFlows(ui.hourDetails(hourSlotFor(rpt, 79200), rpt));
    assert.equal(flows.length, 7, `${lang} renders all 7 completed runs in hour 79200..82800`);
    assert.equal(flows[0].steps, 2, `${lang} first run without pause renders Start -> Stop`);
    assert.equal(flows[0].lines, 1);
    assert.equal(flows[1].steps, 3, `${lang} subsequent run renders Pause -> Start -> Stop`);
    assert.equal(flows[1].lines, 2);
    for (const flow of flows) {
      assert.doesNotMatch(flow.text, /[()（）]|undefined|NaN|check\.cycling\./, `${lang} run flow clean: ${flow.text}`);
    }
  }
  ui.setLang("de");
  const deRpt = ui.burstReport(fluentCheck, { source: "x10a" });
  const deHourHtml = ui.hourDetails(hourSlotFor(deRpt, 79200), deRpt);
  const deFlows = extractRunFlows(deHourHtml);
  assert.match(deFlows[0].text, /^\d{2}:\d{2}:\d{2} 2:48 min Start Heizen Vorlauf 39,1 °C, Vorlauf-Soll 41,1 °C \d{2}:\d{2}:\d{2} Stopp Heizen Vorlauf 45,1 °C, Vorlauf-Soll 41,1 °C, Rücklauf 41,9 °C, 15,0 L\/min$/);
  assert.match(deFlows[1].text, /^\d{2}:\d{2}:\d{2} 2:52 min Pause \d{2}:\d{2}:\d{2} 2:30 min Start Heizen Vorlauf-Soll erhöht · 39,5 °C → 40,0 °C · Vorlauf 38,6 °C \d{2}:\d{2}:\d{2} Stopp Heizen 40,0 °C → 39,5 °C · Vorlauf 43,7 °C, Rücklauf 41,0 °C, 15,4 L\/min$/);
  assert.match(deFlows[2].text, /Vorlauf 35,1 °C, Vorlauf-Soll 32,0 °C, Rücklauf 33,6 °C, 8,2 L\/min, sonst ~17,6 L\/min$/);
  assert.match(ui.hourHeader(new Intl.DateTimeFormat("de", { dateStyle: "short", timeStyle: "short" }),
    hourSlotFor(deRpt, 79200), ui.hourSummary(hourSlotFor(deRpt, 79200), deRpt), deRpt), /7 kurze Heizläufe/);
  assert.equal([...deHourHtml.matchAll(/data-run-row="/g)].length, 7, "hour detail renders all runs in the window");

  ui.setLang("en");
  const enRpt = ui.burstReport(fluentCheck, { source: "x10a" });
  const enFlows = extractRunFlows(ui.hourDetails(hourSlotFor(enRpt, 79200), enRpt));
  assert.match(enFlows[0].text, /^\d{2}:\d{2}:\d{2} 2:48 min Start Heating flow 39\.1 °C, target 41\.1 °C \d{2}:\d{2}:\d{2} Stop Heating flow 45\.1 °C, target 41\.1 °C, return 41\.9 °C, 15\.0 L\/min$/);
  assert.match(enFlows[1].text, /^\d{2}:\d{2}:\d{2} 2:52 min Pause \d{2}:\d{2}:\d{2} 2:30 min Start Heating Flow target raised · 39\.5 °C → 40\.0 °C · flow 38\.6 °C \d{2}:\d{2}:\d{2} Stop Heating 40\.0 °C → 39\.5 °C · flow 43\.7 °C, return 41\.0 °C, 15\.4 L\/min$/);
  assert.match(enFlows[2].text, /flow 35\.1 °C, target 32\.0 °C, return 33\.6 °C, 8\.2 L\/min, typ\. ~17\.6 L\/min$/);
} finally {
  ui.setLang("en");
}

const restoredCycling = { ...cycling, starts: 27, hours: [
  { starts: 22, restored: true }, { starts: 5 }, { starts: 9, restored: true, expired: true },
] };
assert.match(ui.detail(restoredCycling), /Of these, 22 starts were restored from saved history before the last restart\./);
assert.doesNotMatch(ui.detail({ ...restoredCycling, starts: 18 }), /before the last restart/,
  "a saved subtotal must be supported by the displayed total");

const noRunCounts = { ...cycling, space_runs: null, space_mean_run_s: 600,
  dhw_runs: null, dhw_mean_run_s: 900, cooling_runs: null, censored_runs: null };
assert.doesNotMatch(ui.detail(noRunCounts), /checkup-cycling-grid|checkup-cycling-explain|0 runs|avg\.|15 min/,
  "missing run counts establish neither a zero nor an average");
assert.equal(ui.detail({ ...cycling, space_mean_run_s: 59 }), ui.detail(cycling),
  "completed run table is omitted from top cycling card");

const normalCycling = { ...cycling, verdict: "ok", space_mean_run_s: 960 };
const measuredCycling = { ...cycling, verdict: "ok", evidence: "observation",
  reason: "class_population_incomplete" };
const noModeCycling = { id: "cycling", verdict: "ok", evidence: "observation",
  reason: "class_unavailable", starts: 18, split: false,
  space_runs: null, dhw_runs: null, cooling_runs: null, censored_runs: null };
const partialModeCycling = { ...noModeCycling, reason: "class_coverage" };
const fewHeatingRuns = { ...measuredCycling, space_runs: 3, reason: "heating_runs_insufficient" };
const staleReport = { span_s: 3600, source_age_s: 900, source_fresh: false };
assert.match(ui.detail(normalCycling), /Heating runs are long enough on average\./);
assert.doesNotMatch(ui.detail(measuredCycling), /Heating runs are (?:short|long enough) on average/);
hasAssessment(ui.detail(measuredCycling), "en", "waiting");
hasAssessment(ui.detail(partialModeCycling), "en", "waiting");
const noModeDetail = ui.detail(noModeCycling);
assert.equal(ui.value(noModeCycling), "≥18");
assert.match(noModeDetail, /≥18 starts in the last 24 hours\./);
assert.match(noModeDetail, /This system provides too little information to assess heating runs\./);
assert.doesNotMatch(noModeDetail, /checkup-cycling-grid/, "missing operating modes do not create run counts");
assert.ok(!noModeDetail.includes(escapeText(ui.text("en", "check.cycling.waiting"))),
  "a system without mode data cannot promise a later assessment");
const staleNoModeDetail = ui.detail(noModeCycling, true, staleReport);
hasAssessment(staleNoModeDetail, "en", "class_unavailable");
assert.match(staleNoModeDetail, /≥18 starts in the last 24 hours\./);
hasAssessment(ui.detail(fewHeatingRuns), "en", "few");
hasAssessment(ui.detail(collecting, false, partialReport), "en", "waiting");
hasAssessment(ui.detail(normalCycling, true, staleReport), "en", "stale");
hasAssessment(ui.detail(cycling, true, staleReport), "en", "short");
hasAssessment(ui.detail({ ...normalCycling, reason: "source_stale" }), "en", "stale");
assert.match(ui.detail(normalCycling, true, staleReport), /≥18 starts/,
  "stale inputs leave previous observations visible");
assert.doesNotMatch(ui.detail(normalCycling, true, staleReport), /Heating runs are long enough/);
assert.equal(ui.value(measuredCycling), "≥18");
assert.equal(ui.value({ ...measuredCycling, starts: null }), "MEASURED");

// The firmware can provide overlapping stop observations without any cycling counts.
// The owner-facing row shows only its own result and never folds stop data into a verdict.
const stopContext = {
  confirmed: true, readable_s: 3600, observed_hours: 2,
  dated: false, coverage_partial: true, restore_pending: true, persistence_pending: true,
  pending: true, dropped: 1, witnessed_stops_recent_heating: 4,
  categories: { low_rps_above_main_target: { supported: true, positive: 3, evaluable: 4, complete: 2 } },
};
const stopOnlyCycling = { ...noRunCounts, verdict: "unavailable", starts: null, stop_context: stopContext };
assert.equal(ui.value(stopOnlyCycling), "N/A");
assert.equal(ui.metric(stopOnlyCycling), "");
detail = ui.detail(stopOnlyCycling);
hasAssessment(detail, "en", "unavailable");
assert.doesNotMatch(detail, /0 starts|0 runs|witnessed stops|Stop context|3 \/ 4 \/ 2/);
assert.equal(detail, ui.detail({ ...stopOnlyCycling, stop_context: undefined }),
  "technical stop evidence does not add a fourth block or replace unavailable cycling data");

const cyclingWithBursts = {
  ...cycling, starts: 5, verdict: "info", evidence: "heuristic",
  timeline: {
    unix_s: 1794582660, window_end_s: 86400, observed_end_s: 86400, run_edges: true,
    records: [
      // Burst 1: two short space runs (< 600s) with 120s pause
      [70000, 5], [70000, 3], [70200, 1], [70200, 6],
      [70320, 5], [70320, 3], [70500, 1], [70500, 6],
      // Interrupting long space run (>= 600s) prevents merging across it even if close in time
      [70600, 5], [70600, 3], [71250, 1], [71250, 6],
      // Single short space run -> not a burst (runs.length < 2)
      [72000, 5], [72000, 3], [72200, 1], [72200, 6],
      // Long pause (> 1800s) separates next run into a distinct burst check
      [75000, 5], [75000, 3], [75200, 1], [75200, 6],
      // Two short DHW runs do NOT form a heating burst
      [76000, 5], [76000, 4], [76200, 1], [76200, 6],
      [76400, 5], [76400, 4], [76600, 1], [76600, 6],
      // Ongoing space run without Stop does NOT form a burst
      [80000, 5], [80000, 3], [80200, 1],
    ].map(([at, kind]) => at * 8 + kind),
  },
};
const burstReport = ui.burstReport(cyclingWithBursts, { source: "x10a" });
assert.equal(burstReport.bursts.length, 1, "only consecutive completed short space runs <= 30 min pause form a burst");
assert.equal(burstReport.shortRunCount, 2);
detail = ui.detail(cyclingWithBursts, true, { source: "x10a", source_fresh: true });
assert.doesNotMatch(detail, /\bcheckup-cycling-grid\b|\bcheckup-cycling-explain\b|\bcheckup-cycling-bursts\b/);
assert.doesNotMatch(detail, /\bcheckup-cycling-chart\b|data-checkup-hours|checkup-stop-box/);
ui.setLang("en");

// Low-level evidence remains readable by API consumers. The card shows only the headline
// and a brief assessment.
const cyclingCensored = { ...measuredCycling, censored_runs: 15,
  censored_transition_runs: 1, censored_handover_runs: 2, censored_unreadable_runs: 3,
  censored_restart_runs: 4, censored_start_runs: 5,
  classified_runtime_s: 5400, censored_runtime_s: 600, runtime_saturated: true };
assert.equal(ui.metric(cyclingCensored), "≥18 starts");
detail = ui.detail(cyclingCensored);
hasAssessment(detail, "en", "waiting");
assert.doesNotMatch(detail, /checkup-cycling-grid|transition 1|restart\/journal|start not witnessed|90% covered|≥10 min/);
assert.equal(ui.metric({ id: "flow", verdict: "ok", min_l_min: 6.5 }), "6.5 l/min");
assert.equal(ui.metric({ id: "flow", verdict: "ok", min_l_min: NaN }), "");
assert.equal(ui.metric({ id: "flow", verdict: "collecting", min_l_min: 5.9,
  heating_minimum: { source: "x10a", reason: "collecting", min_l_min: null } }), "");
assert.equal(ui.value({ id: "flow", verdict: "collecting", min_l_min: 5.9,
  heating_minimum: { source: "x10a", reason: "collecting", min_l_min: null } }), "CHECKING");
assert.equal(ui.metric({ id: "flow", verdict: "collecting", min_l_min: 5.9,
  heating_minimum: { source: "x10a", reason: "unsupported", min_l_min: null } }), "");
assert.equal(ui.metric({ id: "flow", verdict: "collecting", min_l_min: 5.9,
  hydronic: { confirmed: true, reason: "collecting", samples: 0, flow_l_min: null } }), "");

// Core H1 hydronic spread/flow/command observation tests (X10A flow check): independent dated population,
// strict gating, sub-second duration preservation, locale translation completeness, and target-delta absence.
const hydronicFlow = {
  id: "flow", verdict: "ok", evidence: "observation", min_l_min: 8.4,
  hydronic: {
    confirmed: true, current: true, dated: true, coverage_partial: false,
    restore_pending: false, persistence_pending: false, dropped: 0, observed_hours: 1,
    method: 2, window_s: 86400, settling_s: 600, max_gap_s: 15,
    reason_code: 0, reason: "none", scope: "unit_water_heat_exchanger", weighting: "sample",
    settling_remaining_s: null, source_generation: 3, schema_fp: 0x12345678,
    current_limitations_mask: 0, population_limitations_mask: 0, population_saturated: false,
    observed_s: 20, candidate_s: 20, qualified_s: 20, samples: 4, command_samples: 3,
    first_evidence_unix_s: 1791880000, last_evidence_unix_s: 1791880020,
    first_accepted_unix_s: 1791880005, last_accepted_unix_s: 1791880020,
    spread_k: { min: -0.5, mean: 1.2, max: 3.4 },
    flow_l_min: { min: 7.5, mean: 8.2, max: 9.1 },
    pump_command_pct: { min: 40, mean: 55, max: 70 },
    target_delta_k: null, target_supported: false,
  },
};
const waterAgreement = {
  method: 2, settling_s: 600, stable_window_s: 300, max_drift_k: 0.5, min_flow_l_min: 5,
  max_gap_s: 15, reason_code: 0, reason: "qualified", settling_remaining_s: null,
  current_limitations_mask: 2, population_limitations_mask: 3,
  r1_r4: {
    supported: true, qualified_s: 35.000001, windows: 1, samples: 4,
    delta_k: { min: -0.3, mean: -0.25, max: -0.1 },
  },
  r2_r1: {
    supported: true, qualified_s: 15, windows: 2, samples: 3,
    delta_k: { min: 0.2, mean: 0.3, max: 0.4 },
  },
};
const savedFlowStatus = context.S.status;
const agreeBrief = (agreePatch = {}, hydroPatch = {}, statusPatch = {}) => {
  const hydro = { ...hydronicFlow.hydronic, ...hydroPatch };
  const source = statusPatch.health?.source || statusPatch.diagnostics?.effective_source || "x10a";
  context.S.status = {
    diagnostics: { enabled: true, source, effective_source: source, available_sources: [source] },
    ...statusPatch,
    health: {
      source, status: "ok", persist: "flash",
      checks: [{
        ...hydronicFlow,
        hydronic: hydro,
        water_agreement: agreePatch === null ? null : { ...waterAgreement, ...agreePatch },
      }],
      ...(statusPatch.health || {}),
    },
  };
  return ui.flowBrief(ui.flowReport());
};
const agreeHtml = agreeBrief();
assert.match(agreeHtml, /Pump-only R1T−R4T:<\/span> <span class="num">min -0\.3 · mean -0\.25 · max -0\.1 K · 35\.000001 s · 1 windows · 4 readings<\/span>/);
assert.match(agreeHtml, /Pump-only R2T−R1T:<\/span> <span class="num">min 0\.2 · mean 0\.3 · max 0\.4 K · 15 s · 2 windows · 3 readings<\/span>/);
assert.match(agreeHtml, /Agreement status:<\/span> <span class="num">OK · DHW route included<\/span>/);
assert.match(agreeHtml, /Agreement limits:<\/span> <span class="num">R2T unavailable · DHW route included<\/span>/);
assert.match(agreeHtml, /Passive agreement only; not calibration; external heat not excluded\./);
assert.doesNotMatch(agreeHtml, /<details|<strong>min -0\.3/);
assert.match(agreeBrief({ r2_r1: { supported: false, qualified_s: 0, windows: 0, samples: 0, delta_k: { min: null, mean: null, max: null } } }),
  /Pump-only R1T−R4T:<\/span> <span class="num">min -0\.3 .*Pump-only R2T−R1T:<\/span> <span class="num">No data<\/span>/s);
assert.match(agreeBrief({ population_limitations_mask: 4 }, { population_saturated: false }),
  /Pump-only R1T−R4T:<\/span> <span class="num">min -0\.3 · mean -0\.25 · max -0\.1 K · ≥35\.000001 s · ≥1 windows · ≥4 readings<\/span>/);
assert.doesNotMatch(agreeBrief({ population_limitations_mask: 4 }, { population_saturated: false }),
  /Agreement limits:/);
assert.match(agreeBrief({ population_limitations_mask: 0 }, { population_saturated: true }),
  /Pump-only R1T−R4T:<\/span> <span class="num">min -0\.3 · mean -0\.25 · max -0\.1 K · ≥35\.000001 s · ≥1 windows · ≥4 readings<\/span>/);
assert.match(agreeBrief({ reason_code: 12, settling_remaining_s: 120 }),
  /Agreement status:<\/span> <span class="num">WAITING 120 s · DHW route included<\/span>/);
assert.doesNotMatch(agreeBrief({ reason_code: 12, settling_remaining_s: 120 }, { current: false }),
  /WAITING|120 s/);
assert.match(agreeBrief({ reason_code: 12, settling_remaining_s: 120, current_limitations_mask: null }, { current: false }),
  /Agreement status:<\/span> <span class="num">No data<\/span>/);
assert.match(agreeBrief({ reason_code: 14, current_limitations_mask: null }, { current: false }),
  /Agreement status:<\/span> <span class="num">The X10A connection was interrupted or intentionally paused\.<\/span>/);
assert.match(agreeBrief({ reason_code: 13 }), /Temperatures not stationary/);
assert.match(agreeBrief({ reason_code: 11 }), /3-way valve changed/);
assert.match(agreeBrief({ reason_code: 9 }), /Heater active or ambiguous/);
assert.match(agreeBrief({ reason_code: 8 }), /Compressor running/);
assert.match(agreeBrief({ reason_code: 7 }), /Flow below 5\.0 l\/min/);
assert.doesNotMatch(agreeBrief({ method: 1 }), /Pump-only R1T−R4T/);
assert.doesNotMatch(agreeBrief(null), /Pump-only R1T−R4T/);
assert.equal(agreeBrief({}, {}, { diagnostics: { enabled: true, source: "modbus", effective_source: "modbus" }, health: { source: "modbus" } }),
  `<p>${ui.text("en", "check.flow.unavailable")}</p>`);
assert.equal(ui.flowReport().agreement, null, "Modbus flow report must omit X10A water agreement");
assert.match(agreeBrief({}, { dated: false }), /Pump-only R1T−R4T:<\/span> <span class="num">No data<\/span>/);
assert.doesNotMatch(agreeBrief({
  current_limitations_mask: NaN, population_limitations_mask: NaN,
  r1_r4: { supported: true, qualified_s: -1, windows: NaN, samples: Infinity, delta_k: { min: NaN, mean: 0, max: 0 } },
}), /undefined|NaN|Infinity|-1\b/);
for (const lang of locales) {
  ui.setLang(lang);
  for (let code = 0; code <= 20; code++) {
    const agreeBody = agreeBrief({ reason_code: code, reason: "raw_reason_must_not_leak", settling_remaining_s: 45 });
    assert.ok(agreeBody.includes(escapeText(ui.text(lang, "check.hydronic.agree_labels").split("|")[0])),
      `${lang}/agree/${code}: localized agreement label rendered`);
    assert.doesNotMatch(agreeBody, /check\.hydronic|service\.reason|raw_reason_must_not_leak|undefined|NaN|Infinity/,
      `${lang}/agree/${code}: raw key or non-finite leak`);
  }
}
context.S.status = savedFlowStatus;
ui.setLang("en");
// Pressure has one display in the inspector, with X10A diagnosis separate from the live source.
const pressure = {
  id: "pressure", verdict: "info", evidence: "heuristic", min_bar: 0.8,
  current_bar: 1.5, min_unix_s: 1791887970, confirmed_low: true, confirmed_critical: false,
};
const pressureRing = { at: Date.now(), gen: 1, dt: 300, unit: "bar", b0: 380,
  t0: 1791886800, held: [], v: [15, 12, 9, 4, 8, 15] };
context.S.live = { wp: 1.5 };
context.S.hist = new Map([["water_pressure", pressureRing]]);
context.S.histPin = new Map();
context.S.histHidden = new Map();
context.S.histBusy = new Set();
context.S.histRequests = new Map();
context.S.histEpoch = 1;
context.S.status = {
  hp: { connected: true },
  diagnostics: { enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a"] },
  history: { rows: [{ id: "water_pressure", label: "Water Pressure" }] },
  health: { status: "info", span_s: 86400, full_span: true, source_fresh: true, source_age_s: 1, checks: [pressure] },
};
const pressureState = () => context.pressureDiagnosis();
const pressureText = () => context.pressureFindingHtml(pressureState());
const pressureExplanation = () => context.pressureExplanationHtml(pressureState());
const pressurePlot = () => context.histHtml("water_pressure", "bar", "Water pressure", "", true, null,
  { pressureDiagnosis: true, finding: pressureState()?.finding, findingExplanation: pressureExplanation() });
const pressureInspector = pressurePlot();
assert.doesNotMatch(pressureInspector, /vhist-pressure-explanation/);
assert.doesNotMatch(pressureInspector, /vhist-head|vhist-range/);
assert.match(context.histHtml("water_pressure", "bar", "Water pressure"), /vhist-head/);
assert.match(pressureInspector, /vhist-pressure-finding warn[^>]*left:80\.00%/);
assert.match(pressureInspector, /vhist-thresh low/);
assert.match(pressureInspector, /vhist-thresh crit/);
assert.match(pressureInspector, /vhist-line warn/);
assert.match(pressureInspector, /vhist-line err/);
const lowResult = /<div class="checkup-diagnosis-result"><span>Confirmed finding · X10A<\/span><strong class="num">0\.8\u00a0bar<\/strong><\/div>/;
assert.match(pressureText(), lowResult);
const lowFindingTime = new Date(pressure.min_unix_s * 1000).toLocaleString("en", { dateStyle: "short", timeStyle: "short" });
assert.ok(pressureText().endsWith("<p>Low · " + escapeText(lowFindingTime) + "</p>"));
assert.doesNotMatch(pressureText(), /60 consecutive seconds/);
assert.match(pressureExplanation(), /^<div class="vdesc-n">X10A · How is pressure assessed\?<\/div><p>At or below 1\.0\u00a0bar for at least 60 consecutive seconds\.<\/p>$/);
assert.match(ui.card(true), /model:health_pressure/);
assert.doesNotMatch(ui.card(true), /1 note/);
// A chart minimum elsewhere, a boundary, an unfinished bucket and an undated finding cannot get
// a marker. The qualified finding stays visible below the related readings.
for (const time of [1791887670, 1791888000, 1791888301, 1791886499, null]) {
  context.S.status.health.checks = [{ ...pressure, min_unix_s: time }];
  assert.match(pressureText(), lowResult);
  if (time === null) assert.ok(pressureText().endsWith("<p>Low</p>"));
  assert.doesNotMatch(pressurePlot(), /vhist-pressure-finding/);
}
context.S.status.health.checks = [pressure];
for (const ring of [{ ...pressureRing, t0: null }, { ...pressureRing, held: [[4, 1]] },
  { ...pressureRing, v: [15, 12, 9, 4, null, 15] }]) {
  context.S.hist.set("water_pressure", ring);
  assert.doesNotMatch(pressurePlot(), /vhist-pressure-finding/);
}
context.S.hist.set("water_pressure", pressureRing);
const criticalPressure = { ...pressure, verdict: "warn", min_bar: 0.4, min_unix_s: 1791887670, confirmed_critical: true };
context.S.status.health.checks = [criticalPressure];
assert.equal(pressureState().finding.critical, true);
assert.match(pressureText(), /<strong class="num">0\.4\u00a0bar<\/strong><\/div><p>Critical · /);
assert.match(pressurePlot(), /vhist-pressure-finding err[^>]*left:60\.00%/);
assert.match(pressureExplanation(), /At or below 0\.5\u00a0bar for at least 60 consecutive seconds/);
context.S.status.history.modbus_rows = [{ id: "water_pressure" }];
context.S.hist.set(vm.runInContext('histCacheKey("water_pressure", "modbus")', context), pressureRing);
context.S.histPin.set("water_pressure", { bucket: 383, lanes: ["x10a", "modbus"], witnessed: true,
  source: "", pressureInspector: true });
assert.match(pressurePlot(), /vhist-pressure-explanation/);
context.S.histHidden.set("water_pressure", new Set(["x10a"]));
assert.doesNotMatch(pressurePlot(), /vhist-pressure-finding|vhist-pressure-explanation|data-pressure-assessment/);
context.S.histPin.delete("water_pressure");
context.S.histHidden.clear();
context.S.hist.set("water_pressure", { ...pressureRing, t0: null });
assert.doesNotMatch(pressurePlot(), /vhist-pressure-finding/);
context.S.status.health.source_fresh = false;
assert.equal(pressureState().current, null);
assert.equal(pressureState().finding.critical, true);
context.S.status.health.source_fresh = true;
const unconfirmedPressure = { ...pressure, verdict: "collecting", confirmed_low: false, current_bar: 0.4 };
context.S.status.health.checks = [unconfirmedPressure];
context.S.live.wp = 0.4;
assert.equal(pressureState().pending, true);
assert.match(pressureText(), /Duration is still unknown/);
context.S.live.mbFields = new Set(["wp"]);
assert.equal(pressureState().current, null);
assert.equal(pressureState().pending, false);
assert.match(pressureText(), /No current assessment/);
context.S.status.diagnostics.effective_source = "modbus";
assert.equal(pressureState(), null);
assert.match(pressureText(), /X10A pressure diagnosis unavailable/);
context.S.status.diagnostics.effective_source = "x10a";
context.S.status.health.checks = [criticalPressure];
context.S.transportUnavailable = "status";
assert.equal(pressureState(), null);
context.S.transportUnavailable = null;
context.S.status.diagnostics.enabled = false;
assert.equal(pressureState(), null);
context.S.status = null;
context.S.live = null;
context.S.hist.clear();
context.S.histPin.clear();

// Cleared and unreadable-current fault states must not promise automatic resolution or no action.
detail = ui.detail({ id: "fault", verdict: "info", active: 0 });
assert.match(detail, /No message is active now/);
assert.match(detail, /neither cause nor resolution/);
assert.doesNotMatch(detail, /cleared on its own|Nothing needs to be done|resolved itself/);
detail = ui.detail({ id: "fault", verdict: "info", active: null, reason: "source_stale" });
assert.match(detail, /current fault state is unreadable/);
assert.match(detail, /No fresh X10A sample/);
assert.doesNotMatch(detail, /right now.*error|No message is active now/);

// The defrost diagnosis row shows observed starts and defrost share; missing input stays unknown and cannot produce zero.
const defrost = { id: "defrost", verdict: "info", evidence: "heuristic", count: 3,
  paired_count: 3, defrost_s: 200, run_s: 1000 };
const defrostRow = (label, value) =>
  `<div class="checkup-defrost-row"><span>${label}</span><span>${value}</span></div>`;
const defrostDetail = (c, health = {}) => ui.detail(c, true, { source: "x10a", source_fresh: true, ...health });
assert.ok(defrostDetail(defrost).includes(
  defrostRow("Observed defrost starts", "3") + defrostRow("Defrost share", "20 %")));
assert.match(defrostDetail({ ...defrost, defrost_s: 1 }), /&lt;1 %/);
assert.match(defrostDetail({ ...defrost, defrost_s: 3, run_s: 20 }), /15 %/);
assert.match(defrostDetail({ ...defrost, defrost_s: 12959, run_s: 86393 }), /15\.00005 %/);
assert.ok(defrostDetail({ ...defrost, count: 0, defrost_s: 0 }).includes(
  defrostRow("Observed defrost starts", "0") + defrostRow("Defrost share", "0 %")));
assert.ok(defrostDetail({ ...defrost, defrost_s: null }).includes(
  defrostRow("Observed defrost starts", "3") + defrostRow("Defrost share", "—")));
assert.ok(defrostDetail({ ...defrost, count: null }).includes(
  defrostRow("Observed defrost starts", "—") + defrostRow("Defrost share", "20 %")));
assert.ok(!defrostDetail({ id: "defrost", verdict: "collecting" }).includes("checkup-defrost-row"));
assert.ok(!defrostDetail({ ...defrost, verdict: "unavailable" }).includes("checkup-defrost-row"));
assert.ok(!defrostDetail({ ...defrost, reason: "source_stale" }).includes("checkup-defrost-row"));
assert.ok(!defrostDetail(defrost, { source_fresh: false }).includes("checkup-defrost-row"));
ui.setLang("de");
assert.ok(defrostDetail({ ...defrost, count: 6, defrost_s: 20, run_s: 980 }).includes(
  defrostRow("Erfasste Abtaustarts", "6") + defrostRow("Abtauanteil", "2,04 %")));
ui.setLang("en");
assert.equal(ui.value({ id: "retries", verdict: "ok", evidence: "experimental", seen: 0 }), "No increase");
assert.equal(ui.value({ id: "retries", verdict: "info", evidence: "experimental", seen: 1 }), "Increase");
assert.equal(ui.value({ id: "retries", verdict: "ok", evidence: "experimental" }), "TENTATIVE");
assert.equal(ui.value({ id: "fault", verdict: "ok", active: 0 }), "");
assert.equal(ui.value({ id: "fault", verdict: "warn", active: 1, latest: { code: "7H-01", duration_s: 120, age_s: 0 } }),
  "7H-01 · for 2 min");
assert.equal(ui.value({ id: "fault", verdict: "warn", active: 1, latest: { code: "7H-01", duration_s: 120, age_s: 0, start_unknown: true } }),
  "7H-01 · ≥ 2 min");
assert.equal(ui.value({ id: "fault", verdict: "info", active: 0, latest: { code: "U4", duration_s: 90, age_s: 10800 } }),
  "U4 · 3 h ago");
assert.equal(ui.value({ id: "fault", verdict: "info", active: 0, latest: { code: "U4", duration_s: 90, age_s: 10800, stop_unknown: true } }),
  "U4 · unclear");
assert.equal(ui.value({ id: "fault", verdict: "info", active: null, latest: { code: "U4", duration_s: 90 } }),
  "U4 · Unknown");
assert.equal(ui.value({ id: "flow", verdict: "ok", evidence: "observation" }), "MEASURED");

// The card renders no header summary badge; per-row verdicts carry the state, and unrelated
// metadata cannot turn it into a health score. Pure observations never get a fake assessment denominator.
context.S.status = { health: {
  assessable: 4, evaluated: 2, available: 8,
  span_s: 3600, source_age_s: 5, source_fresh: true, full_span: false,
  checks: [{ ...dhw, verdict: "info" }, pressure, cycling, { id: "fault", verdict: "info", active: 0 }],
} };
let card = ui.card();
assert.doesNotMatch(card, /section-badge/);
assert.match(card, /model:health_pressure/);
assert.match(card, /model:health_dhw_loss/);
assert.doesNotMatch(card, /2\/4 checks|checks assessed/);
assert.match(card, /class="vrow-val checkup-val warn"/);
assert.doesNotMatch(card, /All clear|healthy|8 values|health score/);
context.S.status.health = { assessable: 0, evaluated: 0,
  checks: [{ id: "flow", verdict: "ok", evidence: "observation", min_l_min: 8.4 }] };
card = ui.card();
assert.match(card, /model:health_flow/, "flow check belongs in the Diagnosis card");
context.S.status.health = { assessable: 0, evaluated: 0,
  checks: [{ id: "dhw_loss", verdict: "ok", evidence: "observation", max_k_h: 2.1, windows: 2 }] };
assert.match(ui.card(), /model:health_dhw_loss/, "dhw_loss check belongs in the Diagnosis card");
context.S.status.health = { persist: "unknown",
  checks: [{ id: "cycling", verdict: "unavailable" }] };
for (const lang of locales) {
  const message = ui.text(lang, "sys.nodata");
  card = ui.card();
  assert.ok(card.includes(message), `${lang}: unreadable snapshot shows the localized empty state`);
  assert.doesNotMatch(card, /health_cycling|N\/A|NaN/);
}
ui.setLang("en");
context.S.status.health = { checks: [cycling, { ...dhw, verdict: "warn" }, { ...pressure, verdict: "warn" }] };
assert.doesNotMatch(ui.card(), /section-badge/);
context.S.status.health = { checks: [{ id: "fault", verdict: "ok", active: 0 }] };
assert.doesNotMatch(ui.card(), /section-badge/);
context.S.status.health = { checks: [collecting] };
assert.doesNotMatch(ui.card(), /section-badge/);
context.S.status.health.checks = [{ id: "future_check", verdict: "warn", opaque: "<must-not-render>" }];
assert.equal(ui.card(), "");

// The qualified heating population owns the value and its exact areas.
const exactWindows = {
  t0: Math.floor(1791880000 / 3600) * 3600 - 23 * 3600, slot_s: 300,
  hour_masks: Array.from({ length: 24 }, (_, i) => i === 23 ? 0b101 : 0), locations_missing: false,
};
const heatingFlowCheck = { ...hydronicFlow, verdict: "unavailable", min_l_min: 0,
  hydronic: { ...hydronicFlow.hydronic, current: false }, minimum_windows: exactWindows };
context.S.status = {
  hp: { connected: false },
  diagnostics: { enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a"] },
  health: { source: "x10a", status: "unavailable", source_fresh: false, persist: "flash", checks: [heatingFlowCheck] },
};
assert.equal(ui.card(false), "", "a heating observation cannot create a separate flow card");
assert.equal(ui.flowReport().source, "x10a");
assert.equal(ui.flowReport().minimum, 7.5, "retained heating minimum is independent of the pump-run value");
assert.equal(ui.flowReport().windows, exactWindows);
for (const lang of locales) {
  ui.setLang(lang);
  const brief = ui.flowBrief(ui.flowReport());
  for (const key of ["check.flow.lowest", "check.flow.runup"])
    assert.ok(brief.includes(escapeText(ui.text(lang, key))), lang + "/" + key + " is visible");
  assert.ok(brief.includes("X10A"));
  assert.doesNotMatch(brief, /check\.flow\.|NaN|Infinity|undefined|Water spread/);
}
ui.setLang("en");
for (const patch of [{ method: 1 }, { method: 3 }, { confirmed: false }, { dated: false }, { samples: 0 },
  { first_evidence_unix_s: null }, ...[null, "5.9", 0, -1, NaN, Infinity].map(min => ({ flow_l_min: { min } }))]) {
  context.S.status.health.checks = [{ ...heatingFlowCheck, hydronic: { ...heatingFlowCheck.hydronic, ...patch } }];
  assert.equal(ui.flowReport().minimum, null, "unadmitted heating evidence has no minimum");
  assert.equal(ui.flowReport().windows, null);
  assert.ok(ui.flowBrief(ui.flowReport()).includes(ui.text("en", "check.flow.waiting")));
}
for (const windows of [null, { ...exactWindows, t0: exactWindows.t0 + 1 },
  { ...exactWindows, slot_s: 60 }, { ...exactWindows, hour_masks: exactWindows.hour_masks.map(() => 4096) }]) {
  context.S.status.health.checks = [{ ...heatingFlowCheck, minimum_windows: windows }];
  assert.equal(ui.flowReport().minimum, 7.5, "old numeric observations remain available");
  assert.equal(ui.flowReport().windows, null, "old or malformed times cannot mark a chart");
  assert.ok(ui.flowBrief(ui.flowReport()).includes(ui.text("en", "check.flow.locations_missing")));
}
context.S.status.health.checks = [heatingFlowCheck];
context.S.status.diagnostics.enabled = false;
assert.equal(ui.flowReport(), null, "disabled diagnostics hide the flow report");
context.S.status.diagnostics.enabled = true;
context.S.status.health.persist = "unknown";
assert.equal(ui.flowReport(), null, "unreadable persistence hides the flow report");
context.S.status.health = { source: "modbus", status: "ok", checks: [heatingFlowCheck] };
assert.equal(ui.flowReport().source, "modbus");
assert.equal(ui.flowReport().minimum, null, "Modbus has no qualified X10A heating minimum");
assert.equal(ui.flowReport().windows, null);
assert.ok(ui.flowBrief(ui.flowReport()).includes(ui.text("en", "check.flow.unavailable")));
const modbusMinimum = { source: "modbus", reason: "observed", min_l_min: 8.2, minimum_windows: exactWindows };
context.S.status.health.source = "x10a";
const setHeatingMinimum = heating_minimum => {
  context.S.status.health.checks = [{ ...heatingFlowCheck, heating_minimum }];
};
setHeatingMinimum(modbusMinimum);
assert.equal(ui.flowReport().source, "modbus", "the heating minimum gets its source independently of other diagnoses");
assert.equal(ui.flowReport().minimum, 8.2, "the selected Modbus result replaces the legacy X10A fields");
assert.equal(ui.flowReport().windows, exactWindows, "windows belong to the selected result");
for (const lang of locales) {
  ui.setLang(lang);
  assert.ok(ui.flowBrief(ui.flowReport()).includes(" · Modbus"), `${lang} identifies the fallback source`);
  setHeatingMinimum({ ...modbusMinimum, reason: "unsupported" });
  assert.equal(ui.flowReport().minimum, null, "unsupported input cannot expose an old minimum");
  assert.equal(ui.flowReport().windows, null);
  assert.ok(ui.flowBrief(ui.flowReport()).includes(escapeText(ui.text(lang, "check.flow.unavailable"))));
  setHeatingMinimum(modbusMinimum);
}
ui.setLang("en");
context.S.status.health.source = "modbus";
setHeatingMinimum({ ...modbusMinimum, source: "x10a", min_l_min: 7.5 });
assert.equal(ui.flowReport().source, "x10a", "an admitted X10A minimum survives a Modbus diagnosis preference");
assert.equal(ui.flowReport().minimum, 7.5);
setHeatingMinimum({ ...modbusMinimum, reason: "collecting" });
assert.equal(ui.flowReport().minimum, null);
assert.ok(ui.flowBrief(ui.flowReport()).includes(ui.text("en", "check.flow.waiting")));
setHeatingMinimum({ ...modbusMinimum, minimum_windows: null });
assert.equal(ui.flowReport().windows, null, "Modbus records cannot borrow X10A locations");
assert.equal(ui.flowReport().locationsMissing, true);
for (const selected of [null, { ...modbusMinimum, source: "sensor" }, { ...modbusMinimum, reason: "unknown" }]) {
  setHeatingMinimum(selected);
  assert.equal(ui.flowReport(), null, "absent or unrecognized selection cannot reuse a legacy result");
}
setHeatingMinimum(modbusMinimum);
context.S.otaCached = true;
assert.equal(ui.flowReport(), null, "cached OTA status cannot publish a flow diagnostic");
context.S.otaCached = false;
context.S.transportUnavailable = "status";
assert.equal(ui.flowReport(), null, "a failed status poll hides obsolete diagnostic evidence");
context.S.transportUnavailable = null;
context.S.status.health = { status: "ok", persist: "fresh", checks: [] };
assert.equal(ui.flowReport(), null, "a firmware frame without a flow report omits the diagnosis");

// Every shipped language must have dynamic copies for the changed states, not English fallback keys.
for (const lang of locales) {
  ui.setLang(lang);
  for (const [payload, key, report] of [
    [cycling, "short"], [normalCycling, "normal"], [fewHeatingRuns, "few"],
    [cyclingCensored, "waiting"], [partialModeCycling, "waiting"],
    [noModeCycling, "class_unavailable"], [stopOnlyCycling, "unavailable"],
    [normalCycling, "stale", staleReport],
  ]) {
    assert.ok(Object.hasOwn(ui.copy[lang], "check.cycling." + key),
      "missing " + lang + "/" + key + " assessment translation");
    hasAssessment(ui.detail(payload, true, report), lang, key);
  }
  const purpose = ui.detail(cyclingCensored);
  assert.match(purpose, new RegExp(escapeText(ui.text(lang, "check.cycling.total_24h", "≥" + ui.text(lang, "check.starts", 18))).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(purpose, /checkup-cycling-grid|check\.cycling\.|checkup-stop-box|undefined|NaN|Infinity/);
  const briefHtml = ui.dhwBrief({
    source: "x10a", maxRate: 1.2, timeline: null, blocked: false, unsupported: false, stale: true,
  }, false);
  for (const key of ["check.dhw.maximum", "check.dhw.locations_missing", "check.dhw.stale"]) {
    assert.ok(briefHtml.includes(escapeText(ui.text(lang, key))), `${lang}: DHW brief missing ${key}`);
  }
  assert.doesNotMatch(briefHtml, /check\.dhw\.|undefined|NaN|Infinity/);
  const localizedDefrost = ui.detail(defrost, true, partialReport);
  assert.doesNotMatch(localizedDefrost,
    /check\.defrost\.|undefined|NaN|Infinity/, `missing or misleading ${lang} defrost copy`);
  for (const c of [pressure, cycling, defrost, partialModeCycling,
      { id: "fault", verdict: "info", active: 0 },
      { id: "fault", verdict: "info", active: null, reason: "source_stale" }]) {
    assert.doesNotMatch(ui.detail(c, false, { span_s: 3600, source_age_s: 900, source_fresh: false }),
                       /check\.detail\.|undefined|NaN|Infinity/, `missing or misleading ${lang} copy`);
  }
}
ui.setLang("de");
assert.match(ui.detail(cycling), /≥18 Starts in den letzten 24 Stunden\./);
assert.match(ui.detail(cycling), /Die Heizläufe sind im Schnitt kurz\./);
assert.match(ui.detail(normalCycling), /Die Heizläufe dauern im Schnitt lang genug\./);
assert.doesNotMatch(ui.detail(cycling), /checkup-cycling-grid|Kontext beim Stopp|90 %|im Mittel unter 10 min/);
assert.match(ui.dhwBrief({
  source: "x10a", maxRate: 1.2, timeline: null, blocked: false, unsupported: false, stale: false,
}, true), /Stärkste Speicherauskühlung · X10A.*1,2 °C\/h/);
assert.match(ui.detail({ id: "fault", verdict: "info", active: 0 }), /weder Ursache noch Behebung/);
assert.equal(ui.metric({ id: "flow", verdict: "ok", min_l_min: 6.5 }), "6,5 l/min");
assert.equal(ui.value({ id: "fault", verdict: "ok", active: 0 }), "");
assert.equal(ui.value({ id: "fault", verdict: "warn", active: 1, latest: { code: "7H-01", duration_s: 120, age_s: 0 } }),
  "7H-01 · seit 2 min");
assert.equal(ui.value({ id: "fault", verdict: "info", active: 0, latest: { code: "U4", duration_s: 90, age_s: 10800 } }),
  "U4 · vor 3 h");
assert.equal(ui.value({ ...cycling, starts: 19 }), "≥19");

const descriptionContext = {};
vm.runInNewContext(`${i18nSource}${explanationSource}; this.model = MODEL_DESCRIPTIONS;
  this.modelDe = MODEL_DESCRIPTION_I18N.de;`, Object.assign(descriptionContext, context));
const allCheckupCopy = [
  ...Object.values(ui.copy).flatMap(c => Object.entries(c).filter(([k]) => k.startsWith("check.")).map(([,v]) => String(v))),
  ...Object.entries(descriptionContext.model).filter(([k]) => k.startsWith("health_")).map(([,v]) => JSON.stringify(v)),
  ...Object.entries(descriptionContext.modelDe).filter(([k]) => k.startsWith("health_")).map(([,v]) => JSON.stringify(v)),
].join("\n");
for (const pattern of [/Alles in Ordnung/i, /\bAll clear\b/i, /\bhealthy\b|\bhealth status\b/i,
  /\bAnlage (?:ist )?(?:gesund|in Ordnung)\b/i, /cleared on its own|von selbst.*verschwunden/i])
  assert.doesNotMatch(allCheckupCopy, pattern, "diagnosis copy must remain bounded");
assert.doesNotMatch(allCheckupCopy, /each window=maximum|jedes Fenster=Maximum/);
assert.doesNotMatch(explanationSource, /action\.label|b\.action/);
for (const id of ["fault", "dhw_loss", "cycling", "defrost", "pressure", "flow", "heater", "retries"]) {
  const d = descriptionContext.model[`health_${id}`];
  const translated = descriptionContext.modelDe[`health_${id}`];
  for (const [lang,c] of [["en",d],["de",{ what: translated[0], normal: translated[1] }]]) {
    assert.ok(`${c.what} ${c.normal || ""}`.length <= 520, `${id} ${lang} explainer length`);
    assert.ok(!("action" in c), `${id} ${lang} must not invent an action`);
  }
}
const model = descriptionContext.model;
assert.doesNotMatch(model.health_dhw_loss.what, /tank inspector/);
assert.match(model.health_dhw_loss.what, /tank sensor R5T/);
assert.match(model.health_dhw_loss.normal, /Windows ≥0\.8 K\/h are highlighted on the tank chart/);
assert.match(model.health_dhw_loss.normal, /one point in a stratified tank, not measured tank energy/);
assert.match(model.health_dhw_loss.normal, /suggest possible causes without proving one or ruling out other losses/);
for (const copy of [model.health_cycling.what, model.health_cycling.normal,
  ...descriptionContext.modelDe.health_cycling]) {
  assert.ok(copy.length <= 265, "cycling help must fit in a short paragraph");
  assert.doesNotMatch(copy, /≥|90 ?%|Daikin|\bOFF\b|\bON\b/);
}
assert.match(model.health_defrost.what, /removes frost from the outdoor unit/);
assert.match(descriptionContext.modelDe.health_defrost[0], /entfernt die Anlage Reif von der Außeneinheit/);
assert.match(JSON.stringify(model.health_pressure), /Chart guide:.*>1\.0 bar.*≤1\.0 bar.*≤0\.5 bar.*60 continuous seconds/);
assert.match(JSON.stringify(model.health_flow), /Not nominal flow or proof of part load/);
assert.ok(!("normal" in model.health_retries), "health_retries must not carry a generic Normal block");
assert.match(JSON.stringify(model.health_retries), /when stopped or at compressor-state boundaries/);
assert.match(JSON.stringify(model.health_retries), /gaps and resets are ignored/);
assert.match(JSON.stringify(model.health_retries), /Stable counters cannot rule out limiting/);
assert.doesNotMatch(JSON.stringify(model.health_retries), /with the compressor running|bei laufendem Verdichter/);

// Execute the real card/body builders. Generic diagnoses retain three ordered blocks in each
// locale. Cycling adds completed runs and its lazy 24-hour chart around the same explanation.
const renderedContext = vm.createContext({
  S: {
    descOpen: new Set(), faultCodes: new Set(), faultSnapKeys: null, faultHoverIdx: null,
    hist: new Map(), histPin: new Map(), histHidden: new Map(), histEpoch: 0,
  },
  document: { getElementById: () => null },
  localStorage: { getItem: () => "en", setItem: () => {} }, navigator: { language: "en" },
});
vm.runInContext(`${i18nSource}${dashboardSource}${explanationSource}
  this.rendered = {
    model: modelDescRow,
    card: checkupCardHtml,
    detail: checkupDetailHtml,
    rowHistory: checkupRowHistoryHtml,
    histCacheKey,
    value: () => descBodyHtml(DESCRIPTIONS.find(d => d.normal)),
    lang: (value) => { LANG = value; },
  };`, renderedContext);
for (const lang of locales) {
  renderedContext.rendered.lang(lang);
  for (const id of Object.keys(model).filter(id => id.startsWith("health_"))) {
    for (const verdict of ["ok", "info", "warn", "collecting", "unavailable"]) {
      const c = { ...pressure, id: id.slice(7), verdict };
      const body = renderedContext.rendered.detail(c, false, partialReport);
      const diagnosis = renderedContext.rendered.model(id, "Diagnosis", "NOTE", { bodyHtml: body });
      if (id === "health_fault") {
        assert.ok(body.startsWith('<div class="checkup-fault-panel" data-checkup-fault><div class="checkup-fault-hero">'),
          `${lang}/${id}: panel wraps hero first`);
        assert.ok(!body.includes(ui.text(lang, "normal.label")),
          `${lang}/${id}: must not render a generic Normal block`);
        assert.doesNotMatch(body, /check\.fault_/);
      } else if (id === "health_retries") {
        assert.ok(body.startsWith('<div class="checkup-retries-panel" data-checkup-retries><div class="checkup-retries-hero">'),
          `${lang}/${id}: panel wraps hero first`);
        assert.ok(!body.includes(ui.text(lang, "normal.label")),
          `${lang}/${id}: must not render a generic Normal block`);
        assert.doesNotMatch(body, /check\.retry_/);
        const chipCount = (body.match(/data-retry-counter="/g) || []).length;
        assert.equal(chipCount, verdict === "unavailable" ? 0 : 5,
          `${lang}/${id}/${verdict}: expected monitored counter chips`);
      } else if (id === "health_cycling") {
        assert.match(diagnosis, /checkup-cycling-assessment/);
        const normal = `<span class="vdesc-n">${ui.text(lang, "normal.label")}</span>`;
        assert.ok(body.startsWith('<div class="checkup-diagnosis-brief checkup-cycling-state">'),
          `${lang}/${id}: starts with value and current-state section`);
        assert.doesNotMatch(body, /checkup-cycling-explain|checkup-cycling-grid|checkup-cycling-bursts/,
          `${lang}/${id}: omits removed completed-runs grid and explain block`);
        assert.ok(body.includes(`<div class="vdesc-p checkup-cycling-normal">${normal}`),
          `${lang}/${id}: ends with localized Normal section`);
        assert.ok(body.indexOf("checkup-cycling-state") < body.indexOf("checkup-cycling-normal"),
          `${lang}/${id}: preserves ordered cycling layout`);
        assert.ok(!diagnosis.includes("<!--desc-chart-->"),
          `${lang}/${id}: descAccordion strips chart slot marker when no chart is mounted`);
        assert.doesNotMatch(diagnosis, /checkup-stop-box|checkup-cycling-chart|data-checkup-hours/);
      } else if (id === "health_retries") {
        assert.equal((diagnosis.match(/class="vdesc-p"/g) || []).length, 3, `${lang}/${id}/${verdict}`);
        assert.ok(body.startsWith('<div class="vdesc-p"><span class="vdesc-n">'), `${lang}/${id}: value first`);
        assert.ok(body.includes(`<span class="vdesc-n">${ui.text(lang, "normal.label")}</span>`),
                  `${lang}/${id}: Normal block`);
      } else {
        assert.ok(body.includes("checkup-diagnosis-brief") || body.includes(`<span class="vdesc-n">${ui.text(lang, "normal.label")}</span>`),
          `${lang}/${id}/${verdict}: structured diagnosis detail`);
      }
      assert.doesNotMatch(body, /undefined|NaN|check\.detail\.|check\.fault_/);
    }
  }
  if (["en", "de"].includes(lang)) {
    assert.match(renderedContext.rendered.model("max_alloc", "Memory", "20 kB"),
                 /<span class="vdesc-n">Normal:<\/span>/);
    assert.match(renderedContext.rendered.value(), /<span class="vdesc-n">Normal:<\/span>/);
  }
}

ui.setLang("en");
const modbusChecks = [
  { id: "fault", verdict: "ok", observed_s: 3600 },
  { id: "pressure", verdict: "unavailable", observed_s: 0 },
  { id: "defrost", verdict: "unavailable", observed_s: 0 },
  { id: "retries", verdict: "unavailable", observed_s: 0 },
  { id: "flow", verdict: "ok", observed_s: 3600 },
  { id: "heater", verdict: "ok", observed_s: 3600 },
  { id: "cycling", verdict: "ok", observed_s: 3600 },
  { id: "dhw_loss", verdict: "ok", observed_s: 3600 },
];
context.S.status = {
  diagnostics: { enabled: true, source: "modbus", effective_source: "modbus", available_sources: ["modbus"] },
  health: { source: "modbus", status: "ok", persist: "no_record", source_fresh: true, checks: modbusChecks },
  refrigerant_service: { state: "observing", continuous_s: 60, samples: 6 },
};
let cardHtml = ui.card(true);
assert.match(cardHtml, /Plant diagnostics · 24 h · Modbus</);
for (const shown of ["health_fault", "health_dhw_loss", "health_cycling", "health_flow", "health_heater"])
  assert.ok(cardHtml.includes(shown), `Modbus card must render ${shown}`);
for (const hidden of ["health_defrost", "health_pressure", "health_retries", "refrigerant_service"])
  assert.ok(!cardHtml.includes(hidden), `Modbus card must hide ${hidden}`);

// Diagnosis card includes all eight checks on X10A without rendering a header summary badge.
context.S.status = {
  diagnostics: { enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a"] },
  health: {
    source: "x10a", status: "info", persist: "fresh", source_fresh: true,
    checks: [
      { id: "fault", verdict: "ok", active: 0, observed_s: 3600 },
      { id: "dhw_loss", verdict: "warn", max_k_h: 4.5, windows: 4, observed_s: 14400 },
      { id: "cycling", verdict: "ok", starts: 2, observed_s: 3600 },
      { id: "defrost", verdict: "ok", count: 0, observed_s: 3600 },
      { id: "pressure", verdict: "ok", current_bar: 1.5, observed_s: 3600 },
      { id: "flow", verdict: "info", min_l_min: 10.2, observed_s: 60 },
      { id: "heater", verdict: "ok", buh_s: 0, bsh_s: 0, observed_s: 3600 },
      { id: "retries", verdict: "ok", seen: false, observed_s: 3600 },
    ],
  },
};
cardHtml = ui.card(true);
for (const shown of ["health_fault", "health_dhw_loss", "health_cycling", "health_defrost", "health_pressure", "health_flow", "health_heater", "health_retries"])
  assert.ok(cardHtml.includes(shown), `X10A Diagnosis card must include ${shown}`);
assert.ok(cardHtml.includes("DHW tank cooling") && cardHtml.includes("Electric heaters"),
  "X10A Diagnosis card must label dhw_loss and heater rows");
assert.doesNotMatch(cardHtml, /section-badge/,
  "Diagnosis card renders no header summary badge");

context.S.status.health.checks[2].verdict = "info";
cardHtml = ui.card(true);
assert.doesNotMatch(cardHtml, /section-badge/);
assert.match(cardHtml, /class="vrow-val checkup-val warn">/,
  "visible cycling info carries its own row verdict without a card badge");

for (const idx of [0, 2, 3, 6]) context.S.status.health.checks[idx].verdict = "collecting";
cardHtml = ui.card(true);
assert.doesNotMatch(cardHtml, /section-badge/);
assert.match(cardHtml, /class="vrow-val checkup-val dim">CHECKING</,
  "collecting checks carry their own dimmed row state without a card badge");

context.S.status.diagnostics = { enabled: true, source: "modbus", effective_source: "modbus", available_sources: ["modbus"] };
context.S.status.health.source = "modbus";
context.S.status.health.checks = modbusChecks.map((c) =>
  c.id === "flow" ? { id: "flow", verdict: "unavailable", observed_s: 0, hydronic: hydronicFlow.hydronic } : c);
cardHtml = ui.card(true);
assert.ok(!cardHtml.includes("health_flow"), "Altherma 4 Modbus mode must hide unavailable flow row");
assert.doesNotMatch(ui.detail({ ...hydronicFlow, secondary_supply: { delta_k: -2.5, duration_s: 15, samples: 4, zone_context: "unknown" } }, false,
                               { source: "modbus", source_fresh: true }),
                    /Water spread:|Pump command:|Evidence dates:|Hourly buckets:|Supply temperature difference/);
context.S.status.health.checks = modbusChecks.map((c) =>
  c.id === "flow" ? { id: "flow", verdict: "unavailable", observed_s: 0, hydronic: hydronicFlow.hydronic } : c);
assert.ok(!ui.card(false).includes("health_flow"),
          "offline Modbus card with unavailable flow must not become visible via X10A hydronic history");

context.S.status.diagnostics = { enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a", "modbus"] };
context.S.status.health = { source: "x10a", status: "ok", persist: "no_record", source_fresh: true, checks: modbusChecks };
assert.match(ui.card(true), /Plant diagnostics · 24 h · X10A</);

context.S.status.diagnostics.available_sources = ["x10a"];
assert.match(ui.card(true), /Plant diagnostics · 24 h</);

const mbBrief = ui.dhwBrief({
  source: "modbus", maxRate: 1.5, timeline: null, blocked: false, unsupported: false, stale: true,
}, false);
assert.ok(mbBrief.includes("Modbus"));
assert.ok(mbBrief.includes(ui.text("en", "check.dhw.stale")));
assert.ok(mbBrief.includes(ui.text("en", "check.dhw.locations_missing")));
assert.doesNotMatch(mbBrief, /X10A|HomeHub/);
assert.equal(ui.ready({
  diagnostics: { enabled: true, effective_source: "x10a" },
  hp: { connected: false }, modbus: { connected: false },
  health: { source: "x10a", covered_s: 3600, available: 7, persist: "fresh" },
}), true, "retained X10A history must stay visible when X10A disconnects");
assert.equal(ui.ready({
  diagnostics: { enabled: true, effective_source: "modbus" },
  hp: { connected: false }, modbus: { connected: false },
  health: { source: "modbus", covered_s: 3600, available: 5, persist: "fresh" },
}), true, "retained Modbus history must stay visible when Modbus disconnects");
assert.equal(ui.ready({
  diagnostics: { enabled: true, effective_source: "modbus" },
  hp: { connected: false }, modbus: { connected: false },
  health: { source: "modbus", covered_s: 0, available: 5, persist: "fresh" },
}), true, "confirmed Modbus capabilities must stay visible across transient disconnects");
assert.equal(ui.ready({
  diagnostics: { enabled: true, effective_source: "x10a" },
  hp: { connected: false }, modbus: { connected: false },
  health: { source: "x10a", covered_s: 0, available: 0, persist: "fresh" },
}), false, "disconnected X10A with no retained window stays hidden");
assert.equal(ui.ready({
  diagnostics: { enabled: true, effective_source: "modbus" },
  hp: { connected: false }, modbus: { connected: false },
  health: { source: "modbus", covered_s: 0, available: 0, persist: "fresh" },
}), false, "disconnected Modbus with no retained window stays hidden");
assert.equal(ui.ready({
  diagnostics: { enabled: true, effective_source: "modbus" },
  hp: { connected: false }, modbus: { connected: false },
  health: { source: "modbus", covered_s: 0, available: 0, persist: "unknown" },
}), true, "unreadable restore must remain visible instead of hiding the card");

// Redesigned Unit fault row: healthy stays quiet (empty value + ariaValue), active/past surface
// code + duration (without duplicating -XX subcodes), expanded view places hero -> chart ->
// hidden-by-default newest-first table -> what explainer, and omits any generic Normal target.
{
  ui.setLang("en");
  renderedContext.rendered.lang("en");
  const unixEnd = 1791900000;
  const faultCheck = {
    id: "fault", verdict: "warn", evidence: "manufacturer", active: 1, observed_s: 3600,
    latest: {
      code: "7H-01", base_code: "7H", subcode: 1, state: "fault", unit: "outdoor",
      ongoing: true, stop_unknown: false, age_s: 0, duration_s: 120,
      start_unix_s: unixEnd - 120, secondary_code: "U4", secondary_state: "warning",
    },
    timeline: {
      unix_s: unixEnd, window_end_s: 86400, observed_end_s: 86400, boot_s: 86400, live: true,
      segments: [
        { t: 0, k: "gap" },
        { t: 80000, k: "ok" },
        { t: 81000, k: "warn", c: "U4", b: "U4", u: "outdoor" },
        { t: 81600, k: "ok" },
        { t: 86280, k: "err", c: "7H-01", b: "7H", sub: 1, u: "outdoor", sc: "U4", sk: "warn" },
      ],
    },
  };
  context.S.status = {
    health: { source: "x10a", status: "warn", persist: "fresh", source_fresh: true, checks: [faultCheck] },
  };
  const cardActive = ui.card();
  assert.match(cardActive, /7H-01 · for 2 min/);
  assert.doesNotMatch(cardActive, /7H-01-01/);
  const detailEn = renderedContext.rendered.detail(faultCheck, true, { source: "x10a", source_fresh: true });
  assert.doesNotMatch(detailEn, /Normal:|7H-01-01|check\.fault_/);
  assert.ok(detailEn.indexOf("checkup-fault-hero") < detailEn.indexOf("checkup-fault-chart"));
  assert.ok(detailEn.indexOf("checkup-fault-chart") < detailEn.indexOf("checkup-fault-table-wrap\" hidden"));
  assert.ok(detailEn.indexOf("checkup-fault-table-wrap") < detailEn.indexOf("Shows error and warning codes"));
  const tableSlice = detailEn.slice(detailEn.indexOf("<table"));
  assert.ok(tableSlice.indexOf('data-fault-code="7H-01"') < tableSlice.indexOf('data-fault-code="U4"'),
    "fault table rows must render newest-first");
  assert.equal((detailEn.match(/checkup-fault-table-wrap" hidden/g) || []).length, 1,
    "fault table must remain hidden until filtered or bar-tapped");

  const okWithoutFaults = {
    id: "fault", verdict: "ok", evidence: "manufacturer", active: 0, observed_s: 3600,
    timeline: {
      unix_s: unixEnd, window_end_s: 86400, observed_end_s: 86400, boot_s: 86400, live: true,
      segments: [{ t: 0, k: "gap" }, { t: 82800, k: "ok" }],
    },
  };
  context.S.status.health = {
    source: "x10a", status: "ok", persist: "fresh", source_fresh: true,
    checks: [okWithoutFaults],
  };
  const cardOk = ui.card();
  assert.match(cardOk, /data-desc="model:health_fault"[^>]*aria-label="[^"]*None active"/);
  assert.match(cardOk, /<span class="vrow-val checkup-val ok"><\/span>/);

  renderedContext.S.faultCodes.add("U4");
  renderedContext.S.faultSnapKeys = new Set(["0"]);
  const detailOk = renderedContext.rendered.detail(okWithoutFaults, true, { source: "x10a", source_fresh: true });
  assert.match(detailOk, /checkup-fault-hero/);
  assert.match(detailOk, /checkup-fault-boundary/);
  assert.doesNotMatch(detailOk, /checkup-fault-chart|checkup-fault-track|checkup-fault-table-wrap/);
  assert.equal(renderedContext.S.faultCodes.size, 0, "stale fault chip filter clears when 24h has no fault");
  assert.equal(renderedContext.S.faultSnapKeys, null, "stale bar snap selection clears when 24h has no fault");

  const latchedOnly = {
    id: "fault", verdict: "info", evidence: "manufacturer", active: 0, saved: 1, observed_s: 3600,
    timeline: {
      unix_s: unixEnd, window_end_s: 86400, observed_end_s: 86400, boot_s: 86400, live: true,
      segments: [{ t: 0, k: "gap" }, { t: 82800, k: "ok" }],
    },
  };
  const detailLatched = renderedContext.rendered.detail(latchedOnly, true, { source: "x10a", source_fresh: true });
  assert.match(detailLatched, /Stored fault flag reported by the heat pump/);
  assert.doesNotMatch(detailLatched, /checkup-fault-chart|checkup-fault-track|checkup-fault-table-wrap/);

  const pastFaultCheck = {
    id: "fault", verdict: "info", evidence: "manufacturer", active: 0, observed_s: 86400,
    latest: {
      code: "U4", base_code: "U4", state: "warning", unit: "outdoor",
      ongoing: false, stop_unknown: false, age_s: 3600, duration_s: 300,
      start_unix_s: unixEnd - 3900, end_unix_s: unixEnd - 3600,
    },
    timeline: {
      unix_s: unixEnd, window_end_s: 86400, observed_end_s: 86400, boot_s: 86400, live: true,
      segments: [
        { t: 0, k: "ok" },
        { t: 82500, k: "warn", c: "U4", b: "U4", u: "outdoor" },
        { t: 82800, k: "ok" },
      ],
    },
  };
  const detailPast = renderedContext.rendered.detail(pastFaultCheck, true, { source: "x10a", source_fresh: true });
  assert.match(detailPast, /checkup-fault-chart/);
  assert.match(detailPast, /checkup-fault-table-wrap/);

  // Healthy with 0 s observed omits hero completely instead of showing bare "None active" / "keine".
  const okZeroObserved = { id: "fault", verdict: "ok", evidence: "manufacturer", active: 0, observed_s: 0 };
  const detailZero = renderedContext.rendered.detail(okZeroObserved, true, { source: "x10a", source_fresh: true });
  assert.doesNotMatch(detailZero, /checkup-fault-hero|None active/);
  assert.match(detailZero, /checkup-fault-boundary/);

  // Healthy with observed_s: 0 falls back to timeline non-gap observed duration.
  const okTimelineFallback = {
    id: "fault", verdict: "ok", evidence: "manufacturer", active: 0, observed_s: 0,
    timeline: okWithoutFaults.timeline,
  };
  const detailFallback = renderedContext.rendered.detail(okTimelineFallback, true, { source: "x10a", source_fresh: true });
  assert.match(detailFallback, /No fault or warning reported in 1 h of 24 h observation\./);

  // Unobserved start (index 0 or preceded by gap) and unobserved stop use lower-bound ≥ durations
  // and "unclear" start/stop across hero, chips, tooltip, and table.
  const boundedFaultCheck = {
    id: "fault", verdict: "warn", evidence: "manufacturer", active: 1, observed_s: 36000,
    latest: {
      code: "7H-01", base_code: "7H", subcode: 1, state: "fault", unit: "outdoor",
      ongoing: true, start_unknown: true, stop_unknown: false, age_s: 28920, duration_s: 28920,
      start_unix_s: unixEnd - 28920,
    },
    timeline: {
      unix_s: unixEnd, window_end_s: 86400, observed_end_s: 86400, boot_s: 86400, live: true,
      segments: [
        { t: 0, k: "gap" },
        { t: 10000, k: "ok" },
        { t: 12000, k: "warn", c: "U4", b: "U4", u: "outdoor" },
        { t: 12600, k: "gap" },
        { t: 57480, k: "err", c: "7H-01", b: "7H", sub: 1, u: "outdoor" },
      ],
    },
  };
  context.S.status.health = { source: "x10a", status: "warn", persist: "fresh", source_fresh: true, checks: [boundedFaultCheck] };
  assert.match(ui.card(), /7H-01 · ≥ 8 h 2 min/);
  const detailBounded = renderedContext.rendered.detail(boundedFaultCheck, true, { source: "x10a", source_fresh: true });
  assert.match(detailBounded, /Start: unclear · Stop: active · Duration: ≥ 8 h 2 min/);
  assert.match(detailBounded, /data-fault-chip="7H-01"[^>]*><i[^>]*><\/i><span class="mono">7H-01<\/span><span class="num">· ≥ 8 h 2 min<\/span>/);
  assert.match(detailBounded, /data-fault-chip="U4"[^>]*><i[^>]*><\/i><span class="mono">U4<\/span><span class="num">· ≥ 10 min<\/span>/);
  assert.match(detailBounded, /data-fault-tip="7H-01 \([^)]+\) · ≥ 8 h 2 min"/);
  assert.match(detailBounded, /<tr data-fault-row-ep="1" data-fault-code="7H-01"[^>]*>.*?<td class="num">unclear<\/td><td class="num">active<\/td><td class="num">≥ 8 h 2 min<\/td><\/tr>/);
  assert.match(detailBounded, /<tr data-fault-row-ep="0" data-fault-code="U4"[^>]*>.*?<td class="num">≥ 10 min<\/td><\/tr>/);

  ui.setLang("de");
  renderedContext.rendered.lang("de");
  const detailZeroDe = renderedContext.rendered.detail(okZeroObserved, true, { source: "x10a", source_fresh: true });
  assert.doesNotMatch(detailZeroDe, /checkup-fault-hero|\bkeine\b/);
  assert.match(ui.card(), /7H-01 · ≥ 8 h 2 min/);
  assert.equal(ui.value({ id: "fault", verdict: "info", active: 0, latest: { code: "U4", duration_s: 600, age_s: 1200, stop_unknown: true } }),
    "U4 · unklar");
  ui.setLang("en");
  renderedContext.rendered.lang("en");

  // Diagnosis-card 24h flow chart (model:health_flow): single source only (active diagnosis
  // source first, otherwise X10A with Modbus fallback), keeping value-list / schematic dual-source
  // comparisons unchanged.
  const prevStatus = renderedContext.S.status;
  try {
    const now = Date.now();
    const ring = (unit, v) => ({ at: now, gen: 1, dt: 300, unit, b0: 1, held: [], v });
    renderedContext.S.status = {
      hp: { connected: true },
      modbus: { enabled: true, connected: true, host: "hub", port: 502, unit_id: 1 },
      diagnostics: { enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a", "modbus"] },
      history: {
        epoch: 1,
        rows: [{ id: "flow", label: "Flow sensor" }],
        modbus_rows: [{ id: "flow", label: "Flow rate" }],
      },
      health: {
        status: "ok", source: "x10a", source_fresh: true, persist: "fresh",
        checks: [{ id: "flow", verdict: "ok", heating_minimum: { source: "x10a", reason: "observed", min_l_min: 11 } }],
      },
    };
    renderedContext.S.hist.set("flow", ring("l/min", [110, 120]));
    renderedContext.S.hist.set(renderedContext.rendered.histCacheKey("flow", "modbus"), ring("L/min", [105, 115]));

    const flowX10a = renderedContext.rendered.rowHistory("model:health_flow", "flow", "l/min", "Min. flow");
    assert.match(flowX10a, /vhist-line"/);
    assert.doesNotMatch(flowX10a, /vhist-line mb|data-hist-series=/);
    const cardX10a = renderedContext.rendered.card();
    assert.match(cardX10a, /data-desc="model:health_flow"[^>]*data-trend="flow"[^>]*data-trend-source="x10a"/);

    renderedContext.S.status.health.source = "modbus";
    renderedContext.S.status.diagnostics.effective_source = "modbus";
    renderedContext.S.status.health.checks[0].heating_minimum.source = "modbus";
    const flowMb = renderedContext.rendered.rowHistory("model:health_flow", "flow", "l/min", "Min. flow");
    assert.match(flowMb, /vhist-line mb/);
    assert.doesNotMatch(flowMb, /vhist-line"/);
    const cardMb = renderedContext.rendered.card();
    assert.match(cardMb, /data-desc="model:health_flow"[^>]*data-trend="flow"[^>]*data-trend-source="modbus"/);

    // X10A down falls back to Modbus even when diagnosis source prefers x10a or heating_minimum is unset.
    renderedContext.S.status.hp.connected = false;
    renderedContext.S.status.health.source = "x10a";
    renderedContext.S.status.diagnostics.effective_source = "x10a";
    renderedContext.S.status.health.checks[0].heating_minimum = null;
    assert.match(renderedContext.rendered.rowHistory("model:health_flow", "flow", "l/min", "Min. flow"), /vhist-line mb/);
    assert.match(renderedContext.rendered.card(), /data-desc="model:health_flow"[^>]*data-trend="flow"[^>]*data-trend-source="modbus"/);
  } finally {
    renderedContext.S.status = prevStatus;
    renderedContext.S.hist.clear();
  }

  for (const lang of locales) {
    renderedContext.rendered.lang(lang);
    ui.setLang(lang);
    const localizedDetail = renderedContext.rendered.detail(faultCheck, true, { source: "x10a", source_fresh: true });
    assert.ok(!localizedDetail.includes(ui.text(lang, "normal.label")),
      `${lang} expanded fault view must omit Normal:`);
    assert.doesNotMatch(localizedDetail, /undefined|NaN|check\.fault_|7H-01-01/);
  }
  ui.setLang("en");
  renderedContext.rendered.lang("en");
}

// Exercise the real browser fixture's cleanup scope without launching any browser on the host.
{
  assert.equal(cyclingPollStopped(null, false), true);
  assert.equal(cyclingPollStopped(null, true), false, "an in-flight request with no timer is not stopped");
  assert.equal(cyclingPollStopped(17, false), false);
  assert.equal(cyclingPollStopped(17, true), false);
  const supervisor = fs.mkdtempSync(path.join(os.tmpdir(), "daikin-cycling-slot-"));
  const lock = path.join(supervisor, "cycling-appearance.lock");
  try {
    let finishClose;
    let firstClosed = false;
    const closing = new Promise(resolve => { finishClose = resolve; });
    const first = withChromiumAppearanceSlot(lock, () => {}, async () => {
      await closing;
      firstClosed = true;
      return true;
    });
    const second = withChromiumAppearanceSlot(lock, () => {
      assert.equal(firstClosed, true, "the next Chromium launch waits for the previous browser to exit");
    }, () => true);
    finishClose();
    await Promise.all([first, second]);
    assert.equal(fs.existsSync(lock), false, "successful close releases the slot");
    const launchError = new Error("no browser handle after a failed start");
    await assert.rejects(withChromiumAppearanceSlot(lock, () => { throw launchError; }, () => false),
      error => error === launchError);
    assert.ok(fs.existsSync(lock), "failed startup must keep the slot when cleanup is unconfirmed");
    fs.rmdirSync(lock);
    const closeError = new Error("browser still owns resources");
    await assert.rejects(withChromiumAppearanceSlot(lock, () => {}, () => { throw closeError; }),
      error => error === closeError);
    assert.ok(fs.existsSync(lock), "failed close must keep the slot until supervisor cancellation");
  } finally {
    fs.rmSync(supervisor, { recursive: true, force: true });
  }
  const order = [];
  assert.equal(await withCyclingCleanup(async () => 26,
    async () => order.push("browser"), async () => order.push("parent-focus")), 26);
  assert.deepEqual(order, ["browser", "parent-focus"]);
  for (const phase of ["matrix assertion", "pause wait"]) {
    const primary = new Error(phase), cleanup = new Error("browser close");
    const attempted = [];
    await assert.rejects(withCyclingCleanup(async () => { throw primary; },
      async () => { attempted.push("browser"); throw cleanup; },
      async () => attempted.push("parent-focus")), error => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [primary, cleanup]);
        return true;
      });
    assert.deepEqual(attempted, ["browser", "parent-focus"]);
    await assert.rejects(withCyclingCleanup(async () => { throw primary; }, async () => {}),
      error => error === primary, "a lone original error must retain its identity");
  }
  const cleanupOnly = new Error("parent focus");
  await assert.rejects(withCyclingCleanup(async () => {}, async () => { throw cleanupOnly; }),
    error => error === cleanupOnly, "a lone cleanup failure must not be hidden");
}

// Checkup enum matrix: exercise all verdict/edge combinations across cycling (heating burst
// details & generic fallback finding), defrost (all outdoor sources, equality vs range, routes), fault,
// dhw_loss (blocked, candidate/settling, rate, stale), heater, retries, and flow.
{
  ui.setLang("en");
  const spaceBurstTimeline = {
    unix_s: 1791900000, window_end_s: 86400, observed_end_s: 86400, boot_s: 86400, live: true, run_edges: true,
    records: [
      [1, 1],
      [79260, 5], [79260, 3], [79560, 1], [79560, 6],
      [79800, 5], [79800, 3], [80100, 1], [80100, 6],
    ].map(([at, kind]) => at * 8 + kind),
  };
  const spaceBurstCheck = {
    id: "cycling", verdict: "ok", evidence: "measured", starts: 2, observed_s: 86400, required_s: 86400,
    timeline: spaceBurstTimeline,
    run_contexts: [
      { at: 79260, mode: "space", start_kind: "normal", stop: 79560, stop_kind: "normal" },
      { at: 79800, mode: "space", start_kind: "request_on", stop: 80100, stop_kind: "normal" },
    ],
  };
  const spaceReport = ui.burstReport(spaceBurstCheck, { source: "x10a" });
  const spaceDetails = ui.hourDetails(hourSlotFor(spaceReport, 79200), spaceReport);
  assert.match(spaceDetails, /mode-dot space"[^>]*title="Heating"/);
  assert.match(spaceDetails, /Short heating burst:.*2 short heating runs/);
  assert.match(spaceDetails, /checkup-run-table has-cause has-burst/);
  assert.equal((spaceDetails.match(/is-burst-run/g) || []).length, 2);

  // Cycling selection grouping: single-hour bursts, multi-hour cross-boundary bursts, transitive
  // burst chains, adjacent distinct bursts, and burst-row marking alongside neighboring DHW runs.
  {
    const mkSlot = (ageH, secFrom) => ({
      ageH, secFrom, secTo: secFrom + 3600,
      unixFrom: 1791900000 - (86400 - secFrom), unixTo: 1791900000 - (86400 - (secFrom + 3600)),
      x: (23 - ageH) * 10, width: 10, leftPct: (23 - ageH) * 4, widthPct: 4,
    });
    const rawSlots = Array.from({ length: 10 }, (_, idx) => mkSlot(9 - idx, 50400 + idx * 3600));
    const grouped = ui.selectionGroups(rawSlots, {
      bursts: [
        { id: "iso", start: 50600, stop: 51500 },      // fits inside ageH=9 [50400..54000)
        { id: "cross2", start: 57200, stop: 58300 },   // crosses ageH=8 [54000..57600) & ageH=7 [57600..61200)
        { id: "adjA", start: 61500, stop: 62500 },     // strictly in ageH=6 [61200..64800)
        { id: "adjB", start: 65000, stop: 66000 },     // strictly in ageH=5 [64800..68400)
        { id: "chainA", start: 71700, stop: 72400 },   // crosses ageH=4 [68400..72000) & ageH=3 [72000..75600)
        { id: "chainB", start: 75200, stop: 76000 },   // crosses ageH=3 [72000..75600) & ageH=2 [75600..79200)
      ],
    });
    assert.deepEqual(
      Array.from(grouped, g => ({ ages: [...g.ages], isBurst: g.isBurst, burstIds: [...g.burstIds], width: g.width })),
      [
        { ages: [9], isBurst: true, burstIds: ["iso"], width: 10 },
        { ages: [8, 7], isBurst: true, burstIds: ["cross2"], width: 20 },
        { ages: [6], isBurst: true, burstIds: ["adjA"], width: 10 },
        { ages: [5], isBurst: true, burstIds: ["adjB"], width: 10 },
        { ages: [4, 3, 2], isBurst: true, burstIds: ["chainA", "chainB"], width: 30 },
        { ages: [1], isBurst: false, burstIds: [], width: 10 },
        { ages: [0], isBurst: false, burstIds: [], width: 10 },
      ],
      "cyclingSelectionGroups merges only transitively overlapping burst hours while keeping separate bursts distinct",
    );

    const mixedTimeline = {
      unix_s: 1791900000, window_end_s: 86400, observed_end_s: 86400, boot_s: 86400, live: true, run_edges: true,
      records: [
        [1, 1],
        [71400, 5], [71400, 3], [71660, 1], [71660, 6],
        [72600, 5], [72600, 3], [72850, 1], [72850, 6],
        [73800, 5], [73800, 4], [74700, 1], [74700, 6],
      ].map(([at, kind]) => at * 8 + kind),
    };
    const mixedCheck = {
      id: "cycling", verdict: "info", evidence: "heuristic", starts: 3, observed_s: 86400, required_s: 86400,
      timeline: mixedTimeline,
      run_contexts: [
        { at: 71400, mode: "space", start_kind: "request_on", stop: 71660, stop_kind: "request_withdrawal" },
        { at: 72600, mode: "space", start_kind: "request_on", stop: 72850, stop_kind: "request_withdrawal" },
        { at: 73800, mode: "dhw", start_kind: "normal", stop: 74700, stop_kind: "normal" },
      ],
    };
    const mixedReport = ui.burstReport(mixedCheck, { source: "x10a" });
    const twoHourGroup = {
      ageH: 4, ageTo: 3, ages: [4, 3], hoursCount: 2, isBurst: true,
      secFrom: 68400, secTo: 75600, unixFrom: 1791900000 - 18000, unixTo: 1791900000 - 10800,
    };
    const mixedHeader = ui.hourHeader(new Intl.DateTimeFormat("en", { dateStyle: "short", timeStyle: "short" }),
      twoHourGroup, ui.hourSummary(twoHourGroup, mixedReport), mixedReport);
    assert.match(mixedHeader, /3 starts · 2 short heating runs/, "multi-hour header totals all starts and burst runs");
    const mixedHtml = ui.hourDetails(twoHourGroup, mixedReport);
    assert.equal((mixedHtml.match(/is-burst-run/g) || []).length, 2,
      "only the two burst runs carry .is-burst-run in X10A table");
    assert.match(mixedHtml, /mode-dot dhw/, "neighboring DHW context run remains visible in chronological table");

    const mbReport = ui.burstReport({ ...mixedCheck, run_contexts: undefined }, { source: "modbus" });
    const mbHtml = ui.hourDetails(twoHourGroup, mbReport);
    assert.match(mbHtml, /checkup-run-table has-burst/);
    assert.equal((mbHtml.match(/is-burst-run/g) || []).length, 2,
      "only the two burst runs carry .is-burst-run in Modbus table");

    // Drag-to-select 1-hour-snapped range logic: cyclingRangeSlot, cyclingHourIndex, live preview,
    // commitCyclingDrag, live-poll preservation, pointercancel rollback, tap inside/outside, and stepping.
    {
      const dragView = {
        id: "comp_rps", source: "x10a", scope: "x10a", dt: 300, t0: 1791900000 - 86400,
        v: Array(289).fill(180), series: [{ source: "x10a", v: Array(289).fill(180), offset: 0, raw: { expired: 0, v: Array(289).fill(180) } }],
      };
      const dragSlots = [
        { ageH: 5, secFrom: 64800, secTo: 68400, unixFrom: 1791900000 - 21600, unixTo: 1791900000 - 18000, x: 50, width: 10, leftPct: 50, widthPct: 10 },
        { ageH: 4, secFrom: 68400, secTo: 72000, unixFrom: 1791900000 - 18000, unixTo: 1791900000 - 14400, x: 60, width: 10, leftPct: 60, widthPct: 10 },
        { ageH: 3, secFrom: 72000, secTo: 75600, unixFrom: 1791900000 - 14400, unixTo: 1791900000 - 10800, x: 70, width: 10, leftPct: 70, widthPct: 10 },
        { ageH: 2, secFrom: 75600, secTo: 79200, unixFrom: 1791900000 - 10800, unixTo: 1791900000 - 7200, x: 80, width: 10, leftPct: 80, widthPct: 10 },
        { ageH: 1, secFrom: 79200, secTo: 82800, unixFrom: 1791900000 - 7200, unixTo: 1791900000 - 3600, x: 90, width: 10, leftPct: 90, widthPct: 10 },
      ];
      const dragGroups = ui.selectionGroups(dragSlots, mixedReport);
      assert.deepEqual(Array.from(dragGroups, g => Array.from(g.ages)), [[5], [4, 3], [2], [1]]);
      const span = ui.rangeSlot(dragSlots.slice(1, 4), mixedReport, false);
      assert.equal(span.ageH, 4);
      assert.deepEqual(Array.from(span.ages), [4, 3, 2]);
      assert.equal(span.isBurst, true);
      assert.equal(span.width, 30);

      const mkNode = (clsList = [], dataset = {}) => {
        const attrs = new Map();
        const set = new Set(clsList);
        return {
          dataset,
          style: {},
          classList: {
            add: c => set.add(c),
            remove: c => set.delete(c),
            contains: c => set.has(c),
            toggle: (c, force) => { const on = force === undefined ? !set.has(c) : !!force; if (on) set.add(c); else set.delete(c); return on; },
          },
          toggleAttribute: (name, force) => { if (force) attrs.set(name, ""); else attrs.delete(name); },
          hasAttribute: name => attrs.has(name),
          setAttribute: (name, val) => attrs.set(name, String(val)),
          getAttribute: name => attrs.get(name) ?? null,
          removeAttribute: name => { attrs.delete(name); if (name.startsWith("data-")) delete dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())]; },
        };
      };
      const mkPlot = (isState = false) => {
        const ov = mkNode(["vhist-cycling-sel"]);
        ov.toggleAttribute("hidden", true);
        const colNodes = dragGroups.map(g => mkNode(["vhist-cycling-hour-col", ...(g.isBurst ? ["is-burst"] : [])], {
          cyclingHour: String(g.ageH), cyclingHours: g.ages.join(","),
        }));
        const hint = { hidden: false };
        const strong = { textContent: "" };
        const detail = { innerHTML: "" };
        const readout = {
          hidden: true,
          classList: mkNode(["vhist-cycling-readout"]).classList,
          querySelector: sel => sel === "strong" ? strong : sel === ".vhist-cycling-detail" ? detail : null,
        };
        const card = {
          querySelector: sel => sel === ".vhist-cycling-hint" ? hint : sel === ".vhist-cycling-readout" ? readout : null,
        };
        const plot = {
          dataset: { hist: isState ? "compressor_state" : "comp_rps", source: isState ? "modbus" : "x10a", cyclingScope: isState ? "modbus" : "x10a" },
          getBoundingClientRect: () => ({ left: 0, width: isState ? 100 : 320, top: 0, height: 88 }),
          closest: sel => sel === ".vhist" ? card : null,
          releasePointerCapture: () => {},
          querySelector: sel => {
            if (sel === ".vhist-cycling-sel") return ov;
            if (sel === ".vhist-cross.vhist-live") return { hidden: false };
            return null;
          },
          querySelectorAll: sel => {
            if (sel === "[data-cycling-hour]") return colNodes;
            if (sel === "[data-cycling-hour].selected") return colNodes.filter(n => n.classList.contains("selected"));
            return [];
          },
        };
        return { plot, ov, colNodes, hint, readout, strong, detail };
      };

      const { plot, ov, colNodes, hint, readout } = mkPlot(false);
      ui.setStatus({
        hp: { connected: true, values: 10 },
        diagnostics: { enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a"] },
        history: { rows: [{ id: "comp_rps", unit: "rps" }], dt: 300, cap: 288, epoch: 1 },
        health: { source: "x10a", source_fresh: true, checks: [{ ...mixedCheck, timeline: mixedTimeline }] },
      });
      ui.state.hist.set("comp_rps", {
        ok: true, id: "comp_rps", source: "x10a", epoch: 1, dt: 300, b0: 1,
        t0: dragView.t0, v: dragView.v,
      });

      // ClientX mapping onto hours: test cyclingHourIndex across left/right edges.
      assert.equal(ui.hourIndex(plot, dragSlots, false, 320 * (55 / 320)), 0);
      assert.equal(ui.hourIndex(plot, dragSlots, false, 320 * (95 / 320)), 4);

      // Simulate right-to-left drag across ageH=1 -> ageH=2 (non-burst -> blue range).
      const ptr = { plot, id: 1, x: 300, y: 20, hours: dragSlots, groups: dragGroups, report: mixedReport, isState: false, startIdx: 4, endIdx: 4, dragging: false };
      assert.equal(ui.drag(plot, ptr, 295, false), false, "<= 8px pointer jitter stays a tap");
      assert.equal(ui.drag(plot, ptr, 320 * (85 / 320), false), true, "> 8px drag activates range preview");
      assert.equal(ptr.dragging, true);
      assert.equal(ov.classList.contains("selected"), true, "cyclingDrag preview highlights overlay live");
      assert.equal(ov.classList.contains("is-burst"), false, "non-burst dragged span stays blue");
      assert.equal(ov.hasAttribute("hidden"), false, "overlay SVG hidden attribute cleared");
      assert.equal(ov.dataset.cyclingRange, "2,1", "right-to-left drag orders selected hours chronologically");
      assert.equal(readout.hidden, true, "readout waits until pointer release");
      assert.equal(ui.state.cyclingSelection, null, "S.cyclingSelection is not mutated mid-drag");

      // Simulate pointercancel rollback before release: pre-drag selection stays intact and clickHold resets.
      ui.state.trendPointer = ptr;
      ui.state.scrub = "comp_rps";
      ui.state.clickHold = true;
      let renders = 0;
      const savedRenderCards = ui.setRenderCards(() => { ++renders; });
      ui.scrubEnd(plot);
      assert.equal(ui.state.clickHold, false, "dragging pointercancel clears clickHold immediately");
      assert.equal(ui.state.cyclingSelection, null, "pointercancel preserves pre-drag selection");
      assert.equal(renders, 1);
      ui.setRenderCards(() => {});
      void savedRenderCards;

      // Commit non-burst multi-hour drag [2, 1], then check partial burst slice [4] and live poll survival.
      assert.equal(ui.drag(plot, ptr, 320 * (85 / 320), true), true);
      assert.deepEqual({
        ageH: ui.state.cyclingSelection.ageH,
        ages: Array.from(ui.state.cyclingSelection.ages),
        burstIds: Array.from(ui.state.cyclingSelection.burstIds),
        scope: ui.state.cyclingSelection.scope,
        range: ui.state.cyclingSelection.range,
      }, { ageH: 2, ages: [2, 1], burstIds: [], scope: "x10a", range: true });
      assert.equal(readout.hidden, false);
      assert.equal(hint.hidden, true);
      assert.equal(colNodes.some(n => n.classList.contains("selected")), false, "multi-hour range uses overlay rather than single group column");

      // Stepping ArrowLeft from multi-hour range [2, 1] enters left neighbor group [4, 3].
      assert.equal(ui.stepHour(plot, "ArrowLeft"), true);
      assert.equal(ui.state.cyclingSelection.ageH, 4);
      assert.deepEqual(Array.from(ui.state.cyclingSelection.ages), [4, 3]);

      // Drag single partial hour [4] inside Burst 2 ([4, 3]) -> stays range: true & amber isBurst.
      const partialPtr = { plot, id: 2, x: 65, y: 20, hours: dragSlots, groups: dragGroups, report: mixedReport, isState: false, startIdx: 1, endIdx: 1, dragging: true };
      ui.drag(plot, partialPtr, 65, true);
      assert.equal(ui.state.cyclingSelection.range, true, "partial slice of 2-hour burst preserves range flag");
      assert.deepEqual(Array.from(ui.state.cyclingSelection.ages), [4]);
      assert.equal(ov.classList.contains("is-burst"), true, "partial burst range carries amber .is-burst");

      // Live poll re-render (cyclingChartChrome) must keep dragged range [5,4] without snapping back to [4,3].
      ui.state.cyclingSelection = { ageH: 5, ages: [5, 4], burstIds: [mixedReport.bursts[0].id], scope: "x10a", range: true };
      const chrome = ui.chartChrome(dragView, { ...mixedReport, scope: "x10a" }, false);
      assert.match(chrome.hourHtml, /class="vhist-cycling-sel selected is-burst"[^>]*data-cycling-range="5,4"/,
        "live poll re-render preserves dragged burst-overlapping range instead of snapping to burst group");
      assert.doesNotMatch(chrome.hourHtml, /vhist-cycling-hour-col is-burst selected/,
        "live poll re-render does not highlight underlying burst group when range:true is active");

      // Tap inside active dragged range [5,4] clears selection immediately.
      ui.selectHour(plot, ((23 - 5 + 0.5) / 24) * 320);
      assert.equal(ui.state.cyclingSelection, null, "short tap inside active dragged range clears selection");
      assert.equal(readout.hidden, true);
      assert.equal(hint.hidden, false);

      // Select [5,4], then tap outside on ageH=1 -> switches to hour 1.
      ui.state.cyclingSelection = { ageH: 5, ages: [5, 4], burstIds: [mixedReport.bursts[0].id], scope: "x10a", range: true };
      ui.selectHour(plot, ((23 - 1 + 0.5) / 24) * 320);
      assert.deepEqual(Array.from(ui.state.cyclingSelection.ages), [1], "short tap outside dragged range switches to tapped hour");
      // Also verify lazy init inside cyclingDrag (when pointer starts without pre-populated hours).
      const lazyPtr = { plot, id: 9, x: ((23 - 1 + 0.5) / 24) * 320, y: 20 };
      assert.equal(ui.drag(plot, lazyPtr, ((23 - 2 + 0.5) / 24) * 320, false), true, "cyclingDrag initializes hours/startIdx lazily past 8px");
      assert.equal(lazyPtr.dragging, true);
      assert.equal(ov.dataset.cyclingRange, "2,1");
      ui.clearSelection(plot);
      context.renderCards = () => {};
      ui.state.hist.clear();
    }
  }
  assert.equal(ui.value({ id: "cycling", verdict: "unavailable", starts: 2 }), "N/A");
  assert.equal(ui.value({ id: "cycling", verdict: "collecting", starts: null }), "CHECKING");
  assert.equal(ui.value({ id: "cycling", verdict: "ok", starts: 0 }), "0");
  assert.equal(ui.value({ id: "cycling", verdict: "warn", starts: 14 }), "≥14");

  // fault: every verdict + active combination with and without latest fault code.
  assert.equal(ui.value({ id: "fault", verdict: "unavailable" }), "N/A");
  assert.equal(ui.value({ id: "fault", verdict: "collecting", active: 1 }), "CHECKING");
  assert.equal(ui.value({ id: "fault", verdict: "ok", active: 0 }), "");
  assert.equal(ui.value({ id: "fault", verdict: "ok", active: null }), "Unknown");
  assert.equal(ui.value({ id: "fault", verdict: "info", active: 1 }), "Warning active");
  assert.equal(ui.value({ id: "fault", verdict: "info", active: 0 }), "Previously active");
  assert.equal(ui.value({ id: "fault", verdict: "info", active: null }), "Past · unknown");
  assert.equal(ui.value({ id: "fault", verdict: "warn", active: 1 }), "Fault active");
  assert.ok(ui.value({ id: "fault", verdict: "warn", active: 1, latest: { code: "E5", duration_s: 60 } }).includes("E5"));
  assert.ok(ui.value({ id: "fault", verdict: "info", active: 0, latest: { code: "U4", age_s: 120 } }).includes("U4"));
  assert.ok(ui.value({ id: "fault", verdict: "info", active: null, latest: { code: "H9" } }).includes("H9"));

  // dhw_loss brief matrix: blocked, waiting, unavailable, low rate (< 0.8), high rate + stale + Modbus header.
  const blockedModbus = ui.dhwBrief({ source: "modbus", maxRate: null, blocked: true, unsupported: false, stale: false }, false);
  assert.ok(blockedModbus.includes("DHW tank cooling · Modbus") && blockedModbus.includes(ui.text("en", "check.dhw.no_window")));
  const waitModbus = ui.dhwBrief({ source: "modbus", maxRate: null, blocked: false, unsupported: false, stale: false }, false);
  assert.ok(waitModbus.includes("DHW tank cooling · Modbus") && waitModbus.includes(ui.text("en", "check.dhw.waiting")));
  const unavailX10a = ui.dhwBrief({ source: "x10a", maxRate: null, blocked: false, unsupported: true, stale: false }, false);
  assert.ok(unavailX10a.includes("DHW tank cooling · X10A") && unavailX10a.includes(ui.text("en", "check.status.unavailable")));
  const lowBrief = ui.dhwBrief({ source: "x10a", maxRate: 0.4, blocked: false, unsupported: false, stale: false }, false);
  assert.ok(lowBrief.includes("0.4 °C/h") && !lowBrief.includes(ui.text("en", "check.dhw.locations_missing")));
  const staleHighBrief = ui.dhwBrief({ source: "modbus", maxRate: 2.5, blocked: false, unsupported: false, stale: true }, true);
  assert.ok(staleHighBrief.includes("2.5 °C/h") && staleHighBrief.includes("Modbus") &&
    staleHighBrief.includes(ui.text("en", "check.dhw.stale")) &&
    !staleHighBrief.includes(ui.text("en", "check.dhw.locations_missing")));

  // retries and flow edge inputs.
  assert.equal(ui.value({ id: "retries", verdict: "info", seen: true }), "Increase");
  assert.equal(ui.value({ id: "retries", verdict: "ok", seen: false }), "No increase");
  assert.equal(ui.value({ id: "retries", verdict: "collecting", seen: null }), "CHECKING");
  {
    const okDetail = ui.detail({ id: "retries", verdict: "ok", evidence: "experimental", seen: 0, observed_s: 21600, counters: [] }, false, { source: "x10a", source_fresh: true });
    assert.ok(okDetail.includes("6 h"));
    assert.equal((okDetail.match(/data-retry-counter="/g) || []).length, 5);
    assert.equal((okDetail.match(/retry-chip is-seen/g) || []).length, 0);

    const seenDetail = ui.detail({ id: "retries", verdict: "info", evidence: "experimental", seen: 1, observed_s: 7200, counters: ["high_pressure", "discharge_temp", "unknown_future"] }, false, { source: "x10a", source_fresh: true });
    assert.ok(seenDetail.includes("2 h"));
    assert.equal((seenDetail.match(/retry-chip is-seen/g) || []).length, 2);
    assert.match(seenDetail, /class="retry-chip is-seen" data-retry-counter="discharge_temp"[^>]*>[^<]*<i class="retry-dot"[^>]*><\/i>Discharge temp\. ↑<\/span>/);
    assert.match(seenDetail, /class="retry-chip is-seen" data-retry-counter="high_pressure"[^>]*>[^<]*<i class="retry-dot"[^>]*><\/i>High pressure ↑<\/span>/);
    assert.doesNotMatch(seenDetail, /unknown_future/);
    assert.ok(!seenDetail.includes(ui.text("en", "check.retry_counters_legacy")));

    for (const legacy of [
      { id: "retries", verdict: "info", evidence: "experimental", seen: 1, observed_s: 7200 },
      { id: "retries", verdict: "info", evidence: "experimental", seen: 1, observed_s: 7200, counters: [] },
    ]) {
      const legacyDetail = ui.detail(legacy, false, { source: "x10a", source_fresh: true });
      assert.ok(legacyDetail.includes(ui.text("en", "check.retry_counters_legacy")));
      assert.equal((legacyDetail.match(/retry-chip is-seen/g) || []).length, 0);
    }

    const collectDetail = ui.detail({ id: "retries", verdict: "collecting", evidence: "experimental", observed_s: 0 }, false, { source: "x10a", source_fresh: true });
    assert.ok(collectDetail.includes(ui.text("en", "check.retry_hero_collecting")));
    assert.equal((collectDetail.match(/data-retry-counter="/g) || []).length, 5);

    const unavailDetail = ui.detail({ id: "retries", verdict: "unavailable", evidence: "experimental", observed_s: 0 }, false, { source: "x10a", source_fresh: true });
    assert.ok(unavailDetail.includes(ui.text("en", "check.detail.unavailable")));
    assert.equal((unavailDetail.match(/data-retry-counter="/g) || []).length, 0);

    const staleDetail = ui.detail({ id: "retries", verdict: "ok", evidence: "experimental", seen: 0, observed_s: 3600, reason: "source_stale", counters: [] }, false, { source: "x10a", source_fresh: false, source_age_s: 45 });
    assert.ok(staleDetail.includes(ui.text("en", "check.detail.source_stale")));
    assert.ok(staleDetail.includes("45 s"));
  }
  assert.equal(ui.value({ id: "flow", verdict: "ok", min_l_min: 13.4 }), "13.4 l/min");
  assert.equal(ui.value({ id: "flow", verdict: "collecting", min_l_min: null }), "CHECKING");
}

// BUH & BSH heater diagnostics moved into the BUH and BSH inspectors: /status.health still
// carries the heater observation + X10A context, while checkupCardHtml() omits health_heater and
// the browser derives per-channel inspector briefs. Bind category IDs to the shared C++ serializer.
{
  const heaterPayloadSource = fs.readFileSync(
    new URL("../main/logic/heater_context_payload.hpp", import.meta.url), "utf8");
  const heaterCategories = ["emergency", "error", "defrost_recovery", "dhw_route", "silent",
    "cold_outdoor", "mild_outdoor", "compressor_off", "quiet_mild_heating"];
  for (const id of heaterCategories) assert.ok(heaterPayloadSource.includes(`"${id}"`), id);
  assert.equal(ui.text("en", "check.heater_context.categories").split("|").length, heaterCategories.length);

  const heaterChannel = (patch = {}) => ({
    supported: true, on_s: 0, union_s: 0, overlap_s: 0,
    unknown_context_s: 0, unclassified_s: 0, readable_s: 3600, saturated: false,
    quiet_mild_notice: false,
    categories: Object.fromEntries(heaterCategories.map(id =>
      [id, { supported: true, positive_s: 0, evaluable_on_s: 0, positive_samples: 0 }])),
    ...patch,
  });
  const makeHeaterContext = (patch = {}) => ({
    confirmed: true, dated: true, coverage_partial: true,
    restore_pending: false, persistence_pending: false, archive_incomplete: false,
    clock_uncertain: false, storage_loss: false, dropped: 0,
    buh: heaterChannel(), bsh: heaterChannel(),
    ...patch,
  });
  const setHeaterStatus = (checkPatch = {}, healthPatch = {}, diagPatch = {}, extra = {}) => {
    const check = {
      id: "heater", verdict: "ok", evidence: "observation",
      buh_s: 0, bsh_s: 0, buh_observed_s: 3600, bsh_observed_s: 3600,
      ...checkPatch,
    };
    context.S.status = {
      diagnostics: { enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a"], ...diagPatch },
      health: { source: "x10a", status: "ok", persist: "fresh", source_fresh: true, ...healthPatch, checks: [check] },
      ...extra,
    };
  };
  const savedState = {
    status: context.S.status,
    otaCached: context.S.otaCached,
    transportUnavailable: context.S.transportUnavailable,
  };
  try {
    ui.setLang("en");
    assert.equal(ui.heaterBrief(null), "");
    assert.equal(ui.heaterReport("other"), null);
    assert.equal(ui.heaterReport(null), null);

    // Gating: disabled diagnostics, OTA cache, transport unavailable, persist unknown, missing check, invalid source -> null.
    setHeaterStatus();
    context.S.status.diagnostics.enabled = false;
    assert.equal(ui.heaterReport("buh"), null, "disabled diagnostics must hide heater report");
    setHeaterStatus();
    context.S.otaCached = true;
    assert.equal(ui.heaterReport("buh"), null, "otaCached must hide heater report");
    context.S.otaCached = false;
    context.S.transportUnavailable = "status";
    assert.equal(ui.heaterReport("buh"), null, "transportUnavailable=status must hide heater report");
    context.S.transportUnavailable = null;
    setHeaterStatus({}, { persist: "unknown" });
    assert.equal(ui.heaterReport("buh"), null, "persist=unknown must hide heater report");
    context.S.status.health.checks = [{ id: "fault", verdict: "ok" }];
    assert.equal(ui.heaterReport("buh"), null, "missing heater check must return null");
    setHeaterStatus({}, { source: "env3" }, { effective_source: "env3" });
    assert.equal(ui.heaterReport("buh"), null, "unsupported source must return null");

    // Card inclusion in both X10A and Modbus modes.
    setHeaterStatus({ buh_s: 120, bsh_s: 60 }, { source: "x10a" }, { source: "x10a", effective_source: "x10a" });
    const x10aHeaterCard = ui.card(true);
    assert.ok(x10aHeaterCard.includes("health_heater") && x10aHeaterCard.includes("BUH 2 min") && x10aHeaterCard.includes("BSH 1 min"));
    setHeaterStatus({ buh_s: 120, bsh_s: 60 }, { source: "modbus" }, { source: "modbus", effective_source: "modbus" });
    const modbusHeaterCard = ui.card(true);
    assert.ok(modbusHeaterCard.includes("health_heater") && !modbusHeaterCard.includes("BUH 2 min") && modbusHeaterCard.includes("BSH 1 min"));

    // Waiting state (null runtime, no context) + archive_incomplete & source_stale notes.
    setHeaterStatus({
      verdict: "collecting", buh_s: null, bsh_s: null, buh_observed_s: null,
      context: makeHeaterContext({ archive_incomplete: true }),
    }, { source_fresh: false });
    const waitingRep = ui.heaterReport("buh");
    assert.equal(waitingRep.runtimeText, null);
    assert.equal(waitingRep.archiveIncomplete, true);
    assert.equal(waitingRep.stale, true);
    const waitingBrief = ui.heaterBrief(waitingRep);
    assert.ok(waitingBrief.includes(ui.text("en", "check.heater_insp.waiting")));
    assert.ok(waitingBrief.includes(ui.text("en", "check.heater_insp.archive_incomplete")));
    assert.ok(waitingBrief.includes(ui.text("en", "check.heater_insp.stale")));
    assert.doesNotMatch(waitingBrief, /checkup-diagnosis-result/);

    // Zero runtime with observed_s coverage, dropped > 0, and reason=source_stale.
    setHeaterStatus({
      buh_s: 0, buh_observed_s: 7200, reason: "source_stale",
      context: makeHeaterContext({ dropped: 3 }),
    });
    const zeroRep = ui.heaterReport("buh");
    assert.equal(zeroRep.isZero, true);
    assert.equal(zeroRep.observedS, 7200);
    assert.equal(zeroRep.archiveIncomplete, true);
    assert.equal(zeroRep.stale, true);
    const zeroBrief = ui.heaterBrief(zeroRep);
    assert.match(zeroBrief, /Reported ON time \(24 h\) · X10A<\/span><strong class="num">0 min<\/strong>/);
    assert.ok(zeroBrief.includes(ui.text("en", "check.heater_insp.zero_cov", "2 h")));
    assert.ok(zeroBrief.includes(ui.text("en", "check.heater_insp.archive_incomplete")));
    assert.ok(zeroBrief.includes(ui.text("en", "check.heater_insp.stale")));
    assert.ok(zeroBrief.includes(ui.text("en", "check.heater_insp.limit")));

    // Active runtime with overlapping categories: high-signal priority, positive_s desc, top-3 cap, <1 s, saturated, quiet_mild_notice.
    const ctxOverlapping = makeHeaterContext();
    ctxOverlapping.buh = heaterChannel({
      on_s: 600, quiet_mild_notice: true,
      categories: {
        emergency: { supported: true, positive_s: 0, evaluable_on_s: 600, positive_samples: 1 }, // <1 s, high-signal first
        error: { supported: true, positive_s: 15, evaluable_on_s: 600, positive_samples: 2 }, // high-signal second
        quiet_mild_heating: { supported: true, positive_s: 90, evaluable_on_s: 600, positive_samples: 3 }, // high-signal third
        silent: { supported: true, positive_s: 500, evaluable_on_s: 600, positive_samples: 10 }, // larger duration, capped out by 3 high-signal
        defrost_recovery: { supported: true, positive_s: 300, evaluable_on_s: 600, positive_samples: 5 },
      },
    });
    setHeaterStatus({ buh_s: 600, context: ctxOverlapping });
    const overlapRep = ui.heaterReport("buh");
    assert.deepEqual(Array.from(overlapRep.activeContexts.map(c => c.id)),
      ["emergency", "error", "quiet_mild_heating"]);
    assert.equal(overlapRep.activeContexts[0].subSecond, true);
    const overlapBrief = ui.heaterBrief(overlapRep);
    assert.match(overlapBrief, /Reported ON time \(24 h\) · X10A<\/span><strong class="num">10 min<\/strong>/);
    assert.ok(overlapBrief.includes("Co-occurred with: emergency flag (&lt;1 s), error status (&lt;1 min), Silent Mode + mild heating (1 min)."));
    assert.ok(overlapBrief.includes(escapeText(ui.text("en", "check.heater_context.notice"))));
    assert.ok(!overlapBrief.includes("Silent Mode flag"));
    assert.doesNotMatch(overlapBrief, /OK|WARNING|kWh/);

    // Non-high-signal sorting by positive_s desc + tie-break + top-3 cap + saturated lower bounds.
    const ctxSaturated = makeHeaterContext();
    ctxSaturated.bsh = heaterChannel({
      on_s: 900, saturated: true,
      categories: {
        mild_outdoor: { supported: true, positive_s: 120, positive_samples: 4 },
        dhw_route: { supported: true, positive_s: 120, positive_samples: 4 }, // beats mild_outdoor on tie-break
        compressor_off: { supported: true, positive_s: 300, positive_samples: 6 },
        silent: { supported: true, positive_s: 200, positive_samples: 5 },
        cold_outdoor: { supported: true, positive_s: 0, positive_samples: 1 }, // positive_s:0 with saturated=true is NOT subSecond
      },
    });
    setHeaterStatus({ bsh_s: 900, context: ctxSaturated });
    const satRep = ui.heaterReport("bsh");
    assert.deepEqual(Array.from(satRep.activeContexts.map(c => c.id)),
      ["compressor_off", "silent", "dhw_route"]);
    const satBrief = ui.heaterBrief(satRep);
    assert.ok(satBrief.includes("Co-occurred with: compressor reported stopped (≥5 min), Silent Mode flag (≥3 min), hot-water route (≥2 min)."));

    // Unclassified / unknown context (hasOnNoCategory: on_s > 0 or on_samples > 0 without active categories).
    setHeaterStatus({
      buh_s: 120, buh_observed_s: 3600,
      context: makeHeaterContext({ buh: heaterChannel({ on_s: 120 }) }),
    });
    const unclassRep = ui.heaterReport("buh");
    assert.equal(unclassRep.hasOnNoCategory, true);
    assert.ok(ui.heaterBrief(unclassRep).includes(ui.text("en", "check.heater_insp.active_unclassified_cov", "1 h")));
    setHeaterStatus({
      buh_s: null, buh_observed_s: null,
      context: makeHeaterContext({ buh: heaterChannel({ on_samples: 2 }) }),
    });
    const unclassNoCovRep = ui.heaterReport("buh");
    assert.equal(unclassNoCovRep.hasOnNoCategory, true);
    assert.ok(ui.heaterBrief(unclassNoCovRep).includes(ui.text("en", "check.heater_insp.active_unclassified")));

    // Legacy-null runtime with active independent context (buh_s: null, bsh_s: null) + confirmed=false isolation.
    const ctxLegacyNull = makeHeaterContext();
    ctxLegacyNull.bsh.categories.emergency = { supported: true, positive_s: 5, evaluable_on_s: 10, positive_samples: 2 };
    setHeaterStatus({ verdict: "collecting", buh_s: null, bsh_s: null, context: ctxLegacyNull });
    const legNullRep = ui.heaterReport("bsh");
    assert.equal(legNullRep.runtimeText, null);
    assert.equal(legNullRep.activeContexts.length, 1);
    const legNullBrief = ui.heaterBrief(legNullRep);
    assert.doesNotMatch(legNullBrief, /checkup-diagnosis-result/);
    assert.ok(legNullBrief.includes("Co-occurred with: emergency flag (&lt;1 min)."));
    setHeaterStatus({
      verdict: "collecting", buh_s: null, bsh_s: null,
      context: { ...ctxLegacyNull, confirmed: false, archive_incomplete: true },
    });
    const unconfRep = ui.heaterReport("bsh");
    assert.deepEqual(Array.from(unconfRep.activeContexts), []);
    assert.equal(unconfRep.archiveIncomplete, false);
    assert.ok(ui.heaterBrief(unconfRep).includes(ui.text("en", "check.heater_insp.waiting")));

    // Modbus mode: BSH shows Modbus runtime without X10A context; BUH shows unavailable.
    setHeaterStatus({
      buh_s: 120, bsh_s: 180, buh_observed_s: 3600, bsh_observed_s: 3600,
      context: makeHeaterContext({
        archive_incomplete: true,
        buh: heaterChannel({ on_s: 120, quiet_mild_notice: true, categories: { emergency: { supported: true, positive_s: 60, positive_samples: 2 } } }),
        bsh: heaterChannel({ on_s: 180, quiet_mild_notice: true, categories: { emergency: { supported: true, positive_s: 60, positive_samples: 2 } } }),
      }),
    }, { source: "modbus" }, { source: "modbus", effective_source: "modbus", available_sources: ["modbus"] });
    const mbBuh = ui.heaterReport("buh");
    assert.equal(mbBuh.unsupported, true);
    assert.equal(ui.heaterBrief(mbBuh), `<p>${ui.text("en", "check.heater_insp.unavailable")}</p>`);
    const mbBsh = ui.heaterReport("bsh");
    assert.equal(mbBsh.unsupported, false);
    assert.equal(mbBsh.runtimeText, "3 min");
    assert.deepEqual(Array.from(mbBsh.activeContexts), []);
    assert.equal(mbBsh.archiveIncomplete, false);
    assert.equal(mbBsh.quietMildNotice, false);
    const mbBshBrief = ui.heaterBrief(mbBsh);
    assert.match(mbBshBrief, /Reported ON time \(24 h\) · Modbus<\/span><strong class="num">3 min<\/strong>/);
    assert.ok(mbBshBrief.includes(ui.text("en", "check.heater_insp.active_cov", "1 h")));
    assert.ok(!mbBshBrief.includes("emergency flag"));
    assert.ok(!mbBshBrief.includes(ui.text("en", "check.heater_context.notice")));

    // Legacy buh_min / bsh_min support and negative / NaN runtime rejection.
    setHeaterStatus({ buh_s: null, buh_min: 7, bsh_s: null, bsh_min: 0 });
    assert.equal(ui.heaterReport("buh").runtimeText, "7 min");
    assert.equal(ui.heaterReport("bsh").runtimeText, "0 min");
    assert.equal(ui.heaterReport("bsh").isZero, true);
    for (const [buh_s, buh_min] of [[-5, null], [NaN, null], [Infinity, null], [null, -1], [null, NaN]]) {
      setHeaterStatus({ buh_s, buh_min });
      const badRep = ui.heaterReport("buh");
      assert.equal(badRep.runtimeText, null);
      assert.equal(badRep.isZero, false);
    }

    // All 13 locales render without undefined, NaN, unexpanded keys, or forbidden causal/verdict strings.
    setHeaterStatus({
      buh_s: 600, buh_observed_s: 3600,
      context: makeHeaterContext({ archive_incomplete: true, buh: ctxOverlapping.buh }),
    }, { source_fresh: false });
    for (const lang of locales) {
      ui.setLang(lang);
      const brief = ui.heaterBrief(ui.heaterReport("buh"));
      assert.match(brief, /checkup-diagnosis-result/);
      assert.doesNotMatch(brief, /check\.heater_insp\.|check\.heater_context\.|undefined|NaN|Infinity|\bOK\b|\bWARNING\b|kWh/);
    }
    ui.setLang("en");
  } finally {
    context.S.status = savedState.status;
    context.S.otaCached = savedState.otaCached;
    context.S.transportUnavailable = savedState.transportUnavailable;
    ui.setLang("en");
  }

  // Observed limit flags and settled LWT target deficit inspector on retries card.
  const limitPayloadSource = fs.readFileSync(
    new URL("../main/logic/limit_deficit_payload.hpp", import.meta.url), "utf8");
  const limIds = ["drop_discharge", "drop_inv_current", "drop_hp", "drop_lp", "drop_fin",
    "drop_other", "silent_mode", "low_noise", "power_limit"];
  for (const id of limIds) assert.ok(limitPayloadSource.includes(`"${id}"`), id);
  const limCh = (sup = true, act = 0, ev = 120, actS = 0, ov = 0, ed = 60, ovS = 0) => ({
    supported: sup, evaluable_s: ev, active_s: act, active_samples: actS,
    evaluable_deficit_s: ed, overlap_deficit_s: ov, overlap_deficit_samples: ovS,
    overlap_notice: ov >= 1800,
  });
  const limitDeficit = {
    confirmed: true, dated: true, coverage_partial: true, restore_pending: false,
    persistence_pending: false, archive_incomplete: false, clock_uncertain: false,
    storage_loss: false, dropped: 0, samples: 120, saturated: false,
    retries_supported: false, deficit_supported: true,
    limiter_observed_s: 3000, limiter_complete_s: 2800, power_limit_steps_mask: 0x05,
    space_heating_s: 2700, settled_s: 1800, settled_samples: 180, deficit_s: 1800,
    deficit_samples: 180, max_consecutive_deficit_s: 1800,
    any_limiter_deficit_s: 1, unthrottled_deficit_s: 1799, unknown_limiter_deficit_s: 0,
    min_deviation_c: -3.2, deficit_notice: true, limited_deficit_notice: false,
    channels: {
      drop_discharge: limCh(false, null, null, null, null, null, null),
      drop_inv_current: limCh(true, 0, 1800, 0, 0, 1800, 0),
      drop_hp: limCh(true, 0, 1800, 0, 0, 1800, 0),
      drop_lp: limCh(true, 0, 1800, 0, 0, 1800, 0),
      drop_fin: limCh(true, 0, 1800, 0, 0, 1800, 0),
      drop_other: limCh(true, 0, 1800, 0, 0, 1800, 0),
      silent_mode: limCh(true, 1, 1800, 1, 1, 1800, 1),
      low_noise: limCh(true, 0, 1800, 0, 0, 1800, 0),
      power_limit: limCh(true, 2, 1800, 1, 0, 1800, 0),
    },
  };
  const retriesRow = { id: "retries", verdict: "unavailable", evidence: "experimental",
    seen: null, limit_deficit: limitDeficit };
  assert.equal(ui.limitDeficit({}), "", "older firmware without limit_deficit keeps empty detail");
  const limHtml = ui.limitDeficit(retriesRow);
  assert.match(limHtml, /class="heater-context"/);
  assert.match(limHtml, /1,799 s/, "1799 s unthrottled deficit must display");
  assert.match(limHtml, /S1\+S3/, "power limit steps S1+S3 rendered");
  assert.ok(limHtml.includes(ui.text("en", "check.limit_deficit.notices").split("|")[0]),
    "deficit notice shown when deficit_notice=true");
  assert.ok(!limHtml.includes(ui.text("en", "check.limit_deficit.notices").split("|")[1]),
    "limited deficit notice MUST stay hidden when 1799+1 has limited_deficit_notice=false");
  assert.match(ui.detail(retriesRow, false, { source: "x10a" }), /class="heater-context"/,
    "missing retry counters (seen=null) cannot hide confirmed X10A limiters/deficit");
  assert.doesNotMatch(ui.detail(retriesRow, false, { source: "modbus" }), /class="heater-context"/,
    "Modbus diagnostics must hide X10A limit_deficit");
  assert.doesNotMatch(ui.limitDeficit({ ...retriesRow, limit_deficit: { ...limitDeficit, confirmed: false } }),
    /<table|1,799 s/, "unconfirmed placeholder cannot leak cached metrics");
  for (const lang of locales) {
    ui.setLang(lang);
    const body = ui.limitDeficit({ ...retriesRow, limit_deficit: { ...limitDeficit,
      deficit_notice: true, limited_deficit_notice: true, archive_incomplete: true, dropped: 2 } });
    for (const segKey of ["channels", "totals", "notices"]) {
      for (const seg of ui.text(lang, `check.limit_deficit.${segKey}`).split("|"))
        assert.ok(body.includes(escapeText(seg)), `${lang}: ${segKey}:${seg}`);
    }
    for (const key of ["title", "rule", "limits"]) {
      const text = ui.text(lang, `check.limit_deficit.${key}`);
      assert.ok(body.includes(escapeText(text)), `${lang}: ${key}`);
      if (lang !== "en") assert.notEqual(text, ui.copy.en[`check.limit_deficit.${key}`]);
    }
    assert.doesNotMatch(body, /check\.limit_deficit\.|undefined|NaN|Infinity/);
  }
  ui.setLang("en");
}

console.log("plant-diagnostics UI contract: evidence, lifecycle, localized claims and counterexamples verified");
