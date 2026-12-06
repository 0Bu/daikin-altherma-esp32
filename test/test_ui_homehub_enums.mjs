// Execute the production HomeHub enum display boundary in a DOM-free VM. The EKRHH guide encodes
// modes, flags and numbers alike as Int16; public values must retain those raw numeric constants,
// while structural enum metadata keeps the visual UI readable and true flags remain 0/1 -> ON/OFF.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readAppFragments, readHtmlRenderer, readUiLocale } from "../tools/ui/read_app_source.mjs";

const appStateSource = readAppFragments(["app_state.js"]);
const schematicSource = readAppFragments(["schematic.js"]);

const pickValueSource = appStateSource.match(/function pickValue\(re\) \{[\s\S]*?\n\}/)[0];
const flowReportSource = "";

function renderer(lang, removeNativePrecedence = false) {
  let source = readAppFragments(["i18n.js"]) +
    (lang === "en" ? "" : readUiLocale(lang)) +
    readAppFragments(["history.js", "descriptions.js", "schematic.js"]) +
    pickValueSource + flowReportSource + readHtmlRenderer();
  if (removeNativePrecedence) {
    const anchor = "const preferSourceDesc = fb && desc?.sourceQualified;";
    assert.equal(source.split(anchor).length, 2, "unique production mutation anchor");
    source = source.replace(anchor, "const preferSourceDesc = false;");
  }
  const nodes = new Map();
  const element = (id) => {
    if (!nodes.has(id)) nodes.set(id, { innerHTML: "", textContent: "", hidden: false,
      classList: { toggle() {} }, removeAttribute() {}, setAttribute() {}, append() {}, before() {}, after() {} });
    return nodes.get(id);
  };
  const context = {
    document: { getElementById: element, querySelectorAll: () => [] },
    $: element,
    fetch: () => { throw new Error("unexpected fetch in enum test"); },
    localStorage: { getItem: () => lang, setItem: () => {} },
    navigator: { language: lang },
    S: { status: { hp: { connected: true }, modbus: { enabled: true, connected: true },
      history: { rows: [], modbus_rows: [], env3_rows: [] } },
      _values: [], _modbus: [], descOpen: new Set(), hist: new Map(), histPin: new Map() },
  };
  vm.createContext(context);
  vm.runInContext(source + "\nthis.__ui = { displayValue, displayUnit, displayReadingLabel, displayHomeHubLabel, descFor, mbNoteHtml, vDescRow, inspectSig, renderInspect, INSPECT, state: S, operationModeText, operationModeFromFlags, schematicOperationMode, labels: I18N[LANG]," +
    " sgModeText: (mode) => t(`sg.mode${mode}`)," +
    " sgBoostText: () => t(\"schem.sg_boost\") };", context,
    { filename: "main/www/app.sources" });
  return { ...context.__ui, element };
}

const en = renderer("en");
const de = renderer("de");

const modes = [
  ["operation_mode", 0, "Auto", "Auto"],
  ["operation_mode", 1, "Heating", "Heizen"],
  ["operation_mode", 2, "Cooling", "Kühlen"],
  ["current_operation_mode", 1, "Heating", "Heizen"],
  ["current_operation_mode", 2, "Cooling", "Kühlen"],
  ["unit_abnormality", 0, "No error", "Kein Fehler"],
  ["unit_abnormality", 1, "Fault", "Fehler"],
  ["unit_abnormality", 2, "Warning", "Warnung"],
  ["three_way_valve", 0, "Space heating", "Raumheizung"],
  ["three_way_valve", 1, "DHW", "Brauchwarmwasser"],
  ["weather_dependent_mode", 0, "Fixed", "Fest"],
  ["weather_dependent_mode", 1, "Weather dependent", "Witterungsgeführt"],
  ["weather_dependent_mode", 2, "Fixed + scheduled", "Fest + Zeitplan"],
  ["weather_dependent_mode", 3, "Weather dependent + scheduled", "Witterungsgeführt + Zeitplan"],
  ["smart_grid_mode", 0, "Free running", "Freier Betrieb"],
  ["smart_grid_mode", 1, "Forced off", "Zwangsabschaltung"],
  ["smart_grid_mode", 2, "Recommended on", "Empfehlung ein"],
  ["smart_grid_mode", 3, "Forced on", "Erzwungen ein"],
];

