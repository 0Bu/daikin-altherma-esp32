// X10A protocol-diagnosis UI contract: closed explanation tongue, exact-or-labelled-fallback labels, tuple
// selection, editable request generation and bounded one-shot submission.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { readAppFragments } from "../tools/ui/read_app_source.mjs";

const source = readAppFragments(["dashboard.js", "settings.js"]);
const labels = {
  "probe.toggle": "Protokolldiagnose",
  "probe.intro": "Direkte X10A-Abfrage.", "probe.request": "Anfrage",
  "probe.register": "Register", "probe.manual": "Manuelle Eingabe",
  "probe.page": "Registerseite", "probe.offset": "Payload-Offset", "probe.size": "Feldbreite",
  "probe.byte": "Byte", "probe.bytes": "Bytes", "probe.converter": "Converter",
  "probe.page_help": "Hex oder dezimal", "probe.offset_help": "Index", "probe.size_help": "Bytes",
  "probe.converter_auto": "Automatisch",
  "probe.converter_auto_help": (size) => `Prüft alle implementierten Converter für ${size} Byte.`,
  "probe.conv_tenth_byte": "Rohbyte × 0,1",
  "probe.conv_raw_byte": "Rohbyte · 0…255",
  "probe.conv_unsigned_byte": "vorzeichenloses Rohbyte",
  "probe.conv_unsigned_half_byte": "vorzeichenloses Byte × 0,5",
  "probe.send": "Register lesen", "probe.querying": "Anfrage läuft…",
  "probe.action_note": "Eine Anfrage pro Poll-Zyklus.",
  "probe.catalog_loading": "Laden", "probe.catalog_empty": "Keine Definitionen",
  "probe.catalog_error": "Fehler", "probe.response": "Antwort", "probe.frame": "Frame",
  "probe.catalog_profile": (profile) => `Profil: ${profile}`,
  "probe.catalog_fallback": (definition, profile) => `main/def: ${definition} · Profil: ${profile}`,
  "probe.payload": "Payload", "probe.slice": "Ausgewählte Bytes",
  "probe.interpretation": "Interpretation", "probe.no_decodes": "Kein Ergebnis",
  "probe.response_for": (reg) => `Antwort von Register ${reg}`,
  "probe.payload_marked": "Payload · Auswahl markiert",
  "probe.slice_note": (offset, size, slice) => `Offset ${offset} · ${size} Byte · 0x${slice.replace(/\s+/g, "")}`,
  "probe.full_frame": "Vollständiger Frame", "probe.decode_value": "Converter-Ergebnis",
  "probe.refused": "Wert verworfen", "probe.unimplemented": "Nicht implementiert",
  "probe.aliases": "auch", "probe.invalid": "Ungültig", "probe.failed": "Fehlgeschlagen",
  "probe.status_ok": "Antwort gültig", "probe.status_unexpected_reply": "Unerwartete Antwort",
  "probe.transport_ok": "Frame vollständig und gültig.",
  "probe.transport_unexpected_reply": "Andere Registerseite.",
  "diagnostics.off": "Aus", "diagnostics.on": "Ein", "toast.unreachable": "Nicht erreichbar",
};
const t = (key, ...args) => typeof labels[key] === "function" ? labels[key](...args) : labels[key] || key;
const esc = (value) => String(value ?? "").replace(/[&<>\"]/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const elements = {};
const element = (value = "") => ({ value, blur() {}, textContent: "" });
let renders = 0;
let nextPost = async () => ({ ok: true, json: async () => ({ ok: true, status: "ok", decodes: [] }) });
let nextGet = async () => ({ profile: "generic", values: [] });
let getUrl = "", getOptions = null;
const timers = new Map();
let nextTimerId = 1;
const fakeSetTimeout = (fn, ms) => {
  const id = nextTimerId++;
  timers.set(id, { fn, ms });
  return id;
};
const fakeClearTimeout = (id) => { timers.delete(id); };
const S = {
  status: { profile: { id: "generic" } }, descOpen: new Set(),
  hpProbeCatalog: [], hpProbeCatalogProfile: "",
  hpProbeCatalogDefinition: "", hpProbeCatalogFallback: false,
  hpProbeCatalogBusy: false, hpProbeCatalogError: "",
  hpProbeDraft: { selected: "", reg: "0x60", offset: "11", size: "1", mode: "specific", conv: "105" },
  hpProbeBusy: false, hpProbeResult: null, hpProbeError: "",
};
const context = {
  S, LANG: "de", t, esc, console, AbortController,
  setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout,
  $: (id) => elements[id] || null,
  recordRender: () => { renders++; },
  j: (...args) => { [getUrl, getOptions] = args; return nextGet(...args); },
  post: (...args) => nextPost(...args),
  descNoteHtml: () => "", hasHist: () => false, histHtml: () => "",
  checkupDuration: String, MODEL_DESCRIPTIONS: {},
};
const sandbox = vm.createContext(context);
vm.runInContext(`${source}
  renderSettings = recordRender;
  this.__toggle = protocolDiagnosticsRow;
  this.__card = x10aDiagnosisCardHtml;
  this.__result = hpProbeResultHtml;
  this.__request = hpProbeDraftRequest;
  this.__converters = hpProbeConvertersForSize;
  this.__pick = onHpProbeRegisterPick;
  this.__input = onHpProbeDraftInput;
  this.__load = loadHpProbeCatalog;
  this.__run = runHpProbe;
  this.__syncOtaLock = syncOtaSettingsLock;`, sandbox, { filename: "main/www/app.sources" });

let html = sandbox.__toggle();
assert.match(html, />Protokolldiagnose</);
assert.match(html, /protocol-diagnosis-detail/,
  "protocol diagnosis must expose the same explanation tongue as the other Protocol rows");
assert.match(html, /aria-expanded="false"/, "the protocol-diagnosis tongue must start closed");
assert.match(html, /Direkte X10A-Abfrage/,
  "the complete diagnosis form must live inside the protocol-diagnosis tongue");
assert.doesNotMatch(html, /e32ProtocolDiagnostics|value="off"|value="on"/,
  "opening the tongue replaces the redundant On/Off selector");

S.descOpen.add("protocol:diagnosis");
S.hpProbeCatalog = [
  { reg: 0x00, offset: 12, conv: 105, size: 1, label: "O/U capacity (kW)" },
  { reg: 0x10, offset: 5, conv: 204, size: 1, label: "Error Code" },
  { reg: 0x60, offset: 3, conv: 204, size: 1, label: "Error Code" },
  { reg: 0x61, offset: 2, conv: 105, size: 2, label: '"><script>bad()</script>' },
];
html = sandbox.__card();
assert.doesNotMatch(html, /X10A Diagnose|probe-card-head|probe-readonly|class="card probe-card"/,
  "the diagnosis form must not repeat its tongue label or add a nested rounded card");
assert.match(html, /^<div class="probe-card"><p class="probe-intro">/,
  "the diagnosis form must start directly in the tongue with its technical introduction");
assert.doesNotMatch(html, /POST \/hp\/query|hpProbeRequest/,
  "the editable fields replace a redundant POST/JSON preview block");
assert.match(html, /<span class="probe-field-label">Register<\/span>/,
  "the dropdown label must be exactly Register");
assert.match(html, />O\/U capacity \(kW\)<\/option>/,
  "visible option text must be the exact ValueDef label only");
assert.equal((html.match(/>Error Code<\/option>/g) || []).length, 2,
  "duplicate labels must remain separate selectable tuples");
assert.doesNotMatch(html, /<script>bad\(\)<\/script>/);
assert.match(html, /&quot;&gt;&lt;script&gt;bad\(\)&lt;\/script&gt;/,
  "profile labels must be escaped before interpolation");
assert.match(html, /<select class="input probe-control" id="hpProbeConv">/,
  "automatic and specific converters must share one list instead of a bare number input");
assert.match(html, /id="hpProbeConv"><option value="sweep">Automatisch<\/option>/,
  "automatic evaluation must be the first converter option");
assert.match(html, /<option value="105" selected>105<\/option>/,
  "converter options must contain only their numeric ID");
assert.doesNotMatch(html, /<option value="105"[^>]*>105 ·/,
  "converter explanations must not make the dropdown wider");
assert.match(html, /<label class="probe-field"><span class="probe-field-label">Converter<\/span>/,
  "field width and converter must remain opposite each other in the request grid");
assert.match(html, />Rohbyte × 0,1<\/span><\/label>/,
  "the selected converter description must remain visible below the dropdown without repeating its ID");

// The browser list is a presentation of the firmware's exact supported sweep candidates, not an
// independently maintained approximation that can silently offer stale or unexplained IDs.
const probeHeader = readFileSync(new URL("../main/logic/hp_probe.hpp", import.meta.url), "utf8");
const candidateBlock = probeHeader.match(/PROBE_CANDIDATES\[\][\s\S]*?\n};/)?.[0] || "";
const firmwarePairs = [...candidateBlock.matchAll(/\{(\d+),\s*([12])\}/g)]
  .map((match) => [Number(match[1]), Number(match[2])]);
for (const width of [1, 2]) {
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__converters(width))),
    firmwarePairs.filter((entry) => entry[1] === width).map((entry) => entry[0]),
    `the ${width}-byte converter dropdown must match logic/hp_probe.hpp exactly`);
}

