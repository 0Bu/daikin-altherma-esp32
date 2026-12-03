import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Exercise the firmware's assembled/minified page in the Diagnosis card's DHW cooling row
// (`model:health_dhw_loss`), and verify the Tank schematic inspector (`#schem [data-insp="tank"]`) stays clean.
// Fixtures enter through real /status, /values, and /history requests; no chart HTML is injected.
const TANK_HIT = '#schem [data-insp="tank"]';
const DHW_BTN = '#valueGroups button[data-desc="model:health_dhw_loss"]';
const DHW_ROW = '#valueGroups .vitem:has(> button[data-desc="model:health_dhw_loss"])';
const DHW_BODY = `${DHW_ROW} .vdesc-body`;
const DIAG_BRIEF = `${DHW_ROW} .checkup-diagnosis-brief`;
const HIST_HOST = `${DHW_ROW} [data-chart]`;
const PLOT = `${HIST_HOST} [data-hist=dhw_tank]`;
const BANDS = `${HIST_HOST} .vhist-dhw-band`;
const LEGEND_SHOW = `${HIST_HOST} button[data-dhw-cool-show]`;
const READOUT = `${HIST_HOST} .vhist-dhw-readout`;
const NOW = 172800; // 576 * 300s
const SAMPLES = 288;
const RING_B0 = NOW / 300 - SAMPLES; // 288 -> 0 expired slots
const CHART_START_S = NOW - (SAMPLES - 1) * 300; // 86700
const UNIX = Date.parse("2026-11-18T12:00:00Z") / 1000;
const evaluate = (page, fn, arg) => page.evaluate(`(${fn})(${JSON.stringify(arg)})`);

