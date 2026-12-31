// Bridge from real C++ http_stream_runtime WIRE JSON payloads into the assembled UI bundle.
// Renders every captured /status, /values, and /history wire frame through app.sources under a
// strict HTML-parsed DOM (tools/ui/strict_dom.mjs) and fails on any thrown error, console.error,
// or missing dashboard DOM output.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readAppSource } from "./read_app_source.mjs";
import { createStrictDocument } from "./strict_dom.mjs";

function decodeWires(wires) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const byName = new Map();
  for (const w of wires) {
    if (w.doc !== undefined) {
      byName.set(w.name, w.doc);
    } else if (w.type === "json") {
      byName.set(w.name, JSON.parse(decoder.decode(Buffer.from(w.hex, "hex"))));
    }
  }
  return byName;
}

export function renderWireSnapshots(wires) {
  const wireMap = wires instanceof Map ? wires : decodeWires(wires);
  const consoleErrors = [];
  const doc = createStrictDocument("main/www/index.html");

  const windowObj = {
    scrollTo() {},
    open() {},
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    innerWidth: 1024,
    innerHeight: 800,
  };
  const context = vm.createContext({
    document: doc,
    window: windowObj,
    history: { state: null, pushState() {}, replaceState() {}, back() {}, forward() {} },
    location: { pathname: "/", search: "", hash: "", hostname: "daikin-wire.local", reload() {} },
    navigator: { language: "en-US" },
    localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }),
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Blob,
    AbortController,
    Intl,
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    console: {
      log: () => {},
      warn: () => {},
      error: (...args) => { consoleErrors.push(args.map(String).join(" ")); },
    },
  });

  const appSource = readAppSource().replace(/\nboot\(\);\s*$/, "\n");
  vm.runInContext(
    `${appSource}
    this.__bridge = {
      S, t, wire, applyStaticI18n, labelSchematicHits, syncHistSources,
      renderApp, renderCards, renderInspect, histHtml, histCacheKey,
    };`,
    context,
    { filename: "main/www/app.sources" },
  );
  const ui = context.__bridge;
  ui.applyStaticI18n();
  ui.labelSchematicHits();
  ui.wire();

  const baseStatus = wireMap.get("/status");
  const baseValues = wireMap.get("/values");
  const modbusValues = wireMap.get("modbus-values");
  const lwtHistory = wireMap.get("/history?row=leaving_water");
  const env3History = wireMap.get("retained-env3-history");
  const hhRoomHistory = wireMap.get("retained-homehub-room-history");

  assert.ok(baseStatus && baseValues && modbusValues && lwtHistory,
    "WIRE bridge requires /status, /values, modbus-values, and /history?row=leaving_water");

  const scenarios = [
    { name: "baseline", status: baseStatus, values: baseValues, insp: "lwt", expand: [] },
    {
      name: "retired-status-plain",
      status: wireMap.get("retired-status-plain"),
      values: modbusValues,
      insp: "env3",
      expand: [],
    },
    {
      name: "config-unreadable-plain",
      status: wireMap.get("config-unreadable-plain"),
      values: baseValues,
      insp: null,
      expand: [],
    },
    {
      name: "framed-status-redacted",
      status: wireMap.get("framed-status-redacted")?.result,
      values: wireMap.get("framed-values")?.result,
      insp: null,
      expand: [],
    },
  ];

  let renderedBrowserCount = 0;
  for (const sc of scenarios) {
    assert.ok(sc.status, `missing WIRE status for scenario ${sc.name}`);
    assert.ok(sc.values, `missing WIRE values for scenario ${sc.name}`);

    ui.S.status = JSON.parse(JSON.stringify(sc.status));
    ui.S._values = JSON.parse(JSON.stringify(sc.values.values || []));
    ui.S._modbus = JSON.parse(JSON.stringify(sc.values.modbus || []));
    ui.S.descOpen.clear();
    for (const key of sc.expand) ui.S.descOpen.add(key);
    ui.S.insp = sc.insp;
    ui.S.inspSig = null;
    ui.S.inspHistSig = null;
    ui.S.hist.clear();
    ui.syncHistSources();
    ui.S.hist.set(ui.histCacheKey("leaving_water", "x10a"), JSON.parse(JSON.stringify(lwtHistory)));
    if (env3History) ui.S.hist.set(ui.histCacheKey("env3_temperature", "env3"), JSON.parse(JSON.stringify(env3History)));
    if (hhRoomHistory) ui.S.hist.set(ui.histCacheKey("room_temp", "modbus"), JSON.parse(JSON.stringify(hhRoomHistory)));

    ui.renderApp();
    ui.renderCards(false);
    ui.renderInspect();
    const lwtHistHtml = ui.histHtml("leaving_water", "°C", "Leaving water");
    assert.ok(lwtHistHtml.includes("vhist"), `${sc.name}: histHtml must render leaving_water wire trend`);

    const expectsBrowser =
      (ui.S._values.length > 0 && sc.status.hp?.connected === true) ||
      (ui.S._modbus.length > 0 && sc.status.modbus?.enabled === true && sc.status.modbus?.connected === true);
    if (expectsBrowser) {
      renderedBrowserCount++;
      assert.equal(doc.getElementById("cardBrowser").hidden, false,
        `${sc.name}: #cardBrowser must be visible when /values are active`);
      assert.ok(doc.getElementById("valueGroups").innerHTML.length > 0,
        `${sc.name}: #valueGroups must be populated when /values are active`);
    }
  }

  assert.ok(renderedBrowserCount >= 1, `expected >= 1 WIRE scenario to render populated cards, saw ${renderedBrowserCount}`);
  assert.deepEqual(consoleErrors, [], `WIRE snapshot render emitted console.error: ${consoleErrors.join("; ")}`);
  return scenarios.length;
}
