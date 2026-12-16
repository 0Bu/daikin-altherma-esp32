// Regression test for the MQTT connection row. Execute the production i18n + row helpers so a
// configured broker that cannot connect keeps its address visible and explains the runtime cause
// underneath it in the selected UI language.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { readAppFragments, readUiLocale } from "../tools/ui/read_app_source.mjs";

const source = readAppFragments(["i18n.js"]) + readUiLocale("de") + readAppFragments(["dashboard.js"]);
const style = fs.readFileSync(new URL("../main/www/style.css", import.meta.url), "utf8");
const context = {
  navigator: { language: "de-DE" },
  localStorage: { getItem: () => null, setItem: () => {} },
  S: { status: {} },
  esc: (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
  }[c])),
};
const sandbox = vm.createContext(context);
vm.runInContext(
  `${source}\nthis.__connLinks = connLinks; this.__connRow = connRow; this.__setLang = (v) => { LANG = v; };`,
  sandbox,
  { filename: "main/www/app.sources" },
);

function mqttRow(patch, lang = "de") {
  sandbox.__setLang(lang);
  context.S.status = {
    wifi: { connected: false, std: "Wi-Fi" },
    mqtt: { configured: true, connected: false, broker: "192.0.2.10:1883", ...patch },
    syslog: { configured: false },
    ntp: { synced: true, server: "pool.ntp.org" },
  };
  return sandbox.__connLinks().find((row) => row.edit === "mqtt");
}

{
  const row = mqttRow({ error: "waiting for X10A response" });
  assert.equal(row.cls, "err", "a bounded MQTT runtime error remains visibly down");
  assert.equal(row.value, "192.0.2.10:1883", "the configured broker stays the primary value");
  assert.equal(row.detail,
    "Noch keine Antwort der Wärmepumpe über X10A — Verkabelung, GND und RX/TX-Pins prüfen.",
    "older firmware's X10A gate reason remains understandable instead of blaming the broker");
  assert.match(row.state, /Fehler: Noch keine Antwort/, "the accessible state carries the same cause");

  const html = sandbox.__connRow(row);
  assert.match(html,
    /class="conn-row has-detail"[\s\S]*class="conn-detail-wrap"><span class="conn-detail">Noch keine Antwort der Wärmepumpe über X10A/,
    "the error tongue is a full-row sibling below the endpoint header, not trapped in its value column");
  assert.ok(html.lastIndexOf("192.0.2.10:1883") < html.lastIndexOf("Noch keine Antwort"),
    "the error is rendered underneath/after the broker");

  assert.match(style,
    /\.conn-detail-wrap\s*\{[^}]*grid-column:\s*1 \/ -1[^}]*overflow:\s*hidden[^}]*box-shadow:\s*inset 0 1px 0 var\(--line\)/s,
    "the runtime cause must get the explainer's full-row clipped slide area");
  assert.match(style,
    /\.conn-detail\s*\{[^}]*margin:\s*0 10px 1px[^}]*padding:\s*13px 14px 12px[^}]*background:\s*var\(--err-tint\)[^}]*border-top:\s*0[^}]*border-radius:\s*0 0 var\(--r-tile\) var\(--r-tile\)[^}]*box-shadow:\s*var\(--shadow-tongue\)[^}]*line-height:\s*1\.55[^}]*animation:\s*conn-tongue-in \.22s ease both/s,
    "the runtime cause must match the inset, type, radius and motion of the value explainer");
  assert.match(style,
    /@keyframes conn-tongue-in\s*\{[\s\S]*from\s*\{[^}]*translateY\(-7px\)[^}]*\}[\s\S]*to\s*\{[^}]*transform:\s*none/,
    "the tongue must slide down from underneath the endpoint exactly once when inserted");
  assert.match(style,
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*, \.view\.active\s*\{\s*animation:\s*none !important;/,
    "the global reduced-motion contract must suppress the tongue animation");
}

