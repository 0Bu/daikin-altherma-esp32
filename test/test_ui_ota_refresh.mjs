// Regression for refreshing the self-contained UI while an OTA download is already running.
// /ota/status is deliberately small enough to answer under TLS heap pressure while the full
// /status builder may be refused. Execute the production resume/render functions so that state can
// never again freeze Settings before its first card render or mislabel that window as unreachable.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readAppFragments, readHistoryLifecycle } from "../tools/ui/read_app_source.mjs";

const otaSource = readAppFragments(["history.js", "settings.js", "bootstrap.js"]);
const stateSource = readAppFragments(["app_state.js"]);
const imageLeaseSource = stateSource.slice(stateSource.indexOf("function acceptImageLease("),
  stateSource.indexOf("function invalidateLiveReadings("));
assert.doesNotMatch(otaSource,
  /histPreferRam|histOtaSnapshot|histOtaRestore|captureHistoriesForOta|otaHistoryCacheRestore/,
  "measurement history must come from device flash, never a sessionStorage handoff");

class Element {
  constructor(id = "") {
    this.id = id;
    this.hidden = false;
    this.textContent = "";
    this.title = "";
    this.className = "";
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.controls = [];
    this.disabled = false;
    this._html = "";
    this.classList = { contains: () => false, toggle: () => {} };
  }
  set innerHTML(value) { this._html = String(value); this.children = []; }
  get innerHTML() { return this._html; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  appendChild(child) { this.children.push(child); return child; }
  querySelectorAll() { return this.controls; }
}

// The tab that initiated OTA has a bounded session snapshot. A reload in that same tab must restore
// the complete dashboard/Settings state, label it as cached, and lock every Settings write control
// while the device is installing. Read-only explanation toggles remain usable. The compact shell
// below remains the fallback for a second tab.
{
  const elements = elementsFor(
    "hdrIp", "verLink", "settingsVer", "connTile", "settingsCards", "otaStat", "otaStatSet",
    "settingsDot", "btnSettings", "statusSnapshot",
  );
  const connAction = new Element("conn-action");
  const settingsAction = new Element("settings-action");
  const busyControl = new Element("hpProbeRegister");
  busyControl.disabled = true;
  const explanationToggle = new Element("hardware-info");
  explanationToggle.dataset.desc = "board:hardware";
  elements.connTile.controls = [connAction];
  elements.settingsCards.controls = [settingsAction, busyControl, explanationToggle];

  const cachedStatus = {
    version: "1.4.72-dev.333",
    uptime_s: 123,
    hp: { connected: true, proto: "I", rx: 1, tx: 2 },
    pins_avail: [1, 2],
    board: { preset_name: "Test board", led_gpio: -1, btn_gpio: -1 },
    sys: {},
    ota: { channel: "dev" },
    ui: { lang: "de" },
    wifi: { connected: true, ssid: "test-wifi", std: "Wi-Fi" },
    mqtt: { configured: false },
    syslog: { configured: false },
    ntp: { synced: true, server: "pool.ntp.org" },
  };
  const cacheKey = "daikinOtaRenderV1";
  const storage = new Map([[cacheKey, JSON.stringify({
    saved_at_ms: Date.now(),
    status: cachedStatus,
    values: [{ label: "Operation Mode", value: "Heating" }],
    modbus: [{ label: "Leaving water temperature", value: "31.0" }],
  })]]);
  const sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  const S = {
    status: null, busy: false, otaBusy: false, otaInstalling: false, otaShown: false, otaView: null,
    otaAvail: null, otaCached: false, settingsHydrated: false, clickHold: false, scrub: null,
    descOpen: new Set(), hist: new Map(), histBusy: new Set(), histPin: new Map(),
  };
  let languageHydrations = 0;
  let dashboardStatusPaints = 0;
  const context = {
    S,
    LANG: "de",
    uiLangSupported: (lang) => ["en", "de", "es", "fr", "it", "pl", "cs", "uk", "zh", "ja", "nb", "sv", "fi"].includes(lang),
    MODEL_DESCRIPTIONS: {},
    sessionStorage,
    document: { activeElement: null, createElement: () => new Element() },
    location: { hostname: "daikin.local", reload() {} },
    $: (id) => elements[id] || null,
    esc: (value) => String(value ?? ""),
    t: (key, ...args) => {
      const text = {
        "ota.pct": `${args[0]}%`,
        "ota.snapshot_title": "Firmware-Update",
        "ota.snapshot_label": "Datenstand",
        "ota.snapshot_value": "Zwischengespeichert",
        "ota.snapshot_help": "Letzter empfangener Stand; Einstellungen gesperrt.",
        "card.proto_title": "Protokoll",
        "card.fw_title": "Firmware",
        "card.channel": "Update-Kanal",
        "chan.dev": "Entwicklung",
        "chan.release": "Release",
        "dyn.card": "Heizkurven-Diagnose",
      };
      return text[key] ?? key;
    },
    setHtml: (id, html) => { elements[id].innerHTML = html; },
    // descriptions.js is not among the fragments this harness loads, but every settings card that
    // states a source's configuration renders through it. Stubbed here like esc/t so a card gaining
    // one explanation note does not fail as a missing global.
    descNoteHtml: (lead, text) => `<div class="vdesc-p"><span class="vdesc-n">${lead}</span> ${text}</div>`,
    hasHist: () => false,
    setLangFromStatus: () => { languageHydrations += 1; },
    // Real live-data/SVG invalidation is covered by test_ui_ota_snapshot_render.mjs.
    invalidateLiveReadings: () => {},
    renderOtaDashboardStatus: () => { dashboardStatusPaints += 1; },
    j: async () => ({ state: "updating", generation: 7, progress: 78, current: "1.4.72-dev.333", channel: "dev" }),
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const source = readHistoryLifecycle() + imageLeaseSource + readAppFragments(["dashboard.js", "settings.js"]);
  const sandbox = vm.createContext(context);
  vm.runInContext(
    `${source}\nthis.__api = { resumeOta, renderSettings, otaCacheRestore };`,
    sandbox,
    { filename: "main/www/app.sources" },
  );
  context.renderApp = () => sandbox.__api.renderSettings();

  sandbox.__api.resumeOta();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(S.otaCached, true, "the matching same-tab frame must be marked as a snapshot");
  assert.equal(S.status.version, "1.4.72-dev.333", "the complete status frame is restored");
  assert.equal(S._values[0].value, "Heating", "X10A values survive the reload");
  assert.equal(S._modbus[0].value, "31.0", "HomeHub values survive the reload independently");
  assert.equal(languageHydrations, 1, "the restored device language is applied before rendering");
  assert.equal(elements.connTile.hidden, false, "known connections remain visible");
  assert.match(elements.settingsCards.innerHTML, /Firmware-Update/, "Settings labels the snapshot prominently");
  assert.match(elements.settingsCards.innerHTML, />ESP32</, "the complete board card remains visible");
  assert.match(elements.settingsCards.innerHTML, /Protokoll/, "the complete protocol card remains visible");
  assert.doesNotMatch(elements.settingsCards.innerHTML, /<div class="section-label">Dynamische/,
    "a restored OFF snapshot must keep the experimental card hidden");
  assert.equal(connAction.disabled, true, "connection writes are locked during OTA");
  assert.equal(settingsAction.disabled, true, "Settings writes are locked during OTA");
  assert.equal(explanationToggle.disabled, false,
    "read-only information tongues remain interactive while OTA locks competing writes");
  assert.equal(S.otaView.text, "78%", "progress resumes over the restored content");
  assert.equal(dashboardStatusPaints, 1, "the dashboard explicitly labels the restored OTA state");

  // A poll can rebuild the Settings controls while OTA owns the screen. A previously editable
  // control may now be disabled by its own renderer (for example during a register catalog read).
  const rebuilt = new Element("settings-action");
  rebuilt.disabled = true;
  elements.settingsCards.controls = [rebuilt, busyControl, explanationToggle];
  sandbox.syncOtaSettingsLock();
  S.otaInstalling = S.otaBusy = S.otaCached = false;
  sandbox.syncOtaSettingsLock();
  assert.equal(connAction.disabled, false, "release restores the editable connection action");
  assert.equal(busyControl.disabled, true, "release preserves an existing feature lock");
  assert.equal(rebuilt.disabled, true, "release respects the state of a replacement control");
  assert.equal(explanationToggle.disabled, false);

  const freshStatus = { version: "fresh-live-frame" };
  S.status = freshStatus;
  assert.equal(await sandbox.__api.otaCacheRestore({ current: "1.4.72-dev.333" }), false,
    "a normal status response that wins the startup race must never be replaced by cache");
  assert.equal(S.status, freshStatus, "the freshly fetched frame remains authoritative");
  S.status = null;
  assert.equal(await sandbox.__api.otaCacheRestore({ current: "another-version" }), false,
    "a snapshot from another running version must be rejected");
  assert.equal(storage.has(cacheKey), false, "a rejected snapshot is removed");
}

function elementsFor(...ids) {
  return Object.fromEntries(ids.map((id) => [id, new Element(id)]));
}

// A local manifest check owns the controls from the click until its up-to-date result, even if a
// dashboard poll has not rendered Settings between those events.
{
  const tile = new Element("connTile"), editor = new Element("wifi");
  tile.controls = [editor];
  let accept;
  const context = vm.createContext({
    S: { status: {}, stage: "settings" }, document: { activeElement: null },
    $: id => id === "connTile" ? tile : null, t: key => key, renderHeaderMeta() {},
    fetch: () => new Promise(resolve => { accept = resolve; }),
  });
  vm.runInContext(readAppFragments(["settings.js"]) + `
    otaInline = otaInlineClear = () => {};
    otaPoll = async () => ({ available: "v1", available_sha256: "hash", available_channel: "release" });
  `, context);
  const check = context.checkFirmwareUpdate();
  assert.equal(editor.disabled, true, "the check must lock immediately, before the manifest reply");
  accept({ ok: true, json: async () => ({ ok: true, generation: 1 }) });
  await check;
  assert.equal(editor.disabled, false, "an up-to-date result releases the lock before the next render");
}

// Cancelling an offered update from Settings must release the lock synchronously before returning
// focus so real browsers accept focus on the trigger or fallback control, while confirming Install
// keeps Settings locked and moves focus onto an enabled control outside the locked cards.
{
  function makeFocusHarness({ statusAvailable = true } = {}) {
    const doc = {
      activeElement: null,
      createElement: () => new Element(),
    };
    const makeControl = (id, { connected = true } = {}) => {
      const el = new Element(id);
      el.isConnected = connected;
      el.focus = () => {
        if (!el.disabled && !el.hidden) doc.activeElement = el;
      };
      return el;
    };
    const map = elementsFor(
      "connTile", "settingsCards", "otaModal", "otaModalTitle", "otaVersionLine",
      "otaChannel", "otaHelp", "otaInstall", "otaChanges", "otaNoChanges",
    );
    const trigger = makeControl("fwTrigger");
    const e32Chan = makeControl("e32Chan");
    const btnBack = makeControl("btnBack");
    map.e32Chan = e32Chan;
    map.btnBack = btnBack;
    map.settingsCards.controls = [trigger, e32Chan];
    map.otaModal.hidden = true;
    const S = {
      status: {},
      stage: "settings",
      transportUnavailable: statusAvailable ? null : "status",
      busy: false, otaBusy: false, otaInstalling: false, otaCached: false,
    };
    let postCall = null;
    const context = vm.createContext({
      S,
      ROUTED_MODALS: [],
      document: doc,
      $: id => map[id] || null,
      t: key => key,
      renderHeaderMeta() {},
      openOverlay: id => { map[id].hidden = false; },
      closeOverlay: id => { map[id].hidden = true; },
      fetch: async () => ({ ok: true, json: async () => ({ ok: true, generation: 1 }) }),
      post: async () => { postCall = true; throw new Error("stop install"); },
      setTimeout: () => 1,
      clearTimeout() {},
      URLSearchParams,
    });
    vm.runInContext(readAppFragments(["settings.js"]) + `
      otaInline = otaInlineClear = otaAlert = paintOtaAlert = renderApp = otaCacheClear = () => {};
      otaPoll = async () => ({
        current: "v1", available: "v2", available_sha256: "hash", available_channel: "release",
        update_available: true,
      });
      loadOtaChangelog = async () => ({ replaced: false, text: "Fix" });
    `, context);
    return { context, S, doc, trigger, e32Chan, btnBack, map, getPostCalled: () => !!postCall };
  }

  // 1. Live initiator in Settings receives focus on cancel.
  {
    const { context, S, doc, trigger, e32Chan, map } = makeFocusHarness();
    const check = context.checkFirmwareUpdate(trigger, "settings");
    for (let i = 0; i < 10 && map.otaModal.hidden; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(map.otaModal.hidden, false);
    assert.equal(trigger.disabled, true);
    assert.equal(e32Chan.disabled, true);
    context.settleOtaDecision(false);
    assert.equal(trigger.disabled, false, "cancel must unlock Settings before focusing return target");
    assert.equal(e32Chan.disabled, false);
    assert.equal(doc.activeElement, trigger, "real browser focus rules must land on the live initiator");
    await check;
    assert.deepEqual([S.busy, S.otaBusy], [false, false]);
  }

  // 2. Replaced initiator falls back to enabled #e32Chan.
  {
    const { context, doc, trigger, e32Chan, map } = makeFocusHarness();
    const check = context.checkFirmwareUpdate(trigger, "settings");
    for (let i = 0; i < 10 && map.otaModal.hidden; i++) await new Promise(resolve => setImmediate(resolve));
    trigger.isConnected = false;
    context.settleOtaDecision(false);
    assert.equal(e32Chan.disabled, false);
    assert.equal(doc.activeElement, e32Chan, "a replaced initiator must fall back to enabled #e32Chan");
    await check;
  }

  // 3. When status is unavailable, Settings stay locked on cancel and focus lands on #btnBack.
  {
    const { context, S, doc, trigger, e32Chan, btnBack, map } = makeFocusHarness();
    const check = context.checkFirmwareUpdate(trigger, "settings");
    for (let i = 0; i < 10 && map.otaModal.hidden; i++) await new Promise(resolve => setImmediate(resolve));
    S.transportUnavailable = "status";
    context.settleOtaDecision(false);
    assert.equal(trigger.disabled, true);
    assert.equal(e32Chan.disabled, true);
    assert.equal(doc.activeElement, btnBack, "locked Settings must fall back to enabled #btnBack");
    await check;
  }

  // 4. Confirming install keeps Settings locked and moves focus to #btnBack instead of a disabled control.
  {
    const { context, doc, trigger, e32Chan, btnBack, map, getPostCalled } = makeFocusHarness();
    const check = context.checkFirmwareUpdate(trigger, "settings");
    for (let i = 0; i < 10 && map.otaModal.hidden; i++) await new Promise(resolve => setImmediate(resolve));
    context.settleOtaDecision(true);
    assert.equal(trigger.disabled, true, "confirming install must keep Settings controls locked");
    assert.equal(e32Chan.disabled, true);
    assert.equal(doc.activeElement, btnBack, "confirming install from Settings must move focus to #btnBack");
    await check;
    assert.equal(getPostCalled(), true);
  }
}

// A refresh first learns only the compact OTA status. The production resumeOta() must render a
// truthful shell immediately, keep the progress as state, and leave its watch pending rather than
// requiring /status to succeed before anything appears.
{
  const elements = elementsFor(
    "hdrIp", "verLink", "settingsVer", "connTile", "settingsCards", "otaStat", "otaStatSet",
    "settingsDot", "btnSettings", "statusSnapshot",
  );
  const S = {
    status: null, busy: false, otaBusy: false, otaInstalling: false, otaShown: false, otaView: null,
    otaAvail: null, settingsHydrated: false, clickHold: false, scrub: null,
    hist: new Map(), histBusy: new Set(), histPin: new Map(),
  };
  let dashboardStatusPaints = 0;
  const context = {
    S,
    LANG: "de",
    uiLangSupported: (lang) => ["en", "de", "es", "fr", "it", "pl", "cs", "uk", "zh", "ja", "nb", "sv", "fi"].includes(lang),
    MODEL_DESCRIPTIONS: {},
    document: {
      activeElement: null,
      createElement: () => new Element(),
    },
    location: { hostname: "daikin.local", reload() {} },
    $: (id) => elements[id] || null,
    esc: (value) => String(value ?? ""),
    t: (key, ...args) => {
      const text = {
        "ota.pct": `${args[0]}%`,
        "ota.active_title": "Firmware-Update",
        "card.fw_title": "Firmware",
        "card.proto_title": "Protokoll",
        "card.channel": "Update-Kanal",
        "chan.dev": "Entwicklung",
        "chan.release": "Release",
      };
      return text[key] ?? key;
    },
    setHtml: (id, html) => { elements[id].innerHTML = html; },
    // descriptions.js is not among the fragments this harness loads, but every settings card that
    // states a source's configuration renders through it. Stubbed here like esc/t so a card gaining
    // one explanation note does not fail as a missing global.
    descNoteHtml: (lead, text) => `<div class="vdesc-p"><span class="vdesc-n">${lead}</span> ${text}</div>`,
    hasHist: () => false,
    renderOtaDashboardStatus: () => { dashboardStatusPaints += 1; },
    j: async () => ({ state: "updating", generation: 7, progress: 48, current: "1.4.72-dev.333", channel: "dev" }),
    // Keep otaWatch at its first delay. An unresolved Promise without a real timer does not keep the
    // Node process alive, while the assertions can inspect the adopted in-flight state.
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const source = readHistoryLifecycle() + imageLeaseSource + readAppFragments(["dashboard.js", "settings.js"]);
  const sandbox = vm.createContext(context);
  vm.runInContext(
    `${source}\nthis.__api = { resumeOta, renderSettings };`,
    sandbox,
    { filename: "main/www/app.sources" },
  );

  sandbox.__api.resumeOta();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(S.otaInstalling, true, "the adopted device-side install must own the reachability state");
  assert.equal(S.otaShown, true, "the resumed progress remains available to repaint");
  assert.equal(S.otaView.text, "48%", "the resumed percentage must survive as renderable state");
  assert.equal(elements.hdrIp.textContent, "daikin.local", "the OTA shell restores the reached host identity");
  assert.equal(elements.verLink.textContent, "v1.4.72-dev.333", "the compact status restores the running version");
  assert.equal(elements.connTile.hidden, true, "unknown connection state is omitted rather than guessed");
  assert.match(elements.settingsCards.innerHTML, /Firmware/, "Settings must show a real Firmware card");
  assert.match(elements.settingsCards.innerHTML, /v1\.4\.72-dev\.333/, "the OTA-only card uses the reported version");
  assert.match(elements.settingsCards.innerHTML, /Entwicklung/, "the OTA-only card uses the reported channel");
  assert.equal(dashboardStatusPaints, 1, "the dashboard must paint the known OTA state immediately");

  // Entering Settings calls renderSettings even if /status has not answered during the install.
  const recoveryCard = elements.settingsCards.innerHTML;
  sandbox.__api.renderSettings();
  assert.equal(elements.settingsCards.innerHTML, recoveryCard, "opening Settings retains the OTA-only card");
  assert.equal(elements.connTile.hidden, true, "the OTA shell still has no connection evidence");
  assert.equal(S.settingsHydrated, false, "compact OTA status cannot hydrate full Settings");
  S.transportUnavailable = "status";
  sandbox.__api.renderSettings();
  assert.equal(elements.statusSnapshot.hidden, false);
  assert.equal(elements.statusSnapshot.textContent, "sys.nodata",
    "without a full frame, Settings report missing data without a snapshot or unreachable claim");

  // If /status later fits before the reboot, it must replace the recovery card ONCE despite
  // otaShown, and then repaint the retained percentage into the newly-created progress slot.
  S.status = {
    version: "1.4.72-dev.333",
    uptime_s: 123,
    hp: { connected: true, proto: "I", rx: 1, tx: 2 },
    pins_avail: [1, 2],
    board: { preset_name: "Test board", led_gpio: -1, btn_gpio: -1 },
    sys: {},
    ota: { channel: "dev" },
    ui: { lang: "de" },
    wifi: { connected: true, ssid: "test-wifi", std: "Wi-Fi" },
    mqtt: { configured: false },
    syslog: { configured: false },
    ntp: { synced: true, server: "pool.ntp.org" },
  };
  S.transportUnavailable = null;
  sandbox.__api.renderSettings();

  assert.equal(S.settingsHydrated, true, "the first status-backed Settings render must complete");
  assert.equal(elements.connTile.hidden, false, "known connection state returns with full status");
  assert.match(elements.settingsCards.innerHTML, />ESP32</, "the complete board cards replace the OTA shell");
  assert.match(elements.settingsCards.innerHTML, /Protokoll/, "the complete protocol card is restored");
  assert.equal(elements.otaStatSet.children.at(-1)?.textContent, "48%",
    "hydrating the complete cards must repaint the retained OTA percentage");
  const hydrated = elements.settingsCards.innerHTML;
  const dashboardProgress = elements.otaStat.children.at(-1);
  const settingsProgress = elements.otaStatSet.children.at(-1);
  sandbox.__api.renderSettings();
  assert.equal(elements.otaStat.children.at(-1), dashboardProgress);
  assert.equal(elements.otaStatSet.children.at(-1), settingsProgress,
    "unchanged progress preserves its live-region child on both screens");
  S.transportUnavailable = "status";
  S.descOpen = new Set();
  S.status = { ...S.status, diagnostics: { enabled: true } };
  elements.otaStatSet = new Element("otaStatSet");
  sandbox.__api.renderSettings();
  assert.notEqual(elements.settingsCards.innerHTML, hydrated,
    "Settings content can be reconciled during OTA without replacing its progress evidence");
  assert.equal(elements.otaStatSet.children.at(-1)?.textContent, "48%");
  assert.equal(elements.otaStat.children.at(-1), dashboardProgress,
    "remounting the Settings slot cannot replace the header progress");
}

// A failing /status during an adopted install must not overwrite that stronger, successful
// /ota/status evidence with the red generic unreachable state.
{
  const elements = elementsFor("svMode", "svStatus", "svDot");
  const context = {
    $: (id) => elements[id],
    setTxt: (id, value) => { elements[id].textContent = String(value); },
    t: (key, ...args) => key === "ota.active_sub" ? `Installation läuft · ${args[0]}` : key,
  };
  const source = readAppFragments(["app_state.js"]);
  const sandbox = vm.createContext(context);
  vm.runInContext(
    `${source}\nthis.__api = { S, markUnreachable };`,
    sandbox,
    { filename: "main/www/js/app_state.js" },
  );

  sandbox.__api.S.otaInstalling = true;
  sandbox.__api.S.otaView = { text: "48%" };
  sandbox.__api.markUnreachable();
  assert.equal(elements.svMode.textContent, "ota.active_title");
  assert.equal(elements.svStatus.textContent, "Installation läuft · 48%");
  assert.equal(elements.svStatus.attributes.class, "sc-status idle",
    "an expected OTA resource window must not use the error presentation");

  sandbox.__api.S.otaInstalling = false;
  sandbox.__api.S.otaBusy = true;
  sandbox.__api.S.otaView = { text: "ota.checking" };
  sandbox.__api.markUnreachable();
  assert.equal(elements.svStatus.attributes.class, "sc-status idle",
    "the deliberately refused status snapshot during manifest TLS must not look unreachable");

  sandbox.__api.S.otaBusy = false;
  sandbox.__api.markUnreachable();
  assert.equal(elements.svMode.textContent, "sys.unreachable");
  assert.equal(elements.svStatus.attributes.class, "sc-status err",
    "ordinary failures keep the existing unreachable behavior");
}

console.log("OTA refresh: same-tab snapshot, recovery fallback, Settings hydration, and reachability passed");
