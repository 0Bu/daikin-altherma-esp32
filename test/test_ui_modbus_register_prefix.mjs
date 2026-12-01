import assert from "node:assert/strict";
import vm from "node:vm";
import { readAppFragments, readHtmlRenderer, readUiLocale } from "../tools/ui/read_app_source.mjs";

const appStateSource = readAppFragments(["app_state.js"]);
const pickValueSource = appStateSource.match(/function pickValue\(re\) \{[\s\S]*?\n\}/)[0];

function createUi(lang) {
  const source = readAppFragments(["i18n.js"]) +
    (lang === "en" ? "" : readUiLocale(lang)) +
    readAppFragments(["dashboard.js", "history.js", "descriptions.js", "schematic.js"]) +
    pickValueSource + readHtmlRenderer();
  const nodes = new Map();
  const element = (id) => {
    if (!nodes.has(id)) {
      nodes.set(id, {
        innerHTML: "", textContent: "", hidden: false,
        classList: { toggle() {} }, removeAttribute() {}, setAttribute() {},
        append() {}, before() {}, after() {},
      });
    }
    return nodes.get(id);
  };
  const context = {
    document: { getElementById: element, querySelectorAll: () => [] },
    $: element,
    fetch: () => { throw new Error("unexpected fetch in register-prefix test"); },
    localStorage: { getItem: () => lang, setItem: () => {} },
    navigator: { language: lang },
    S: {
      status: {
        hp: { connected: true },
        modbus: { enabled: true, connected: true },
        history: { rows: [], modbus_rows: [], env3_rows: [] },
      },
      _values: [],
      _modbus: [],
      descOpen: new Set(),
      hist: new Map(),
      histPin: new Map(),
    },
  };
  vm.createContext(context);
  vm.runInContext(
    source + "\nthis.__ui = { modbusOnlyGroupHtml, vDescRow, renderInspect, INSPECT, state: S };",
    context,
    { filename: "main/www/app.sources" },
  );
  return { ...context.__ui, element };
}

for (const lang of ["de", "en", "fr"]) {
  const ui = createUi(lang);
  ui.state._modbus = [
    { off: 1, space: "holding", label: "Leaving water Main Heating setpoint", value: 35, unit: "°C" },
    { off: 53, space: "holding", label: "Weather dependent mode Main", value: 1, unit: "", enum: "weather_dependent_mode" },
    { off: 53, space: "input", label: "Space heating/cooling normal operation", value: 1, unit: "", binary: true },
    { off: 40, space: "input", label: "Leaving water temperature PHE", value: 34.2, unit: "°C", concept: "lwt_phe" },
    { off: 65, space: "input", label: "Demand response mode", value: 2, unit: "", enum: "altherma4_demand_response", profile: "altherma4" },
    { off: 58, space: "holding", label: "Imposed power limit", value: 4.5, unit: "kW", profile: "altherma4" },
    { off: 12, space: "discrete", label: "Quiet mode active", value: 1, unit: "", binary: true, profile: "altherma4" },
    { off: 13, space: "discrete", label: "Holiday active", value: 0, unit: "", binary: true, profile: "altherma4" },
  ];

  const card = ui.modbusOnlyGroupHtml(true);
  assert.ok(card.includes('<div class="vdesc-p"><span class="vdesc-n">Holding 1:</span> '),
    `${lang}: holding register must start description with Holding 1:`);
  assert.ok(card.includes('<div class="vdesc-p"><span class="vdesc-n">Holding 53:</span> '),
    `${lang}: holding 53 must start description with Holding 53:`);
  assert.ok(card.includes('<div class="vdesc-p"><span class="vdesc-n">Input 53:</span> '),
    `${lang}: input 53 must start description with Input 53:`);
  assert.ok(card.includes('<div class="vdesc-p"><span class="vdesc-n">Input 40:</span> '),
    `${lang}: input register must start description with Input 40:`);
  assert.ok(card.includes('<div class="vdesc-p"><span class="vdesc-n">Input 65:</span> '),
    `${lang}: Altherma 4 input register must start description with Input 65:`);
  assert.ok(card.includes('<div class="vdesc-p"><span class="vdesc-n">Holding 58:</span> '),
    `${lang}: Altherma 4 holding register must start description with Holding 58:`);
  assert.ok(card.includes('<div class="vdesc-p"><span class="vdesc-n">Discrete 12:</span> '),
    `${lang}: Altherma 4 discrete input must start description with Discrete 12:`);
  assert.ok(card.includes('<div class="vdesc-p"><span class="vdesc-n">Discrete 13:</span> '),
    `${lang}: Altherma 4 discrete input must start description with Discrete 13:`);
}

