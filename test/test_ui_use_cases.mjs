// End-to-end interaction contract for the dependency-free device UI.  It executes the production
// wiring and modal functions in a small DOM harness so every dialog action is tested as behavior,
// not merely matched as source text.  Adding a modal without adding its lifecycle here fails.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { readAppFragments, readUiLocale } from "../tools/ui/read_app_source.mjs";
import { createStrictDocument } from "../tools/ui/strict_dom.mjs";

const document = createStrictDocument("main/www/index.html", { dynamicIds: ["e32Chan"] });
const fetchState = { mode: "ok", calls: [] };
const response = (ok, payload, status = ok ? 200 : 400) => ({
  ok,
  status,
  async json() { return payload; },
});
const fetch = async (url, options = {}) => {
  const body = options.body ? JSON.parse(options.body) : null;
  fetchState.calls.push({ url, body });
  if (fetchState.mode === "source_delete")
    return new Promise((resolve, reject) => { fetchState.pending.set(url, { resolve, reject }); });
  if (fetchState.mode === "homehub_interleaved" && ["/discover_homehub", "/set_hp"].includes(url))
    return new Promise((resolve, reject) => { fetchState.pending.set(url, { resolve, reject }); });
  if (fetchState.mode === "delayed")
    return new Promise((resolve, reject) => { fetchState.respond = resolve; fetchState.fail = reject; });
  if (fetchState.mode === "throw") throw new Error("unreachable");
  if (fetchState.mode === "board_stale" && url === "/set_board")
    return response(false, { code: "board_draft_stale", error: "Board settings changed." }, 409);
  if (fetchState.mode === "env3_missing" && url === "/set_board")
    return response(false, {
      code: "env3_sht30_not_found",
      error: "ENV III temperature/humidity sensor not found on the selected pins",
    }, 422);
  if (fetchState.mode === "mqtt_base_reject" && url === "/set_mqtt")
    return response(false, {
      code: "mqtt_base_not_sluggable",
      error: "Base topic must contain a letter or digit",
    }, 400);
  if (fetchState.mode === "mqtt_base_unknown_code" && url === "/set_mqtt")
    return response(false, {
      code: "mqtt_base_future_rule",
      error: "Base topic violates a rule this UI predates",
    }, 400);
  if (fetchState.mode === "conn_refused")
    return response(false, { code: "connection_refused", error: "Connection refused" }, 400);
  if (fetchState.mode === "conn_timeout")
    return response(false, { code: "connect_timeout", error: "Connection timed out" }, 400);
  if (fetchState.mode === "conn_invalid_ntp")
    return response(false, { code: "invalid_reply", error: "Invalid NTP response" }, 400);
  if (fetchState.mode === "reject") return response(false, { error: "rejected by test" });
  if (fetchState.mode === "reboot" && url === "/set_ntp")
    return response(true, { ok: true, reboot: true, saved: true });
  if (url === "/status") return response(true, fetchState.status || {});
  return response(true, { ok: true, reboot: false, saved: false });
};

// Minimal same-document History API. push/replace do not emit events; Back/Forward emit popstate,
// matching the browser contract the production hash router relies on.
const location = { pathname: "/", search: "", hash: "", reload() {} };
const windowListeners = new Map();
const window = {
  scrollTo() {},
  open() {},
  addEventListener(type, listener) {
    const listeners = windowListeners.get(type) || [];
    listeners.push(listener);
    windowListeners.set(type, listeners);
  },
  fire(type) { for (const listener of windowListeners.get(type) || []) listener({ type }); },
};
const historyEntries = [{ hash: "", state: null }];
let historyIndex = 0;
const setHistoryLocation = (url) => {
  const parsed = new URL(url, "http://device.local/");
  location.pathname = parsed.pathname;
  location.search = parsed.search;
  location.hash = parsed.hash;
};
const history = {
  get state() { return historyEntries[historyIndex].state; },
  pushState(state, _title, url) {
    setHistoryLocation(url);
    historyEntries.splice(++historyIndex, Infinity, { hash: location.hash, state });
  },
  replaceState(state, _title, url) {
    setHistoryLocation(url);
    historyEntries[historyIndex] = { hash: location.hash, state };
  },
  back() {
    if (!historyIndex) return;
    const oldHash = location.hash;
    historyIndex--;
    location.hash = historyEntries[historyIndex].hash;
    window.fire("popstate");
    if (location.hash !== oldHash) window.fire("hashchange");
  },
  forward() {
    if (historyIndex >= historyEntries.length - 1) return;
    const oldHash = location.hash;
    historyIndex++;
    location.hash = historyEntries[historyIndex].hash;
    window.fire("popstate");
    if (location.hash !== oldHash) window.fire("hashchange");
  },
};

const context = vm.createContext({
  document,
  fetch,
  navigator: { language: "de-DE" },
  localStorage: { getItem() { return null; }, setItem() {} },
  window,
  history,
  location,
  URL,
  URLSearchParams,
  TextEncoder,
  Blob,
  AbortController,
  setTimeout: () => 1,
  clearTimeout() {},
  setInterval: () => 1,
  clearInterval() {},
  console,
  renderHeader() {},
});

const dashboard = readAppFragments(["dashboard.js"]);
const retirement = dashboard.slice(dashboard.indexOf("function retireMountedHistory()"),
  dashboard.indexOf("function selectDashboardCard("));
const wfCurStart = dashboard.indexOf("const WF_CURRENCY_SYM =");
const wfCurEnd = dashboard.indexOf("function wfMoney(");
assert.ok(wfCurStart >= 0 && wfCurEnd > wfCurStart, "dashboard.js currency slice must remain non-empty");
const wfCurrencies = dashboard.slice(wfCurStart, wfCurEnd);
const connProbeStart = dashboard.indexOf("const CONN_PROBE_ERROR_KEYS =");
const connProbeEnd = dashboard.indexOf("function connLinks()");
assert.ok(connProbeStart >= 0 && connProbeEnd > connProbeStart, "dashboard.js connection probe helpers must remain non-empty");
const connProbeHelpers = dashboard.slice(connProbeStart, connProbeEnd);
const source = readAppFragments(["i18n.js"]) + readUiLocale("de") + retirement + wfCurrencies + connProbeHelpers +
  readAppFragments(["app_state.js", "settings.js", "bootstrap.js"])
    .replace(/\nboot\(\);\s*$/, "\n");
vm.runInContext(`${source}
  const notices = [];
  toast = (message, type) => { notices.push({ message, type }); };
  renderApp = () => {};
  const productionRefreshStatus = refreshStatus;
  refreshStatus = async () => true;
  collectBugReport = async () => ({ text: "redacted report", failed: false });
  this.__ui = {
    S, MODALS, ROUTED_MODALS, TRANSIENT_MODALS, POPUP_ROUTES, notices, wire, initNavigation,
    applyRouteFromLocation, hydrateRoutedPopup, askOtaInstall, settleOtaDecision,
    otaFail, paintOtaAlert, dismissOtaAlert,
    openWifi, openMqtt, openGasComparison, validMqtt,
    openSyslog, openNtp, openHomehub, openBoard, openBug,
    refreshStatus: productionRefreshStatus,
    realStatusReader: () => { refreshStatus = productionRefreshStatus; },
  };`, context, { filename: "main/www/app.sources" });
const ui = context.__ui;

ui.S.status = {
  wifi: { ssid: "ExampleNet" },
  mqtt: { broker: "192.0.2.27:1883", has_creds: false, base: "daikin-altherma-esp32", base_custom: false },
  gas_comparison: { configured: false, gas_efficiency_pct: 88, currency: "EUR" },
  syslog: {},
  ntp: { server: "pool.ntp.org" },
  modbus: { host: "", port: 502, unit_id: 1 },
  board: {
    preset_id: "m5stack_atoms3_lite",
    preset_name: "M5Stack AtomS3 Lite",
    user_set: true,
    presets: [{
      id: "m5stack_atoms3_lite", name: "M5Stack AtomS3 Lite", vendor: "m5stack",
      led_gpio: 35, led_type: 1, led_inverted: false, btn_gpio: 41, btn_active_low: true,
    }, {
      id: "seeed_xiao_esp32s3", name: "Seeed XIAO ESP32-S3", vendor: "seeed",
      led_gpio: 21, led_type: 0, led_inverted: true, btn_gpio: -1, btn_active_low: true,
    }],
    pins_local: [1, 2, 5, 6, 35, 41],
    led_gpio: 35,
    led_type: 1,
    led_inverted: false,
    btn_gpio: 41,
    btn_active_low: true,
  },
  env3: { supported: true, enabled: true, sda: 2, scl: 1, pins_avail: [1, 2, 5, 6] },
};

