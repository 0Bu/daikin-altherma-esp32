// Contract test for the neutral refrigerant-service observation.  It executes the production
// renderer without a browser and pins both boundaries: one expandable row inside the Plant
// diagnostics card, but no ninth verdict or contribution to plant-health counts.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { readAppFragments, readUiLocale } from "../tools/ui/read_app_source.mjs";

const i18nBase = readAppFragments(["i18n.js"]);
const localeNames = JSON.parse(i18nBase.match(/const UI_LANGS = Object.freeze\((\[[^\n]+\])\)/)[1]);
const i18nSource = i18nBase + localeNames.filter(l => l !== "en").map(readUiLocale).join("\n");
const dashboardSource = readAppFragments(["dashboard.js"]);
const explanationSource = readAppFragments(["descriptions.js", "history.js"]);
const statusSource = fs.readFileSync(new URL("../main/http_status.cpp", import.meta.url), "utf8");
const pollSource = fs.readFileSync(new URL("../main/hp_poll.cpp", import.meta.url), "utf8");
const logicSource = fs.readFileSync(
  new URL("../main/logic/refrigerant_service.hpp", import.meta.url), "utf8");

const normalizedStatus = statusSource.replaceAll("\\\"", "\"");
for (const key of [
  "refrigerant_service", "kind", "state", "continuous_s", "samples", "mode", "blocker",
  "special_phases_known", "load_proven", "eev_feedback", "limitations", "metrics",
  "source_generation", "metric_meta", "source", "reg", "offset", "conv",
  "x10a_pair",
  "compressor_rps", "discharge_c", "eev_command_pls", "high_pressure_bar", "low_pressure_bar",
  "sat_to_water_gap_k", "sat_minus_liquid_k", "suction_minus_low_sat_k",
  "discharge_minus_high_sat_k",
]) assert.match(normalizedStatus, new RegExp(`"${key}"`), `missing service status key ${key}`);
assert.match(normalizedStatus, /"load_proven":false,"eev_feedback":false/,
             "the payload must state both unavailable proof boundaries explicitly");
assert.match(statusSource, /OUTSIDE health\{\}/,
             "the observation must remain independent of the eight health checks");
