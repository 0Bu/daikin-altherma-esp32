// THE ABSENCE MATRIX — what the UI says when a third-party system is unconfigured, deleted, or
// simply not answering. Every optional source this firmware reads (the MQTT broker, the HomeHub, the
// ENV III accessory, the MQTT circulation witness and the X10A bus itself) can be absent
// independently of the others, and safe mode removes all of them at once. That
// is a state space no single-feature test walks, and it is the one where this UI has been wrong.
//
// It exists because every other gate was green while the copy lied. The firmware built, the values
// were physically true, the drawing was right, the schematic audit passed, and:
//
//   • the circulation row answered a cleared broker with "waiting for a message", forever, with no
//     colour or accurate explanation;
//   • an unconfigured circulation witness was still offered a 24-hour chart, so its tongue said "no
//     readings yet" under a row that said "not configured" — an absent feature reported as an empty
//     buffer, which is exactly what logic/history.hpp's rule refuses.
//
// None of those is visible in a value, a converter, a payload schema or a pixel. They are visible in
// one place only: the CROSS PRODUCT of which sources exist. So that product is what this file walks.
//
// The rules below are derived from each scenario's declared `absent`/`present` sets rather than
// written out per scenario, so adding a scenario adds its assertions with it.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readAppSource } from "../tools/ui/read_app_source.mjs";
import { createStrictDocument } from "../tools/ui/strict_dom.mjs";

const strictDoc = createStrictDocument("main/www/index.html");
const consoleErrors = [];

const context = vm.createContext({
  document: strictDoc,
  fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }),
  navigator: { language: "de-DE" },
  localStorage: { getItem: () => null, setItem() {} },
  window: {
    scrollTo() {}, open() {}, addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    innerWidth: 900, innerHeight: 800,
  },
  history: { state: null, pushState() {}, replaceState() {}, back() {}, forward() {} },
  location: { pathname: "/", search: "", hash: "", hostname: "daikin-absence.local", reload() {} },
  URL, URLSearchParams, Blob, AbortController,
  console: {
    log: () => {},
    warn: () => {},
    error: (...args) => { consoleErrors.push(args.map(String).join(" ")); },
  },
  setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
  requestAnimationFrame: () => 1, cancelAnimationFrame() {},
});

vm.runInContext(`${readAppSource().replace(/\nboot\(\);\s*$/, "\n")}
  applyStaticI18n();
  labelSchematicHits();
  wire();
  this.__ui = { S, t, esp32CardHtml,
                connLinks, liveData,
                renderApp, renderCards, renderInspect, histHtml, INSPECT, el: $ };`, context,
  { filename: "main/www/app.sources" });
const ui = context.__ui;

// ── Fixtures ───────────────────────────────────────────────────────────────────────────────────
// A device with EVERYTHING configured and healthy. Each scenario removes one or more sources from
// it, in the exact shape http_status.cpp emits for that removal.
const HEALTHY = () => ({
  version: "1.0.0-dev.400", uptime_s: 90000, app_elf_sha256: "abc",
  pins_avail: [1, 2, 5, 6, 7, 8],
  board: { led_gpio: 35, led_type: 1, led_inverted: false, btn_gpio: 41, btn_active_low: true,
    user_set: true, preset_id: "m5stack_atoms3_lite", preset_name: "M5Stack AtomS3 Lite",
    vendor: "M5Stack", pins_local: [1, 2, 5, 6], presets: [] },
  env3: { type: "env_iii", supported: true, enabled: true, sda: 2, scl: 1, connected: true,
    fresh: true, age_s: 3, temperature_c: 21.4, humidity_pct: 48.2, pressure_hpa: 1004.1,
    error: "", samples: 120, errors: 0, pins_avail: [1, 2], presets: [] },
  wifi: { ssid: "ExampleNet", ip: "192.0.2.170", rssi: -55, connected: true, bssid: "02:00:00:00:00:01",
    mac: "02:00:00:00:01:70", std: "Wi-Fi 4", rolled_back: false },
  mqtt: { configured: true, connected: true, tls: false, has_creds: false, broker: "192.0.2.27:1883",
          base: "daikin-altherma-esp32", base_custom: false },
  syslog: { configured: true, resolved: true, reachable: true, host: "192.0.2.5", port: 514 },
  hp: { proto: "I", rx: 1, tx: 2, connected: true, last_ok_s: 0, registers: 12, values: 99,
    crc_err: 0, timeout_err: 0 },
  profile: { id: "altherma3_r_erga" },
  modbus: { enabled: true, connected: true, discovering: false, host: "192.0.2.30", port: 502,
    unit_id: 1, rx: 100, fails: 0, values: 20, task_stack_min_free_bytes: 900,
    plant_gate_known: true, plant_gate_active: true, heating_mode_known: true,
    heating_mode_active: true },
  history: { dt: 300,
    rows: [{ id: "dhw_tank", label: "DHW tank temp. (R5T)" },
           { id: "free_heap", label: "Free heap" },
           { id: "max_alloc", label: "Largest free block" }],
    modbus_rows: [{ id: "dhw_tank", label: "Domestic Hot Water temperature" }],
    env3_rows: [{ id: "env3_temperature", label: "Outdoor temperature" }] },
  sys: { free_heap: 120000, min_free_heap: 90000, max_alloc: 60000, reset_reason: "power_on",
    safe_mode: false },
  ntp: { server: "pool.ntp.org", synced: true, time: "2026-08-07T10:00:00Z" },
  ota: { channel: "dev" }, ui: { lang: "auto" }, last_crash: null,
  detect: { proto: "I", rx: 1, tx: 2, valid: true, capacity_kw: 6.0, capacity_kw_iu: 8.0,
    ou_eeprom: "x", candidates: ["altherma3_r_erga"], families: ["Altherma 3"], ambiguous: false,
    model: { name: "n", family: "f", marketing: "m" } },
});

