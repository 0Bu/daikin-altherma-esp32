// ENV III is a compact schematic-header reading, not a permanent dashboard card. Tapping it opens
// the existing inspector with all three current values followed by one combined, scrubbable trend.
// Execute the production renderer so localisation, stale-state handling and chart composition stay
// one contract rather than a collection of source-text assertions.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { readAppFragments, readHistoryLifecycle, readHtmlRenderer, readUiLocale } from "../tools/ui/read_app_source.mjs";
import { stripHtmlTags } from "../tools/ui/inline_page.mjs";

const index = fs.readFileSync(new URL("../main/www/index.html", import.meta.url), "utf8");
const dashboard = fs.readFileSync(new URL("../main/www/js/dashboard.js", import.meta.url), "utf8");
const style = fs.readFileSync(new URL("../main/www/style.css", import.meta.url), "utf8");
const source = readAppFragments(["i18n.js"]) + readUiLocale("de") +
  readHistoryLifecycle() + readHtmlRenderer() + "\n" +
  readAppFragments(["dashboard.js", "descriptions.js", "history.js", "schematic.js"]);
const wireTrendScrub = readAppFragments(["bootstrap.js"]).match(/^function wireTrendScrub\(gv\) \{[\s\S]*?^\}/m)[0];

assert.match(index,
  /id="gEnv3"[^>]*data-insp="env3"[\s\S]*?class="sc-env3-box" x="624"[\s\S]*?id="gSgRequest"[\s\S]*?x="706"/,
  "the ENV III temperature pill must sit immediately left of Boost and use the shared inspector action");
assert.doesNotMatch(dashboard, /vcard\(t\("env\.card"\)/,
  "the former standalone outdoor-climate dashboard card must stay removed");
assert.doesNotMatch(dashboard, /hardware-env-history|data-trends="env3_temperature/,
  "Board Hardware must retain configuration help without duplicating live ENV III evidence");
assert.match(style, /svg \.sc-env3\.fresh \.sc-env3-box\s*\{[^}]*stroke:\s*var\(--brand\)/,
  "a fresh outdoor-climate pill must have a visible measurement state");
assert.match(index, /id="inspBody"[\s\S]*id="inspHist"[\s\S]*id="inspRows"/,
  "the inspector DOM must place the ENV III chart after its custom value body");
assert.match(index,
  /<figure class="schem-card" id="schem"[\s\S]*?<div class="card schem-face">[\s\S]*?<\/svg>[\s\S]*?<\/div>\s*<\/div>\s*<!-- Inspector:[\s\S]*?<div class="inspect"/,
  "the inspector must be a sibling tongue below the white schematic face, not part of the picture card");
assert.match(style,
  /\.vdesc, \.inspect \{[^}]*grid-template-rows: 0fr;[^}]*transition: grid-template-rows \.22s ease;[^}]*\}[\s\S]*?\.vitem\.open \.vdesc, \.inspect\.open \{ grid-template-rows: 1fr; \}/,
  "the schematic inspector must use the exact same clipped height transition as every other tongue");
assert.match(style,
  /\.vdesc-body, \.inspect-card \{[^}]*margin: 0 10px 12px;[^}]*border-top: 0;[^}]*border-radius: 0 0 var\(--r-tile\) var\(--r-tile\);[^}]*box-shadow: var\(--shadow-tongue\);[^}]*transform: translateY\(-7px\);[^}]*transition: transform \.22s ease;[^}]*\}[\s\S]*?\.vitem\.open \.vdesc-body, \.inspect\.open \.inspect-card \{ transform: translateZ\(0\); \}/,
  "the inspector and row explainers must share one surface and pull-out movement, ending on a composited layer");
assert.doesNotMatch(style, /inspect-tongue-in/,
  "the inspector must not retain an independent one-shot animation");
