
// ── Values (dashboard) ───────────────────────────────────────────────────
// TWO orders, deliberately separate — they were ONE array until a key edit proved they conflict.
// `GROUPS` is MATCH PRECEDENCE (groupOf takes the first matching key); `GROUP_ORDER` below is
// DESIGN.md §6's reading order, which is what history.js renders by. Fusing them meant a group could
// only be made to win a label by also being MOVED UP THE PAGE, and the Protection group has carried
// a comment about that trap since it was written. The trap then sprang from the other side: giving
// the refrigerant group "discharge" — correct for Target/Discharge pipe temp. — silently took
// "Discharge Temp. Drop" and "Discharge Temp. Protection Retry Qty" out of Protection, which then
// showed 9 of its 11 rows exactly as that comment predicted. Precedence now says what it means, so a
// key can be made specific without anything moving on screen.
//
// Each key below was measured over the real catalog rather than guessed:
//   node -e '…read main/def/*.hpp labels…' | check which group each lands in
// The catalog audit once found dozens of published labels in the catch-all "Other values" at the
// bottom, including the unit's own Error Code — §6 group 1's named row, sitting below everything
// because "fault" was a key and "error" was not. Four keys
// were also claiming rows from the group after them ("target" took the three REFRIGERANT targets,
// "valve" took the five expansion valves, "domestic hot water" took the extra DHW SENSOR into
// Operation, "inv " took compressor speed into Electrical). None of that is visible from a single
// profile, which is why it survived: every row is present and plausible, just filed where nobody
// reading about the water circuit would look for it.
const GROUPS = [
  // FIRST, because it is the one group with an exactly-known membership: the eleven page-0x10
  // protection words (def/overlay.hpp), five retry counters + six drop-control flags. Every other
  // group is a family of labels that may grow; this one is a fixed set that must never lose a row to
  // a broader key, and putting it first is what makes that true from ALL directions instead of only
  // from Electrical's. Before it existed nine of the eleven sat in "Other values" — where a signal
  // goes to not be read — and the signal is precisely a unit that meets demand while quietly backing
  // off, which no temperature row shows.
  //
  // Keys are "drop" + "retry", NOT "protection", and that is MEASURED rather than assumed. Over the
  // published catalog labels, "drop" matches exactly the 6 flags and "retry" exactly the 5 counters,
  // while "protection" ALSO matches "Freeze Protection" and "Freeze Protection for water piping" —
  // two default_on hydronic flags (page 0x60, conv 302/300) that are normally ON. They would have
  // landed here reading permanently "limiting", the opposite of what this group says.
  //
  // Re-derive rather than trust that sentence (the catalog is machine-generated and grows without
  // touching this file), and re-run it at the def/overlay.hpp -> gen_profiles.py handover, which is
  // when these 11 labels can change out from under the patterns:
  //   grep -rhoE '\{0x[0-9A-Fa-f]{2}, *[0-9]+, *[0-9]+, *[0-9]+, *-?[0-9]+, *"[^"]+"' main/def/ \
  //     | sed -E 's/.*"([^"]+)"$/\1/' | sort -u | grep -icE 'drop|retry'      # must be 11
  // test_ui_source_matrix.mjs now asserts that count through the real groupOf, so a broader key
  // elsewhere can no longer take a row from here in silence.
  ["Protection", ["drop", "retry"]],
  // "error" catches the error type, code and detailed-code rows. The DHW
  // on-off flag §6 names here spells itself "Powerful DHW Operation. ON/OFF", so it lands in the DHW
  // group below; the old "domestic hot water" key matched ONLY the 2nd-tank SENSOR, i.e. it never
  // did the job it was written for and did one it should not have.
  ["Operation", ["operation mode", "thermostat", "space heat", "fault", "error", "defrost", "silent mode",
                 "restart standby", "startup control", "oil return operation",
                 "pressure equalizing operation", "demand signal", "low noise control",
                 "system off", "rt input", "main rt", "pwr consumption limit", "solar input"]],
  ["Domestic hot water", ["tank", "dhw", "hot water"]],
  // "heating target" for the hybrid/boiler water targets, NOT bare "target": that also took
  // Target Evap./Cond./Discharge Temp. — refrigerant-circuit control targets — into the water group.
  // Same for the valves: bare "valve" took all five expansion valves off the refrigerant circuit.
  ["Water circuit", ["leaving water", "return water", "inlet water", "outlet water", "mixed water",
                     "flow", "water pressure", "heating-flow", "heating flow", "heating target",
                     "lw setpoint", "delta", "pump", "2way valve", "3way valve", "3-way", "mix valve",
                     "floor loop shut off"]],
  // Bare "pressure" is safe HERE and only here: the two water-pressure spellings are claimed by the
  // group above, so what is left ("Pressure", "Pressure sensor(T)", …) is refrigerant — the same
  // generically-named rows logic/convert.hpp documents as its known is_refrigerant_pressure gap.
  ["Refrigerant / outdoor", ["outdoor", "heat-exchanger", "heat exchanger", "o/u heat exch",
                             "pressure", "refrigerant", "refrig.", "compressor", "fan",
                             "expansion valve", "discharge", "suction", "liquid", "deicer",
                             "target evap", "target cond", "inv frequency", "4 way valve",
                             "bypass valve", "y3s"]],
  // "ct sensor" beside "ct l": the catalog spells the clamps BOTH ways ("CT Sensor (L1)" and
  // "Current measured by CT sensor of L1") and only the second contains "current", so the short
  // spelling fell through to "Other values". "buh" brings BUH Step1/Step2 — §6's "backup-heater …
  // stages" — in from the same place, and MEASURED it cannot reach a leaving-water row: all five
  // "…BUH…" temperature spellings are claimed by the water group above it. "stage" is gone with
  // "capacity": it matched ZERO catalog labels, so it read as covering §6's "backup-heater … stages"
  // while doing nothing — the inert-setting shape this project rejects elsewhere. "capacity" is gone
  // for the opposite reason: it caught three unit NAMEPLATE ratings
  // (O/U, I/U, Indoor Unit) that are not electrical readings at all, while the one row it was meant
  // for, "BUH output capacity", is already claimed by "buh".
  ["Electrical", ["current", "ct l", "ct sensor", "inv ", "backup-heater", "backup heater", "buh",
                  "heat sink", "fin temp", "crank case heater", "phe heater"]],
  ["Device", ["wi-fi", "wifi", "mqtt", "hp link", "link", "poll", "uptime", "firmware", "rssi"]],
];
// DESIGN.md §6's reading order — "what is it doing" first, then detail. This is what the page is
// laid out by; GROUPS above decides only which group a label BELONGS to. Every name here must exist
// in GROUPS and vice versa (asserted in test_ui_source_matrix.mjs), so a group added to one and
// forgotten in the other cannot silently vanish from the page or render in an arbitrary place.
const GROUP_ORDER = ["Operation", "Domestic hot water", "Water circuit", "Refrigerant / outdoor",
                     "Protection", "Electrical", "Device"];
function groupOf(v) {
  if (v.group) return v.group;
  const l = (v.label || "").toLowerCase();
  for (const [name, keys] of GROUPS) if (keys.some((k) => l.includes(k))) return name;
  return "Other values";
}
// Deliberately does NOT call markUnreachable(): /status is the reachability probe (it runs on the
// same loop and says so on failure), and a values fetch that lost a race with a reboot must not
// overwrite a banner the status fetch is about to set correctly either way.
async function refreshValues(paint = true) {
  const request = S.valuesRequest = (S.valuesRequest || 0) + 1;
  const statusRequest = S.statusRequest, epoch = S.histEpoch;
  const current = () => request === S.valuesRequest && statusRequest === S.statusRequest &&
    (statusRequest == null || statusRequest === S.statusAcceptedRequest) &&
    epoch === S.histEpoch && !S.imageReloading;
  let r;
  try { r = await j("/values", { signal: pollSignal() }); }
  catch (error) {
    if (current()) invalidateLiveReadings(S.transportUnavailable === "status" ? "status" : "values",
      String(error.message) === "503");
    return false;
  }
  if (!current() || S.transportUnavailable === "status") return false;
  S._values = r.values || r || [];
  // The SECOND source, from the independent HomeHub stack (docs/MODBUS_PROTOCOL.md). Absent entirely
  // when that stack is off, which is exactly how a device without a HomeHub behaves — no Modbus row,
  // no comparison, no fallback. Never merged into S._values: the two have separate liveness, and
  // merging would make "is this reading current?" unanswerable per row.
  S._modbus = Array.isArray(r.modbus) ? r.modbus : [];
  // A successful values response follows a successful status response in pollTick, so together
  // they supersede a restored OTA snapshot. While installation continues, keep this newer complete
  // frame as the next reload's bounded fallback.
  S.otaCached = false;
  S.transportUnavailable = null;
  S.transportBusy = false;
  if (typeof expireLiveHistoryPins === "function") expireLiveHistoryPins();
  if (S.otaInstalling) otaCacheStore();
  if (paint) renderApp();
  return true;
}
// Dashboard cards: diagnostics, detected unit and value groups share one selectable panel below
// the live diagram. The board (ESP32) card and the
// WiFi/MQTT/Syslog/NTP rows are NOT here: both moved behind the gear onto Settings (renderSettings).
function checkupSourceReadyFor(status = S.status) {
  const diagSource = status?.health?.source || status?.diagnostics?.effective_source || "x10a";
  const hasRetainedHealth = Number(status?.health?.covered_s) > 0 ||
    status?.health?.persist === "unknown" ||
    Number(status?.health?.available) > 0;
  return (diagSource === "modbus"
    ? status?.modbus?.connected === true
    : status?.hp?.connected === true) || hasRetainedHealth;
}
const refrigerantStatusUnavailable = () => S.otaCached || S.transportUnavailable === "status";
function wireRefDisclosure(host) {
  if (!host || typeof host.addEventListener !== "function" || host._refDisclosureWired) return;
  host._refDisclosureWired = true;
  host.addEventListener("toggle", (e) => {
    const details = e.target?.closest?.("[data-ref-disclosure]");
    if (!details || e.target !== details) return;
    const key = `ref:${details.dataset.refDisclosure}`;
    const open = details.open === true;
    if (S.descOpen.has(key) === open) return;
    if (open) S.descOpen.add(key);
    else S.descOpen.delete(key);
    if (host.id) delete _html[host.id];
  }, true);
}
function renderCards(hold = true) {
  wireRefDisclosure($("valueGroups"));
  if (refrigerantStatusUnavailable()) {
    markCyclingStale();
    // A click or scrub may defer rebuilding the card. Hide its retired status immediately.
    const item = $("valueGroups")?.querySelector?.('[data-desc="service:refrigerant"]')?.closest(".vitem");
    if (item && !item.hidden) {
      const focused = item.contains(document.activeElement);
      item.hidden = true;
      if (focused) $("cardNav")?.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
      S.descOpen.delete("service:refrigerant");
      // If removal is held and the next frame is byte-identical, rebuild to remove hidden.
      delete _html.valueGroups;
    }
  }
  // Freeze trend hosts during a scrub so structural updates cannot replace the captured plot.
  // Rows catch up when scrubEnd resumes rendering.
  if (S.scrub || (hold && S.clickHold)) return;
  // The opt-in controls the entire diagnosis card and its navigation entry. Its 24-hour rows
  // follow the active diagnostics source (X10A or Modbus). Passive refrigerant observations and
  // performance factor remain visible inside the same card.
  const checkupSourceReady = checkupSourceReadyFor();
  let checkup = "";
  if (S.status?.diagnostics?.enabled === true) {
    try { checkup = checkupCardHtml(checkupSourceReady); }
    catch (error) { console.error("Checkup card render failed", error); }
  }
  const card = S.dashboardCard;
  setHtml("valueGroups", checkup + statusCardsHtml() +
    valueGroupsHtml(S._values || [], S.status?.hp?.connected), false);
  const selected = syncDashboardCards();
  // A source change can select a card whose charts were paused in this frame.
  if (S.dashboardCard !== card) renderCards(false);
  else {
    for (const slot of selected?.querySelectorAll("[data-chart][inert], [data-checkup-hours][inert], [data-checkup-fault][inert]") || [])
      slot.inert = false;
    syncCheckupCyclingChart(selected);
  }
}

function recoverOpenHistory() {
  if (S.scrub || S.clickHold || S.histBusy.size) return;
  const dashboard = S.stage === "dashboard";
  const inspector = dashboard && S.insp && INSPECT[S.insp];
  if (inspector && renderInspectHist(inspector, S.live ? inspCurRow(inspector) : null, "refresh"))
    return;
  const host = globalThis.document?.getElementById(dashboard ? "valueGroups" : "settingsCards");
  const rows = dashboard ? ".vgroup:not([hidden]) .vitem.open [data-trend]" : ".vitem.open [data-trend]";
  for (const button of host?.querySelectorAll(rows) || []) {
    if (ensureHistPair(button.dataset.trend, "refresh")) break;
  }
}

// Reconcile navigation against the installed frame, including while a poll is deferred.
// Keep inactive cards mounted so their accordions, trend state and delegated handlers survive.
function syncDashboardCards() {
  const browser = $("cardBrowser"), nav = $("cardNav"), host = $("valueGroups");
  if (!browser || !nav || !host) return;
  const cards = Array.from(host.querySelectorAll(".vgroup[data-dashboard-card]"));
  const hideBrowser = cards.length === 0;
  if (browser.hidden !== hideBrowser) browser.hidden = hideBrowser;
  const selected = cards.find(card => card.dataset.dashboardCard === S.dashboardCard) || cards[0];
  if (!selected) {
    setHtml("cardNav", "", false);
    host.removeAttribute("aria-labelledby");
    return;
  }
  S.dashboardCard = selected.dataset.dashboardCard;
  const navLabel = t("nav.cards");
  if (nav.getAttribute("aria-label") !== navLabel) nav.setAttribute("aria-label", navLabel);
  const active = document.activeElement;
  const focused = nav.contains(active) ? active.dataset.card : null;
  setHtml("cardNav", cards.map((card, index) =>
    `<button type="button" class="dashboard-card-button" id="dashboard-card-${index}" ` +
    `data-card="${esc(card.dataset.dashboardCard)}" aria-pressed="false" aria-controls="valueGroups">` +
    `${dashboardCardIcon(card.dataset.dashboardCard)}` +
    `<span class="dashboard-card-label">${esc(card.dataset.dashboardLabel)}</span></button>`).join(""), false);
  for (const card of cards) {
    const hidden = card !== selected;
    if (card.hidden !== hidden) card.hidden = hidden;
  }
  const buttons = [...nav.querySelectorAll("[data-card]")];
  const chosenButton = buttons.find(button => button.dataset.card === S.dashboardCard);
  for (const button of buttons) {
    const pressed = String(button === chosenButton);
    if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
  }
  if (host.getAttribute("aria-labelledby") !== chosenButton.id)
    host.setAttribute("aria-labelledby", chosenButton.id);
  if (focused && !nav.contains(active))
    (buttons.find(button => button.dataset.card === focused) || chosenButton).focus({ preventScroll: true });
  return selected;
}

function retireMountedHistory() {
  const host = globalThis.document?.getElementById("valueGroups");
  if (!host) return;
  const rebuilding = S.trendRebuilding;
  S.trendRebuilding = true;
  try {
    const settings = document.getElementById("settingsCards");
    const inspector = document.getElementById("inspHist");
    const slots = [...host.querySelectorAll("[data-chart], [data-checkup-hours]"),
      ...(settings?.querySelectorAll("[data-chart]") || [])];
    if (inspector) slots.push(inspector);
    for (const plot of settings?.querySelectorAll("#diagnostics-circulation-detail .vhist") || [])
      plot.remove();
    for (const slot of slots) {
      slot.textContent = "";
      delete slot._checkupMarkup;
    }
  } finally { S.trendRebuilding = rebuilding; }
}

function selectDashboardCard(key) {
  const cards = $("valueGroups").querySelectorAll(".vgroup[data-dashboard-card]");
  if (!Array.from(cards).some(card => card.dataset.dashboardCard === key)) return;
  // Switching cards abandons the gesture on the previously visible plot.
  cancelHistoryGesture();
  S.dashboardCard = key;
  // Switch within the installed frame while the live poll is in progress. Its old chart
  // geometry cannot select a sample from the newer cache before the next complete paint.
  if (_pollBusy) {
    const selected = syncDashboardCards();
    for (const slot of selected?.querySelectorAll("[data-chart], [data-checkup-hours], [data-checkup-fault]") || [])
      slot.inert = true;
  } else renderCards(false);
}

