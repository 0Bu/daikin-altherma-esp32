// Complete, device-local UI locale contract: selection, compact-catalog parity, lazy loading,
// specialist copy for every visible explainer, and bounded lossless asset delivery.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { readAppFragments, readAppSource, readUiLocale } from "../tools/ui/read_app_source.mjs";
import { translationSourceFingerprint } from "../tools/ui_localization/source_fingerprint.mjs";

const root = process.env.DAIKIN_UI_ROOT
  ? path.resolve(process.env.DAIKIN_UI_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codes = ["en", "de", "es", "fr", "it", "pl", "cs", "uk", "zh", "ja", "nb", "sv", "fi"];
const nativeNames = {
  en: "English", de: "Deutsch", es: "Español", fr: "Français", it: "Italiano",
  pl: "Polski", cs: "Čeština", uk: "Українська", zh: "简体中文", ja: "日本語",
  nb: "Norsk", sv: "Svenska", fi: "Suomi",
};
const base = readAppFragments(["i18n.js"]);

function context(language = "en", cached = null) {
  return vm.createContext({
    navigator: { language },
    localStorage: { getItem: () => cached, setItem: () => {} },
    document: { getElementById: () => null },
  });
}

const catalogContext = context();
vm.runInContext(base, catalogContext, { filename: "main/www/js/i18n.js" });
const translationSource = translationSourceFingerprint(root);
const localeSources = new Map();
for (const code of codes.slice(1)) {
  const source = readUiLocale(code);
  localeSources.set(code, source);
  const sourceStamp = source.match(/^\/\/ translation-source: ([a-f0-9]{64})$/m)?.[1];
  assert.equal(sourceStamp, translationSource,
    `${code} translation source is stale; review every changed canonical text, update this locale, ` +
    `then set its translation-source marker to ${translationSource}`);
  assert.doesNotThrow(() => new vm.Script(source, { filename: `main/www/locales/${code}.js` }),
    `${code} locale must parse as a classic script`);
  assert.match(source, new RegExp(`(?:^|\\n)I18N\\.${code}\\s*=\\s*localeValues\\(\\[`),
    `${code} must omit repeated catalog keys through the positional locale loader`);
  vm.runInContext(source, catalogContext, { filename: `main/www/locales/${code}.js` });
}
vm.runInContext(
  "globalThis.__catalog = I18N; globalThis.__inspectCopy = INSPECT_I18N; " +
  "globalThis.__homeHubCopy = HOMEHUB_LABEL_I18N; " +
  "globalThis.__descriptionCopy = DESCRIPTION_I18N; " +
  "globalThis.__modelDescriptionCopy = MODEL_DESCRIPTION_I18N; " +
  "globalThis.__faultCodeCopy = FAULT_CODE_I18N; globalThis.__mbDeltaCopy = MB_DELTA_I18N; " +
  "globalThis.__inspectLocaleKeys = INSPECT_LOCALE_KEYS; " +
  "globalThis.__homeHubLocaleOffsets = HOMEHUB_LOCALE_OFFSETS;",
  catalogContext,
);
const catalog = catalogContext.__catalog;
const lazyDomainCodes = ["es", "fr", "it", "pl", "cs", "uk", "zh", "ja", "nb", "sv", "fi"];
const faultCodePackCodes = ["de", ...lazyDomainCodes];
const annotatedDomainCodes = ["zh", "ja", "nb", "sv", "fi"];
const englishKeys = Object.keys(catalog.en).sort();
const englishKeyOrder = Object.keys(catalog.en);
assert.equal(englishKeys.length, 1031, "the test must track the complete current UI catalog");
for (const [code, source] of localeSources) {
  const sections = [`INSPECT_I18N.${code}`, `MODEL_DESCRIPTION_I18N.${code}`]
    .map(marker => source.indexOf(marker)).filter(index => index >= 0);
  const specialist = sections.length ? Math.min(...sections) : -1;
  const baseSource = specialist < 0 ? source : source.slice(0, specialist);
  const annotatedKeys = [...baseSource.matchAll(/\/\*\s*([^*]+?)\s*\*\//g)]
    .map((match) => match[1].trim());
  assert.deepEqual(annotatedKeys, englishKeyOrder,
    `${code} positional UI comments are not in canonical English key order`);
}

for (const code of codes) {
  const dict = catalog[code];
  assert.ok(dict, `${code} locale did not register itself`);
  assert.deepEqual(Object.keys(dict).sort(), englishKeys, `${code} keys differ from English`);
  let translatedStrings = 0;
  let stringCount = 0;
  for (const key of englishKeys) {
    assert.equal(typeof dict[key], typeof catalog.en[key], `${code}/${key} changes value type`);
    if (typeof catalog.en[key] === "function") {
      assert.equal(dict[key].length, catalog.en[key].length, `${code}/${key} changes function arity`);
    } else {
      stringCount += 1;
      if (dict[key] !== catalog.en[key]) translatedStrings += 1;
    }
  }
  assert.equal(dict[`lang.${code}`], nativeNames[code], `${code} must name itself in its own tongue`);
  const total24 = dict["check.cycling.total_24h"](dict["check.starts"](21));
  assert.ok(total24.includes("21") && total24.includes("24"),
    `${code} preserves start count and 24-hour window in cycling headline`);
  assert.ok(dict["check.defrost.normal"].toLocaleLowerCase(code)
    .includes(dict["check.defrost.share"].toLocaleLowerCase(code)),
    `${code} Normal wording must explain the defrost share`);
  if (code !== "en") {
    assert.ok(translatedStrings > stringCount * 0.65,
      `${code} translates too little of the catalog (${translatedStrings}/${stringCount})`);
  }
}
// Keep active-run counts, hour states, and plain-language stop labels distinct in each locale.
for (const code of codes) {
  const dict = catalog[code];
  const activeRuns = dict["check.cycling.hour_active_runs"];
  for (const n of [1, 2, 5]) {
    assert.deepEqual(activeRuns(n).match(/\d+/g), [String(n)], `${code} keeps one active-run count`);
  }
  const assessments = ["short", "normal", "few", "waiting", "class_unavailable", "unavailable", "stale"]
    .map(key => dict[`check.cycling.${key}`]);
  assert.equal(new Set(assessments).size, assessments.length, `${code} distinguishes assessment states`);
  for (const value of assessments) {
    assert.ok(value.trim(), `${code} assessment is empty`);
    if (code !== "en") assert.ok(!Object.values(catalog.en).includes(value),
      `${code} assessment falls back to English`);
  }
  const hourStates = ["hour_idle", "hour_gap", "hour_restored_only", "hour_steady", "hour_spanning", "hour_dhw"]
    .map(key => dict[`check.cycling.${key}`]);
  assert.equal(new Set(hourStates).size, hourStates.length, `${code} distinguishes hourly summary states`);
  for (const [key, segments] of [
    ["check.hydronic.agree_labels", 4],
    ["check.hydronic.agree_reasons", 5],
    ["check.hydronic.agree_limits", 2],
    ["check.hydronic.agree_meta", 3],
    ["check.heater_context.categories", 9],
    ["check.heater_context.states", 9],
    ["check.limit_deficit.columns", 3],
    ["check.limit_deficit.channels", 9],
    ["check.limit_deficit.totals", 10],
    ["check.limit_deficit.notices", 2],
  ]) {
    const parts = dict[key].split("|");
    assert.equal(parts.length, segments, `${code}/${key} segment count`);
    for (const part of parts) assert.ok(part.trim(), `${code}/${key} has empty segment`);
  }
  for (const key of [
    "check.heater_insp.runtime",
    "check.heater_insp.zero",
    "check.heater_insp.active",
    "check.heater_insp.active_unclassified",
    "check.heater_insp.archive_incomplete",
    "check.heater_insp.stale",
    "check.heater_insp.limit",
    "check.heater_insp.waiting",
    "check.heater_insp.unavailable",
  ]) {
    const val = dict[key];
    assert.equal(typeof val, "string", `${code}/${key} must be a string`);
    assert.ok(val.trim(), `${code}/${key} is empty`);
    if (code !== "en") assert.notEqual(val, catalog.en[key], `${code}/${key} falls back to English`);
  }
  for (const [key, sample] of [
    ["check.heater_insp.zero_cov", "2 h"],
    ["check.heater_insp.active_cov", "2 h"],
    ["check.heater_insp.active_ctx", "emergency flag (5 s)"],
    ["check.heater_insp.active_unclassified_cov", "2 h"],
  ]) {
    const fn = dict[key];
    assert.equal(typeof fn, "function", `${code}/${key} must be a function`);
    assert.equal(fn.length, 1, `${code}/${key} must take 1 argument`);
    const rendered = fn(sample);
    assert.equal(typeof rendered, "string", `${code}/${key} must return a string`);
    assert.ok(rendered.trim(), `${code}/${key} rendered empty`);
    assert.ok(rendered.includes(sample), `${code}/${key} must preserve its argument`);
    if (code !== "en") {
      assert.notEqual(rendered, catalog.en[key](sample), `${code}/${key} falls back to English`);
    }
  }
  for (const key of [
    "check.dhw_loss", "check.dhw.maximum", "check.dhw.waiting",
    "check.dhw.no_window", "check.dhw.locations_missing", "check.dhw.stale",
    "check.dhw.shape_step", "check.dhw.shape_step_range", "check.dhw.shape_steady",
    "check.dhw.circ_on", "check.dhw.circ_on_range", "check.dhw.circ_off",
    "check.dhw.pump_off", "check.dhw.pump_on", "check.dhw.pump_on_range",
    "check.dhw.circ_label",
  ]) {
    const val = dict[key];
    assert.equal(typeof val, "string", `${code}/${key} must be a string`);
    assert.ok(val.trim(), `${code}/${key} is empty`);
    if (code !== "en") assert.notEqual(val, catalog.en[key], `${code}/${key} falls back to English`);
  }
  for (const key of [
    "check.dhw.shape_step", "check.dhw.shape_step_range", "check.dhw.shape_steady",
    "check.dhw.circ_on", "check.dhw.circ_on_range", "check.dhw.circ_off",
    "check.dhw.pump_off", "check.dhw.pump_on", "check.dhw.pump_on_range",
  ]) {
    const sentences = dict[key].split(/[.!?。！？]+/).filter(s => s.trim());
    assert.equal(sentences.length, 1,
      `${code}/${key} must be one sentence so combined readout stays <= 3 sentences (saw ${sentences.length})`);
  }
  assert.notEqual(dict["check.dhw.shape_step"], dict["check.dhw.shape_steady"], `${code} step vs steady`);
  assert.notEqual(dict["check.dhw.shape_step_range"], dict["check.dhw.shape_steady"], `${code} step_range vs steady`);
  assert.notEqual(dict["check.dhw.circ_on"], dict["check.dhw.circ_off"], `${code} circ_on vs circ_off`);
  assert.notEqual(dict["check.dhw.circ_on_range"], dict["check.dhw.circ_off"], `${code} circ_on_range vs circ_off`);
  assert.notEqual(dict["check.dhw.pump_off"], dict["check.dhw.pump_on"], `${code} pump_off vs pump_on`);
  assert.notEqual(dict["check.dhw.pump_off"], dict["check.dhw.pump_on_range"], `${code} pump_off vs pump_on_range`);
  for (const [key, args] of [
    ["check.dhw.range_rate", ["1.1 °C/h", "1.4 °C/h"]],
    ["check.dhw.shape_mixed", [2, 3]],
    ["check.dhw.circ_on_part", [2, 3]],
    ["check.dhw.pump_on_part", [2, 3]],
    ["check.dhw.summary_phases", [3]],
    ["check.dhw.summary_circ_on", [dict["check.dhw.circ_label"], 2, 3]],
    ["check.dhw.summary_circ_off", [dict["check.dhw.circ_label"]]],
  ]) {
    assert.equal(typeof dict[key], "function", `${code}/${key} must be a formatter function`);
    const rendered = dict[key](...args);
    assert.ok(typeof rendered === "string" && rendered.trim(), `${code}/${key} rendered empty`);
    if (code !== "en") assert.notEqual(rendered, catalog.en[key](...args), `${code}/${key} falls back to English`);
    if (["check.dhw.shape_mixed", "check.dhw.circ_on_part", "check.dhw.pump_on_part"].includes(key)) {
      const sentences = rendered.split(/[.!?。！？]+/).filter(s => s.trim());
      assert.equal(sentences.length, 1,
        `${code}/${key} must be one sentence so combined readout stays <= 3 sentences (saw ${sentences.length})`);
    }
  }
  for (const key of ["check.retry_hero_none", "check.retry_hero_seen"]) {
    const rendered = dict[key]("6 h");
    assert.equal(rendered.split("6 h").length, 2, `${code}/${key} must render duration once`);
  }
  const retryLabels = [
    "discharge_temp", "inv_current", "high_pressure", "low_pressure", "fin_temp",
  ].map((slug) => dict[`check.retry_counter.${slug}`]);
  for (const label of retryLabels) assert.ok(label.trim(), `${code} retry counter label is empty`);
  assert.equal(new Set(retryLabels).size, 5, `${code} retry counter labels must be distinct`);
}
assert.doesNotMatch(catalog.ja["check.detail.collecting"]("2 h", "24 h"), /(?:h|min)件/,
  "Japanese collecting progress must describe elapsed time, not item counts");

for (const code of faultCodePackCodes) {
  const faults = catalogContext.__faultCodeCopy[code];
  assert.equal(faults?.values?.length, 63, `${code} must register all fault-code meanings`);
  assert.ok(faults.none?.trim() && faults.unknown?.trim(), `${code} needs both fault-code fallbacks`);
}
for (const code of lazyDomainCodes) {
  const mbDeltas = catalogContext.__mbDeltaCopy[code];
  assert.deepEqual(Object.keys(mbDeltas || {}).sort(),
    ["outdoor_air", "room_temp"], `${code} must register both source-difference explanations`);
}

// Polish uses one / 2-4 (except 12-14) / remaining forms. These counters routinely cross five and
// the cycling diagnosis starts judging at twelve, so a binary singular/plural split is visibly wrong.
for (const [count, start, gap] of [
  [1, "1 uruchomienie", "1 przerwa — brak pomiaru"],
  [2, "2 uruchomienia", "2 przerwy — brak pomiaru"],
  [5, "5 uruchomień", "5 przerw — brak pomiaru"],
  [12, "12 uruchomień", "12 przerw — brak pomiaru"],
  [22, "22 uruchomienia", "22 przerwy — brak pomiaru"],
  [25, "25 uruchomień", "25 przerw — brak pomiaru"],
]) {
  assert.equal(catalog.pl["check.starts"](count), start);
  assert.equal(catalog.pl["hist.gaps"](count), gap);
  assert.match(catalog.pl["nav.settings_alert"](count), new RegExp(
    count === 1 ? "1 połączenie niedostępne$"
      : [2, 22].includes(count) ? `${count} połączenia niedostępne$`
      : `${count} połączeń niedostępnych$`));
}

// Count-bearing diagnosis copy must not silently keep a plural adjective/verb for a real singular
// observation. Pin the surfaces that render hourly active-run populations and plain-language labels.
assert.equal(catalog.es["check.cycling.hour_active_runs"](1), "1 ciclo activo");
assert.equal(catalog.fr["check.cycling.hour_active_runs"](1), "1 cycle actif");
assert.equal(catalog.it["check.cycling.hour_active_runs"](1), "1 ciclo attivo");
assert.deepEqual([1, 2, 12].map(catalog.cs["check.cycling.hour_active_runs"]), ["1 aktivní běh", "2 aktivní běhy", "12 aktivních běhů"]);
assert.deepEqual([1, 2, 12].map(catalog.pl["check.cycling.hour_active_runs"]), ["1 aktywny cykl", "2 aktywne cykle", "12 aktywnych cykli"]);
assert.deepEqual([1, 2, 12].map(catalog.uk["check.cycling.hour_active_runs"]), ["1 активний цикл", "2 активні цикли", "12 активних циклів"]);

assert.equal(catalog.sv["check.cycling.hour_active_runs"](1), "1 aktiv körning");
assert.equal(catalog.sv["check.cycling.hour_active_runs"](2), "2 aktiva körningar");
assert.equal(catalog.de["check.cycling.hour_active_runs"](2), "2 aktive Läufe");
assert.equal(catalog.de["check.cycling.stop_tgt_drop"], "Vorlauf-Soll gesunken");
assert.equal(catalog.en["check.cycling.short"], "Heating runs are short on average.");
assert.equal(catalog.de["check.cycling.short"], "Die Heizläufe sind im Schnitt kurz.");
assert.equal(catalog.en["check.cycling.normal"], "Heating runs are long enough on average.");
assert.equal(catalog.de["check.cycling.normal"], "Die Heizläufe dauern im Schnitt lang genug.");

const cyclingFlowSampleArgs = {
  "check.cycling.cond_tag": ["39 °C", "41 °C"],
  "check.cycling.rwt_tag": ["34 °C"],
  "check.cycling.typ_tag": ["~17 L/min"],
};
const cyclingFlowTextKeys = [
  "check.cycling.starts_legend",
  "check.cycling.phase_pause",
  "check.cycling.start_tgt",
  "check.cycling.start_after_defrost",
  "check.cycling.start_after_dhw",
  "check.cycling.start_defrost",
  "check.cycling.stop_low_flow",
  "check.cycling.stop_low_rps",
  "check.cycling.stop_req_off",
  "check.cycling.stop_tgt_drop",
  "check.cycling.stop_normal",
  "check.cycling.running_now",
];
for (const code of codes) {
  const dict = catalog[code];
  for (const [key, args] of Object.entries(cyclingFlowSampleArgs)) {
    const rendered = dict[key](...args);
    assert.ok(rendered.trim(), `${code}/${key} is non-empty`);
    assert.doesNotMatch(rendered, /[()（）]/, `${code}/${key} omits parentheses: ${rendered}`);
  }
  for (const key of cyclingFlowTextKeys) {
    assert.ok(typeof dict[key] === "string" && dict[key].trim().length > 0, `${code}/${key} is non-empty`);
    assert.doesNotMatch(dict[key], /[()（）]/, `${code}/${key} omits parentheses: ${dict[key]}`);
  }
  const lwtOnly = dict["check.cycling.cond_tag"]("39 °C", "");
  assert.ok(lwtOnly.includes("39 °C"), `${code} cond_tag keeps flow temperature when target is empty`);
  assert.doesNotMatch(lwtOnly, /[()（），,]/, `${code} cond_tag omits target separator when target is empty: ${lwtOnly}`);
}

// The specialist copy visible under the schematic remains lazy, but it is no longer allowed to
// fall back to English for any added language. Every diagram target gets a native title and a
// concise explanation; HomeHub register names are keyed by their stable offset, never by prose.
const index = fs.readFileSync(path.join(root, "main/www/index.html"), "utf8");
const inspectKeys = [...new Set([...index.matchAll(/data-insp="([^"]+)"/g)].map((m) => m[1]))].sort();
assert.equal(inspectKeys.length, 40, "specialist-copy gate must track every schematic target");
const inspectNowKeys = new Set(["sgrequest", "ou", "phe", "dt", "pth", "cop", "buh", "bsh",
  "valve", "valve2", "heat", "pump", "pel", "defrost", "quiet", "rhot", "rcold", "wsup",
  "wtank", "wheat", "wret", "flow_switch"]);
const homeHubOffsets = [
  "h1", "h2", "h3", "h4", "h6", "h7", "h9", "h10", "h12", "h13",
  "i21", "i22", "i23", "i30", "i31", "i32", "i33", "i35", "i36", "i37", "i38",
  "i40", "i41", "i42", "i43", "i44", "i45", "i49", "i50", "i51", "i52", "i53",
  "h53", "h54", "h55", "h56", "h57", "h58",
];

function sourceAssignment(source, start, terminator) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing positional source section ${start}`);
  const to = source.indexOf(terminator, from + start.length);
  assert.notEqual(to, -1, `missing close for positional source section ${start}`);
  return source.slice(from, to);
}
function lineAnnotations(source) {
  return [...source.matchAll(/\/\/\s*([a-z0-9_]+)\s*$/gmi)].map((match) => match[1]);
}

function tableLiteral(source, open, close) {
  const from = source.indexOf(open);
  assert.notEqual(from, -1, `missing ${open}`);
  const start = from + open.length - 1;
  const end = source.indexOf(close, start);
  assert.notEqual(end, -1, `missing close for ${open}`);
  const closing = open.endsWith("[") ? "]" : "}";
  const closeAt = source.indexOf(closing, end);
  assert.notEqual(closeAt, -1, `missing literal close for ${open}`);
  return vm.runInNewContext(`(${source.slice(start, closeAt + 1)})`);
}
const descriptionsSource = readAppFragments(["descriptions.js"]);
const historySource = readAppFragments(["history.js"]);
const faultSchema = tableLiteral(descriptionsSource,
  "const DAIKIN_FAULT_CODES = Object.freeze([", "\n]);");
const descriptionSchema = tableLiteral(descriptionsSource, "const DESCRIPTIONS = [", "\n];");
const modelSchema = tableLiteral(historySource, "const MODEL_DESCRIPTIONS = {", "\n};");
assert.equal(descriptionSchema.length, 131, "specialist-copy gate must track every value description");
assert.deepEqual(Object.keys(modelSchema), ["health_fault", "health_dhw_loss", "health_cycling",
  "health_defrost", "health_pressure", "health_flow", "health_heater", "health_retries",
  "free_heap", "max_alloc", "capacity", "capacity_iu", "candidates", "candidates_nocap",
  "oueeprom"], "model-description locale order drifted");
const faultCodes = Array.from(faultSchema, (entry) => entry.code);
assert.equal(faultCodes.length, 63, "fault-code locale order must track every canonical code");
// Defrost share uses only compressor runtime with both input states readable.
const defrostDenominators = {
  es: [/estados de compresor y desescarche legibles/, /tiempo de marcha del compresor/],
  fr: [/états compresseur et dégivrage lisibles/, /temps de marche du compresseur/],
  it: [/stati compressore e sbrinamento leggibili/, /tempo di marcia del compressore/],
  pl: [/czytelnych stanach sprężarki i odszraniania/, /czasu pracy sprężarki/],
  cs: [/čitelném stavu kompresoru i odmrazení/, /doby chodu kompresoru/],
  uk: [/читабельними станами компресора й розморожування/, /часу роботи компресора/],
  zh: [/压缩机及除霜状态均可读/, /压缩机运行时间/],
  ja: [/圧縮機と除霜の状態が両方読める/, /圧縮機運転時間/],
  nb: [/både kompressor- og avrimingsstatus er lesbar/, /kompressorens driftstid/],
  sv: [/både kompressor- och avfrostningsstatus kan läsas/, /kompressorns drifttid/],
  fi: [/sekä kompressorin että sulatuksen tila on luettavissa/, /kompressorin käyntiajasta/],
};
for (const code of faultCodePackCodes) {
  const source = localeSources.get(code);
  const block = source.match(new RegExp(
    `FAULT_CODE_I18N\\.${code}\\s*=\\s*faultCodeValues\\(\\[([\\s\\S]*?)\\],`))?.[1] || "";
  const annotatedCodes = [...block.matchAll(/\/\/\s*([0-9A-Z]{2})\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(annotatedCodes, faultCodes,
    `${code} fault-code translations are not in canonical DAIKIN order`);
}
// The five latest packs also carry fault/Modbus prose and were authored as one positional unit.
// Pin every source annotation there; older packs predate readable per-row annotations, while their
// runtime shape/fingerprint contracts remain covered below.
for (const code of annotatedDomainCodes) {
  const source = localeSources.get(code);
  assert.deepEqual(lineAnnotations(sourceAssignment(source, `INSPECT_I18N.${code}`, "\n);")),
    Array.from(catalogContext.__inspectLocaleKeys),
    `${code} inspector translations are not in canonical target order`);
  assert.deepEqual(lineAnnotations(sourceAssignment(source, `HOMEHUB_LABEL_I18N.${code}`, "\n]);")),
    Array.from(catalogContext.__homeHubLocaleOffsets),
    `${code} HomeHub translations are not in canonical offset order`);
  assert.deepEqual(lineAnnotations(sourceAssignment(source, `DESCRIPTION_I18N.${code}`, "\n]);")),
    Array.from({ length: descriptionSchema.length }, (_, index) => String(index)),
    `${code} value descriptions are not in canonical row order`);
  const modelAnnotations = lineAnnotations(
    sourceAssignment(source, `MODEL_DESCRIPTION_I18N.${code}`, "\n]);"));
  const modelKeys = Object.keys(modelSchema);
  const numericModelOrder = modelKeys.map((_, index) => String(index));
  assert.ok(
    modelAnnotations.length === modelKeys.length &&
      modelAnnotations.every((value, index) =>
        value === modelKeys[index] || value === numericModelOrder[index]),
    `${code} model descriptions are not in canonical key order`,
  );
}

function checkLocalizedRows(code, rows, schema, kind) {
  assert.ok(rows, `${code} ${kind} copy did not register itself`);
  assert.equal(rows.length, schema.length, `${code} ${kind} row count differs from English`);
  rows.forEach((row, index) => {
    assert.ok(Array.isArray(row), `${code} ${kind} row ${index} is not positional copy`);
    assert.ok(row.length === 1 || row.length === 2,
      `${code} ${kind} row ${index} must contain translated what and optional normal copy`);
    row.forEach((text, field) => assert.ok(typeof text === "string" && text.trim(),
      `${code} ${kind} row ${index}/${field} is empty`));
    assert.notEqual(row[0], schema[index].what,
      `${code} ${kind} row ${index} silently retained the English explanation`);
    if (row[1] != null && schema[index].normal != null) {
      assert.notEqual(row[1], schema[index].normal,
        `${code} ${kind} row ${index} silently retained the English normal context`);
    }
  });
}
// German model explanations share the existing lazy asset; loading only its short UI catalog
// cannot mark a partial module ready. English remains the inlined fallback.
assert.deepEqual(Object.keys(catalogContext.__modelDescriptionCopy.de), Object.keys(modelSchema),
  "German external model copy must cover the complete canonical model scope");
assert.deepEqual([...sourceAssignment(localeSources.get("de"), "MODEL_DESCRIPTION_I18N.de", "\n]);")
  .matchAll(/\/\*\s*([^*]+?)\s*\*\//g)].map(match => match[1].trim()), Object.keys(modelSchema),
  "German model-copy comments must preserve the canonical key order");
checkLocalizedRows("de", Object.values(catalogContext.__modelDescriptionCopy.de),
  Object.values(modelSchema), "model-description");
assert.equal(catalogContext.__modelDescriptionCopy.de.health_fault.length, 1,
  "de health_fault must not retain a generic normal sentence");
assert.equal(catalogContext.__modelDescriptionCopy.de.health_retries.length, 1,
  "de health_retries must not retain a generic normal sentence");
assert.equal(vm.runInContext("localeReady('de')", catalogContext), true);
assert.equal(vm.runInContext(`(() => {
  const saved = MODEL_DESCRIPTION_I18N.de;
  MODEL_DESCRIPTION_I18N.de = null;
  const ready = localeReady('de');
  MODEL_DESCRIPTION_I18N.de = saved;
  return ready;
})()`, catalogContext), false, "an incomplete German module must retain the English fallback");
assert.equal(vm.runInContext(`(() => {
  const saved = FAULT_CODE_I18N.de;
  FAULT_CODE_I18N.de = null;
  const ready = localeReady('de');
  FAULT_CODE_I18N.de = saved;
  return ready;
})()`, catalogContext), false, "German must not mark ready without its external fault-code table");
const pressureDescriptionIndex = descriptionSchema.findIndex(row => row.what === "Water pressure in the sealed hydronic circuit.");
assert.ok(pressureDescriptionIndex >= 0, "the shared water pressure description must exist");
for (const code of codes.slice(2)) {
  const inspect = catalogContext.__inspectCopy[code];
  assert.ok(inspect, `${code} specialist inspector copy did not register itself`);
  assert.deepEqual(Object.keys(inspect).filter((key) => key !== "held" && key !== "held_unknown").sort(), inspectKeys,
    `${code} specialist inspector targets differ from the SVG`);
  for (const key of inspectKeys) {
    assert.ok(["string", "function"].includes(typeof inspect[key].t),
      `${code}/INSPECT.${key}.t is missing`);
    if (key === "wp") {
      assert.equal(inspect[key].what, undefined, `${code} must use the shared pressure description`);
    } else {
      assert.ok(["string", "function"].includes(typeof inspect[key].what),
        `${code}/INSPECT.${key}.what is missing`);
    }
    assert.equal(typeof inspect[key].aria, "string", `${code}/INSPECT.${key}.aria is missing`);
    if (inspectNowKeys.has(key)) assert.equal(typeof inspect[key].now, "function",
      `${code}/INSPECT.${key}.now is missing`);
  }
  assert.equal(typeof inspect.held?.lead, "string", `${code}/INSPECT.held.lead is missing`);
  assert.equal(typeof inspect.held?.why, "string", `${code}/INSPECT.held.why is missing`);
  assert.equal(typeof inspect.held_unknown, "string", `${code}/INSPECT.held_unknown is missing`);

  const labels = catalogContext.__homeHubCopy[code];
  assert.ok(labels, `${code} HomeHub label table did not register itself`);
  assert.deepEqual(Object.keys(labels), homeHubOffsets,
    `${code} HomeHub label keys differ from the firmware contract`);
  for (const offset of homeHubOffsets)
    assert.ok(String(labels[offset]).trim(), `${code}/HomeHub ${offset} is empty`);

  checkLocalizedRows(code, catalogContext.__descriptionCopy[code], descriptionSchema,
    "value-description");
  assert.equal(catalogContext.__descriptionCopy[code][pressureDescriptionIndex].length, 2,
    `${code} pressure copy needs separate description and normal text`);
  const modelCopy = catalogContext.__modelDescriptionCopy[code] || {};
  const modelRows = Object.values(modelCopy);
  checkLocalizedRows(code, modelRows, Object.values(modelSchema), "model-description");
  assert.equal(modelCopy.health_fault.length, 1,
    `${code} health_fault must not retain a generic normal sentence`);
  assert.equal(modelCopy.health_retries.length, 1,
    `${code} health_retries must not retain a generic normal sentence`);
  const joined = (id) => modelCopy[id].join(" ");
  assert.match(joined("health_dhw_loss"), /0[,.]8/, `${code} loses the 0.8 K/h project threshold`);
  assert.doesNotMatch(joined("health_dhw_loss"), /1[,.]85/,
    `${code} must not revive the removed upper cooling detection limit`);
  assert.doesNotMatch(joined("health_cycling").replace("10", ""), /\d|X10A|Daikin|rps/,
    `${code} cycling model copy must stay in plain language`);
  assert.match(modelCopy.health_cycling[1], /10/, `${code} loses the ten-minute reference for heating`);
  assert.match(joined("health_defrost"), /15\s*%/, `${code} loses the 15% defrost heuristic`);
  assert.match(joined("health_defrost"), /\b3\b/, `${code} loses the three-defrost minimum`);
  assert.match(joined("health_defrost"), defrostDenominators[code][0],
    `${code} defrost runtime must require both readable states`);
  assert.match(joined("health_defrost"), defrostDenominators[code][1],
    `${code} defrost share must name compressor runtime`);
  assert.match(joined("health_pressure"), /1[,.]0|1\s*bar/i,
    `${code} loses the 1.0 bar pressure threshold`);
  assert.match(joined("health_pressure"), /\b60\b/, `${code} loses the 60 s warning dwell`);
  assert.match(joined("health_flow"), /\b60\b/, `${code} loses the pump run-up window`);
  assert.match(joined("health_heater"), /BUH/, `${code} loses the space-heater scope`);
  assert.match(joined("health_heater"), /BSH/, `${code} loses the tank-heater scope`);
  assert.match(joined("free_heap"), /\b24\b/, `${code} loses the 24-hour trend context`);
  assert.match(joined("free_heap"), /5/, `${code} loses the five-minute flash-bucket context`);
  assert.match(joined("max_alloc"), /TLS/, `${code} loses the contiguous-block TLS context`);
  assert.match(joined("max_alloc"), /OTA/, `${code} loses the contiguous-block OTA context`);
  const pumpDesc = catalogContext.__descriptionCopy[code][38]?.[0] || "";
  assert.match(pumpDesc, /\b0\b/, `${code} pump-signal description loses raw 0 max command`);
  assert.match(pumpDesc, /\b100\b/, `${code} pump-signal description loses raw 100 stop command`);
  assert.match(pumpDesc, /RPM/i, `${code} pump-signal description loses no-RPM clarification`);
}

// Registration alone is insufficient: the screenshot regression was a native row heading whose
// real accordion renderer still chose English prose. Execute the production resolver and body
// builder for every localized row so a table that exists but is not wired into a render path fails.
{
  const runtimeContext = vm.createContext({
    navigator: { language: "en" },
    localStorage: { getItem: () => null, setItem: () => {} },
    document: { getElementById: () => null, documentElement: {}, querySelectorAll: () => [] },
    labelSchematicHits: () => {},
  });
  const runtimeSource = readAppFragments(["i18n.js", "descriptions.js", "history.js"]) +
    codes.slice(1).map((code) => readUiLocale(code)).join("");
  vm.runInContext(`${runtimeSource}; globalThis.__copyRuntime = { activateLang, esc, DESCRIPTIONS,
    MODEL_DESCRIPTIONS, descBodyHtml, descriptionCopy, modelDescriptionCopy, faultCodeDetailHtml,
    DAIKIN_FAULT_CODES, FAULT_CODE_I18N, MB_DELTA_I18N, mbDeltaHtml };`, runtimeContext,
    { filename: "localized-description-runtime.js" });
  const api = runtimeContext.__copyRuntime;
  for (const code of codes.slice(2)) {
    api.activateLang(code);
    api.DESCRIPTIONS.forEach((entry, index) => {
      if (entry.faultCode) return; // faultCodeDetailHtml has its own separately gated 13-language map
      const localized = api.descriptionCopy(entry);
      const html = api.descBodyHtml(entry, "", localized);
      assert.ok(html.includes(api.esc(localized[0])),
        `${code} value-description ${index} renderer did not use its native text`);
      if (entry.re.test("Defrost Operation") || entry.re.test("Defrost / Restart"))
        assert.ok(localized[1]?.trim() && html.includes(api.esc(localized[1])),
          `${code} defrost descriptions need a separate localized Normal section`);
    });
    for (const [id, entry] of Object.entries(api.MODEL_DESCRIPTIONS)) {
      const localized = api.modelDescriptionCopy(id);
      const html = api.descBodyHtml(entry, undefined, localized);
      assert.ok(html.includes(api.esc(localized[0])),
        `${code} model-description ${id} renderer did not use its native text`);
    }
    if (faultCodePackCodes.includes(code)) {
      const fault = api.FAULT_CODE_I18N[code];
      const u4 = api.DAIKIN_FAULT_CODES.findIndex((entry) => entry.code === "U4");
      assert.ok(api.faultCodeDetailHtml("U4").includes(api.esc(fault.values[u4])),
        `${code} fault-code renderer did not use its lazy native meaning`);
      for (const unavailableInput of [null, "--", "—"]) {
        const html = api.faultCodeDetailHtml(unavailableInput);
        assert.ok(html.includes(api.esc(fault.unavailable)),
          `${code} fault-code renderer did not use its native unavailable text for ${JSON.stringify(unavailableInput)}`);
        assert.ok(!html.includes(api.esc(fault.none)),
          `${code} fault-code renderer confused ${JSON.stringify(unavailableInput)} with transmitted no-fault`);
      }
      for (const noneInput of ["", "00"]) {
        const html = api.faultCodeDetailHtml(noneInput);
        assert.ok(html.includes(api.esc(fault.none)),
          `${code} fault-code renderer did not use its native no-fault text for ${JSON.stringify(noneInput)}`);
        assert.ok(!html.includes(api.esc(fault.unavailable)),
          `${code} fault-code renderer confused ${JSON.stringify(noneInput)} with unavailable`);
      }
    }
    if (lazyDomainCodes.includes(code)) {
      const reason = api.MB_DELTA_I18N[code].outdoor_air;
      assert.ok(api.mbDeltaHtml({ concept: "outdoor_air", value: "--" }, { value: "--" })
        .includes(api.esc(reason)), `${code} source-difference renderer did not use its lazy native reason`);
    }
  }
}

// Browser detection selects the primary BCP-47 subtag; unsupported languages fail closed to the
// embedded English catalog. A cached supported choice wins on first paint.
for (const code of codes) {
  const c = context(`${code}-${code.toUpperCase()}`);
  vm.runInContext(`${base}; globalThis.__lang = LANG; globalThis.__supported = UI_LANGS;`, c);
  assert.equal(c.__lang, code, `${code} browser language must be detected`);
  assert.deepEqual(Array.from(c.__supported), codes, "browser and selector language sets drifted");
}
{
  const c = context("no-NO");
  vm.runInContext(`${base}; globalThis.__lang = LANG;`, c);
  assert.equal(c.__lang, "nb", "generic Norwegian browser language must select Bokmal");
}
{
  const c = context("pt-BR", "uk");
  vm.runInContext(`${base}; globalThis.__lang = LANG;`, c);
  assert.equal(c.__lang, "uk", "a valid cached device language must win on first paint");
}
{
  const c = context("pt-BR", "not-a-locale");
  vm.runInContext(`${base}; globalThis.__lang = LANG;`, c);
  assert.equal(c.__lang, "en", "unknown browser/cache languages must fall back to English");
}

// The production loader must coalesce concurrent requests and evaluate only a same-device script.
{
  let c;
  let appended = 0;
  const document = {
    getElementById: () => null,
    createElement: () => ({}),
    head: { appendChild: (script) => {
      appended += 1;
      assert.equal(script.src, "/locale.js?lang=es");
      vm.runInContext(readUiLocale("es"), c, { filename: "main/www/locales/es.js" });
      script.onload();
    } },
  };
  c = vm.createContext({
    navigator: { language: "en" }, document,
    localStorage: { getItem: () => null, setItem: () => {} },
  });
  vm.runInContext(`${base}; globalThis.__loadLocale = loadLocale;`, c);
  const results = await Promise.all([c.__loadLocale("es"), c.__loadLocale("es")]);
  assert.deepEqual(Array.from(results), [true, true]);
  assert.equal(appended, 1, "concurrent locale loads must share one request");
}

// A classic script can execute its first assignment and then fail; browsers still complete the
// network load. Do not activate that half-registered language and expose English specialist islands.
{
  let c;
  const document = {
    getElementById: () => null,
    createElement: () => ({}),
    head: { appendChild: (script) => {
      vm.runInContext("I18N.es = {};", c);
      script.onload();
    } },
  };
  c = vm.createContext({ navigator: { language: "en" }, document,
    localStorage: { getItem: () => null, setItem: () => {} } });
  vm.runInContext(`${base}; globalThis.__loadLocale = loadLocale;`, c);
  assert.equal(await c.__loadLocale("es"), false,
    "a partial locale must fail closed until every specialist table registered");
}

const dashboard = readAppFragments(["dashboard.js"]);
const choices = dashboard.match(/const LANGUAGE_CHOICES = Object\.freeze\(\[([^\]]+)\]\)/)?.[1]
  .match(/"([a-z]{2})"/g)?.map((value) => value.slice(1, -1)) || [];
assert.deepEqual(choices, codes, "Firmware-card choices must match browser support exactly");
assert.match(dashboard,
  /langRow\(uiLangSupported\(s\.ui\?\.lang\) \? s\.ui\.lang : "auto"\)/,
  "Firmware-card current value must accept every supported device language");
assert.match(dashboard,
  /descBodyHtml\(d,\s*undefined,\s*modelDescriptionCopy\(id\)\)/,
  "the ESP32 free-heap and largest-block accordions must pass their localized model copy");

// Locale modules are separate from the startup response. Apply the per-source cap with CMake's
// pinned encoder, and use zlib on the same minified bytes as the compression comparison.
const app = readAppSource();
for (const code of codes.slice(1)) assert.doesNotMatch(app, new RegExp(`I18N\\.${code}\\s*=`));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "daikin-locales-"));
let localeGzipTotal = 0;
let firmwareLocaleGzipTotal = 0;
let packGzipTotal = 0;
try {
  const tool = path.join(root, "tools/web_asset/minify_js_and_gzip.py");
  for (const code of codes.slice(1)) {
    const packed = path.join(work, `${code}.zopfli.js.gz`);
    const encode = () => childProcess.spawnSync("python3", [
      tool, "--input", path.join(root, `main/www/locales/${code}.js`), "--output", packed,
      "--gzip-encoder", "zopfli", "--max-gzip-bytes", "32768",
    ], { cwd: root, encoding: "utf8" });
    const first = encode();
    assert.equal(first.status, 0, first.stderr || first.stdout);
    const bytes = fs.readFileSync(packed);
    assert.ok(bytes.length <= 32768, `${code} locale exceeds its production gzip budget`);
    firmwareLocaleGzipTotal += bytes.length;
    const minified = zlib.gunzipSync(bytes);
    assert.doesNotThrow(() => new vm.Script(minified.toString("utf8"), { filename: `${code}.min.js` }),
      `${code} minified locale must still parse`);
    const reference = zlib.gzipSync(minified, { level: 9 });
    localeGzipTotal += reference.length;
    assert.ok(bytes.length < reference.length, "the pinned encoder must beat the zlib comparison");
    if (code === "de") {
      const second = encode();
      assert.equal(second.status, 0, second.stderr || second.stdout);
      assert.deepEqual(fs.readFileSync(packed), bytes, "locale encoding must be deterministic");
    }
  }
  const packDir = path.join(work, "packs");
  const metadata = path.join(work, "locale-packs.json");
  const bundled = childProcess.spawnSync("python3", [
    path.join(root, "tools/web_asset/build_locale_bundle.py"),
    "--locale-dir", path.join(root, "main/www/locales"), "--locales", ...codes.slice(1),
    "--output-dir", packDir, "--metadata", metadata, "--max-gzip-bytes", "296960",
  ], { cwd: root, encoding: "utf8" });
  assert.equal(bundled.status, 0, bundled.stderr || bundled.stdout);
  const manifest = JSON.parse(fs.readFileSync(metadata, "utf8"));
  assert.deepEqual(manifest.locales, codes.slice(1), "locale packs must cover every external locale");
  assert.equal(manifest.packs.length, 5, "locales must split into the five canonical packs");
  packGzipTotal = manifest.packs.reduce(
    (n, pack) => n + fs.statSync(path.join(packDir, `locale-${pack.name}.js.gz`)).size, 0);
  assert.equal(manifest.total_gzip_bytes, packGzipTotal);
  assert.equal(manifest.sources.reduce((n, item) => n + item.source_gzip_bytes, 0),
    firmwareLocaleGzipTotal, "pack quality gates must use the same per-file minifier and encoder");
  for (const pack of manifest.packs) {
    if (pack.name === "de") assert.equal(pack.encoding, "gzip");
    else {
      assert.equal(pack.encoding, "lzma+gzip");
      assert.ok(pack.framed_bytes <= 1572864, `${pack.name} decoded frame must stay within 1.5 MiB`);
    }
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
// Apply the 290 KiB flash-growth guard to the five embedded locale packs. Per-source 32 KiB
// quality caps, decoded-source parity (test_locale_bundle.mjs), and the signed image gate remain
// independent.
assert.ok(packGzipTotal <= 296960,
  `embedded locale packs use ${packGzipTotal} bytes and exceed the 290 KiB growth guard`);
assert.ok(firmwareLocaleGzipTotal <= localeGzipTotal - 4096,
  "pinned per-source compression must recover at least one flash sector without dropping copy");
assert.ok(packGzipTotal <= firmwareLocaleGzipTotal - 4096,
  "five-pack locale delivery must recover at least one flash sector without dropping copy");

const cmake = fs.readFileSync(path.join(root, "main/CMakeLists.txt"), "utf8");
const status = fs.readFileSync(path.join(root, "main/http_status.cpp"), "utf8");
const server = fs.readFileSync(path.join(root, "main/http_server.cpp"), "utf8");
assert.match(cmake, /set\(UI_LOCALE_CODES de es fr it pl cs uk zh ja nb sv fi\)/);
assert.match(cmake, /set\(UI_LOCALE_PACK_NAMES de romance slavic nordic cjk\)/);
assert.match(cmake, /set\(UI_LOCALE_GZIP_MAX_BYTES 32768\)/);
assert.match(cmake, /set\(UI_LOCALE_PACKS_MAX_BYTES 296960\)/);
assert.match(cmake, /\$\{UI_LOCALE_PACK_FILES\}/, "the five locale packs must be embedded");
assert.doesNotMatch(cmake, /EMBED_FILES[\s\S]*\$\{UI_LOCALE_GZIP_FILES\}/,
  "individual quality-check artifacts must not also consume firmware flash");
assert.match(cmake, /--output "\$\{locale_gz\}"\s+--gzip-encoder zopfli/,
  "firmware locales must retain the pinned compression that fits the signed image");
assert.match(cmake, /DEPENDS "\$\{locale_src\}" "\$\{UI_LOCALE_MINIFIER\}" "\$\{UI_MINIFIER\}"/,
  "locale assets must rebuild when the shared JavaScript minifier changes");
const expectedPacks = new Map([
  ["de", "de"], ["es", "romance"], ["fr", "romance"], ["it", "romance"],
  ["pl", "slavic"], ["cs", "slavic"], ["uk", "slavic"],
  ["nb", "nordic"], ["sv", "nordic"], ["fi", "nordic"],
  ["zh", "cjk"], ["ja", "cjk"],
]);
for (const code of codes.slice(1)) {
  const pack = expectedPacks.get(code);
  assert.match(status, new RegExp(`\\{"${code}", locale_${pack}_js_gz_start, locale_${pack}_js_gz_end\\}`),
    `${code} compressed asset is not routed to ${pack}`);
}
assert.match(status,
  /http_send_gzip\(req,\s*"text\/javascript; charset=utf-8",\s*asset\.start,\s*asset\.end\)/,
  "locale route must serve the checked gzip artifacts");
assert.match(status, /"\/locale\.js", HTTP_GET, h_locale/);
assert.match(server, /cfg\.max_uri_handlers = 39/);

console.log(`UI locales: ${codes.length} catalogs × ${englishKeys.length} keys; lazy assets bounded and routed`);