// Fault code rows in the MODBUS card preserve both the prefix and fault-code detail rendering.
{
  const ui = createUi("de");
  ui.state._modbus = [
    { off: 22, space: "input", label: "Unit abnormality code", value: "" },
  ];
  const emptyFault = ui.modbusOnlyGroupHtml(true);
  assert.ok(emptyFault.includes('<div class="vdesc-p"><span class="vdesc-n">Input 22:</span> '),
    "empty fault code row must include Input 22: prefix");
  assert.ok(!emptyFault.includes('class="vdesc-p fault-code-current"'),
    "empty fault code row must not render fault code badge");

  ui.state._modbus = [
    { off: 22, space: "input", label: "Unit abnormality code", value: "U8" },
  ];
  const activeFault = ui.modbusOnlyGroupHtml(true);
  assert.ok(activeFault.includes('<div class="vdesc-p"><span class="vdesc-n">Input 22:</span> '),
    "active fault code row must introduce description with Input 22: prefix");
  assert.ok(activeFault.includes('<div class="vdesc-p fault-code-current"><code>U8</code>'),
    "active fault code row must render spaced fault-code-current block after prefix intro");
}

// Fail-closed: missing or invalid space/offset omits the prefix rather than fabricating one.
{
  const ui = createUi("en");
  ui.state._modbus = [
    { off: 1, label: "Leaving water Main Heating setpoint", value: 35, unit: "°C" },
    { off: 0, space: "holding", label: "Leaving water Main Cooling setpoint", value: 18, unit: "°C" },
    { off: 58, space: "coil", label: "General power limit", value: 4.5, unit: "kW" },
  ];
  const html = ui.modbusOnlyGroupHtml(true);
  assert.ok(!html.includes("Holding ") && !html.includes("Input "),
    "missing or invalid space/offset must fail closed without a register prefix");
}

// Scope boundary: X10A rows (paired or Modbus fallback) and schematic inspector must NOT get the prefix.
{
  const ui = createUi("de");
  const x10aFlow = { label: "Flow sensor", value: "12.3", unit: "L/min", reg: 0x61, concept: "flow" };
  const mbFlow = { off: 49, space: "input", label: "Flow rate", value: 12.1, unit: "L/min", concept: "flow" };
  ui.state._values = [x10aFlow];
  ui.state._modbus = [mbFlow];

  for (const connected of [true, false]) {
    ui.state.status.hp.connected = connected;
    const rowHtml = ui.vDescRow(x10aFlow, false);
    assert.ok(!rowHtml.includes("Input 49:") && !rowHtml.includes("Holding "),
      `vDescRow (hp.connected=${connected}) must not receive MODBUS-card register prefix`);
  }

  ui.state.status.hp.connected = false;
  ui.state.live = { flow: 12.1, wp: null, ouHeldOver: false };
  ui.state.insp = "flow";
  ui.renderInspect();
  const inspHtml = ui.element("inspBody").innerHTML;
  assert.ok(!inspHtml.includes("Input 49:") && !inspHtml.includes("Holding "),
    "schematic inspector fallback must not receive MODBUS-card register prefix");
}