const cases = [
  { name: "Wi-Fi", modal: "wifiModal", open: "openWifi", cancel: "wfCancel", backdrop: "wifiBackdrop", form: "wifiForm", url: "/set_wifi" },
  { name: "MQTT", modal: "mqttModal", open: "openMqtt", cancel: "mqCancel", backdrop: "mqttBackdrop", form: "mqttForm", url: "/set_mqtt" },
  { name: "Gas comparison", modal: "gasComparisonModal", open: "openGasComparison", cancel: "gcCancel", backdrop: "gasComparisonBackdrop", form: "gasComparisonForm", url: "/set_gas_comparison", customSave: true },
  { name: "Syslog", modal: "syslogModal", open: "openSyslog", cancel: "slCancel", backdrop: "syslogBackdrop", form: "syslogForm", url: "/set_syslog" },
  { name: "NTP", modal: "ntpModal", open: "openNtp", cancel: "ntpCancel", backdrop: "ntpBackdrop", form: "ntpForm", url: "/set_ntp" },
  { name: "HomeHub", modal: "homehubModal", open: "openHomehub", cancel: "hhCancel", backdrop: "homehubBackdrop", form: "homehubForm", url: "/set_hp", customSave: true },
  { name: "Board", modal: "boardModal", open: "openBoard", cancel: "bdCancel", backdrop: "boardBackdrop", form: "boardForm", url: "/set_board" },
  { name: "Bug report", modal: "bugModal", open: "openBug", cancel: "bugCancel", backdrop: "bugBackdrop" },
];

const html = fs.readFileSync(new URL("../main/www/index.html", import.meta.url), "utf8");
const htmlModals = [...html.matchAll(/<div class="modal" id="([^"]+Modal)"/g)].map((match) => match[1]).sort();
assert.deepEqual([...document.querySelectorAll(".modal")].map((m) => m.id).sort(), htmlModals,
  "strict HTML DOM parser must preserve every modal in the shipped HTML");
assert.deepEqual([...ui.MODALS].sort(), htmlModals, "MODALS must name every modal in the shipped HTML");
assert.deepEqual(cases.map((item) => item.modal).sort(), [...ui.ROUTED_MODALS].sort(),
  "the settings interaction matrix must cover every routed modal");
assert.deepEqual([...ui.TRANSIENT_MODALS], ["otaModal"],
  "the checked-generation OTA decision must be the only transient modal");
const popupRoutes = Object.values(ui.POPUP_ROUTES);
assert.equal(new Set(popupRoutes).size, ui.ROUTED_MODALS.length, "every popup route must be unique");
assert.ok(popupRoutes.every((route) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(route)),
  "popup routes must remain human-readable stable URL segments");

ui.wire();
ui.initNavigation();

// Navigation is part of the same one-time wiring.  If wiring aborts early, these assertions and all
// modal actions below fail together instead of leaving a half-interactive page.
assert.equal(location.hash, "", "the dashboard must keep the canonical hash-free device URL");
await document.getElementById("btnSettings").onclick();
assert.equal(ui.S.stage, "settings", "Settings must open from the dashboard");
assert.equal(location.hash, "#settings", "Settings must be an addressable history entry");
await document.getElementById("btnBack").onclick();
assert.equal(ui.S.stage, "dashboard", "Back must return to the dashboard");
assert.equal(location.hash, "", "Back from Settings must restore the dashboard URL");
history.forward();
assert.equal(ui.S.stage, "settings", "browser Forward must restore Settings");
assert.equal(location.hash, "#settings", "browser Forward must restore the Settings URL");
history.back();

const loadRoute = (hash) => {
  history.replaceState(null, "", `/${hash}`);
  ui.applyRouteFromLocation();
};

loadRoute("#settings/toString");
assert.equal(ui.S.stage, "dashboard", "an unknown or inherited-object hash must fail closed");
assert.equal(location.hash, "", "an unknown popup hash must canonicalize to the dashboard URL");

// This is the state a full reload presents to initNavigation: a URL selected by the address bar,
// with no in-app parent metadata. The exact dialog must be restored and an explicit close must stay
// inside the app instead of navigating to whatever site preceded the pasted link.
loadRoute("#settings/mqtt");
assert.equal(ui.S.stage, "settings", "a popup URL must restore its Settings parent");
assert.equal(document.getElementById("mqttModal").hidden, false, "a popup URL must restore the exact popup");
assert.equal(document.getElementById("mqBroker").value, "192.0.2.27:1883",
  "a restored popup must use the normal status-backed form fill path");
await document.getElementById("mqCancel").onclick();
assert.equal(location.hash, "#settings", "closing a directly loaded popup must canonicalize to Settings");

// Startup restores the overlay before the first status request has returned. Its normal form fill
// runs once that response arrives, but an impatient user's draft wins over the late response.
const loadedStatus = ui.S.status;
const storedEndpoints = {
  ...loadedStatus,
  syslog: { host: "logs.example", port: 1514 },
  modbus: { host: "gateway.example", port: 1502, unit_id: 7 },
};
for (const [section, modal, field, expected] of [
  ["mqtt", "mqttModal", "mqBroker", storedEndpoints.mqtt.broker],
  ["syslog", "syslogModal", "slHost", "logs.example:1514"],
  ["ntp", "ntpModal", "ntpServer", storedEndpoints.ntp.server],
  ["modbus", "homehubModal", "hhHost", "gateway.example"],
]) {
  const item = cases.find(entry => entry.modal === modal);
  const input = document.getElementById(field), dialog = document.getElementById(modal);
  for (const entry of ["bookmark", "settings"]) {
    ui.S.status = null;
    fetchState.calls.length = 0;
    loadRoute("#settings");
    if (entry === "bookmark") loadRoute("#settings/" + ui.POPUP_ROUTES[modal]);
    else ui[item.open]();
    assert.equal(dialog.hidden, true, entry + " must wait for the stored " + section + " settings");
    await document.fire("pointerdown", { target: document.body });
    await document.fire("keydown", { key: "Tab", target: document.body });
    await document.getElementById(item.form).fire("submit");
    assert.equal(fetchState.calls.length, 0, "an early submit must never send blank configuration");
    ui.S.status = { ...storedEndpoints, [section]: undefined };
    ui.hydrateRoutedPopup();
    assert.equal(dialog.hidden, true, "an incomplete status cannot hydrate this editor");
    ui.S.status = storedEndpoints;
    ui.S.otaCached = true;
    ui.hydrateRoutedPopup();
    assert.equal(dialog.hidden, true, "a cached OTA dashboard cannot supply writable settings");
    ui.S.otaCached = false;
    ui.hydrateRoutedPopup();
    assert.equal(dialog.hidden, false);
    assert.equal(input.value, expected);
    input.value = "draft.example";
    ui.hydrateRoutedPopup();
    assert.equal(input.value, "draft.example", "a later poll must leave the edited draft alone");
    await document.getElementById(item.cancel).onclick();
  }
}
ui.S.status = null;
loadRoute("#settings/homehub");
loadRoute("#settings");
ui.S.status = storedEndpoints;
ui.hydrateRoutedPopup();
assert.equal(document.getElementById("homehubModal").hidden, true, "leaving a pending route cancels its editor");

ui.S.status = null;
loadRoute("#settings/wifi");
assert.equal(document.getElementById("wfSSID").value, "", "pre-status reload must not invent saved values");
document.getElementById("wfSSID").value = "Draft network";
await document.fire("input", { target: document.getElementById("wfSSID") });
ui.S.status = loadedStatus;
ui.hydrateRoutedPopup();
assert.equal(document.getElementById("wfSSID").value, "Draft network",
  "the first status response must not overwrite a draft started after reload");
await document.getElementById("wfCancel").onclick();

ui.S.status = null;
loadRoute("#settings/wifi");
ui.S.status = loadedStatus;
ui.hydrateRoutedPopup();
assert.equal(document.getElementById("wfSSID").value, "ExampleNet",
  "an untouched reload popup must hydrate from the first status response");
await document.getElementById("wfCancel").onclick();

ui.S.status = null;
fetchState.calls.length = 0;
loadRoute(`#settings/${ui.POPUP_ROUTES.boardModal}`);
assert.equal(document.getElementById("boardModal").hidden, true, "the hardware editor awaits device status");
await document.getElementById("boardForm").fire("submit");
assert.equal(fetchState.calls.some(call => call.url === "/set_board"), false,
  "a forged pre-status submit cannot persist hardware defaults");
ui.S.status = loadedStatus;
ui.hydrateRoutedPopup();
assert.equal(document.getElementById("boardModal").hidden, false, "the pending route opens with known hardware");
ui.S.status = { ...loadedStatus, boot_id: "replacement-boot" };
await document.getElementById("boardForm").fire("submit");
assert.equal(fetchState.calls.some(call => call.url === "/set_board"), false,
  "a draft from one boot cannot submit the old hardware configuration after status recovers on another");