elements.hpProbeRegister = element("0");
sandbox.__pick();
assert.deepEqual(JSON.parse(JSON.stringify(S.hpProbeDraft)), {
  selected: "0", reg: "0x00", offset: "12", size: "1", mode: "specific", conv: "105",
}, "selecting a known row must fill the exact four ValueDef request fields");
assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__request())),
  { reg: 0, offset: 12, size: 1, conv: 105 });

elements.hpProbeRegister.value = "0";
elements.hpProbeOffset = element("13");
elements.hpProbeOffset.id = "hpProbeOffset";
sandbox.__input(elements.hpProbeOffset);
assert.equal(S.hpProbeDraft.selected, "", "editing a tuple must return the dropdown to manual mode");
assert.equal(elements.hpProbeRegister.value, "");
assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__request())),
  { reg: 0, offset: 13, size: 1, conv: 105 }, "the edited fields must be the submitted request");

// Picking the known row again is an explicit reset to the def tuple. Any later edit owns the tuple
// manually, even when the browser reports the same textual value (an input event is the user action).
elements.hpProbeRegister.value = "0";
sandbox.__pick();
assert.deepEqual(JSON.parse(JSON.stringify(S.hpProbeDraft)), {
  selected: "0", reg: "0x00", offset: "12", size: "1", mode: "specific", conv: "105",
}, "reselecting a known row must restore all four def fields");
elements.hpProbeReg = element("0x00");
elements.hpProbeReg.id = "hpProbeReg";
sandbox.__input(elements.hpProbeReg);
assert.equal(S.hpProbeDraft.selected, "",
  "editing a def-backed field must show Manual input even when its text remains equal");