assert.match(index, /<div class="inspect-inner">\s*<div class="inspect-card" id="inspCard" aria-hidden="true" inert>/,
  "the collapsed inspector must stay mounted in the shared clip but remain non-interactive");

function classList() {
  const names = new Set();
  return {
    names,
    contains(name) { return names.has(name); },
    toggle(name, force) {
      const on = force === undefined ? !names.has(name) : !!force;
      if (on) names.add(name); else names.delete(name);
      return on;
    },
  };
}

function element() {
  return {
    textContent: "", _html: "", hidden: false, style: {}, attrs: {}, classList: classList(),
    get innerHTML() { return this._html; },
    set innerHTML(html) {
      this._html = html;
      this.textContent = stripHtmlTags(html);
    },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    removeAttribute(name) { delete this.attrs[name]; },
    // This VM checks generated copy; real chart-island identity is covered by the browser matrix.
    querySelectorAll() { return []; },
    replaceChildren(fragment) { this.innerHTML = fragment.markup; },
  };
}

const ids = ["gEnv3", "svEnv3Temp", "inspect", "inspCard", "inspTitle", "inspSrc", "inspNow",
             "inspBody", "inspHist", "inspRows"];
const elements = Object.fromEntries(ids.map((id) => [id, element()]));
const nativeTitle = element();
elements.gEnv3.querySelector = (selector) => selector === ":scope > title" ? nativeTitle : null;
elements.gEnv3.dataset = { insp: "env3" };

const now = Date.now();
const currentUnix = Date.parse("2026-08-12T10:00:00Z") / 1000;
const S = {
  status: {
    uptime_s: 1200,
    env3: { supported: true, enabled: true, fresh: true, error: "",
            temperature_c: 21.5, humidity_pct: 48, pressure_hpa: 1007 },
    ntp: { synced: true, time: "2026-08-12T10:00:00Z" },
    history: { dt: 300, rows: [], modbus_rows: [], env3_rows: [
      { id: "env3_temperature", label: "ENV III temperature" },
      { id: "env3_humidity", label: "ENV III humidity" },
      { id: "env3_pressure", label: "ENV III air pressure" },
    ] },
  },
  hist: new Map([
    ["env3:env3_temperature", { at: now, gen: 1, source: "env3", dt: 300, unit: "°C", b0: 1,
                                t0: currentUnix - 600,
                                v: [205, 210, 215] }],
    ["env3:env3_humidity", { at: now, gen: 1, source: "env3", dt: 300, unit: "%", b0: 1,
                             t0: currentUnix - 600,
                             v: [500, 490, 480] }],
    ["env3:env3_pressure", { at: now, gen: 1, source: "env3", dt: 300, unit: "hPa", b0: 1,
                             t0: currentUnix - 600,
                             v: [10050, 10060, 10070] }],
  ]),
  histBusy: new Set(), histPin: new Map(), histHidden: new Map(), insp: "env3", inspSig: "", inspHistSig: "",
  scrub: null, live: null, _values: [], _modbus: [],
};

const document = {
  getElementById(id) { return elements[id] || null; },
  querySelectorAll(selector) { return selector === "#schem .sc-hit" ? [elements.gEnv3] : []; },
  createElement(tag) {
    assert.equal(tag, "template");
    const content = { markup: "", querySelectorAll: () => [] };
    return { content, set innerHTML(markup) { content.markup = markup; } };
  },
};
const sandbox = vm.createContext({
  S, document, renderSettings() {}, POLL_TIMEOUT_MS: 6000,
  navigator: { language: "de-DE" },
  localStorage: { getItem() { return null; }, setItem() {} },
  setTimeout, clearTimeout,
  fetch() { throw new Error("fresh seeded histories must not be fetched in this test"); },
});
vm.runInContext(`${source}\n${wireTrendScrub}
  const trendPlotFromTarget = plot => plot;
  renderCards = () => {}; renderSettings = () => {};
  this.__api = {
    render: () => { LANG = "de"; renderEnv3Pill(); renderInspect(); },
    pill: () => { LANG = "de"; renderEnv3Pill(); },
    tooltip: (i) => { LANG = "de"; return scrubText(historyView(ENV3_COMBINED_ID), i); },
    tooltipHtml: (i) => { LANG = "de"; return histReadout(historyView(ENV3_COMBINED_ID), i); },
    toggle: (source) => histSeriesToggle(ENV3_COMBINED_ID, source),
    pin: (i) => histPinToggle(ENV3_COMBINED_ID, i),
    wireTrendScrub,
    revision: () => histViewRevision(historyView(ENV3_COMBINED_ID)),
    mounted: plot => scrubView(plot),
  };`, sandbox, { filename: "main/www/app.sources" });