{
  const row = mqttRow({ error: "waiting for X10A response" }, "en");
  assert.equal(row.detail,
    "No heat-pump response on X10A yet — check wiring, GND and the RX/TX pins.",
    "the same runtime reason follows the selected UI language");
}

{
  const row = mqttRow({ error: "future socket <failure>" });
  const html = sandbox.__connRow(row);
  assert.equal(row.detail, "future socket <failure>",
    "unknown future firmware reasons remain visible for forward compatibility");
  assert.match(html, /future socket &lt;failure&gt;/, "fallback API prose is escaped in the row");
}

{
  const row = mqttRow({ error: "" });
  assert.equal(row.cls, "warn", "a connection attempt without a failure remains transient");
  assert.equal(row.detail, "", "a transient connection does not invent an error line");
  assert.equal(row.state, "Verbinde…");
}

{
  const row = mqttRow({ connected: true, error: "tls/tcp error" });
  assert.equal(row.cls, "ok");
  assert.equal(row.detail, "", "a connected broker never shows a stale failure");
  assert.equal(row.state, "Verbunden");
}

// A missing /status section is different from the firmware reporting a disabled or failed service.
sandbox.__setLang("en");
const known = {
  wifi: { connected: false }, mqtt: { configured: false }, syslog: { configured: false },
  ntp: { synced: true, server: "time.example" }, modbus: { host: "", enabled: false },
};
for (const unavailable of [null, "status"]) {
  context.S.status = null;
  context.S.transportUnavailable = unavailable;
  const rows = sandbox.__connLinks();
  for (const edit of ["wifi", "mqtt", "syslog", "ntp"]) {
    const row = rows.find(item => item.edit === edit);
    assert.equal(row.value, "No data", edit + " must not invent a configuration on cold start");
    assert.equal(row.state, "No data");
    assert.equal(row.cls, "dim");
    assert.match(sandbox.__connRow(row), /aria-label="[^"]+: No data\. Tap to edit\."/);
  }
}
context.S.transportUnavailable = null;
context.S.status = known;
const confirmed = sandbox.__connLinks();
for (const edit of ["wifi", "mqtt", "syslog", "ntp"]) {
  for (const missing of [undefined, {}]) {
    context.S.status = { ...known, [edit]: missing };
    const rows = sandbox.__connLinks();
    assert.equal(rows.find(row => row.edit === edit).state, "No data", edit + " missing from a live frame");
    assert.deepEqual(rows.filter(row => row.edit !== edit), confirmed.filter(row => row.edit !== edit),
      "available sections retain their confirmed state when another is missing");
  }
}
assert.equal(confirmed.find(row => row.edit === "mqtt").state, "Disabled");
assert.equal(confirmed.find(row => row.edit === "syslog").state, "Disabled");
assert.equal(confirmed.find(row => row.edit === "wifi").cls, "err");
assert.equal(confirmed.find(row => row.edit === "ntp").cls, "ok");
context.S.status = { ...known, wifi: { connected: true, ssid: "ExampleNet", rssi: null } };
const wifi = sandbox.__connLinks().find(row => row.edit === "wifi");
assert.equal(wifi.cls, "ok", "a failed AP detail read does not invalidate a confirmed Wi-Fi lease");
assert.match(wifi.value, /ExampleNet/);
assert.doesNotMatch(wifi.value, /dBm/);
context.S.status = { ...known, modbus: {} };
assert.equal(sandbox.__connLinks().find(row => row.edit === "homehub").state, "No data");
context.S.status = { ...known, modbus: undefined };
assert.ok(!sandbox.__connLinks().some(row => row.edit === "homehub"),
  "an unreported optional Modbus section retains its existing navigation behavior");

context.S.status = { ...known, sys: { safe_mode: true },
  mqtt: { configured: true, connected: false, broker: "broker.example" },
  modbus: { enabled: false, connected: false, host: "gateway.example", port: 1502 } };
