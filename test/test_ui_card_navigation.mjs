// Execute the production selection/reconciliation functions with actual vcard metadata. The real
// browser suite owns responsive geometry and native pointer/keyboard behavior; this harness covers
// source disappearance and render holds without timing-dependent device traffic.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readAppFragments, readUiLocale } from "../tools/ui/read_app_source.mjs";
import { stripHtmlTags } from "../tools/ui/inline_page.mjs";

const decode = text => text.replace(/&(amp|lt|gt|quot);/g,
  (_, entity) => ({ amp: "&", lt: "<", gt: ">", quot: '"' }[entity]));

class Element {
  constructor(document, id = "") {
    this.document = document;
    this.id = id;
    this.dataset = {};
    this.attributes = new Map();
    this.children = [];
    this._hidden = false;
    this.attributeWrites = 0;
    this.writes = 0;
    this._html = "";
  }
  set hidden(value) {
    this.attributeWrites++;
    this._hidden = value;
  }
  get hidden() { return this._hidden; }
  setAttribute(name, value) {
    this.attributeWrites++;
    this.attributes.set(name, String(value));
    if (name === "id") this.id = String(value);
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g,
      (_, char) => char.toUpperCase())] = String(value);
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  contains(element) { return element === this || this.children.includes(element); }
  focus() { this.document.activeElement = this; }
  set innerHTML(html) {
    this._html = html;
    this.writes++;
    this.children = [];
    const matcher = this.id === "cardNav" ? /<button\b([^>]*)>([\s\S]*?)<\/button>/g
      : /<div\b([^>]*\bclass="vgroup"[^>]*)>/g;
    for (const match of html.matchAll(matcher)) {
      const child = new Element(this.document);
      for (const attribute of match[1].matchAll(/([\w:-]+)="([^"]*)"/g))
        child.setAttribute(attribute[1], decode(attribute[2]));
      child.textContent = decode(stripHtmlTags(match[2] || ""));
      this.children.push(child);
    }
  }
  get innerHTML() { return this._html; }
  querySelectorAll(selector) {
    if (selector === ".vgroup[data-dashboard-card]")
      return this.children.filter(child => child.dataset.dashboardCard != null);
    if (selector === "[data-card]") return this.children.filter(child => child.dataset.card != null);
    if (selector === "[data-chart][inert]" || selector === "[data-chart]") return [];
    throw new Error(`unhandled card-navigation selector: ${selector}`);
  }
}

const document = {
  activeElement: null,
  elements: new Map(),
  getElementById(id) { return this.elements.get(id) || null; },
};
for (const id of ["cardBrowser", "cardNav", "valueGroups"])
  document.elements.set(id, new Element(document, id));
const i18n = readAppFragments(["i18n.js"]);
const locales = JSON.parse(i18n.match(/const UI_LANGS = Object.freeze\((\[[^\n]+\])\)/)[1]);
const consoleErrors = [];
const context = vm.createContext({
  document,
  navigator: { language: "en" },
  localStorage: { getItem: () => "en", setItem() {} },
  fetch() { throw new Error("card selection must not fetch or write settings"); },
  valueGroupsHtml: () => "",
  _pollBusy: false,
  console: {
    error: (...args) => { consoleErrors.push(args.map(String).join(" ")); },
    log: () => {},
    warn: () => {},
  },
  setTimeout, clearTimeout,
});
vm.runInContext(readAppFragments(["i18n.js", "app_state.js", "dashboard.js"]) +
  locales.filter(code => code !== "en").map(readUiLocale).join("\n") + `
  this.ui = {
    S, vcard, icon: dashboardCardIcon, sync: syncDashboardCards, select: selectDashboardCard,
    lang: code => { LANG = code; }, text: key => t(key),
    poll: busy => { _pollBusy = busy; },
    recover: recoverOpenHistory,
    render: (model, values) => {
      statusCardsHtml = () => model;
      valueGroupsHtml = typeof values === "function" ? values : () => values;
      renderCards();
    },
  };`, context);