assert.equal(elements.hpProbeRegister.value, "");

elements.hpProbeConv = element("sweep");
elements.hpProbeConv.id = "hpProbeConv";
sandbox.__input(elements.hpProbeConv);
assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__request())), { reg: 0, offset: 12, size: 1 },
  "automatic converter evaluation must omit conv from the generated request");
assert.match(sandbox.__card(), /<option value="sweep" selected>Automatisch<\/option>/,
  "automatic evaluation must remain selected in the common converter dropdown");
assert.match(sandbox.__card(), /Prüft alle implementierten Converter für 1 Byte\./,
  "automatic mode must explain the width-filtered sweep");
elements.hpProbeConv = element("152");
elements.hpProbeConv.id = "hpProbeConv";
sandbox.__input(elements.hpProbeConv);
assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__request())),
  { reg: 0, offset: 12, size: 1, conv: 152 },
  "selecting an explained converter must put that exact ID back into the request");
assert.match(sandbox.__card(), />vorzeichenloses Rohbyte<\/span><\/label>/,
  "the selected numbered converter must retain only its explanation below the dropdown");

// An unresolved live profile must still receive useful generic examples, labelled as fallback
// provenance rather than pretending that generic was detected on this installation.
S.status.profile.id = "auto";
S.hpProbeCatalog = [];
S.hpProbeCatalogBusy = false;
nextGet = async () => ({ profile: "auto", definition: "generic", fallback: true, values: [
  { reg: 0, offset: 12, conv: 105, size: 1, label: "O/U capacity (kW)" },
] });
await sandbox.__load("auto");
assert.match(getUrl, /^\/models\?active=1&ms=\d+$/,
  "the live register catalog must use a cache-busting request URL");
assert.equal(getOptions?.cache, "no-store", "the live register catalog must bypass the browser cache");
assert.equal(S.hpProbeCatalog.length, 1, "auto must expose generic main/def examples");
assert.equal(S.hpProbeCatalogDefinition, "generic");
assert.equal(S.hpProbeCatalogFallback, true);
assert.match(sandbox.__card(), /main\/def: generic · Profil: auto/);