// Each removal, written ONCE, in the shape the firmware actually emits. Scenarios compose them, so a
// change to how a source reports its absence is made in one place and reaches every combination.
const REMOVE = {
  mqtt(s) {
    // base/base_custom come from the CONFIG, not from the broker link, so http_status.cpp still
    // emits them with no broker — an installation keeps its identity while MQTT is switched off.
    s.mqtt = { configured: false, connected: false, tls: false, has_creds: false, broker: "",
               base: "daikin-altherma-esp32", base_custom: false };
    return s;
  },
  homehub(s) {
    s.modbus = { enabled: false, connected: false, discovering: false, host: "", port: 502,
      // null, not 0: with no HomeHub there is no task, so its stack was never sampled — the
      // firmware cannot emit a number here, and a fixture that says 0 describes a payload no
      // device produces (main/stack_watch.hpp).
      unit_id: 1, rx: 0, fails: 0, values: 0, task_stack_min_free_bytes: null,
      plant_gate_known: false, plant_gate_active: false, heating_mode_known: false,
      heating_mode_active: false };
    s.history.modbus_rows = [];
    return s;
  },
  homehubTaskStopped(s) {
    // A configured HomeHub whose task did not start on a normal boot (e.g. OOM mutex/task
    // allocation in hp_modbus.cpp or before mb_task spins up): host is saved while enabled is false.
    s.modbus = { ...s.modbus, enabled: false, connected: false, rx: 0, fails: 0, values: 0,
      task_stack_min_free_bytes: null, plant_gate_known: false, plant_gate_active: false,
      heating_mode_known: false, heating_mode_active: false };
    s.history.modbus_rows = [];
    return s;
  },
  env3(s) {
    s.env3 = { ...s.env3, supported: false, enabled: false, connected: false, fresh: false,
      age_s: null, temperature_c: null, humidity_pct: null, pressure_hpa: null,
      error: "unsupported_board", samples: 0, presets: [] };
    s.history.env3_rows = [];
    return s;
  },
  x10a(s) {
    s.hp = { ...s.hp, connected: false, last_ok_s: -1, registers: 0, values: 0 };
    s.profile = { id: "auto" };
    s.detect = { ...s.detect, valid: false, capacity_kw: null, capacity_kw_iu: null, ou_eeprom: "",
      candidates: [], families: [], ambiguous: false, model: null };
    // Only the BOARD's own trends survive an unresolved profile — history_record_board() owns them
    // and the poll task calls it before it decides whether to detect or to sweep.
    s.history.rows = s.history.rows.filter((r) => r.id === "free_heap" || r.id === "max_alloc");
    return s;
  },
  // Two optional systems that own a Connections row rather than a card. They are here because
  // absence is the question, not importance: an empty syslog host is the disabled state, and an NTP
  // server that has never answered is why /history omits `t0` and the UI reads out an AGE instead of
  // a wall-clock time. Neither is exercised by the three cards above, which is exactly why the
  // Connections rows are a renderer in their own right below.
  syslog(s) {
    s.syslog = { configured: false, resolved: false, reachable: false, host: "", port: 514 };
    return s;
  },
  ntp(s) {
    s.ntp = { ...s.ntp, synced: false, time: null };
    return s;
  },
  safeMode(s) {
    // safe_mode_cause is part of the shape http_status.cpp emits: this scenario is the CRASH-LOOP
    // route (reset_reason task_wdt), so the recovery banner must give configuration advice. The
    // heap route reaches the same sys.safe_mode with cause "heap" and opposite advice (legacy-407).
    s.sys = { ...s.sys, safe_mode: true, safe_mode_cause: "crash_loop", reset_reason: "task_wdt" };
    s.hp = { ...s.hp, connected: false, last_ok_s: -1, values: 0 };
    s.detect = { ...s.detect, valid: false, capacity_kw: null, capacity_kw_iu: null, ou_eeprom: "",
      candidates: [], families: [], ambiguous: false, model: null };
    // mb_start() is never called, so the stack's own `enabled` flag is false even though an address
    // IS saved — the one place /status reports a task fact where its siblings report a config fact.
    s.modbus = { ...s.modbus, enabled: false, connected: false, plant_gate_known: false,
      plant_gate_active: false };
    s.env3 = { ...s.env3, connected: false, fresh: false, temperature_c: null, humidity_pct: null,
      pressure_hpa: null, error: "not_started", samples: 0 };
    REMOVE.mqtt(s);
    s.history = { dt: 300, rows: [], modbus_rows: [], env3_rows: [] };
    return s;
  },
};