const { ui } = context;
const host = document.getElementById("valueGroups");
const nav = document.getElementById("cardNav");
const browser = document.getElementById("cardBrowser");
const card = (key, label = key) => ui.vcard(label, "<p>Fixture reading</p>", key);
const keys = () => nav.children.map(button => button.dataset.card);
const selected = () => nav.children.filter(button => button.getAttribute("aria-pressed") === "true");
const visible = () => host.children.filter(element => !element.hidden).map(element => element.dataset.dashboardCard);
function expectSelection(key, message) {
  assert.equal(ui.S.dashboardCard, key, `${message}: state`);
  assert.deepEqual(visible(), [key], `${message}: exactly one card is shown`);
  assert.deepEqual(selected().map(button => button.dataset.card), [key], `${message}: exactly one pressed button`);
  assert.equal(host.getAttribute("aria-labelledby"), selected()[0].id, `${message}: content naming`);
}

const settings = new Element(document, "settingsCards");
document.elements.set(settings.id, settings);
settings.querySelectorAll = selector => {
  assert.equal(selector, ".vitem.open [data-trend]");
  return ["free_heap", "max_alloc"].map(trend => ({ dataset: { trend } }));
};
const attempts = [];
context.ensureHistPair = (trend, recover) => {
  assert.equal(recover, "refresh");
  attempts.push(trend);
  return Promise.resolve();
};
ui.S.stage = "settings";
ui.recover();
assert.deepEqual(attempts, ["free_heap"], "an open Settings chart can recover while admitting one request");
ui.S.stage = "dashboard";

assert.equal(ui.S.dashboardCard, "model", "a new dashboard starts with model selected");
ui.S.status = { hp: { connected: true } };
ui.render(card("model"), card("group:Operation") + card("modbus"));
expectSelection("model", "initial available model");
assert.deepEqual(keys(), ["model", "group:Operation", "modbus"]);
const stableElements = [browser, nav, host, ...host.children, ...nav.children];
const attributeWrites = stableElements.map(element => element.attributeWrites);
ui.sync();
assert.deepEqual(stableElements.map(element => element.attributeWrites), attributeWrites,
  "an unchanged navigation must not rewrite attributes");
assert.ok(nav.children.every(button => button.getAttribute("type") === "button" &&
  button.getAttribute("aria-controls") === "valueGroups"), "navigation uses native content-control buttons");
for (const className of ["dashboard-card-icon", "dashboard-card-label"])
  assert.equal(Array.from(nav.innerHTML.matchAll(new RegExp(`class="${className}"`, "g"))).length, 3,
    `every rendered button has its ${className} element`);
assert.doesNotMatch(nav.innerHTML, /dashboard-card-chevron/, "card names have no trailing navigation arrow");
const knownKeys = ["model", "group:Operation", "group:Domestic hot water", "group:Water circuit",
  "group:Refrigerant / outdoor", "group:Protection", "group:Electrical", "group:Device", "group:Other values", "modbus"];
const knownIcons = knownKeys.map(key => ui.icon(key));
assert.equal(new Set(knownIcons).size, knownKeys.length, "each standard card has its own recognizable icon");
for (const icon of knownIcons) {
  assert.match(icon, /<svg[^>]*class="dashboard-card-icon"[^>]*width="17"[^>]*height="17"/);
  assert.match(icon, /viewBox="0 0 24 24"/, "icon geometry uses the prototype's vector coordinate system");
  assert.match(icon, /aria-hidden="true" focusable="false"/, "decorative icons do not duplicate spoken card names");
  assert.match(icon, /<(?:path|rect)\b/, "every icon renders actual self-contained vector geometry");
}
assert.equal(ui.icon('group:Installer "<custom>"'), ui.icon("group:Other values"),
  "firmware custom groups receive a safe fixed icon rather than inserting their key as markup");

const mounted = [...host.children];
const disclosureState = ui.S.descOpen;
const trendState = ui.S.hist;
ui.S.descOpen.add("fixture-row");
ui.S.hist.set("fixture-trend", { v: [1, 2] });
for (const key of keys()) {
  ui.select(key);
  expectSelection(key, `select ${key}`);
}
assert.deepEqual(host.children, mounted, "selection keeps mounted rows and their delegated handlers");
assert.equal(ui.S.descOpen, disclosureState, "selection preserves disclosure state");
assert.equal(ui.S.hist, trendState, "selection preserves trend cache");
assert.ok(ui.S.descOpen.has("fixture-row"));
assert.equal(ui.S.hist.get("fixture-trend").v[1], 2);
ui.select("unknown-source");
expectSelection("modbus", "unknown selection cannot blank the content");

