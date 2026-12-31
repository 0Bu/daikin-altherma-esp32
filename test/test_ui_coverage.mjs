// V8 block and function coverage gate for critical dashboard, header, and MCP copy logic.
// Uses node:inspector/promises Profiler precise coverage (zero external dependencies) across the
// assembled main/www/app.sources bundle and main/www/mcp_dashboard.js under strict DOM shims.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { Session } from "node:inspector/promises";
import { fileURLToPath } from "node:url";
import { readAppSource } from "../tools/ui/read_app_source.mjs";
import { parseJavaScript, SourceMapper } from "../tools/ui/js_ast.mjs";
import { createStrictDocument } from "../tools/ui/strict_dom.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_URL = "daikin-cov://main/www/app.sources";
const MCP_URL = "daikin-cov://main/www/mcp_dashboard.js";

function collectTopFunctionStarts(src, virtualFile) {
  const mapper = SourceMapper.fromTextMap([{ file: virtualFile, content: src, baseLine: 1 }]);
  const ast = parseJavaScript(src, mapper);
  const starts = [];
  for (const stmt of ast.body) {
    if (stmt.type === "FunctionDeclaration" && stmt.id?.name) {
      starts.push({ name: stmt.id.name, start: stmt.start });
    }
  }
  starts.sort((a, b) => a.start - b.start);
  const byName = new Map();
  for (let i = 0; i < starts.length; i++) {
    byName.set(starts[i].name, {
      name: starts[i].name,
      start: starts[i].start,
      limit: i + 1 < starts.length ? starts[i + 1].start : src.length,
    });
  }
  return byName;
}

function measureFunctionCoverage(scriptCov, astByName, fnName, sourceText) {
  const spec = astByName.get(fnName);
  assert.ok(spec, `missing AST declaration for ${fnName}`);
  const outer = scriptCov.functions.find((fn) =>
    fn.functionName === fnName &&
    fn.ranges[0]?.startOffset >= spec.start &&
    fn.ranges[0]?.endOffset <= spec.limit
  );
  assert.ok(outer && outer.ranges.length > 0, `V8 coverage missing ${fnName}`);
  const outerStart = outer.ranges[0].startOffset;
  const outerEnd = outer.ranges[0].endOffset;
  assert.ok(outer.ranges[0].count > 0, `${fnName} was never executed`);

  const nested = scriptCov.functions.filter((fn) =>
    fn.ranges[0] &&
    fn.ranges[0].startOffset >= outerStart &&
    fn.ranges[0].endOffset <= outerEnd
  );
  const uncovered = [];
  let totalBytes = 0;
  let uncoveredBytes = 0;
  totalBytes += outerEnd - outerStart;
  for (const fn of nested) {
    for (const r of fn.ranges) {
      if (r.count === 0) {
        uncoveredBytes += r.endOffset - r.startOffset;
        uncovered.push({
          fn: fn.functionName || "(arrow)",
          start: r.startOffset,
          end: r.endOffset,
          snippet: sourceText.slice(r.startOffset, Math.min(r.endOffset, r.startOffset + 80)).replace(/\s+/g, " "),
        });
      }
    }
  }
  return { outerStart, outerEnd, totalBytes, uncoveredBytes, uncovered };
}

const session = new Session();
session.connect();
let coverageScripts = [];