assert.match(statusSource,
             /if \(c\.fp_valid && refrigerant_service\.coverage_evaluated\) \{\s*(?:j \+=|append_status_qcstr\(j,)\s*"\\"refrigerant_service\\"/s,
             "the payload must omit service state until detection and coverage evaluation finish");
assert.doesNotMatch(logicSource, /RefrigerantServiceState::Complete|REFRIGERANT_SERVICE[^\n]*1200/,
                    "the tracker must not invent a completion threshold or diagnosis");
assert.match(logicSource, /confirm mechanical EEV movement/,
             "the pure-logic boundary must preserve EEV command semantics");
assert.match(pollSource, /v && !v->held && logic::history_parse_tenths/,
             "held-over readings must not enter a fresh service window");
assert.match(pollSource, /service_register_count\) \* HP_QUERY_TIMEOUT_US/,
             "the gap allowance must scale with the active profile sweep");
assert.match(pollSource,
             /config_commit_detected_model\([\s\S]{0,500}?if \(committed\) \{[\s\S]{0,500}?s_refrigerant_service\s*=\s*logic::RefrigerantServiceTracker\{\};[\s\S]{0,200}?generation\s*=\s*cycle_generation;/,
             "detection must retire unidentified coverage before publishing the new fingerprint");
assert.match(pollSource,
             /s_refrigerant_service_coverage = service_coverage;[\s\S]{0,250}?refrigerant_service_record\(/,
             "the resolved profile must publish service state only with committed coverage");

const context = {
  S: { status: null, descOpen: new Set() },
  document: { getElementById: () => null },
  fetch: () => { throw new Error("unexpected fetch in service observation test"); },
  localStorage: { getItem: () => "en", setItem: () => {} },
  navigator: { language: "en" },
};
const sandbox = vm.createContext(context);
vm.runInContext(
  `${i18nSource}${dashboardSource}${explanationSource}
   this.__service = {
     row: refrigerantServiceRowHtml,
     card: () => checkupCardHtml(false),
     set: (value, extra = {}) => {
       S.status = value == null ? null : { ...extra, refrigerant_service: value };
     },
     transport: (reason, otaCached = false) => {
       S.transportUnavailable = reason;
       S.otaCached = otaCached;
     },
     lang: (value) => { LANG = value; },
     t,
   };`,
  sandbox,
  { filename: "main/www/app.sources" },
);
const ui = sandbox.__service;

ui.set(null);
assert.equal(ui.row(), "");
assert.equal(ui.card(), "");
ui.set({ state: "waiting", continuous_s: null, samples: null });
assert.doesNotMatch(ui.row(), /0 min|0 readings/, "missing time must not become a measured zero");
const observed = {
  kind: "observation", state: "observing", continuous_s: 15, samples: 4,
  mode: "heating", blocker: null, special_phases_known: true,
  load_proven: false, eev_feedback: false, limitations: [],
  metrics: {
    compressor_rps: { min: 20, mean: 27.5, max: 40 },
    discharge_c: { min: 46.5, mean: 60.5, max: 81.4 },
    eev_command_pls: { min: 0, mean: 125, max: 250 },
    high_pressure_bar: { min: 18, mean: 20, max: 22 },
    low_pressure_bar: { min: 4, mean: 5, max: 6 },
  },
};
ui.set(observed);
let html = ui.card();
assert.match(html, /Plant diagnostics · 24 h/);
assert.match(html, /Refrigerant \(heating\)/);
assert.match(html, />&lt;1 min</);
assert.match(html, /&lt;1 min · 4 readings/);
assert.match(html, /One space-heating run, separate from 24-hour checks/);
assert.match(html, /No refrigerant-charge or normal-range diagnosis/);
assert.match(html, /command, not measured position/);
assert.doesNotMatch(html, /Normal:/, "must not present a Normal target heading");
assert.match(html, /class="ref-flow"[^>]*aria-hidden="true"/);
assert.match(html, /1\. Compressor[\s\S]*2\. High side[\s\S]*3\. Valve[\s\S]*4\. Low side/);
assert.match(html, /1\. Compressor[\s\S]*mean 27\.5 rps[\s\S]*min 20 · max 40 rps/);
assert.match(html, /2\. High-pressure side[\s\S]*Discharge temperature[\s\S]*mean 60\.5 °C[\s\S]*min 46\.5 · max 81\.4 °C/);
assert.match(html, /High pressure[\s\S]*mean 20 bar[\s\S]*min 18 · max 22 bar/);
assert.match(html, /3\. Expansion valve[\s\S]*Expansion-valve command[\s\S]*mean 125 pls[\s\S]*min 0 · max 250 pls[\s\S]*Command only · not measured position/);
assert.match(html, /4\. Low-pressure side[\s\S]*Low pressure[\s\S]*mean 5 bar[\s\S]*min 4 · max 6 bar/);
assert.match(html, /class="vrow vrow-desc"[^>]*data-desc="service:refrigerant"/);
assert.equal((html.match(/<div class="card">/g) || []).length, 1);
assert.doesNotMatch(html, /data-action=|<form|<input|>OK</);
for (const [reason, otaCached] of [["status", false], [null, true]]) {
  ui.transport(reason, otaCached);
  assert.equal(ui.row(), "", "retained status cannot present a current recording");
  assert.equal(ui.card(), "", "an otherwise empty card must disappear");
}
ui.transport("values");
assert.match(ui.row(), />&lt;1 min</, "a values failure does not invalidate accepted status");
ui.transport(null);
ui.set({ state: "interrupted", blocker: "poll_gap", continuous_s: 0, samples: 0 });
assert.match(ui.row(), /aria-label="Refrigerant \(heating\): PAUSED"[^>]*>[\s\S]*<span class="vrow-val checkup-val dim"><\/span>/);
assert.doesNotMatch(ui.row(), /27\.5|60\.5|4 readings/);

// New metadata is separate from legacy ranges. Counts belong to each actual accepted population,
// and an identified input does not turn a missing reading into a zero-valued measurement.
const counted = {
  ...observed, state: "limited", source_generation: 777,
  limitations: ["pressure_sides_incomplete"],
  metrics: { ...observed.metrics },
  metric_meta: {
    compressor_rps: { samples: 4, source: { kind: "x10a", reg: 0x30, offset: 0, conv: 152 } },
    discharge_c: { samples: 4, source: { kind: "x10a", reg: 0x20, offset: 4, conv: 105 } },
    eev_command_pls: { samples: 4, source: { kind: "x10a", reg: 0x30, offset: 3, conv: 151 } },
    high_pressure_bar: { samples: 3, source: { kind: "x10a", reg: 0x62, offset: 15, conv: 105 } },
    low_pressure_bar: { samples: 4, source: { kind: "x10a", reg: 0x20, offset: 14, conv: 105 } },
  },
};
ui.set(counted);
html = ui.card();
assert.match(html, />&lt;1 min · Partial</);
assert.match(html, />PARTIAL</);
assert.match(html, /High pressure[\s\S]*<span class="ref-badge num">3 accepted readings<\/span>/);
assert.equal((html.match(/class="ref-badge num"/g) || []).length, 1,
             "inline sample badge appears only for mismatching/unreadable metrics");
assert.match(html, /<details class="ref-disclosure" data-ref-disclosure="limits">/);
assert.match(html, /Reading counts &amp; limits/);
assert.match(html, /Compressor: 4 accepted readings/);
assert.match(html, /High pressure: 3 accepted readings/);
assert.doesNotMatch(html, /selected input ·|No selected input/,
                    "populated ranges do not repeat a generic source phrase");
assert.match(html, /not time coverage/);
assert.match(html, /does not prove a current reading/);
assert.doesNotMatch(html, /777|0x62|converter|Low pressure: min 0/,
                    "wire-level identity belongs in the API, not the owner-facing row");
context.S.descOpen.add("ref:limits");
assert.match(ui.card(), /data-ref-disclosure="limits" open>/, "disclosure persists open attribute from S.descOpen");
context.S.descOpen.delete("ref:limits");
ui.set(counted, { diagnostics: { effective_source: "modbus" } });
assert.equal(ui.card(), "", "Modbus display must hide the X10A-only refrigerant observation row");
const oneSided = {
  ...counted,
  metrics: { ...counted.metrics, low_pressure_bar: null },
  metric_meta: {
    ...counted.metric_meta,
    high_pressure_bar: { ...counted.metric_meta.high_pressure_bar, samples: 4 },
    low_pressure_bar: { samples: 0, source: null },
  },
};
ui.set(oneSided);
html = ui.card();
assert.match(html, /class="ref-stage dim"[\s\S]*4\. Low-pressure side[\s\S]*Low pressure[\s\S]*—[\s\S]*No data[\s\S]*0 accepted readings[\s\S]*No selected input/);
assert.match(html, /Low pressure: 0 accepted readings · No selected input/);
ui.set({ ...oneSided, metric_meta: {
  ...oneSided.metric_meta, low_pressure_bar: { ...counted.metric_meta.low_pressure_bar, samples: 0 },
} });
html = ui.card();
// A selected input without accepted readings stays distinct from the unselected state above.
assert.match(html, /class="ref-stage dim"[\s\S]*Low pressure[\s\S]*—[\s\S]*No data[\s\S]*0 accepted readings/);
assert.match(html, /<li>Low pressure: 0 accepted readings<\/li>/);
assert.doesNotMatch(html, /No selected input/);
assert.doesNotMatch(html, /Low pressure: min 0/);
ui.set({ ...counted, state: "waiting", samples: 0, continuous_s: 0,
  blocker: "compressor_not_running", metrics: {},
  metric_meta: Object.fromEntries(Object.entries(counted.metric_meta)
    .map(([key, meta]) => [key, { ...meta, samples: 0 }])) });
html = ui.card();
assert.match(html, /class="ref-status"[\s\S]*The compressor is not running/);
assert.doesNotMatch(html, /ref-stages|accepted readings|No selected input|not time coverage/,
                    "an empty waiting window needs its blocker, not five empty metric lines");

// Absent/malformed metadata is not an accepted zero count or a selected input. Old firmware's
// legitimate measured zero and its original five ranges continue to render without metadata.
ui.set({ ...observed, metric_meta: {
  compressor_rps: { samples: null, source: null },
  high_pressure_bar: { samples: -1, source: null },
  low_pressure_bar: { samples: "0", source: null },
} });
html = ui.card();
assert.match(html, /Expansion-valve command[\s\S]*mean 125 pls[\s\S]*min 0 · max 250 pls/);
assert.doesNotMatch(html, /accepted readings|selected input|not time coverage|ref-disclosure/);

// Unknown/null/incomplete metric data cannot become a zero or partially plausible range.
ui.set({ ...observed, metrics: {
  compressor_rps: null, discharge_c: { min: 0, mean: null, max: 81 },
  high_pressure_bar: { min: 18, mean: "20", max: 22 },
  low_pressure_bar: { min: NaN, mean: 5, max: 6 },
} });
html = ui.card();
assert.doesNotMatch(html, /class="ref-stages"|class="ref-flow"|Discharge temperature|High pressure|Low pressure/);
assert.doesNotMatch(html, /NaN|undefined/);

ui.set({ ...observed, state: "limited", special_phases_known: false,
  limitations: ["special_phases_unavailable", "temperature_context_incomplete",
                "pressure_sides_incomplete", "outdoor_context_incomplete", "future_constraint"] });
html = ui.card();
for (const text of ["Incomplete context:", "Controller phase signals", "Suction/liquid temperatures",
                   "Both pressure sides", "Outdoor air/coil temperatures"])
  assert.ok(html.includes(text), `missing named constraint ${text}`);
assert.doesNotMatch(html, /future_constraint|service\.limit\./);
assert.equal((html.match(/Controller phase signals/g) || []).length, 1);

ui.set({ kind: "observation", state: "interrupted", continuous_s: 0, samples: 0,
  mode: "heating", blocker: "poll_gap", special_phases_known: false });
html = ui.card();
assert.match(html, /aria-label="Refrigerant \(heating\): PAUSED"[^>]*>[\s\S]*vrow-val checkup-val dim"><\/span>/);
assert.doesNotMatch(html, /vrow-val checkup-val err/);
assert.match(html, /X10A connection was interrupted or intentionally paused/);
assert.match(html, /Restarts with the next eligible heating run/);
for (const [blocker, reason] of [
  ["compressor_not_running", "The compressor is not running."],
  ["unsupported_or_unknown_mode", "Ordinary space heating is not confirmed."],
  ["dhw_path", "The heat pump is heating domestic hot water."],
  ["special_controller_phase", "A short startup or special controller phase is active."],
]) {
  ui.set({ state: "waiting", continuous_s: 0, samples: 0, blocker });
  const waiting = ui.card();
  assert.match(waiting, /aria-label="Refrigerant \(heating\): WAITING"[^>]*>[\s\S]*vrow-val checkup-val dim"><\/span>/);
  assert.match(waiting, />WAITING</);
  assert.ok(waiting.includes(reason));
}

// Metric labels, units, named constraints and single-run scope must exist in all shipped locales.
for (const locale of localeNames) {
  ui.lang(locale);
  ui.set({ ...observed, state: "limited", special_phases_known: false,
    limitations: ["temperature_context_incomplete", "pressure_sides_incomplete", "outdoor_context_incomplete"] });
  html = ui.card();
  assert.doesNotMatch(html, /service\.(?:metric|limit|common|help|stage|flow|short|eev|limits)|undefined|NaN/, locale);
  const limitedHelp = ui.t("service.help.limited");
  assert.ok(limitedHelp && limitedHelp !== "service.help.limited", `${locale}: service.help.limited exists`);
  assert.ok(html.includes(limitedHelp), `${locale}: state=limited must render service.help.limited`);
  assert.ok(!limitedHelp.includes(ui.t("service.title")),
    `${locale}: service.help.limited must not repeat the row title`);
  assert.equal((html.match(new RegExp(ui.t("service.title").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length, 2,
    `${locale}: service.title must appear only in row label and aria-label, not in help copy`);
  for (const unit of ["rps", "°C", "pls", "bar"]) assert.ok(html.includes(unit), `${locale} ${unit}`);
  assert.doesNotMatch(html, />OK</);
  assert.equal((html.match(/class="ref-stage(?:"| dim")/g) || []).length, 4, `${locale}: 4 grouped stage cards`);
  assert.match(html, /class="ref-banner"/, `${locale}: neutral context banner`);
  assert.match(html, /class="wf-foot"/, `${locale}: concise footer`);

  ui.set(oneSided);
  const metadata = ui.card();
  assert.doesNotMatch(metadata, /service\.(?:metric|limit|common|stage|flow|short|eev|limits)|undefined|NaN|0x62|777/, locale);
  if (locale !== "en") {
    assert.doesNotMatch(metadata, /accepted readings|Profile-selected X10A input|No selected input|not time coverage|Reading counts &amp; limits|Command only/,
                       `${locale}: metadata and its limit must be localized`);
  }
}
ui.lang("de");
ui.set({ ...observed, state: "limited", special_phases_known: false,
  limitations: ["pressure_sides_incomplete"] });
html = ui.card();
assert.match(html, />&lt;1 min · Teildaten</);
assert.match(html, />TEILDATEN</);
assert.match(html, /1\. Verdichter[\s\S]*Ø 27,5 rps[\s\S]*min\. 20 · max\. 40 rps/);
assert.match(html, /Beide Druckseiten/);
assert.match(html, /Steuerbefehl · keine Positionsmessung/);
assert.match(html, /unabhängig von der 24-h-Diagnose/);
assert.match(html, /Ventil: Befehl, keine gemessene Stellung/);
ui.set({ state: "unsupported", continuous_s: 0, samples: 0,
  blocker: "unsupported_profile", special_phases_known: false });
html = ui.card();
assert.match(html, /aria-label="Kältekreis beim Heizen: ENTFÄLLT"[^>]*>[\s\S]*vrow-val checkup-val dim"><\/span>/);
assert.doesNotMatch(html, />ENTFÄLLT</);
assert.match(html, /Dieses Modell stellt nicht alle benötigten Messwerte bereit/);
// Copy regression pin (U3): the unit_fault reason must name a reported warning, not only a fault.
for (const [locale, warning] of [["en", /\bwarning\b/], ["de", /\bWarnung\b/]]) {
  ui.lang(locale);
  ui.set({ state: "waiting", continuous_s: 0, samples: 0, blocker: "unit_fault" });
  html = ui.card();
  assert.match(html, />(?:WAITING|WARTET)</, `${locale} unit_fault waiting state`);
  assert.match(html, warning, `${locale} unit_fault reason must mention the warning case`);
}

// M2+: 4 model-qualified derived temperature differences, negative values preserved, partial
// availability / source:null distinction, zero extra DOM when omitted, and all 13 locales.
ui.lang("en");
assert.doesNotMatch(
  (() => { ui.set(observed); return ui.card(); })(),
  /class="ref-diffs/,
  "existing minimal fixtures without derived keys must produce zero extra .ref-diffs DOM",
);
const withDiffs = {
  ...counted,
  state: "observing",
  limitations: [],
  metrics: {
    ...counted.metrics,
    sat_to_water_gap_k: { min: -3.5, mean: -1.2, max: 1.5 },
    sat_minus_liquid_k: { min: -2.0, mean: 0.5, max: 3.0 },
    suction_minus_low_sat_k: null,
    discharge_minus_high_sat_k: { min: 15.0, mean: 21.4, max: 28.1 },
  },
  metric_meta: {
    ...counted.metric_meta,
    high_pressure_bar: { ...counted.metric_meta.high_pressure_bar, samples: 4 },
    sat_to_water_gap_k: {
      samples: 4,
      source: { kind: "x10a_pair", a: { reg: 0x62, offset: 15, conv: 405 }, b: { reg: 0x61, offset: 2, conv: 105 } },
    },
    sat_minus_liquid_k: {
      samples: 3,
      source: { kind: "x10a_pair", a: { reg: 0x62, offset: 15, conv: 405 }, b: { reg: 0x61, offset: 6, conv: 105 } },
    },
    suction_minus_low_sat_k: { samples: 0, source: null },
    discharge_minus_high_sat_k: {
      samples: 4,
      source: { kind: "x10a_pair", a: { reg: 0x20, offset: 4, conv: 105 }, b: { reg: 0x62, offset: 15, conv: 405 } },
    },
  },
};
ui.set(withDiffs);
html = ui.card();
assert.equal((html.match(/class="ref-stage(?:"| dim")/g) || []).length, 4,
             "stage count must remain 4 when .ref-diffs is present");
assert.match(html, /class="ref-stages">[\s\S]*<\/div><div class="ref-diffs">/);
assert.match(html, /class="ref-diffs-grid"/);
assert.match(html, /class="ref-diffs-note"/);
assert.match(html, /Temperature differences \(estimated\)/);
assert.match(html, /Sat\. − leaving water \(est\.\)[\s\S]*mean -1\.2 K[\s\S]*min -3\.5 · max 1\.5 K/);
assert.match(html, /Sat\. − indoor liquid \(R3T\)[\s\S]*mean 0\.5 K[\s\S]*min -2 · max 3 K[\s\S]*3 accepted readings/);
assert.match(html, /Suction − low-side sat\. \(est\.\)[\s\S]*—[\s\S]*No data[\s\S]*0 accepted readings[\s\S]*No selected input/);
assert.match(html, /Discharge − high-side sat\.[\s\S]*mean 21\.4 K[\s\S]*min 15 · max 28\.1 K/);
assert.match(html, /Suction − low-side sat\. \(est\.\): 0 accepted readings · No selected input/);
assert.match(html, /No normal band or charge verdict\./);
assert.doesNotMatch(html, /superheat ok|subcooling ok|normal range:|0x61/i);

for (const locale of localeNames) {
  ui.lang(locale);
  ui.set(withDiffs);
  const locHtml = ui.card();
  assert.equal((locHtml.match(/class="ref-stage(?:"| dim")/g) || []).length, 4, `${locale}: 4 stages with diffs`);
  assert.match(locHtml, /class="ref-diffs"/, `${locale}: renders .ref-diffs`);
  assert.ok(locHtml.includes("K"), `${locale}: derived diff unit K`);
  assert.doesNotMatch(locHtml, /service\.(?:diffs|metric)\.|undefined|NaN/, `${locale}: no raw i18n keys`);
  if (locale !== "en") {
    assert.doesNotMatch(
      locHtml,
      /Temperature differences \(estimated\)|No normal band or charge verdict|Discharge − high-side sat\./,
      `${locale}: derived diffs copy must be localized`,
    );
  }
}
console.log("refrigerant observation UI contract: actual ranges, named limits and single-run scope verified");
