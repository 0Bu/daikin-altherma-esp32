// Regression for the red attention dot on the dashboard Settings button. Execute the production
// connection aggregate so links rendered outside the Connections tile (X10A and ENV III) cannot
// silently stop contributing to the same accessible alert count as Wi-Fi/MQTT/HomeHub.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readAppFragments, readUiLocale } from "../tools/ui/read_app_source.mjs";

const source = readAppFragments(["i18n.js"]) + readUiLocale("de") + readAppFragments(["dashboard.js"]);
const elements = {
  settingsDot: { hidden: true },
  btnSettings: {
    ariaLabel: "",
    setAttribute(name, value) {
      if (name === "aria-label") this.ariaLabel = String(value);
    },
  },
};
const context = {
  navigator: { language: "de-DE" },
  localStorage: { getItem: () => null, setItem: () => {} },
  document: { getElementById: (id) => elements[id] },
  MODEL_DESCRIPTIONS: {},
  hasHist: () => false,
  S: { status: {} },
};
const sandbox = vm.createContext(context);
vm.runInContext(
  `${source}\nthis.__renderSettingsDot = renderSettingsDot; this.__setLang = (value) => { LANG = value; };`,
  sandbox,
  { filename: "main/www/app.sources" },
);
sandbox.__setLang("de");

function status(patch = {}) {
  return {
    wifi: { connected: true, ssid: "test-wifi", std: "Wi-Fi" },
    mqtt: { configured: false },
    syslog: { configured: false },
    ntp: { synced: true, server: "pool.ntp.org" },
    modbus: { enabled: false, connected: false, host: "", port: 502 },
    hp: { connected: true },
    env3: { supported: true, enabled: false, connected: false, fresh: false, error: "disabled" },
    ...patch,
  };
}

function render(next) {
  context.S.status = next;
  sandbox.__renderSettingsDot();
  return { hidden: elements.settingsDot.hidden, label: elements.btnSettings.ariaLabel };
}

for (const unavailable of [null, "status"]) {
  context.S.transportUnavailable = unavailable;
  assert.deepEqual(render(null), { hidden: true, label: "Einstellungen" },
    "without a first status response the badge cannot claim a failed connection");
}
assert.deepEqual(render(status({ hp: { connected: false }, env3: { enabled: true, fresh: false } })),
  { hidden: true, label: "Einstellungen" }, "status loss must not count last-known failures as live alerts");
context.S.transportUnavailable = null;
assert.deepEqual(render(status({ wifi: undefined })), { hidden: true, label: "Einstellungen" },
  "missing Wi-Fi in a partial status must not raise a false alert");

assert.deepEqual(render(status()), { hidden: true, label: "Einstellungen" },
  "all healthy or disabled links keep the marker hidden");

assert.deepEqual(render(status({ hp: { connected: false } })),
  { hidden: false, label: "Einstellungen — 1 Verbindung gestört" },
  "a failed X10A link alone raises the marker");

assert.deepEqual(render(status({
  env3: { supported: true, enabled: true, connected: false, fresh: false, error: "sensor_not_found" },
})), { hidden: false, label: "Einstellungen — 1 Verbindung gestört" },
  "a configured failed ENV III link alone raises the marker");

assert.deepEqual(render(status({
  env3: { supported: true, enabled: true, connected: false, fresh: false, error: "collecting" },
})), { hidden: true, label: "Einstellungen" },
  "the transient first ENV III collection does not claim a broken connection");

assert.deepEqual(render(status({
  env3: { supported: true, enabled: true, connected: true, fresh: false, error: "none" },
})), { hidden: false, label: "Einstellungen — 1 Verbindung gestört" },
  "a stale ENV III sample remains a failed configured source even if the last bus contact connected");

assert.deepEqual(render(status({
  hp: { connected: false },
  env3: { supported: true, enabled: true, connected: false, fresh: false, error: "sht30_read" },
  modbus: { enabled: true, connected: false, host: "homehub.local", port: 502 },
})), { hidden: false, label: "Einstellungen — 3 Verbindungen gestört" },
  "HomeHub, X10A and ENV III failures contribute independently to the accessible count");

const healthyGear = { hidden: true, label: "Einstellungen" };
const oneAlert = { hidden: false, label: "Einstellungen — 1 Verbindung gestört" };
const wired = { kind: "eth", eth: { present: true, link: true, lease: true } };
for (const ssid of ["", "ExampleNet"]) {
  assert.deepEqual(render(status({ net: wired, wifi: { connected: false, running: false, ssid } })),
    healthyGear, "a wired boot can leave the WLAN station off irrespective of stored credentials");
}
assert.deepEqual(render(status({ net: wired, wifi: { connected: false, running: true, ssid: "ExampleNet" } })),
  oneAlert, "a running WLAN station that lost its connection remains a fault even on Ethernet");
assert.deepEqual(render(status({ net: wired, wifi: { connected: false, ssid: "ExampleNet" } })),
  healthyGear, "an older wired snapshot cannot distinguish a failed WLAN station from an idle station");
assert.deepEqual(render(status({ net: { kind: "wifi" }, wifi: { connected: false, ssid: "ExampleNet" } })),
  oneAlert, "loss of the primary WLAN link still raises the alert");

const paused = status({ sys: { safe_mode: true }, hp: { connected: false },
  modbus: { host: "gateway.example", enabled: false, connected: false },
  mqtt: { configured: true, connected: false, broker: "broker.example" },
  env3: { enabled: true, connected: false, fresh: false, error: "disabled" } });
assert.deepEqual(render(paused), healthyGear, "recovery skips these tasks without diagnosing four failed links");
assert.deepEqual(render({ ...paused, syslog: { configured: true, error: "DNS failed" } }), oneAlert,
  "a live Syslog failure still contributes to the badge during recovery");
assert.deepEqual(render(status({
  syslog: { configured: true, resolved: true, reachable: false, host: "logs.example", port: 514, error: "Connection refused" },
})), oneAlert, "a failed Syslog TCP connect check raises the gear badge");
assert.deepEqual(render(status({
  ntp: { synced: true, reachable: false, server: "pool.ntp.org", error: "Connection timed out" },
})), oneAlert, "a failed NTP reachability check raises the gear badge");
assert.deepEqual(render(status({
  modbus: { enabled: true, connected: false, host: "homehub.local", port: 502, rx: 0, fails: 0 },
})), healthyGear, "an initially connecting HomeHub does not trigger a fault badge before its first outcome");
assert.deepEqual(render({ ...paused, sys: { safe_mode: false } }),
  { hidden: false, label: "Einstellungen — 3 Verbindungen gestört" },
  "after recovery ends the HomeHub, X10A and ENV III faults are reported again");

for (const [frame, key, tone] of [
  [null, "sys.nodata", "dim"],
  [paused, "recovery.title", "dim"],
  [{ ...paused, sys: { safe_mode: false } }, "card.offline", "err"],
  [status(), "card.online", "ok"],
]) {
  context.S.status = frame;
  const link = vm.runInContext("esp32CardHtml()", sandbox)
    .match(/aria-controls="protocol-link-detail"[\s\S]*?<\/button>/)[0];
  const text = vm.runInContext(`t(${JSON.stringify(key)})`, sandbox);
  assert.ok(link.includes(`settings-wrap ${tone}">${text}</span>`),
    "the visible X10A protocol row must agree with the alert count");
}

console.log("Settings connection alert: Connections rows + X10A + configured ENV III passed");