sandbox.__api.render();
assert.equal(elements.gEnv3.style.display, "", "a configured ENV III must expose its pill");
assert.equal(elements.gEnv3.attrs.tabindex, "0");
assert.equal(elements.svEnv3Temp.textContent, "21,5 °C",
  "the compact face must show the localized fresh temperature");
assert.equal(elements.gEnv3.classList.contains("fresh"), true);
assert.equal(elements.gEnv3.attrs["aria-label"], "Außenklima: 21,5 °C; Aktuell");
assert.equal(nativeTitle.textContent, elements.gEnv3.attrs["aria-label"],
  "hover and assistive text must name the same current reading and state");

assert.equal(elements.inspCard.hidden, false);
assert.equal(elements.inspect.classList.contains("open"), true,
  "rendering a selection must open the shared accordion instead of unhiding the card");
assert.equal(elements.inspCard.attrs["aria-hidden"], undefined);
assert.equal(elements.inspCard.attrs.inert, undefined);
assert.equal(elements.inspTitle.textContent, "Außenklima");
assert.equal(elements.inspSrc.textContent, "ENV III");
assert.equal(elements.inspNow.textContent, "21,5 °C");
assert.match(elements.inspBody.innerHTML,
  /Sensor: Aktuell[\s\S]*Temperatur[\s\S]*21,5 °C[\s\S]*Luftfeuchte[\s\S]*48 %[\s\S]*Luftdruck[\s\S]*1\.007 hPa/,
  "the infobox must show all three current ENV III readings in localized form");
assert.equal(elements.inspRows.innerHTML, "",
  "no value rows may be appended below the combined chart");
assert.match(elements.inspHist.innerHTML,
  /data-hist="env3_combined"[\s\S]*env-temperature[\s\S]*env-humidity[\s\S]*env-pressure/,
  "the infobox must end with one shared timeline carrying all three independently scaled series");
assert.match(elements.inspHist.innerHTML,
  /vhist-area env-temperature[\s\S]*vhist-area env-humidity[\s\S]*vhist-area env-pressure/,
  "ENV III measurements must retain the shared light areas");
assert.match(elements.inspHist.innerHTML,
  /vhist-line env-temperature[\s\S]*vhist-line env-humidity[\s\S]*vhist-line env-pressure/,
  "each ENV III area must carry the same darker line on its upper edge");
assert.doesNotMatch(elements.inspHist.innerHTML, /env-forecast|Open-Meteo/,
  "only measured ENV III history is rendered");
const legendHtml = elements.inspHist.innerHTML.match(/<div class="vhist-legend">([\s\S]*?)<\/div>/)?.[1] || "";
assert.match(legendHtml,
  /env-temperature[^>]*><i><\/i>Temperatur<\/button>[\s\S]*env-humidity[^>]*><i><\/i>Luftfeuchte<\/button>[\s\S]*env-pressure[^>]*><i><\/i>Luftdruck<\/button>/,
  "the legend must retain only the three coloured measurement names");
assert.doesNotMatch(legendHtml, /<small>|°C|%|hPa/,
  "units belong in the tooltip, not the always-visible legend");