try {
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });

  // 1. Assemble and execute main/www/app.sources across the comprehensive checkup/card/header matrix.
  const rawAppSource = readAppSource().replace(/\nboot\(\);\s*$/, "\n");
  const appAst = collectTopFunctionStarts(rawAppSource, "main/www/app.sources");
  const appErrors = [];
  const appDoc = createStrictDocument("main/www/index.html", {
    dynamicIds: ["e32Chan", "e32Lang", "e32Proto", "e32Rx", "e32Tx"],
  });
  const appCtx = vm.createContext({
    document: appDoc,
    window: {
      scrollTo() {}, open() {}, addEventListener() {}, removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
      getComputedStyle: () => ({ getPropertyValue: () => "" }),
      innerWidth: 1024, innerHeight: 800,
    },
    history: { state: null, pushState() {}, replaceState() {}, back() {}, forward() {} },
    location: { pathname: "/", search: "", hash: "", hostname: "daikin-cov.local", reload() {} },
    navigator: { language: "en-US" },
    localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }),
    URL, URLSearchParams, TextEncoder, TextDecoder, Blob, AbortController, Intl,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    console: {
      log() {}, warn() {},
      error: (...args) => { appErrors.push(args.map(String).join(" ")); },
    },
  });

  vm.runInContext(
    `${rawAppSource}
    this.__cov = {
      S, setStatus: (s) => { S.status = s; },
      setLang: (l) => { LANG = l; },
      applyStaticI18n, labelSchematicHits, wire,
      renderApp, renderCards, renderHeaderMeta,
    };`,
    appCtx,
    { filename: APP_URL },
  );
  const ui = appCtx.__cov;
  ui.applyStaticI18n();
  ui.labelSchematicHits();
  ui.wire();

  // Exercise renderHeaderMeta across every nullish and IP/version/otaAvail branch.
  ui.S.otaAvail = "";
  ui.S.otaInstalling = false;
  ui.S.imageLease = null;
  ui.setStatus(null);
  ui.renderHeaderMeta();
  ui.S.otaInstalling = true;
  ui.S.imageLease = { version: "9.9.9-lease" };
  ui.S.otaAvail = "9.9.10";
  ui.setStatus({ wifi: {}, net: {} });
  ui.renderHeaderMeta();
  ui.S.otaInstalling = false;
  ui.S.imageLease = null;
  ui.S.otaAvail = "";
  ui.setStatus({ wifi: { ip: "192.0.2.10" }, net: {} });
  ui.renderHeaderMeta();
  ui.setStatus({ wifi: { ip: "192.0.2.10" }, net: { ip: "192.0.2.99" }, version: "1.2.3" });
  ui.renderHeaderMeta();

  // Exercise renderCards across scrub/clickHold, card fallback re-render, empty dashboard, and inert chart slots.
  ui.S.scrub = "pin";
  ui.renderCards(true);
  ui.S.scrub = null;
  ui.S.clickHold = true;
  ui.renderCards(true);
  ui.S.clickHold = false;

  ui.S.dashboardCard = "model";
  ui.setStatus({
    version: "1.0.0",
    hp: { connected: true, rx: 44, tx: 43, proto: "I" },
    detect: { valid: true, model: "ERGA08EA" },
  });
  ui.S._values = [{ label: "Leaving water temperature before BUH", value: "35.0", unit: "°C" }];
  ui.renderApp();
  assert.deepEqual(appErrors, [], `unexpected console.error during renderApp: ${appErrors.join("; ")}`);

  // Fallback re-render (S.dashboardCard !== card): select a missing card so renderCards switches to the surviving first card.
  ui.S.dashboardCard = "missing-card";
  ui.renderCards(false);
  assert.equal(ui.S.dashboardCard, "model");

  // Empty dashboard fallback (selected === undefined) + null _values/_modbus.
  ui.S.status.hp = { connected: false };
  ui.S.status.detect = { valid: false };
  ui.S._values = null;
  ui.S._modbus = null;
  ui.renderCards(false);

  // Trigger slot.inert = false on renderCards() equal-card branch via inert chart attribute on selected card.
  ui.S.status.hp = { connected: true, rx: 44, tx: 43, proto: "I" };
  ui.S.status.detect = { valid: true, model: "ERGA08EA" };
  ui.S._values = [{ label: "Leaving water temperature before BUH", value: "35.0", unit: "°C" }];
  ui.S.dashboardCard = "model";
  ui.renderCards(false);
  const modelCard = appDoc.getElementById("valueGroups").querySelector('[data-dashboard-card="model"]');
  if (modelCard) {
    const inertSlot = appDoc.createElement("div");
    inertSlot.setAttribute("data-chart", "1");
    inertSlot.setAttribute("inert", "");
    modelCard.appendChild(inertSlot);
    ui.renderCards(false);
  }

  // 2. Execute main/www/mcp_dashboard.js across secure + insecure legacyCopy(true/false) paths.
  const mcpJs = fs.readFileSync(path.join(ROOT, "main/www/mcp_dashboard.js"), "utf8");
  const mcpAst = collectTopFunctionStarts(mcpJs, "main/www/mcp_dashboard.js");
  for (const execResult of [true, false]) {
    const mcpDoc = createStrictDocument("main/www/mcp_dashboard.html");
    const timers = [];
    mcpDoc.execCommand = () => execResult;
    const mcpCtx = vm.createContext({
      document: mcpDoc,
      location: { origin: "http://daikin-cov.local", pathname: "/mcp" },
      navigator: {},
      isSecureContext: false,
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      clearTimeout() {},
    });
    mcpCtx.window = mcpCtx;
    vm.runInContext(`${mcpJs}\nthis.__legacyCopy = legacyCopy;`, mcpCtx, { filename: MCP_URL });
    const btn = mcpDoc.querySelector('[data-copy="endpoint-url"]');
    await btn.fire("click");
    for (const fn of timers.splice(0)) fn();
    if (execResult) {
      assert.doesNotThrow(() => mcpCtx.__legacyCopy("ok"));
    } else {
      assert.throws(() => mcpCtx.__legacyCopy("fail"), /Copy command was rejected/);
    }
  }

  const taken = await session.post("Profiler.takePreciseCoverage");
  coverageScripts = taken.result || [];
  await session.post("Profiler.stopPreciseCoverage");

  const appCov = coverageScripts.find((s) => s.url === APP_URL);
  const mcpCov = coverageScripts.find((s) => s.url === MCP_URL);
  assert.ok(appCov, "missing V8 ScriptCoverage for app.sources");
  assert.ok(mcpCov, "missing V8 ScriptCoverage for mcp_dashboard.js");

  const targets = [
    ["renderCards", appCov, appAst, rawAppSource],
    ["renderHeaderMeta", appCov, appAst, rawAppSource],
    ["legacyCopy", mcpCov, mcpAst, mcpJs],
  ];

  const failures = [];
  for (const [name, cov, ast, src] of targets) {
    const res = measureFunctionCoverage(cov, ast, name, src);
    if (res.uncovered.length > 0) failures.push({ name, uncovered: res.uncovered });
  }
  assert.deepEqual(failures, [],
    `expected 100% V8 block/function coverage across all targets: ${JSON.stringify(failures, null, 2)}`);

  console.log(`UI V8 coverage passed: ${targets.length}/${targets.length} critical functions 100% block/function covered`);
} finally {
  session.disconnect();
}