/*!
 * Lucide icon geometry — ISC License
 * Copyright (c) 2026 Lucide Icons and Contributors
 * Permission to use, copy, modify, and/or distribute this software for any purpose with or without
 * fee is hereby granted, provided that the above copyright notice and this permission notice
 * appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS.
 * IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL
 * DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH
 * THE USE OR PERFORMANCE OF THIS SOFTWARE.
 *
 * Power derives from Feather — The MIT License (MIT)
 * Copyright (c) 2013-present Cole Bemis
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 * and associated documentation files (the "Software"), to deal in the Software without restriction,
 * including without limitation the rights to use, copy, modify, merge, publish, distribute,
 * sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions: The above copyright notice and this
 * permission notice shall be included in all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
 * BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
const DASHBOARD_CARD_ICONS = Object.freeze({
  diagnosis: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  model: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M5 9h3M5 12h3M5 15h3M5 19v2M19 19v2"/><circle cx="15.5" cy="12" r="4.5"/><path d="M15.5 12c-2-1-3-3-1-4m1 4c2-1 4-1 4 1m-4-1c0 2-1 4-3 3"/>',
  'group:Operation': '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  'group:Domestic hot water': '<path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/>',
  'group:Water circuit': '<path d="M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z"/><path d="M12.56 6.6A10.97 10.97 0 0 0 14 3.02c.5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a6.98 6.98 0 0 1-11.91 4.97"/>',
  'group:Refrigerant / outdoor': '<path d="M10.827 16.379a6.082 6.082 0 0 1-8.618-7.002l5.412 1.45a6.082 6.082 0 0 1 7.002-8.618l-1.45 5.412a6.082 6.082 0 0 1 8.618 7.002l-5.412-1.45a6.082 6.082 0 0 1-7.002 8.618l1.45-5.412Z"/><path d="M12 12v.01"/>',
  'group:Protection': '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  'group:Electrical': '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  'group:Device': '<path d="M12 20v2M12 2v2M17 20v2M17 2v2M2 12h2M2 17h2M2 7h2M20 12h2M20 17h2M20 7h2M7 20v2M7 2v2"/><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
  'group:Other values': '<path d="M3 5h.01M3 12h.01M3 19h.01M8 5h13M8 12h13M8 19h13"/>',
  modbus: '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8"/>',
});
function dashboardCardIcon(key) {
  const paths = DASHBOARD_CARD_ICONS[key] || DASHBOARD_CARD_ICONS['group:Other values'];
  return `<svg class="dashboard-card-icon" width="17" height="17" viewBox="0 0 24 24" ` +
    `fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" ` +
    `stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

// Defer guarded writes while a pointer sequence and its following fetch/slide settle (DESIGN.md
// §5.3). Only the timer releases this hold, so a cancelled or missing click cannot strand it and an
// event cannot end it before the post-click work finishes. The next poll applies deferred markup;
// timer release itself does not render.
const CLICK_HOLD_DOWN_MS = 1200;   // press → covers a long press, the click, and the fetch behind it
const CLICK_HOLD_UP_MS   = 600;    // release → covers the click, the slide and that same fetch
let clickHoldTimer = 0;
function clickHold(ms) {
  S.clickHold = true;
  clearTimeout(clickHoldTimer);
  clickHoldTimer = setTimeout(() => { S.clickHold = false; }, ms);
}
// One label→value row; `v` is escaped unless opt.html (e.g. signal-bar markup).
function vrow(k, v, opt = {}) {
  const val = (opt.html ? v : esc(v)) + (opt.unit ? `<span class="vrow-unit">${esc(opt.unit)}</span>` : "");
  return `<div class="vrow"><span class="vrow-label">${esc(k)}</span>` +
    `<span class="vrow-val ${opt.cls || ""}">${val}</span></div>`;
}
const vcard = (label, rows, key, navLabel = label) =>
  `<div class="vgroup"${key ? ` data-dashboard-card="${esc(key)}" ` +
    `data-dashboard-label="${esc(navLabel)}"` : ""}><div class="card">` +
  `<div class="section-label">${esc(label)}</div>${rows}</div></div>`;
const editIcon = `<svg class="vcard-edit-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
const settingsChevIcon = `<svg class="vrow-chev" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`;

// One Settings row with the same pull-out explanation tongue used by measured values. A passive
// readout makes the WHOLE row one accordion button; only a real second control (editor, selector or
// OTA action) keeps the split interaction. This avoids a dead value-shaped patch on otherwise
// read-only rows while still preventing a select or editor tap from toggling the explanation too.
function settingsInfoRow(stateKey, detailId, label, rightHtml, bodyHtml, itemCls = "", trendId = "",
                         wholeRow = false) {
  const open = S.descOpen?.has(stateKey) === true;
  const attrs = `data-desc="${stateKey}" ` +
    `${trendId ? `data-trend="${esc(trendId)}" ` : ""}` +
    `aria-expanded="${open ? "true" : "false"}" aria-controls="${detailId}"`;
  const row = wholeRow
    ? `<button class="vrow settings-whole-info-row settings-info-row" type="button" ${attrs}>` +
      `<span class="settings-whole-info-label"><span class="vrow-label">${esc(label)}</span>` +
      `${settingsChevIcon}</span>${rightHtml}</button>`
    : `<div class="vrow settings-split-row settings-info-row">` +
      `<button class="settings-split-info settings-info-toggle" type="button" ${attrs}>` +
      `<span class="vrow-label">${esc(label)}</span>${settingsChevIcon}</button>${rightHtml}</div>`;
  return `<div class="vitem${open ? " open" : ""} settings-info-item${itemCls ? ` ${itemCls}` : ""}">` +
    row +
    `<div class="vdesc"><div class="vdesc-inner"><div class="vdesc-body settings-info-tongue" ` +
    `id="${detailId}">${bodyHtml}</div></div></div></div>`;
}

function settingsValueInfoRow(scope, key, label, value, valueCls, help) {
  const right = `<span class="settings-info-value vrow-val settings-wrap ${valueCls || ""}">${esc(value)}</span>`;
  return settingsInfoRow(`${scope}:${key}`, `${scope}-${key}-detail`, label, right,
    `<div class="vdesc-p">${esc(help)}</div>`, "", "", true);
}

// RX/TX pin dropdown row — shown only when auto-detection hasn't locked a working pin pair. For a
// concrete board, /status.pins_avail is already narrowed to its physical headers and live
// reservations, so an old board-foreign value must not be resurrected here. Custom boards retain
// that compatibility fallback: only their owner can know whether an off-list stored pad is wired.
function pinSelRow(label, id, val, pins, key, help, keepOffList = true) {
  const list = (keepOffList && val != null && !pins.includes(val))
    ? [val, ...pins].sort((a, b) => a - b) : pins;
  const opts = list.map((p) => `<option value="${p}"${p === val ? " selected" : ""}>${p}</option>`).join("");
  const select = `<select class="input mono num pin-sel" id="${id}" aria-label="${esc(label)}">${opts}</select>`;
  return settingsInfoRow(`protocol:${key}`, `protocol-${key}-detail`, label, select,
    `<div class="vdesc-p">${esc(help)}</div>`);
}

// Resolve a distinct editable pair when a newly selected concrete board still carries an old
// board's cached link (XIAO 44/43 on Atom is the common transition). The dropdown may contain only
// offerable pins, yet changing either select must submit two usable values. Keep either current pin
// that is valid; fill only the absent side(s) from the ordered server list.
function boardLinkPickerValues(rx, tx, pins, restricted) {
  if (!restricted) return { rx, tx };
  let nextRx = pins.includes(rx) ? rx : null;
  let nextTx = pins.includes(tx) && tx !== nextRx ? tx : null;
  if (nextRx == null) nextRx = pins.find((p) => p !== nextTx) ?? null;
  if (nextTx == null) nextTx = pins.find((p) => p !== nextRx) ?? null;
  return { rx: nextRx, tx: nextTx };
}

// The update-channel row (Firmware card): which published feed the next OTA check reads. Two feeds
// exist because a merge to main no longer cuts a release — "Release" is the manually-cut, tagged
// build, "Development" is the last merge. Rendered from /status.ota.channel (the SETTING) rather
// than from the running version's "-dev" suffix (what is INSTALLED): the two differ for exactly as
// long as it takes to switch channels and install, which is when the row matters most.
function channelRow(cur) {
  const opt = (v, label) =>
    `<option value="${v}"${v === cur ? " selected" : ""}>${esc(label)}</option>`;
  const select = `<select class="input chan-sel" id="e32Chan" aria-label="${esc(t("card.channel"))}">` +
    opt("release", t("chan.release")) + opt("dev", t("chan.dev")) + `</select>`;
  return settingsInfoRow("firmware:channel", "firmware-channel-detail", t("card.channel"), select,
    `<div class="vdesc-p">${esc(t("card.channel_help"))}</div>`);
}

// The language row (Firmware card): the web UI's manual language override. "Browser" hands the
// choice back to the browser (navigator.language, the default); picking a language forces it on every
// client that opens the dashboard and persists it in NVS (POST /set_lang). Rendered from
// /status.ui.lang like every other setting; "auto" reads as "Browser" (it IS what the browser
// reports, not a separate automatic mode), and each language is named in its OWN tongue, the
// convention for a language picker.
const LANGUAGE_CHOICES = Object.freeze(["en", "de", "es", "fr", "it", "pl", "cs", "uk", "zh", "ja", "nb", "sv", "fi"]);
function langRow(cur) {
  const opt = (v, label) =>
    `<option value="${v}"${v === cur ? " selected" : ""}>${esc(label)}</option>`;
  const select = `<select class="input lang-sel" id="e32Lang" aria-label="${esc(t("card.language"))}">` +
    opt("auto", t("lang.auto")) + LANGUAGE_CHOICES.map((lang) => opt(lang, t(`lang.${lang}`))).join("") +
    `</select>`;
  return settingsInfoRow("firmware:language", "firmware-language-detail", t("card.language"), select,
    `<div class="vdesc-p">${esc(t("card.language_help"))}</div>`);
}

// The one device-wide consent boundary for optional plant diagnostics. OFF is persisted/default and
// leaves the source mappings dormant; X10A / Modbus keeps both sources recording in parallel and
// chooses which one feeds the dashboard checkup card.
function diagnosticsRow(diag) {
  const obj = diag && typeof diag === "object" ? diag : null;
  const enabled = obj ? obj.enabled === true : diag === true;
  const s = S.status || {};
  const avail = Array.isArray(obj?.available_sources)
    ? (obj.available_sources.length
        ? obj.available_sources.filter((v) => v === "x10a" || v === "modbus")
        : [obj.effective_source === "modbus" ? "modbus" : "x10a"])
    : (() => {
        const list = [];
        if (s.hp?.connected || !s.modbus?.host) list.push("x10a");
        if (s.modbus?.host) list.push("modbus");
        return list.length ? list : ["x10a"];
      })();
  const effective = obj?.effective_source || obj?.source || "x10a";
  const selected = !enabled ? "off" : (avail.includes(effective) ? effective : avail[0]);
  const opt = (value, label) =>
    `<option value="${value}"${value === selected ? " selected" : ""}>${esc(label)}</option>`;
  const labels = { x10a: "X10A", modbus: "Modbus" };
  const sourceOpts = avail.map((src) => opt(src, labels[src] || src)).join("");
  const select = `<select class="input diagnostics-sel" id="e32Diagnostics" ` +
    `aria-label="${esc(t("card.diagnostics"))}">` +
    opt("off", t("diagnostics.off")) + sourceOpts + `</select>`;
  return settingsInfoRow("firmware:diagnostics", "firmware-diagnostics-detail",
    t("card.diagnostics"), select,
    `<div class="vdesc-p">${esc(t("card.diagnostics_help"))}</div>`);
}

// Browser-session accordion for the expert register reader. There is deliberately no second On/Off
// control or nested card: opening this ordinary explanation tongue reveals the form directly and
// closing it hides the form. The disclosure state is neither posted nor persisted.
function protocolDiagnosticsRow() {
  return settingsInfoRow("protocol:diagnosis", "protocol-diagnosis-detail", t("probe.toggle"), "",
    x10aDiagnosisCardHtml(), "protocol-diagnosis-item", "", true);
}

function hpProbeRegNumber(value) {
  const text = String(value ?? "").trim();
  if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(text)) return null;
  const n = Number.parseInt(text, /^0x/i.test(text) ? 16 : 10);
  return Number.isInteger(n) && n >= 0 && n <= 255 ? n : null;
}

// Converter choices are the exact implemented candidates the firmware can sweep for each field
// width (logic/hp_probe.hpp). The host UI contract compares both tables so a firmware candidate
// cannot appear as an unexplained number here, or a stale browser option outlive its decoder.
const HP_PROBE_CONVERTERS = Object.freeze([
  [105, 2], [106, 2], [107, 2], [108, 2], [114, 2], [119, 2],
  [101, 2], [102, 2], [103, 2], [104, 2], [109, 2], [110, 2], [111, 2], [118, 2],
  [151, 2], [152, 2], [161, 2], [164, 2], [405, 2],
  [105, 1], [101, 1], [152, 1], [161, 1], [164, 1], [312, 1],
  [211, 1], [219, 1], [214, 1], [215, 1], [200, 1], [310, 1], [311, 1],
  [217, 1], [201, 1], [203, 1], [204, 1], [315, 1], [316, 1],
  [300, 1], [301, 1], [302, 1], [303, 1], [304, 1], [305, 1], [306, 1], [307, 1],
]);

function hpProbeConvertersForSize(size) {
  const width = Number(size);
  return HP_PROBE_CONVERTERS.filter((entry) => entry[1] === width).map((entry) => entry[0]);
}

function hpProbeConverterDescription(conv, size) {
  const one = Number(size) === 1;
  switch (Number(conv)) {
    case 101: return one ? t("probe.conv_raw_byte") : t("probe.conv_signed_raw_le");
    case 102: return t("probe.conv_signed_raw_be");
    case 103: return t("probe.conv_signed_256_le");
    case 104: return t("probe.conv_signed_256_be");
    case 105: return one ? t("probe.conv_tenth_byte") : t("probe.conv_signed_tenth_le");
    case 106: return t("probe.conv_signed_tenth_be");
    case 107: case 114: case 119: return t("probe.conv_signed_tenth_nodata_le");
    case 108: return t("probe.conv_signed_tenth_nodata_be");
    case 109: return t("probe.conv_signed_128_le");
    case 110: return t("probe.conv_signed_128_be");
    case 111: return t("probe.conv_signed_half_be");
    case 118: return t("probe.conv_signed_hundredth_be");
    case 151: return t("probe.conv_unsigned_raw_le");
    case 152: return one ? t("probe.conv_unsigned_byte") : t("probe.conv_unsigned_raw_be");
    case 161: return one ? t("probe.conv_unsigned_half_byte") : t("probe.conv_unsigned_half_be");
    case 405: return t("probe.conv_saturation");
    case 211: return t("probe.conv_raw_fan");
    case 219: return t("probe.conv_capacity");
    case 214: return t("probe.conv_eeprom_digit");
    case 215: return t("probe.conv_eeprom_pair");
    case 310: return t("probe.conv_bits_high");
    case 311: return t("probe.conv_bits_low");
    case 217: return t("probe.conv_operation_mode");
    case 203: return t("probe.conv_error_class");
    case 204: return t("probe.conv_error_code");
    case 315: return t("probe.conv_indoor_mode");
    case 316: return t("probe.conv_hybrid_mode");
    default:
      return Number(conv) >= 300 && Number(conv) <= 307
        ? t("probe.conv_bit", Number(conv) - 300) : t("probe.conv_unknown");
  }
}

function hpProbeDraftRequest(draft = S.hpProbeDraft) {
  const reg = hpProbeRegNumber(draft.reg);
  const offset = Number(draft.offset), size = Number(draft.size);
  const convText = String(draft.conv ?? "").trim();
  const sweep = draft.mode === "sweep";
  const conv = sweep ? null : Number(convText);
  if (reg == null || !Number.isInteger(offset) || offset < 0 || offset > 31 ||
      (size !== 1 && size !== 2) ||
      (!sweep && (!Number.isInteger(conv) || conv < 0 || conv > 999))) return null;
  const request = { reg, offset, size };
  if (conv != null) request.conv = conv;
  return request;
}

function hpProbeHexBytes(value) {
  return String(value || "").trim().split(/\s+/).filter((byte) => /^[0-9a-f]{2}$/i.test(byte));
}

function hpProbeResultHtml() {
  if (S.hpProbeError) return `<div class="probe-error" role="status">${esc(S.hpProbeError)}</div>`;
  const r = S.hpProbeResult;
  if (!r) return "";
  const status = String(r.status || "error");
  const statusText = t(`probe.status_${status}`);
  const frameBytes = hpProbeHexBytes(r.frame);
  const payloadBytes = hpProbeHexBytes(r.payload);
  const offset = Number.isInteger(r.offset) ? r.offset : Number(S.hpProbeDraft.offset);
  const size = Number.isInteger(r.size) ? r.size : Number(S.hpProbeDraft.size);
  const reg = r.reg || (hpProbeRegNumber(S.hpProbeDraft.reg) == null ? S.hpProbeDraft.reg
    : `0x${hpProbeRegNumber(S.hpProbeDraft.reg).toString(16).toUpperCase().padStart(2, "0")}`);
  const meta = [r.proto ? `X10A-${r.proto}` : "X10A", Number.isInteger(r.rx_pin) ? `RX ${r.rx_pin}` : "",
    Number.isInteger(r.tx_pin) ? `TX ${r.tx_pin}` : "", `${frameBytes.length} ${t(frameBytes.length === 1 ? "probe.byte" : "probe.bytes")}`]
    .filter(Boolean).join(" · ");
  let payload = "";
  if (payloadBytes.length) {
    const bytes = payloadBytes.map((byte, index) =>
      `<span class="probe-byte${index >= offset && index < offset + size ? " selected" : ""}">${esc(byte.toUpperCase())}</span>`).join("");
    payload = `<div class="probe-subheading">${esc(t("probe.payload_marked"))}</div>` +
      `<div class="probe-byte-strip" aria-label="${esc(t("probe.payload"))}">${bytes}</div>`;
    if (r.slice) payload += `<div class="probe-slice-note">${esc(t("probe.slice_note", offset, size, r.slice.toUpperCase()))}</div>`;
  }
  const frame = r.frame ? `<div class="probe-subheading">${esc(t("probe.full_frame"))}</div>` +
    `<div class="probe-frame">${esc(r.frame.toUpperCase())}</div>` : "";
  let decoded = "";
  const values = Array.isArray(r.decodes) ? r.decodes : [];
  for (const d of values) {
    const aliases = Array.isArray(d.aliases) && d.aliases.length
      ? `<small>${esc(t("probe.aliases"))}: ${d.aliases.map((v) => `conv ${esc(v)}`).join(", ")}</small>` : "";
    const value = d.text != null ? d.text : d.value != null ? String(d.value)
      : d.refused ? t("probe.refused") : d.unimplemented ? t("probe.unimplemented") : "—";
    decoded += `<div class="probe-decode"><span class="probe-converter">conv ${esc(d.conv)}${aliases}</span>` +
      `<span class="probe-decode-label">${esc(t("probe.decode_value"))}</span>` +
      `<span class="probe-decode-value">${esc(value)}</span></div>`;
  }
  const interpretation = decoded ? `<div class="probe-subheading">${esc(t("probe.interpretation"))}</div>` +
    `<div class="probe-decodes">${decoded}</div>`
    : r.ok ? `<div class="probe-subheading">${esc(t("probe.interpretation"))}</div>` +
      `<div class="probe-empty">${esc(t("probe.no_decodes"))}</div>` : "";
  return `<div class="probe-response" aria-live="polite"><div class="probe-result-head"><div>` +
    `<div class="probe-result-title">${esc(t("probe.response_for", reg))}</div>` +
    `<div class="probe-result-meta">${esc(meta)}</div></div>` +
    `<div class="probe-result-status ${r.ok ? "ok" : "err"}"><span></span>${esc(statusText)}</div></div>` +
    `<div class="probe-transport ${r.ok ? "ok" : "err"}">${esc(t(`probe.transport_${status}`))}</div>` +
    payload + frame + interpretation + `</div>`;
}

function x10aDiagnosisCardHtml() {
  const d = S.hpProbeDraft || { selected: "", reg: "0x60", offset: "11", size: "1", mode: "specific", conv: "105" };
  let registerOptions = `<option value="">${esc(t("probe.manual"))}</option>`;
  const catalog = Array.isArray(S.hpProbeCatalog) ? S.hpProbeCatalog : [];
  catalog.forEach((row, index) => {
    registerOptions += `<option value="${index}"${d.selected === String(index) ? " selected" : ""}>` +
      `${esc(row.label)}</option>`;
  });
  const catalogState = S.hpProbeCatalogBusy ? t("probe.catalog_loading")
    : S.hpProbeCatalogError ? t("probe.catalog_error")
    : !catalog.length ? t("probe.catalog_empty")
    : S.hpProbeCatalogFallback
      ? t("probe.catalog_fallback", S.hpProbeCatalogDefinition || "generic", S.hpProbeCatalogProfile || "auto")
      : t("probe.catalog_profile", S.hpProbeCatalogDefinition || S.hpProbeCatalogProfile);
  const sizeOption = (n) => `<option value="${n}"${String(d.size) === String(n) ? " selected" : ""}>` +
    `${n} ${esc(t(n === 1 ? "probe.byte" : "probe.bytes"))}</option>`;
  const mode = d.mode === "sweep" ? "sweep" : "specific";
  const converters = hpProbeConvertersForSize(d.size);
  const selectedConv = converters.includes(Number(d.conv)) ? Number(d.conv) : converters[0];
  const converterOptions = `<option value="sweep"${mode === "sweep" ? " selected" : ""}>${esc(t("probe.converter_auto"))}</option>` +
    converters.map((conv) => `<option value="${conv}"${mode !== "sweep" && conv === selectedConv ? " selected" : ""}>` +
    `${conv}</option>`).join("");
  const regNumber = hpProbeRegNumber(d.reg);
  const regLabel = regNumber == null ? "—" : `0x${regNumber.toString(16).toUpperCase().padStart(2, "0")}`;
  const body = `<p class="probe-intro">${esc(t("probe.intro"))}</p>` +
    `<form id="hpProbeForm" class="probe-form">` +
    `<div class="probe-section-title">${esc(t("probe.request"))}</div><div class="probe-grid">` +
    `<label class="probe-field probe-wide"><span class="probe-field-label">${esc(t("probe.register"))}</span>` +
    `<select class="input probe-control" id="hpProbeRegister"${S.hpProbeCatalogBusy ? " disabled" : ""}>${registerOptions}</select>` +
    (catalogState ? `<span class="field-help${S.hpProbeCatalogError ? " err" : ""}">${esc(catalogState)}</span>` : "") +
    `</label><label class="probe-field"><span class="probe-field-label">${esc(t("probe.page"))}` +
    `<span class="probe-normalized" id="hpProbeRegNormalized">${esc(regLabel)}</span></span>` +
    `<input class="input mono probe-control" id="hpProbeReg" value="${esc(d.reg)}" inputmode="text" autocomplete="off">` +
    `<span class="field-help">${esc(t("probe.page_help"))}</span></label>` +
    `<label class="probe-field"><span class="probe-field-label">${esc(t("probe.offset"))}</span>` +
    `<input class="input mono num probe-control" id="hpProbeOffset" value="${esc(d.offset)}" type="number" min="0" max="31">` +
    `<span class="field-help">${esc(t("probe.offset_help"))}</span></label>` +
    `<label class="probe-field"><span class="probe-field-label">${esc(t("probe.size"))}</span>` +
    `<select class="input probe-control" id="hpProbeSize">${sizeOption(1)}${sizeOption(2)}</select>` +
    `<span class="field-help">${esc(t("probe.size_help"))}</span></label>` +
    `<label class="probe-field"><span class="probe-field-label">${esc(t("probe.converter"))}</span>` +
    `<select class="input probe-control" id="hpProbeConv">${converterOptions}</select>` +
    `<span class="field-help">${esc(mode === "sweep" ? t("probe.converter_auto_help", d.size) :
      hpProbeConverterDescription(selectedConv, d.size))}</span></label></div>` +
    `<div class="probe-action-row"><span class="probe-action-note">${esc(t("probe.action_note"))}</span>` +
    `<button class="btn primary probe-submit" id="hpProbeSubmit" type="submit" aria-busy="${S.hpProbeBusy ? "true" : "false"}"${S.hpProbeBusy ? " disabled" : ""}>` +
    (S.hpProbeBusy ? `<span class="spin"></span>${esc(t("probe.querying"))}` : esc(t("probe.send"))) + `</button></div>` +
    `</form>${hpProbeResultHtml()}`;
  return `<div class="probe-card">${body}</div>`;
}

// The version row (Firmware card): the running version, and the SAME OTA trigger the dashboard
// header's version is — one gesture with one meaning wherever the version is printed. Not a second
// copy of the flow: the tap runs checkFirmwareUpdate() itself. It does NOT leave the screen. An
// update is started from here *while reading this card* — the version, the channel it follows, the
// build it is about to become are all on it — and yanking the user to the dashboard mid-thought to
// show them a progress ring is the app deciding where they should be looking. So the readout comes
// to them instead: `#otaStatSet` is the second slot otaInline paints, right after the version, the
// same place the header keeps its own (`#otaStat`).
function firmwareRow(version) {
  const title = S.otaAvail ? t("ota.title_avail", S.otaAvail) : t("ota.title_check");
  const action = `<button class="settings-split-action vrow-fw" type="button" data-act="ota" ` +
    `aria-label="${esc(t("aria.ota"))}" title="${esc(title)}">` +
    `<span class="vrow-val mono">v${esc(version || "?")}` +
    `<span class="otastat" id="otaStatSet" aria-hidden="true"></span></span></button>`;
  return settingsInfoRow("firmware:version", "firmware-version-detail", t("card.firmware"), action,
    `<div class="vdesc-p">${esc(t("card.firmware_help"))}</div>`);
}

function circulationSourceStatus(c, mqtt) {
  if (S.transportUnavailable === "status")
    return { key: "unavailable", text: t("circ.unavailable"), cls: "dim" };
  if (!c.configured) return { key: "not_configured", text: t("circ.not_configured"), cls: "dim" };
  if (!mqtt.configured) return { key: "broker_off", text: t("circ.broker_off"), cls: "err" };
  if (c.error) return { key: "unavailable", text: t("circ.unavailable"), cls: "err" };
  if (c.has_value && c.fresh) {
    return { key: "live", cls: "ok",
      text: c.state === "on" ? t("circ.running")
          : c.state === "off" ? t("circ.stopped") : t("circ.checking") };
  }
  if (c.has_value) return { key: "stale", text: t("circ.stale"), cls: "warn" };
  return { key: "waiting", text: t("circ.waiting"), cls: "warn" };
}

function circulationSettingsCardHtml() {
  const c = S.status?.circulation_source || {};
  const mqtt = S.status?.mqtt || {};
  const status = circulationSourceStatus(c, mqtt);
  const value = status.text;
  let body = `<div class="vdesc-p">${esc(t("circ.settings_help"))}</div>`;
  if (c.configured) {
    const source = c.name || "MQTT";
    body = descNoteHtml(t("circ.detail.source"), source);
    if (c.has_value && S.transportUnavailable !== "status") {
      const power = Number(c.power_w).toLocaleString(LANG,
        { maximumFractionDigits: 1 });
      body += descNoteHtml(t("circ.detail.power"), `${power} W`);
    }
    // The row header identifies WHICH pump is configured. Its current assessment belongs here with
    // the evidence, including waiting/error states that do not have a power value yet.
    body += descNoteHtml(t("circ.detail.state"), value);
    if (c.has_value && S.transportUnavailable !== "status" && Number.isFinite(c.age_s))
      body += descNoteHtml(t("circ.detail.age"), checkupDuration(c.age_s));
    body += `<div class="vdesc-p">${esc(t("circ.settings_help"))}</div>`;
  }
  if (S.stage !== "dashboard" && S.descOpen.has("diagnostics:circulation"))
    body += typeof histHtml === "function" ? histHtml("circulation_state", "", t("circ.row")) : "";
  const sourceName = c.configured ? (c.name || "MQTT") : t("circ.not_configured");
  // On an UNCONFIGURED row the name IS the status ("Not configured"), so appending it again reads as
  // "Not configured · Not configured" to a screen reader. Append the condition only where it says
  // something the name does not.
  const ariaState = value === sourceName ? "" : ` · ${value}`;
  const right = `<button class="settings-split-action vrow-val settings-wrap ${status.cls}" type="button" ` +
    `data-act="circulation" aria-label="${esc(`${t("circ.title")}: ${sourceName}${ariaState}`)}">` +
    `<span>${esc(sourceName)}</span>${editIcon}</button>`;
  const circRow = settingsInfoRow("diagnostics:circulation", "diagnostics-circulation-detail",
    t("circ.row"), right, body, "", "circulation_state");

  return vcard(t("settings.diagnostics"), circRow + gasComparisonSettingsRowHtml());
}

const wfNum = (v) => typeof v === "number" && Number.isFinite(v);
const wfFmt = (v, digits) => wfNum(v)
  ? v.toLocaleString(LANG, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  : "—";
const WF_CURRENCY_SYM = Object.freeze({
  EUR: "€", CHF: "CHF", GBP: "£", USD: "$", PLN: "zł", CZK: "Kč",
  SEK: "kr", NOK: "kr", DKK: "kr", UAH: "₴", JPY: "¥", CNY: "CN¥",
});
const WF_CURRENCIES = Object.freeze(Object.keys(WF_CURRENCY_SYM));
function wfMoney(v, currency, signed = false) {
  if (!wfNum(v)) return "—";
  const cur = typeof currency === "string" && currency ? currency : "EUR";
  const digits = cur === "JPY" ? 0 : 2;
  const deadband = cur === "JPY" ? 0.5 : 0.005;
  const absStr = Math.abs(v).toLocaleString(LANG, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const unit = WF_CURRENCY_SYM[cur] || cur;
  const amount = `${absStr} ${unit}`;
  if (!signed) return (v <= -deadband ? "−" : "") + amount;
  if (v < -deadband) return `−${amount}`;
  if (v > deadband) return `+${amount}`;
  return amount;
}

function gasComparisonSettingsRowHtml() {
  const g = S.status?.gas_comparison || {};
  const configured = !!g.configured && wfNum(g.break_even_az) && g.break_even_az > 0;
  const cur = typeof g.currency === "string" && g.currency ? g.currency : "EUR";
  const label = configured
    ? wfFmt(g.break_even_az, 2)
    : t("wf.not_configured");
  const cls = configured ? "ok" : "dim";
  let body = "";
  if (configured) {
    if (wfNum(g.elec_price)) body += descNoteHtml(t("wf.gas.detail.elec"), `${wfFmt(g.elec_price, 4)} ${cur}/kWh`);
    if (wfNum(g.gas_price)) body += descNoteHtml(t("wf.gas.detail.gas"), `${wfFmt(g.gas_price, 4)} ${cur}/kWh`);
    body += descNoteHtml(t("wf.gas.detail.breakeven"), wfFmt(g.break_even_az, 2));
  }
  body += `<div class="vdesc-p">${esc(t("wf.gas.settings_help"))}</div>`;
  const right = `<button class="settings-split-action vrow-val settings-wrap ${cls}" type="button" ` +
    `data-act="gas-comparison" aria-label="${esc(`${t("wf.gas.title")}: ${label}`)}">` +
    `<span>${esc(label)}</span>${editIcon}</button>`;
  return settingsInfoRow("diagnostics:gas_comparison", "diagnostics-gas-comparison-detail",
    t("wf.gas.row"), right, body);
}

// Settings cards rendered below Connections: THREE permanent ESP32-family cards, the plant-
// diagnostics card. The circulation source remains dormant until enabled in the Firmware card.
// ESP32 = the board itself (its onboard hardware and its own
// health — uptime + the two memory curves). Protokoll = the X10A link (whether the bus answers, the
// framing it speaks, and the RX/TX pins). Firmware = the running version, the update feed it follows,
// and the UI language. These cards render into one container (#settingsCards) as concatenated vcards,
// so the delegated click/change listeners bound there keep working across the split.
//
// The board-health rows are the ONLY telemetry here, and each earns its place by answering a question
// no other screen does: uptime says whether the board restarted (the crash banner only fires on a
// FAULT), and the two memory rows carry 24-hour curves that show DRIFT. The chip id and the last
// reset reason stay off the cards — static or one-shot facts that /status, /diag and the MQTT
// heartbeat's diagnostic entities already carry, and Settings is otherwise what the board is SET TO.
// (Tapping the version — here or in the dashboard header — runs the OTA check, DESIGN.md §5.4; the
// channel row below it is the SETTING that decides which feed that check reads, not a second copy of
// the flow.) Pins are auto-detected: once the bus answers on a pair they show read-only; until then a
// dropdown of the board's wire-able GPIOs lets the user point the firmware at their wiring. A brief
// timeout doesn't flip back to the dropdown (last_ok_s grace).
function esp32CardHtml() {
  const s = S.status || {}, hp = s.hp || {};
  const proto = hp.proto === "I" ? "X10A-I" : hp.proto === "S" ? "X10A-S" : "—";
  const pinsLocked = hp.connected || (typeof hp.last_ok_s === "number" && hp.last_ok_s >= 0 && hp.last_ok_s <= 30);
  const avail = Array.isArray(s.pins_avail) ? s.pins_avail : [];
  const boardRestricted = !!(s.board?.preset_id && s.board.preset_id !== "custom");
  const picker = boardLinkPickerValues(hp.rx, hp.tx, avail, boardRestricted);
  const pinRow = (label, id, val, other, key, help) => pinsLocked
    ? settingsValueInfoRow("protocol", key, label, val != null ? String(val) : "—", "mono num", help)
    : pinSelRow(label, id, val, avail.filter((p) => p !== other), key, help, !boardRestricted);
  // ESP32 — the board's onboard hardware and its own health. READINGS AND SETTINGS ONLY; the one
  // action this card family used to carry ("Report a bug") is in the Settings footer line now
  // (index.html #footBug), a rare escape hatch that read as one more board fact under "Largest free block".
  const esp32Rows =
    boardRow() +
    uptimeRow(s.uptime_s) +
    memoryRows(s.sys || {});
  // Protokoll — the X10A link: connection state, framing, and the RX/TX pins it is wired on.
  const protoRows =
    settingsValueInfoRow("protocol", "link", t("card.hplink"),
      hp.connected ? t("card.online") : t("card.offline"), hp.connected ? "ok" : "err", t("card.hplink_help")) +
    settingsValueInfoRow("protocol", "framing", t("card.protocol"), hp.connected ? proto : "—", "",
      t("card.protocol_help")) +
    pinRow(t("card.rxpin"), "e32Rx", pinsLocked ? hp.rx : picker.rx,
      pinsLocked ? hp.tx : picker.tx, "rx", t("card.rxpin_help")) +
    pinRow(t("card.txpin"), "e32Tx", pinsLocked ? hp.tx : picker.tx,
      pinsLocked ? hp.rx : picker.rx, "tx", t("card.txpin_help")) +
    (hp.connected ? protocolDiagnosticsRow() : "");
  // Firmware — running build, update feed, language and the explicit plant-diagnostics consent.
  // This is not a heat-pump controller mode: it only gates optional observations and their sources.
  const diagnosticsEnabled = s.diagnostics?.enabled === true;
  const fwRows =
    firmwareRow(s.version) +
    channelRow(s.ota?.channel === "dev" ? "dev" : "release") +
    langRow(uiLangSupported(s.ui?.lang) ? s.ui.lang : "auto") +
    diagnosticsRow(s.diagnostics || diagnosticsEnabled);
  return vcard("ESP32", esp32Rows) + vcard(t("card.proto_title"), protoRows) +
         vcard(t("card.fw_title"), fwRows) +
         (diagnosticsEnabled ? circulationSettingsCardHtml() : "");
}

// How long the board has been up (/status.uptime_s — seconds since boot, esp_timer). TWO units at
// most, coarsest first: at three days nobody is reading the minutes, and a figure that reshuffles
// every second is a clock, not a diagnostic. The unit symbols are SI and identical in both
// languages, so this needs no translation table of its own — checkupDuration() already prints "min"
// and "h" untranslated for the same reason. Deliberately NOT the heartbeat's own uptime string
// (logic/heartbeat.hpp's format_uptime, "Ddd+HH:MM:SS.mmm"): that one is read by Home Assistant and
// sorts/parses as a fixed field, this one is read by a person standing in front of the board.
//
// It sits directly ABOVE the two memory rows because it is what makes them readable: both curves
// live in RAM and start over at a reboot, so a heap line that begins mid-chart is explained by the
// row above it rather than looking like data loss. And it is the one board fact that answers "did
// this thing restart while I wasn't looking" without opening /diag — the crash banner only appears
// when the reboot was a FAULT, and a config save, an OTA or a power cut leave no banner at all.
function fmtUptime(s) {
  if (typeof s !== "number" || !(s >= 0)) return "—";
  if (s < 60) return `${Math.floor(s)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

const uptimeRow = (s) => vrow(t("card.uptime"), fmtUptime(s), { cls: "mono num" });

// Bytes as whole KiB — the same unit the firmware's own trend stores (logic/history.hpp), so the row
// and the chart under it cannot disagree about what the number is. Whole KiB avoids fractional
// noise on each `/status` refresh.
const fmtKiB = (b) => (b == null ? "—" : `${Math.round(b / 1024)} KiB`);

// The board's own memory: free heap and the largest CONTIGUOUS free block. These two are back on the
// card after legacy-186 dropped them, and the reason they are worth their space now is the reason they
// were not then: each carries a 24-HOUR TREND. As spot numbers they were a diagnosis nobody could
// make — "148 KiB" says nothing without the last day of it — and a diagnosis is what the /status
// endpoint and the MQTT heartbeat are for. As curves they answer the one memory question this
// firmware actually has: is it DRIFTING? A leak shows as a slope; fragmentation shows as the two
// lines separating, free heap holding while the largest block sinks. Nothing else in the UI can say
// that, and it is the failure mode the "Memory, concurrency, and HTTP safety" section of AGENTS.md
// is about.
//
// Both rows are expandable exactly like a value row — same accordion, same chart, same scrub and pin
// — and attach their series by TREND ID, since the row labels here are translated and there is no
// catalog label to match on.
function boardHistoryHtml(id, unit, label) {
  return cachedHistoryHtml(S.hist.get(id), id, unit, label, "x10a");
}

function memoryRows(sys) {
  const row = (id, labelKey, bytes) => {
    const label = t(labelKey);
    const d = MODEL_DESCRIPTIONS[id];
    const hid = hasHist(id) ? id : "";      // absent on firmware that predates the trend
    const val = esc(fmtKiB(bytes));
    if (!hid && !d) return vrow(label, fmtKiB(bytes), { cls: "mono num" });
    return descAccordion(`board:${id}`, label, val, "mono num",
                         d ? descBodyHtml(d, undefined, modelDescriptionCopy(id)) : "", hid, "KiB",
                         S.stage === "dashboard" || undefined, boardHistoryHtml);
  };
  return row("free_heap", "card.freeheap", sys.free_heap) +
         row("max_alloc", "card.maxalloc", sys.max_alloc);
}

const boardLedPhases = ["off", "setup", "connecting", "healthy", "bus_down", "mqtt_down", "wipe_armed", "wiping"];
const boardLedRgbSwatches = ["led-off", "led-blue", "led-yellow", "led-green", "led-red", "led-orange", "led-red", "led-white"];

// Render the legend for the SAVED LED backend in the explanation tongue. The editor deliberately
// contains controls only; its unsaved selection must not replace the meaning of the active hardware.
// No configured LED means no legend, matching the explicit "None" selection in the editor. The
// points stay static: colour helps scanning, while the adjacent text carries the complete pattern.
function boardLedLegend(b) {
  if (b.led_gpio == null || b.led_gpio < 0) return "";
  const kind = b.led_type === 1 ? "rgb" : "gpio";
  const swatches = kind === "rgb" ? boardLedRgbSwatches : boardLedPhases.map((phase) => phase === "off" ? "led-off" : "led-plain");
  const rows = boardLedPhases.map((phase, index) =>
    `<li><span class="led-swatch ${swatches[index]}" aria-hidden="true"></span>` +
    `<span>${esc(t(`board.led_${kind}_${phase}`))}</span></li>`).join("");
  return `<div class="hardware-led-legend"><div class="led-legend-title">` +
    `${esc(t(kind === "rgb" ? "board.ledlegend_rgb" : "board.ledlegend_gpio"))}</div>` +
    `<ul class="led-pattern-list">${rows}</ul></div>`;
}

function boardHardwareSection(kind, title, detail, help = "") {
  return `<section class="hardware-detail-section hardware-${kind}-section">` +
    `<div class="hardware-detail-title">${esc(title)}</div>` +
    `<div class="vdesc-p">${esc(detail)}</div>${help}</section>`;
}

// The board's own onboard parts — status indicator + recovery button — as ONE summary row with TWO
// explicit actions. "Hardware" on the left expands the explanation tongue; the selected board name
// on the right opens the editor. Keeping those actions in separate buttons avoids one
// tap both explaining and editing, while S.descOpen preserves the tongue across values-poll renders.
function boardRow() {
  const b = S.status?.board || {};
  const env = S.status?.env3 || {};
  const board = b.preset_name || (b.user_set ? t("board.preset_custom") : t("board.not_selected"));
  const boardDetail = b.preset_id === "m5stack_atoms3_lite" ? t("card.hw_board_m5stack")
    : b.preset_id === "seeed_xiao_esp32s3" ? t("card.hw_board_seeed")
    : t("card.hw_board_other", board);
  const active = b.led_inverted ? t("card.hw_active_low") : t("card.hw_active_high");
  const ledDetail = b.led_gpio == null || b.led_gpio < 0 ? t("card.hw_led_disabled")
    : t("card.hw_led_detail", b.led_type === 1 ? "WS2812" : "LED", b.led_gpio,
        b.led_type === 1 ? "" : active);
  const btnActive = b.btn_active_low === false ? t("card.hw_active_high") : t("card.hw_active_low");
  const btnDetail = b.btn_gpio == null || b.btn_gpio < 0 ? t("card.hw_btn_disabled")
    : t("card.hw_btn_detail", b.btn_gpio, btnActive);
  const envDetail = !env.supported ? "" : env.enabled
    ? t("card.hw_env_detail", env.sda ?? "—", env.scl ?? "—") : t("card.hw_env_disabled");
  const detail = `<div class="vdesc-p">${esc(boardDetail)}</div>` +
    boardHardwareSection("led", t("board.ledtype"), ledDetail, boardLedLegend(b)) +
    boardHardwareSection("reset", t("board.reset_section"), btnDetail,
      `<div class="hardware-detail-help vdesc-p">${esc(t("board.hint"))}</div>`) +
    (env.supported ? boardHardwareSection("env3", t("board.env3_section"), envDetail,
      `<div class="hardware-detail-help vdesc-p">${esc(t("env.pins_hint"))}</div>`) : "");
  const key = "board:hardware";
  const open = S.descOpen?.has(key) === true;
  return `<div class="vitem${open ? " open" : ""} hardware-item">` +
    `<div class="vrow hardware-row settings-split-row">` +
    `<button class="hardware-info-toggle settings-split-info" type="button" data-desc="${key}" ` +
    `aria-expanded="${open ? "true" : "false"}" aria-controls="board-hardware-detail">` +
    `<span class="vrow-label">${esc(t("card.hardware"))}</span>${settingsChevIcon}</button>` +
    `<button class="hardware-config-open settings-split-action vrow-val settings-wrap" type="button" data-act="board" ` +
    `aria-label="${esc(`${t("board.title")}: ${board}`)}">` +
    `<span>${esc(board)}</span>${editIcon}</button></div>` +
    `<div class="vdesc"><div class="vdesc-inner"><div class="vdesc-body board-hardware-tongue" ` +
    `id="board-hardware-detail">${detail}</div></div></div></div>`;
}

// Every family name in def/model_names.hpp starts with "Altherma ", and the Model card's own heading
// already says the brand — dropping the prefix is what lets four families share one row ("3 M · 3 H ·
// 3 R · LT / older") instead of wrapping into three lines of repeated words.
const shortFamily = (f) => String(f).replace(/^Altherma\s+/, "");

// The dashboard's Model card, from /status.detect (the detected unit). The ESP32 card that used to
// sit above it is on the Settings screen now (renderSettings), as are the WiFi/MQTT/Syslog/NTP rows
// (connectionsHtml) — what the plant IS stays on the dashboard, what the board is SET TO moved.
function statusCardsHtml() {
  const hp = S.status?.hp || {}, d = S.status?.detect || {};
  // Outdoor unit as a full-width heading — model names are long and don't fit a label→value row.
  // The X10A link + protocol live on the Protocol card (they're about the board's bus), not here.
  // Identity is bus-derived: the model name degrades to the brand offline (hpModelName), and capacity
  // (from the cached fingerprint) is shown ONLY while connected — never a stale value read as live.
  // No "Detection: auto/manual" row: detection is fully automatic, an internal detail.
  let model = `<div class="vname">${esc(hpModelName())}</div>`;
  // Capacity: the OUTDOOR unit's own report when it makes one, else the INDOOR unit's rated code
  // under its OWN label. Never merged into one row and never silently substituted — the two halves
  // of a plant are routinely different sizes (a 6 kW outdoor unit under an 8 kW indoor unit is an
  // ordinary pairing), so an unlabelled fallback would state a figure for the wrong unit. The
  // fallback matters because a unit whose 0x00 descriptor is too short to carry offset 12 never
  // reports an O/U capacity at all, and this card then showed no capacity whatsoever.
  if (hp.connected && d.capacity_kw != null)
    model += modelDescRow("capacity", t("card.capacity"), String(d.capacity_kw), { unit: "kW" });
  else if (hp.connected && d.capacity_kw_iu != null)
    model += modelDescRow("capacity_iu", t("card.capacity_iu"), String(d.capacity_kw_iu), { unit: "kW" });
  // Why the heading says only "Daikin Altherma": several bus-matching profiles from DIFFERENT
  // marketing families fit this unit's signature equally well, so no single name can honestly be
  // asserted (hpModelName). Naming the families that remain turns a card reading like a FAILED
  // detection into what it actually is — one that succeeded as far as the bus permits. Shown only
  // while the name is withheld; a unique identification needs no list of what it isn't.
  const fams = d.families || [];
  // Which explainer fits here depends on capacity_kw: when null, the outdoor unit's 0x00 descriptor
  // carried no capacity (http_status kw_field), so candidates can also span different kW classes.
  // Even when capacity_kw is present, logic/detect.hpp notes tied profiles are not guaranteed to be
  // register-equivalent and the representative pick can still decode some values differently.
  if (hp.connected && d.valid && fams.length > 1)
    model += modelDescRow(d.capacity_kw != null ? "candidates" : "candidates_nocap",
                          t("card.candidates"), fams.map(shortFamily).join(" · "));
  // The O/U EEPROM digits are the one identifier that CAN settle it — against the nameplate, by a
  // person. Deliberately not decoded to a name (no digit→name table exists anywhere in the repo), so
  // they are shown verbatim, monospaced, to be compared character by character.
  if (hp.connected && d.valid && d.ou_eeprom)
    model += modelDescRow("oueeprom", t("card.oueeprom"), d.ou_eeprom, { cls: "mono" });

  // Model identity is only meaningful while the bus answers — hide the card entirely when the
  // heat-pump link is down instead of naming a unit (or showing a stale capacity) that isn't live.
  return hp.connected ? vcard(t("card.model"), model, "model") : "";
}

// ── The diagnosis card — "is anything worth reporting?" (logic/checkup.hpp, legacy-208/legacy-349) ─────────
// The dashboard already answers what the plant is doing NOW (the schematic) and what one reading did
// today (a value row's trend). The diagnosis asks how often the compressor started and what share
// of runtime went into defrosting. The firmware does all of it — every verdict, every threshold and
// every coverage decision arrives in /status.health, judged. Nothing is re-decided here.
//
// That split is deliberate and load-bearing. The rules live in a host-tested C++ header that CI gates
// against the whole profile catalog; a browser-side threshold would be a second, ungated definition
// of the same judgement, which is precisely how lwt_select's rule came to be re-opened by a looser
// copy of itself. The browser's job is words and colour.
//
// Inventory of visible diagnoses in firmware order.
const CHECKUP_ROW = {
  fault:    "check.fault",
  dhw_loss: "check.dhw_loss",
  cycling:  "check.cycling",
  defrost:  "check.defrost",
  pressure: "check.pressure",
  flow:     "check.flow",
  heater:   "check.heater",
  retries:  "check.retries",
};
// Verdict → colour for the compact readings. The expanded row carries the full assessment.
const CHECKUP_TONE = { warn: "err", info: "warn", ok: "ok", collecting: "dim",
                       observation: "dim", experimental: "dim", unavailable: "dim" };

function checkupDuration(s) {
  const seconds = Number(s);
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 min";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), remainder = minutes % 60;
  return remainder ? `${hours} h ${remainder} min` : `${hours} h`;
}

function cyclingRunContext(ctxByStart, start, stop, bootStart) {
  const ctx = ctxByStart.get(start);
  if (ctx?.restored !== true) return ctx;
  // A saved explanation only belongs to a run with both observed edges before this boot.
  return Number.isSafeInteger(stop) && stop === ctx.stop && bootStart != null && stop < bootStart
    ? ctx : undefined;
}

function checkupCyclingShortRunCount(c) {
  const rec = c?.timeline?.records;
  if (c?.timeline?.run_edges !== true || !Array.isArray(rec)) return 0;
  const ctxByStart = new Map();
  if (Array.isArray(c.run_contexts)) {
    for (const rc of c.run_contexts) ctxByStart.set(rc.at, rc);
  }
  const bootStart = Number.isSafeInteger(c?.timeline?.boot_s) && Number.isSafeInteger(c?.timeline?.window_end_s)
    ? c.timeline.window_end_s - c.timeline.boot_s
    : null;
  let shortN = 0, run = null, gapRun = null, gapAt = -1;
  for (const r of rec) {
    const at = r >>> 3, k = r & 7;
    if (k === 5) {
      gapRun = null;
      run = { start: at, mode: null };
    } else if (k === 6) {
      gapRun = null;
      if (run && at >= run.start && at - run.start < 300) {
        const ctx = cyclingRunContext(ctxByStart, run.start, at, bootStart);
        if ((ctx?.mode || run.mode) === "space") shortN++;
      }
      run = null;
    } else if (k === 0) {
      if (run) { gapRun = run; gapAt = at; run = null; }
      else gapRun = null;
    } else if (k === 1) {
      gapRun = null;
    } else {
      if (!run && gapRun && !(bootStart !== null && gapAt <= bootStart && at >= bootStart) && at - gapAt <= 15) {
        run = gapRun;
      }
      gapRun = null;
      if (run) {
        if (k === 3) run.mode = "space";
        else if (k === 2 || k === 4) run.mode = "other";
      }
    }
  }
  return shortN;
}

function checkupCyclingDetailHtml(c, report) {
  const starts = checkupMetricValue(c);
  const count = n => Number.isInteger(n) && n >= 0;
  const shortHeat = checkupCyclingShortRunCount(c);
  const runs = [
    ["mode.heat", c.space_runs, c.space_mean_run_s, shortHeat],
    ["mode.dhw", c.dhw_runs, c.dhw_mean_run_s, 0],
    ["mode.cool", c.cooling_runs > 0 ? c.cooling_runs : null, null, 0],
    ["check.cycling.unclear", c.censored_runs > 0 ? c.censored_runs : null, null, 0],
  ];
  const rows = c.verdict === "unavailable" ? "" : runs.filter(([, n]) => count(n))
    .map(([label, n, mean, shortN]) => {
      let value = t("check.cycling.runs", n) + (n > 0 && Number.isFinite(mean) && mean >= 0
        ? ` · ${t("check.cycling.mean", checkupDuration(mean))}` : "");
      if (shortN > 0) value += ` · ${t("check.cycling.short_runs", shortN)}`;
      return `<div class="inspect-row"><span>${esc(t(label))}</span><span>${esc(value)}</span></div>`;
    }).join("");
  let assessment = "waiting";
  if (c.verdict === "unavailable") assessment = "unavailable";
  else if (c.evidence === "heuristic" && c.verdict === "info") assessment = "short";
  else if (c.reason === "class_unavailable") assessment = "class_unavailable";
  else if (report.source_fresh === false || c.reason === "source_stale") assessment = "stale";
  else if (c.evidence === "heuristic" && c.verdict === "ok") assessment = "normal";
  else if (c.reason === "heating_runs_insufficient" && starts) assessment = "few";

  const description = MODEL_DESCRIPTIONS.health_cycling;
  const [what] = modelDescriptionCopy("health_cycling") || [description.what];
  const saved = Array.isArray(c.hours) ? c.hours.reduce((sum, h) => sum +
    (h?.restored && !h.expired && count(h.starts) ? h.starts : 0), 0) : 0;
  const detail = [t(`check.cycling.${assessment}`)];
  if (starts && saved > 0 && saved <= c.starts)
    detail.push(t("check.cycling.saved_starts", t("check.starts", saved)));
  else {
    detail.push(what);
    if (rows && c.censored_runs > 0) detail.push(t("check.cycling.unclear_hint"));
  }

  return `<div class="vdesc-p checkup-cycling-total"><span class="vdesc-n">${esc(starts || checkupStatusText(c))}</span></div>` +
    `<div class="vdesc-p checkup-cycling-assessment">${esc(detail.join(" "))}</div>` +
    (rows ? `<div class="vdesc-p">${esc(t("check.cycling.completed"))}</div>` +
      `<div class="inspect-rows checkup-cycling-grid">${rows}</div>` : "") +
    `<div data-checkup-hours></div>`;
}

function syncCheckupCyclingChart(card) {
  if (S.stage !== "dashboard" || S.scrub || card?.dataset.dashboardCard !== "diagnosis" ||
      !S.descOpen.has("model:health_cycling")) return;
  const slot = card.querySelector(".vitem.open [data-checkup-hours]");
  if (slot) renderCheckupCyclingChart(slot);
}

function renderCheckupCyclingChart(slot, open = true) {
  const check = open && S.status?.health?.checks?.find(c => c.id === "cycling");
  const html = open ? checkupCyclingChartHtml(check) : "";
  if (slot._checkupMarkup !== html) {
    replaceHistoryHtml(slot, html);
    slot._checkupMarkup = html;
  } else if (typeof paintCyclingChart === "function") {
    const chart = slot.querySelector("[data-cycling]");
    if (chart) paintCyclingChart(chart);
  }
  const trace = check?.timeline;
  // Both device timestamps are rounded down. Use the upper bound on the sample age.
  const age = historyClock() - cyclingStatusAt + 1000 * (trace?.window_end_s - trace?.observed_end_s + 1);
  if (trace?.live === false || S.otaCached || S.transportUnavailable === "status" ||
      !(age >= 0 && age < CYCLING_FRESH_MS)) markCyclingStale();
  else {
    $("valueGroups").setAttribute("data-cycling-stale", "false");
    clearTimeout(cyclingExpiry);
    cyclingExpiry = setTimeout(markCyclingStale, CYCLING_FRESH_MS - age);
  }
}

let cyclingMarkup = [];
let cyclingTrace;

function checkupCyclingDuration(s) {
  return s >= 60 && s % 60
    ? t("check.min", `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`) : dwellDuration(s);
}

function checkupCyclingRunsHtml(runs, wall) {
  const clockOptions = { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" };
  const clock = new Intl.DateTimeFormat(LANG, clockOptions);
  const heads = ["start", "stop", "duration"].map(key => `<th scope="col">${esc(t(`check.cycling.run_${key}`))}</th>`);
  const rows = runs.map(({ start, stop, latest }) => {
    const from = new Date(wall(start)), to = stop == null ? null : new Date(wall(stop));
    const date = to && from.toDateString() !== to.toDateString();
    const offset = to && from.getTimezoneOffset() !== to.getTimezoneOffset();
    const stamp = date || offset ? new Intl.DateTimeFormat(LANG, {
      ...clockOptions,
      ...(date && { month: "short", day: "numeric" }),
      ...(offset && { timeZoneName: "shortOffset" }),
    }) : clock;
    const time = value => `<time datetime="${value.toISOString()}">${esc(stamp.format(value))}</time>`;
    const unknown = esc(t("check.cycling.run_stop_unknown"));
    const ongoing = (live, stale) => `<span class="checkup-run-live">${live}</span><span class="checkup-run-stale">${stale}</span>`;
    const end = to ? time(to) : latest == null ? unknown : ongoing(esc(t("check.cycling.run_ongoing")), unknown);
    const duration = ended => esc(checkupCyclingDuration(ended - start));
    const elapsed = to ? duration(stop) : latest == null ? "—" : ongoing(duration(latest), "—");
    return `<tr><td>${time(from)}</td><td>${end}</td><td>${elapsed}</td></tr>`;
  });
  return `<table class="checkup-run-table"><thead><tr>${heads.join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

// These are visual categories filled bottom-to-top proportionally across active + unknown segments
// within an hour. Readable off-time adds no colour.
const CHECKUP_CYCLING_MODES = [
  ["space", "mode.heat", "--flow-hot"],
  ["dhw", "mode.dhw", "--brand"],
  ["other", "check.fault_unknown", "--muted"],
];
const _cyclingModels = new Map();
let cyclingModelRev = 0;

function checkupCyclingFillHtml(segments) {
  const merged = [];
  for (const s of segments || []) {
    if (!s || !(s.dur > 0)) continue;
    const prev = merged.at(-1);
    if (prev && prev.cat === s.cat) prev.dur += s.dur;
    else merged.push({ cat: s.cat, dur: s.dur });
  }
  const total = merged.reduce((sum, s) => sum + s.dur, 0);
  if (total <= 0) return `<s class="checkup-chart-fill" aria-hidden="true" data-modes=""></s>`;
  const colorMap = Object.fromEntries(CHECKUP_CYCLING_MODES.map(([m, , c]) => [m, `var(${c})`]));
  const present = CHECKUP_CYCLING_MODES.filter(([m]) => merged.some(s => s.cat === m));
  const modesAttr = present.map(([m]) => m).join(" ");
  if (present.length === 1) {
    return `<s class="checkup-chart-fill" aria-hidden="true" data-modes="${modesAttr}" style="--cycling-a:${colorMap[present[0][0]]}"></s>`;
  }
  let acc = 0;
  const stops = [];
  for (const seg of merged) {
    const p0 = (acc / total * 100).toFixed(2);
    acc += seg.dur;
    const p1 = (acc / total * 100).toFixed(2);
    const col = colorMap[seg.cat] || colorMap.other;
    stops.push(`${col} ${p0}%`, `${col} ${p1}%`);
  }
  return `<s class="checkup-chart-fill segmented" aria-hidden="true" data-modes="${modesAttr}" style="--cycling-fill:linear-gradient(to top, ${stops.join(", ")})"></s>`;
}
function checkupCyclingLegendHtml() {
  return CHECKUP_CYCLING_MODES.map(([mode, label]) =>
    `<span class="checkup-chart-key"><i class="${mode}" aria-hidden="true"></i>${esc(t(label))}</span>`).join("");
}

function cyclingRichText(fn, ...items) {
  const tokens = items.map((item, idx) => `\u0003${idx}\u0004`);
  let out = esc(fn(...tokens));
  items.forEach((item, idx) => {
    const ph = `\u0003${idx}\u0004`;
    const repl = item && typeof item === "object" && "raw" in item
      ? item.raw : `<strong>${esc(item == null ? "" : String(item))}</strong>`;
    out = out.replaceAll(ph, repl);
  });
  return out;
}

function cyclingFlowReference(ctx, flowTypical) {
  const reference = ctx?.flow_reference_fixed === true || ctx?.restored === true
    ? ctx.flow_typical_l_min
    : flowTypical;
  return Number.isFinite(reference) && reference > 0 ? reference : null;
}

function cyclingIsLowFlow(ctx, flowTypical) {
  const reference = cyclingFlowReference(ctx, flowTypical);
  // Zero can come from the stop sample when no in-run flow was available.
  return Number.isFinite(ctx?.flow_l_min) && ctx.flow_l_min > 0 &&
    reference != null && ctx.flow_l_min <= reference * 0.65;
}

const CYCLING_STOP_KEYS = {
  request_withdrawal: "stop_req_off",
  target_changed: "stop_tgt_drop",
  dhw_transition: "stop_dhw",
};
function cyclingStopSummaryText(r, flowTypical) {
  const ctx = r.ctx;
  const mode = ctx?.mode || r.mode || "space";
  if (!ctx) return null;
  if (!ctx.stop_kind) return null;
  if (ctx.stop_kind === "low_rps_above_target") {
    return t(cyclingIsLowFlow(ctx, flowTypical) ? "check.cycling.stop_low_flow" : "check.cycling.stop_low_rps");
  }
  if (ctx.stop_kind === "defrost") return t(mode === "other" ? "check.cycling.stop_defrost_done" : "check.cycling.stop_defrost");
  if (ctx.stop_kind === "normal") return t(mode === "dhw" ? "check.cycling.stop_normal_dhw" : "check.cycling.stop_normal");
  const k = CYCLING_STOP_KEYS[ctx.stop_kind];
  return t(k ? `check.cycling.${k}` : "check.cycling.run_stop_unknown");
}

function collectPeriodRuns(model, from, to) {
  const runs = [];
  for (let i = from; i <= to; ++i) {
    runs.push(...model.hours[i].runs);
  }
  return runs.sort((a, b) => a.start - b.start);
}

function cyclingPeriodFindingHtml(model, from, to) {
  const runs = collectPeriodRuns(model, from, to);
  const startsTotal = model.hours.slice(from, to + 1).reduce((s, h) => s + h.starts.length, 0);
  if (!runs.length && startsTotal === 0) return esc(t("check.cycling.no_timed_runs"));
  if (!runs.length) return esc(t("check.cycling.run_details_unavailable"));
  if (runs.every(r => !r.ctx)) {
    const preBoot = model.source === "x10a" && model.bootStart != null && runs.some(r => r.start < model.bootStart);
    return esc(t(preBoot ? "check.cycling.cause_older_unavailable" : "check.cycling.cause_unavailable"));
  }

  const heating = runs.filter(r => (r.ctx?.mode || r.mode) === "space");
  const completedHeat = heating.filter(r => r.stop != null);
  const shortHeat = completedHeat.filter(r => (r.stop - r.start) < 600).length;
  const isCycling = model.hours.slice(from, to + 1).some(h => h.isCycling) || shortHeat >= 2;

  let lowRps = 0, reqOff = 0, tgtDrop = 0, defrost = 0, dhwTrans = 0;
  for (const r of runs) {
    const sk = r.ctx?.stop_kind;
    if (sk === "low_rps_above_target") ++lowRps;
    else if (sk === "request_withdrawal") ++reqOff;
    else if (sk === "target_changed") ++tgtDrop;
    else if (sk === "defrost" || r.ctx?.start_kind === "defrost_start") ++defrost;
    else if (sk === "dhw_transition") ++dhwTrans;
  }

  const outVals = runs.map(r => r.ctx?.outdoor_c).filter(Number.isFinite);
  const outdoorMean = outVals.length
    ? outVals.reduce((a, b) => a + b, 0) / outVals.length
    : (Number.isFinite(model.outdoorMean) ? model.outdoorMean : null);
  const outCond = outdoorMean != null ? t("check.cycling.out_cond", `${histFmt1(outdoorMean)} °C`) : "";

  const flowVals = completedHeat.map(r => r.ctx?.flow_l_min).filter(v => Number.isFinite(v) && v > 0);
  const minFlow = flowVals.length ? Math.min(...flowVals) : null;
  const meanFlow = flowVals.length ? flowVals.reduce((a, b) => a + b, 0) / flowVals.length : null;
  let lowestFlowStop = null;
  for (const { ctx } of completedHeat) {
    if (ctx?.stop_kind === "low_rps_above_target" && cyclingIsLowFlow(ctx, model.flowTypical) &&
        (lowestFlowStop == null || ctx.flow_l_min < lowestFlowStop.flow_l_min)) {
      lowestFlowStop = ctx;
    }
  }

  const fmtFind = (key, ...args) => {
    const raw = String(t(key, ...args));
    const colon = raw.search(/[:：]/);
    if (colon > 0 && colon < 72) {
      return `<span class="vdesc-n">${esc(raw.slice(0, colon + 1))}</span>${esc(raw.slice(colon + 1))}`;
    }
    return esc(raw);
  };

  if (isCycling && lowRps >= 2 && lowestFlowStop) {
    const typ = cyclingFlowReference(lowestFlowStop, model.flowTypical);
    const typTag = typ != null ? t("check.cycling.typ_tag", `~${histFmt1(typ)} L/min`) : "";
    return fmtFind("check.cycling.find_low_flow", `${histFmt1(lowestFlowStop.flow_l_min)} L/min`, typTag);
  }
  if (isCycling && lowRps >= 2) {
    const flowStr = meanFlow != null ? `${histFmt1(meanFlow)} L/min` : t("check.fault_unknown");
    return fmtFind("check.cycling.find_low_rps", flowStr, outCond);
  }
  if (isCycling && reqOff + tgtDrop >= 2) return fmtFind("check.cycling.find_control");
  if (defrost > 0 && dhwTrans > 0) return fmtFind("check.cycling.find_defrost_dhw", outCond);
  if (defrost > 0) return fmtFind("check.cycling.find_defrost", outCond);
  if (dhwTrans > 0) return fmtFind("check.cycling.find_dhw");
  const meanHeatS = completedHeat.length
    ? completedHeat.reduce((s, r) => s + (r.stop - r.start), 0) / completedHeat.length : 0;
  if (completedHeat.length > 0 && meanHeatS >= 600) {
    return fmtFind("check.cycling.find_steady", minFlow != null ? `${histFmt1(minFlow)} L/min` : "");
  }
  return esc(t("check.starts", startsTotal));
}

function cyclingRunExplainHtml(r, fromExact, toExact, priorPauseS, flowTypical) {
  const ctx = r.ctx;
  const rich = (k, ...a) => cyclingRichText(I18N[LANG]?.[`check.cycling.${k}`] || I18N.en[`check.cycling.${k}`], ...a);
  const f1 = (v, u) => Number.isFinite(v) ? `${histFmt1(v)} ${u}` : null;
  const pauseStr = priorPauseS != null && priorPauseS >= 0 && priorPauseS <= 7200
    ? t("check.cycling.pause_tag", priorPauseS < 1800 ? checkupCyclingDuration(priorPauseS) : checkupDuration(priorPauseS))
    : "";
  const lwt = f1(ctx.lwt_c, "°C"), tgt = f1(ctx.target_c, "°C"), rwt = f1(ctx.rwt_c, "°C");
  const flow = f1(ctx.flow_l_min, "L/min");
  const typ = f1(cyclingFlowReference(ctx, flowTypical), "L/min");
  const sep = LANG === "ja" ? "、" : LANG === "zh" ? "，" : ", ";
  const startLwt = f1(ctx.start_lwt_c, "°C");
  const startTgt = f1(ctx.start_target_c, "°C") || tgt || null;
  const startPrev = f1(ctx.start_target_prev_c, "°C");
  const startCond = startLwt ? t("check.cycling.cond_tag", startLwt, startTgt || "") : "";
  const startLwtOnly = startLwt ? t("check.cycling.cond_tag", startLwt, "") : "";
  const pauseItem = { raw: esc(pauseStr) };
  const startCondItem = { raw: startCond ? esc(` · ${startCond}`) : "" };
  const fromPrevItem = { raw: startPrev ? esc(t("check.cycling.from_tag", startPrev)) : "" };
  const startOpt = { raw: startLwtOnly ? esc(` · ${startLwtOnly}`) : "" };

  let startHtml;
  switch (ctx.start_kind) {
    case "cooldown_restart": startHtml = rich("s_cool", fromExact, pauseItem, startLwt || "—", startTgt || "—"); break;
    case "request_on": startHtml = rich("s_req", fromExact, pauseItem, startCondItem); break;
    case "target_raised": startHtml = rich("s_tgt", fromExact, pauseItem, fromPrevItem, startTgt || "—", startOpt); break;
    case "after_defrost": startHtml = rich("s_defrost_after", fromExact, pauseItem, startCondItem); break;
    case "after_dhw": startHtml = rich("s_dhw_after", fromExact, pauseItem, startCondItem); break;
    case "defrost_start": startHtml = rich("s_defrost", fromExact, pauseItem); break;
    case "dhw_start": startHtml = rich("s_dhw", fromExact, pauseItem, startOpt); break;
    default: startHtml = rich("s_gen", fromExact, pauseItem, startCondItem); break;
  }

  if (!ctx.stop_kind) {
    if (r.latest == null) return `${startHtml} ${esc(t("check.cycling.run_stop_unknown"))}`;
    return `${startHtml} <span class="checkup-run-live">${esc(t("check.cycling.e_ongoing"))}</span>` +
      `<span class="checkup-run-stale">${esc(t("check.cycling.run_stop_unknown"))}</span>`;
  }

  const stopTemp = lwt
    ? t("check.cycling.cond_tag", lwt, ctx.stop_kind === "target_changed" ? "" : (tgt || ""))
    : null;
  const metricParts = [stopTemp, rwt && t("check.cycling.rwt_tag", rwt), flow].filter(Boolean);
  const valsItem = { raw: metricParts.length ? esc(` · ${metricParts.join(sep)}`) : "" };
  const rwtItem = { raw: rwt ? esc(`${sep}${t("check.cycling.rwt_tag", rwt)}`) : "" };
  const typItem = { raw: typ ? esc(t("check.cycling.typ_tag", `~${typ}`)) : "" };
  const prevItem = { raw: Number.isFinite(ctx.target_prev_c) ? esc(t("check.cycling.from_tag", `${histFmt1(ctx.target_prev_c)} °C`)) : "" };

  let stopHtml;
  switch (ctx.stop_kind) {
    case "low_rps_above_target":
      stopHtml = cyclingIsLowFlow(ctx, flowTypical)
        ? rich("e_low_flow", toExact, lwt || "—", tgt || "—", rwtItem, flow || "—", typItem)
        : rich("e_low_rps", toExact, lwt || "—", tgt || "—", rwtItem, flow || "—", Number.isFinite(ctx.min_rps) && ctx.min_rps > 0 ? `${histFmt1(ctx.min_rps)} rps` : "—");
      break;
    case "request_withdrawal": stopHtml = rich("e_req", toExact, valsItem); break;
    case "target_changed": stopHtml = rich("e_tgt", toExact, prevItem, tgt || "—", valsItem); break;
    case "defrost": stopHtml = rich(ctx.mode === "other" ? "e_defrost_run" : "e_defrost_pause", toExact, valsItem); break;
    case "dhw_transition": stopHtml = rich("e_dhw", toExact, valsItem); break;
    default: stopHtml = rich("e_norm", toExact, valsItem); break;
  }
  return `${startHtml} ${stopHtml}`;
}

function cyclingPeriodDetailsHtml(model, from, to) {
  const runs = collectPeriodRuns(model, from, to);

  if (!model.hasContext) {
    if (runs.length) {
      const note = model.source === "x10a" && model.bootStart != null && runs.every(r => r.start < model.bootStart)
        ? `<p class="vdesc-p checkup-period-finding">${esc(t("check.cycling.cause_older_unavailable"))}</p>` : "";
      return note + checkupCyclingRunsHtml(runs, model.wall);
    }
    const anyObserved = model.runEdges && model.hours.slice(from, to + 1).some(h => h.observed);
    return esc(t(anyObserved ? "check.cycling.no_timed_runs" : "check.cycling.run_details_unavailable"));
  }

  const findingHtml = `<p class="vdesc-p checkup-period-finding">${cyclingPeriodFindingHtml(model, from, to)}</p>`;
  if (!runs.length) {
    const anyObserved = model.runEdges && model.hours.slice(from, to + 1).some(h => h.observed);
    const startsTotal = model.hours.slice(from, to + 1).reduce((s, h) => s + h.starts.length, 0);
    const emptyMsg = t(startsTotal > 0 || !anyObserved ? "check.cycling.run_details_unavailable" : "check.cycling.no_timed_runs");
    return `${findingHtml}<div class="vdesc-p">${esc(emptyMsg)}</div>`;
  }

  const clockOptions = { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" };
  const fullClock = new Intl.DateTimeFormat(LANG, clockOptions);
  const shortClock = new Intl.DateTimeFormat(LANG, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const modeLabel = m => t({ space: "mode.heat", dhw: "mode.dhw", cooling: "mode.cool" }[m] || "check.fault_unknown");
  const ongoing = (live, stale) => `<span class="checkup-run-live">${live}</span><span class="checkup-run-stale">${stale}</span>`;
  const unknownStop = esc(t("check.cycling.run_stop_unknown"));

  const rowsHtml = runs.map((r) => {
    const ctx = r.ctx;
    const rawMode = ctx?.mode || r.mode || "space";
    const dotMode = rawMode === "space" || rawMode === "dhw" ? rawMode : "other";
    const fromD = new Date(model.wall(r.start));
    const toD = r.stop != null ? new Date(model.wall(r.stop)) : null;
    const durHtml = r.stop != null
      ? esc(checkupCyclingDuration(r.stop - r.start))
      : (r.latest == null ? "—" : ongoing(esc(checkupCyclingDuration(r.latest - r.start)), "—"));
    const stopTxt = ctx ? cyclingStopSummaryText(r, model.flowTypical) : null;
    const stopCellHtml = r.stop != null
      ? esc(stopTxt || t("check.cycling.cause_unavailable"))
      : (r.latest == null ? unknownStop : ongoing(esc(t("check.cycling.run_ongoing")), unknownStop));
    const rowKey = r.key ?? `s:${r.start}`;
    const isOpen = !!ctx && S.cyclingExpandedRun === rowKey;
    let subHtml = "";
    if (ctx) {
      const prev = model.prevRunByStart.get(r.start);
      const priorPauseS = prev && prev.stop != null && r.start > prev.stop ? r.start - prev.stop : null;
      const fromExact = fullClock.format(fromD);
      const toExact = toD ? fullClock.format(toD) : "?";
      const explain = cyclingRunExplainHtml(r, fromExact, toExact, priorPauseS, model.flowTypical);
      subHtml = `<tr class="checkup-run-sub" data-run-sub="${esc(rowKey)}"${isOpen ? "" : " hidden"}><td colspan="3">` +
        `<p class="checkup-run-explain">${explain}</p></td></tr>`;
    }
    return `<tr class="checkup-run-row"${ctx ? ` data-run-row="${esc(rowKey)}" tabindex="0" aria-expanded="${isOpen}"` : ""}>` +
      `<td><span class="checkup-run-start"><i class="mode-dot ${dotMode}" aria-hidden="true" title="${esc(modeLabel(rawMode))}"></i>` +
      `<time datetime="${fromD.toISOString()}">${esc(shortClock.format(fromD))}</time></span></td>` +
      `<td>${durHtml}</td>` +
      `<td><div class="checkup-stop-cell"><span class="checkup-stop-text">${stopCellHtml}</span>` +
      (ctx ? `<span class="checkup-run-chev" aria-hidden="true">›</span>` : "") +
      `</div></td></tr>${subHtml}`;
  }).join("");

  return `${findingHtml}<table class="checkup-run-table has-cause"><thead><tr>` +
    `<th scope="col">${esc(t("check.cycling.run_start"))}</th>` +
    `<th scope="col">${esc(t("check.cycling.run_duration"))}</th>` +
    `<th scope="col">${esc(t("check.cycling.col_stop"))}</th>` +
    `</tr></thead><tbody>${rowsHtml}</tbody></table>`;
}

// Geometry uses seconds in the trace's frame and labels use its wall-clock anchor.
// A dated frame can include older boots, with a gap record standing between observations.
function checkupCyclingTimelineHtml(trace, scope, checkObj, source = "x10a") {
  const end = trace?.window_end_s, observedEnd = trace?.observed_end_s, unix = trace?.unix_s;
  const records = trace?.records, boot = trace?.boot_s;
  if (![end, observedEnd, unix].every(Number.isSafeInteger) || end > 0x1fffffff || end < observedEnd ||
      observedEnd < 0 || unix <= 0 || unix > 0xffffffff ||
      (boot !== undefined && (!Number.isSafeInteger(boot) || boot < 0 || end < 86400 ||
        observedEnd > 86400 || typeof trace.live !== "boolean")) ||
      !Array.isArray(records) || !records.length || records.length > 192) return "";
  const start = end - 86400;
  const bootStart = boot !== undefined ? end - boot : null;
  const runKey = at => {
    if (boot !== undefined) {
      return at >= end - boot ? `b:${at + boot - end}` : `u:${unix + at - end}`;
    }
    return `s:${at}`;
  };
  const hours = Array.from({ length: 24 }, (_, idx) => ({
    starts: [], runs: [], modes: new Set(), segments: [], gap: false, observed: false,
    fromSec: start + 3600 * idx, toSec: start + 3600 * (idx + 1), isCycling: false,
  }));
  const readable = [];
  const modes = ["", "", "other", "space", "dhw"];
  const runEdges = trace.run_edges === true;
  let run, gapRun, gapAt = -1;
  let cursor = start, kind = 0, prior = -1;
  const cover = (from, until, state) => {
    if (until <= from) return;
    if (state !== 0) {
      const previous = readable.at(-1);
      if (previous?.[1] === from) previous[1] = until;
      else readable.push([from, until]);
    }
    const cat = state === 3 ? "space" : state === 4 ? "dhw" : (state === 0 || state === 2) ? "other" : null;
    const first = Math.max(0, Math.floor((from - start) / 3600));
    const last = Math.min(24, Math.ceil((until - start) / 3600));
    for (let i = first; i < last; ++i) {
      if (state === 0) hours[i].gap = true;
      else hours[i].observed = true;
      if (modes[state]) hours[i].modes.add(modes[state]);
      const segFrom = Math.max(from, start + 3600 * i);
      const segUntil = Math.min(until, start + 3600 * (i + 1));
      const dur = segUntil - segFrom;
      if (cat && dur > 0) {
        const segs = hours[i].segments;
        const prev = segs.at(-1);
        if (prev && prev.cat === cat) prev.dur += dur;
        else segs.push({ cat, dur });
      }
    }
  };
  for (const record of records) {
    if (!Number.isSafeInteger(record) || record < 0 || record > 0xffffffff) return "";
    const at = record >>> 3, next = record & 7;
    if (at < prior || at > observedEnd || next > 6) return "";
    prior = at;
    if (next === 5) {
      gapRun = undefined;
      if (at >= start) {
        const hour = hours[Math.min(23, Math.floor((at - start) / 3600))];
        hour.starts.push(at);
        if (runEdges) {
          run = { start: at, key: runKey(at) };
          hour.runs.push(run);
        }
      }
      continue;
    }
    if (next === 6) {
      gapRun = undefined;
      if (run) run.stop = at;
      run = undefined;
      continue;
    }
    // A later stop cannot establish that the same run continued through a gap, except brief <=15s intra-boot poll blips.
    if (next === 0) {
      if (run) { gapRun = run; gapAt = at; run = undefined; }
      else gapRun = undefined;
    } else if (next === 1) {
      gapRun = undefined;
    } else {
      if (!run && gapRun && !(bootStart !== null && gapAt <= bootStart && at >= bootStart) && at - gapAt <= 15) {
        run = gapRun;
      }
      gapRun = undefined;
      if (run && !run.mode) run.mode = modes[next];
    }
    if (at > cursor) cover(cursor, at, kind);
    cursor = Math.max(at, start);
    kind = next;
  }
  const last = Math.max(start, observedEnd);
  cover(cursor, last, kind);
  cover(last, end, 0);
  if (run && trace.live !== false && end - observedEnd <= 15) run.latest = observedEnd;

  const runContextByStart = new Map();
  if (Array.isArray(checkObj?.run_contexts)) {
    for (const rc of checkObj.run_contexts) runContextByStart.set(rc.at, rc);
  }
  let latestContextHour = null;
  for (let i = 0; i < 24; ++i) {
    const h = hours[i];
    let shortHeating = 0;
    for (const r of h.runs) {
      const ctx = cyclingRunContext(runContextByStart, r.start, r.stop, bootStart);
      if (ctx) {
        r.ctx = ctx;
        latestContextHour = i;
        if (Number.isSafeInteger(ctx.stop) && ctx.stop >= r.start && r.stop == null) {
          r.stop = ctx.stop;
          delete r.latest;
        }
      }
      const mode = ctx?.mode || r.mode;
      if (mode === "space" && r.stop != null && (r.stop - r.start) < 600) ++shortHeating;
    }
    h.isCycling = shortHeating >= 2;
  }
  const hasContext = latestContextHour != null;
  const episodes = [];
  let openEp = null;
  for (let i = 0; i < 24; ++i) {
    if (hours[i].isCycling) {
      if (!openEp) openEp = { from: i, to: i };
      else openEp.to = i;
    } else if (openEp) {
      episodes.push(openEp);
      openEp = null;
    }
  }
  if (openEp) episodes.push(openEp);
  const allRuns = hours.flatMap(h => h.runs).sort((a, b) => a.start - b.start);
  const prevRunByStart = new Map();
  for (let i = 1; i < allRuns.length; ++i) prevRunByStart.set(allRuns[i].start, allRuns[i - 1]);

  const count = hours.reduce((n, h) => n + h.starts.length, 0);
  const x = sec => ((sec - start) / 86400 * 2400).toFixed(2);
  const y = n => (96 - n * 90 / Math.max(count, 1)).toFixed(2);
  const clockOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  const stamp = new Intl.DateTimeFormat(LANG, clockOptions);
  const date = new Intl.DateTimeFormat(LANG, { month: "short", day: "numeric" });
  const wall = sec => (unix + sec - end) * 1000;
  const clock = sec => stamp.format(wall(sec));
  const offsetStamp = new Intl.DateTimeFormat(LANG, { ...clockOptions, timeZoneName: "shortOffset" });
  const events = hours.flatMap(h => h.starts);
  let n = 0, path = "";
  for (const [from, to] of readable) {
    while (n < count && events[n] < from) {
      path += `M ${x(events[n])} ${y(n)} V ${y(n + 1)} `;
      ++n;
    }
    path += `M ${x(from)} ${y(n)} `;
    while (n < count && events[n] <= to) {
      path += `H ${x(events[n])} V ${y(n + 1)} `;
      ++n;
    }
    path += `H ${x(to)} `;
  }
  while (n < count) {
    path += `M ${x(events[n])} ${y(n)} V ${y(n + 1)} `;
    ++n;
  }

  _cyclingModels.clear();
  _cyclingModels.set(scope, {
    hours, wall, clock, offsetStamp, episodes, latestContextHour, bootStart, source,
    prevRunByStart, hasContext,
    runEdges, rev: ++cyclingModelRev,
    flowTypical: Number.isFinite(checkObj?.flow_typical_l_min) ? checkObj.flow_typical_l_min : null,
    outdoorMean: Number.isFinite(checkObj?.outdoor_mean_c) ? checkObj.outdoor_mean_c : null,
  });

  let cols = "";
  hours.forEach(({ starts, modes, segments, gap, observed, isCycling }, i) => {
    const from = start + 3600 * i, to = from + 3600;
    const offsetChange = new Date(wall(from)).getTimezoneOffset() !== new Date(wall(to)).getTimezoneOffset();
    const span = offsetChange ? `${offsetStamp.format(wall(from))}–${offsetStamp.format(wall(to))}`
      : `${clock(from)}–${clock(to)}`;
    const countLabel = !gap || starts.length
      ? checkupCyclingCountPrefix(starts.length) + t("check.starts", starts.length) : "";
    const labels = CHECKUP_CYCLING_MODES.filter(([mode]) => modes.has(mode))
      .map(([mode, label]) => t(mode === "other" ? "check.cycling.unclear" : label));
    if (gap) labels.push(t(observed || starts.length ? "check.hour.gap" : "sys.nodata"));
    const value = starts.length || !gap ? starts.length : "";
    cols += `<button type="button" class="checkup-chart-col" data-bucket="${i}" data-span="${esc(span)}"` +
      (offsetChange ? " data-offset-change" : "") +
      (runEdges && observed ? " data-run-observed" : "") +
      ` tabindex="${i === 23 ? 0 : -1}" aria-pressed="false" aria-label="${esc([date.format(wall(from)), span, countLabel, ...labels].filter(Boolean).join(" · "))}">` +
      `<b${isCycling ? ' class="warn"' : ""}>${value}</b>${checkupCyclingFillHtml(segments)}</button>`;
  });
  const axis = [0, 6, 12, 18, 24].map(i => `<span>${esc(clock(start + i * 3600))}</span>`).join("");
  const legend = checkupCyclingLegendHtml();
  const total = readable.length || count
    ? t("check.cycling.timed_starts", checkupCyclingCountPrefix(count) + t("check.starts", count))
    : t("sys.nodata");
  let gridSvg = "", gridLabels = "";
  if (count > 0) {
    const yNum = v => 96 - v * 90 / count;
    const mag = 10 ** Math.floor(Math.log10(Math.max(1, count / 4)));
    const steps = [...new Set([0.1, 1, 10].flatMap(e =>
      [1, 2, 5].map(b => Math.round(b * mag * e))
    ))].filter(s => s >= 1).sort((a, b) => a - b);
    let chosen = null;
    for (const step of steps) {
      const ticks = [];
      let spaced = true;
      for (let v = step; v <= count; v += step) {
        const py = yNum(v);
        if (py < 6 || py > 86) continue;
        if (ticks.length && Math.abs(ticks[ticks.length - 1].py - py) < 17) {
          spaced = false;
          break;
        }
        ticks.push({ v, py });
      }
      if (!spaced || !ticks.length) continue;
      if (ticks.length >= 3 && ticks.length <= 4) { chosen = ticks; break; }
      if (!chosen || (ticks.length === 2 && chosen.length !== 2) ||
          (chosen.length === 1 && ticks.length > 1)) {
        chosen = ticks;
      }
    }
    if (chosen) {
      const intFmt = new Intl.NumberFormat(LANG, { maximumFractionDigits: 0 });
      for (const tick of chosen) {
        gridSvg += `<line class="vhist-grid" x1="0" y1="${tick.py.toFixed(2)}" x2="2400" y2="${tick.py.toFixed(2)}" vector-effect="non-scaling-stroke"/>`;
        gridLabels += `<span class="vhist-y-label num" style="top:${(tick.py * 0.96).toFixed(2)}px">${esc(intFmt.format(tick.v))}</span>`;
      }
    }
  }
  return `<div class="vhist checkup-cycling-chart checkup-cycling-timeline" role="group" aria-label="${esc(t("hist.aria", t("check.cycling")))}"` +
    ` data-cycling="${esc(scope)}"${hasContext ? ' data-has-context="true"' : ""}><div class="checkup-chart-total mono num">${esc(total)}</div>` +
    `<div class="checkup-chart-body${gridLabels ? " vhist-has-y" : ""}">` +
    (gridLabels ? `<div class="vhist-y checkup-chart-y" aria-hidden="true">${gridLabels}</div>` : "") +
    `<div class="checkup-chart-graph"><svg class="checkup-chart-plot" viewBox="0 0 2400 100" preserveAspectRatio="none" aria-hidden="true">${gridSvg}<path d="${path}"/></svg>` +
    `<div class="checkup-chart-cols">${cols}</div></div><div class="vhist-axis checkup-chart-axis">` +
    `<div class="checkup-chart-ticks">${axis}</div><span class="checkup-chart-span" aria-live="polite" hidden></span></div></div>` +
    `<div class="checkup-chart-legend">${legend}</div><div class="checkup-run-details" hidden></div></div>`;
}

function checkupCyclingChartHtml(c) {
  // History forget retires precise times independently of the diagnosis hour buckets.
  const source = S.status?.health?.source || "x10a";
  const scope = JSON.stringify([S.status?.boot_id, S.status?.history?.epoch, source, c?.hours_epoch, "timeline"]);
  if (cyclingTrace?.scope !== scope) cyclingTrace = null;
  let trace = c?.timeline;
  if (!trace && c && cyclingTrace) {
    const previous = cyclingTrace.trace;
    const uptime = S.status?.uptime_s || 0;
    const elapsed = Math.max(0, uptime - (previous.boot_s ?? previous.window_end_s));
    // A temporarily omitted snapshot carries no new readings. Move both anchors so
    // the chart advances but the wall time of each retained record stays the same.
    trace = {
      ...previous,
      ...(previous.boot_s !== undefined ? { boot_s: previous.boot_s + elapsed } : {}),
      window_end_s: previous.window_end_s + elapsed,
      unix_s: previous.unix_s + elapsed,
    };
  }
  if (trace) {
    const cachedCtx = trace !== c?.timeline;
    const mergedCheck = c ? {
      ...c,
      run_contexts: c.run_contexts ?? (cachedCtx ? cyclingTrace?.run_contexts : undefined),
      flow_typical_l_min: c.flow_typical_l_min ?? (cachedCtx ? cyclingTrace?.flow_typical_l_min : undefined),
    } : c;
    const key = JSON.stringify([LANG, scope, trace, mergedCheck?.run_contexts, mergedCheck?.flow_typical_l_min]);
    if (cyclingMarkup[0] === key) return cyclingMarkup[1];
    const timeline = checkupCyclingTimelineHtml(trace, scope, mergedCheck, source);
    if (timeline) {
      if (trace === c.timeline) {
        cyclingTrace = {
          scope, trace,
          run_contexts: c.run_contexts,
          flow_typical_l_min: c.flow_typical_l_min,
        };
      }
      cyclingMarkup = [key, timeline];
      return timeline;
    }
  }
  const hrs = Array.isArray(c?.hours) ? c.hours.slice(-24) : [];
  if (!hrs.length) return descParaHtml(esc(t("check.cycling.history_empty")));
  const identified = Number.isSafeInteger(c.hours_epoch) && hrs.every(h => Number.isSafeInteger(h?.bucket));
  // Only firmware bucket identities outlive a changing frame. Legacy snapshots can be explored,
  // but a pin must not jump to different evidence when that snapshot or its hour changes.
  const hourlyScope = JSON.stringify([S.status?.boot_id, source, identified ? c.hours_epoch :
    [Math.floor((S.status?.uptime_s || 0) / 3600), hrs]]);
  const key = JSON.stringify([LANG, hourlyScope, hrs]);
  if (cyclingMarkup[0] === key) return cyclingMarkup[1];
  const pad = 24 - hrs.length;
  let sumS = 0, sumR = 0, cols = "", hasObservation = false;
  const stamp = new Intl.DateTimeFormat(LANG, { month: "short", day: "numeric", hour: "2-digit",
    minute: "2-digit", timeZoneName: "shortOffset" });
  const duration = checkupCyclingDuration;
  const startsText = n => checkupCyclingCountPrefix(n) + t("check.starts", n);
  for (let i = 0; i < 24; i++) {
    const h = hrs[i - pad];
    if (!h || h.expired === true) {
      cols += `<span class="checkup-chart-col" aria-hidden="true" inert></span>`;
      continue;
    }
    const observed = Number.isInteger(h.observed_s) && h.observed_s >= 0 && h.observed_s <= 3600
      ? h.observed_s : 0;
    const s = h.starts > 0 ? Math.round(h.starts) : 0;
    const r = observed && h.run_s > 0 ? Math.min(observed, Math.round(h.run_s)) : 0;
    sumS += s;
    sumR += r;
    hasObservation ||= observed > 0;
    const n = 23 - i, dated = identified && Number.isSafeInteger(h.end_unix_s) &&
      h.end_unix_s > 0 && h.end_unix_s <= 8.64e12;
    const when = dated ? t(h.restored === true ? "check.hour.saved" : "check.hour.ending",
      stamp.format(h.end_unix_s * 1000))
      : n ? t("check.hour.earlier", n) : t("check.hour.latest");
    // Restored records may be short. Legacy slots cannot identify whether a record was restored.
    let possible = null;
    if (identified && h.restored !== true) {
      if (n) possible = 3600;
      else if (Number.isInteger(h.elapsed_s) && h.elapsed_s >= observed && h.elapsed_s <= 3600)
        possible = h.elapsed_s;
    }
    const missing = possible == null ? 0 : possible - observed;
    const valid = identified && [h.space_s, h.dhw_s].every(v => Number.isInteger(v) && v >= 0) &&
      h.space_s + h.dhw_s <= r;
    const space = valid ? h.space_s : 0, dhw = valid ? h.dhw_s : 0;
    const otherActive = r - space - dhw;
    const modes = [[space, "space", "mode.heat"], [dhw, "dhw", "mode.dhw"],
      [otherActive, "other", "check.fault_unknown"]].filter(([seconds]) => seconds > 0);
    const tip = [when, observed || s ? startsText(s) : t("sys.nodata")];
    if (observed) tip.push(duration(r));
    for (const [seconds, , label] of modes) tip.push(`${t(label)} ${duration(seconds)}`);
    tip.push(t("check.hour.coverage", duration(observed), possible == null ? "" : duration(possible)));
    const segments = [];
    if (space > 0) segments.push({ cat: "space", dur: space });
    if (dhw > 0) segments.push({ cat: "dhw", dur: dhw });
    const otherTotal = otherActive + (missing > 0 ? missing : (possible == null && !observed ? 1 : 0));
    if (otherTotal > 0) segments.push({ cat: "other", dur: otherTotal });
    cols += `<button type="button" class="checkup-chart-col"` +
      ` data-bucket="${identified ? h.bucket : i}" tabindex="${n ? -1 : 0}" aria-pressed="false"` +
      ` aria-label="${esc(tip.join(" · "))}"><b${s > 2 ? ' class="warn"' : ""}>${s || ""}</b>` +
      `${checkupCyclingFillHtml(segments)}</button>`;
  }
  let meta = hasObservation || sumS ? startsText(sumS) : t("sys.nodata");
  if (hasObservation) meta += ` · ${checkupDuration(sumR)}`;
  const legend = checkupCyclingLegendHtml();
  const html = `<div class="vhist checkup-cycling-chart" role="group" aria-label="${esc(t("hist.aria", t("check.cycling")))}"` +
    ` data-cycling="${esc(hourlyScope)}" data-tip="${esc(meta)}">` +
    `<div class="checkup-chart-cols">${cols}</div>` +
    `<div class="vhist-axis"><span>${esc(t("check.hour.earlier", 23))}</span><span>${esc(t("check.hour.latest"))}</span></div>` +
    `<div class="checkup-chart-legend">${legend}</div>` +
    `<div class="vhist-range mono num">${esc(meta)}</div><div class="checkup-run-details" hidden></div></div>`;
  cyclingMarkup = [key, html];
  return html;
}

function checkupFaultDuration(s) {
  const sec = Math.max(0, Math.round(Number(s) || 0));
  return sec < 60 ? dwellDuration(sec) : checkupDuration(sec);
}
function checkupFaultExactDuration(s) {
  const sec = Math.max(0, Math.round(Number(s) || 0));
  return sec >= 60 && sec < 3600 ? checkupCyclingDuration(sec) : checkupFaultDuration(sec);
}
function checkupFaultStateLabel(kind) {
  if (kind === "fault" || kind === "err") return t("enum.fault");
  if (kind === "caution") return t("check.fault_severity_caution");
  return t("enum.warning");
}
function checkupFaultUnitLabel(unit) {
  if (unit === "outdoor" || unit === "indoor" || unit === "both") return t(`check.fault_unit_${unit}`);
  return "";
}
function checkupFaultClock(unixS, ageS) {
  const u = Number(unixS);
  if (Number.isFinite(u) && u > 0) {
    return new Intl.DateTimeFormat(LANG, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).format(u * 1000);
  }
  const age = Number(ageS);
  return Number.isFinite(age) && age >= 0 ? t("check.fault_ago_short", checkupFaultDuration(age)) : t("sys.nodata");
}
function extractFaultEpisodes(timeline, sourceFresh) {
  const segs = Array.isArray(timeline?.segments) ? timeline.segments : [];
  const winEnd = Number(timeline?.window_end_s) > 0 ? Number(timeline.window_end_s) : 86400;
  const winStart = Math.max(0, winEnd - 86400);
  const obsEnd = Math.max(winStart, Math.min(winEnd, Number(timeline?.observed_end_s) || 0));
  const unixEnd = Number(timeline?.unix_s) > winEnd ? Number(timeline.unix_s) : 0;
  const isFaultSeg = k => k === "err" || k === "warn" || k === "caution";
  const toneMap = new Map();
  const spans = [];
  const episodes = [];
  const totals = new Map();

  if (segs.length && Number(segs[0]?.t) > winStart) {
    spans.push({ kind: "gap", startS: winStart, endS: Math.min(winEnd, Number(segs[0].t)) });
  }
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const startS = Math.max(winStart, Math.min(winEnd, Number(seg?.t) || 0));
    const nextT = i + 1 < segs.length ? Number(segs[i + 1]?.t) : obsEnd;
    const endS = Math.max(startS, Math.min(winEnd, Number.isFinite(nextT) ? nextT : obsEnd));
    if (!isFaultSeg(seg?.k)) {
      if (endS > startS) spans.push({ kind: seg?.k === "ok" ? "ok" : "gap", startS, endS });
      continue;
    }
    const code = String(seg.c || "?").trim() || "?";
    if (!toneMap.has(code)) toneMap.set(code, toneMap.size % 6);
    const tone = toneMap.get(code);
    const baseCode = String(seg.b || code.split("-")[0]).trim().toUpperCase();
    const lastEp = episodes[episodes.length - 1];
    const contiguous = lastEp && lastEp._lastIdx === i - 1 && lastEp.stopS === startS &&
      lastEp.kindKey === seg.k && lastEp.code === code && lastEp.unitRaw === (seg.u || "") &&
      lastEp.sub === (seg.sub || 0) && lastEp.sc === (seg.sc || "") && lastEp.sk === (seg.sk || "");
    let ep;
    if (contiguous) {
      ep = lastEp;
      ep._lastIdx = i;
      ep.stopS = endS;
      ep.durationS = Math.max(0, ep.stopS - ep.startS);
    } else {
      ep = {
        idx: episodes.length,
        _lastIdx: i,
        kindKey: seg.k,
        code,
        baseCode,
        meaning: faultCodeMeaning(baseCode),
        unitRaw: seg.u || "",
        sub: Number(seg.sub) || 0,
        sc: String(seg.sc || "").trim(),
        sk: String(seg.sk || "").trim(),
        tone,
        startS,
        stopS: endS,
        durationS: Math.max(0, endS - startS),
      };
      episodes.push(ep);
    }
    totals.set(code, (totals.get(code) || 0) + Math.max(0, endS - startS));
    spans.push({ kind: seg.k, startS, endS, code, baseCode, tone, epIdx: ep.idx });
  }
  if (obsEnd < winEnd && segs.length) {
    spans.push({ kind: "gap", startS: obsEnd, endS: winEnd });
  }
  for (const ep of episodes) {
    const atEnd = ep._lastIdx + 1 === segs.length;
    const isLive = atEnd && sourceFresh !== false && timeline?.live === true && (winEnd - obsEnd <= 300);
    ep.ongoing = isLive;
    ep.stopUnknown = !isLive && (!atEnd ? (segs[ep._lastIdx + 1]?.k !== "ok") : true);
    ep.startUnixS = unixEnd ? unixEnd - (winEnd - ep.startS) : 0;
    ep.endUnixS = !ep.ongoing && unixEnd ? unixEnd - (winEnd - ep.stopS) : 0;
    ep.startAgeS = Math.max(0, winEnd - ep.startS);
    ep.stopAgeS = Math.max(0, winEnd - ep.stopS);
  }
  return { episodes, spans, toneMap, totals, winStart, winEnd, obsEnd };
}
function faultSecNoteHtml(secCode, secState) {
  if (!secCode) return "";
  const m = faultCodeMeaning(secCode);
  const label = `${secCode}${m ? ` (${m})` : ""}` + (secState ? ` · ${checkupFaultStateLabel(secState)}` : "");
  return t("check.fault_secondary", label);
}
function checkupFaultDetailHtml(c, report = {}) {
  const stale = report?.source_fresh === false || c.reason === "source_stale";
  const isModbus = report?.source === "modbus";
  const timeline = c.timeline && Array.isArray(c.timeline.segments) ? c.timeline : null;
  const parsed = timeline ? extractFaultEpisodes(timeline, report?.source_fresh) : null;
  const toneFor = (code, kind) => {
    if (parsed && parsed.toneMap.has(code)) return parsed.toneMap.get(code);
    return (kind === "fault" || kind === "err") ? 0 : 1;
  };
  let heroHtml = "";
  if (c.latest && c.latest.code) {
    const lt = c.latest;
    const tone = toneFor(lt.code, lt.state);
    const meaning = faultCodeMeaning(lt.base_code || lt.code);
    const startAge = lt.ongoing ? lt.age_s : Number(lt.age_s || 0) + Number(lt.duration_s || 0);
    const startTxt = checkupFaultClock(lt.start_unix_s, startAge);
    const stopTxt = lt.ongoing ? t("check.fault_stop_ongoing")
                  : lt.stop_unknown ? t("check.fault_stop_unknown")
                  : checkupFaultClock(lt.end_unix_s, lt.age_s);
    const metaParts = [
      checkupFaultStateLabel(lt.state),
      checkupFaultUnitLabel(lt.unit),
      faultSecNoteHtml(lt.secondary_code, lt.secondary_state),
    ].filter(Boolean);
    const timeLine = `${t("check.cycling.run_start")}: ${startTxt} · ${t("check.cycling.run_stop")}: ${stopTxt} · ` +
      `${t("check.cycling.run_duration")}: ${checkupFaultExactDuration(lt.duration_s)}`;
    heroHtml = `<div class="checkup-fault-hero">` +
      `<div class="checkup-fault-hero-head">` +
      `<span class="fault-code-badge fault-tone-${tone}"><i class="fault-dot" aria-hidden="true"></i>${esc(lt.code)}</span>` +
      `<span class="checkup-fault-meaning">${esc(meaning)}</span>` +
      `</div>` +
      (metaParts.length ? `<div class="checkup-fault-meta">${esc(metaParts.join(" · "))}</div>` : "") +
      `<div class="checkup-fault-meta num">${esc(timeLine)}</div>` +
      (stale ? `<div class="checkup-fault-meta">${esc(t(isModbus ? "check.detail.source_stale_modbus" : "check.detail.source_stale"))}</div>` : "") +
      `</div>`;
  } else if (c.saved === 1) {
    heroHtml = `<div class="checkup-fault-hero"><div class="vdesc-p">${esc(t("check.fault_latched_only"))}</div></div>`;
  } else if (c.verdict === "ok" && c.active === 0) {
    const okMsg = Number.isFinite(c.observed_s) && c.observed_s > 0
      ? t("check.fault_hero_ok", checkupDuration(c.observed_s)) : t("check.fault_none");
    heroHtml = `<div class="checkup-fault-hero"><div class="vdesc-p">${esc(okMsg)}</div></div>`;
  } else {
    const statusKey = checkupStatusKey(c);
    const msg = statusKey === "collecting"
      ? (c.required_s > 0 ? t("check.detail.collecting", checkupDuration(c.observed_s), checkupDuration(c.required_s))
                          : t("check.detail.collecting_unknown"))
      : t(checkupDetailKey(c, statusKey));
    const staleNote = stale ? ` ${t(isModbus ? "check.detail.source_stale_modbus" : "check.detail.source_stale")}` : "";
    heroHtml = `<div class="checkup-fault-hero"><div class="vdesc-p"><span class="vdesc-n">${esc(checkupStatusText(c))}</span> — ${esc(msg + staleNote)}</div></div>`;
  }

  let chartHtml = "";
  let tableHtml = "";
  if (parsed && parsed.spans.length) {
    const validCodes = new Set(parsed.toneMap.keys());
    for (const active of [...S.faultCodes]) if (!validCodes.has(active)) S.faultCodes.delete(active);
    const validEpSet = new Set(parsed.episodes.map(ep => String(ep.idx)));
    if (S.faultSnapKeys) {
      for (const k of [...S.faultSnapKeys]) if (!validEpSet.has(k)) S.faultSnapKeys.delete(k);
      if (!S.faultSnapKeys.size) S.faultSnapKeys = null;
    }
    const hasFilter = S.faultCodes.size > 0 || (S.faultSnapKeys && S.faultSnapKeys.size > 0);
    const pct = v => (v / 864).toFixed(4) + "%";
    const segsHtml = parsed.spans.map((sp) => {
      const left = pct(sp.startS - parsed.winStart);
      const width = pct(sp.endS - sp.startS);
      if (sp.kind === "gap") {
        const msg = `${t("check.fault_gap_label")} · ${checkupFaultExactDuration(sp.endS - sp.startS)}`;
        return `<span class="vhist-state-gap" style="left:${left};width:${width}" data-fault-tip="${esc(msg)}"></span>`;
      }
      if (sp.kind === "ok") {
        const msg = `${t("check.fault_ok_label")} · ${checkupFaultExactDuration(sp.endS - sp.startS)}`;
        return `<span class="vhist-state-ok" style="left:${left};width:${width}" data-fault-tip="${esc(msg)}"></span>`;
      }
      const ep = parsed.episodes[sp.epIdx];
      const match = !hasFilter || S.faultCodes.has(sp.code) || S.faultSnapKeys?.has(String(sp.epIdx));
      const snapped = S.faultSnapKeys?.has(String(sp.epIdx));
      const tip = `${sp.code} (${ep.meaning}) · ${checkupFaultExactDuration(sp.endS - sp.startS)}`;
      return `<span class="vhist-state-seg fault-tone-${sp.tone}${match ? " is-match" : ""}${snapped ? " is-snapped" : ""}"` +
        ` data-fault-seg="${sp.epIdx}" data-fault-code="${esc(sp.code)}" data-fault-tip="${esc(tip)}"` +
        ` style="left:${left};width:${width}"></span>`;
    }).join("");
    const chipsHtml = parsed.toneMap.size
      ? `<div class="checkup-fault-chips">` +
        [...parsed.toneMap.entries()].map(([code, tone]) => {
          const pressed = S.faultCodes.has(code);
          const tot = parsed.totals.get(code) || 0;
          return `<button type="button" class="fault-chip fault-tone-${tone}" data-fault-chip="${esc(code)}"` +
            ` aria-pressed="${pressed ? "true" : "false"}">` +
            `<i class="fault-dot" aria-hidden="true"></i><span class="mono">${esc(code)}</span>` +
            `<span class="num">· ${esc(checkupFaultDuration(tot))}</span></button>`;
        }).join("") + `</div>`
      : "";
    const axisHtml = `<div class="vhist-axis"><span>${esc(t("check.hour.earlier", 24))}</span><span>${esc(t("check.hour.latest"))}</span></div>`;
    const defaultTip = parsed.episodes.length ? "" : t("check.fault_none");
    chartHtml = `<div class="checkup-fault-chart${hasFilter ? " is-filtered" : ""}" role="group" aria-label="${esc(t("hist.aria", t("check.fault")))}">` +
      `<div class="vhist-state-track checkup-fault-track" tabindex="0">${segsHtml}</div>` +
      axisHtml +
      `<div class="checkup-fault-readout num" data-fault-default="${esc(defaultTip)}">${esc(defaultTip)}</div>` +
      chipsHtml + `</div>`;

    if (parsed.episodes.length) {
      const rows = parsed.episodes.slice().reverse().map((ep) => {
        const show = hasFilter && (S.faultCodes.has(ep.code) || S.faultSnapKeys?.has(String(ep.idx)));
        const snapped = S.faultSnapKeys?.has(String(ep.idx));
        const startStr = checkupFaultClock(ep.startUnixS, ep.startAgeS);
        const stopStr = ep.ongoing ? t("check.fault_stop_ongoing")
                      : ep.stopUnknown ? t("check.fault_stop_unknown")
                      : checkupFaultClock(ep.endUnixS, ep.stopAgeS);
        const sub = ep.sc ? `<span class="checkup-fault-sub">${esc(faultSecNoteHtml(ep.sc, ep.sk))}</span>` : "";
        return `<tr data-fault-row-ep="${ep.idx}" data-fault-code="${esc(ep.code)}"` +
          `${snapped ? ' class="is-snapped"' : ""}${show ? "" : " hidden"}>` +
          `<td class="mono"><span class="fault-tone-${ep.tone}"><i class="fault-dot" aria-hidden="true"></i> ${esc(ep.code)}</span></td>` +
          `<td>${esc(ep.meaning)}${sub}</td>` +
          `<td class="num">${esc(startStr)}</td>` +
          `<td class="num">${esc(stopStr)}</td>` +
          `<td class="num">${esc(checkupFaultExactDuration(ep.durationS))}</td></tr>`;
      }).join("");
      tableHtml = `<div class="checkup-fault-table-wrap"${hasFilter ? "" : " hidden"}>` +
        `<table class="checkup-fault-table"><thead><tr>` +
        `<th>${esc(t("check.fault_col_code"))}</th>` +
        `<th>${esc(t("check.fault_col_meaning"))}</th>` +
        `<th>${esc(t("check.cycling.run_start"))}</th>` +
        `<th>${esc(t("check.cycling.run_stop"))}</th>` +
        `<th>${esc(t("check.cycling.run_duration"))}</th>` +
        `</tr></thead><tbody>${rows}</tbody></table></div>`;
    }
  }
  const copy = modelDescriptionCopy("health_fault");
  const what = copy ? copy[0] : MODEL_DESCRIPTIONS.health_fault.what;
  return `<div class="checkup-fault-panel" data-checkup-fault>${heroHtml}${chartHtml}${tableHtml}` +
    `<p class="vdesc-p checkup-fault-boundary">${esc(what)}</p></div>`;
}
function syncCheckupFaultPanel(panel) {
  if (!panel) return;
  const hasFilter = S.faultCodes.size > 0 || (S.faultSnapKeys && S.faultSnapKeys.size > 0);
  const chart = panel.querySelector(".checkup-fault-chart");
  if (chart) {
    chart.classList.toggle("is-filtered", !!hasFilter);
    for (const seg of chart.querySelectorAll("[data-fault-seg]")) {
      const ep = seg.dataset.faultSeg;
      const code = seg.dataset.faultCode;
      seg.classList.toggle("is-match", !hasFilter || S.faultCodes.has(code) || !!S.faultSnapKeys?.has(ep));
      seg.classList.toggle("is-snapped", !!S.faultSnapKeys?.has(ep));
    }
    for (const chip of chart.querySelectorAll("button.fault-chip[data-fault-chip]")) {
      chip.setAttribute("aria-pressed", S.faultCodes.has(chip.dataset.faultChip) ? "true" : "false");
    }
  }
  const wrap = panel.querySelector(".checkup-fault-table-wrap");
  if (wrap) {
    wrap.hidden = !hasFilter;
    for (const tr of wrap.querySelectorAll("tr[data-fault-row-ep]")) {
      const ep = tr.dataset.faultRowEp;
      const code = tr.dataset.faultCode;
      const show = hasFilter && (S.faultCodes.has(code) || !!S.faultSnapKeys?.has(ep));
      tr.hidden = !show;
      tr.classList.toggle("is-snapped", !!S.faultSnapKeys?.has(ep));
    }
  }
}

// Hydronic evidence is an independent dated population with its own method and identity.
function checkupHydronicKnown(h) {
  return h?.method === 2 && h.confirmed === true && h.dated === true &&
    typeof h.first_evidence_unix_s === "number" && Number.isFinite(h.first_evidence_unix_s) &&
    h.first_evidence_unix_s >= 0 && typeof h.last_evidence_unix_s === "number" &&
    Number.isFinite(h.last_evidence_unix_s) && h.last_evidence_unix_s >= h.first_evidence_unix_s &&
    h.last_evidence_unix_s <= 8640000000000;
}

function checkupFlowReport(checkOverride = null, reportOverride = null) {
  if (!checkOverride) {
    if (S.status?.diagnostics?.enabled !== true || S.otaCached || S.transportUnavailable === "status")
      return null;
  }
  const health = reportOverride || S.status?.health;
  if (health?.persist === "unknown" || (!checkOverride && !Array.isArray(health?.checks))) return null;
  const reported = checkOverride || health.checks.find(c => c?.id === "flow");
  if (!reported) return null;
  // The selected minimum has its own source. The older fields belong to the active checkup.
  const activeSource = health?.source || S.status?.diagnostics?.effective_source || "x10a";
  const heating = reported.hydronic;
  const selected = reported.heating_minimum;
  const hasSelected = Object.prototype.hasOwnProperty.call(reported, "heating_minimum");
  if (hasSelected && !["observed", "collecting", "unsupported"].includes(selected?.reason)) return null;
  const source = hasSelected ? selected.source : activeSource;
  if (source !== "x10a" && source !== "modbus") return null;
  let value, w, unsupported;
  if (hasSelected) {
    if (selected.reason === "observed") value = selected.min_l_min;
    w = selected.minimum_windows;
    unsupported = selected.reason === "unsupported";
  } else {
    if (source === "x10a" && checkupHydronicKnown(heating) &&
        Number.isSafeInteger(heating.samples) && heating.samples > 0)
      value = heating.flow_l_min?.min;
    w = reported.minimum_windows;
    unsupported = source !== "x10a" || heating?.reason === "unsupported";
  }
  const minimum = Number.isFinite(value) && value > 0 ? value : null;
  const windows = minimum !== null && Number.isSafeInteger(w?.t0) && w.t0 >= 0 &&
    w.t0 % 3600 === 0 && w.t0 <= 8640000000000 - 86400 && w.slot_s === 300 &&
    Array.isArray(w.hour_masks) && w.hour_masks.length === 24 &&
    w.hour_masks.every(mask => Number.isInteger(mask) && mask >= 0 && mask <= 0xfff)
    ? w : null;
  const locationsMissing = minimum !== null &&
    (!windows || windows.locations_missing === true || !windows.hour_masks.some(Boolean));
  const a = activeSource === "x10a" && reported.water_agreement && typeof reported.water_agreement === "object" &&
    reported.water_agreement.method === 2 ? reported.water_agreement : null;
  const agreement = a ? {
    known: checkupHydronicKnown(heating),
    fresh: heating?.current === true && heating?.confirmed === true,
    saturated: heating?.population_saturated === true,
    data: a,
  } : null;
  return { source, minimum, windows, locationsMissing, unsupported, agreement };
}

function checkupWaterAgreementHtml(agreement) {
  const a = agreement?.data;
  if (!a || typeof a !== "object" || a.method !== 2) return "";
  const { known, fresh, saturated } = agreement;
  const alabels = t("check.hydronic.agree_labels").split("|");
  const areasons = t("check.hydronic.agree_reasons").split("|");
  const alimits = t("check.hydronic.agree_limits").split("|");
  const ameta = t("check.hydronic.agree_meta").split("|");
  const nd = t("sys.nodata");
  const num = n => typeof n === "number" && Number.isFinite(n);
  const cnt = n => num(n) && Number.isSafeInteger(n) && n >= 0;
  const fmt = (n, p = 3) => n.toLocaleString(LANG, { maximumFractionDigits: p });
  const apre = saturated || (cnt(a.population_limitations_mask) && (a.population_limitations_mask & 4)) ? "≥" : "";
  const aval = n => known && cnt(n) ? apre + fmt(n) : nd;
  const adur = n => known && num(n) && n >= 0 ? apre + t("hist.duration_sec", fmt(n, 6)) : nd;
  const rng = (r, n, u) => known && cnt(n) && n > 0 && r && [r.min, r.mean, r.max].every(num)
    ? t("service.metric.range", fmt(r.min), fmt(r.mean), fmt(r.max), u) : nd;
  const pairText = (pair) => {
    if (!pair || (pair.supported !== true && !(known && cnt(pair.samples) && pair.samples > 0)))
      return nd;
    if (!known || !cnt(pair.samples)) return nd;
    return `${rng(pair.delta_k, pair.samples, "K")} · ${adur(pair.qualified_s)} · ${aval(pair.windows)} ${ameta[0]} · ${aval(pair.samples)} ${ameta[1]}`;
  };
  const sr = k => t(`service.reason.${k}`);
  const acode = Number.isInteger(a.reason_code) && a.reason_code >= 0 && a.reason_code <= 19 ? a.reason_code : -1;
  const areason = [
    t("check.status.ok"), sr("unsupported_profile"), t("conn.disabled"), t("conn.offline"),
    sr("missing_fresh_signal"), nd, t("hist.pump_inactive"),
    areasons[0], areasons[1], areasons[2], sr("defrost"), areasons[3],
    t("service.state.waiting"), areasons[4], sr("poll_gap"), nd,
    nd, nd, nd, t("conn.disabled"),
  ][acode];
  const acur = fresh || [1, 2, 3, 14, 15, 16, 17, 18, 19].includes(acode) ? areason || nd : nd;
  const asettle = fresh && acode === 12 && num(a.settling_remaining_s) &&
    a.settling_remaining_s > 0 && a.settling_remaining_s <= 600
    ? ` ${t("hist.duration_sec", fmt(a.settling_remaining_s))}` : "";
  const aflags = m => cnt(m) && m <= 7
    ? [alimits[0], alimits[1]].filter((_, i) => m & (1 << i)).join(" · ") : nd;
  const rowHtml = (label, value) =>
    `<p><span class="vdesc-n">${esc(label)}:</span> <span class="num">${esc(value)}</span></p>`;
  const statusText = [acur + asettle, fresh ? aflags(a.current_limitations_mask) : ""].filter(Boolean).join(" · ");
  const popLim = known ? aflags(a.population_limitations_mask) : "";
  return rowHtml(alabels[0], pairText(a.r1_r4)) +
    rowHtml(alabels[1], pairText(a.r2_r1)) +
    rowHtml(alabels[2], statusText) +
    (popLim ? rowHtml(alabels[3], popLim) : "") +
    `<p>${esc(ameta[2])}</p>`;
}

function checkupDiagnosisResultHtml(label, value) {
  return `<div class="checkup-diagnosis-result"><span>${esc(label)}</span>` +
    `<strong class="num">${esc(value)}</strong></div>`;
}

function checkupFlowBriefHtml({ source, minimum, locationsMissing, unsupported, agreement }) {
  const name = source === "modbus" ? "Modbus" : "X10A";
  const head = minimum === null
    ? `<p>${esc(t(unsupported ? "check.flow.unavailable" : "check.flow.waiting"))}</p>`
    : checkupDiagnosisResultHtml(`${t("check.flow.lowest")} · ${name}`, `${histFmt1(minimum)} l/min`) +
      `<p>${esc(t("check.flow.runup"))}</p>` +
      (locationsMissing ? `<p>${esc(t("check.flow.locations_missing"))}</p>` : "");
  return head + checkupWaterAgreementHtml(agreement);
}

const HEATER_HIGH_SIGNAL_CONTEXTS = ["emergency", "error", "quiet_mild_heating"];
const HEATER_CONTEXT_TIE_BREAK = [
  "defrost_recovery", "dhw_route", "compressor_off", "silent", "cold_outdoor", "mild_outdoor",
];
const HEATER_CONTEXT_CATEGORIES = [
  "emergency", "error", "defrost_recovery", "dhw_route", "silent",
  "cold_outdoor", "mild_outdoor", "compressor_off", "quiet_mild_heating",
];

function checkupHeaterReport(which, checkOverride = null, reportOverride = null) {
  if (which !== "buh" && which !== "bsh") return null;
  if (!checkOverride) {
    if (S.status?.diagnostics?.enabled !== true || S.otaCached || S.transportUnavailable === "status")
      return null;
  }
  const health = reportOverride || S.status?.health;
  if (health?.persist === "unknown" || (!checkOverride && !Array.isArray(health?.checks))) return null;
  const c = checkOverride || health.checks.find(x => x?.id === "heater");
  const source = health?.source || S.status?.diagnostics?.effective_source || "x10a";
  if (!c || (source !== "x10a" && source !== "modbus")) return null;

  const seconds = c[`${which}_s`];
  const legacyMinutes = c[`${which}_min`];
  const runtimeText = checkupHeaterRuntime(seconds, legacyMinutes) || null;
  const isZero = runtimeText !== null &&
    ((Number.isFinite(seconds) && seconds === 0) || (seconds == null && legacyMinutes === 0));
  const observedS = Number.isFinite(c[`${which}_observed_s`]) && c[`${which}_observed_s`] >= 0
    ? c[`${which}_observed_s`] : null;
  const stale = health.source_fresh === false || c.reason === "source_stale";
  const ctxObj = source === "x10a" && c.context && typeof c.context === "object" && !Array.isArray(c.context)
    ? c.context : null;
  const ctxConfirmed = ctxObj?.confirmed === true;
  const ch = ctxConfirmed && ctxObj[which] && typeof ctxObj[which] === "object" && !Array.isArray(ctxObj[which])
    ? ctxObj[which] : null;
  const unsupported = c.verdict === "unavailable" || (source === "modbus" && which === "buh") ||
    (runtimeText === null && ch?.supported === false);
  const archiveIncomplete = ctxConfirmed && (ctxObj.archive_incomplete === true ||
    ctxObj.storage_loss === true || (Number.isFinite(ctxObj.dropped) && ctxObj.dropped > 0));
  const saturated = ch?.supported === true && ch.saturated === true;
  const quietMildNotice = ch?.supported === true && ch.quiet_mild_notice === true;

  const activeContexts = [];
  if (ch?.supported === true && ch.categories && typeof ch.categories === "object") {
    for (let index = 0; index < HEATER_CONTEXT_CATEGORIES.length; index++) {
      const id = HEATER_CONTEXT_CATEGORIES[index];
      const v = ch.categories[id];
      if (!v || typeof v !== "object" || v.supported !== true) continue;
      const hasPosS = Number.isFinite(v.positive_s) && v.positive_s > 0;
      const hasPosSamples = Number.isFinite(v.positive_samples) && v.positive_samples > 0;
      if (!hasPosS && !hasPosSamples) continue;
      const positiveS = Number.isFinite(v.positive_s) && v.positive_s >= 0 ? v.positive_s : null;
      const subSecond = !saturated && v.positive_s === 0 && hasPosSamples;
      activeContexts.push({ id, index, positiveS, subSecond });
    }
    activeContexts.sort((a, b) => {
      const ha = HEATER_HIGH_SIGNAL_CONTEXTS.indexOf(a.id);
      const hb = HEATER_HIGH_SIGNAL_CONTEXTS.indexOf(b.id);
      if (ha !== -1 || hb !== -1) {
        if (ha === -1) return 1;
        if (hb === -1) return -1;
        return ha - hb;
      }
      const pa = a.positiveS ?? -1;
      const pb = b.positiveS ?? -1;
      if (pa !== pb) return pb - pa;
      return HEATER_CONTEXT_TIE_BREAK.indexOf(a.id) - HEATER_CONTEXT_TIE_BREAK.indexOf(b.id);
    });
  }
  const topContexts = activeContexts.slice(0, 3);
  const hasOnNoCategory = ch?.supported === true && topContexts.length === 0 &&
    ((Number.isFinite(ch.on_s) && ch.on_s > 0) || (Number.isFinite(ch.on_samples) && ch.on_samples > 0));

  return {
    which,
    source,
    runtimeText,
    isZero,
    observedS,
    stale,
    unsupported,
    archiveIncomplete,
    saturated,
    quietMildNotice,
    activeContexts: topContexts,
    hasOnNoCategory,
  };
}

function checkupHeaterBriefHtml(heater) {
  if (!heater) return "";
  const sourceLabel = heater.source === "modbus" ? "Modbus" : "X10A";
  if (heater.unsupported) return `<p>${esc(t("check.heater_insp.unavailable"))}</p>`;
  if (heater.runtimeText === null && heater.activeContexts.length === 0 && !heater.hasOnNoCategory) {
    const notes = [];
    if (heater.archiveIncomplete) notes.push(t("check.heater_insp.archive_incomplete"));
    if (heater.stale) notes.push(t("check.heater_insp.stale"));
    return `<p>${esc(t("check.heater_insp.waiting"))}</p>` +
      (notes.length ? `<p>${esc(notes.join(" "))}</p>` : "");
  }
  const head = heater.runtimeText !== null
    ? checkupDiagnosisResultHtml(`${t("check.heater_insp.runtime")} · ${sourceLabel}`, heater.runtimeText)
    : "";
  const catLabels = t("check.heater_context.categories").split("|");
  const activeListText = heater.activeContexts.map(item => {
    const label = catLabels[item.index] || item.id;
    const durText = item.subSecond ? "<1 s"
      : Number.isFinite(item.positiveS) ? `${heater.saturated ? "≥" : ""}${checkupDuration(item.positiveS)}`
      : t("sys.nodata");
    return `${label} (${durText})`;
  }).join(", ");
  let primary;
  if (heater.isZero && heater.activeContexts.length === 0 && !heater.hasOnNoCategory) {
    primary = heater.observedS != null
      ? t("check.heater_insp.zero_cov", checkupDuration(heater.observedS))
      : t("check.heater_insp.zero");
  } else if (heater.activeContexts.length > 0) {
    primary = t("check.heater_insp.active_ctx", activeListText) +
      (heater.quietMildNotice ? ` ${t("check.heater_context.notice")}` : "");
  } else if (heater.hasOnNoCategory) {
    primary = heater.observedS != null
      ? t("check.heater_insp.active_unclassified_cov", checkupDuration(heater.observedS))
      : t("check.heater_insp.active_unclassified");
  } else {
    primary = heater.observedS != null
      ? t("check.heater_insp.active_cov", checkupDuration(heater.observedS))
      : t("check.heater_insp.active");
  }
  const p1Parts = [primary];
  if (heater.archiveIncomplete) p1Parts.push(t("check.heater_insp.archive_incomplete"));
  if (heater.stale) p1Parts.push(t("check.heater_insp.stale"));
  return head +
    `<p>${esc(p1Parts.join(" "))}</p>` +
    `<p>${esc(t("check.heater_insp.limit"))}</p>`;
}

function checkupLimitDeficitHtml(c) {
  const s = c.limit_deficit;
  if (!s || typeof s !== "object" || Array.isArray(s)) return "";
  const splitSegs = (key, count) => {
    const raw = t(key);
    const parts = typeof raw === "string" ? raw.split("|") : [];
    return parts.length === count ? parts : null;
  };
  const states = splitSegs("check.heater_context.states", 9);
  const cols = splitSegs("check.limit_deficit.columns", 3);
  const chLabels = splitSegs("check.limit_deficit.channels", 9);
  const totLabels = splitSegs("check.limit_deficit.totals", 10);
  const notices = splitSegs("check.limit_deficit.notices", 2);
  if (!states || !cols || !chLabels || !totLabels || !notices) return "";

  const chIds = ["drop_discharge", "drop_inv_current", "drop_hp", "drop_lp", "drop_fin",
    "drop_other", "silent_mode", "low_noise", "power_limit"];
  const chans = s.channels && typeof s.channels === "object" && !Array.isArray(s.channels)
    ? s.channels : {};
  const hasAnyLimiter = chIds.some(id => chans[id]?.supported === true);
  const hasDeficit = s.deficit_supported === true;
  const sat = s.saturated === true;

  const state = [];
  if (s.confirmed !== true) state.push(states[0]);
  if (s.dated !== true) state.push(states[1]);
  if (s.coverage_partial === true) state.push(states[2]);
  const droppedLabel = Number.isFinite(s.dropped) && s.dropped > 0
    ? ` (≥${s.dropped.toLocaleString(LANG)})` : "";
  if (s.archive_incomplete === true || s.storage_loss === true || s.dropped > 0)
    state.push(states[5] + droppedLabel);
  else if (s.restore_pending === true) state.push(states[3]);
  if (s.persistence_pending === true) state.push(states[4]);
  if (s.clock_uncertain === true) state.push(states[6]);
  if (sat) state.push(states[7]);
  if (!hasDeficit && !hasAnyLimiter && s.confirmed === true) state.push(states[8]);

  const title = descParaHtml(`<span class="vdesc-n">${esc(t("check.limit_deficit.title"))}</span>`);
  const status = state.length ? descParaHtml(esc(state.join(" · "))) : "";
  if (s.confirmed !== true || (!hasDeficit && !hasAnyLimiter))
    return title + status + descParaHtml(esc(t("check.limit_deficit.limits")));

  const num = (n, unit = " s") => Number.isFinite(n) && n >= 0
    ? `${sat ? "≥" : ""}${Math.floor(n).toLocaleString(LANG)}${unit}` : t("sys.nodata");
  const temp = n => Number.isFinite(n) ? `${n.toLocaleString(LANG, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} °C` : t("sys.nodata");
  const pair = (act, evalS, cnt) => (act ?? evalS ?? cnt) == null ? t("sys.nodata")
    : `${!sat && act === 0 && Number.isFinite(cnt) && cnt > 0 ? "<1 s" : num(act)} / ${num(evalS)} · ${num(cnt, "")}`;
  const row = (l, a, b = "") => `<tr><th scope="row">${esc(l)}</th><td>${esc(a)}</td><td>${esc(b)}</td></tr>`;

  const stepsMask = Number.isInteger(s.power_limit_steps_mask) && s.power_limit_steps_mask > 0
    ? [0, 1, 2, 3].filter(b => (s.power_limit_steps_mask & (1 << b)) !== 0).map(b => `S${b + 1}`).join("+")
    : (chans.power_limit?.supported ? "—" : states[8]);
  const summaryRows = [
    row(totLabels[0], hasDeficit ? num(s.space_heating_s) : states[8]),
    row(totLabels[1], hasDeficit ? num(s.settled_s) : states[8]),
    row(totLabels[2], hasDeficit ? num(s.deficit_s) : states[8], hasDeficit ? num(s.deficit_samples, "") : ""),
    row(totLabels[3], hasDeficit ? num(s.max_consecutive_deficit_s) : states[8]),
    row(totLabels[4], hasDeficit && hasAnyLimiter ? num(s.any_limiter_deficit_s) : states[8]),
    row(totLabels[5], hasDeficit && hasAnyLimiter ? num(s.unthrottled_deficit_s) : states[8]),
    row(totLabels[6], hasDeficit ? num(s.unknown_limiter_deficit_s) : states[8]),
    row(totLabels[7], hasDeficit ? temp(s.min_deviation_c) : states[8]),
    row(totLabels[8], hasAnyLimiter ? `${num(s.limiter_observed_s)} / ${num(s.limiter_complete_s)}` : states[8]),
    row(totLabels[9], stepsMask),
  ].join("");

  const channelRows = chIds.map((id, k) => {
    const ch = chans[id];
    if (ch?.supported !== true) return row(chLabels[k], ch?.supported === false ? states[8] : t("sys.nodata"), "");
    return row(chLabels[k], pair(ch.active_s, ch.evaluable_s, ch.active_samples),
      hasDeficit ? pair(ch.overlap_deficit_s, ch.evaluable_deficit_s, ch.overlap_deficit_samples) : states[8]);
  }).join("");

  const table = `<table class="heater-context"><thead><tr><th scope="col">${esc(cols[0])}</th>` +
    `<th scope="col">${esc(cols[1])}</th><th scope="col">${esc(cols[2])}</th></tr></thead>` +
    `<tbody>${summaryRows}${channelRows}</tbody></table>`;
  const noticeHtml = (s.deficit_notice === true ? descParaHtml(esc(notices[0])) : "") +
    (s.limited_deficit_notice === true ? descParaHtml(esc(notices[1])) : "");
  return title + status + table + noticeHtml +
    descParaHtml(esc(t("check.limit_deficit.rule"))) +
    descParaHtml(esc(t("check.limit_deficit.limits")));
}

function checkupStatusKey(c) {
  const verdict = typeof c === "string" ? c : c?.verdict;
  if (verdict === "ok" && c?.evidence === "observation") return "observation";
  if (verdict === "ok" && c?.evidence === "experimental") return "experimental";
  return ["ok", "info", "warn", "collecting", "unavailable"].includes(verdict)
    ? verdict : "unavailable";
}

function checkupStatusText(c) {
  return t(`check.status.${checkupStatusKey(c)}`);
}

function checkupDhwHasRate(c) {
  return c.verdict !== "unavailable" && c.blocked !== true &&
         Number.isFinite(c.max_k_h) && c.max_k_h >= 0 &&
         Number.isFinite(c.windows) && c.windows >= 1;
}

// Timed DHW windows are separate from the persisted diagnosis totals. No scalar, journal
// bucket or previous browser snapshot can reconstruct exact evidence.
function checkupDhwTimeline(c) {
  const trace = c?.timeline;
  const uint = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
  if (!trace || !uint(trace.epoch) || !trace.epoch || !uint(trace.window_end_s) ||
      !uint(trace.since_s) || trace.since_s > trace.window_end_s ||
      !(trace.observed_end_s === null || (uint(trace.observed_end_s) &&
        trace.observed_end_s >= trace.since_s && trace.observed_end_s <= trace.window_end_s)) ||
      (trace.unix_s != null && (!uint(trace.unix_s) || !trace.unix_s)) ||
      typeof trace.live !== "boolean" || (trace.live && trace.observed_end_s === null) ||
      !Array.isArray(trace.windows) || trace.windows.length > 24)
    return null;
  let end = trace.since_s;
  for (const w of trace.windows) {
    if (!w || !uint(w.start_s) || !uint(w.end_s) || w.start_s < end ||
        w.end_s - w.start_s < 3600 || w.end_s - w.start_s > 3631 ||
        w.end_s <= trace.window_end_s - 86400 || w.end_s > trace.window_end_s ||
        !Number.isFinite(w.rate_k_h) || w.rate_k_h < 0 ||
        !uint(w.observed_s) || w.observed_s > w.end_s - w.start_s ||
        typeof w.pump_marker !== "boolean" || typeof w.draw_marker !== "boolean" ||
        (w.circulation !== undefined && !["unknown", "on", "off", "off_settled"].includes(w.circulation))) return null;
    end = w.end_s;
  }
  return trace;
}

function checkupDhwReport(checkOverride = null, reportOverride = null) {
  if (!checkOverride) {
    if (S.status?.diagnostics?.enabled !== true || S.otaCached || S.transportUnavailable === "status")
      return null;
  }
  const health = reportOverride || S.status?.health;
  if (health?.persist === "unknown" || (!checkOverride && !Array.isArray(health?.checks))) return null;
  const c = checkOverride || health.checks.find(c => c?.id === "dhw_loss");
  const source = health?.source || S.status?.diagnostics?.effective_source || "x10a";
  if (!c || (source !== "x10a" && source !== "modbus")) return null;
  const hasRate = checkupDhwHasRate(c);
  const maxRate = hasRate ? c.max_k_h : null;
  const timeline = checkupDhwTimeline(c);
  const blocked = c.blocked === true;
  const unsupported = c.verdict === "unavailable";
  const stale = health?.source_fresh === false || c.reason === "source_stale" ||
    (timeline ? !timeline.live : false);
  const circ = S.status?.circulation_source;
  const nonNegInt = n => Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  return {
    source, maxRate, timeline, blocked, unsupported, stale,
    windows: nonNegInt(c.windows),
    highWindows: nonNegInt(c.high_windows),
    highWithPump: nonNegInt(c.high_with_pump),
    highPumpOff: nonNegInt(c.high_pump_off),
    circOnS: nonNegInt(c.circulation_on_s),
    circKnownS: nonNegInt(c.circulation_known_s),
    circConfigured: circ?.configured === true,
    circName: typeof circ?.name === "string" ? circ.name.trim() : "",
  };
}

function checkupDhwCoolingExplanation(w) {
  const parts = [t(w.draw_marker ? "check.dhw.shape_step" : "check.dhw.shape_steady")];
  if (w.circulation === "on") parts.push(t("check.dhw.circ_on"));
  else if (w.circulation === "off_settled") parts.push(t("check.dhw.circ_off"));
  parts.push(t(w.pump_marker ? "check.dhw.pump_on" : "check.dhw.pump_off"));
  return parts.join(" ");
}

function checkupDhwBriefHtml(dhw, hasVisibleBands) {
  if (!dhw) return "";
  const sourceLabel = dhw.source === "modbus" ? "Modbus" : "X10A";
  if (dhw.maxRate !== null) {
    let summary = "";
    if (dhw.highWindows > 0) {
      let line = t("check.dhw.summary_phases", dhw.highWindows.toLocaleString(LANG));
      if (dhw.circConfigured && dhw.circKnownS > 0) {
        const label = dhw.circName ? `${t("check.dhw.circ_label")} (${dhw.circName})` : t("check.dhw.circ_label");
        if (dhw.highWithPump > 0) {
          line += " " + t("check.dhw.summary_circ_on", label,
            dhw.highWithPump.toLocaleString(LANG), dhw.highWindows.toLocaleString(LANG));
        } else if (dhw.highPumpOff > 0) {
          line += " " + t("check.dhw.summary_circ_off", label);
        }
      }
      summary = `<p>${esc(line)}</p>`;
    }
    return checkupDiagnosisResultHtml(`${t("check.dhw.maximum")} · ${sourceLabel}`, `${checkupFmt1(dhw.maxRate)} °C/h`) +
      summary +
      (dhw.maxRate >= 0.8 && !hasVisibleBands ? `<p>${esc(t("check.dhw.locations_missing"))}</p>` : "") +
      (dhw.stale ? `<p>${esc(t("check.dhw.stale"))}</p>` : "");
  }
  if (dhw.blocked) {
    return checkupDiagnosisResultHtml(`${t("check.dhw_loss")} · ${sourceLabel}`, "—") +
      `<p>${esc(t("check.dhw.no_window"))}</p>`;
  }
  if (dhw.unsupported) {
    return checkupDiagnosisResultHtml(`${t("check.dhw_loss")} · ${sourceLabel}`, t("check.status.unavailable"));
  }
  return checkupDiagnosisResultHtml(`${t("check.dhw_loss")} · ${sourceLabel}`, t("check.status.collecting")) +
    `<p>${esc(t("check.dhw.waiting"))}</p>`;
}

function pressureDiagnosis(d = S.live, checkOverride = null, reportOverride = null) {
  const settings = S.status?.diagnostics;
  const report = reportOverride || S.status?.health;
  const source = report?.source || settings?.effective_source || settings?.source || "x10a";
  if (!checkOverride) {
    if (S.otaCached || S.transportUnavailable === "status" || settings?.enabled !== true ||
        settings.effective_source === "modbus" || source !== "x10a" ||
        report?.persist === "unknown" || !Array.isArray(report?.checks)) return null;
  } else {
    if (settings?.effective_source === "modbus" || source !== "x10a" || report?.persist === "unknown")
      return null;
  }
  const check = checkOverride || report.checks.find(c => c.id === "pressure");
  if (!check || !["ok", "collecting", "info", "warn"].includes(check.verdict)) return null;

  const fresh = report?.source_fresh !== false && check.reason !== "source_stale";
  const current = fresh && Number.isFinite(check.current_bar) && Number.isFinite(d?.wp) &&
    !d.mbFields?.has("wp") && !histX10aDown() ? d.wp : null;
  const bar = check.min_bar;
  const critical = check.verdict === "warn" && check.confirmed_critical === true && bar <= PRESSURE_CRIT_BAR;
  const low = check.verdict === "info" && check.confirmed_low === true &&
    bar > PRESSURE_CRIT_BAR && bar <= PRESSURE_LOW_BAR;
  const at = check.min_unix_s;
  const time = Number.isSafeInteger(at) && at > 0 && at <= 0xffffffff ? at : null;
  const finding = Number.isFinite(bar) && bar >= 0 && (critical || low) ? { bar, at: time, critical } : null;
  return { finding, current, pending: !finding?.critical && current !== null && current <= PRESSURE_CRIT_BAR,
           assessed: fresh && check.verdict === "ok" };
}

function pressureFindingHtml(pressure) {
  const finding = pressure?.finding;
  if (!finding) {
    const state = !pressure ? "check.pressure.unavailable" : pressure.pending ? "check.pressure.pending"
      : pressure.assessed ? "check.pressure.clear" : "check.detail.collecting_unknown";
    return `<p>${esc(t(state))}</p>`;
  }
  const band = t(finding.critical ? "check.detail.pressure.warn" : "check.detail.pressure.info");
  const time = finding.at === null ? "" :
    new Date(finding.at * 1000).toLocaleString(LANG, { dateStyle: "short", timeStyle: "short" });
  return checkupDiagnosisResultHtml(`${t("check.pressure.finding")} · X10A`, `${histFmt1(finding.bar)}\u00a0bar`) +
    `<p>${esc([band, time].filter(Boolean).join(" · "))}</p>`;
}

function pressureExplanationHtml(pressure) {
  if (!pressure) return "";
  const finding = pressure.finding;
  const threshold = finding?.critical ? PRESSURE_CRIT_BAR : PRESSURE_LOW_BAR;
  const rules = finding ? t("check.pressure.sustained", `${histFmt1(threshold)}\u00a0bar`)
    : modelDescriptionCopy("health_pressure")?.[1] || MODEL_DESCRIPTIONS.health_pressure.normal;
  return `<div class="vdesc-n">${esc(`X10A · ${t("check.pressure.rules")}`)}</div><p>${esc(rules)}</p>`;
}

// Fault copy follows the unit’s reported class. A remembered message does not establish
// its cause, resolution or current severity when the source is unreadable.
function checkupDetailKey(c, statusKey) {
  if (c.id === "retries" && statusKey === "info") return "check.detail.experimental";
  if (c.id === "fault") {
    if (statusKey === "warn") return "check.detail.fault.error";
    if (statusKey === "info") {
      if (c.active === 1) return "check.detail.fault.warning";
      if (c.active === 0) return "check.detail.fault.past";
      return "check.detail.fault.past_unknown";
    }
  }
  const specific = `check.detail.${c.id}.${statusKey}`;
  if (t(specific) !== specific) return specific;
  return `check.detail.${statusKey}`;
}

const CHECKUP_RETRY_COUNTERS = [
  ["discharge_temp", "check.retry_counter.discharge_temp"],
  ["inv_current", "check.retry_counter.inv_current"],
  ["high_pressure", "check.retry_counter.high_pressure"],
  ["low_pressure", "check.retry_counter.low_pressure"],
  ["fin_temp", "check.retry_counter.fin_temp"],
];

function checkupRetriesDetailHtml(c, report = {}) {
  const statusKey = checkupStatusKey(c);
  const isModbus = report?.source === "modbus";
  const hasObs = Number.isFinite(c.observed_s) && c.observed_s > 0;
  const obsDur = hasObs ? checkupDuration(c.observed_s) : "";
  const validSlugs = new Set(CHECKUP_RETRY_COUNTERS.map(([slug]) => slug));
  const rawCounters = statusKey === "info" && Array.isArray(c.counters) ? c.counters : [];
  const increased = new Set(rawCounters.filter((slug) => validSlugs.has(slug)));
  let heroText;
  if (statusKey === "unavailable") heroText = t("check.detail.unavailable");
  else if (statusKey === "collecting") heroText = t("check.retry_hero_collecting");
  else if (statusKey === "info") {
    heroText = hasObs ? t("check.retry_hero_seen", obsDur) : t("check.retry_hero_seen_short");
  } else {
    heroText = hasObs ? t("check.retry_hero_none", obsDur) : t("check.retry_hero_none_short");
  }
  const legacyNote = statusKey === "info" && increased.size === 0
    ? `<div class="checkup-retries-meta">${esc(t("check.retry_counters_legacy"))}</div>`
    : "";
  const stale = report?.source_fresh === false || c.reason === "source_stale";
  let staleHtml = "";
  if (stale) {
    let staleMsg = t(isModbus ? "check.detail.source_stale_modbus" : "check.detail.source_stale");
    if (Number.isFinite(report?.source_age_s)) {
      staleMsg += ` ${t("check.detail.age_label")} ${dwellDuration(report.source_age_s)}.`;
    }
    staleHtml = `<div class="checkup-retries-meta">${esc(staleMsg)}</div>`;
  }
  const chipsHtml = statusKey === "unavailable" ? "" :
    `<div class="checkup-retries-list">` +
    `<div class="checkup-retries-label">${esc(t("check.retry_monitored"))}</div>` +
    `<div class="checkup-retries-chips">` +
    CHECKUP_RETRY_COUNTERS.map(([slug, key]) => {
      const hit = increased.has(slug);
      const label = t(key);
      const aria = hit ? ` aria-label="${esc(`${label}: ${t("check.retry_seen")}`)}"` : "";
      return `<span class="retry-chip${hit ? " is-seen" : ""}" data-retry-counter="${slug}"${aria}>` +
        (hit ? `<i class="retry-dot" aria-hidden="true"></i>` : "") +
        `${esc(label)}${hit ? " ↑" : ""}</span>`;
    }).join("") +
    `</div></div>`;
  const limitDeficitHtml = report?.source === "x10a" ? checkupLimitDeficitHtml(c) : "";
  const copy = modelDescriptionCopy("health_retries");
  const what = copy ? copy[0] : MODEL_DESCRIPTIONS.health_retries.what;
  return `<div class="checkup-retries-panel" data-checkup-retries>` +
    `<div class="checkup-retries-hero"><div class="vdesc-p">${esc(heroText)}</div>${legacyNote}${staleHtml}</div>` +
    `${chipsHtml}${limitDeficitHtml}` +
    `<p class="vdesc-p checkup-retries-boundary">${esc(what)}</p></div>`;
}

function checkupPeriodStaleHtml(c, report) {
  const isModbus = report?.source === "modbus";
  const statusKey = checkupStatusKey(c);
  const notes = [];
  if (Number.isFinite(report?.span_s))
    notes.push(`${t("check.detail.period_label")} ${checkupDuration(report.span_s)}`);
  if (statusKey === "collecting" && !(c.required_s > 0))
    notes.push(t("check.detail.collecting_unknown"));
  if (c.reason === "source_stale")
    notes.push(t(isModbus ? "check.detail.source_stale_modbus" : "check.detail.source_stale"));
  if ((report?.source_fresh === false || c.reason === "source_stale") && Number.isFinite(report?.source_age_s))
    notes.push(`${t("check.detail.age_label")} ${dwellDuration(report.source_age_s)}.`);
  if (report?.source_fresh === false && c.reason !== "source_stale")
    notes.push(t(isModbus ? "check.detail.source_stale_modbus" : "check.detail.source_stale"));
  return notes.length ? descParaHtml(esc(notes.join(" · "))) : "";
}

function checkupDhwDetailHtml(c, fullSpan, report) {
  const dhw = checkupDhwReport(c, report);
  const dhwView = dhw && S.hist ? historyView("dhw_tank", dhw.source) : null;
  const hasDhwBands = dhw && dhwView ? dhwCoolingBands(dhwView, dhw).length > 0 : false;
  if (!dhw || !dhw.timeline?.windows?.some(w => w.rate_k_h >= 0.8) ||
      (S.dhwCoolSelection && (S.dhwCoolSelection.source !== dhw.source ||
                              S.dhwCoolSelection.epoch !== dhw.timeline.epoch)))
    S.dhwCoolSelection = null;
  const description = MODEL_DESCRIPTIONS.health_dhw_loss;
  const copy = modelDescriptionCopy("health_dhw_loss");
  const base = LANG === "de" && description.de ? description.de : description;
  const normal = copy ? copy[1] : base.normal;
  const brief = dhw ? `<div class="checkup-diagnosis-brief">${checkupDhwBriefHtml(dhw, hasDhwBands)}</div>` : "";
  return brief + checkupPeriodStaleHtml(c, report) + descNoteHtml(t("normal.label"), normal);
}

function checkupFlowDetailHtml(c, fullSpan, report) {
  const flow = checkupFlowReport(c, report);
  if (!flow || flow.minimum === null || (S.flowMinSelection &&
      (S.flowMinSelection.source !== flow.source || S.flowMinSelection.minimum !== flow.minimum)))
    S.flowMinSelection = null;
  return (flow ? `<div class="checkup-diagnosis-brief">${checkupFlowBriefHtml(flow)}</div>` : "") +
    checkupPeriodStaleHtml(c, report) +
    descParaHtml(esc(t("check.flow.explain"))) +
    descNoteHtml(t("normal.label"), t("check.flow.assessment"));
}

function checkupPressureDetailHtml(c, fullSpan, report) {
  const pressure = pressureDiagnosis(S.live, c, report);
  const description = MODEL_DESCRIPTIONS.health_pressure;
  const copy = modelDescriptionCopy("health_pressure");
  const base = LANG === "de" && description.de ? description.de : description;
  const normal = copy ? copy[1] : base.normal;
  const stale = (report?.source_fresh === false || c.reason === "source_stale")
    ? descParaHtml(esc(t("check.detail.source_stale") +
        (Number.isFinite(report?.source_age_s) ? ` ${t("check.detail.age_label")} ${dwellDuration(report.source_age_s)}.` : "")))
    : "";
  const explanation = pressure ? `<div class="checkup-diagnosis-brief">${pressureExplanationHtml(pressure)}</div>`
    : descNoteHtml(t("normal.label"), normal);
  return `<div class="checkup-diagnosis-brief">${pressureFindingHtml(pressure)}</div>` + stale + explanation;
}

function checkupHeaterDetailHtml(c, fullSpan, report) {
  const buh = checkupHeaterReport("buh", c, report);
  const bsh = checkupHeaterReport("bsh", c, report);
  const hasInspect = typeof inspTitleText === "function" && typeof INSPECT !== "undefined";
  const buhTitle = hasInspect ? inspTitleText(INSPECT.buh, null) : "BUH";
  const bshTitle = hasInspect ? inspTitleText(INSPECT.bsh, null) : "BSH";
  const blocks = [
    [buhTitle, checkupHeaterBriefHtml(buh)],
    [bshTitle, checkupHeaterBriefHtml(bsh)],
  ].filter(([, html]) => html)
   .map(([title, html]) =>
     `<section class="checkup-heater-block"><div class="checkup-heater-title">${esc(title)}</div>${html}</section>`)
   .join("");
  const description = MODEL_DESCRIPTIONS.health_heater;
  const copy = modelDescriptionCopy("health_heater");
  const base = LANG === "de" && description.de ? description.de : description;
  const normal = copy ? copy[1] : base.normal;
  return (blocks ? `<div class="checkup-diagnosis-brief">${blocks}</div>` : "") +
    descNoteHtml(t("normal.label"), normal);
}

function checkupDefrostDetailHtml(c, fullSpan, report) {
  const fresh = report?.source_fresh !== false && c.reason !== "source_stale";
  let rows = "";
  if (c.verdict !== "unavailable" && fresh) {
    const count = Number.isInteger(c.count) && c.count >= 0 ? c.count.toLocaleString(LANG) : "";
    const share = checkupDefrostShare(c);
    if (count || share) {
      rows = `<div class="checkup-diagnosis-brief">` +
        [["check.defrost.starts_label", count], ["check.defrost.share", share]]
          .map(([key, value]) => `<div class="checkup-defrost-row"><span>${esc(t(key))}</span><span>${esc(value || "—")}</span></div>`)
          .join("") + `</div>`;
    }
  }
  const statusKey = checkupStatusKey(c);
  const notice = statusKey === "info" ? `${t("check.defrost.notice")}. ` : "";
  let detail;
  if (statusKey === "collecting") {
    detail = c.required_s > 0
      ? t("check.detail.collecting", checkupDuration(c.observed_s), checkupDuration(c.required_s))
      : t("check.detail.collecting_unknown");
  } else {
    detail = notice + t(checkupDetailKey(c, statusKey));
  }
  if (c.reason === "source_stale") detail += ` ${t("check.detail.source_stale")}`;
  if ((report?.source_fresh === false || c.reason === "source_stale") && Number.isFinite(report?.source_age_s))
    detail += ` ${t("check.detail.age_label")} ${dwellDuration(report.source_age_s)}.`;
  if (report?.source_fresh === false && c.reason !== "source_stale")
    detail += ` ${t("check.detail.source_stale")}`;
  if (statusKey === "collecting" && Number(c.required_s) > Number(c.observed_s))
    detail += ` ${t("check.detail.coverage_missing", Math.ceil(c.required_s - c.observed_s).toLocaleString(LANG))}`;
  const period = Number.isFinite(report?.span_s)
    ? descParaHtml(`<span class="vdesc-n">${esc(checkupMetricValue(c) || checkupStatusText(c))}</span> · ` +
      `${esc(`${t("check.detail.period_label")} ${checkupDuration(report.span_s)}`)}`)
    : "";
  return rows + period + descParaHtml(esc(detail)) + descNoteHtml(t("normal.label"), t("check.defrost.normal"));
}

const checkupFmt1 = (n) => n.toLocaleString(LANG, { maximumFractionDigits: 1 });
function checkupDetailHtml(c, fullSpan = c.full_span === true, report = {}) {
  if (c.id === "fault") return checkupFaultDetailHtml(c, report);
  if (c.id === "cycling") return checkupCyclingDetailHtml(c, report);
  if (c.id === "retries") return checkupRetriesDetailHtml(c, report);
  if (c.id === "dhw_loss") return checkupDhwDetailHtml(c, fullSpan, report);
  if (c.id === "flow") return checkupFlowDetailHtml(c, fullSpan, report);
  if (c.id === "pressure") return checkupPressureDetailHtml(c, fullSpan, report);
  if (c.id === "heater") return checkupHeaterDetailHtml(c, fullSpan, report);
  if (c.id === "defrost") return checkupDefrostDetailHtml(c, fullSpan, report);
  return checkupGenericDetailHtml(c, fullSpan, report);
}
function checkupGenericDetailHtml(c, fullSpan, report) {
  const isModbus = report?.source === "modbus";
  const statusKey = checkupStatusKey(c);
  const value = checkupMetricValue(c) || checkupStatusText(c);
  const description = MODEL_DESCRIPTIONS[`health_${c.id}`];
  const copy = modelDescriptionCopy(`health_${c.id}`);
  const base = LANG === "de" && description.de ? description.de : description;
  const what = copy ? copy[0] : base.what;
  const normal = copy ? copy[1] : base.normal;
  let detail;
  if (statusKey === "collecting") {
    detail = c.required_s > 0
      ? t("check.detail.collecting", checkupDuration(c.observed_s), checkupDuration(c.required_s))
      : t("check.detail.collecting_unknown");
  } else {
    detail = t(checkupDetailKey(c, statusKey));
  }
  // The reason is selected by firmware, not inferred from missing numbers in the browser.
  const reasonKey = {
    source_stale: isModbus ? "source_stale_modbus" : "source_stale",
  }[c.reason];
  if (reasonKey) detail += ` ${t(`check.detail.${reasonKey}`)}`;
  // Three paragraphs: observation with its real time scope, current interpretation, then normal
  // context. A report window is never a verdict's "since" timestamp.
  const time = [];
  if (Number.isFinite(report.span_s))
    time.push(`${t("check.detail.period_label")} ${checkupDuration(report.span_s)}`);
  if ((report.source_fresh === false || c.reason === "source_stale") && Number.isFinite(report.source_age_s))
    detail += ` ${t("check.detail.age_label")} ${dwellDuration(report.source_age_s)}.`;
  if (report.source_fresh === false && c.reason !== "source_stale")
    detail += ` ${t(isModbus ? "check.detail.source_stale_modbus" : "check.detail.source_stale")}`;
  if (statusKey === "collecting" && Number(c.required_s) > Number(c.observed_s))
    detail += ` ${t("check.detail.coverage_missing",
                    Math.ceil(c.required_s - c.observed_s).toLocaleString(LANG))}`;
  return descParaHtml(`<span class="vdesc-n">${esc(value)}</span>` +
           (time.length ? ` · ${esc(time.join(" · "))}` : "") + ` — ${esc(what)}`) +
         descParaHtml(esc(detail)) +
         descNoteHtml(t("normal.label"), normal);
}

function checkupDefrostShare(c) {
  const part = c.defrost_s, total = c.run_s;
  if (Number.isFinite(part) && part >= 0 && Number.isFinite(total) && total > 0 && part <= total) {
    if (part === 0) return "0 %";
    const exact = part * 100 / total;
    if (exact < 1) return "<1 %";
    // Retain more precision where truncation would make a value just above an
    // integer percentage look exactly on the firmware's boundary.
    const digits = exact > Math.floor(exact) && Math.floor(exact * 100) % 100 === 0 ? 5 : 2;
    const scale = 10 ** digits;
    return `${(Math.floor(exact * scale) / scale).toLocaleString(LANG, { maximumFractionDigits: digits })} %`;
  }
  return Number.isFinite(c.share_pct) ? `${c.share_pct.toLocaleString(LANG)} %` : "";
}

function checkupDefrostCheck(status) {
  const report = status?.health;
  const source = report?.source || status?.diagnostics?.effective_source || "x10a";
  if (status?.diagnostics?.enabled !== true || source !== "x10a" || report?.persist === "unknown") return null;
  return Array.isArray(report?.checks) ? report.checks.find(check => check.id === "defrost") : null;
}

function checkupHeaterRuntime(seconds, minutes) {
  if (seconds != null) {
    return Number.isFinite(seconds) && seconds >= 0 ? checkupDuration(seconds) : "";
  }
  if (minutes != null) {
    return Number.isFinite(minutes) && minutes >= 0 ? t("check.min", minutes) : ""; // older firmware
  }
  return "";
}

function checkupHeaterValue(c, source = S.status?.health?.source || S.status?.diagnostics?.effective_source || "x10a") {
  if (!c || c.verdict === "unavailable") return "";
  const parts = [];
  if (source !== "modbus") {
    const buh = checkupHeaterRuntime(c.buh_s, c.buh_min);
    if (buh) parts.push(`BUH ${buh}`);
  }
  const bsh = checkupHeaterRuntime(c.bsh_s, c.bsh_min);
  if (bsh) parts.push(`BSH ${bsh}`);
  return parts.join(" · ");
}

function checkupCyclingCountPrefix(n) {
  return n > 0 ? "≥" : "";
}

// One row's value text. Every branch that has no number says so with a dash — a check that could not
// be evaluated must never print a plausible zero (DESIGN.md's "an idle plant with no readings, not a
// stale one", applied to a count).
function checkupMetricValue(c, report = S.status?.health) {
  const v = c.verdict;
  if (v === "unavailable") return "";
  switch (c.id) {
    case "fault":
      if (v === "warn") return t("check.fault_err");
      if (v === "info") {
        if (c.active === 1) return t("check.fault_warn");
        if (c.active === 0) return t("check.fault_past");
        return t("check.fault_past_unknown");
      }
      if (c.active == null) return t("check.fault_unknown");
      return t("check.fault_none");
    case "dhw_loss":
      if (c.blocked === true) return "";
      return checkupDhwHasRate(c) ? `${checkupFmt1(c.max_k_h)} °C/h` : "";
    case "cycling":
      return Number.isInteger(c.starts) && c.starts >= 0
        ? checkupCyclingCountPrefix(c.starts) + t("check.starts", c.starts) : "";
    case "defrost": {
      if (v === "collecting") return "";
      const share = checkupDefrostShare(c);
      if (share) return share;
      return Number.isInteger(c.count) && c.count >= 0 ? c.count.toLocaleString(LANG) : "";
    }
    case "pressure": {
      if (v === "warn" && Number.isFinite(c.min_bar))
        return `${t("check.detail.pressure.warn")} · ${checkupFmt1(c.min_bar)} bar`;
      if (v === "info" && Number.isFinite(c.min_bar))
        return `${t("check.detail.pressure.info")} · ${checkupFmt1(c.min_bar)} bar`;
      const shown = Number.isFinite(c.current_bar) ? c.current_bar : c.min_bar;
      return v === "ok" && Number.isFinite(shown) ? `${checkupFmt1(shown)} bar` : "";
    }
    case "flow": {
      const flow = checkupFlowReport(c, report);
      if (flow?.minimum != null) return `${histFmt1(flow.minimum)} l/min`;
      if (Object.prototype.hasOwnProperty.call(c, "heating_minimum") ||
          Object.prototype.hasOwnProperty.call(c, "hydronic")) return "";
      return !Number.isFinite(c.min_l_min) ? "" : `${checkupFmt1(c.min_l_min)} l/min`;
    }
    case "heater": {
      const source = report?.source || S.status?.diagnostics?.effective_source || "x10a";
      return checkupHeaterValue(c, source);
    }
    case "retries":  return c.seen == null ? "" : c.seen ? t("check.retry_seen") : t("check.retry_none");
  }
  return "";
}

function checkupFaultRow(c) {
  if (!c || c.verdict === "unavailable" || c.verdict === "collecting")
    return { text: checkupStatusText(c), aria: "" };
  if (c.verdict === "ok" && c.active === 0)
    return { text: "", aria: t("check.fault_none") };
  if (c.latest && c.latest.code) {
    if (c.active === 1)
      return { text: `${c.latest.code} · ${t("check.fault_since_short", checkupFaultDuration(c.latest.duration_s))}`, aria: "" };
    if (c.active === 0 && c.verdict === "info")
      return { text: `${c.latest.code} · ${t("check.fault_ago_short", checkupFaultDuration(c.latest.age_s))}`, aria: "" };
    if (c.active == null)
      return { text: `${c.latest.code} · ${t("check.fault_unknown")}`, aria: "" };
  }
  return { text: checkupMetricValue(c) || checkupStatusText(c), aria: "" };
}

function checkupValue(c, report = S.status?.health) {
  const st = checkupStatusText(c);
  if (c?.id === "fault") return checkupFaultRow(c).text;
  if (!c || c.verdict === "unavailable") return st;
  if (c.id === "dhw_loss" && c.blocked === true) return "—";
  if (c.id === "cycling")
    return Number.isFinite(c.starts) && c.starts >= 0
      ? checkupCyclingCountPrefix(c.starts) + c.starts.toLocaleString(LANG) : st;
  return checkupMetricValue(c, report) || st;
}

function checkupRowHistoryHtml(descKey, id, unit, label) {
  if (descKey === "model:health_dhw_loss") {
    const dhw = checkupDhwReport();
    return histHtml("dhw_tank", "°C", label, "", false, null, { dhw });
  }
  if (descKey === "model:health_defrost") {
    return checkupDefrostCheck(S.status) ? histHtml("defrost_state", "", label, "x10a") : "";
  }
  if (descKey === "model:health_pressure") {
    const pressure = pressureDiagnosis();
    return histHtml("water_pressure", "bar", label, "x10a", true, null,
      { pressureDiagnosis: true, finding: pressure?.finding,
        findingExplanation: pressureExplanationHtml(pressure) });
  }
  if (descKey === "model:health_flow") {
    const flow = checkupFlowReport();
    return histHtml("flow", "l/min", label, "", false, flow);
  }
  return histHtml(id, unit, label);
}

const MODBUS_HIDDEN_CHECKS = new Set(["defrost", "pressure", "retries"]);
function checkupCardHtml(includeHealth = true) {
  const h = S.status?.health;
  const source = h?.source || S.status?.diagnostics?.effective_source || "x10a";
  const isModbus = source === "modbus";
  const avail = S.status?.diagnostics?.available_sources;
  const dualAvail = Array.isArray(avail) && avail.includes("x10a") && avail.includes("modbus");
  const cardTitle = isModbus ? `${t("card.checkup")} · Modbus`
                  : dualAvail ? `${t("card.checkup")} · X10A`
                  : t("card.checkup");
  let healthRows = "";
  const unreadable = includeHealth && h?.persist === "unknown";
  const visibleChecks = includeHealth && Array.isArray(h?.checks)
    ? h.checks.filter(c => Object.hasOwn(CHECKUP_ROW, c.id) &&
                          !(isModbus && (MODBUS_HIDDEN_CHECKS.has(c.id) ||
                                         (c.id === "flow" && c.verdict === "unavailable"))))
    : [];
  if (unreadable) healthRows = `<span class="empty">${esc(t("sys.nodata"))}</span>`;
  if (!unreadable && visibleChecks.length) {
    for (const c of visibleChecks) {
      const key = CHECKUP_ROW[c.id];
      const tone = CHECKUP_TONE[checkupStatusKey(c)] || "";
      const rowVal = c.id === "fault" ? checkupFaultRow(c) : { text: checkupValue(c, h), aria: "" };
      const detail = checkupDetailHtml(c, h.full_span === true, h);
      let trendId = "", histUnit = "";
      if (c.verdict !== "unavailable") {
        if (c.id === "dhw_loss" && (hasHist("dhw_tank") || hasModbusHist("dhw_tank"))) {
          trendId = "dhw_tank"; histUnit = "°C";
        } else if (c.id === "defrost" && hasHist("defrost_state") && checkupDefrostCheck(S.status)) {
          trendId = "defrost_state";
        } else if (c.id === "pressure" && hasHist("water_pressure")) {
          trendId = "water_pressure"; histUnit = "bar";
        } else if (c.id === "flow" && (hasHist("flow") || hasModbusHist("flow")) &&
                   !checkupFlowReport(c, h)?.unsupported) {
          trendId = "flow"; histUnit = "l/min";
        }
      }
      const descKey = `model:health_${c.id}`;
      healthRows += modelDescRow(`health_${c.id}`, t(key), rowVal.text,
                                 { cls: `checkup-val${tone ? ` ${tone}` : ""}`,
                                   ariaValue: rowVal.aria,
                                   bodyHtml: detail,
                                   trendId,
                                   histUnit,
                                   paused: trendId ? ("diagnosis" !== S.dashboardCard) : undefined,
                                   renderHistory: trendId
                                     ? (id, u, lbl) => checkupRowHistoryHtml(descKey, id, u, lbl)
                                     : undefined,
                                   chartFirst: !!trendId });
    }
  }
  // These rows remain independent of /status.health.
  // renderCards() gates the whole card on the diagnostics opt-in, including these observations.
  const rows = healthRows + (isModbus ? "" : refrigerantServiceRowHtml()) + workingFigureRowHtml();
  if (!rows) return "";                               // older firmware — no card rather than an empty one
  return vcard(cardTitle, rows, "diagnosis", t("nav.diagnosis"));
}

// A read-only context window for a qualified refrigerant service check.  This is deliberately not a
// ninth CHECKUP_ROW: it has no verdict, does not affect health counts and makes no browser-side
// threshold decision.  It is rendered as the same expandable status/description row used by the
// eight diagnoses, inside their card. Older firmware omits the object and gets no placeholder row.
function refrigerantServiceRowHtml() {
  if (refrigerantStatusUnavailable()) return "";
  const service = S.status?.refrigerant_service;
  if (!service || typeof service !== "object" || Array.isArray(service)) return "";

  const states = ["unsupported", "waiting", "observing", "limited", "interrupted"];
  const state = states.includes(service.state) ? service.state : "unknown";
  const tones = { unsupported: "dim", waiting: "dim", observing: "", limited: "dim",
                  interrupted: "dim", unknown: "dim" };
  const reasonSlugs = ["unsupported_profile", "compressor_not_running",
    "unsupported_or_unknown_mode", "dhw_path", "defrost", "unit_fault",
    "special_controller_phase", "missing_fresh_signal", "poll_gap"];

  const seconds = service.continuous_s, samples = service.samples;
  const hasDuration = Number.isFinite(seconds) && seconds >= 0;
  const hasSamples = Number.isFinite(samples) && samples >= 0;
  const status = state === "unsupported" ? t("check.status.unavailable")
               : state === "unknown" ? t("sys.nodata") : t(`service.state.${state}`);
  const collapsedStatus = state === "observing" && hasDuration
    ? t("service.short.observing", checkupDuration(seconds))
    : state === "limited" && hasDuration
    ? t("service.short.limited", checkupDuration(seconds))
    : status;
  const windowStr = hasDuration && hasSamples
    ? t("service.window", checkupDuration(seconds), Math.floor(samples)) : "";
  const blockerText = typeof service.blocker === "string"
    ? t(reasonSlugs.includes(service.blocker) ? `service.reason.${service.blocker}` : "sys.nodata") : "";
  const helpKey = ["observing", "limited", "interrupted"].includes(state)
    ? `service.help.${state}` : null;

  const metricList = [
    ["compressor_rps", "comp", "rps"],
    ["discharge_c", "disch", "°C"],
    ["eev_command_pls", "eev", "pls"],
    ["high_pressure_bar", "hp", "bar"],
    ["low_pressure_bar", "lp", "bar"],
  ];
  const diffList = [
    ["sat_to_water_gap_k", "sat_water", "K"],
    ["sat_minus_liquid_k", "sat_liq", "K"],
    ["suction_minus_low_sat_k", "suc_low_sat", "K"],
    ["discharge_minus_high_sat_k", "disch_high_sat", "K"],
  ];
  const positiveSamples = Number.isInteger(samples) && samples > 0;
  const number = n => n.toLocaleString(LANG, { maximumFractionDigits: 1 });
  const byKey = {};
  const countLines = [];
  let hasReadable = false, hasCounted = false;
  const parseMetric = ([key, inspectorKey, unit]) => {
    const metric = service.metrics?.[key];
    const readable = !!(metric && [metric.min, metric.mean, metric.max].every(Number.isFinite));
    const meta = service.metric_meta?.[key];
    const counted = !!(meta && Number.isInteger(meta.samples) && meta.samples >= 0 && meta.samples <= 0xffffffff);
    const visible = readable || (counted && positiveSamples);
    if (readable) hasReadable = true;
    if (counted && visible) {
      hasCounted = true;
      let line = `${t(`service.metric.${inspectorKey}`)}: ${t("service.metric.samples", meta.samples)}`;
      // Only the unselected state is named; a selected input with zero readings stays "no data".
      if (meta.source === null) line += ` · ${t("service.metric.input_none")}`;
      countLines.push(line);
    }
    return { key, inspectorKey, unit, metric, readable, meta, counted, visible };
  };
  for (const spec of metricList) byKey[spec[0]] = parseMetric(spec);
  const visibleDiffs = diffList.map(parseMetric).filter(entry => entry.visible);
  const hasChain = hasReadable || hasCounted;

  const limitations = Array.isArray(service.limitations) ? service.limitations : [];
  const knownLimitations = ["special_phases_unavailable", "temperature_context_incomplete",
                            "pressure_sides_incomplete", "outdoor_context_incomplete"];
  const missing = limitations.filter(key => knownLimitations.includes(key))
                            .map(key => t(`service.limit.${key}`));
  // Older additive payloads still expose this one specific missing input.
  if (service.special_phases_known === false && !limitations.includes("special_phases_unavailable"))
    missing.unshift(t("service.limit.special_phases_unavailable"));

  const renderMetric = (entry, showLabel, extraNote = "") => {
    const { inspectorKey, unit, metric, readable, meta, counted } = entry;
    const badges = [];
    if (counted && (!readable || meta.samples !== samples)) {
      badges.push(t("service.metric.samples", meta.samples));
      if (!readable && meta.source === null) badges.push(t("service.metric.input_none"));
    }
    const headHtml = showLabel
      ? `<div class="ref-metric-label">${esc(t(`service.metric.${inspectorKey}`))}</div>` : "";
    const valueHtml = readable
      ? `<div class="ref-metric-mean num">${esc(t("service.metric.mean", number(metric.mean), unit))}</div>` +
        `<div class="ref-metric-sub num">${esc(t("service.metric.minmax", number(metric.min), number(metric.max), unit))}</div>`
      : `<div class="ref-metric-mean dim num">—</div><div class="ref-metric-sub">${esc(t("sys.nodata"))}</div>`;
    const noteHtml = extraNote ? `<div class="ref-metric-note">${esc(extraNote)}</div>` : "";
    const badgeHtml = badges.length
      ? `<div class="ref-badges">${badges.map(b => `<span class="ref-badge num">${esc(b)}</span>`).join("")}</div>` : "";
    return `<div class="ref-metric">${headHtml}${valueHtml}${noteHtml}${badgeHtml}</div>`;
  };

  const activeOrData = state === "observing" || state === "limited" || positiveSamples || hasChain;
  let body = `<div class="ref-wrap">`;
  const subParts = [helpKey ? t(helpKey) : "", blockerText].filter(Boolean);
  if (activeOrData) {
    body += `<div class="ref-head"><div class="ref-head-top">` +
      `<span class="ref-dot${state === "observing" ? " is-live" : ""}" aria-hidden="true"></span>` +
      `<span class="vdesc-n">${esc(status)}</span>` +
      (windowStr ? `<span class="ref-win num">· ${esc(windowStr)}</span>` : "") +
      `</div>${subParts.length ? `<div class="ref-sub">${esc(subParts.join(" · "))}</div>` : ""}</div>`;
  } else {
    body += `<div class="ref-status"><div class="ref-status-head">` +
      `<span class="vdesc-n">${esc(status)}</span>` +
      (windowStr ? `<span class="ref-win num">· ${esc(windowStr)}</span>` : "") +
      `</div>${subParts.length ? `<div class="ref-status-text">${esc(subParts.join(" · "))}</div>` : ""}</div>`;
  }

  if (hasChain) {
    const lpDim = !byKey.low_pressure_bar.readable;
    body += `<svg class="ref-flow" viewBox="0 0 340 84" aria-hidden="true" focusable="false">` +
      `<rect class="ref-flow-box" x="1" y="2" width="148" height="30" rx="8"/>` +
      `<text class="ref-flow-lbl" x="75" y="21" text-anchor="middle">${esc(t("service.flow.comp"))}</text>` +
      `<path class="ref-flow-arrow" d="M153 17H186M181 13L186 17L181 21"/>` +
      `<rect class="ref-flow-box" x="191" y="2" width="148" height="30" rx="8"/>` +
      `<text class="ref-flow-lbl" x="265" y="21" text-anchor="middle">${esc(t("service.flow.high"))}</text>` +
      `<path class="ref-flow-arrow" d="M265 34V49M261 44L265 49L269 44"/>` +
      `<rect class="ref-flow-box" x="191" y="52" width="148" height="30" rx="8"/>` +
      `<text class="ref-flow-lbl" x="265" y="71" text-anchor="middle">${esc(t("service.flow.valve"))}</text>` +
      `<path class="ref-flow-arrow" d="M187 67H154M159 63L154 67L159 71"/>` +
      `<rect class="ref-flow-box${lpDim ? " is-dim" : ""}" x="1" y="52" width="148" height="30" rx="8"/>` +
      `<text class="ref-flow-lbl${lpDim ? " is-dim" : ""}" x="75" y="71" text-anchor="middle">${esc(t("service.flow.low"))}</text>` +
      `<path class="ref-flow-arrow" d="M75 50V35M71 40L75 35L79 40"/>` +
      `</svg>`;
    const stage = (titleKey, content, dim = false) =>
      `<div class="ref-stage${dim ? " dim" : ""}">` +
      `<div class="ref-stage-head"><span class="ref-stage-title">${esc(t(titleKey))}</span></div>` +
      `${content}</div>`;
    body += `<div class="ref-stages">` +
      stage("service.stage.comp", renderMetric(byKey.compressor_rps, false)) +
      stage("service.stage.high", `<div class="ref-pair">` +
        renderMetric(byKey.discharge_c, true) +
        renderMetric(byKey.high_pressure_bar, true) + `</div>`) +
      stage("service.stage.valve", renderMetric(byKey.eev_command_pls, true, t("service.eev.note"))) +
      stage("service.stage.low", renderMetric(byKey.low_pressure_bar, true), lpDim) +
      `</div>`;
    if (visibleDiffs.length) {
      body += `<div class="ref-diffs">` +
        `<div class="ref-stage-head"><span class="ref-stage-title">${esc(t("service.diffs.title"))}</span></div>` +
        `<div class="ref-diffs-grid">${visibleDiffs.map(entry => renderMetric(entry, true)).join("")}</div>` +
        `<div class="ref-diffs-note">${esc(t("service.diffs.note"))}</div>` +
        `</div>`;
    }
  }

  if (missing.length) {
    body += `<div class="ref-banner"><span class="vdesc-n">${esc(t("service.row.limits"))}</span> ${esc(missing.join(" · "))}</div>`;
  }
  body += `<div class="wf-foot">${esc(t("service.common"))}</div>`;
  if (countLines.length) {
    body += `<details class="ref-disclosure" data-ref-disclosure="limits"` +
      `${S.descOpen.has("ref:limits") ? " open" : ""}>` +
      `<summary>${esc(t("service.limits.title"))}${chevIcon}</summary>` +
      `<div class="ref-disclosure-body">` +
      `<div class="ref-disclosure-limit">${esc(t("service.metric.meta_limit"))}</div>` +
      `<ul class="ref-disclosure-counts">${countLines.map(line => `<li>${esc(line)}</li>`).join("")}</ul>` +
      `</div></details>`;
  }
  body += `</div>`;

  return descAccordion("service:refrigerant", t("service.title"), esc(collapsedStatus),
                       `checkup-val${tones[state] ? ` ${tones[state]}` : ""}`, body);
}

function workingFigureScaleHtml(wf, azStr, scaleTone) {
  if (!wfNum(wf.break_even_az) || wf.break_even_az <= 0 || !wfNum(wf.az) || wf.az <= 0) return "";
  const bandPct = wfNum(wf.neutral_band_pct) && wf.neutral_band_pct > 0
    ? Math.round(wf.neutral_band_pct) : 20;
  const band = bandPct / 100;
  const pLow = Math.max(4, Math.min(96, 50 * (1 - band)));
  const pHigh = Math.max(4, Math.min(96, 50 * (1 + band)));
  const pAz = Math.max(4, Math.min(96, (wf.az / wf.break_even_az) * 50));
  const beStr = wfFmt(wf.break_even_az, 2);
  const toneCls = scaleTone ? ` ${scaleTone}` : "";
  return `<div class="wf-scale">` +
    `<div class="wf-scale-head"><span class="wf-scale-title">${esc(t("wf.scale.label"))}</span>` +
    `<span class="wf-scale-band num">${esc(t("wf.scale.band", bandPct))}</span></div>` +
    `<div class="wf-scale-stage">` +
      `<div class="wf-tag num${toneCls}" style="left:${pAz}%;transform:translateX(-${pAz}%)">${esc(azStr)}</div>` +
      `<div class="wf-track">` +
        `<span class="wf-zone wf-zone-exp" style="left:0;width:${pLow}%"></span>` +
        `<span class="wf-zone wf-zone-mid" style="left:${pLow}%;width:${pHigh - pLow}%"></span>` +
        `<span class="wf-zone wf-zone-ok" style="left:${pHigh}%;width:${100 - pHigh}%"></span>` +
      `</div>` +
      `<span class="wf-be-tick" style="left:50%"></span>` +
      `<span class="wf-be-lbl num" style="left:50%">${esc(t("wf.kpi.breakeven", beStr))}</span>` +
      `<span class="wf-pin${toneCls}" style="left:${pAz}%"></span>` +
    `</div>` +
    `<div class="wf-scale-ends"><span>${esc(t("wf.scale.expensive"))}</span><span>${esc(t("wf.scale.cheaper"))}</span></div>` +
    `</div>`;
}

function workingFigureRowHtml() {
  const wf = S.status?.working_figure;
  if (!wf || typeof wf !== "object" || Array.isArray(wf)) return "";

  const haveMetrics = wf.supported === true &&
    !["unsupported", "collecting", "standby"].includes(wf.state) &&
    wfNum(wf.az) && wf.az > 0;
  const prefix = wf.is_estimate === true ? "~" : "";
  const azNum = wfNum(wf.az) ? wfFmt(wf.az, 2) : "—";
  const azStr = prefix + azNum;

  let rightText, tone, verdictWord;
  if (!haveMetrics) {
    if (wf.state === "collecting") {
      rightText = "";
      tone = "";
      verdictWord = t("wf.state.collecting");
    } else {
      rightText = wf.state === "standby" ? t("wf.state.standby") : t("wf.state.unsupported");
      tone = "dim";
      verdictWord = rightText;
    }
  } else if (wf.state === "partial") {
    rightText = azStr;
    tone = "";
    verdictWord = t("wf.verdict.partial");
  } else if (wf.state === "limited") {
    rightText = azStr;
    tone = "warn";
    verdictWord = t("wf.verdict.limited");
  } else if (wf.state === "cheaper") {
    rightText = azStr;
    tone = "ok";
    verdictWord = t("wf.verdict.cheaper");
  } else if (wf.state === "more_expensive") {
    rightText = azStr;
    tone = "warn";
    verdictWord = t("wf.verdict.more_expensive");
  } else if (wf.state === "similar") {
    rightText = azStr;
    tone = "";
    verdictWord = t("wf.verdict.similar");
  } else {
    rightText = azStr;
    tone = "";
    verdictWord = t("wf.verdict.measured");
  }
  const cls = `checkup-val${tone ? ` ${tone}` : ""}`;
  const ariaAz = (haveMetrics && wf.is_estimate === true) ? t("wf.aria.estimate", azNum) : azNum;
  const ariaValue = haveMetrics ? `${ariaAz} · ${verdictWord}` : verdictWord;

  let body = `<div class="wf-wrap">`;
  const cur = typeof wf.currency === "string" && wf.currency ? wf.currency : "EUR";
  if (haveMetrics && wf.tariffs_configured === true) {
    const deltaCls = wf.state === "cheaper" ? "ok"
                   : wf.state === "more_expensive" ? "warn"
                   : (wf.state === "limited" && wfNum(wf.cost_delta) && wf.cost_delta > 0) ? "warn"
                   : "";
    const deltaPctStr = wfNum(wf.cost_delta_pct)
      ? `${wf.cost_delta_pct > 0.5 ? "+" : wf.cost_delta_pct < -0.5 ? "−" : ""}${Math.round(Math.abs(wf.cost_delta_pct))}%`
      : "—";
    body += `<div class="wf-kpis wf-kpis-4">` +
      `<div class="wf-kpi"><div class="wf-kpi-label">${esc(t("wf.label"))}</div>` +
        `<div class="wf-kpi-val num">${esc(azStr)}</div>` +
        `<div class="wf-kpi-sub num">${esc(t("wf.kpi.breakeven", wfFmt(wf.break_even_az, 2)))}</div></div>` +
      `<div class="wf-kpi"><div class="wf-kpi-label">${esc(t("wf.kpi.hp_cost"))}</div>` +
        `<div class="wf-kpi-val num">${esc(prefix + wfMoney(wf.cost_wp, cur))}</div>` +
        `<div class="wf-kpi-sub num">${esc(`${prefix}${wfFmt(wf.elec_kwh, 1)} kWh`)}</div></div>` +
      `<div class="wf-kpi"><div class="wf-kpi-label">${esc(t("wf.kpi.gas_cost"))}</div>` +
        `<div class="wf-kpi-val num">${esc(prefix + wfMoney(wf.cost_gas, cur))}</div>` +
        `<div class="wf-kpi-sub num">${esc(`${wfFmt(wf.gas_equiv_kwh, 1)} kWh`)}</div></div>` +
      `<div class="wf-kpi"><div class="wf-kpi-label">${esc(t("wf.kpi.delta"))}</div>` +
        `<div class="wf-kpi-val num${deltaCls ? ` ${deltaCls}` : ""}">${esc(prefix + wfMoney(wf.cost_delta, cur, true))}</div>` +
        `<div class="wf-kpi-sub num">${esc(deltaPctStr)}</div></div>` +
      `</div>`;
    const scaleTone = wf.state === "cheaper" ? "ok"
                    : (wf.state === "more_expensive" || wf.state === "limited") ? "warn" : "";
    body += workingFigureScaleHtml(wf, azStr, scaleTone);
  } else if (haveMetrics) {
    const scopeKey = wf.is_compressor_only === true ? "wf.scope.comp" : "wf.scope.est";
    body += `<div class="wf-kpis">` +
      `<div class="wf-kpi"><div class="wf-kpi-label">${esc(t("wf.label"))}</div>` +
        `<div class="wf-kpi-val num">${esc(azStr)}</div>` +
        `<div class="wf-kpi-sub">${esc(t(scopeKey))}</div></div>` +
      `<div class="wf-kpi"><div class="wf-kpi-label">${esc(t("wf.kpi.energy"))}</div>` +
        `<div class="wf-kpi-val num">${esc(`${wfFmt(wf.heat_kwh, 1)} kWh`)}</div>` +
        `<div class="wf-kpi-sub num">${esc(t("wf.kpi.heat_elec", `${prefix}${wfFmt(wf.elec_kwh, 1)}`))}</div></div>` +
      `</div>`;
  } else if (wf.state === "collecting") {
    const obsS = wfNum(wf.observed_s) ? Math.max(0, wf.observed_s) : 0;
    const obs = checkupDuration(obsS);
    const pct = Math.max(0, Math.min(100, Math.round((obsS / 7200) * 100)));
    body += `<div class="wf-status">` +
      `<div class="wf-status-text">${esc(t("wf.desc.collecting", obs))}</div>` +
      `<div class="wf-prog" aria-hidden="true"><span class="wf-prog-fill" style="width:${pct}%"></span></div>` +
      `</div>`;
  } else if (wf.state === "standby") {
    const obs = wfNum(wf.observed_s) ? checkupDuration(wf.observed_s) : "0m";
    body += `<div class="wf-status"><div class="wf-status-text">${esc(t("wf.desc.standby", obs))}</div></div>`;
  } else {
    body += `<div class="wf-status"><div class="wf-status-text">${esc(t("wf.desc.unsupported"))}</div></div>`;
  }

  const banners = [];
  if (wf.source_fresh === false)
    banners.push(`<div class="wf-banner warn">${esc(t("wf.banner.stale"))}</div>`);
  if (wf.unpaired_buh === true) {
    banners.push(`<div class="wf-banner warn">${esc(t("wf.banner.buh_unpaired"))}</div>`);
  } else if (wf.limited_buh === true) {
    banners.push(`<div class="wf-banner warn">${esc(t("wf.banner.buh_limited"))}</div>`);
  }
  if (wfNum(wf.bsh_excluded_s) && wf.bsh_excluded_s > 0)
    banners.push(`<div class="wf-banner warn">${esc(t("wf.banner.bsh_excluded", checkupDuration(wf.bsh_excluded_s)))}</div>`);
  if (wf.ct_unwired === true)
    banners.push(`<div class="wf-banner warn">${esc(t("wf.banner.ct_unwired"))}</div>`);
  if (banners.length) body += banners.join("");

  const fact = (k, v, num = false) =>
    `<div class="wf-fact"><span class="wf-fact-k">${esc(k)}</span>` +
    `<span class="wf-fact-v${num ? " num" : ""}">${esc(v)}</span></div>`;
  const facts = [];
  if (haveMetrics && wfNum(wf.observed_s)) {
    const cov = wfNum(wf.coverage_pct) ? Math.round(wf.coverage_pct) : 0;
    const obs = checkupDuration(wf.observed_s);
    const winVal = (wf.full_window === false || wf.state === "partial")
      ? `${obs} / 24 h · ${cov}%`
      : (cov < 100 ? `24 h · ${cov}%` : "24 h");
    facts.push(fact(t("wf.ctx.window"), winVal, true));
  }
  if (wf.pel_source === "x10a_ct" || wf.pel_source === "x10a_inv")
    facts.push(fact(t("wf.ctx.power"), wf.pel_source === "x10a_ct" ? t("wf.src.x10a_ct") : t("wf.src.x10a_inv")));
  if (wfNum(wf.outdoor_mean_c) && wfNum(wf.outdoor_min_c)) {
    const mean = wfFmt(wf.outdoor_mean_c, 1);
    const min = wfFmt(wf.outdoor_min_c, 1);
    facts.push(fact(t("wf.ctx.outdoor"), mean === min ? `${mean} °C` : t("wf.ctx.outdoor_range", mean, min), true));
  }
  if (wfNum(wf.defrost_s) && wf.defrost_s > 0)
    facts.push(fact(t("wf.ctx.defrost"), checkupDuration(wf.defrost_s), true));
  if (wfNum(wf.buh_s) && wf.buh_s > 0 && wf.limited_buh !== true && wf.unpaired_buh !== true)
    facts.push(fact(t("wf.ctx.buh"), t("wf.ctx.buh_inc", checkupDuration(wf.buh_s)), true));
  if (wfNum(wf.cooling_excluded_s) && wf.cooling_excluded_s > 0)
    facts.push(fact(t("wf.ctx.cooling"), t("wf.ctx.excluded", checkupDuration(wf.cooling_excluded_s)), true));
  if (facts.length) body += `<div class="wf-facts">${facts.join("")}</div>`;

  const routes = wf.supported === true && wf.routes && typeof wf.routes === "object" ? wf.routes : null;
  let hasInvIdleNote = false;
  if (routes) {
    const rRows = [];
    const fmtRoute = (rt) => {
      const s = wfNum(rt?.s) ? Math.max(0, rt.s) : 0;
      const h = wfNum(rt?.heat_kwh) ? wfFmt(rt.heat_kwh, 1) : "—";
      const e = wfNum(rt?.elec_kwh) ? `${prefix}${wfFmt(rt.elec_kwh, 1)}` : "—";
      const az = wfNum(rt?.az) && rt.az > 0 ? ` · ${prefix}${wfFmt(rt.az, 2)}` : "";
      return `${checkupDuration(s)} · ${h} / ${e} kWh${az}`;
    };
    const spS = wfNum(routes.space?.s) ? routes.space.s : 0;
    const dhwS = wfNum(routes.dhw?.s) ? routes.dhw.s : 0;
    const defS = wfNum(routes.defrost?.s) ? routes.defrost.s : 0;
    const idlS = wfNum(routes.idle?.s) ? routes.idle.s : 0;
    const idlUnkS = wfNum(routes.idle?.unknown_s) ? routes.idle.unknown_s : 0;
    if (spS > 0 || dhwS > 0 || defS > 0 || idlS > 0 || idlUnkS > 0) {
      if (spS > 0 || haveMetrics) rRows.push(fact(t("wf.route.space"), fmtRoute(routes.space), true));
      if (dhwS > 0) rRows.push(fact(t("wf.route.dhw"), fmtRoute(routes.dhw), true));
      if (defS > 0) rRows.push(fact(t("wf.route.defrost"), fmtRoute(routes.defrost), true));
      if (wf.is_compressor_only === true || wf.pel_source === "x10a_inv" || idlUnkS > 0 || routes.idle?.elec_kwh == null) {
        if (idlUnkS > 0 || wf.is_compressor_only === true || wf.pel_source === "x10a_inv") {
          rRows.push(fact(t("wf.route.idle"), t("wf.route.idle_unknown", checkupDuration(idlUnkS)), true));
          hasInvIdleNote = true;
        }
      } else if (idlS > 0 && wfNum(routes.idle?.elec_kwh)) {
        rRows.push(fact(t("wf.route.idle"), `${checkupDuration(idlS)} · ${prefix}${wfFmt(routes.idle.elec_kwh, 2)} kWh`, true));
      }
      if (rRows.length) {
        body += `<div class="wf-facts"><div class="wf-subhead">${esc(t("wf.routes.title"))}</div>${rRows.join("")}</div>`;
      }
    }
  }
  if (hasInvIdleNote) body += `<div class="wf-foot">${esc(t("wf.route.idle_note"))}</div>`;

  let hasCarnotBlock = false;
  if (haveMetrics && (wf.lift_source === "air" || wf.lift_source === "brine") &&
      wfNum(wf.carnot_cop_raw) && wf.carnot_cop_raw > 0 && wfNum(wf.carnot_cop_hx) && wf.carnot_cop_hx > 0) {
    hasCarnotBlock = true;
    const srcLabel = t(wf.lift_source === "brine" ? "wf.lift.brine" : "wf.lift.air");
    const covSuffix = wfNum(wf.lift_coverage_pct) && wf.lift_coverage_pct < 100
      ? ` · ${Math.round(wf.lift_coverage_pct)}%` : "";
    const sinkOff = wfNum(wf.sink_hx_offset_k) ? wf.sink_hx_offset_k : 2;
    const srcOff = wfNum(wf.source_hx_offset_k) ? wf.source_hx_offset_k : (wf.lift_source === "brine" ? -3 : -5);
    const fmtOff = (k) => `${k >= 0 ? "+" : "−"}${wfFmt(Math.abs(k), 0)} K`;
    const lRows = [
      fact(t("wf.lift.mean"), wfNum(wf.lift_mean_k) ? `${wfFmt(wf.lift_mean_k, 1)} K` : "—", true),
      fact(t("wf.lift.carnot_raw"), t("wf.lift.ratio", wfFmt(wf.carnot_cop_raw, 2), Math.round(wf.carnot_ratio_raw_pct || 0)), true),
      fact(t("wf.lift.carnot_hx", fmtOff(sinkOff), fmtOff(srcOff)), t("wf.lift.ratio", wfFmt(wf.carnot_cop_hx, 2), Math.round(wf.carnot_ratio_hx_pct || 0)), true),
    ];
    body += `<div class="wf-facts"><div class="wf-subhead">${esc(`${t("wf.lift.title")} · ${srcLabel}${covSuffix}`)}</div>${lRows.join("")}</div>`;
  }

  const footKey = (haveMetrics && wf.tariffs_configured === true) ? "wf.foot.gas" : "wf.foot.base";
  body += `<div class="wf-foot">${esc(t(footKey))}</div>`;
  if (hasCarnotBlock) body += `<div class="wf-foot">${esc(t("wf.foot.carnot"))}</div>`;
  body += `</div>`;

  return descAccordion("observation:working_figure", t("wf.label"), esc(rightText), cls, body,
                       "", "", undefined, undefined, false, ariaValue);
}

// ── Connections tile (Settings — WiFi · MQTT · Syslog · NTP · Modbus) ─────────────────────────
// One tappable row per link: label, colour-coded value (green connected/synced, yellow reconnecting/
// syncing, red down — the same ok/warn/err semantics the rest of the app uses), a trailing
// pencil that opens that link's existing edit modal (§5.1 in docs/DESIGN.md). MAC/BSSID are dropped
// entirely (bus-level detail nobody edits from here) and the IP address lives in the dashboard
// header (renderHeaderMeta) — it is board identity, not a per-row WiFi fact.
//
// connLinks() derives the network/service rows' state ONCE and both consumers read it: the rows
// themselves and the header dot that summarises them a level up. Re-deriving "is this link healthy"
// for the summary is exactly how a menu ends up claiming everything is fine while the row behind it
// is red. X10A and ENV III live on their own Settings/dashboard surfaces, so the aggregate below
// adds those two independent links from the same red-state facts their own renderers use.
function modbusErrorText(mb) {
  if (!mb || !mb.error) return "";
  const code = String(mb.error_code || "");
  const reg = Number.isFinite(mb.error_register) ? mb.error_register : 0;
  const detail = Number.isFinite(mb.error_detail) ? mb.error_detail : -1;
  if (code === "modbus_exception") {
    const why = t(`modbus.exc.${detail}`);
    return t("modbus.err.exception", reg, detail, why.startsWith("modbus.exc.") ? t("modbus.exc.unknown") : why);
  }
  const key = `modbus.err.${code}`;
  const text = t(key, reg);
  // Forward compatibility: a newer firmware can introduce a structured code before this browser
  // asset knows it. In that case show the complete human-readable API message, never the key name.
  return code && text !== key ? text : String(mb.error);
}

// /status.mqtt.error is deliberately a bounded firmware-owned reason, not a broker address or
// credential. Keep the broker as the row's primary value and translate the known runtime reasons
// into an actionable second line. A newer firmware may add another literal before these assets are
// updated, so unknown text remains visible instead of degrading to an untranslated key.
function mqttErrorText(mqtt) {
  if (!mqtt || !mqtt.error) return "";
  const keys = {
    "waiting for X10A response": "mqtt.err.waiting_x10a",
    "publish task alloc failed": "mqtt.err.task_alloc",
    "tls/tcp error": "mqtt.err.transport",
    "broker refused (auth/creds?)": "mqtt.err.refused",
    "connection error": "mqtt.err.connection",
  };
  const raw = String(mqtt.error);
  return keys[raw] ? t(keys[raw]) : raw;
}

function connLinks() {
  const w = S.status?.wifi || {}, m = S.status?.mqtt || {}, sy = S.status?.syslog || {}, nt = S.status?.ntp || {};
  const links = [];

  // THE WIRE, when there is one. A board on Ethernet has no radio started at all (main.cpp), so its
  // WiFi row below is truthfully "offline" — and that reads as a fault unless this row says what is
  // actually carrying the device. Shown only when a controller was DETECTED: on every board without
  // one there is no wire to have an opinion about, and a permanently-absent row is the thing the
  // modbus/env3 cards already refuse to render (an absent feature is stated by absence).
  //
  // No pencil: unlike WiFi there is nothing to configure — the transport is decided by whether a
  // cable is plugged in, which no dialog can change.
  const eth = S.status?.net?.eth || {};
  if (eth.present) {
    const speed = eth.speed_mbps != null
      ? `${eth.speed_mbps} Mbit/s${eth.full_duplex ? " " + t("conn.eth_fd") : ""}` : "";
    const state = eth.lease ? (speed || t("conn.connected")) : eth.link ? t("conn.eth_no_lease") : t("conn.eth_no_cable");
    links.push({ label: "Ethernet",
      cls: eth.lease ? "ok" : eth.link ? "warn" : "err",
      value: esc(state),
      state });
  }

  // WiFi has no "connecting" state in /status (just connected: true/false), so it is a two-state
  // ok/err row — signal bars keep their own strength-based tone regardless. On a wired board it is
  // deliberately still shown as offline rather than hidden: the radio really is off, and the row
  // above says why.
  if (w.connected && (w.rssi != null || w.ssid)) {
    links.push({ edit: "wifi", label: w.std || "Wi-Fi", cls: "ok",
      value: (w.rssi != null ? signalBars(w.rssi) : "") +
        (w.rssi != null ? ` <span class="conn-dbm">${w.rssi} dBm</span>` : "") +
        (w.ssid ? ` <span class="conn-name">${esc(w.ssid)}</span>` : ""),
      state: w.ssid ? t("conn.connected_to", w.ssid) : t("conn.connected") });
  } else {
    links.push({ edit: "wifi", label: w.std || "Wi-Fi", cls: "err",
      value: t("conn.offline"), state: t("conn.offline") });
  }

  if (!m.configured) {
    links.push({ edit: "mqtt", label: "MQTT", cls: "", value: t("conn.disabled"), state: t("conn.disabled") });
  } else {
    const detail = !m.connected ? mqttErrorText(m) : "";
    links.push({ edit: "mqtt", label: "MQTT",
      cls: m.connected ? "ok" : m.error ? "err" : "warn",
      // No TLS padlock marker: an mqtts:// broker already carries its own scheme in the URL, so the
      // icon only restated what the string says. A schemeless/mqtt:// broker is plaintext and shows none.
      value: esc(m.broker || "—"),
      detail,
      state: m.connected ? t("conn.connected") : detail ? t("conn.error", detail) : t("conn.connecting") });
  }

  if (!sy.configured) {
    links.push({ edit: "syslog", label: "Syslog", cls: "", value: t("conn.disabled"), state: t("conn.disabled") });
  } else {
    // Delivery is gated on DNS only (resolved); reachability is an advisory ping hint — green once
    // resolving, yellow (still forwarding) when the host doesn't answer the probe or resolution is
    // still pending, red on a DNS error.
    links.push({ edit: "syslog", label: "Syslog",
      cls: sy.error ? "err" : sy.resolved ? (sy.reachable ? "ok" : "warn") : "warn",
      value: esc(sy.host ? `${sy.host}:${sy.port || 514}` : "—"),
      state: sy.error ? sy.error : sy.resolved ? (sy.reachable ? t("conn.enabled") : t("conn.enabled_noping")) : t("conn.resolving") });
  }

  // NTP has no "disabled" or error state (unlike MQTT/Syslog) — it always has a server, so it is a
  // two-state ok/warn row keyed on whether the first sync of this boot has landed.
  links.push({ edit: "ntp", label: "NTP", cls: nt.synced ? "ok" : "warn",
    value: esc(nt.server || "—"), state: nt.synced ? t("conn.synced") : t("conn.syncing") });

  // The HomeHub, as its OWN row — never folded into a combined link state with X10A. The two stacks
  // fail for unrelated reasons and either can be down alone, so one merged "connected" would hide
  // exactly the case worth seeing. ALWAYS present, even with no configured address. It used to
  // appear only while the stack
  // was `enabled` — i.e. only once an address existed — which stranded the exact user this setting
  // is for: no address means no task, the row is never drawn,
  // and there is no longer anywhere in the UI to type the address in. The standalone HomeHub card
  // was removed at the same time, so on a board with no X10A and no discovered hub the feature had
  // no reachable entry point at all. A configuration row is not a status readout; it has to exist
  // before the thing it configures does.
  const mbs = S.status?.modbus;
  if (mbs) {
    const off = !mbs.host;
    const detail = !off && mbs.enabled ? modbusErrorText(mbs) : "";
    // This row reports LINK HEALTH, so it uses the shared status palette. Petrol remains reserved
    // for Modbus READING provenance in the value tables, schematic and inspector.
    const cls = off ? "" : mbs.connected ? "ok" : "err";
    const state = off ? t("conn.disabled")
                : mbs.connected ? t("conn.connected")
                : t("conn.offline");
    const endpoint = !off ? `${mbs.host}:${mbs.port || 502}` : "—";
    links.push({ edit: "homehub", label: t("conn.homehub"), cls,
      value: esc(endpoint),
      detail, state: detail ? t("conn.error", detail) : state });
  }

  return S.transportUnavailable === "status"
    ? links.map(l => ({ ...l, cls: "dim", state: t("sys.nodata"), detail: "",
      value: l.edit === "wifi" ? esc(w.ssid || "—") : l.value })) : links;
}
// The row conveys state by colour alone (the value IS the address/name, just tinted) — DESIGN.md
// §9's "status never conveyed by colour alone" would otherwise be broken for colourblind users and
// screen readers, so `state` (a plain-text status word, never shown visually) goes into the row's
// aria-label instead of the generic "Edit X" every other edit affordance in this app uses.
function connRow(l) {
  const aria = l.edit ? t("conn.aria", l.label, l.state) : `${l.label}: ${l.state}`;
  return `<button class="conn-row${l.detail ? " has-detail" : ""}" type="button"${l.edit ? ` data-edit="${esc(l.edit)}"` : " disabled"} aria-label="${esc(aria)}">` +
    `<span class="conn-label">${esc(l.label)}</span>` +
    `<span class="conn-value"><span class="conn-val ${l.cls}">${l.value}</span></span>` +
    `${l.edit ? editIcon : ""}${l.detail ? `<span class="conn-detail-wrap"><span class="conn-detail">${esc(l.detail)}</span></span>` : ""}</button>`;
}
function connectionsHtml() {
  return `<div class="section-label">${esc(t("conn.title"))}</div>` + connLinks().map(connRow).join("");
}
// The links the gear should call out as broken: `err` only. `warn` is the transient half of the
// vocabulary (MQTT still connecting, NTP not yet synced, a syslog host that ignores ping) and every
// boot passes through it, so raising the alarm on warn would leave the gear permanently marked and
// the marker would stop meaning anything. A disabled link (neutral, no class) is a choice, not a fault.
const connDown = () => connLinks().filter((l) => l.cls === "err");

// One status vocabulary for both consumers of the optional sensor link: its schematic pill and the
// Settings alert aggregate. Keeping the transient first sample distinct here prevents either
// surface from calling it a fault while the other still says "collecting".
function env3ConnectionTone(env) {
  return env?.fresh === true ? "ok" : env?.error === "collecting" ? "warn" : "err";
}

// Every broken configured link that must raise the gear's attention marker. X10A is the permanently
// expected heat-pump link and its Protocol-card value is red whenever `connected` is false. ENV III
// is optional: disabled/unsupported is neutral, and the short boot-time `collecting` phase is the
// same transient warning used by its schematic pill. Once configured, an unavailable or stale whole
// sample is a real failure and therefore joins the red network/service rows from connDown().
function settingsConnectionsDown() {
  const down = connDown();
  const hp = S.status?.hp;
  if (hp?.connected === false) down.push({ label: "X10A", cls: "err" });

  const env = S.status?.env3;
  if (env?.enabled === true && env3ConnectionTone(env) === "err")
    down.push({ label: "ENV III", cls: "err" });
  return down;
}

// ── Settings screen (behind the header gear) ─────────────────────────────────────────────────
// The whole configuration on one screen, no menu level in between: Connections, ESP32 / Protocol /
// Firmware and optional plant diagnostics, rendered by esp32CardHtml().
function renderSettings() {
  const snapshot = $("statusSnapshot");
  const otaOnly = S.otaInstalling && !S.status;
  snapshot.hidden = S.transportUnavailable !== "status" && !otaOnly;
  if (!snapshot.hidden) {
    const snapshotLabel = S.status ? `${t("ota.snapshot_label")}: ${t("ota.snapshot_value")}` : t("sys.nodata");
    snapshot.textContent = S.otaInstalling ? snapshotLabel : `${snapshotLabel} · ` +
      t(S.transportBusy ? "toast.busy_retry" : "toast.unreachable");
  }
  if (otaOnly) {
    syncOtaSettingsLock();
    return;
  }
  // Changed status regenerates card markup. Defer writes while an interactive control has focus
  // so replacement cannot close it mid-selection. A scrub also holds its plot's host.
  // The live OTA view is retained separately and repainted after a card update. This lets visible
  // history age during a status refusal without dropping the progress message.
  if (S.scrub) return;
  const a = document.activeElement;
  const picking = !!(a && a.classList && (a.classList.contains("pin-sel") ||
    a.classList.contains("chan-sel") || a.classList.contains("lang-sel") ||
    a.classList.contains("diagnostics-sel") || a.classList.contains("probe-control")));
  if (!picking) {
    $("connTile").hidden = false;             // resumeOta hides the unavailable pre-status shell
    setHtml("connTile", connectionsHtml());
  }
  if (!picking) {
    setHtml("settingsCards", (S.otaCached ? otaSnapshotCardHtml() : "") + esp32CardHtml());
    if (!S.clickHold) {
      S.settingsHydrated = true;
      if (S.otaShown) paintOtaInline();
    }
  }
  $("settingsVer").textContent = "daikin-altherma-esp32 · v" + (S.status?.version || "?");
  syncOtaSettingsLock();
  renderSettingsDot();
}

// A restored frame is valuable only if its age is impossible to miss. Use the same expandable
// information row as the other Settings facts: the compact value says "snapshot", and its tongue
// explains that live reads may be paused and writes are locked until the install finishes.
function otaSnapshotCardHtml() {
  return vcard(t("ota.snapshot_title"), settingsValueInfoRow("ota", "snapshot",
    t("ota.snapshot_label"), t("ota.snapshot_value"), "warn", t("ota.snapshot_help")));
}
// The gear's attention marker. Network/service rows live behind it, while X10A and ENV III report on
// separate surfaces; without this aggregate, a failed configured link can be invisible from the
// dashboard — the screen the user is on all day. The dot is never the sole carrier of the fact: the
// button's accessible name spells it out, which is also what a screen reader announces (§9).
function renderSettingsDot() {
  const n = settingsConnectionsDown().length;
  $("settingsDot").hidden = n === 0;
  $("btnSettings").setAttribute("aria-label", n ? t("nav.settings_alert", n) : t("nav.settings"));
}