assert.equal(document.getElementById("boardModal").hidden, true);
ui.S.status = loadedStatus;
loadRoute(`#settings/${ui.POPUP_ROUTES.boardModal}`);
fetchState.mode = "board_stale";
fetchState.status = loadedStatus;
await document.getElementById("boardForm").fire("submit");
await new Promise(resolve => setImmediate(resolve));
assert.equal(document.getElementById("bdError").textContent,
  "Die Board-Einstellungen haben sich geändert. Öffne den Dialog vor dem Speichern erneut.",
  "a race rejected by the device tells the user to reopen the editor in their own language");
assert.equal(ui.S.busy, false, "the conflict releases the save button");
assert.equal(document.getElementById("boardModal").hidden, true);
ui.openBoard();
assert.equal(document.getElementById("boardModal").hidden, true, "the rejected revision cannot reopen");
await new Promise(resolve => setImmediate(resolve));
fetchState.status = { ...loadedStatus, boot_id: "updated-board-boot" };
ui.openBoard();
await ui.refreshStatus();
ui.openBoard();
assert.equal(document.getElementById("boardModal").hidden, false, "a fresh revision can open");
fetchState.mode = "ok";
await document.getElementById("bdCancel").onclick();
delete fetchState.status;
ui.S.status = loadedStatus;

// While the request owns the modal, Escape cannot discard an otherwise retryable draft.
ui.S.status = { ...loadedStatus, boot_id: "0123456789abcdef",
  board: { ...loadedStatus.board, config_revision: 17 } };
ui.openBoard();
fetchState.mode = "delayed";
fetchState.calls.length = 0;
await document.getElementById("boardForm").fire("submit");
assert.equal(ui.S.pendingSave?.modal, "boardModal");
await document.fire("keydown", { key: "Escape" });
assert.equal(document.getElementById("boardModal").hidden, false);
fetchState.respond(response(false, { error: "Board check could not finish." }, 422));
await new Promise(resolve => setImmediate(resolve));
assert.equal(document.getElementById("boardModal").hidden, false);
fetchState.mode = "ok";
await document.getElementById("boardForm").fire("submit");
await new Promise(resolve => setImmediate(resolve));
const boardAttempts = fetchState.calls.filter(call => call.url === "/set_board");
assert.equal(boardAttempts.length, 2, "retry must submit the same board draft after Escape");
assert.equal(boardAttempts[0].body.boot_id, "0123456789abcdef");
assert.equal(boardAttempts[0].body.config_revision, 17);
assert.deepEqual(boardAttempts[1].body, boardAttempts[0].body);
assert.equal(document.getElementById("boardModal").hidden, true);
ui.S.status = loadedStatus;

// An in-app popup has a real Settings parent: Back closes it and Forward opens the same one again.
ui.openWifi();
assert.equal(location.hash, "#settings/wifi", "opening a popup must add its stable route");
history.back();
assert.equal(document.getElementById("wifiModal").hidden, true, "browser Back must close the popup");
assert.equal(location.hash, "#settings", "browser Back from a popup must retain Settings");
history.forward();
assert.equal(document.getElementById("wifiModal").hidden, false, "browser Forward must restore the popup");
assert.equal(document.getElementById("wfSSID").value, "ExampleNet",
  "browser Forward must run the popup's normal fill lifecycle");
await document.getElementById("wfCancel").onclick();

const resetModals = () => {
  for (const id of ui.MODALS) document.getElementById(id).hidden = true;
  document.documentElement.classList.remove("modal-open");
  document.body.classList.remove("modal-open");
};
const delegatedTarget = (selector, key, value) => ({
  closest(query) { return query === selector ? { dataset: { [key]: value } } : null; },
});

// Exercise the controls a user actually clicks, not only the open helpers used by the lifecycle
// matrix below. The cards are rebuilt on every status poll, so these are delegated handlers and a
// missing action branch otherwise leaves a perfectly rendered pencil/row inert.
for (const entry of [
  ["settingsCards", "[data-act]", "act", "board", "boardModal"],
  ["settingsCards", "[data-act]", "act", "gas-comparison", "gasComparisonModal"],
  ["connTile", "[data-edit]", "edit", "wifi", "wifiModal"],
  ["connTile", "[data-edit]", "edit", "mqtt", "mqttModal"],
  ["connTile", "[data-edit]", "edit", "syslog", "syslogModal"],
  ["connTile", "[data-edit]", "edit", "ntp", "ntpModal"],
  ["connTile", "[data-edit]", "edit", "homehub", "homehubModal"],
]) {
  const [host, selector, key, value, modal] = entry;
  loadRoute("#settings");
  await document.getElementById(host).fire("click", { target: delegatedTarget(selector, key, value) });
  assert.equal(document.getElementById(modal).hidden, false, `${value}: visible entry action must open`);
  assert.equal(location.hash, `#settings/${ui.POPUP_ROUTES[modal]}`,
    `${value}: visible entry action must add its addressable popup route`);
}
loadRoute("#settings");
await document.getElementById("footBug").onclick();
assert.equal(document.getElementById("bugModal").hidden, false, "Report a bug footer action must open");
assert.equal(location.hash, "#settings/bug-report", "Report a bug must add its addressable popup route");

const open = (item) => {
  loadRoute("#settings");
  ui[item.open]();
  assert.equal(document.getElementById(item.modal).hidden, false, `${item.name}: open`);
  assert.equal(location.hash, `#settings/${ui.POPUP_ROUTES[item.modal]}`,
    `${item.name}: open must add the popup URL`);
  assert.equal(document.documentElement.classList.contains("modal-open"), true,
    `${item.name}: open must lock the document scroller`);
  assert.equal(document.body.classList.contains("modal-open"), true,
    `${item.name}: open must lock the body scroller`);
};

for (const item of cases) {
  open(item);
  const cancel = document.getElementById(item.cancel);
  assert.equal(typeof cancel.onclick, "function", `${item.name}: Cancel must be wired`);
  await cancel.onclick({ preventDefault() {} });
  assert.equal(document.getElementById(item.modal).hidden, true, `${item.name}: Cancel must close`);
  assert.equal(location.hash, "#settings", `${item.name}: Cancel must return the URL to Settings`);
  assert.equal(document.documentElement.classList.contains("modal-open"), false,
    `${item.name}: Cancel must release document scrolling`);
  assert.equal(document.body.classList.contains("modal-open"), false,
    `${item.name}: Cancel must release body scrolling`);

  open(item);
  const backdrop = document.getElementById(item.backdrop);
  assert.equal(typeof backdrop.onclick, "function", `${item.name}: backdrop must be wired`);
  await backdrop.onclick({ preventDefault() {} });
  assert.equal(document.getElementById(item.modal).hidden, true, `${item.name}: backdrop must close`);
  assert.equal(location.hash, "#settings", `${item.name}: backdrop must return the URL to Settings`);
  assert.equal(document.documentElement.classList.contains("modal-open"), false,
    `${item.name}: backdrop must release document scrolling`);

  open(item);
  await document.fire("keydown", { key: "Escape" });
  assert.equal(document.getElementById(item.modal).hidden, true, `${item.name}: Escape must close`);
  assert.equal(location.hash, "#settings", `${item.name}: Escape must return the URL to Settings`);
  assert.equal(document.body.classList.contains("modal-open"), false,
    `${item.name}: Escape must release body scrolling`);
}

// OTA is a real modal lifecycle but not a route: one checked generation can start from either screen,
// and a bookmarked hash could not restore its version/SHA/changelog lease. Exercise every action
// while proving the initiating dashboard and URL stay in place.
loadRoute("");
const otaOffer = {
  current: "1.2.3-dev.4", available: "1.2.3-dev.5", available_channel: "dev",
};
const otaTrigger = document.getElementById("verLink");
const openOta = () => {
  otaTrigger.focus();
  const decision = ui.askOtaInstall(otaOffer, "Add the in-app OTA dialog\nFix <b>unsafe notes</b>", false);
  assert.equal(document.getElementById("otaModal").hidden, false, "OTA decision must open");
  assert.equal(ui.S.stage, "dashboard", "OTA decision must retain the initiating screen");
  assert.equal(location.hash, "", "OTA decision must not invent a restorable route");
  assert.equal(document.activeElement, document.querySelector('#otaModal [role="dialog"]'),
    "OTA decision focus must land on its dialog container");
  assert.equal(document.getElementById("otaChanges").children.length, 2,
    "each changelog line must render as one list item");
  assert.equal(document.getElementById("otaChanges").children[1].textContent,
    "Fix <b>unsafe notes</b>", "changelog markup must stay literal text");
  assert.equal(document.body.classList.contains("modal-open"), true,
    "OTA decision must lock background scrolling");
  return decision;
};

