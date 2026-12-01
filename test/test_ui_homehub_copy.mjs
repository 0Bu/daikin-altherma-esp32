// Semantic contract for every HomeHub row: manufacturer identity, localized visual labels and
// localized explanations. Coverage alone is insufficient here — a setpoint used to match the
// generic "thermostat" bit text and was therefore described as an ON/OFF demand signal.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { readAppFragments, readUiLocale } from "../tools/ui/read_app_source.mjs";

const descriptionsSource = readAppFragments(["descriptions.js"]);
const historySource = readAppFragments(["history.js"]);
const map = fs.readFileSync(new URL("../main/def/homehub.hpp", import.meta.url), "utf8");

const descriptionContext = { LANG: "en" };
vm.createContext(descriptionContext);
vm.runInContext(descriptionsSource + "\nthis.__descriptions = DESCRIPTIONS;", descriptionContext,
  { filename: "main/www/js/descriptions.js" });
const descriptions = descriptionContext.__descriptions;

const rowRe = /\{\s*(\d+)\s*,\s*MbFunc::(\w+)[^}]*?"((?:[^"\\]|\\.)*)"\s*(?:,\s*HomeHubValueKind::(\w+)\s*)?\}/g;
const spacePrefix = { ReadHolding: "h", ReadInput: "i", ReadDiscrete: "d" };
const spaceName = { ReadHolding: "holding", ReadInput: "input", ReadDiscrete: "discrete" };
const rows = [...map.matchAll(rowRe)].map((m) => ({
  off: Number(m[1]), space: spaceName[m[2]], key: `${spacePrefix[m[2]]}${m[1]}`,
  label: m[3].replace(/\\(["\\])/g, "$1"), kind: m[4] || "Number",
}));
assert.equal(rows.length, 38, "all 38 curated HomeHub registers must be audited");

const firstDescription = (label) => descriptions.find((d) => {
  d.re.lastIndex = 0;
  return d.re.test(label);
});

function labels(lang) {
  const offsets = ("h1 h2 h3 h4 h6 h7 h9 h10 h12 h13 i21 i22 i23 i30 i31 i32 i33 i35 i36 i37 " +
    "i38 i40 i41 i42 i43 i44 i45 i49 i50 i51 i52 i53 h53 h54 h55 h56 h57 h58").split(" ");
  const context = {
    LANG: lang,
    I18N: Object.create(null),
    localeValues: () => ({}),
    inspectValues: () => ({}),
    homeHubValues: (values) => Object.fromEntries(offsets.map((offset, index) =>
      [offset, values[index]])),
    descriptionValues: (values) => values,
    modelDescriptionValues: (values) => values,
    INSPECT_I18N: Object.create(null),
    HOMEHUB_LABEL_I18N: Object.create(null),
    DESCRIPTION_I18N: Object.create(null),
    MODEL_DESCRIPTION_I18N: Object.create(null),
    FAULT_CODE_I18N: Object.create(null),
    MB_DELTA_I18N: Object.create(null),
    faultCodeValues: (values, none, unknown, unavailable) => ({ values, none, unknown, unavailable }),
    mbDeltaValues: (values) => ({ outdoor_air: values[0], room_temp: values[1] }),
  };
  vm.createContext(context);
  if (!["en", "de"].includes(lang))
    vm.runInContext(readUiLocale(lang), context, { filename: `main/www/locales/${lang}.js` });
  vm.runInContext(historySource +
    "\nthis.__api = { displayHomeHubLabel, HOMEHUB_LABEL_DE, HOMEHUB_LABEL_I18N, DESCRIPTION_I18N };", context,
  { filename: "main/www/app.sources" });
  return context.__api;
}
const deLabels = labels("de");
const enLabels = labels("en");
const localizedLabels = Object.fromEntries(["es", "fr", "it", "pl", "cs", "uk", "zh", "ja", "nb", "sv", "fi"]
  .map((lang) => [lang, labels(lang)]));

const expected = new Map([
  ["i21", ["Unit abnormality", "Diagnosezustand der Anlage"]],
  ["i22", ["Unit abnormality code", "Fehlercode der Anlage"]],
  ["i23", ["Unit abnormality sub code", "Fehlersubcode der Anlage"]],
  ["i30", ["Circulation pump running", "Umwälzpumpe aktiv"]],
  ["i31", ["Compressor running", "Verdichter aktiv"]],
  ["i32", ["Booster heater run", "Heizstab aktiv"]],
  ["i33", ["Disinfection operation", "Speicherdesinfektion aktiv"]],
  ["i35", ["Defrost / Restart", "Abtauen oder Wiederanlauf"]],
  ["i36", ["Hot start", "Warmstart"]],
  ["i37", ["3-way valve", "Position des 3-Wege-Ventils"]],
  ["i38", ["Current operation mode", "Aktueller Heiz- oder Kühlmodus"]],
  ["i52", ["DHW normal operation", "Warmwasserbetrieb"]],
  ["i53", ["Space heating/cooling normal operation", "Raumheiz- oder Kühlbetrieb"]],
  ["i40", ["Leaving water temperature PHE", "Vorlauftemperatur am Plattenwärmetauscher"]],
  ["i41", ["Leaving water temperature BUH", "Vorlauftemperatur nach dem Zusatzheizer"]],
  ["i42", ["Return water temperature", "Rücklauftemperatur"]],
  ["i43", ["Domestic Hot Water temperature", "Warmwasserspeichertemperatur"]],
  ["i44", ["Outside air temperature", "Außentemperatur"]],
  ["i45", ["Liquid refrigerant temperature", "Kältemitteltemperatur der Flüssigkeitsleitung"]],
  ["i49", ["Flow rate", "Volumenstrom"]],
  ["i50", ["Remote controller room temperature Main", "Raumtemperatur der Hauptzone"]],
  ["i51", ["Heat pump power consumption", "Elektrische Leistungsaufnahme"]],
  ["h1", ["Leaving water Main Heating setpoint", "Heiz-Vorlaufsollwert der Hauptzone"]],
  ["h2", ["Leaving water Main Cooling setpoint", "Kühl-Vorlaufsollwert der Hauptzone"]],
  ["h3", ["Operation mode", "Heiz- oder Kühlmodus"]],
  ["h4", ["Space heating/cooling ON/OFF", "Raumheizung oder -kühlung freigegeben"]],
  ["h6", ["Room thermostat control Heating setpoint Main", "Heiz-Solltemperatur der Hauptzone"]],
  ["h7", ["Room thermostat control Cooling setpoint Main", "Kühl-Solltemperatur der Hauptzone"]],
  ["h9", ["Quiet mode operation", "Leisebetrieb"]],
  ["h10", ["DHW reheat setpoint", "Sollwert für Warmwasser-Nachheizung"]],
  ["h12", ["DHW reheat ON/OFF", "Warmwasser-Nachheizung freigegeben"]],
  ["h13", ["DHW booster mode ON/OFF", "Warmwasser-Booster-Modus"]],
  ["h53", ["Weather dependent mode Main", "Witterungsgeführter Modus Hauptzone"]],
  ["h54", ["Leaving water Main Heating offset", "Vorlaufkorrektur der Haupt-Heizzone"]],
  ["h55", ["Leaving water Main Cooling offset", "Kühl-Vorlaufkorrektur der Hauptzone"]],
  ["h56", ["Smart Grid operation mode", "Smart-Grid-Betriebsart"]],
  ["h57", ["Power limit during Recommended on / buffering", "Leistungsgrenze für Pufferung"]],
  ["h58", ["General power limit", "Allgemeine Leistungsgrenze"]],
]);

assert.equal(expected.size, rows.length, "the expected label contract must cover every row");
for (const row of rows) {
  const names = expected.get(row.key);
  assert.ok(names, `missing expected labels for key ${row.key}`);
  assert.equal(row.label, names[0], `manufacturer label at ${row.key}`);
  assert.equal(enLabels.displayHomeHubLabel(row),
    names[0].replace(/[\s.]+ON\/OFF\s*$/i, ""), `English visual label at ${row.key}`);
  assert.equal(deLabels.displayHomeHubLabel(row), names[1], `German visual label at ${row.key}`);
  for (const [lang, api] of Object.entries(localizedLabels)) {
    assert.equal(api.displayHomeHubLabel(row), api.HOMEHUB_LABEL_I18N[lang][row.key],
      `${lang} visual label at ${row.key}`);
    const localized = api.DESCRIPTION_I18N[lang]?.[descriptions.indexOf(firstDescription(row.label))];
    assert.ok(Array.isArray(localized) && localized[0]?.trim(),
      `${lang} explanation at ${row.key}`);
    assert.notEqual(localized[0], firstDescription(row.label).what,
      `${lang} explanation at ${row.key} must not fall back to English`);
  }
  assert.doesNotMatch(names[1], /[()]/,
    `German visual label at offset ${row.off} should read fluently without parenthetical qualifiers`);

  const d = firstDescription(row.label);
  assert.ok(d, `missing description for ${row.label}`);
  assert.ok(d.what?.trim() && d.de?.what?.trim(), `bilingual explanation for ${row.label}`);
  if (d.normal !== undefined) {
    assert.ok(d.normal.trim() && d.de?.normal?.trim(), `bilingual Normal text for ${row.label}`);
  }

  if (row.kind === "Binary") {
    const en = `${d.what} ${d.normal || ""}`;
    const de = `${d.de.what} ${d.de.normal || ""}`;
    for (const state of ["ON", "OFF"]) {
      assert.match(en, new RegExp(`\\b${state}\\b`), `${row.label}: English must name ${state}`);
    }
    for (const state of ["An", "Aus"]) {
      assert.match(de, new RegExp(`\\b${state}\\b`), `${row.label}: German must name ${state}`);
    }
    assert.doesNotMatch(de, /\b(?:ON|OFF)\b/,
      `${row.label}: German status prose must use the visible An/Aus states`);
    assert.doesNotMatch(de,
      /standardmäßig\s+(?:ein|aus)|\b(?:Status|Wert|Modus)\s+(?:ist|steht auf)\s+ein\b|\b(?:eingeschaltet|ausgeschaltet)\b/i,
      `${row.label}: German status prose must use the visible An/Aus states`);
  }
}

const enumStates = {
  UnitAbnormality: [["No error", "Kein Fehler"], ["Fault", "Fehler"], ["Warning", "Warnung"]],
  OperationMode: [["Auto", "Auto"], ["Heating", "Heizen"], ["Cooling", "Kühlen"]],
  CurrentOperationMode: [["Heating", "Heizen"], ["Cooling", "Kühlen"]],
  ThreeWayValve: [["Space heating", "Raumheizung"], ["DHW", "Brauchwarmwasser"]],
  SmartGridMode: [["Free running", "Freier Betrieb"], ["Forced off", "Zwangsabschaltung"],
                  ["Recommended on", "Empfehlung ein"], ["Forced on", "Erzwungen ein"]],
};
for (const row of rows.filter((r) => enumStates[r.kind])) {
  const d = firstDescription(row.label);
  const en = `${d.what} ${d.normal || ""}`;
  const de = `${d.de.what} ${d.de.normal || ""}`;
  for (const [canonical, german] of enumStates[row.kind]) {
    assert.ok(en.includes(canonical), `${row.label}: English copy must name ${canonical}`);
    assert.ok(de.includes(german), `${row.label}: German copy must name ${german}`);
  }
}

for (const off of [6, 7]) {
  const d = firstDescription(rows.find((r) => r.off === off).label);
  assert.equal(d.exact, true, `offset ${off} needs the exact setpoint explanation`);
  assert.match(d.what, /temperature setpoint/i);
  assert.doesNotMatch(d.what, /currently asking the outdoor unit/i);
}
const quiet = firstDescription(rows.find((r) => r.off === 9).label);
assert.doesNotMatch(`${quiet.normal} ${quiet.de.normal}`, /default|standardmäßig/i);
const reheat = firstDescription(rows.find((r) => r.off === 10).label);
assert.match(`${reheat.normal} ${reheat.de.normal}`, /hysteresis/i);

const indoorMode = firstDescription("I/U operation mode");
assert.equal(indoorMode.de.what,
  "Die aktuelle Regler-Betriebsart der Wasserseite: Stopp, Heizen, Kühlen, Warmwasser oder eine Kombination. Die Betriebsart allein belegt weder einen laufenden Verdichter noch eine nutzbare Heiz- oder Kälteleistung.");
assert.match(indoorMode.de.normal, /Aktivitätszeile.*steht hier Warmwasser/);
assert.doesNotMatch(`${indoorMode.de.what} ${indoorMode.de.normal}`,
  /Wasserseite \(|Heizen\+Warmwasser|\bWW\b/,
  "the German operation-mode explanation uses fluent copy and the visible state names");

console.log("HomeHub copy: 38/38 values, labels and localized explanations are semantically pinned");