assert.match(style, /\.vhist-multi \.vhist-area\s*\{[^}]*opacity:\s*\.09/,
  "measured ENV III areas must use the shared multi-series transparency");
assert.match(style, /\.vhist-tip-rows \.env-temperature\s*\{[^}]*color:\s*var\(--flow-hot\)/);
assert.match(style, /\.vhist-tip-rows \.env-humidity\s*\{[^}]*color:\s*var\(--flow-cold\)/);
assert.match(style, /\.vhist-tip-rows \.env-pressure\s*\{[^}]*color:\s*var\(--env-pressure\)/);
assert.match(style, /\.vhist-graph\s*\{[^}]*grid-template-rows:\s*auto auto;/,
  "climate readouts float above the compact curve while times share the lower axis");
assert.doesNotMatch(style, /\.vhist-env3 \.vhist-graph\s*\{/,
  "climate tooltip height must not alter graph layout");
assert.match(style,
  /\.vhist-env3 \.vhist-tip-rows\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*max-content minmax\(0, 1fr\);[^}]*text-align:\s*left/,
  "climate tooltip rows must share a left-aligned value column at every viewport");
const measuredClock = new Date(currentUnix * 1000)
  .toLocaleTimeString("de", { hour: "2-digit", minute: "2-digit" });
assert.equal(sandbox.__api.tooltip(2),
  `${measuredClock}\nTemperatur  21,5 °C\nLuftfeuchte  48,0 %\nLuftdruck  1.007,0 hPa`,
  "one readable tooltip must report the selected instant and all three measurements");
assert.equal(sandbox.__api.tooltipHtml(2),
  `<span class="vhist-tip-rows">` +
  `<span class="env-temperature">Temperatur</span><span class="env-temperature">21,5 °C</span>` +
  `<span class="env-humidity">Luftfeuchte</span><span class="env-humidity">48,0 %</span>` +
  `<span class="env-pressure">Luftdruck</span><span class="env-pressure">1.007,0 hPa</span></span>`,
  "each measured tooltip row must colour its name and value with the matching series token");
// Transport loss retires only the live status claims. The dated historical measurements remain
// inspectable; a values-only error does not erase independent freshly obtained ENV III status.
S.transportUnavailable = "status";
sandbox.__api.render();
assert.equal(elements.svEnv3Temp.textContent, "— °C");
assert.equal(elements.gEnv3.classList.contains("fresh"), false);
assert.equal(elements.inspNow.textContent, "— °C", "an already-open inspector must lose its live reading");
assert.doesNotMatch(elements.inspBody.innerHTML, /21,5 °C|48 %|1\.007 hPa|Sensor: Aktuell/);
assert.match(elements.inspHist.innerHTML, /env-temperature[\s\S]*env-humidity[\s\S]*env-pressure/,
  "dated measurements remain available when the live status transport fails");
assert.equal(S.hist.get("env3:env3_temperature").v[2], 215);
S.transportUnavailable = "values";
sandbox.__api.render();
assert.equal(elements.svEnv3Temp.textContent, "21,5 °C");
assert.equal(elements.gEnv3.classList.contains("fresh"), true);
assert.equal(elements.inspNow.textContent, "21,5 °C");
assert.match(elements.inspHist.innerHTML, /env-temperature[\s\S]*env-humidity[\s\S]*env-pressure/);
S.transportUnavailable = null;
sandbox.__api.render();
assert.equal(elements.svEnv3Temp.textContent, "21,5 °C");
assert.equal(elements.gEnv3.classList.contains("fresh"), true);