let otaDecision = openOta();
await document.getElementById("otaCancel").onclick();
assert.equal(await otaDecision, false, "OTA Cancel must decline the install");
assert.equal(document.getElementById("otaModal").hidden, true);
assert.equal(document.activeElement, otaTrigger,
  "OTA Cancel must return keyboard focus to the version control that opened it");
assert.equal(document.body.classList.contains("modal-open"), false,
  "OTA Cancel must release background scrolling");

otaDecision = openOta();
await document.getElementById("otaBackdrop").onclick();
assert.equal(await otaDecision, false, "OTA backdrop must decline the install");
assert.equal(document.activeElement, otaTrigger, "OTA backdrop must restore initiating focus");

otaDecision = openOta();
await document.fire("keydown", { key: "Escape" });
assert.equal(await otaDecision, false, "OTA Escape must decline the install");
assert.equal(document.activeElement, otaTrigger, "OTA Escape must restore initiating focus");

otaDecision = openOta();
await document.getElementById("otaInstall").onclick();
assert.equal(await otaDecision, true, "only the primary OTA action may accept the install");
assert.equal(document.activeElement, otaTrigger, "OTA Install must restore initiating focus");
assert.equal(location.hash, "", "accepting OTA must still retain the initiating route");

// A terminal OTA failure is not a six-second suffix beside the version. It is mirrored into the
// two base-screen card slots, survives navigation/repaint, preserves server text literally and can
// disappear only through its dedicated close control.
const otaMemoryError = "Not enough <memory> to check for updates — retry after reboot";
ui.S.stage = "dashboard";
ui.otaFail(otaMemoryError);
const dashOtaAlert = document.getElementById("otaAlertDash");
const settingsOtaAlert = document.getElementById("otaAlertSettings");
assert.equal(ui.S.otaAlert, otaMemoryError, "the exact firmware reason must remain UI state");
assert.equal(dashOtaAlert.hidden, false, "the dashboard OTA card must appear");
assert.equal(settingsOtaAlert.hidden, false, "the Settings OTA card must be ready for navigation");
assert.equal(dashOtaAlert.querySelector(".ota-alert-message").textContent, otaMemoryError,
  "device error text must remain literal rather than becoming markup");
assert.equal(dashOtaAlert.querySelector(".ota-alert-close").getAttribute("aria-label"), "Schließen",
  "the close glyph must have a localized accessible name");

loadRoute("#settings");
const settingsOtaClose = settingsOtaAlert.querySelector(".ota-alert-close");
settingsOtaClose.focus();
ui.paintOtaAlert();
assert.equal(ui.S.otaAlert, otaMemoryError, "navigation and repaint must not dismiss the OTA card");
assert.equal(document.activeElement, settingsOtaClose,
  "a status repaint must preserve focus on the stable OTA close control");
await settingsOtaAlert.fire("click", { target: { closest: () => null } });
assert.equal(settingsOtaAlert.hidden, false, "clicking the card body must not dismiss it");
await settingsOtaAlert.fire("click", {
  target: { closest: (selector) => selector === "[data-ota-alert-close]" ? {} : null },
});
assert.equal(ui.S.otaAlert, "", "the dedicated close control must clear the OTA alert state");
assert.equal(dashOtaAlert.hidden, true, "closing in Settings must hide the dashboard twin");
assert.equal(settingsOtaAlert.hidden, true, "closing in Settings must hide its visible card");
assert.equal(document.activeElement, document.getElementById("e32Chan"),
  "closing the Settings card must restore focus inside the active screen");
loadRoute("");

// The Settings cards are live-rendered and replace their controls. A disconnected initiator must
// restore focus to the current stable channel control, not drop it onto body behind the modal.
loadRoute("#settings");
const replacedSettingsTrigger = document.createElement("button");
replacedSettingsTrigger.id = "oldSettingsOta";
document.getElementById("settingsCards").appendChild(replacedSettingsTrigger);
replacedSettingsTrigger.focus();
otaDecision = ui.askOtaInstall(otaOffer, "Build note", false,
  replacedSettingsTrigger, "settings");
replacedSettingsTrigger.remove();
await document.getElementById("otaCancel").onclick();
assert.equal(await otaDecision, false);
assert.equal(document.activeElement, document.getElementById("e32Chan"),
  "OTA dismissal must focus the current Settings control after a live card rebuild");

// Navigation can also finish while /ota/check is still pending, before the modal exists. It opens
// over the current stage, so dismissal must choose that stage's visible control in both directions.
ui.S.stage = "settings";
otaDecision = ui.askOtaInstall(otaOffer, "Build note", false, otaTrigger, "dashboard");
await document.getElementById("otaCancel").onclick();
assert.equal(await otaDecision, false);
assert.equal(document.activeElement, document.getElementById("e32Chan"),
  "Dashboard-to-Settings navigation during check must restore focus inside Settings");
ui.S.stage = "dashboard";
otaDecision = ui.askOtaInstall(otaOffer, "Build note", false,
  document.getElementById("e32Chan"), "settings");
await document.getElementById("otaCancel").onclick();
assert.equal(await otaDecision, false);
assert.equal(document.activeElement, otaTrigger,
  "Settings-to-Dashboard navigation during check must restore focus inside Dashboard");

// A check can finish after the user opened a configuration dialog. That dialog owns its draft and
// route; the late OTA offer must decline rather than replace it behind the user's back.
loadRoute("#settings/wifi");
document.getElementById("wfSSID").value = "unsaved network";
const deferredOta = ui.askOtaInstall(otaOffer, "Late build note", false);
assert.equal(await deferredOta, false, "a routed settings draft must win over a late OTA offer");
assert.equal(document.getElementById("wifiModal").hidden, false,
  "late OTA offer must leave the active settings dialog open");
assert.equal(document.getElementById("wfSSID").value, "unsaved network",
  "late OTA offer must not discard the active form draft");
assert.equal(location.hash, "#settings/wifi",
  "late OTA offer must preserve the routed settings-dialog URL");
await document.getElementById("wfCancel").onclick({ preventDefault() {} });

// Conversely, explicit route navigation while the transient decision is visible cancels that
// decision before the routed popup opens, so two overlays never stack.
loadRoute("");
otaDecision = openOta();
loadRoute("#settings/wifi");
assert.equal(await otaDecision, false, "route navigation must cancel the transient OTA decision");
assert.equal(document.getElementById("otaModal").hidden, true);
assert.equal(document.getElementById("wifiModal").hidden, false);
assert.equal(location.hash, "#settings/wifi");
await document.getElementById("wfCancel").onclick({ preventDefault() {} });

// Base-stage navigation has no routed dialog to take focus after the transient modal closes. Apply
// the destination stage first so cancellation focuses a visible control, in both directions.
loadRoute("");
otaDecision = openOta();
loadRoute("#settings");
assert.equal(await otaDecision, false, "Dashboard-to-Settings routing must cancel OTA");
assert.equal(document.activeElement, document.getElementById("e32Chan"),
  "Dashboard-to-Settings routing must focus a visible Settings control");

const settingsTrigger = document.getElementById("e32Chan");
settingsTrigger.focus();
otaDecision = ui.askOtaInstall(otaOffer, "Build note", false, settingsTrigger, "settings");
loadRoute("");
assert.equal(await otaDecision, false, "Settings-to-Dashboard routing must cancel OTA");
assert.equal(document.activeElement, otaTrigger,
  "Settings-to-Dashboard routing must focus a visible Dashboard control");

const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};
const configureValid = (item) => {
  if (item.modal === "gasComparisonModal") {
    document.getElementById("gcElecPrice").value = "0.3200";
    document.getElementById("gcGasPrice").value = "0.1050";
    document.getElementById("gcCurrency").value = "EUR";
  }
};

for (const item of cases.filter((entry) => entry.form)) {
  fetchState.mode = "ok";
  fetchState.calls.length = 0;
  ui.S.busy = false;
  open(item);
  configureValid(item);
  await document.getElementById(item.form).fire("submit");
  await settle();
  assert.equal(document.getElementById(item.modal).hidden, true, `${item.name}: accepted Save must close`);
  assert.equal(location.hash, "#settings", `${item.name}: accepted Save must return the URL to Settings`);
  assert.equal(document.body.classList.contains("modal-open"), false,
    `${item.name}: accepted Save must release background scrolling`);
  assert.ok(fetchState.calls.some((call) => call.url === item.url), `${item.name}: Save must call ${item.url}`);
  if (item.modal === "gasComparisonModal") {
    assert.deepEqual(fetchState.calls.map((call) => call.url), ["/set_gas_comparison"],
      "gas comparison Save must persist directly");
  }

  fetchState.mode = "reject";
  fetchState.calls.length = 0;
  ui.S.busy = false;
  open(item);
  configureValid(item);
  await document.getElementById(item.form).fire("submit");
  await settle();
  assert.equal(document.getElementById(item.modal).hidden, false, `${item.name}: rejected Save must stay open`);
  assert.equal(document.body.classList.contains("modal-open"), true,
    `${item.name}: rejected Save must keep background scrolling locked`);
  assert.equal(ui.S.busy, false, `${item.name}: rejected Save must release busy state`);
}