// A catalog response for a profile that changed while the GET was in flight must be discarded.
let resolveCatalog;
nextGet = () => new Promise((resolve) => { resolveCatalog = resolve; });
S.hpProbeCatalog = [
  { reg: 0, offset: 12, conv: 105, size: 1, label: "old profile row" },
];
S.hpProbeCatalogProfile = "generic";
S.hpProbeCatalogDefinition = "generic";
S.hpProbeCatalogFallback = false;
S.hpProbeDraft.selected = "0";
S.hpProbeCatalogBusy = false;
const loading = sandbox.__load("generic");
S.status.profile.id = "new_profile";
resolveCatalog({ profile: "generic", values: [
  { reg: 0, offset: 12, conv: 105, size: 1, label: "stale" },
] });
await loading;
assert.equal(S.hpProbeCatalog.length, 0, "a stale detected-profile catalog must not reach the menu");
assert.equal(S.hpProbeCatalogProfile, "", "a stale catalog must remain eligible for immediate reload");
assert.equal(S.hpProbeDraft.selected, "", "a stale selected row must fail closed to manual input");

// A newly detected profile may reuse an option index for a different tuple. It must not make the
// old manual request look as if the new label owned it.
S.status.profile.id = "new_profile";
S.hpProbeDraft = { selected: "0", reg: "0x00", offset: "12", size: "1", mode: "specific", conv: "105" };
S.hpProbeCatalogBusy = false;
nextGet = async () => ({ profile: "new_profile", definition: "new_profile", fallback: false, values: [
  { reg: 0x61, offset: 2, conv: 105, size: 2, label: "Different profile row" },
] });
await sandbox.__load("new_profile");
assert.equal(S.hpProbeDraft.selected, "",
  "a profile reload must clear an index whose new tuple no longer matches the draft");
assert.equal(S.hpProbeDraft.reg, "0x00", "the editable manual draft must survive a profile reload");

// Submission is one-shot: the in-flight flag refuses a second call and the successful decode is
// retained as state for the response/interpretation block.
S.hpProbeDraft = { selected: "", reg: "0x00", offset: "12", size: "1", mode: "specific", conv: "105" };
let postCalls = 0, postedUrl = "", postedBody = null, resolvePost;
elements.hpProbeSubmit = element();
elements.hpProbeSubmit.disabled = false;
nextPost = (url, body) => {
  postCalls++;
  postedUrl = url;
  postedBody = JSON.parse(JSON.stringify(body));
  return new Promise((resolve) => { resolvePost = resolve; });
};
const first = sandbox.__run();
assert.equal(elements.hpProbeSubmit.disabled, true,
  "the visible query button must lock for the complete request round-trip");
await sandbox.__run();
assert.equal(postCalls, 1);
assert.equal(elements.hpProbeSubmit.disabled, true,
  "a second submit attempt must neither send nor unlock the in-flight request");
assert.equal(postedUrl, "/hp/query");
assert.deepEqual(postedBody, { reg: 0, offset: 12, size: 1, conv: 105 },
  "the values visible in the four fields must be the exact submitted body");
resolvePost({ ok: true, json: async () => ({
  ok: true, status: "ok", reg: "0x00", proto: "I", rx_pin: 44, tx_pin: 43,
  offset: 12, size: 1, frame: "40 00 0F 00 00 00 00 00 00 00 00 00 00 00 00 50 60",
  payload: "00 00 00 00 00 00 00 00 00 00 00 00 50", slice: "50",
  decodes: [{ conv: 105, value: 8.0 }],
}) });
await first;
assert.equal(S.hpProbeResult.decodes[0].value, 8);
assert.equal(S.hpProbeBusy, false);
assert.equal(timers.size, 0, "completed query must clear its client-side deadline timer");
assert.equal(elements.hpProbeSubmit.disabled, false,
  "the query button must unlock only after the response has been handled");
assert.ok(renders > 0);

