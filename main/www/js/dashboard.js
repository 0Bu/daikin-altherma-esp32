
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
// Dashboard cards: detected unit and value groups share one selectable panel below
// the live diagram. The board (ESP32) card and the
// WiFi/MQTT/Syslog/NTP rows are NOT here: both moved behind the gear onto Settings (renderSettings).
function renderCards(hold = true) {
  // Freeze trend hosts during a scrub so structural updates cannot replace the captured plot.
  // Rows catch up when scrubEnd resumes rendering.
  if (S.scrub || (hold && S.clickHold)) return;
  const card = S.dashboardCard;
  setHtml("valueGroups", statusCardsHtml() +
    valueGroupsHtml(S._values || [], S.status?.hp?.connected), false);
  const selected = syncDashboardCards();
  // A source change can select a card whose charts were paused in this frame.
  if (S.dashboardCard !== card) renderCards(false);
  else {
    for (const slot of selected?.querySelectorAll("[data-chart][inert]") || [])
      slot.inert = false;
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
    if (ensureHistPair(button.dataset.trend, "refresh", button.dataset.trendSource || "")) break;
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
    const slots = [...host.querySelectorAll("[data-chart]"),
      ...(settings?.querySelectorAll("[data-chart]") || [])];
    if (inspector) slots.push(inspector);
    for (const slot of slots) {
      slot.textContent = "";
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
    for (const slot of selected?.querySelectorAll("[data-chart]") || [])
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

// Settings cards rendered below Connections: THREE permanent ESP32-family cards, plus the
// plant-diagnostics card when enabled in the Firmware card.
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
  const linkKnown = typeof hp.connected === "boolean" && S.transportUnavailable !== "status";
  const recovery = s.sys?.safe_mode === true;
  const linkState = !linkKnown ? "sys.nodata" : recovery ? "recovery.title"
    : hp.connected ? "card.online" : "card.offline";
  const protoRows =
    settingsValueInfoRow("protocol", "link", t("card.hplink"),
      t(linkState), !linkKnown || recovery ? "dim" : hp.connected ? "ok" : "err", t("card.hplink_help")) +
    settingsValueInfoRow("protocol", "framing", t("card.protocol"), hp.connected ? proto : "—", "",
      t("card.protocol_help")) +
    pinRow(t("card.rxpin"), "e32Rx", pinsLocked ? hp.rx : picker.rx,
      pinsLocked ? hp.tx : picker.tx, "rx", t("card.rxpin_help")) +
    pinRow(t("card.txpin"), "e32Tx", pinsLocked ? hp.tx : picker.tx,
      pinsLocked ? hp.rx : picker.rx, "tx", t("card.txpin_help")) +
    (hp.connected ? protocolDiagnosticsRow() : "");
  // Firmware — running build, update feed and language.
  const fwRows =
    firmwareRow(s.version) +
    channelRow(s.ota?.channel === "dev" ? "dev" : "release") +
    langRow(uiLangSupported(s.ui?.lang) ? s.ui.lang : "auto");
  return vcard("ESP32", esp32Rows) + vcard(t("card.proto_title"), protoRows) +
         vcard(t("card.fw_title"), fwRows);
}

// How long the board has been up (/status.uptime_s — seconds since boot, esp_timer). TWO units at
// most, coarsest first: at three days nobody is reading the minutes, and a figure that reshuffles
// every second is a clock, not a diagnostic. The unit symbols ("s", "min", "h", "d") are SI and
// stay untranslated across locales. Deliberately NOT the heartbeat's own uptime string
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

const CONN_PROBE_ERROR_KEYS = {
  "Invalid address or port": "conn.err.failed",
  "DNS lookup failed": "conn.err.dns_failed",
  "HomeHub address could not be resolved": "conn.err.dns_failed",
  "Connection timed out": "conn.err.timeout",
  "Connection refused": "conn.err.refused",
  "Host unreachable": "conn.err.host_unreachable",
  "Network unreachable": "conn.err.network_unreachable",
  "Network not connected": "conn.err.network_disconnected",
  "Network disconnected": "conn.err.network_disconnected",
  "Invalid NTP response": "conn.err.invalid_ntp",
  "Connection failed": "conn.err.failed",
  "Send failed": "conn.err.failed",
  "Send failed (transient)": "conn.err.failed",
};

const CONN_PREFLIGHT_CODE_KEYS = {
  dns_failed: "conn.err.dns_failed",
  connect_timeout: "conn.err.timeout",
  connection_refused: "conn.err.refused",
  host_unreachable: "conn.err.host_unreachable",
  network_unreachable: "conn.err.network_unreachable",
  network_disconnected: "conn.err.network_disconnected",
  invalid_reply: "conn.err.invalid_ntp",
  connect_failed: "conn.err.failed",
  invalid_arg: "conn.err.failed",
};

function connProbeErrorText(raw) {
  if (!raw) return "";
  const s = String(raw);
  return CONN_PROBE_ERROR_KEYS[s] ? t(CONN_PROBE_ERROR_KEYS[s]) : s;
}

function connPreflightErrorKey(code, fallback) {
  if (code && CONN_PREFLIGHT_CODE_KEYS[code]) return CONN_PREFLIGHT_CODE_KEYS[code];
  const s = fallback ? String(fallback) : "";
  return CONN_PROBE_ERROR_KEYS[s] || null;
}

function connLinks() {
  const { wifi: w, mqtt: m, syslog: sy, ntp: nt } = S.status || {};
  const links = [];
  // Keep the editor entry while its status section is pending or unavailable.
  const unknown = (edit, label) => {
    const state = t("sys.nodata");
    return { edit, label, cls: "dim", value: state, state };
  };
  const recovery = S.status?.sys?.safe_mode === true && S.transportUnavailable !== "status";
  const paused = (edit, label, endpoint) => {
    const state = t("recovery.title");
    return { edit, label, cls: "dim", value: esc(endpoint) + " · " + esc(state), state };
  };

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

  // Ethernet-first boots may never start the WLAN station, even with saved credentials.
  // Older status frames cannot distinguish that from loss of a running station on a wired board.
  if (typeof w?.connected !== "boolean") {
    links.push(unknown("wifi", "Wi-Fi"));
  } else if (w.connected && (w.rssi != null || w.ssid)) {
    links.push({ edit: "wifi", label: w.std || "Wi-Fi", cls: "ok",
      value: (w.rssi != null ? signalBars(w.rssi) : "") +
        (w.rssi != null ? ` <span class="conn-dbm">${w.rssi} dBm</span>` : "") +
        (w.ssid ? ` <span class="conn-name">${esc(w.ssid)}</span>` : ""),
      state: w.ssid ? t("conn.connected_to", w.ssid) : t("conn.connected") });
  } else {
    const wired = S.status?.net?.kind === "eth" && eth.lease === true;
    const expectedOff = wired && (w.running === false || (w.running == null && w.ssid === ""));
    const state = t(expectedOff ? "hist.state_off" : "conn.offline");
    links.push({ edit: "wifi", label: w.std || "Wi-Fi", cls: wired && w.running !== true ? "" : "err",
      value: state, state });
  }

  if (typeof m?.configured !== "boolean") {
    links.push(unknown("mqtt", "MQTT"));
  } else if (!m.configured) {
    links.push({ edit: "mqtt", label: "MQTT", cls: "", value: t("conn.disabled"), state: t("conn.disabled") });
  } else if (recovery) {
    links.push(paused("mqtt", "MQTT", m.broker || "—"));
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

  if (typeof sy?.configured !== "boolean") {
    links.push(unknown("syslog", "Syslog"));
  } else if (!sy.configured) {
    links.push({ edit: "syslog", label: "Syslog", cls: "", value: t("conn.disabled"), state: t("conn.disabled") });
  } else {
    // Delivery is gated on DNS only (resolved); TCP connect reachability on host:port uses the
    // shared 4-state palette (green when connected, amber while starting/checking, red with cause
    // below on DNS/TCP failure).
    const endpoint = esc(sy.host ? `${sy.host}:${sy.port || 514}` : "—");
    const detail = sy.error
      ? connProbeErrorText(sy.error)
      : (sy.resolved && sy.reachable === false ? t("conn.err.unreachable") : "");
    const ok = sy.resolved && sy.reachable === true && !sy.error;
    const cls = ok ? "ok" : detail ? "err" : "warn";
    const state = ok ? t("conn.enabled")
      : detail ? t("conn.error", detail)
      : sy.resolved ? t("conn.connecting") : t("conn.resolving");
    links.push({ edit: "syslog", label: "Syslog", cls, value: endpoint, detail, state });
  }

  // NTP has no "disabled" state (empty input resets to the compiled default) — green once synced
  // and reachable, amber while initial sync/check is running, red with localized cause on failure.
  if (typeof nt?.synced !== "boolean") {
    links.push(unknown("ntp", "NTP"));
  } else {
    const detail = nt.error
      ? connProbeErrorText(nt.error)
      : (nt.reachable === false && nt.synced ? t("conn.err.unreachable") : "");
    const cls = detail ? "err" : nt.synced ? "ok" : "warn";
    const state = detail ? t("conn.error", detail) : nt.synced ? t("conn.synced") : t("conn.syncing");
    links.push({ edit: "ntp", label: "NTP", cls,
      value: esc(nt.server || "—"), detail, state });
  }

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
  if (mbs && typeof mbs.host !== "string") {
    links.push(unknown("homehub", t("conn.homehub")));
  } else if (recovery && mbs?.host) {
    links.push(paused("homehub", t("conn.homehub"), `${mbs.host}:${mbs.port || 502}`));
  } else if (mbs) {
    const off = !mbs.host;
    const detail = !off && mbs.enabled ? modbusErrorText(mbs) : "";
    const starting = !off && mbs.enabled && !mbs.connected && !detail &&
      (mbs.discovering === true || (mbs.rx === 0 && mbs.fails === 0));
    // This row reports LINK HEALTH, so it uses the shared status palette. Petrol remains reserved
    // for Modbus READING provenance in the value tables, schematic and inspector.
    const cls = off ? "" : mbs.connected ? "ok" : starting ? "warn" : "err";
    const state = off ? t("conn.disabled")
                : mbs.connected ? t("conn.connected")
                : starting ? t("conn.connecting")
                : t("conn.offline");
    const endpoint = !off ? `${mbs.host}:${mbs.port || 502}` : "—";
    links.push({ edit: "homehub", label: t("conn.homehub"), cls,
      value: esc(endpoint),
      detail, state: detail ? t("conn.error", detail) : state });
  }

  return S.transportUnavailable === "status"
    ? links.map(l => ({ ...l, cls: "dim", state: t("sys.nodata"), detail: "",
      value: l.edit === "wifi" && typeof w?.connected === "boolean" ? esc(w.ssid || "—") : l.value })) : links;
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
// vocabulary (MQTT/Syslog/HomeHub still connecting, NTP still syncing) and every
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
  if (!S.status || S.transportUnavailable === "status") return [];
  const down = connDown();
  // Recovery skips X10A and ENV III, while network services above still run.
  if (S.status.sys?.safe_mode === true) return down;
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
    a.classList.contains("probe-control")));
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