// `absent` drives the derived rules below. A scenario declares what is GONE; everything else is
// present and healthy, so a rule about "a configured source" needs no per-scenario bookkeeping.
const SCENARIOS = [
  { name: "everything configured", remove: [] },
  { name: "no MQTT broker", remove: ["mqtt"] },

  { name: "no HomeHub", remove: ["homehub"] },
  { name: "configured HomeHub with task stopped", remove: ["homehubTaskStopped"] },
  { name: "no ENV III", remove: ["env3"] },
  { name: "X10A bus silent", remove: ["x10a"] },

  { name: "X10A silent and no HomeHub (no plant source at all)", remove: ["x10a", "homehub"] },
  { name: "every optional source removed", remove: ["mqtt", "homehub", "env3", "x10a"] },
  { name: "no syslog collector", remove: ["syslog"] },
  { name: "clock never synced", remove: ["ntp"] },
  { name: "no syslog and no clock", remove: ["syslog", "ntp"] },
  { name: "safe mode with everything configured", remove: ["safeMode"] },
];

function build(remove) {
  return remove.reduce((s, key) => REMOVE[key](s), JSON.parse(JSON.stringify(HEALTHY())));
}

// ── The rules ──────────────────────────────────────────────────────────────────────────────────
const RENDERERS = {
  // The Connections rows are the only surface some optional systems have (syslog, NTP, and the
  // HomeHub's address), so a matrix that only walked the cards could not see them at all. Rendered
  // to a string here so the same artefact/setup-copy rules apply to them unchanged.
  connLinks: () => JSON.stringify(ui.connLinks()),
  esp32CardHtml: () => ui.esp32CardHtml(),
};

const SETUP_COPY = [];