for (const [edit, endpoint] of [["mqtt", "broker.example"], ["homehub", "gateway.example:1502"]]) {
  const row = sandbox.__connLinks().find(r => r.edit === edit);
  assert.equal(row.state, "Recovery mode", edit + " is paused rather than connecting in recovery");
  assert.equal(row.cls, "dim");
  assert.ok(sandbox.__connRow(row).includes(endpoint), edit + " keeps its configured endpoint");
  assert.match(sandbox.__connRow(row), />[^<]*Recovery mode[^<]*</, "the reason must be visible");
}
context.S.status.sys.safe_mode = false;
assert.equal(sandbox.__connLinks().find(r => r.edit === "mqtt").state, "Connecting…");
assert.equal(sandbox.__connLinks().find(r => r.edit === "homehub").state, "Offline");
context.S.status = { ...known, sys: { safe_mode: true } };
assert.equal(sandbox.__connLinks().find(r => r.edit === "mqtt").state, "Disabled");
assert.equal(sandbox.__connLinks().find(r => r.edit === "homehub").state, "Disabled");

for (const [radio, ssid, state, tone] of [
  [false, "ExampleNet", "Off", ""], [false, "", "Off", ""],
  [true, "ExampleNet", "Offline", "err"],
  [undefined, "", "Off", ""], [undefined, "ExampleNet", "Offline", ""],
]) {
  context.S.status = { ...known, net: { kind: "eth", eth: { present: true, link: true, lease: true } },
    wifi: { connected: false, running: radio, ssid } };
  const row = sandbox.__connLinks().find(r => r.edit === "wifi");
  assert.equal(row.value, state);
  assert.equal(row.state, state);
  assert.equal(row.cls, tone);
}

// Syslog and NTP share the same 4-state palette and localized inline error tongue without ping copy.
sandbox.__setLang("de");
context.S.status = {
  ...known,
  syslog: { configured: true, resolved: false, reachable: false, host: "logs.example", port: 514 },
  ntp: { server: "pool.ntp.org", synced: false, reachable: false },
};
{
  const sy = sandbox.__connLinks().find(r => r.edit === "syslog");
  assert.equal(sy.cls, "warn");
  assert.equal(sy.detail, "");
  assert.equal(sy.state, "Löse auf…");
  const nt = sandbox.__connLinks().find(r => r.edit === "ntp");
  assert.equal(nt.cls, "warn");
  assert.equal(nt.detail, "");
  assert.equal(nt.state, "Synchronisiere…");
}
context.S.status = {
  ...known,
  syslog: { configured: true, resolved: true, reachable: true, host: "logs.example", port: 1514, error: "" },
  ntp: { server: "pool.ntp.org", synced: true, reachable: true },
};
{
  const sy = sandbox.__connLinks().find(r => r.edit === "syslog");
  assert.equal(sy.cls, "ok");
  assert.equal(sy.value, "logs.example:1514");
  assert.equal(sy.state, "Aktiv");
  const nt = sandbox.__connLinks().find(r => r.edit === "ntp");
  assert.equal(nt.cls, "ok");
  assert.equal(nt.state, "Synchronisiert");
}
context.S.status = {
  ...known,
  syslog: { configured: true, resolved: true, reachable: false, host: "logs.example", port: 514, error: "Connection refused" },
  ntp: { server: "pool.ntp.org", synced: true, reachable: false, error: "Connection timed out" },
};
{
  const sy = sandbox.__connLinks().find(r => r.edit === "syslog");
  assert.equal(sy.cls, "err");
  assert.equal(sy.detail, "Verbindung abgelehnt — Host und Port prüfen.");
  assert.match(sandbox.__connRow(sy), /class="conn-detail">Verbindung abgelehnt/);
  assert.doesNotMatch(sandbox.__connRow(sy), /ping/i);
  const nt = sandbox.__connLinks().find(r => r.edit === "ntp");
  assert.equal(nt.cls, "err");
  assert.equal(nt.detail, "Zeitüberschreitung bei der Verbindung.");
  assert.match(sandbox.__connRow(nt), /class="conn-detail">Zeitüberschreitung bei der Verbindung/);
}

console.log("MQTT, Syslog, NTP connection status: endpoints + shared 4-state colours + localised inline runtime error contract passed");