// Y-scale follows the first visible ENV III series in its own colour and shares the lower time axis.
if (S.histHidden.get("env3_combined")?.has("env3_temperature")) sandbox.__api.toggle("env3_temperature");
if (S.histHidden.get("env3_combined")?.has("env3_humidity")) sandbox.__api.toggle("env3_humidity");
if (S.histHidden.get("env3_combined")?.has("env3_pressure")) sandbox.__api.toggle("env3_pressure");
sandbox.__api.render();
assert.match(elements.inspHist.innerHTML, /<line class="vhist-grid"/);
assert.match(elements.inspHist.innerHTML, /<div class="vhist-graph vhist-has-y"><div class="vhist-y" aria-hidden="true">[\s\S]*?<\/div><div class="vhist-tips">/,
  "ENV III chart must place the left Y-axis column outside .vhist-plot");
{
  const html = elements.inspHist.innerHTML;
  const plotSub = html.slice(html.indexOf('<div class="vhist-plot"'), html.indexOf('<div class="vhist-axis'));
  assert.doesNotMatch(plotSub, /vhist-y-label/, "ENV III Y-scale labels must sit outside .vhist-plot");
}
assert.match(elements.inspHist.innerHTML, /<span class="vhist-y-label env-temperature num"[^>]*>[^<]+ °C<\/span>/,
  "default ENV III Y-scale tracks temperature in its own colour");
assert.match(elements.inspHist.innerHTML, /class="vhist-axis"><span>[^<]+<\/span><span>jetzt<\/span><\/div><span class="vhist-time vhist-live mono num" hidden><\/span><\/div>/,
  "the measured time axis must sit inside .vhist-graph alongside .vhist-time");
sandbox.__api.toggle("env3_temperature");
assert.match(elements.inspHist.innerHTML, /<span class="vhist-y-label env-humidity num"[^>]*>[^<]+ %<\/span>/,
  "toggling temperature off switches ENV III Y-scale to humidity");
sandbox.__api.toggle("env3_humidity");
assert.match(elements.inspHist.innerHTML, /<span class="vhist-y-label env-pressure num"[^>]*>[^<]+ hPa<\/span>/,
  "toggling humidity off too switches ENV III Y-scale to pressure");
sandbox.__api.toggle("env3_humidity");
sandbox.__api.toggle("env3_temperature");
{
  const keys = ["env3_temperature", "env3_humidity", "env3_pressure"].map(id => "env3:" + id);
  const rings = keys.map(key => S.hist.get(key));
  keys.forEach((key, i) => S.hist.set(key, { ...rings[i], gen: 99, v: [] }));
  sandbox.__api.render();
  assert.match(elements.inspHist.innerHTML, /vhist-flat.*vhist-note/, "an empty ENV III history must say it has no samples");
  assert.doesNotMatch(elements.inspHist.innerHTML, /vhist-plot|vhist-grid|vhist-y-label/,
    "an empty ENV III history must not draw a plot or scale");
  keys.forEach((key, i) => S.hist.set(key, rings[i]));
  sandbox.__api.render();
}

S.status.env3 = { ...S.status.env3, fresh: false, error: "collecting" };
S.inspSig = "";
sandbox.__api.render();
assert.equal(elements.svEnv3Temp.textContent, "— °C");
assert.equal(elements.gEnv3.classList.contains("fresh"), false);
assert.match(elements.inspBody.innerHTML, /Sensor: Messung läuft…[\s\S]*Temperatur[\s\S]*— °C/,
  "a configured sensor without a fresh whole sample must remain visible without carrying old values");

S.status.env3.enabled = false;
sandbox.__api.pill();
assert.equal(elements.gEnv3.style.display, "none");
assert.equal(elements.gEnv3.attrs.tabindex, "-1");
assert.equal(elements.gEnv3.attrs["aria-hidden"], "true");
assert.equal(S.insp, null, "disabling ENV III must close an inspector whose trigger disappeared");
sandbox.__api.render();
assert.equal(elements.inspect.classList.contains("open"), false);
assert.equal(elements.inspCard.attrs["aria-hidden"], "true");
assert.equal(elements.inspCard.attrs.inert, "");

console.log("ENV III pill: compact header reading, combined inspector and stale-state contract verified");