async function settle(page) {
  await page.waitFor(`!S.clickHold && !_pollBusy && !S.histBusy.size &&
    document.getElementById("inspect").getAnimations({subtree: true})
      .every(a => !(a instanceof CSSTransition) || a.playState !== "running") &&
    document.getElementById("valueGroups").getAnimations({subtree: true})
      .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
}

async function tap(page, selector, { xFraction = 0.5, yFraction = 0.5, isPlotBand = false } = {}) {
  await settle(page);
  await page.bringToFront();
  const point = await evaluate(page, async ({ selector, xFraction, yFraction, isPlotBand }) => {
    const node = document.querySelector(selector);
    if (!node) throw new Error("missing DHW target: " + selector);
    node.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) throw new Error("hidden DHW target: " + selector);
    const x = box.left + box.width * xFraction;
    const y = box.top + box.height * yFraction;
    const hit = document.elementFromPoint(x, y);
    const container = isPlotBand ? node.closest(".vhist-plot") : node;
    return {
      x, y,
      disabled: !!node.disabled,
      reachable: !!container && (hit === container || container.contains(hit)),
      hit: hit?.outerHTML.slice(0, 180),
    };
  }, { selector, xFraction, yFraction, isPlotBand });
  assert.equal(point.disabled, false, "DHW action must be enabled: " + selector);
  assert.equal(point.reachable, true, "DHW target must survive native hit testing: " +
    selector + " " + JSON.stringify(point));
  await page.nativeClick(point.x, point.y);
  await page.frame();
}

async function key(page, name, code, keyCode) {
  await page.key(page.inputMode === "touch" && name === " " ? "Space" : name, { code, keyCode });
  await page.frame();
}

function makeTimeline() {
  const windowAt = (ago, duration, rate, pump_marker, draw_marker, circulation = "unknown") => ({
    start_s: NOW - ago, end_s: NOW - ago + duration, rate_k_h: rate,
    observed_s: duration, pump_marker, draw_marker, circulation,
  });
  return {
    epoch: 1, window_end_s: NOW, since_s: NOW - 80000, observed_end_s: NOW,
    unix_s: UNIX, live: true,
    windows: [
      windowAt(78000, 3600, 1.8, false, false, "off_settled"), // quiet + circ off
      windowAt(64000, 3600, 0.4, false, false, "unknown"),     // < 0.8 -> must remain unshaded
      windowAt(46000, 3600, 1.2, false, true, "unknown"),      // draw + unknown circ (2 sentences)
      windowAt(24000, 3600, 2.7, true, true, "on"),            // peak: pump + draw + circ on
      windowAt(10000, 3600, 1.4, true, false, "off"),          // pump + circ off
    ],
  };
}

function makeHistories(bootId, epoch, t0, offset = 0) {
  const v = Array.from({ length: SAMPLES }, (_, i) => (i >= 110 && i <= 116 ? null : 500 - Math.round(i / 4) + offset));
  return {
    "x10a:dhw_tank": { ok: true, id: "dhw_tank", source: "x10a", epoch, boot_id: bootId, dt: 300, unit: "°C", b0: RING_B0, t0, v },
    "modbus:dhw_tank": { ok: true, id: "dhw_tank", source: "modbus", epoch, boot_id: bootId, dt: 300, unit: "°C", b0: RING_B0, t0, v: v.map(n => (n == null ? null : n + 12)) },
  };
}

async function assertLayout(page, context) {
  const result = await evaluate(page, (sel) => {
    const card = document.querySelector(sel), outside = [], clipped = [], unnamed = [];
    const shown = node => {
      if (node.closest("[hidden]")) return false;
      const r = node.getBoundingClientRect(), s = getComputedStyle(node);
      return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility === "visible";
    };
    if (!card || !shown(card)) {
      return {
        present: false, outside, clipped, unnamed,
        lang: document.documentElement.lang, overflow: 0, fits: false, text: "",
      };
    }
    for (const node of [card, ...card.querySelectorAll("*")]) {
      if (!shown(node)) continue;
      const r = node.getBoundingClientRect(), s = getComputedStyle(node);
      const label = node.tagName + "." + (typeof node.className === "string" ? node.className : "");
      if (r.left < -1 || r.right > innerWidth + 1) outside.push(label);
      if ((["hidden", "clip"].includes(s.overflowX) && node.scrollWidth > node.clientWidth + 1) ||
          (["hidden", "clip"].includes(s.overflowY) && node.scrollHeight > node.clientHeight + 1)) clipped.push(label);
      if (node.matches("button")) {
        const name = node.getAttribute("aria-label") || node.textContent.trim();
        if (!name) unnamed.push(label);
      }
    }
    return {
      present: true,
      outside, clipped, unnamed,
      lang: document.documentElement.lang,
      overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
      fits: card.scrollWidth <= card.clientWidth + 1,
      text: card.textContent,
    };
  }, DHW_BODY);
  assert.ok(result.present, `${context}: DHW diagnosis body must be visible`);
  assert.ok(result.overflow <= 1 && result.fits, `${context}: DHW diagnosis panel must fit without horizontal overflow`);
  assert.deepEqual(result.outside, [], `${context}: no offscreen controls or copy`);
  assert.deepEqual(result.clipped, [], `${context}: no clipped controls or copy`);
  assert.deepEqual(result.unnamed, [], `${context}: controls must have accessible names`);
  assert.doesNotMatch(result.text, /check\.(?:dhw|status)\.|NaN|Infinity|undefined/,
    `${context}: no missing translation keys or fabricated numeric evidence`);
  return result;
}

async function capture(page, context) {
  const directory = process.env.DAIKIN_BROWSER_EVIDENCE_DIR;
  if (!directory) return;
  assert.ok(path.isAbsolute(directory), "DHW evidence directory must be absolute");
  const original = await evaluate(page, (sel) => ({
    width: innerWidth, height: innerHeight,
    cardHeight: document.querySelector(sel)?.getBoundingClientRect().height || 0,
  }), DHW_ROW);
  const expanded = typeof page.viewport === "function" && original.cardHeight + 240 > original.height;
  try {
    if (expanded) await page.viewport(original.width, Math.ceil(original.cardHeight + 240));
    const { clip, scroll } = await evaluate(page, async (sel) => {
      const node = document.querySelector(sel);
      node.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const r = node.getBoundingClientRect();
      return { clip: { x: r.left, y: r.top, width: r.width, height: r.height }, scroll: { x: scrollX, y: scrollY } };
    }, DHW_ROW);
    const image = page.screenshotClip ? await page.screenshotClip(clip) : Buffer.from((await page.send(
      "Page.captureScreenshot", { format: "png", captureBeyondViewport: true,
        clip: { ...clip, x: clip.x + scroll.x, y: clip.y + scroll.y, scale: 1 } })).data, "base64");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, context.replaceAll("/", "-") + ".png"), image);
  } finally {
    if (expanded) { await page.viewport(original.width, original.height); await settle(page); }
  }
}

export async function assertDhwTimeline(page, server, context, { locales = false } = {}) {
  await page.focusEmulation(true);
  await page.evaluate("pollStop(); pollSchedule = () => {}; true");
  await page.waitFor("!_pollBusy && !S.histBusy.size");
  const originalStatus = await page.evaluate(`(() => {
    window.__dhwBrowserOriginal = {
      state: Object.fromEntries(Object.entries(S).map(([k, v]) =>
        [k, v instanceof Map ? new Map(v) : v instanceof Set ? new Set(v) : v])),
      lang: LANG,
    };
    return S.status;
  })()`);

  const status = structuredClone(originalStatus);
  const timeline = makeTimeline();
  const check = {
    id: "dhw_loss", verdict: "ok", evidence: "observation", reason: "observation_only",
    observed_s: 28800, required_s: 0, max_k_h: 2.7, windows: 5,
    high_windows: 4, high_with_pump: 1, high_pump_off: 1, circulation_on_s: 900, circulation_known_s: 14400,
    blocked: false, timeline,
  };
  Object.assign(status, {
    boot_id: "dhw-browser-fixture",
    uptime_s: NOW,
    ui: { ...status.ui, lang: "en" },
    hp: { ...status.hp, connected: true },
    circulation_source: { configured: true, name: "DHW circulation pump" },
    diagnostics: { ...status.diagnostics, enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a", "modbus"] },
    modbus: { ...status.modbus, host: "192.0.2.20", enabled: true, connected: true, profile: "homehub" },
    history: {
      epoch: 1,
      rows: [{ id: "dhw_tank", label: "DHW tank temp. (R5T)" }],
      modbus_rows: [{ id: "dhw_tank", label: "Tank temperature" }],
    },
    ntp: { ...status.ntp, synced: true, time: new Date(UNIX * 1000).toISOString() },
    health: {
      status: "ok", source: "x10a", source_fresh: true, source_age_s: 0,
      persist: "flash", full_span: true, span_s: 86400,
      checks: [
        { id: "fault", verdict: "ok", evidence: "manufacturer", active: 0, observed_s: 3600 },
        check,
      ],
    },
  });

  let tick = 0, revision = 0, histT0 = UNIX - (SAMPLES - 1) * 300;
  const values = () => ({
    values: [
      { concept: "dhw_tank", label: "DHW tank temp. (R5T)", value: (44 + ++tick / 10).toFixed(1), unit: "°C", reg: 0x61, group: "Domestic hot water" },
      { label: "DHW setpoint", value: "48", unit: "°C", reg: 0x60, group: "Domestic hot water" },
    ],
    modbus: [
      { off: 14, label: "Tank temperature", value: 47.2, unit: "°C", history: "dhw_tank", concept: "dhw_tank" },
    ],
  });

  const publish = async () => {
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await page.waitFor("!_pollBusy && !S.clickHold && !S.scrub");
    status.uptime_s = NOW + ++revision;
    status.ntp.time = status.ntp.synced ? new Date((UNIX + revision) * 1000).toISOString() : null;
    if (check.timeline) {
      check.timeline.window_end_s = status.uptime_s;
      if (check.timeline.observed_end_s != null && check.timeline.live) check.timeline.observed_end_s = status.uptime_s;
      if (Object.hasOwn(check.timeline, "unix_s")) check.timeline.unix_s = UNIX + revision;
    }
    const histories = makeHistories(status.boot_id, status.history.epoch, histT0, revision % 3);
    server.setTelemetry({ status, values, histories });
    const reqBefore = server.valuesRequests;
    await page.evaluate("pollSchedule = window.__browserPollSchedule; pollNow(); true");
    await page.waitFor(`S.status?.boot_id === ${JSON.stringify(status.boot_id)} &&
      S.status.uptime_s === ${status.uptime_s} && !_pollBusy`, { timeoutMs: 12000 });
    assert.ok(server.valuesRequests > reqBefore, `${context}: poll must fetch real values`);
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await settle(page);
  };

  try {
    await page.evaluate(`(() => {
      S.hist = new Map(); S.histPin = new Map(); S.histHidden = new Map();
      S.histBusy = new Set(); S.histRequests = new Map(); S.histAwait = new Map();
      S.histIdentity = null; S.histUptime = null; S.descOpen = new Set();
      S.scrub = null; S.clickHold = false; S.insp = null; S.dhwCoolSelection = null;
      S.dhwCoolHidden = false;
      S.dashboardCard = "diagnosis";
      showStage("dashboard");
      return true;
    })()`);
    await publish();

    // 1. Verify model:health_dhw_loss IS rendered in the Diagnosis card (#valueGroups) and Tank inspector stays clean.
    assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(DHW_BTN)}))`), true,
      `${context}: Diagnosis card must render button[data-desc="model:health_dhw_loss"]`);
    await tap(page, TANK_HIT);
    await page.waitFor(`S.insp === "tank" && Boolean(document.querySelector("#inspHist [data-hist=dhw_tank]"))`);
    await settle(page);
    assert.deepEqual(await page.evaluate(`({
      hasBands: document.querySelectorAll("#inspHist .vhist-dhw-band").length,
      hasLegacyBox: Boolean(document.getElementById("inspFlowDiagnosis")),
      plotPresent: Boolean(document.querySelector("#inspHist [data-hist=dhw_tank] .vhist-line")),
      hasX10aLegend: Boolean(document.querySelector('#inspHist [data-hist-series="x10a"]')),
      hasModbusLegend: Boolean(document.querySelector('#inspHist [data-hist-series="modbus"]')),
      hasModbusArea: Boolean(document.querySelector("#inspHist [data-hist=dhw_tank] svg > .vhist-area.mb")),
    })`), {
      hasBands: 0, hasLegacyBox: false, plotPresent: true,
      hasX10aLegend: true, hasModbusLegend: true, hasModbusArea: true,
    },
    `${context}: Tank schematic inspector renders a clean dual-source 24 h curve without diagnosis overlay`);
    await tap(page, "#inspClose");
    await page.waitFor("!S.insp && !S.clickHold");

    // 2. Expand model:health_dhw_loss inside the Diagnosis card.
    await tap(page, DHW_BTN);
    await page.waitFor(`S.descOpen.has("model:health_dhw_loss") && Boolean(document.querySelector(${JSON.stringify(PLOT)}))`);
    await settle(page);
    await assertLayout(page, `${context}/initial`);
    await capture(page, `${context}/initial`);

    // 3. Verify shaded bands under #dhwCoolingClip: only >= 0.8 windows shaded, peak marked, gaps unshaded, --dhw-cooling colour.
    const expectedShaded = timeline.windows.filter(w => w.rate_k_h >= 0.8); // 4 windows: quiet, draw, peak(both), pump
    const rendered = await evaluate(page, ({ plotSel, bandsSel, legendSel, briefSel, gapAtS, chartStartUnix }) => {
      const plot = document.querySelector(plotSel);
      const bands = [...document.querySelectorAll(bandsSel)];
      const legend = document.querySelector(legendSel);
      const clip = plot.querySelector("#dhwCoolingClip");
      const clipPaths = [...clip.querySelectorAll("path")];
      const drawnX10a = [...plot.querySelectorAll("svg > .vhist-area:not(.mb)")];
      const drawnMb = [...plot.querySelectorAll("svg > .vhist-line.mb, svg > .vhist-area.mb")];
      const legendSeriesBtns = [...plot.closest(".vhist").querySelectorAll("[data-hist-series]")];
      const filled = (x, y) => clipPaths.some(p => p.isPointInFill(new DOMPoint(x, y)));
      const style = getComputedStyle(bands[0]);
      const colour = document.createElement("canvas").getContext("2d");
      colour.fillStyle = style.fill;
      colour.fillRect(0, 0, 1, 1);
      const [r, g, b] = colour.getImageData(0, 0, 1, 1).data;
      const gapX = ((gapAtS - chartStartUnix) / ((288 - 1) * 300)) * HIST_W;
      return {
        plotSourceAttr: plot.dataset.source,
        sourceAttr: plot.dataset.dhwSource,
        noModbusCurve: drawnMb.length === 0,
        noSeriesButtons: legendSeriesBtns.length === 0,
        bands: bands.map(el => ({
          end: Number(el.dataset.dhwBand),
          rate: Number(el.dataset.dhwRate),
          peak: el.classList.contains("is-peak"),
          clipParent: el.parentElement.getAttribute("clip-path"),
        })),
        clipMatchesX10a: clipPaths.length > 0 && clipPaths.map(p => p.getAttribute("d")).join() === drawnX10a.map(p => p.getAttribute("d")).join(),
        gapUnfilled: !filled(gapX, HIST_H - 1),
        aboveUnfilled: !filled(HIST_W / 2, 1),
        belowFilled: filled(HIST_W * 0.9, HIST_H - 1),
        pinkTone: r > g && b > g && Number(style.fillOpacity) > 0 && Number(style.fillOpacity) < 1 && getComputedStyle(legend).color === style.fill,
        legendText: legend.textContent,
        briefText: document.querySelector(briefSel).innerText,
      };
    }, { plotSel: PLOT, bandsSel: BANDS, legendSel: LEGEND_SHOW, briefSel: DIAG_BRIEF,
         gapAtS: UNIX - (NOW - (CHART_START_S + 113 * 300)), chartStartUnix: histT0 });

    assert.equal(rendered.plotSourceAttr, "x10a", `${context}: plot locks to single X10A source`);
    assert.equal(rendered.sourceAttr, "x10a", `${context}: plot binds to X10A source`);
    assert.equal(rendered.noModbusCurve, true, `${context}: X10A diagnosis chart must not overlay Modbus curve`);
    assert.equal(rendered.noSeriesButtons, true, `${context}: X10A single-source legend omits X10A/Modbus toggles`);
    assert.deepEqual(rendered.bands.map(b => b.end), expectedShaded.map(w => w.end_s),
      `${context}: only rate_k_h >= 0.8 windows render .vhist-dhw-band (0.4 is excluded)`);
    assert.deepEqual(rendered.bands.map(b => b.peak), [false, false, true, false],
      `${context}: .is-peak marks only the strongest 2.7 °C/h window`);
    assert.ok(rendered.bands.every(b => b.clipParent === "url(#dhwCoolingClip)"),
      `${context}: all bands clip to #dhwCoolingClip`);
    assert.deepEqual([rendered.clipMatchesX10a, rendered.gapUnfilled, rendered.aboveUnfilled, rendered.belowFilled, rendered.pinkTone],
      [true, true, true, true, true], `${context}: cooling bands clip strictly to the X10A curve and leave gaps unshaded`);
    assert.equal(rendered.legendText, await page.evaluate('t("check.dhw_loss")'));
    assert.ok(rendered.briefText.includes("X10A") && rendered.briefText.includes("2.7 °C/h"),
      `${context}: DHW diagnosis brief shows strongest cooling rate`);
    assert.ok(rendered.briefText.includes("4 strong cooling phase(s)") && rendered.briefText.includes("DHW circulation pump"),
      `${context}: DHW diagnosis brief shows 24-h external circulation correlation`);

    // 4. Native tap selection + tap-again toggle + tap-outside dismiss + legend visibility toggle.
    const expectedExplanation = async (win) => page.evaluate(`(() => {
      const w = ${JSON.stringify(win)};
      return checkupDhwCoolingExplanation(w);
    })()`);
    const assertSelected = async (win, ctx) => {
      const state = await evaluate(page, ({ bandsSel, readoutSel, hostSel }) => {
        const bands = [...document.querySelectorAll(bandsSel)];
        const selected = bands.filter(b => b.classList.contains("selected"));
        const readout = document.querySelector(readoutSel);
        const strong = readout?.querySelector("strong")?.textContent || "";
        const span = readout?.querySelector("span")?.textContent || "";
        return {
          selectedEnds: selected.map(b => Number(b.dataset.dhwBand)),
          hidden: readout?.hidden,
          strong, span,
          sentences: span.split(/[.!?。！？]+/).filter(s => s.trim()).length,
          belowChart: document.querySelector(`${hostSel} .vhist-plot`).getBoundingClientRect().bottom <= readout.getBoundingClientRect().top,
          pinned: S.histPin.has("dhw_tank"),
        };
      }, { bandsSel: BANDS, readoutSel: READOUT, hostSel: HIST_HOST });
      assert.deepEqual(state.selectedEnds, [win.end_s], `${ctx}: selected band must match ${win.end_s}`);
      assert.equal(state.hidden, false, `${ctx}: .vhist-dhw-readout must be visible`);
      assert.equal(state.belowChart, true, `${ctx}: readout must appear below the chart`);
      assert.equal(state.pinned, false, `${ctx}: selecting a cooling band must not pin the curve`);
      assert.ok(state.strong.includes(`${win.rate_k_h} °C/h`), `${ctx}: readout header shows rate`);
      assert.ok(state.sentences >= 2 && state.sentences <= 3, `${ctx}: readout explanation 2..3 sentences`);
      assert.equal(state.span, await expectedExplanation(win), `${ctx}: readout explanation matches correlation`);
    };
    const assertDeselected = async (ctx) => {
      const state = await evaluate(page, ({ bandsSel, readoutSel }) => ({
        selected: document.querySelectorAll(bandsSel + ".selected").length,
        hidden: document.querySelector(readoutSel)?.hidden ?? true,
        sel: S.dhwCoolSelection,
      }), { bandsSel: BANDS, readoutSel: READOUT });
      assert.deepEqual(state, { selected: 0, hidden: true, sel: null }, `${ctx}: cooling selection must be cleared`);
    };

    const [wQuiet, wLow, wDraw, wPeak, wPump] = timeline.windows;
    for (const [label, win] of [["quiet", wQuiet], ["draw", wDraw], ["pump-draw", wPeak], ["pump", wPump]]) {
      await tap(page, `${BANDS}[data-dhw-band="${win.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
      await assertSelected(win, `${context}/tap-${label}`);
    }
    await capture(page, `${context}/peak-selected`);

    // Tap the SAME selected band again -> must deselect and hide readout without pinning.
    await tap(page, `${BANDS}[data-dhw-band="${wPump.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
    await assertDeselected(`${context}/tap-same-toggles-off`);
    assert.equal(await page.evaluate('S.histPin.has("dhw_tank")'), false,
      `${context}: second tap on selected band must not pin the curve`);

    // Select band again, tap above curve / unshaded region -> dismisses readout & pins timestamp cleanly.
    await tap(page, `${BANDS}[data-dhw-band="${wPeak.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
    await assertSelected(wPeak, `${context}/reselect-peak`);
    const lowPoint = await evaluate(page, ({ plotSel, lowStartS, lowEndS, chartStartUnix, nowS, unixNow }) => {
      const plot = document.querySelector(plotSel);
      const r = plot.getBoundingClientRect();
      const midUnix = unixNow - (nowS - (lowStartS + lowEndS) / 2);
      const frac = (midUnix - chartStartUnix) / ((288 - 1) * 300);
      return { x: r.left + frac * r.width, y: r.top + r.height * 0.85 };
    }, { plotSel: PLOT, lowStartS: wLow.start_s, lowEndS: wLow.end_s, chartStartUnix: histT0, nowS: status.uptime_s, unixNow: UNIX + revision });
    await page.bringToFront();
    await page.nativeClick(lowPoint.x, lowPoint.y);
    await page.frame();
    await assertDeselected(`${context}/tap-unshaded-clears-selection`);
    assert.equal(await page.evaluate('S.histPin.has("dhw_tank")'), true,
      `${context}: tapping outside cooling bands still pins timestamps`);
    await page.waitFor("!S.clickHold && !S.scrub");
    await page.evaluate('S.histPin.delete("dhw_tank"); renderApp(); true');

    // Legend button [data-dhw-cool-show] toggles cooling bands visibility & strikethrough without selecting bands.
    await tap(page, `${BANDS}[data-dhw-band="${wPeak.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
    await assertSelected(wPeak, `${context}/before-legend-hide`);
    await tap(page, LEGEND_SHOW);
    const hiddenState = await evaluate(page, ({ legendSel, bandsSel, readoutSel }) => {
      const btn = document.querySelector(legendSel);
      return {
        pressed: btn?.getAttribute("aria-pressed"),
        lineThrough: btn ? getComputedStyle(btn).textDecorationLine : "",
        bands: document.querySelectorAll(bandsSel).length,
        readoutExists: !!document.querySelector(readoutSel),
        hiddenFlag: S.dhwCoolHidden,
      };
    }, { legendSel: LEGEND_SHOW, bandsSel: BANDS, readoutSel: READOUT });
    assert.equal(hiddenState.pressed, "false");
    assert.ok(hiddenState.lineThrough.includes("line-through"), `${context}: hidden legend must use strikethrough`);
    assert.equal(hiddenState.bands, 0);
    assert.equal(hiddenState.readoutExists, false);
    assert.equal(hiddenState.hiddenFlag, true);
    assert.ok(!(await page.evaluate(`document.querySelector(${JSON.stringify(DIAG_BRIEF)}).innerText`)).includes(await page.evaluate('t("check.dhw.locations_missing")')),
      `${context}: hiding bands in legend must not trigger locations_missing`);
    await capture(page, `${context}/legend-hidden`);

    // Keyboard Enter on focused legend button toggles bands back ON without auto-opening a readout.
    await evaluate(page, sel => document.querySelector(sel).focus(), LEGEND_SHOW);
    await key(page, "Enter", "Enter", 13);
    await settle(page);
    const shownAgain = await evaluate(page, ({ legendSel, bandsSel, readoutSel }) => ({
      pressed: document.querySelector(legendSel)?.getAttribute("aria-pressed"),
      bands: document.querySelectorAll(bandsSel).length,
      readoutHidden: document.querySelector(readoutSel)?.hidden ?? true,
    }), { legendSel: LEGEND_SHOW, bandsSel: BANDS, readoutSel: READOUT });
    assert.deepEqual(shownAgain, { pressed: "true", bands: 4, readoutHidden: true },
      `${context}: re-enabling cooling bands shows all bands without opening a readout`);

    // Keyboard scrub on the plot still reads the numeric curve.
    await evaluate(page, sel => document.querySelector(sel).focus(), PLOT);
    await key(page, "End", "End", 35);
    assert.equal(await evaluate(page, sel => !document.querySelector(sel).querySelector(".vhist-mark.vhist-live[data-source=x10a]").hidden, PLOT), true,
      `${context}: keyboard scrub still updates live marker on numeric curve`);

    // 6. Tank inspector S.histHidden isolation: hiding X10A in Tank inspector must not hide single-source X10A curve or bands here.
    await page.evaluate('S.histHidden.set("dhw_tank", new Set(["x10a"])); renderApp(); true');
    await settle(page);
    assert.equal(await evaluate(page, sel => document.querySelectorAll(sel).length, BANDS), 4,
      `${context}: Tank inspector S.histHidden must not suppress single-source cooling bands`);
    assert.equal(await evaluate(page, sel => document.querySelector(sel)?.dataset?.source, PLOT), "x10a",
      `${context}: single-source X10A plot stays active despite S.histHidden`);
    await page.evaluate('S.histHidden.clear(); renderApp(); true');
    await settle(page);

    // 7. Modbus source switching: chart switches exclusively to Modbus curve (no X10A overlay), shows disabled Modbus badge, and brief labels Modbus.
    status.health.source = status.diagnostics.source = status.diagnostics.effective_source = "modbus";
    await publish();
    assert.deepEqual(await evaluate(page, ({ plotSel, bandsSel, briefSel, hostSel }) => {
      const plot = document.querySelector(plotSel);
      const clip = [...plot.querySelectorAll("#dhwCoolingClip path")].map(p => p.getAttribute("d")).join();
      const mb = [...plot.querySelectorAll("svg > .vhist-area.mb")].map(p => p.getAttribute("d")).join();
      const x10aArea = [...plot.querySelectorAll("svg > .vhist-area:not(.mb)")];
      const mbBtn = document.querySelector(`${hostSel} [data-hist-series="modbus"]`);
      const x10aBtn = document.querySelector(`${hostSel} [data-hist-series="x10a"]`);
      return {
        plotSource: plot.dataset.source,
        source: plot.dataset.dhwSource,
        bands: document.querySelectorAll(bandsSel).length,
        clipMatchesModbus: clip.length > 0 && clip === mb,
        noX10aCurve: x10aArea.length === 0,
        mbBadgeDisabled: Boolean(mbBtn && mbBtn.disabled),
        noX10aBadge: !x10aBtn,
        brief: document.querySelector(briefSel).innerText.includes("Modbus"),
      };
    }, { plotSel: PLOT, bandsSel: BANDS, briefSel: DIAG_BRIEF, hostSel: HIST_HOST }), {
      plotSource: "modbus", source: "modbus", bands: 4, clipMatchesModbus: true,
      noX10aCurve: true, mbBadgeDisabled: true, noX10aBadge: true, brief: true,
    },
    `${context}: Modbus diagnosis renders exclusively Modbus curve with static Modbus legend badge`);

    // 7b. Pure Modbus-only board without X10A (hp.connected: false, values: [], only modbus_rows).
    const savedHp = structuredClone(status.hp);
    const savedDiag = structuredClone(status.diagnostics);
    const savedRows = structuredClone(status.history.rows);
    status.hp = { ...status.hp, connected: false, values: 0 };
    status.diagnostics = { enabled: true, source: "modbus", effective_source: "modbus", available_sources: ["modbus"] };
    status.health.source = "modbus";
    status.history.rows = [];
    status.history.epoch += 1;
    // Empty/waiting state on pure Modbus-only must show labelled DHW tank cooling · Modbus header.
    Object.assign(check, { verdict: "collecting", blocked: false, max_k_h: null, windows: 0, high_windows: 0, timeline: { ...timeline, windows: [] } });
    server.setTelemetry({ status, values: () => ({ values: [], modbus: values().modbus }), histories: makeHistories(status.boot_id, status.history.epoch, histT0, revision % 3) });
    await page.evaluate("pollSchedule = window.__browserPollSchedule; pollNow(); true");
    await page.waitFor(`S.status?.history?.epoch === ${status.history.epoch} && !_pollBusy`, { timeoutMs: 12000 });
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await settle(page);
    assert.ok((await page.evaluate(`document.querySelector(${JSON.stringify(DIAG_BRIEF)}).innerText`)).includes("DHW tank cooling · Modbus"),
      `${context}: Modbus-only waiting state shows labelled DHW header`);
    // Active windows on pure Modbus-only (with no X10A history rows) render bands clipped strictly to Modbus curve.
    Object.assign(check, {
      verdict: "ok", blocked: false, max_k_h: 2.7, windows: 5,
      high_windows: 4, high_with_pump: 1, high_pump_off: 1, circulation_on_s: 900, circulation_known_s: 14400,
      timeline,
    });
    server.setTelemetry({ status, values: () => ({ values: [], modbus: values().modbus }), histories: makeHistories(status.boot_id, status.history.epoch, histT0, revision % 3) });
    await page.evaluate("pollSchedule = window.__browserPollSchedule; pollNow(); true");
    await page.waitFor(`document.querySelectorAll(${JSON.stringify(BANDS)}).length === 4 && !_pollBusy`, { timeoutMs: 12000 });
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await settle(page);
    await tap(page, `${BANDS}[data-dhw-band="${wPeak.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
    await capture(page, `${context}/modbus-only`);
    await tap(page, `${BANDS}[data-dhw-band="${wPeak.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
    status.hp = savedHp;
    status.diagnostics = savedDiag;
    status.history.rows = savedRows;
    status.history.epoch += 1;
    status.health.source = "x10a";

    // 8. Relative (unsynced) timeline + undated trend: bands still align without wall dates.
    const savedUnix = timeline.unix_s;
    const savedT0 = histT0;
    delete timeline.unix_s;
    status.ntp.synced = false;
    status.history.epoch += 1;
    histT0 = null;
    await publish();
    assert.equal(await evaluate(page, sel => document.querySelectorAll(sel).length, BANDS), 4,
      `${context}: live unsynced timeline aligns on relative trend`);
    await tap(page, `${BANDS}[data-dhw-band="${wPeak.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
    const relHeader = await page.evaluate(`document.querySelector(${JSON.stringify(READOUT)} + " strong").textContent`);
    assert.doesNotMatch(relHeader, /2026|GMT|UTC/, `${context}: relative mode must not fabricate wall dates`);
    await tap(page, `${BANDS}[data-dhw-band="${wPeak.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
    timeline.unix_s = savedUnix;
    status.ntp.synced = true;
    status.history.epoch += 1;
    histT0 = savedT0;

    // 9. DHW diagnosis brief states: locations_missing, stale, blocked (no_window), waiting, unavailable, disabled.
    const diagText = () => page.evaluate(`document.querySelector(${JSON.stringify(DIAG_BRIEF)}).innerText`);

    // locations_missing when max_k_h >= 0.8 and no visible bands
    timeline.windows = [wLow]; // only 0.4 < 0.8 -> 0 visible bands while max_k_h is 2.7
    await publish();
    assert.equal(await evaluate(page, sel => document.querySelectorAll(sel).length, BANDS), 0);
    assert.ok((await diagText()).includes(await page.evaluate('t("check.dhw.locations_missing")')),
      `${context}: missing visible bands for >= 0.8 rate shows locations_missing`);

    // stale when source_fresh === false (and when !timeline.live)
    timeline.windows = makeTimeline().windows;
    status.health.source_fresh = false;
    await publish();
    assert.ok((await diagText()).includes(await page.evaluate('t("check.dhw.stale")')),
      `${context}: source_fresh=false shows stale caveat`);
    status.health.source_fresh = true;
    timeline.live = false;
    await publish();
    assert.ok((await diagText()).includes(await page.evaluate('t("check.dhw.stale")')),
      `${context}: !timeline.live shows stale caveat`);
    timeline.live = true;

    // blocked -> no_window
    Object.assign(check, { verdict: "unavailable", blocked: true, max_k_h: null, windows: 0, timeline: { ...timeline, windows: [] } });
    await publish();
    assert.equal(await evaluate(page, sel => document.querySelectorAll(sel).length, BANDS), 0);
    assert.ok((await diagText()).includes(await page.evaluate('t("check.dhw.no_window")')),
      `${context}: blocked shows no_window`);

    // collecting -> waiting
    Object.assign(check, { verdict: "collecting", blocked: false, max_k_h: null, windows: 0 });
    await publish();
    assert.ok((await diagText()).includes(await page.evaluate('t("check.dhw.waiting")')),
      `${context}: collecting shows waiting`);

    // unavailable -> N/A
    Object.assign(check, { verdict: "unavailable", blocked: false, max_k_h: null, windows: 0 });
    await publish();
    assert.ok((await diagText()).includes(await page.evaluate('t("check.status.unavailable")')),
      `${context}: unavailable shows N/A`);

    // diagnostics.enabled = false -> Diagnosis card & model:health_dhw_loss disappear, while Tank inspector keeps clean curve
    Object.assign(check, { verdict: "ok", blocked: false, max_k_h: 2.7, windows: 5, timeline });
    status.diagnostics.enabled = false;
    await publish();
    assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(DHW_BTN)}))`), false,
      `${context}: disabling diagnostics hides the Diagnosis card and DHW row`);
    await tap(page, TANK_HIT);
    await page.waitFor('S.insp === "tank" && Boolean(document.querySelector("#inspHist [data-hist=dhw_tank]"))');
    await settle(page);
    assert.deepEqual(await page.evaluate(`({
      bands: document.querySelectorAll("#inspHist .vhist-dhw-band").length,
      plotPresent: Boolean(document.querySelector("#inspHist [data-hist=dhw_tank] .vhist-line")),
      rowsVisible: document.getElementById("inspRows").getBoundingClientRect().height > 0,
    })`), { bands: 0, plotPresent: true, rowsVisible: true },
    `${context}: disabling diagnostics keeps the ordinary Tank inspector curve and rows`);
    await tap(page, "#inspClose");
    await page.waitFor("!S.insp && !S.clickHold");

    // 10. Optional full-locale matrix check on narrow viewport.
    status.diagnostics.enabled = true;
    await publish();
    await page.evaluate("S.dashboardCard = 'diagnosis'; S.descOpen.delete('model:health_dhw_loss'); renderApp(); true");
    await tap(page, DHW_BTN);
    await page.waitFor("S.descOpen.has('model:health_dhw_loss') && !S.histBusy.size && !S.clickHold");
    await publish();
    await page.waitFor(`S.descOpen.has('model:health_dhw_loss') && Boolean(document.querySelector(${JSON.stringify(PLOT)}))`);
    await settle(page);
    const languages = locales ? await page.evaluate("Array.from(UI_LANGS)") : ["en"];
    for (const language of languages) {
      await evaluate(page, async l => { await setLang(l); renderApp(); }, language);
      await settle(page);
      const layout = await assertLayout(page, `${context}/locale/${language}`);
      assert.equal(layout.lang, language);
      await tap(page, `${BANDS}[data-dhw-band="${wPeak.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
      const exp = await page.evaluate(`document.querySelector(${JSON.stringify(READOUT)} + " span")?.textContent || ""`);
      const sentences = exp.split(/[.!?。！？]+/).filter(s => s.trim());
      assert.ok(sentences.length >= 2 && sentences.length <= 3,
        `${context}/locale/${language}: readout explanation must be 2..3 sentences (saw ${sentences.length})`);
      await tap(page, `${BANDS}[data-dhw-band="${wPeak.end_s}"]`, { yFraction: 0.85, isPlotBand: true });
    }

    // 11. Contiguous multi-hour cooling range: renders as a single band, selects full range, and toggles off from any point.
    await evaluate(page, async () => { await setLang("en"); renderApp(); });
    await settle(page);
    const mergedWindows = [
      { start_s: NOW - 28000, end_s: NOW - 24400, rate_k_h: 1.1, observed_s: 3600, pump_marker: false, draw_marker: false, circulation: "off_settled" },
      { start_s: NOW - 24400, end_s: NOW - 20800, rate_k_h: 2.7, observed_s: 3600, pump_marker: true, draw_marker: true, circulation: "on" },
      { start_s: NOW - 20770, end_s: NOW - 17170, rate_k_h: 1.3, observed_s: 3600, pump_marker: false, draw_marker: false, circulation: "on" },
    ];
    timeline.windows = [
      ...mergedWindows,
      { start_s: NOW - 14000, end_s: NOW - 10400, rate_k_h: 0.5, observed_s: 3600, pump_marker: false, draw_marker: false, circulation: "unknown" },
      { start_s: NOW - 8000, end_s: NOW - 4400, rate_k_h: 1.5, observed_s: 3600, pump_marker: false, draw_marker: false, circulation: "off_settled" },
    ];
    await publish();
    const mergedInfo = await evaluate(page, ({ bandsSel }) => {
      const bands = [...document.querySelectorAll(bandsSel)];
      return bands.map(b => ({
        start: Number(b.dataset.dhwStart),
        end: Number(b.dataset.dhwBand),
        peak: b.classList.contains("is-peak"),
      }));
    }, { bandsSel: BANDS });
    assert.deepEqual(mergedInfo, [
      { start: NOW - 28000, end: NOW - 17170, peak: true },
      { start: NOW - 8000, end: NOW - 4400, peak: false },
    ], `${context}: contiguous <= 60 s windows must merge into one range band`);
    const mergedSel = `${BANDS}[data-dhw-band="${NOW - 17170}"]`;
    await tap(page, mergedSel, { xFraction: 0.18, yFraction: 0.85, isPlotBand: true });
    const mergedReadout = await evaluate(page, ({ bandsSel, readoutSel }) => {
      const readout = document.querySelector(readoutSel);
      return {
        selectedCount: document.querySelectorAll(bandsSel + ".selected").length,
        hidden: readout?.hidden,
        strong: readout?.querySelector("strong")?.textContent || "",
        span: readout?.querySelector("span")?.textContent || "",
      };
    }, { bandsSel: BANDS, readoutSel: READOUT });
    assert.equal(mergedReadout.selectedCount, 1);
    assert.equal(mergedReadout.hidden, false);
    assert.match(mergedReadout.strong, /\(3 h\) · avg\. 1\.7 °C\/h · max\. 2\.7 °C\/h$/);
    assert.equal(mergedReadout.span, await expectedExplanation({ windows: mergedWindows }));
    await assertLayout(page, `${context}/merged-range`);
    await tap(page, mergedSel, { xFraction: 0.85, yFraction: 0.85, isPlotBand: true });
    await assertDeselected(`${context}/merged-range-deselect`);
    timeline.windows = makeTimeline().windows;

    assert.deepEqual(page.diagnostics, [], `${context}: DHW tank cooling tests emitted browser errors`);
    console.log(`DHW cooling inspector checked: ${context}; 5 windows (>= 0.8 shaded, < 0.8 unshaded), 4 causes, X10A/Modbus, ${languages.length} locale(s)`);
  } finally {
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await page.waitFor("!_pollBusy");
    server.setTelemetry();
    await page.evaluate(`(async () => {
      const original = window.__dhwBrowserOriginal;
      if (original) {
        for (const key of Object.keys(S)) if (!Object.hasOwn(original.state, key)) delete S[key];
        Object.assign(S, original.state);
        S.clickHold = false;
        S.inspSig = null;
        S.inspHistSig = null;
        delete _html.valueGroups;
        await setLang(original.lang);
        renderApp();
        window.scrollTo(0, 0);
      }
      delete window.__dhwBrowserOriginal;
      return true;
    })()`);
    await page.frame();
    await settle(page);
    await page.focusEmulation(false);
  }
}