let checks = 0;
for (const scenario of SCENARIOS) {
  const status = build(scenario.remove);
  ui.S.status = status;
  ui.S._values = [];
  ui.S._modbus = [];
  ui.S.hist = new Map();
  ui.S.histBusy = new Set();
  ui.S.histPin = new Map();
  ui.S.descOpen = new Set();

  const rendered = {};
  for (const [name, run] of Object.entries(RENDERERS)) {
    // RULE 1 — no absence may throw. A card that crashes takes the whole Settings screen with it,
    // and an absent block reads as `undefined` all the way down unless every access is optional.
    assert.doesNotThrow(() => { rendered[name] = run(); },
      `${scenario.name}: ${name}() threw`);
    // RULE 2 — nor may it leak a JS artefact into the page. "undefined °C" is the shape an absent
    // /status block takes when one `?.` is missing, and it renders as a reading.
    assert.doesNotMatch(rendered[name], /undefined|NaN|\[object Object\]/,
      `${scenario.name}: ${name}() rendered a JavaScript artefact`);
    checks++;
  }
  // liveData() is the schematic's snapshot rather than markup; it must survive the same states.
  assert.doesNotThrow(() => ui.liveData(), `${scenario.name}: liveData() threw`);

  // The arbitrary register reader requires a live X10A transport. Hiding only its form would leave
  // an empty disclosure that promises an action the poll task cannot execute; the complete row is
  // therefore present exactly while /status.hp.connected is true.
  if (status.hp.connected) {
    assert.match(rendered.esp32CardHtml, /protocol-diagnosis-detail/,
      `${scenario.name}: a live X10A link must expose protocol diagnosis`);
  } else {
    assert.doesNotMatch(rendered.esp32CardHtml, /protocol-diagnosis-detail|Protokolldiagnose|Protocol diagnostics/,
      `${scenario.name}: protocol diagnosis must disappear with the X10A link`);
  }
  checks++;

  // RULE 3b — a pill whose SOURCE depends on which systems exist must never describe one that does
  // not. The Smart-Grid request is the only pill with two possible instruments (the HomeHub register
  // and the X10A SG-Ready contacts), so it is the only one that can name the wrong one — and it did:
  // the explainer said "read back from the HomeHub" on every plant, including those that have never
  // had a gateway. Asserted over BOTH languages, because a sentence corrected in one is half fixed.
  {
    const d = ui.liveData();
    const e = ui.INSPECT.sgrequest;
    const copy = [e.t(d), e.what(d), e.now(d)].flatMap((o) => [o.en, o.de]).join(" ");
    if (scenario.remove.includes("homehub")) {
      assert.doesNotMatch(copy, /HomeHub|Modbus/,
        `${scenario.name}: the Smart-Grid pill named a gateway this plant does not have`);
    } else {
      assert.doesNotMatch(copy, /X10A|SG-Ready/,
        `${scenario.name}: the Smart-Grid pill credited the contacts while the gateway answers`);
    }
    checks++;
  }

  // RULE 3 — never tell someone to configure what they have configured.
  for (const copy of SETUP_COPY) {
    if (!copy.falseWhen(status)) continue;
    assert.ok(!rendered[copy.card].includes(copy.text()), `${scenario.name}: ${copy.why}`);
    checks++;
  }

  // RULE 5 — an unoffered trend renders NOTHING. The device decides which series exist; a browser
  // that draws a chart the firmware is not buffering is showing an empty buffer as a feature.
  const offered = new Set([
    ...status.history.rows.map((r) => r.id),
    ...status.history.modbus_rows.map((r) => r.id),
    ...status.history.env3_rows.map((r) => r.id),
  ]);
  for (const id of ["free_heap", "max_alloc", "dhw_tank", "env3_temperature", "room_temp"]) {
    if (offered.has(id)) continue;
    assert.equal(ui.histHtml(id, "", id), "",
      `${scenario.name}: the UI offered a "${id}" chart the device is not buffering`);
    checks++;
  }
  // RULE 6 — a CONFIGURED endpoint must never be reported as "disabled" because its task is not
  // running. /status.modbus.enabled is the one optional-source flag that reports the TASK rather than
  // the config (mb_start() is skipped in safe mode), so the Connections row has to key its off-state
  // on the saved HOST. Keying it on `enabled` would tell a safe-mode board its HomeHub is not set up
  // — §2.5's failure, on the one source that can still reach it.
  if (status.modbus.host && !status.modbus.enabled) {
    const row = ui.connLinks().find((l) => l.edit === "homehub");
    assert.ok(row, `${scenario.name}: the HomeHub row must exist whenever /status.modbus does`);
    assert.notEqual(row.state, ui.t("conn.disabled"),
      `${scenario.name}: a saved HomeHub address must not read as disabled while its task is stopped`);
    assert.ok(row.value.includes(status.modbus.host),
      `${scenario.name}: the HomeHub row must keep showing the configured address`);
    if (status.sys.safe_mode) {
      assert.equal(row.state, ui.t("recovery.title"),
        `${scenario.name}: safe mode must explain that the configured HomeHub is paused in recovery`);
      assert.equal(row.cls, "dim",
        `${scenario.name}: a paused HomeHub row in recovery must use the dim tone`);
    }
    checks++;
  }

  // Full unstubbed bundle render: verify renderApp() + renderCards() succeed cleanly with strict DOM.
  assert.doesNotThrow(() => {
    ui.renderApp();
    ui.renderCards(false);
  }, `${scenario.name}: full renderApp/renderCards threw under strict DOM`);
  for (const hostId of ["valueGroups", "settingsCards", "connTile"]) {
    assert.doesNotMatch(strictDoc.getElementById(hostId).innerHTML, /undefined|NaN|\[object Object\]/,
      `${scenario.name}: #${hostId} rendered a JavaScript artefact during full renderApp`);
  }
  checks++;
}
assert.deepEqual(consoleErrors, [],
  `UI absence full-bundle renders must emit no console errors: ${consoleErrors.join("; ")}`);