html = sandbox.__result();
assert.match(html, /probe-result-status ok[^>]*><span><\/span>Antwort gültig/);
assert.match(html, /Vollständiger Frame<\/div><div class="probe-frame">40 00 0F 00 00 00 00 00 00 00 00 00 00 00 00 50 60<\/div>/);
assert.match(html, /probe-byte selected">50<\/span>/, "the requested payload slice must be marked");
assert.match(html, />Interpretation<\/div>/);
assert.match(html, /conv 105/);
assert.match(html, /probe-decode-value">8<\/span>/);

// Protocol errors are valid diagnostic answers, not transport failures. Their raw bytes and the
// precise status must remain visible even when no interpretation is possible.
S.hpProbeResult = { ok: false, status: "unexpected_reply", frame: "40 61 04 AA BB F5" };
html = sandbox.__result();
assert.match(html, /probe-result-status err[^>]*><span><\/span>Unerwartete Antwort/);
assert.match(html, /probe-frame">40 61 04 AA BB F5<\/div>/);
assert.doesNotMatch(html, />Interpretation<\/div>/);

// B04: a stalled /hp/query request (before headers OR during body read) must release hpProbeBusy
// on the client-side deadline so live dashboard polling resumes.
{
  let capturedSignal = null;
  nextPost = (_url, _body, opts) => {
    capturedSignal = opts?.signal || null;
    return new Promise(() => {}); // stalls before headers
  };
  const stalledHeaders = sandbox.__run();
  assert.equal(S.hpProbeBusy, true);
  assert.ok(capturedSignal && !capturedSignal.aborted, "query must attach an AbortSignal");
  assert.equal(timers.size, 1, "stalled query must arm one client-side deadline timer");
  const [deadlineEntry] = [...timers.values()];
  assert.ok(deadlineEntry.ms >= 3000 && deadlineEntry.ms <= 15000, "deadline must bound stalled query");
  deadlineEntry.fn();
  await stalledHeaders;
  assert.equal(capturedSignal.aborted, true, "deadline must abort stalled request");
  assert.equal(S.hpProbeBusy, false, "stalled headers must release busy state for live polling");
  assert.equal(elements.hpProbeSubmit.disabled, false);
  assert.equal(S.hpProbeError, "Nicht erreichbar");
  assert.equal(timers.size, 0);
}
{
  let capturedSignal = null;
  nextPost = async (_url, _body, opts) => {
    capturedSignal = opts?.signal || null;
    return {
      ok: true,
      json: () => new Promise(() => {}), // headers arrived, body stream stalls
    };
  };
  const stalledBody = sandbox.__run();
  await Promise.resolve();
  assert.equal(S.hpProbeBusy, true);
  assert.equal(timers.size, 1, "deadline must stay armed through response.json() body read");
  const [deadlineEntry] = [...timers.values()];
  deadlineEntry.fn();
  await stalledBody;
  assert.equal(capturedSignal.aborted, true, "deadline must abort stalled body read");
  assert.equal(S.hpProbeBusy, false, "stalled body must release busy state for live polling");
  assert.equal(elements.hpProbeSubmit.disabled, false);
  assert.equal(S.hpProbeError, "Nicht erreichbar");
  assert.equal(timers.size, 0);
}

// Completing runHpProbe() while an OTA check/install owns Settings must hand lock ownership of
// #hpProbeSubmit to OTA instead of unlocking the button mid-OTA.
{
  const submit = { disabled: false, dataset: {}, textContent: "" };
  elements.hpProbeSubmit = submit;
  elements.settingsCards = { querySelectorAll: () => [submit] };
  let finishProbe;
  nextPost = () => new Promise((resolve) => { finishProbe = resolve; });
  S.hpProbeDraft = { selected: "", reg: "0x00", offset: "12", size: "1", mode: "specific", conv: "105" };

  const probing = sandbox.__run();
  assert.equal(S.hpProbeBusy, true);
  assert.equal(submit.disabled, true);
  assert.equal(submit.dataset.otaLocked, undefined);

  S.otaBusy = true;
  sandbox.__syncOtaLock();
  assert.equal(submit.disabled, true);
  assert.equal(submit.dataset.otaLocked, undefined,
    "OTA must not claim ownership of a control already disabled by the running probe");

  // Keep the same button instance across renderSettings() (matching focused-input preservation).
  finishProbe({ ok: true, json: async () => ({ ok: true, status: "ok", decodes: [] }) });
  await probing;
  assert.equal(S.hpProbeBusy, false);
  assert.equal(submit.disabled, true, "probe completion must not unlock #hpProbeSubmit during active OTA");
  assert.equal(submit.dataset.otaLocked, "1",
    "OTA lock ownership must be recorded so releasing OTA later unlocks #hpProbeSubmit");

  S.otaBusy = false;
  sandbox.__syncOtaLock();
  assert.equal(submit.disabled, false);
  assert.equal(submit.dataset.otaLocked, undefined);

  delete elements.settingsCards;
}

console.log("X10A protocol-diagnosis UI contract verified");
