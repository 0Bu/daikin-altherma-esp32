// Dynamic-control rows use the real production renderer. Every label owns a collapsible information
// tongue, while compact source values on the right open independent editors. This guards the
// split-action contract, source status presentation and all configured/unconfigured use-cases.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readAppFragments, readUiLocale } from "../tools/ui/read_app_source.mjs";

const source = readAppFragments(["dashboard.js"]);
const labels = {


































  "board.title": "Board-Hardware",

























































  "env.title": "Außensensor",
  "env.collecting": "Messwerte werden erfasst",
  "env.unavailable": "Sensor nicht erreichbar",
  "card.proto_title": "Protokoll",
  "card.fw_title": "Firmware",
  "card.hplink": "Wärmepumpen-Verbindung",
  "card.online": "Online",
  "card.offline": "Offline",
  "card.protocol": "Protokoll",
  "card.rxpin": "RX-Pin",
  "card.txpin": "TX-Pin",
  "card.firmware": "Version",
  "card.channel": "Update-Kanal",
  "card.language": "Sprache",
  "card.hplink_help": "Verbindungs-Erklärung",
  "card.protocol_help": "Protokoll-Erklärung",
  "card.rxpin_help": "RX-Erklärung",
  "card.txpin_help": "TX-Erklärung",
  "card.firmware_help": "Firmware-Erklärung",
  "card.channel_help": "Kanal-Erklärung",
  "card.language_help": "Sprach-Erklärung",
  "card.hardware": "Hardware",
  "card.uptime": "Laufzeit",
  "card.freeheap": "Freier Speicher",
  "card.maxalloc": "Größter Block",
  "chan.release": "Release",
  "chan.dev": "Development",
  "lang.auto": "Browser",
  "lang.de": "Deutsch",
  "lang.en": "English",
  "aria.ota": "Nach Firmware-Updates suchen",
  "ota.title_check": "Nach Updates suchen",
  "env.live": "Live",
};
const t = (key, ...args) => (labels[key] || key).replace(/\{(\d+)\}/g, (_, i) => args[Number(i)]);
const esc = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const S = { status: {}, descOpen: new Set() };
const descNoteHtml = (lead, text) =>
  `<div class="vdesc-p"><span class="vdesc-n">${esc(lead)}</span> ${esc(text)}</div>`;
const sandbox = vm.createContext({
  S, LANG: "de", t, esc, descNoteHtml, setTimeout, clearTimeout,
  uiLangSupported: (lang) => ["en", "de", "es", "fr", "it", "pl", "cs", "uk", "zh", "ja", "nb", "sv", "fi"].includes(lang),
  MODEL_DESCRIPTIONS: {}, hasHist: () => false,
  histHtml: () => `<div class="vhist vhist-state">TIMELINE</div>`,
});
vm.runInContext(`${source}\nthis.__renderEsp32 = esp32CardHtml;`, sandbox,
  { filename: "main/www/js/dashboard.js" });

// Protocol and Firmware use the same info-tongue contract while keeping their independent controls.
S.status = {
  version: "1.0.0-dev.317", pins_avail: [1, 2, 4, 5],
  hp: { connected: true, proto: "I", rx: 2, tx: 1, last_ok_s: 0 },
  ota: { channel: "dev" }, ui: { lang: "auto" },
  board: {}, env3: {}, sys: {}, mqtt: {},
};
S.descOpen.clear();
let html = sandbox.__renderEsp32();
for (const key of ["protocol:link", "protocol:framing", "protocol:rx", "protocol:tx",
                   "firmware:version", "firmware:channel", "firmware:language"]) {
  assert.match(html, new RegExp(`data-desc="${key}"`), `${key} must expose an information tongue`);
}
for (const key of ["link", "framing", "rx", "tx"]) {
  assert.match(html, new RegExp(`<button class="vrow settings-whole-info-row settings-info-row"[^>]*data-desc="protocol:${key}"[\\s\\S]*class="settings-info-value`),
    `locked protocol ${key} has no second action, so tapping its value must toggle its tongue`);
}
S.status.hp = { connected: false, proto: "", rx: 2, tx: 1, last_ok_s: 31 };
html = sandbox.__renderEsp32();
assert.match(html, /<button class="vrow settings-whole-info-row settings-info-row"[^>]*data-desc="protocol:link"[\s\S]*<span class="settings-info-value vrow-val settings-wrap err">Offline<\/span><\/button>/,
  "the reported Offline value must live inside the full-row heat-pump-link accordion button");