// The board's own memory trends are the case that must survive EVERY plant absence: they describe
// the ESP32, not the heat pump. Assert it here as a property of the matrix rather than of one
// scenario, because the regression was precisely that they rode on the heat pump's poll cycle.
const busSilent = build(["x10a", "homehub", "mqtt", "env3"]);
for (const id of ["free_heap", "max_alloc"]) {
  assert.ok(busSilent.history.rows.some((r) => r.id === id),
    `a board memory trend must survive every absent plant source ("${id}" was dropped)`);
}

// ── The TRANSPORT's own presence/absence ───────────────────────────────────────────────────────
// The optional wire (net.cpp) is not a plant SOURCE, so it has no REMOVE entry — but it has the
// same failure shape the scenarios above exist for: a state where the honest thing to render is
// nothing at all, and three where rendering the wrong one misleads. On a board with no controller
// the row must be ABSENT, not an empty or "unavailable" row — the modbus/env3 rule applied to a
// transport. And "no cable" must never be worded as the same thing as "cable, but no address":
// they call for opposite actions (plug something in, versus fix DHCP or the VLAN).
const WIRED = [
  { name: "no controller",        eth: { supported: true, present: false }, row: false },
  { name: "controller, no cable", eth: { supported: true, present: true, link: false, lease: false },
    cls: "err",  key: "conn.eth_no_cable" },
  { name: "cable, no lease",      eth: { supported: true, present: true, link: true, lease: false },
    cls: "warn", key: "conn.eth_no_lease" },
  { name: "up",                   eth: { supported: true, present: true, link: true, lease: true,
    speed_mbps: 100, full_duplex: true }, cls: "ok", value: "100 Mbit/s" },
];
for (const c of WIRED) {
  ui.S.status = { ...HEALTHY(), net: { kind: c.eth.lease ? "eth" : "wifi", ip: "", eth: c.eth } };
  const rows = ui.connLinks().filter((r) => r.label === "Ethernet");
  if (c.row === false) {
    assert.equal(rows.length, 0,
      "a board with no Ethernet controller must render NO Ethernet row, not an empty one");
    checks++;
    continue;
  }
  assert.equal(rows.length, 1, `${c.name}: exactly one Ethernet row`);
  assert.equal(rows[0].cls, c.cls, `${c.name}: tone must distinguish this state`);
  if (c.key) {
    assert.equal(rows[0].value, ui.t(c.key), `${c.name}: must use its own translated wording`);
    assert.notEqual(ui.t(c.key), ui.t("conn.offline"),
      `${c.name}: must not be worded as the generic offline state`);
  }
  if (c.value) assert.ok(rows[0].value.includes(c.value), `${c.name}: must state the negotiated link`);
  checks++;
}
assert.notEqual(ui.t("conn.eth_no_cable"), ui.t("conn.eth_no_lease"),
  "no cable and no address are different problems and must read differently");