for (const [semantic, value, english, german] of modes) {
  const row = { value, enum: semantic };
  assert.equal(en.displayValue(row), english, `${semantic}=${value} English named state`);
  assert.equal(de.displayValue(row), german, `${semantic}=${value} German named state`);
}
const nativeModes = [
  ["altherma4_current_operation_mode", 0, "None", "Keine"],
  ["altherma4_current_operation_mode", 1, "Heating", "Heizen"],
  ["altherma4_current_operation_mode", 2, "Cooling", "Kühlen"],
  ["altherma4_demand_response", 0, "Free running", "Freier Betrieb"],
  ["altherma4_demand_response", 1, "Forced off", "Zwangsabschaltung"],
  ["altherma4_demand_response", 2, "Forced on", "Erzwungen ein"],
  ["altherma4_demand_response", 3, "Recommended on", "Empfehlung ein"],
  ["altherma4_demand_response", 4, "Reduced", "Reduziert"],
  ["altherma4_unit_operation_mode", 0, "Stop", "Stopp"],
  ["altherma4_unit_operation_mode", 1, "Tank heat-up", "Speicheraufheizung"],
  ["altherma4_unit_operation_mode", 2, "Space heating", "Raumheizung"],
  ["altherma4_unit_operation_mode", 3, "Space cooling", "Raumkühlung"],
  ["altherma4_unit_operation_mode", 4, "Actuator", "Stellantrieb"],
  ["altherma4_quiet_selection", 0, "OFF", "Aus"],
  ["altherma4_quiet_selection", 1, "Automatic", "Automatisch"],
  ["altherma4_quiet_selection", 2, "Manual", "Manuell"],
  ["altherma4_weather_dependent_mode", 0, "Fixed", "Fest"],
  ["altherma4_weather_dependent_mode", 1, "Weather dependent", "Witterungsgeführt"],
  ["altherma4_thermostat_request", 0, "None", "Keine"],
  ["altherma4_thermostat_request", 1, "Heating", "Heizen"],
  ["altherma4_thermostat_request", 2, "Cooling", "Kühlen"],
  ["altherma4_dhw_mode", 0, "Reheat", "Nachheizen"],
  ["altherma4_dhw_mode", 1, "Schedule + reheat", "Zeitplan + Nachheizen"],
  ["altherma4_dhw_mode", 2, "Scheduled", "Zeitplan"],
];
for (const [semantic, value, english, german] of nativeModes) {
  assert.equal(en.displayValue({value, enum: semantic}), english, `${semantic}=${value}`);
  assert.equal(de.displayValue({value, enum: semantic}), german, `${semantic}=${value} German`);
  assert.equal(en.displayValue({value: 7, enum: semantic}), "Unknown (7)");
}
for (const lang of ["en", "de", "es", "fr", "it", "pl", "cs", "uk", "zh", "ja", "nb", "sv", "fi"]) {
  const ui = renderer(lang);
  for (const [off, space, key] of [
    [9, "holding", "quiet_selection"], [12, "discrete", "quiet_active"],
    [13, "discrete", "holiday_active"], [54, "holding", "heating_offset"],
    [58, "holding", "imposed_power_limit"], [65, "input", "demand_response"],
    [66, "input", "bypass_valve"], [67, "input", "tank_valve"], [68, "input", "circ_pump_speed"],
    [68, "holding", "wd_heat_main"], [74, "holding", "rt_req_main"],
    [74, "input", "pre_phe_outdoor"], [75, "input", "lwt_tank_valve"],
    [76, "input", "dhw_upper"], [77, "input", "dhw_lower"],
    [79, "input", "water_pressure"], [79, "holding", "room_cool_add"],
    [80, "holding", "dhw_mode"], [80, "input", "main_target"],
    [83, "input", "unit_operation"], [1, "discrete", "shutoff_valve"],
    [26, "discrete", "limit_accept"],
  ]) {
    assert.equal(ui.displayHomeHubLabel({off, space, label: "obsolete label", profile: "altherma4"}),
      ui.labels[`a4.${key}`], `${lang}/${space}:${off}: native label uses its reviewed translation`);
  }
  for (const [off, holdingKey] of [
    [9, "quiet_selection"], [54, "heating_offset"], [55, "cooling_offset"], [58, "imposed_power_limit"],
  ]) {
    assert.notEqual(
      ui.displayHomeHubLabel({off, space: "input", label: "fallback label", profile: "altherma4"}),
      ui.labels[`a4.${holdingKey}`], `${lang}: input ${off} must not inherit holding ${off} native label`);
  }
  assert.equal(ui.displayHomeHubLabel({off: 2, space: "discrete", label: "obsolete", profile: "altherma4"}),
    ui.labels["a4.buh_relay"](1), `${lang}/discrete:2: BUH relay 1 label uses a4.buh_relay(1)`);
  assert.equal(ui.displayHomeHubLabel({off: 7, space: "discrete", label: "obsolete", profile: "altherma4"}),
    ui.labels["a4.buh_relay"](6), `${lang}/discrete:7: BUH relay 6 label uses a4.buh_relay(6)`);
  assert.notEqual(
    ui.displayHomeHubLabel({off: 12, space: "holding", label: "DHW reheat ON/OFF", profile: "altherma4"}),
    ui.labels["a4.quiet_active"], `${lang}: holding 12 must not inherit discrete 12 native label`);
  for (const [off, space, key] of [
    [9, "holding", "quiet_help"], [12, "discrete", "quiet_active_help"],
    [13, "discrete", "holiday_active_help"], [38, "input", "current_help"],
    [49, "input", "flow_help"], [54, "holding", "heating_offset_help"],
    [58, "holding", "limit_help"], [65, "input", "demand_help"],
    [68, "holding", "fc03_setting_help"], [68, "input", "pump_help"],
    [74, "holding", "fc03_setting_help"], [74, "input", "pre_phe_outdoor_help"],
    [79, "holding", "fc03_setting_help"], [79, "input", "pressure_help"],
    [80, "holding", "fc03_setting_help"], [83, "input", "operation_help"],
    [2, "discrete", "buh_relay_help"], [26, "discrete", "limit_accept_help"],
  ]) {
    assert.equal(ui.descFor("obsolete base label", {off, space, profile: "altherma4"}).what,
      ui.labels[`a4.${key}`], `${lang}/${space}:${off}: native explanation cannot inherit base semantics`);
  }
  for (const [semantic, value] of nativeModes)
    assert.doesNotMatch(ui.displayValue({value, enum: semantic}), /^(?:enum\.|a4\.)/);
  for (const [off, label, unit, concept, key] of [
    [49, "Flow rate", "L/min", "flow", "flow_help"],
    [79, "Water pressure", "bar", "water_pressure", "pressure_help"],
  ]) {
    const x = { label: off === 49 ? "Flow sensor" : "Water Pressure", value: "2.5", unit, concept };
    const native = { off, label, value: 2, unit, concept, profile: "altherma4" };
    const escaped = ui.labels[`a4.${key}`].replace(/[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const comparison = ui.mbNoteHtml(x, native);
    assert.ok(comparison.includes(escaped), `${lang}/${off}: paired reading exposes its native limit`);
    assert.ok(!comparison.includes('class="mb-delta"'),
      `${lang}/${off}: unverified scaling cannot assert a physical difference or agreement`);
    assert.ok(!ui.mbNoteHtml(x, {...native, profile: "homehub"}).includes(escaped),
      `${lang}/${off}: the independent base comparison keeps its established meaning`);
    ui.state._values = [x]; ui.state._modbus = [native]; ui.state.status.hp.connected = false;
    const fallback = ui.vDescRow(x);
    assert.ok(fallback.includes(escaped), `${lang}/${off}: native replacement exposes its own limit`);
    assert.ok(!fallback.includes('class="mb-delta"'), `${lang}/${off}: no stale-source difference`);
    ui.state.status.hp.connected = true;
    ui.state.live = { flow: 2.5, wp: 2.5, ouHeldOver: false };
    ui.state.insp = off === 49 ? "flow" : "wp";
    ui.state._modbus = [{...native, profile: "homehub"}];
    const baseSignature = ui.inspectSig(ui.INSPECT[ui.state.insp]);
    ui.state._modbus[0].profile = "altherma4";
    assert.notEqual(ui.inspectSig(ui.INSPECT[ui.state.insp]), baseSignature,
      `${lang}/${off}: source metadata alone must refresh an open inspector's meaning`);
    ui.state.status.hp.connected = false;
    ui.state.inspSig = "";
    ui.renderInspect();
    assert.ok(ui.element("inspBody").innerHTML.includes(escaped),
      `${lang}/${off}: actual replacement inspector retains its native interpretation limit`);
    ui.state._modbus[0].profile = "homehub";
    ui.renderInspect();
    assert.ok(!ui.element("inspBody").innerHTML.includes(escaped),
      `${lang}/${off}: the base inspector must not inherit native limits`);
  }
}
const precedenceMutation = renderer("es", true);
precedenceMutation.state._values = [{label: "Flow sensor", value: "2.5", concept: "flow"}];
precedenceMutation.state._modbus = [{label: "Flow rate", value: 2, unit: "L/min", off: 49,
  concept: "flow", profile: "altherma4"}];
precedenceMutation.state.status.hp.connected = false;
precedenceMutation.state.live = {flow: 2, wp: null, ouHeldOver: false};
precedenceMutation.state.insp = "flow";
precedenceMutation.renderInspect();
assert.ok(!precedenceMutation.element("inspBody").innerHTML.includes(
  precedenceMutation.labels["a4.flow_help"]),
"the production mutation reproduces the missing native warning in the localized inspector");
assert.equal(en.displayHomeHubLabel({off: 58, label: "Power consumption"}), "Power consumption",
  "the independent base profile keeps its actual power-consumption label");
for (const [off, label, key] of [[68, "Weather-dependent mode Heating Main", "pump_help"],
  [79, "Room thermostat control Cooling setpoint Add", "pressure_help"]]) {
  const note = en.mbNoteHtml({ label: "Temp", value: "20", unit: "°C" },
    { off, space: "holding", label, value: 1, unit: "", profile: "altherma4" });
  assert.ok(!note.includes(en.labels[`a4.${key}`]),
    `holding ${off}: mbNoteHtml/mbDeltaHtml must not attach input ${off} unverified scaling limit`);
}
for (const [off, label, key] of [[49, "Flow rate", "flow_help"],
  [68, "Circulation pump speed", "pump_help"], [79, "Water pressure", "pressure_help"]]) {
  for (const profile of [undefined, "homehub"])
    assert.notEqual(en.descFor(label, {off, profile}).what, en.labels[`a4.${key}`],
      `${off}/${profile}: native interpretation limits cannot replace another source's explanation`);
}
for (const [name, ui] of [["en", en], ["de", de]]) {
  const retainedX10a = { label: "Flow sensor", value: "2.5", unit: "l/min", reg: 0x61, concept: "flow" };
  const unverified49 = { off: 49, label: "Flow rate", value: "12.3", unit: "L/min", concept: "flow",
    flow_scale_unverified: true };
  assert.equal(ui.descFor("Flow rate", unverified49).what, ui.labels["mb.flow_scale_help"],
    `${name}: unverified non-altherma4 Input 49 gets mb.flow_scale_help`);

  ui.state._values = [retainedX10a];
  ui.state._modbus = [unverified49];
  for (const x10aUp of [false, true]) {
    ui.state.status.hp.connected = x10aUp;
    const html = ui.vDescRow(retainedX10a);
    assert.ok(html.includes(ui.labels["mb.flow_scale_help"]),
      `${name}/x10aUp=${x10aUp}: mb.flow_scale_help remains visible even when X10A flow row exists`);
    assert.ok(!html.includes("mb-delta"),
      `${name}/x10aUp=${x10aUp}: unverified Input 49 suppresses numeric delta against X10A`);
  }

  ui.state.status.hp.connected = true;
  ui.state._modbus = [{ off: 49, label: "Flow rate", value: "12.3", unit: "L/min", concept: "flow" }];
  assert.match(ui.vDescRow(retainedX10a), /mb-delta/,
    `${name}: verified EKRHH Input 49 restores numeric delta against X10A`);
  ui.state._values = [];
  ui.state._modbus = [];
}
assert.equal(en.displayValue({ value: "Recommended on" }), "Recommended on",
  "the derived X10A Smart-Grid row may still use its local canonical display text");

assert.deepEqual([0, 1, 2, 3].map(en.sgModeText),
  ["Free running", "Forced off", "Recommended on", "Forced on"]);
assert.deepEqual([0, 1, 2, 3].map(de.sgModeText),
  ["Freier Betrieb", "Zwangsabschaltung", "Empfehlung ein", "Erzwungen ein"]);
assert.equal(en.sgBoostText(), "BOOST", "English boost marker is compact and source-free");
assert.equal(de.sgBoostText(), "BOOST", "German boost marker is compact and source-free");

assert.equal(en.displayValue({ value: "1", binary: true }), "ON", "a real binary 1 remains ON");
assert.equal(en.displayValue({ value: "0", binary: true }), "OFF", "a real binary 0 remains OFF");
assert.equal(de.displayValue({ value: "1", binary: true }), "An", "a real binary 1 becomes German An");
assert.equal(de.displayValue({ value: "0", binary: true }), "Aus", "a real binary 0 becomes German Aus");
const selectorStates = [
  ["valve_dhw", "0", "Space heating", "Raumheizung"],
  ["valve_dhw", "1", "DHW", "Brauchwarmwasser"],
  // `valve_heat` is the legacy stable id for an optional shut-off-valve OUTPUT. It is not the
  // independently configured/current heating-cooling mode and therefore stays electrical ON/OFF.
  ["valve_heat", "0", "OFF", "Aus"],
  ["valve_heat", "1", "ON", "An"],
];
for (const [semantic, value, english, german] of selectorStates) {
  const row = { value, binary: true, binary_semantic: semantic };
  assert.equal(en.displayValue(row), english, `${semantic}=${value} English named state`);
  assert.equal(de.displayValue(row), german, `${semantic}=${value} German named state`);
}
const heatingMode = { value: 1, enum: "operation_mode" };
const idleValve = { value: "0", binary: true, binary_semantic: "valve_heat" };
assert.equal(de.displayValue(heatingMode), "Heizen",
  "the configured HomeHub mode remains Heating while space operation is idle");
assert.equal(de.displayValue(idleValve), "Aus",
  "the independent 2WV output remains Aus and must not invent Cooling");
assert.notEqual(de.displayValue(idleValve), "Kühlen");
assert.equal(de.displayValue({ value: "1", binary: true, binary_semantic: "smart_grid_contact_1" }),
  "An", "an individual Smart-Grid contact remains an electrical An/Aus fact");
assert.equal(en.displayValue({ value: "0", binary: true, binary_semantic: "unknown_future" }),
  "OFF", "an unknown semantic id fails back to the ordinary flag contract");
assert.equal(de.displayValue({ value: "1" }), "1", "an untyped numeric one is never guessed to be a switch");
assert.equal(en.displayValue({ value: 7, enum: "operation_mode" }), "Unknown (7)");
assert.equal(de.displayValue({ value: 7, enum: "operation_mode" }), "Unbekannt (7)");
assert.equal(en.displayValue({ value: 0, enum: "current_operation_mode" }), "Unknown (0)",
  "input 38 has no Auto value; zero must not be borrowed from holding register 3");
assert.equal(en.displayValue({ value: -1, enum: "unknown_future" }), "Unknown (-1)");
assert.equal(de.displayValue({ value: "17" }), "17", "ordinary numeric values remain numeric");

// Legacy X10A catalog rows put these units in the label while HomeHub carries a dedicated field.
// Both must cross the visual boundary as the same label/value shape, without guessing that every
// parenthetical suffix is a unit.
const legacyUnits = [
  ["Flow sensor (l/min)", "Flow sensor", "L/min"],
  ["O/U capacity (kW)", "O/U capacity", "kW"],
  ["INV primary current (A)", "INV primary current", "A"],
  ["INV frequency (rps)", "INV frequency", "rps"],
  ["Expansion valve 1 (pls)", "Expansion valve 1", "pls"],
  ["Fan 1 (step)", "Fan 1", "step"],
];
for (const [label, shown, unit] of legacyUnits) {
  const row = { label, unit: "" };
  assert.equal(en.displayReadingLabel(label), shown, `${label}: unit leaves the visual label`);
  assert.equal(en.displayUnit(row), unit, `${label}: unit moves beside the visual value`);
}
assert.equal(en.displayUnit({ label: "Flow sensor (l/min)", unit: "L/min" }), "L/min",
  "an explicit HomeHub-style unit wins without duplication");
assert.equal(en.displayUnit({ label: "Flow sensor", unit: "l/min" }), "L/min",
  "flow-unit spelling is canonical across both sources");
assert.equal(en.displayReadingLabel("Outdoor Air Temp (R1T)"), "Outdoor Air Temp (R1T)",
  "a sensor name in parentheses is not mistaken for a unit");
assert.equal(en.displayReadingLabel("High Pressure (sat. °C)"), "High Pressure (sat. °C)",
  "a semantic saturation-temperature qualifier stays in the label");

// The catalog deliberately carries a few same-named readings on different X10A pages. They are
// independent values (notably outdoor-controller and hydronic-controller fault channels), so the
// sparse structural marker from /values must make every visible label unique without renaming an
// ordinary row or trusting prose to identify its source.
const scopedLabels = [
  [{ label: "Error type", reg: 0x10, x10a_group: "outdoor_state" }, "Outdoor State Error type"],
  [{ label: "Error type", reg: 0x60, x10a_group: "hydronic" }, "Hydronic Error type"],
  [{ label: "Error Code", reg: 0x10, x10a_group: "outdoor_state" }, "Outdoor State Error Code"],
  [{ label: "Error Code", reg: 0x60, x10a_group: "hydronic" }, "Hydronic Error Code"],
  [{ label: "Mixed water temp.", reg: 0x65, x10a_group: "mixing" }, "Mixing Mixed water temp."],
  [{ label: "Thermostat ON/OFF", reg: 0x10, x10a_group: "outdoor_state" },
    "Outdoor State Thermostat"],
  [{ label: "Thermostat ON/OFF", reg: 0x60, x10a_group: "hydronic" },
    "Hydronic Thermostat"],
];
for (const [row, shown] of scopedLabels) {
  assert.equal(en.displayReadingLabel(row.label, row), shown, `${shown}: structural page scope shown`);
  assert.equal(de.displayReadingLabel(row.label, row), shown,
    `${shown}: stable technical X10A label remains language-independent`);
}
assert.equal(en.displayReadingLabel("Error Code", { label: "Error Code", reg: 0x10 }), "Error Code",
  "a row is never qualified merely by guessing from its label or register");

const operationModes = [
  ["Stop", "Stop", "Stopp"],
  ["Heating", "Heating", "Heizen"],
  ["Cooling", "Cooling", "Kühlen"],
  ["DHW", "Hot water", "Warmwasser"],
  ["Heating + DHW", "Heating + hot water", "Heizen + Warmwasser"],
  ["Cooling + DHW", "Cooling + hot water", "Kühlen + Warmwasser"],
];
for (const [raw, english, german] of operationModes) {
  assert.equal(en.operationModeText(raw), english, `English schematic mode: ${raw}`);
  assert.equal(de.operationModeText(raw), german, `German schematic mode: ${raw}`);
}
assert.equal(de.operationModeText("Future mode"), "Future mode", "unknown modes remain visible");
assert.equal(de.operationModeText(null), null, "an absent mode stays absent");
assert.equal(de.operationModeFromFlags(true, false), "Warmwasser",
  "the HomeHub DHW flag feeds the same German schematic vocabulary");
assert.equal(de.operationModeFromFlags(false, true), "Raumbetrieb",
  "the HomeHub space flag does not invent Heating when it cannot distinguish Heating/Cooling");
assert.equal(de.operationModeFromFlags(true, true), "Raumbetrieb + Warmwasser",
  "simultaneous HomeHub flags stay generic about the unsupported space-mode direction");
assert.equal(de.operationModeFromFlags(false, false), "Stopp",
  "inactive HomeHub flags feed the same German schematic vocabulary");
assert.equal(de.operationModeFromFlags(null, false), null,
  "incomplete HomeHub flags do not guess an operation mode");
assert.equal(de.operationModeFromFlags(false, true, "heat"), "Heizen",
  "input 38 Heating narrows generic HomeHub space operation to Heating");
assert.equal(de.operationModeFromFlags(true, true, "cool"), "Kühlen + Warmwasser",
  "input 38 Cooling narrows simultaneous space + DHW operation to Cooling + hot water");
en.state.status.hp.connected = false;
en.state._modbus = [
  { off: 52, value: "0", binary: true },
  { off: 53, value: "1", binary: true },
  { off: 38, value: "1", enum: "current_operation_mode" },
];
assert.equal(en.schematicOperationMode(), "Heating", "HomeHub input 38 refines space headline");
en.state._modbus[2] = { off: 38, value: "2", enum: "altherma4_current_operation_mode", profile: "altherma4" };
assert.equal(en.schematicOperationMode(), "Cooling", "native input 38 refines space headline to Cooling");
en.state._modbus[2] = { off: 38, value: "0", enum: "altherma4_current_operation_mode", profile: "altherma4" };
assert.equal(en.schematicOperationMode(), "Space H/C", "input 38 None falls back to generic Space H/C");
en.state._modbus = [];
en.state.status.hp.connected = true;
// The headline names the hydronic mode. The outdoor controller's row is a different quantity, and a
// sweep that lost the hydronic page must blank the headline rather than print that row under its name.
const OUTDOOR_MODE = { label: "Operation Mode", value: "Fan Only", reg: 0x10 };
const HYDRONIC_MODE = { label: "I/U operation mode", value: "Heating", reg: 0x60 };
en.state._values = [OUTDOOR_MODE, HYDRONIC_MODE];
assert.equal(en.schematicOperationMode(), "Heating", "the hydronic row answers");
en.state._values = [OUTDOOR_MODE, { ...HYDRONIC_MODE, value: null }];
assert.equal(en.schematicOperationMode(), null, "a hydronic row without a value does not fall through");
en.state._values = [OUTDOOR_MODE];
assert.equal(en.schematicOperationMode(), null, "nor does a hydronic page missing from the sweep");
en.state._values = [{ label: "Operation Mode", value: "Heating", reg: 0x55 }];
assert.equal(en.schematicOperationMode(), "Heating", "Protocol S carries its one mode row on another page");
// The value table states a number as the exact reference, so it carries the doubt about the row's age
// for as long as liveData has not settled it.
const UNKNOWN_AGE = { label: "Discharge pipe temp.", value: "58.0", unit: "°C", reg: 0x20, held_unknown: true };
en.state.live = { ouUnknown: true };
assert.match(en.vDescRow(UNKNOWN_AGE), /may be from the last run/, "a row of unknown age says so");
en.state.live = { ouUnknown: false };
assert.doesNotMatch(en.vDescRow(UNKNOWN_AGE), /may be from the last run/,
  "and stops once the HomeHub's compressor flag has settled it");
en.state.live = null;
en.state._values = [];
{
  const prevHistory = en.state.status.history;
  const prevModbus = en.state._modbus;
  const pumpRow = { label: "Water pump operation", value: "1", unit: "", reg: 0x60,
                    binary: true, concept: "pump_running" };
  const spaceRow = { label: "Space heating Operation ON/OFF", value: "1", unit: "", reg: 0x62,
                     binary: true, concept: "space_op" };
  en.state.status.history = {
    rows: [],
    modbus_rows: [
      { id: "pump_state", label: "Circulation pump running" },
      { id: "modbus_space_state", label: "Space heating/cooling normal operation" },
    ],
    env3_rows: [],
  };
  en.state._modbus = [
    { off: 30, label: "Circulation pump running", value: "1", unit: "", binary: true,
      concept: "pump_running", history: "pump_state" },
    { off: 53, label: "Space heating/cooling normal operation", value: "1", unit: "", binary: true,
      concept: "space_op", history: "modbus_space_state" },
  ];
  assert.match(en.vDescRow(pumpRow), /data-trend="pump_state"/,
    "paired X10A pump row opens Modbus pump_state timeline when no X10A ring exists");
  assert.match(en.vDescRow(spaceRow), /data-trend="modbus_space_state"/,
    "paired X10A space-op row opens Modbus modbus_space_state timeline when no X10A ring exists");
  en.state.status.history = { rows: [], modbus_rows: [], env3_rows: [] };
  en.state._modbus = [];
  assert.doesNotMatch(en.vDescRow(pumpRow), /data-trend=/,
    "unconfigured HomeHub keeps paired pump row without a synthetic trend");
  assert.doesNotMatch(en.vDescRow(spaceRow), /data-trend=/,
    "unconfigured HomeHub keeps paired space-op row without a synthetic trend");
  en.state.status.history = {
    rows: [
      { id: "x10a_pump_state", label: "Water pump operation" },
      { id: "x10a_space_state", label: "Space heating Operation ON/OFF" },
      { id: "thermostat_state", label: "Thermostat ON/OFF" },
    ],
    modbus_rows: [
      { id: "pump_state", label: "Circulation pump running" },
      { id: "modbus_space_state", label: "Space heating/cooling normal operation" },
    ],
    env3_rows: [],
  };
  assert.match(en.vDescRow(pumpRow), /data-trend="x10a_pump_state"/,
    "offered X10A pump trend attaches x10a_pump_state even when HomeHub pump_state is also present");
  assert.match(en.vDescRow(spaceRow), /data-trend="x10a_space_state"/,
    "offered X10A space-op trend attaches x10a_space_state even when HomeHub modbus_space_state is also present");
  {
    const prevValues = en.state._values;
    const prevHist = new Map(en.state.hist);
    en.state._values = [pumpRow, spaceRow];
    en.state._modbus = [
      { off: 30, label: "Circulation pump running", value: "1", unit: "", binary: true,
        concept: "pump_running", history: "pump_state" },
      { off: 53, label: "Space heating/cooling normal operation", value: "1", unit: "", binary: true,
        concept: "space_op", history: "modbus_space_state" },
    ];
    en.state.hist.set("x10a_space_state", { at: Date.now(), gen: 1, dt: 300, unit: "", b0: 10, held: [], v: [0, 10] });
    en.state.hist.set("modbus:modbus_space_state", { at: Date.now(), gen: 1, dt: 300, unit: "", b0: 10, held: [], v: [10, 0] });
    en.state.descOpen.add(spaceRow.label);
    const openSpaceHtml = en.vDescRow(spaceRow);
    assert.match(openSpaceHtml, /vhist-state-track x10a/,
      "open space-op row renders X10A state track while X10A is available");
    assert.doesNotMatch(openSpaceHtml, /vhist-state-track modbus|data-hist-series=/,
      "open space-op row omits Modbus state track and source toggles while X10A is available");
    assert.match(openSpaceHtml, /Space heating\/cooling normal operation <span class="mb-tag">modbus<\/span><\/span><span>ON<\/span>/,
      "open space-op row keeps Modbus live ON/OFF value row");
    en.state.descOpen.delete(spaceRow.label);
    en.state._values = prevValues;
    en.state.hist = prevHist;
  }
  assert.match(en.vDescRow({ label: "Thermostat ON/OFF", value: "1", reg: 0x60, binary: true,
    x10a_group: "hydronic", concept: "thermostat_state" }), /data-trend="thermostat_state"/,
    "hydronic Thermostat ON/OFF attaches thermostat_state");
  assert.doesNotMatch(en.vDescRow({ label: "Thermostat ON/OFF", value: "0", reg: 0x10, binary: true,
    x10a_group: "outdoor_state" }), /data-trend=/,
    "outdoor-controller Thermostat ON/OFF on page 0x10 must not borrow hydronic 0x60 thermostat history");
  en.state.status.history = prevHistory;
  en.state._modbus = prevModbus;
}
const modelLabels = {
  capacity: "Nennleistung der Außeneinheit",
  capacity_iu: "Nennleistung der Inneneinheit",
  oueeprom: "Kennung der Außeneinheit",
};
for (const [key, expected] of Object.entries(modelLabels)) {
  const actual = de.labels[`card.${key}`];
  assert.equal(actual, expected, `German model-card label: ${key}`);
  assert.doesNotMatch(actual, /[()]/, `German model-card label has no parenthetical qualifier: ${key}`);
}
assert.match(appStateSource,
  /const mode = schematicOperationMode\(\);/,
  "the schematic headline must use the shared X10A and HomeHub mode resolver");
assert.match(schematicSource,
  /head: \(\) => schematicOperationMode\(\)/,
  "the open operation-mode explainer must use the same localised fallback headline");

console.log("HomeHub enums and schematic operation modes: all states named in English and German");