// ENV III now belongs to the Board Hardware form. Custom/Seeed hide and disable the entire
// accessory section; Atom reveals it. No-sensor and board hardware are persisted atomically.
const boardCase = cases.find((item) => item.modal === "boardModal");
ui.S.status.board.preset_id = "custom";
ui.S.status.board.preset_name = "";
ui.S.status.board.user_set = true;
open(boardCase);
assert.equal(document.getElementById("bdEnvSection").hidden, true,
  "Custom board must hide the M5Stack outdoor-sensor settings");
assert.equal(document.getElementById("envSensor").disabled, true);
assert.equal(document.getElementById("envSda").disabled, true);
assert.equal(document.getElementById("envScl").disabled, true);

ui.S.status.board.preset_id = "m5stack_atoms3_lite";
ui.S.status.board.preset_name = "M5Stack AtomS3 Lite";
ui.S.status.env3.enabled = false;
fetchState.mode = "ok";
fetchState.calls.length = 0;
ui.S.busy = false;
open(boardCase);
assert.equal(document.getElementById("bdEnvSection").hidden, false,
  "AtomS3 Lite must expose the integrated outdoor-sensor settings");
assert.equal(document.getElementById("envPinFields").hidden, true);
assert.equal(document.getElementById("envSda").disabled, true);
assert.equal(document.getElementById("envScl").disabled, true);
await document.getElementById("boardForm").fire("submit");
await settle();
const disableRequest = fetchState.calls.find((call) => call.url === "/set_board");
assert.equal(disableRequest?.body?.preset_id, "m5stack_atoms3_lite");
assert.equal(disableRequest?.body?.env3_enabled, false, "No sensor must release both GPIOs atomically");

// Peripheral customization must not rewrite the explicit board identity to Custom.
fetchState.calls.length = 0;
ui.S.busy = false;
open(boardCase);
document.getElementById("bdLedType").value = "-1";
await document.getElementById("bdLedType").fire("change");
document.getElementById("bdBtnPin").value = "-1";
await document.getElementById("bdBtnPin").fire("change");
assert.equal(document.getElementById("bdPreset").value, "m5stack_atoms3_lite",
  "disabling LED/reset must keep AtomS3 Lite selected");
await document.getElementById("boardForm").fire("submit");
await settle();
const customized = fetchState.calls.find((call) => call.url === "/set_board")?.body;
assert.equal(customized?.preset_id, "m5stack_atoms3_lite");
assert.equal(customized?.led_gpio, -1);
assert.equal(customized?.btn_gpio, -1);

ui.S.status.env3.enabled = true;
fetchState.mode = "ok";
ui.S.busy = false;
open(boardCase);
document.getElementById("envSensor").value = "";
await document.getElementById("envSensor").fire("change");
assert.equal(document.getElementById("envPinFields").hidden, true, "No sensor selection hides pins immediately");
document.getElementById("envSensor").value = "env_iii";
await document.getElementById("envSensor").fire("change");
assert.equal(document.getElementById("envPinFields").hidden, false, "ENV III selection reveals pins immediately");
document.getElementById("envScl").value = document.getElementById("envSda").value;
fetchState.calls.length = 0;
await document.getElementById("boardForm").fire("submit");
await settle();
assert.equal(fetchState.calls.length, 0, "equal ENV III pins must be rejected before POST");
assert.equal(document.getElementById("boardModal").hidden, false, "invalid ENV III pins stay editable");

document.getElementById("envSda").value = "2";
document.getElementById("envScl").value = "1";
fetchState.mode = "env3_missing";
fetchState.calls.length = 0;
await document.getElementById("boardForm").fire("submit");
await settle();
assert.ok(fetchState.calls.some((call) => call.url === "/set_board"),
  "a valid integrated ENV III pair must be checked by firmware");
assert.equal(document.getElementById("boardModal").hidden, false,
  "an unreachable ENV III must not be accepted or close Board Hardware");
assert.equal(document.getElementById("bdError").hidden, false,
  "an unreachable ENV III must show an inline error in Board Hardware");
assert.equal(document.getElementById("bdError").textContent,
  "Der Temperatur-/Feuchtesensor des ENV III ist an diesen Pins nicht erreichbar.");
assert.equal(ui.S.busy, false, "a failed ENV III probe must release the shared Save button");

// Representative invalid inputs for every client-validated transport stay in their dialog and do
// not reach firmware. Server-validated NTP/Board paths are covered by the HTTP rejection loop above.
const invalid = [
  { modal: "wifiModal", form: "wifiForm", set() { document.getElementById("wfSSID").value = ""; } },
  { modal: "mqttModal", form: "mqttForm", set() { document.getElementById("mqBroker").value = "bad uri"; } },
  { modal: "gasComparisonModal", form: "gasComparisonForm", set() { document.getElementById("gcElecPrice").value = "0.32"; document.getElementById("gcGasPrice").value = "0.10"; document.getElementById("gcCurrency").value = "CAD"; } },
  { modal: "syslogModal", form: "syslogForm", set() { document.getElementById("slHost").value = "host:not-a-port"; } },
  { modal: "homehubModal", form: "homehubForm", set() { document.getElementById("hhPort").value = "70000"; } },
];
for (const scenario of invalid) {
  const item = cases.find((entry) => entry.modal === scenario.modal);
  fetchState.mode = "ok";
  fetchState.calls.length = 0;
  ui.S.busy = false;
  open(item);
  scenario.set();
  await document.getElementById(scenario.form).fire("submit");
  await settle();
  assert.equal(fetchState.calls.length, 0, `${item.name}: invalid input must not POST`);
  assert.equal(document.getElementById(item.modal).hidden, false, `${item.name}: invalid input stays editable`);
}

// ── MQTT base topic ───────────────────────────────────────────────────────────────────────────
// The base topic is this INSTALLATION's identity: two boards sharing it share their retained topics,
// their metrics series and their Home Assistant device, silently. The field must therefore actually
// reach the device, and a refusal must land on the field that caused it — blaming the broker box for
// a bad base topic sends the user to edit the one input that was correct.
const mqttCase = cases.find((item) => item.modal === "mqttModal");

// 1. Prefilled with the EFFECTIVE base from /status, not left blank (blank reads as "not set" for a
//    value the device is definitely publishing under), and submitted with the rest of the form.
fetchState.mode = "ok";
fetchState.calls.length = 0;
ui.S.busy = false;
open(mqttCase);
assert.equal(document.getElementById("mqBase").value, "daikin-altherma-esp32",
  "the MQTT modal must prefill the base topic the device actually publishes under");
document.getElementById("mqBase").value = "  daikin-bench-2  ";
await document.getElementById("mqttForm").fire("submit");
await settle();
const mqttSave = fetchState.calls.find((call) => call.url === "/set_mqtt");
assert.ok(mqttSave, "Save must POST /set_mqtt");
assert.equal(mqttSave.body.base, "daikin-bench-2",
  "the base topic must be sent, trimmed — a stray space is a different topic to a broker");

// Effective default and custom bases both preserve their stored representation when untouched.
for (const custom of [false, true]) {
  ui.S.status.mqtt.base_custom = custom;
  fetchState.calls.length = 0; ui.S.busy = false; open(mqttCase);
  await document.getElementById("mqttForm").fire("submit"); await settle();
  const unchanged = fetchState.calls.find((call) => call.url === "/set_mqtt");
  assert.equal(Object.hasOwn(unchanged.body, "base"), false,
    "an unchanged effective base must be omitted: the API preserves the stored default/custom choice");
}
ui.S.status.mqtt.base_custom = false;

// 2. A coded refusal lands on the BASE field with the German translation of that exact code, and
//    leaves the broker field alone. The browser keeps no copy of the rules (logic/mqtt_base.hpp owns
//    them), so this path is the only feedback the user gets.
fetchState.mode = "mqtt_base_reject";
fetchState.calls.length = 0;
ui.S.busy = false;
open(mqttCase);
document.getElementById("mqBase").value = "___";
await document.getElementById("mqttForm").fire("submit");
await settle();
assert.equal(document.getElementById("mqttModal").hidden, false,
  "a rejected base topic must keep the dialog open");
assert.equal(document.getElementById("mqBaseError").hidden, false,
  "a rejected base topic must show its error on the base field");