// Standalone observed Modbus compressor start counter across presence/absence states and X10A isolation.
{
  const base = HEALTHY();
  base.history.rows = [{ id: "comp_rps", label: "INV frequency (rps)" }];
  base.history.modbus_rows = [{ id: "compressor_state", label: "Compressor running" }];
  ui.S.hist = new Map([
    ["comp_rps", { at: Date.now(), gen: 1, dt: 300, unit: "rps", b0: 10, held: [], v: [0, 200, 300] }],
    ["modbus:compressor_state", { at: Date.now(), gen: 1, dt: 300, unit: "", b0: 10, held: [], v: [10, 0, 10] }],
  ]);

  // Continuous observed
  ui.S.status = {
    ...base,
    modbus: {
      ...base.modbus,
      comp_starts: {
        observed: true, continuity_ok: true, session: 2, last_24h: 4,
        gaps_session: 0, gaps_24h: 0, observed_s_24h: 14400, cadence_s: 15,
      },
    },
  };
  const mbContinuous = ui.histHtml("compressor_state", "", "Compressor running", "modbus");
  assert.match(mbContinuous, /vhist-mb-starts/);
  assert.match(mbContinuous, /2 session · 4 \(24 h\)/);
  assert.match(mbContinuous, /4 h observed · 0 gaps · 15 s poll/);
  assert.doesNotMatch(mbContinuous, /continuity paused/);

  // Observed with paused continuity / gap
  ui.S.status.modbus.comp_starts = {
    observed: true, continuity_ok: false, session: 1, last_24h: 3,
    gaps_session: 1, gaps_24h: 2, observed_s_24h: 7200, cadence_s: 15,
  };
  const mbPaused = ui.histHtml("compressor_state", "", "Compressor running", "modbus");
  assert.match(mbPaused, /2 h observed · 2 gaps · 15 s poll/);
  assert.match(mbPaused, /continuity paused/);

  // Waiting (observed: false)
  ui.S.status.modbus.comp_starts = {
    observed: false, continuity_ok: false, session: 0, last_24h: 0,
    gaps_session: 0, gaps_24h: 0, observed_s_24h: 0, cadence_s: 15,
  };
  const mbWaiting = ui.histHtml("compressor_state", "", "Compressor running", "modbus");
  assert.match(mbWaiting, /vhist-mb-starts/);
  assert.match(mbWaiting, /Waiting for continuous Input 31 readings/);

  // X10A comp_rps isolation (never shows Modbus starts inside the X10A chart itself)
  const x10aComp = ui.histHtml("comp_rps", "rps", "Compressor");
  assert.match(x10aComp, /data-hist="comp_rps"/);
  assert.doesNotMatch(x10aComp, /vhist-mb-starts/);

  // Compressor schematic inspector shows a compact single-line 24h lower-bound Modbus starts row
  // directly beneath the Modbus Compressor running row when X10A is online, keeps the same compact
  // row without duplication in Modbus-only fallback, hides it while unobserved, and hides it when
  // Modbus is disabled.
  ui.S.status = {
    ...base,
    modbus: {
      ...base.modbus,
      comp_starts: {
        observed: true, continuity_ok: true, session: 5, last_24h: 3,
        gaps_session: 1, gaps_24h: 1, observed_s_24h: 10800, cadence_s: 5,
      },
    },
  };
  ui.S._values = [{ label: "INV frequency (rps)", value: "12", unit: "rps", reg: 0x30, off: 0 }];
  ui.S._modbus = [{ off: 31, space: "input", history: "compressor_state", label: "Compressor running", value: "1", binary: true }];
  ui.S.live = ui.liveData();
  ui.S.insp = "comp";
  ui.S.inspSig = "";
  ui.S.inspHistSig = "";
  ui.renderInspect("open");
  const compRowsHtml = ui.el("inspRows").innerHTML;
  const mbRowIdx = compRowsHtml.indexOf("inspect-row mb-row");
  const startsIdx = compRowsHtml.indexOf("vhist-mb-starts-compact");
  assert.ok(mbRowIdx >= 0 && startsIdx > mbRowIdx && /Verdichter aktiv|Compressor running/.test(compRowsHtml),
    "Compressor inspector places compact Modbus starts directly under Compressor running [Modbus]");
  assert.match(compRowsHtml, /Compressor starts \(24 h\) <span class="mb-tag">modbus<\/span>/);
  assert.match(compRowsHtml, /≥ 3/);
  assert.doesNotMatch(compRowsHtml, /session|observed|gap|poll|unit total|continuity paused/);

  // Signature stays stable when only hidden detail fields change while observed + last_24h hold.
  const sigBeforeTick = ui.S.inspSig;
  ui.S.status = {
    ...ui.S.status,
    modbus: {
      ...ui.S.status.modbus,
      comp_starts: {
        ...ui.S.status.modbus.comp_starts,
        session: 6, gaps_24h: 2, observed_s_24h: 14400, continuity_ok: false,
      },
    },
  };
  ui.renderInspect("refresh");
  assert.equal(ui.S.inspSig, sigBeforeTick,
    "Compressor inspector signature ignores hidden detail-field ticks");
  assert.match(ui.el("inspRows").innerHTML, /≥ 3/);
  assert.doesNotMatch(ui.el("inspRows").innerHTML, /continuity paused/);

  // Unobserved comp_starts stays hidden in Compressor inspector (X10A active)
  ui.S.status = {
    ...ui.S.status,
    modbus: {
      ...ui.S.status.modbus,
      comp_starts: {
        observed: false, continuity_ok: false, session: 0, last_24h: 0,
        gaps_session: 0, gaps_24h: 0, observed_s_24h: 0, cadence_s: 5,
      },
    },
  };
  ui.renderInspect("refresh");
  assert.doesNotMatch(ui.el("inspRows").innerHTML, /vhist-mb-starts|Compressor starts \(24 h\)|Waiting for/,
    "unobserved comp_starts stays hidden in Compressor inspector");

  // Modbus-only fallback (X10A down): compressor_state chart owns the same compact row; inspRows must not duplicate it.
  ui.S.status = {
    ...base,
    hp: { ...base.hp, connected: false },
    modbus: {
      ...base.modbus,
      comp_starts: {
        observed: true, continuity_ok: true, session: 5, last_24h: 3,
        gaps_session: 1, gaps_24h: 1, observed_s_24h: 10800, cadence_s: 5,
      },
    },
  };
  ui.S._values = [];
  ui.S.live = ui.liveData();
  ui.S.inspSig = "";
  ui.S.inspHistSig = "";
  ui.renderInspect("open");
  assert.match(ui.el("inspHist").innerHTML, /vhist-mb-starts-compact/,
    "Modbus-only Compressor inspector renders compact comp_starts in compressor_state chart");
  assert.match(ui.el("inspHist").innerHTML, /Compressor starts \(24 h\) <span class="mb-tag">modbus<\/span>/);
  assert.match(ui.el("inspHist").innerHTML, /≥ 3/);
  assert.doesNotMatch(ui.el("inspHist").innerHTML, /session|observed|gap|poll|unit total|continuity paused/);
  assert.doesNotMatch(ui.el("inspRows").innerHTML, /vhist-mb-starts/,
    "Modbus-only Compressor inspector must not duplicate comp_starts in inspRows");

  // Unobserved comp_starts stays hidden in Modbus-only Compressor inspector too
  ui.S.status = {
    ...ui.S.status,
    modbus: {
      ...ui.S.status.modbus,
      comp_starts: {
        observed: false, continuity_ok: false, session: 0, last_24h: 0,
        gaps_session: 0, gaps_24h: 0, observed_s_24h: 0, cadence_s: 5,
      },
    },
  };
  ui.renderInspect("refresh");
  assert.doesNotMatch(ui.el("inspHist").innerHTML, /vhist-mb-starts|Compressor starts \(24 h\)|Waiting for/,
    "unobserved comp_starts stays hidden in Modbus-only Compressor inspector");

  // Disabled Modbus (comp_starts omitted) renders nothing in either chart or inspector rows
  const mbDisabled = REMOVE.homehub(JSON.parse(JSON.stringify(base)));
  ui.S.status = mbDisabled;
  ui.S._values = [{ label: "INV frequency (rps)", value: "12", unit: "rps", reg: 0x30, off: 0 }];
  ui.S._modbus = [];
  ui.S.live = ui.liveData();
  ui.S.inspSig = "";
  ui.S.inspHistSig = "";
  ui.renderInspect("open");
  assert.doesNotMatch(ui.el("inspRows").innerHTML, /vhist-mb-starts/,
    "disabled Modbus must not show comp_starts in Compressor inspector");
  assert.equal(ui.histHtml("compressor_state", "", "Compressor running", "modbus"), "",
    "disabled Modbus must render nothing for compressor_state");
  checks += 18;
}

console.log(`UI absence matrix: ${SCENARIOS.length} source combinations, ${checks} rules held`);

// Exported so a local visual review can drive the REAL assembled UI from the same fixtures, rather
// than hand-copying a /status shape into a throwaway mock — a second copy of the payload would be a
// review of the copy. Importing this module runs the matrix, which is the intended side effect.
export { HEALTHY, REMOVE, SCENARIOS, build };
