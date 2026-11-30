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

const rowRe = /\{\s*(\d+)\s*,\s*MbFunc::[^}]*?"((?:[^"\\]|\\.)*)"\s*(?:,\s*HomeHubValueKind::(\w+)\s*)?\}/g;
const rows = [...map.matchAll(rowRe)].map((m) => ({
  off: Number(m[1]), label: m[2].replace(/\\(["\\])/g, "$1"), kind: m[3] || "Number",
}));
assert.equal(rows.length, 37, "all 37 curated HomeHub registers must be audited");

const firstDescription = (label) => descriptions.find((d) => {
  d.re.lastIndex = 0;
  return d.re.test(label);
});

function labels(lang) {
  const offsets = [1, 2, 3, 4, 6, 7, 9, 10, 12, 13, 21, 22, 23, 30, 31, 32, 33, 35, 36, 37,
    38, 40, 41, 42, 43, 44, 45, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58];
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
  [21, ["Unit abnormality", "Diagnosezustand der Anlage"]],
  [22, ["Unit abnormality code", "Fehlercode der Anlage"]],
  [23, ["Unit abnormality sub code", "Fehlersubcode der Anlage"]],
  [30, ["Circulation pump running", "Umwälzpumpe aktiv"]],
  [31, ["Compressor running", "Verdichter aktiv"]],
  [32, ["Booster heater run", "Heizstab aktiv"]],
  [33, ["Disinfection operation", "Speicherdesinfektion aktiv"]],
  [35, ["Defrost / Restart", "Abtauen oder Wiederanlauf"]],
  [36, ["Hot start", "Warmstart"]],
  [37, ["3-way valve", "Position des 3-Wege-Ventils"]],
  [38, ["Current operation mode", "Aktueller Heiz- oder Kühlmodus"]],
  [52, ["DHW normal operation", "Warmwasserbetrieb"]],
  [53, ["Space heating/cooling normal operation", "Raumheiz- oder Kühlbetrieb"]],
  [40, ["Leaving water temperature PHE", "Vorlauftemperatur am Plattenwärmetauscher"]],
  [41, ["Leaving water temperature BUH", "Vorlauftemperatur nach dem Zusatzheizer"]],
  [42, ["Return water temperature", "Rücklauftemperatur"]],
  [43, ["Domestic Hot Water temperature", "Warmwasserspeichertemperatur"]],
  [44, ["Outside air temperature", "Außentemperatur"]],
  [45, ["Liquid refrigerant temperature", "Kältemitteltemperatur der Flüssigkeitsleitung"]],
  [49, ["Flow rate", "Volumenstrom"]],
  [50, ["Remote controller room temperature Main", "Raumtemperatur der Hauptzone"]],
  [51, ["Heat pump power consumption", "Elektrische Leistungsaufnahme"]],
  [1, ["Leaving water Main Heating setpoint", "Heiz-Vorlaufsollwert der Hauptzone"]],
  [2, ["Leaving water Main Cooling setpoint", "Kühl-Vorlaufsollwert der Hauptzone"]],
  [3, ["Operation mode", "Heiz- oder Kühlmodus"]],
  [4, ["Space heating/cooling ON/OFF", "Raumheizung oder -kühlung freigegeben"]],
  [6, ["Room thermostat control Heating setpoint Main", "Heiz-Solltemperatur der Hauptzone"]],
  [7, ["Room thermostat control Cooling setpoint Main", "Kühl-Solltemperatur der Hauptzone"]],
  [9, ["Quiet mode operation", "Leisebetrieb"]],
  [10, ["DHW reheat setpoint", "Sollwert für Warmwasser-Nachheizung"]],
  [12, ["DHW reheat ON/OFF", "Warmwasser-Nachheizung freigegeben"]],
  [13, ["DHW booster mode ON/OFF", "Warmwasser-Booster-Modus"]],
  [54, ["Leaving water Main Heating offset", "Vorlaufkorrektur der Haupt-Heizzone"]],
  [55, ["Leaving water Main Cooling offset", "Kühl-Vorlaufkorrektur der Hauptzone"]],
  [56, ["Smart Grid operation mode", "Smart-Grid-Betriebsart"]],
  [57, ["Power limit during Recommended on / buffering", "Leistungsgrenze für Pufferung"]],
  [58, ["General power limit", "Allgemeine Leistungsgrenze"]],
]);

assert.equal(expected.size, rows.length, "the expected label contract must cover every row");
for (const row of rows) {
  const names = expected.get(row.off);
  assert.ok(names, `missing expected labels for offset ${row.off}`);
  assert.equal(row.label, names[0], `manufacturer label at offset ${row.off}`);
  assert.equal(enLabels.displayHomeHubLabel(row),
    names[0].replace(/[\s.]+ON\/OFF\s*$/i, ""), `English visual label at offset ${row.off}`);
  assert.equal(deLabels.displayHomeHubLabel(row), names[1], `German visual label at offset ${row.off}`);
  for (const [lang, api] of Object.entries(localizedLabels)) {
    assert.equal(api.displayHomeHubLabel(row), api.HOMEHUB_LABEL_I18N[lang][row.off],
      `${lang} visual label at offset ${row.off}`);
    const localized = api.DESCRIPTION_I18N[lang]?.[descriptions.indexOf(firstDescription(row.label))];
    assert.ok(Array.isArray(localized) && localized[0]?.trim(),
      `${lang} explanation at offset ${row.off}`);
    assert.notEqual(localized[0], firstDescription(row.label).what,
      `${lang} explanation at offset ${row.off} must not fall back to English`);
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

console.log("HomeHub copy: 37/37 values, labels and localized explanations are semantically pinned");