assert.ok(document.getElementById("mqBaseError").textContent.includes("Buchstaben"),
  "the base-topic refusal must be translated from its machine code");
assert.equal(document.getElementById("mqError").hidden, true,
  "a base-topic refusal must not blame the broker field");
assert.equal(ui.S.busy, false, "a rejected base topic must release the Save button");

// 3. A code this UI has no string for still lands on the base field, showing the device's own
//    English text rather than a raw "err.<code>" key — a firmware that grows a rule ahead of these
//    translations degrades to untranslated, never to nonsense or to the wrong field.
fetchState.mode = "mqtt_base_unknown_code";
fetchState.calls.length = 0;
ui.S.busy = false;
open(mqttCase);
document.getElementById("mqBase").value = "whatever";
await document.getElementById("mqttForm").fire("submit");
await settle();
assert.equal(document.getElementById("mqBaseError").hidden, false,
  "an unknown base-topic code must still show on the base field");
assert.equal(document.getElementById("mqBaseError").textContent,
  "Base topic violates a rule this UI predates",
  "an untranslated code must fall back to the device's English text, not the i18n key");
assert.equal(document.getElementById("mqError").hidden, true,
  "an unknown base-topic code must not blame the broker field");

// 4. A non-base rejection still lands on the BROKER field — the routing must not have inverted.
fetchState.mode = "reject";
fetchState.calls.length = 0;
ui.S.busy = false;
open(mqttCase);
await document.getElementById("mqttForm").fire("submit");
await settle();
assert.equal(document.getElementById("mqError").hidden, false,
  "an ordinary MQTT rejection must still show on the broker field");
assert.equal(document.getElementById("mqBaseError").hidden, true,
  "an ordinary MQTT rejection must not blame the base-topic field");

// A retryable refusal to publish offline belongs to the old connection. Keep the entered
// settings editable and distinguish it from an ordinary busy response in the active locale.
for (const [payload, expected] of [
  [{ code: "mqtt_offline_refused", error: "English firmware fallback" },
    "Offline-Status konnte nicht an den bisherigen MQTT-Broker gesendet werden. Einstellungen beibehalten. Bitte erneut versuchen."],
  [null, "Gerät ausgelastet — gleich erneut versuchen"],
]) {
  fetchState.mode = "delayed";
  ui.S.busy = false;
  open(mqttCase);
  const broker = document.getElementById("mqBroker");
  broker.value = "new-broker.example";
  const save = document.getElementById("mqttForm").fire("submit");
  await settle();
  fetchState.respond(response(false, payload, 503));
  await save;
  await settle();
  assert.equal(ui.notices.at(-1).message, expected);
  assert.equal(document.getElementById("mqttModal").hidden, false);
  assert.equal(document.getElementById("mqError").hidden, true);
  assert.equal(broker.value, "new-broker.example");
  assert.equal(document.getElementById("mqBtn").disabled, false);
}

// B03: temporary credentials must preserve existing anonymous mqtts:// and wss:// URIs (including
// WebSocket paths), revert ONLY schemes auto-upgraded by handleCredsInput, and match firmware
// parse_mqtt_uri syntax (bare hostnames, ports 1..9, port bounds, bare paths, whitespace).
{
  const prevBroker = ui.S.status.mqtt.broker;
  const prevCreds = ui.S.status.mqtt.has_creds;
  ui.S.status.mqtt.has_creds = false;
  for (const uri of ["mqtts://broker.example:8883", "wss://broker.example:8084/mqtt"]) {
    ui.S.status.mqtt.broker = uri;
    open(mqttCase);
    document.getElementById("mqUser").value = "tempuser";
    await document.getElementById("mqUser").fire("input");
    assert.equal(document.getElementById("mqBroker").value, uri,
      `typing temporary username must keep existing ${uri}`);
    document.getElementById("mqUser").value = "";
    await document.getElementById("mqUser").fire("input");
    assert.equal(document.getElementById("mqBroker").value, uri,
      `clearing temporary username must preserve anonymous ${uri}`);
  }
  // Auto-upgrade from bare host or ws:// with path still upgrades on typed creds and reverts back
  // cleanly to the exact original value (preserving ws:// scheme and path) when cleared.
  for (const [orig, upgraded] of [
    ["192.0.2.27:1883", "mqtts://192.0.2.27:1883"],
    ["mqtt://broker.example:1883", "mqtts://broker.example:1883"],
    ["ws://broker.example:8083/mqtt", "wss://broker.example:8083/mqtt"],
  ]) {
    ui.S.status.mqtt.broker = orig;
    open(mqttCase);
    document.getElementById("mqUser").value = "u";
    await document.getElementById("mqUser").fire("input");
    assert.equal(document.getElementById("mqBroker").value, upgraded);
    document.getElementById("mqUser").value = "";
    await document.getElementById("mqUser").fire("input");
    assert.equal(document.getElementById("mqBroker").value, orig,
      `clearing temporary credentials must restore auto-upgraded ${orig}`);
  }
  // Manual broker edit after auto-upgrade makes the TLS scheme explicit and permanent.
  ui.S.status.mqtt.broker = "192.0.2.27:1883";
  open(mqttCase);
  document.getElementById("mqUser").value = "u";
  await document.getElementById("mqUser").fire("input");
  document.getElementById("mqBroker").value = "mqtts://192.0.2.27:8883";
  await document.getElementById("mqBroker").fire("input");
  document.getElementById("mqUser").value = "";
  await document.getElementById("mqUser").fire("input");
  assert.equal(document.getElementById("mqBroker").value, "mqtts://192.0.2.27:8883");

  // Browser/firmware syntax parity matrix:
  for (const ok of [
    "", "broker.local", "broker", "192.0.2.10", "192.0.2.10:1", "broker:9", "broker:65535",
    "mqtt://broker", "mqtts://broker:1", "wss://broker.example:8084/mqtt",
    "wss://broker/user@path", "[::1]:1883", "[fe80::1]",
  ]) {
    assert.equal(ui.validMqtt(ok), true, `validMqtt must accept ${JSON.stringify(ok)}`);
  }
  for (const bad of [
    "bad uri", "broker:0", "broker:00", "broker:65536", "broker:99999", "broker:",
    "broker/mqtt", "broker:1883/mqtt", "MQTTS://broker", "ftp://broker",
    "mqtts://user:pw@broker:8883", "user:pw@broker:1883", "ws:///mqtt", "mqtts://",
    "[notipv6]", "broker$bad",
  ]) {
    assert.equal(ui.validMqtt(bad), false, `validMqtt must reject ${JSON.stringify(bad)}`);
  }
  ui.S.status.mqtt.broker = prevBroker;
  ui.S.status.mqtt.has_creds = prevCreds;
}

// The bug dialog has a two-stage action instead of a configuration form.
const bug = cases.find((item) => item.modal === "bugModal");
open(bug);
await document.getElementById("bugGo").onclick();
assert.equal(document.getElementById("bugStep1").hidden, false, "empty report must stay on step one");
document.getElementById("bugWhat").value = "ENV III buttons do not react";
await document.getElementById("bugGo").onclick();
assert.equal(document.getElementById("bugStep2").hidden, false, "valid report must reach review step");
assert.equal(typeof document.getElementById("bugCopy").onclick, "function", "prepared report must wire Copy");
await document.getElementById("bugClose").onclick();
assert.equal(document.getElementById("bugModal").hidden, true, "bug review Close must dismiss");

// A confirmed reboot retires history before the first status probe. An unchanged save keeps it.
const ntpCase = cases.find(item => item.modal === "ntpModal");
for (const mode of ["ok", "reboot"]) {
  ui.S.busy = false;
  fetchState.mode = mode;
  ui.S.hist.set("fixture", { v: [1] });
  ui.S.histPin.set("fixture", { i: 0, gen: 1 });
  const epoch = ui.S.histEpoch;
  open(ntpCase);
  document.getElementById("ntpServer").value = "fixture.ntp.invalid";
  await document.getElementById("ntpForm").fire("submit");
  await settle();
  assert.equal(ui.S.hist.has("fixture"), mode !== "reboot");
  assert.equal(ui.S.histPin.has("fixture"), mode !== "reboot");
  assert.equal(ui.S.histEpoch, epoch + (mode === "reboot" ? 1 : 0));
}
ui.S.busy = false;
fetchState.mode = "ok";