// A locale repaint and a changed card order keep source keys stable. A focused native navigation
// button is restored to that source when translated labels require replacement of nav markup.
ui.select("model");
for (const code of locales) {
  ui.lang(code);
  selected()[0].focus();
  ui.render(card("model", ui.text("card.model")),
    card("group:Operation", ui.text("group.Operation")));
  expectSelection("model", `${code} locale repaint`);
  assert.equal(selected()[0].textContent, ui.text("card.model"), `${code} translated model navigation`);
  assert.equal(nav.getAttribute("aria-label"), ui.text("nav.cards"), `${code} translated navigation name`);
  assert.equal(document.activeElement.dataset.card, "model", `${code} source focus survives nav replacement`);
}
ui.lang("en");

const custom = 'group:Installer "A&B" <view>';
const label = 'Installer "A&B" <view>';
ui.render(card("model"), card(custom, label));
ui.select(custom);
expectSelection(custom, "escaped firmware custom group");
assert.equal(selected()[0].textContent, label, "custom labels are text rather than markup");
assert.match(nav.innerHTML, /Installer &quot;A&amp;B&quot; &lt;view&gt;/,
  "custom labels and identifiers are escaped at the HTML boundary");
assert.doesNotMatch(ui.vcard("Settings", "<p>Existing settings row</p>"), /data-dashboard-/,
  "ordinary Settings cards stay outside dashboard navigation");

// Changes in independently available sources must reconcile against the actual installed cards.
ui.render(card("model"), "");
expectSelection("model", "custom source removed");
ui.render("", card("group:Operation"));
expectSelection("group:Operation", "model disappears");
ui.render(card("model"), card("group:Operation"));
expectSelection("group:Operation", "restored model preserves current selection");
ui.select("model");
ui.render("", card("modbus"));
expectSelection("modbus", "HomeHub is the sole source");
ui.render("", "");
assert.equal(browser.hidden, true, "the complete navigation hides when there are no available cards");
assert.deepEqual(keys(), [], "removed sources leave no dead navigation entries");
assert.equal(host.getAttribute("aria-labelledby"), null, "empty content does not refer to a removed button");
ui.render("", card("values", ui.text("group.Values")));
assert.equal(browser.hidden, false, "the waiting-values card can make navigation available again");
expectSelection("values", "waiting values fallback");

ui.render(card("model"), card("group:Operation"));
ui.select("group:Operation");
ui.S.clickHold = true;
ui.render(card("model"), "");
expectSelection("group:Operation", "held newer data cannot reconcile against uninstalled markup");
assert.deepEqual(keys(), ["model", "group:Operation"], "navigation describes the installed frame during the hold");
ui.select("model");
expectSelection("model", "selection remains immediate during a click hold");
ui.S.clickHold = false;
ui.render(card("model"), "");
expectSelection("model", "released hold installs the pending source change");
assert.deepEqual(keys(), ["model"]);

ui.render(card("model"), "");
ui.select("model");
const paintStates = [];
ui.render("", () => {
  paintStates.push(ui.S.dashboardCard);
  return card("modbus");
});
expectSelection("modbus", "fallback installs a newly available card");
assert.deepEqual(paintStates, ["model", "modbus"],
  "the selected fallback must render its open history in the same update");

ui.render(card("model"), card("modbus"));
ui.select("model");
ui.S.clickHold = true;
ui.poll(true);
ui.render("", card("modbus"));
ui.select("modbus");
expectSelection("modbus", "selection during a pending values reply uses the mounted frame");
ui.poll(false);
ui.S.clickHold = false;
ui.render(card("model"), "");
expectSelection("model", "a completed frame reconciles source loss after selection");
ui.render(card("model"), card("group:Operation"));
ui.select("model");
ui.S.scrub = "fixture-trend";
ui.render("", card("modbus"));
assert.deepEqual(keys(), ["model", "group:Operation"], "scrub protects its installed values frame");
ui.select("group:Operation");
assert.equal(ui.S.scrub, null, "card selection ends the previous scrub");
expectSelection("modbus", "selection applies the pending source change and its fallback immediately");

console.log("dashboard card navigation: stable selection, localized labels, availability fallback and held-frame interactions passed");