for (const explanation of ["Verbindungs-Erklärung", "Protokoll-Erklärung", "RX-Erklärung", "TX-Erklärung",
                           "Firmware-Erklärung", "Kanal-Erklärung", "Sprach-Erklärung"])
  assert.ok(html.includes(explanation), `Protocol/Firmware explanation must include: ${explanation}`);

// A concrete board is authoritative for the editable X10A inventory. Old XIAO defaults may still
// be cached immediately after Atom was selected, but they must neither reappear as options nor make
// both selects fall onto the same first GPIO. The first interaction submits the distinct suggested
// board pair. Custom keeps the legacy off-list value because its physical headers are unknowable.
S.status.board = { preset_id: "m5stack_atoms3_lite" };
S.status.pins_avail = [1, 2, 5, 6, 7, 8, 38];
S.status.hp = { connected: false, proto: "", rx: 44, tx: 43, last_ok_s: 31 };
html = sandbox.__renderEsp32();
let rxSelect = html.match(/<select[^>]*id="e32Rx"[\s\S]*?<\/select>/)?.[0] || "";
let txSelect = html.match(/<select[^>]*id="e32Tx"[\s\S]*?<\/select>/)?.[0] || "";
assert.doesNotMatch(rxSelect, /value="44"|value="43"/,
  "Atom RX options must not resurrect XIAO-only cached pins");
assert.doesNotMatch(txSelect, /value="44"|value="43"/,
  "Atom TX options must not resurrect XIAO-only cached pins");
assert.match(rxSelect, /value="1" selected/, "an invalid cached pair must start at Atom GPIO1 for RX");
assert.match(txSelect, /value="2" selected/, "the suggested Atom TX must stay distinct from RX");

S.status.pins_avail = [5, 6, 7, 8, 38]; // ENV III owns Grove GPIO2/1
html = sandbox.__renderEsp32();
rxSelect = html.match(/<select[^>]*id="e32Rx"[\s\S]*?<\/select>/)?.[0] || "";
txSelect = html.match(/<select[^>]*id="e32Tx"[\s\S]*?<\/select>/)?.[0] || "";
assert.doesNotMatch(rxSelect + txSelect, /value="[12]"/,
  "enabled ENV III pins must stay absent from both X10A selectors");
assert.match(rxSelect, /value="5" selected/);
assert.match(txSelect, /value="6" selected/);

S.status.board = { preset_id: "custom" };
S.status.pins_avail = [1, 2, 5];
html = sandbox.__renderEsp32();
rxSelect = html.match(/<select[^>]*id="e32Rx"[\s\S]*?<\/select>/)?.[0] || "";
txSelect = html.match(/<select[^>]*id="e32Tx"[\s\S]*?<\/select>/)?.[0] || "";
assert.match(rxSelect, /value="44" selected/, "Custom must retain its explicitly stored off-list RX pin");
assert.match(txSelect, /value="43" selected/, "Custom must retain its explicitly stored off-list TX pin");

assert.match(html, /id="e32Chan"[^]*<option value="dev" selected>Development<\/option>/,
  "the update selector must survive the split explanation row");
assert.match(html, /id="e32Lang"[^]*<option value="auto" selected>Browser<\/option>/,
  "the language selector must survive the split explanation row");
assert.doesNotMatch(html, /e32DynamicLwt|e32Diagnostics|data-act="gas-comparison"|role="switch"/,
  "retired heating-curve and plant-diagnostics controls must stay absent");
assert.ok(html.indexOf("card.fw_title") < 0, "translated card titles must be resolved");

console.log("settings source tongue use-cases: ok");