// Credential limits are UTF-8 byte counts, not JavaScript UTF-16 lengths. Exercise the actual
// dashboard submit listener and require it to submit the original opaque text unchanged.
for (const [ssid, pass, accepted] of [
  ["ä".repeat(16), "ä".repeat(4), true],
  ["ä".repeat(17), "password8", false],
  ["😀".repeat(8), "", true],
  ["😀".repeat(9), "password8", false],
  ["Network", "ä".repeat(31) + "a", true],
  ["Network", "ä".repeat(32), false],
  [" spaced ", "quoted\\\"pass", true],
]) {
  ui.S.busy = false;
  ui.openWifi();
  document.getElementById("wfSSID").value = ssid;
  document.getElementById("wfPass").value = pass;
  const before = fetchState.calls.filter(call => call.url === "/set_wifi").length;
  await document.getElementById("wifiForm").fire("submit");
  await settle();
  const calls = fetchState.calls.filter(call => call.url === "/set_wifi");
  assert.equal(calls.length, before + Number(accepted), "WiFi form must enforce UTF-8 byte limits");
  if (accepted) assert.deepEqual(calls.at(-1).body, { ssid, pass });
  else assert.equal(document.getElementById("wifiModal").hidden, false);
  await document.getElementById("wfCancel").onclick();
}

// An in-flight write owns its form until its verdict. Cancel/Escape/backdrop/Back cannot hide the
// still-applying request, and a refusal must restore the same editable dialog with inline feedback.
for (const dismiss of ["cancel", "backdrop", "escape", "back"]) {
  for (const accepted of [false, true]) {
    const item = mqttCase;
    fetchState.mode = "delayed"; ui.S.busy = false; open(item);
    const submitted = document.getElementById(item.form).fire("submit");
    await settle();
    assert.equal(ui.S.pendingSave?.modal, item.modal);
    assert.equal(document.getElementById("mqBroker").disabled, true);
    if (dismiss === "escape") await document.fire("keydown", { key: "Escape" });
    else if (dismiss === "back") history.back();
    else await document.getElementById(item[dismiss]).onclick();
    assert.equal(document.getElementById(item.modal).hidden, false);
    assert.equal(location.hash, "#settings/mqtt");
    fetchState.respond(response(accepted, accepted ? { ok: true, reboot: false, saved: true } : { error: "refused" }));
    await submitted; await settle();
    assert.equal(ui.S.pendingSave, null);
    assert.equal(ui.S.busy, false);
    assert.equal(document.getElementById("mqBroker").disabled, false);
    assert.equal(document.getElementById(item.modal).hidden, accepted);
    if (!accepted) {
      assert.equal(document.getElementById("mqError").hidden, false);
      assert.equal(document.getElementById("mqError").textContent, "refused");
    }
  }
}
// A successful HTTP status alone cannot confirm a save or a reboot.
for (const reply of [response(true, null), response(true, { ok: true }),
  response(true, { ok: false, reboot: true }), { ok: true, async json() { throw new SyntaxError(); } }]) {
  fetchState.mode = "delayed";
  open(mqttCase);
  const broker = document.getElementById("mqBroker");
  broker.value = "draft.example";
  const submitted = document.getElementById(mqttCase.form).fire("submit");
  await settle();
  fetchState.respond(reply);
  await submitted; await settle();
  assert.equal(ui.S.pendingSave, null);
  assert.equal(ui.S.busy, false);
  assert.equal(document.getElementById(mqttCase.modal).hidden, false);
  assert.equal(broker.disabled, false);
  assert.equal(broker.value, "draft.example");
  await document.getElementById(mqttCase.cancel).onclick();
}
// A failed browse leaves the manual draft intact; distinguish DNS resolution, service and result limits.
{
  const item = cases.find((entry) => entry.modal === "homehubModal");
  fetchState.mode = "delayed";
  ui.S.busy = false;
  open(item);
  document.getElementById("hhHost").value = "entered.local";
  for (const [code, message] of [
    ["homehub_unresolved", "HomeHub gefunden, aber die IPv4-Adresse ließ sich nicht ermitteln."],
    ["homehub_discovery_unavailable", "Die mDNS-Suche ist nicht verfügbar."],
    ["homehub_search_incomplete", "Zu viele Suchergebnisse. Erneut suchen oder die Adresse manuell eingeben."],
    ["homehub_future_error", "Device fallback"],
  ]) {
    const search = document.getElementById("hhSearch").onclick();
    await settle();
    fetchState.respond(response(false, { code, error: "Device fallback" }, 503));
    await search;
    assert.equal(document.getElementById("hhHost").value, "entered.local");
    assert.equal(document.getElementById("hhError").textContent, message);
    assert.equal(ui.notices.at(-1).message, message);
  }
  document.getElementById("hhCancel").onclick();
}
// Manual edits during a slow browse take precedence, including clearing the address to opt out.
{
  const item = cases.find((entry) => entry.modal === "homehubModal");
  fetchState.mode = "delayed";
  ui.S.busy = false; open(item);
  const host = document.getElementById("hhHost"), button = document.getElementById("hhSearch");
  for (const outcome of ["found", "http-error", "offline"]) {
    host.value = "";
    const search = button.onclick();
    await settle();
    host.value = "manual.local"; await host.fire("input");
    if (outcome === "found") { host.value = ""; await host.fire("input"); }
    const draft = host.value, notices = ui.notices.length;
    if (outcome === "offline") fetchState.fail(new Error("offline"));
    else fetchState.respond(outcome === "found" ? response(true, { host: "192.0.2.5" }) : response(false, {}, 404));
    assert.equal(await search, false, "editing the address retires the outstanding result");
    assert.equal(host.value, draft);
    assert.equal(ui.notices.length, notices);
    assert.equal(document.getElementById("hhError").hidden, true);
    assert.equal(button.disabled, false);
  }
  const retry = button.onclick();
  await settle();
  fetchState.respond(response(true, { host: "192.0.2.6" }));
  assert.equal(await retry, true);
  assert.equal(host.value, "192.0.2.6");
  document.getElementById("hhCancel").onclick();
}
// A discovery already in flight must lose its draft ownership as soon as Save takes the form.
// Test both completion orders: neither a late discovery nor its finally may rewrite/unlock a
// pending save, and a rejected save must restore a usable Search button without reopening.
for (const order of ["discovery-first", "rejection-first"]) {
  const item = cases.find((item) => item.modal === "homehubModal");
  fetchState.mode = "homehub_interleaved"; fetchState.pending = new Map();
  ui.S.busy = false; open(item);
  const searchButton = document.getElementById("hhSearch");
  const idleLabel = searchButton.textContent;
  const search = searchButton.onclick();
  await settle();
  const discovery = fetchState.pending.get("/discover_homehub");
  assert.equal(searchButton.disabled, true);
  document.getElementById("hhHost").value = "operator-choice.local";
  const save = document.getElementById("homehubForm").fire("submit");
  await settle();
  const write = fetchState.pending.get("/set_hp");
  assert.ok(write, "Save must use the draft already chosen by the operator");
  const searches = fetchState.calls.filter((call) => call.url === "/discover_homehub").length;
  assert.equal(await searchButton.onclick(), false, "Search cannot replace a pending Save's draft");
  assert.equal(fetchState.calls.filter((call) => call.url === "/discover_homehub").length, searches);
  const sent = fetchState.calls.filter((call) => call.url === "/set_hp").at(-1);
  assert.equal(sent.body.mb_host, "operator-choice.local");
  const finishSearch = async () => {
    discovery.resolve(response(true, { host: "late-discovery.local" }));
    await search; await settle();
    assert.equal(document.getElementById("hhHost").value, "operator-choice.local",
      "retired discovery cannot overwrite the saved or rejected draft");
  };
  if (order === "discovery-first") {
    await finishSearch();
    assert.equal(searchButton.disabled, true, "discovery completion cannot unlock the pending form");
  }
  write.resolve(response(false, { error: "HomeHub save refused" }));
  await save; await settle();
  assert.equal(document.getElementById("homehubModal").hidden, false);
  assert.equal(ui.S.busy, false); assert.equal(ui.S.pendingSave, null);
  assert.equal(searchButton.disabled, false, "rejection must restore Search even if it began disabled");
  assert.equal(searchButton.textContent, idleLabel);
  const retry = searchButton.onclick();
  await settle();
  if (order === "rejection-first") {
    await finishSearch();
    assert.equal(searchButton.disabled, true, "retired discovery cannot unlock a newer search");
  }
  fetchState.pending.get("/discover_homehub").resolve(response(true, { host: "retry-discovery.local" }));
  await retry; await settle();
  assert.equal(document.getElementById("hhHost").value, "retry-discovery.local");
  assert.equal(searchButton.disabled, false);
  assert.equal(searchButton.textContent, idleLabel);
}
{
  const item = cases.find((entry) => entry.modal === "homehubModal");
  fetchState.mode = "ok"; fetchState.calls = [];
  ui.S.busy = false; open(item);
  const hostInput = document.getElementById("hhHost");
  hostInput.value = "ä".repeat(257); // 257 UTF-16 code units <= 512, but 514 UTF-8 bytes > 512
  await document.getElementById("homehubForm").fire("submit");
  assert.equal(hostInput.classList.contains("invalid"), true,
    "homehub host exceeding 512 UTF-8 bytes must fail client-side validation");
  assert.equal(document.getElementById("hhError").textContent,
    "Die Adresse darf höchstens 512 UTF-8-Bytes lang sein");
  assert.equal(fetchState.calls.some((call) => call.url === "/set_hp"), false,
    "over-byte HomeHub address must not be sent to /set_hp");
  document.getElementById("hhCancel").onclick();
}
for (const [broker, expectOk] of [
  ["broker.local:7", true],
  ["[::1]:1883", true],
  ["mqtts://[::1]", true],
  ["wss://broker.local:8084/mqtt", true],
  ["broker.local:0", false],
  ["broker.local:00", false],
  ["broker.local:65536", false],
  ["mqtt://user:pass@broker.local:1883", false],
  ["MQTTS://broker.local", false],
]) {
  fetchState.mode = "ok"; fetchState.calls.length = 0; ui.S.busy = false;
  open(mqttCase);
  document.getElementById("mqBroker").value = broker;
  await document.getElementById("mqttForm").fire("submit"); await settle();
  assert.equal(fetchState.calls.some((call) => call.url === "/set_mqtt"), expectOk,
    `validMqtt edge case ${broker} expected accept=${expectOk}`);
}
// A language change repaints the in-flight Save label and restores the current idle translation.
{
  const item = cases.find(entry => entry.modal === "homehubModal");
  open(item);
  fetchState.mode = "delayed";
  const save = document.getElementById(item.form).fire("submit");
  await settle();
  const button = document.getElementById("hhBtn");
  vm.runInContext('LANG = "en"; applyStaticI18n()', context);
  assert.match(button.innerHTML, /class="spin"/);
  assert.ok(button.innerHTML.includes(vm.runInContext('t("btn.saving")', context)));
  fetchState.respond(response(false, { error: "busy" }, 503));
  await save;
  assert.equal(button.textContent, "Save", "completion must use the active language");
  await document.getElementById(item.cancel).onclick();
  vm.runInContext('LANG = "de"; applyStaticI18n()', context);
}
const syslogCase = cases.find((item) => item.modal === "syslogModal");
for (const [rawHost, expectHost, expectPort] of [
  ["[::1]", "[::1]", 514],
  ["[::1]:1514", "[::1]", 1514],
]) {
  fetchState.mode = "ok"; fetchState.calls.length = 0; ui.S.busy = false;
  open(syslogCase);
  document.getElementById("slHost").value = rawHost;
  await document.getElementById("syslogForm").fire("submit"); await settle();
  const saved = fetchState.calls.find((call) => call.url === "/set_syslog");
  assert.ok(saved, `syslog ${rawHost} must POST`);
  assert.equal(saved.body.host, expectHost);
  assert.equal(saved.body.port, expectPort);
}
fetchState.mode = "ok"; fetchState.calls.length = 0; ui.S.busy = false;
open(syslogCase);
document.getElementById("slHost").value = "[::1]:bad";
await document.getElementById("syslogForm").fire("submit"); await settle();
assert.equal(fetchState.calls.length, 0, "syslog [::1]:bad must reject invalid port");
// Repaint an already visible field error after the request finishes. Text from the device
// stays verbatim. UI-owned validation messages follow the selected language on every switch.
for (const [modal, field, value, mode, errorId, key] of [
  ["mqttModal", "mqBroker", "mqtt://broker.local", "reject", "mqError", null],
  ["mqttModal", "mqBroker", "mqtt://broker.local:bad", "ok", "mqError", "mq.err_format"],
  ["mqttModal", "mqBase", "_", "mqtt_base_reject", "mqBaseError", "err.mqtt_base_not_sluggable"],
  ["syslogModal", "slHost", "logs.local:bad", "ok", "slError", "sl.err_port"],
  ["syslogModal", "slHost", "logs.local", "reject", "slError", null],
  ["ntpModal", "ntpServer", "clock.local", "throw", "ntpError", "toast.unreachable"],
  ["ntpModal", "ntpServer", "clock.local", "reject", "ntpError", null],
  ["syslogModal", "slHost", "logs.example:514", "conn_refused", "slError", "conn.err.refused"],
  ["ntpModal", "ntpServer", "ntp.example", "conn_invalid_ntp", "ntpError", "conn.err.invalid_ntp"],
  ["homehubModal", "hhHost", "192.0.2.137", "conn_timeout", "hhError", "conn.err.timeout"],
  ["homehubModal", "hhHost", "192.0.2.137", "reject", "hhError", null],
  ["homehubModal", "hhUnit", "250", "ok", "hhError", "hh.err_unit"],
  ["gasComparisonModal", "gcElecPrice", "0", "ok", "gcError", "wf.gas.err_price"],
]) {
  const item = cases.find(entry => entry.modal === modal);
  fetchState.mode = mode;
  open(item);
  document.getElementById(field).value = value;
  await document.getElementById(item.form).fire("submit");
  await settle();
  const box = document.getElementById(errorId);
  for (const lang of ["de", "en", "de"]) {
    vm.runInContext(`LANG = "${lang}"; applyStaticI18n()`, context);
    assert.equal(box.hidden, false);
    const expected = key ? vm.runInContext(`t(${JSON.stringify(key)})`, context) : "rejected by test";
    assert.equal(box.textContent, expected, `${modal}: ${mode} field error after switching to ${lang}`);
  }
  await document.getElementById(item.cancel).onclick();
}
for (const [mode, key] of [
  ["throw", "toast.unreachable"],
  ["reject", null],
]) {
  const gcItem = cases.find(entry => entry.modal === "gasComparisonModal");
  ui.S.busy = false;
  fetchState.mode = mode;
  open(gcItem);
  document.getElementById("gcElecPrice").value = "0.3200";
  document.getElementById("gcGasPrice").value = "0.1050";
  document.getElementById("gcCurrency").value = "EUR";
  await document.getElementById(gcItem.form).fire("submit");
  await settle();
  const gcBox = document.getElementById("gcError");
  for (const lang of ["de", "en", "de"]) {
    vm.runInContext(`LANG = "${lang}"; applyStaticI18n()`, context);
    assert.equal(gcBox.hidden, false);
    const expected = key ? vm.runInContext(`t(${JSON.stringify(key)})`, context) : "rejected by test";
    assert.equal(gcBox.textContent, expected, `gasComparisonModal: ${mode} error after switching to ${lang}`);
  }
  await document.getElementById(gcItem.cancel).onclick();
}
for (const [mode, key] of [
  ["env3_missing", "env.err_sht30"],
  ["throw", "toast.unreachable"],
  ["reject", null],
]) {
  const bdItem = cases.find(entry => entry.modal === "boardModal");
  ui.S.busy = false;
  ui.S.status.board.preset_id = "m5stack_atoms3_lite";
  ui.S.status.board.preset_name = "M5Stack AtomS3 Lite";
  ui.S.status.env3.enabled = true;
  fetchState.mode = mode;
  open(bdItem);
  document.getElementById("envSda").value = "2";
  document.getElementById("envScl").value = "1";
  await document.getElementById(bdItem.form).fire("submit");
  await settle();
  const bdBox = document.getElementById("bdError");
  for (const lang of ["de", "en", "de"]) {
    vm.runInContext(`LANG = "${lang}"; applyStaticI18n()`, context);
    assert.equal(bdBox.hidden, false);
    const expected = key ? vm.runInContext(`t(${JSON.stringify(key)})`, context) : "rejected by test";
    assert.equal(bdBox.textContent, expected, `boardModal: ${mode} error after switching to ${lang}`);
  }
  await document.getElementById(bdItem.cancel).onclick();
}
{
  const bugItem = cases.find(entry => entry.modal === "bugModal");
  open(bugItem);
  document.getElementById("bugWhat").value = "";
  await document.getElementById("bugGo").onclick();
  const bugBox = document.getElementById("bugError");
  for (const lang of ["de", "en", "de"]) {
    vm.runInContext(`LANG = "${lang}"; applyStaticI18n()`, context);
    assert.equal(bugBox.hidden, false);
    assert.equal(bugBox.textContent, vm.runInContext('t("bug.need_text")', context),
      `bugModal: validation error after switching to ${lang}`);
  }
  await document.getElementById(bugItem.cancel).onclick();
}
vm.runInContext('LANG = "de"; applyStaticI18n()', context);

fetchState.mode = "ok";
console.log(`UI use cases: ${cases.length} routed modals + ${ui.TRANSIENT_MODALS.length} transient decision, navigation, Cancel/backdrop/Escape, accepted/rejected/invalid Save paths, UTF-8 credential boundaries, and pending-save lifetime`);
