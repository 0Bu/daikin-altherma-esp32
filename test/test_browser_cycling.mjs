import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { launchBrowser } from "../tools/browser/cdp_browser.mjs";
import { launchWebKit } from "../tools/browser/webkit_browser.mjs";

// Every owned resource is released even if setup, the assertion, or another cleanup fails.
export async function withCyclingCleanup(run, ...cleanups) {
  const errors = [];
  let result;
  try { result = await run(); } catch (error) { errors.push(error); }
  for (const cleanup of cleanups) {
    try { await cleanup(); } catch (error) { errors.push(error); }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Cycling assertion and cleanup failures");
  return result;
}

// The supervisor owns the lock's parent directory and bounds both parallel workers. Keep the slot
// until the disposable browser has exited so a failed close cannot start another Chromium process.
export async function withChromiumAppearanceSlot(lock, run, closeBrowser) {
  if (lock) {
    for (;;) {
      try {
        fs.mkdirSync(lock);
        break;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
  }
  return withCyclingCleanup(run, async () => {
    const closed = await closeBrowser();
    if (lock && closed) fs.rmdirSync(lock);
  });
}

// A live tick clears its timer while awaiting HTTP; no timer alone is not a stopped caller.
export function cyclingPollStopped(timer, busy) { return timer === null && !busy; }

const COMP_HIT = '#schem [data-insp="comp"]';
const CYCLING_BTN = '#valueGroups button[data-desc="model:health_cycling"]';
const CYCLING_ROW = '#valueGroups .vitem:has(> button[data-desc="model:health_cycling"])';
const HIST_HOST = `${CYCLING_ROW} [data-chart]`;
const PLOT = `${HIST_HOST} [data-hist=comp_rps]`;
const STATE_PLOT = `${HIST_HOST} [data-hist=compressor_state]`;
const BANDS = `${HIST_HOST} .vhist-cycling-band`;
const STATE_BANDS = `${HIST_HOST} .vhist-cycling-state-band`;
const HOURS = `${HIST_HOST} .vhist-cycling-hour-col`;
const HOUR_GRIDS = `${HIST_HOST} .vhist-cycling-hour-grid`;
const STATE_HOURS = `${HIST_HOST} .vhist-cycling-state-hour`;
const HINT = `${HIST_HOST} .vhist-cycling-hint`;
const STEP_LINE = `${HIST_HOST} path.vhist-cycling-step:not(.is-burst)`;
const BURST_STEP_LINE = `${HIST_HOST} path.vhist-cycling-step.is-burst`;
const Y2_LABELS = `${HIST_HOST} .vhist-y2 .vhist-y-label`;
const STEPS_LEGEND = `${HIST_HOST} span.vhist-legend-cycling-steps:not(.is-burst)`;
const BURSTS_LEGEND = `${HIST_HOST} span.vhist-legend-cycling-steps.is-burst`;
const LEGEND_SHOW = `${HIST_HOST} button[data-cycling-bands-show]`;
const READOUT = `${HIST_HOST} .vhist-cycling-readout`;
const NOW = 172800; // 576 * 300s
const SAMPLES = 288;
const RING_B0 = NOW / 300 - SAMPLES;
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
    if (!node) throw new Error("missing cycling target: " + selector);
    node.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) throw new Error("hidden cycling target: " + selector);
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
  assert.equal(point.disabled, false, "cycling target must be enabled: " + selector);
  assert.equal(point.reachable, true, "cycling target must survive native hit testing: " +
    selector + " " + JSON.stringify(point));
  await page.nativeClick(point.x, point.y);
  await page.frame();
}

async function key(page, name, code, keyCode) {
  await page.key(page.inputMode === "touch" && name === " " ? "Space" : name, { code, keyCode });
  await page.frame();
}

async function drag(page, fromSel, toSel, { fromX = 0.5, toX = 0.5, yFraction = 0.5, steps = 6, onMove } = {}) {
  await settle(page);
  await page.bringToFront();
  const pts = await evaluate(page, ({ fromSel, toSel, fromX, toX, yFraction }) => {
    const a = document.querySelector(fromSel), b = document.querySelector(toSel);
    if (!a || !b) throw new Error(`missing drag targets: ${fromSel} -> ${toSel}`);
    a.scrollIntoView({ block: "center", behavior: "instant" });
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    return {
      ax: ra.left + ra.width * fromX, ay: ra.top + ra.height * yFraction,
      bx: rb.left + rb.width * toX, by: rb.top + rb.height * yFraction,
    };
  }, { fromSel, toSel, fromX, toX, yFraction });
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: pts.ax, y: pts.ay });
  for (let i = 1; i <= steps; ++i) {
    const x = pts.ax + (pts.bx - pts.ax) * (i / steps);
    const y = pts.ay + (pts.by - pts.ay) * (i / steps);
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, x, y });
  }
  await page.frame();
  if (onMove) await onMove();
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: pts.bx, y: pts.by });
  await page.frame();
}

function makeCyclingTraceAndContexts(shift = 0, unixS = UNIX) {
  const endS = 86400;
  const bootS = NOW + shift;
  const b1r1 = 15000 - shift, b1r2 = 15480 - shift, b1r3 = 15960 - shift;
  const longR = 21000 - shift;
  const isoR = 35000 - shift;
  const b2r1 = 71400 - shift, b2r2 = 72600 - shift;
  const b2Dhw = 73800 - shift;
  const packed = [
    [1, 1],
    [b1r1, 5], [b1r1, 3], [b1r1 + 300, 1], [b1r1 + 300, 6],
    [b1r2, 5], [b1r2, 3], [b1r2 + 240, 1], [b1r2 + 240, 6],
    [b1r3, 5], [b1r3, 3], [b1r3 + 270, 1], [b1r3 + 270, 6],
    [longR, 5], [longR, 3], [longR + 1200, 1], [longR + 1200, 6],
    [isoR, 5], [isoR, 3], [isoR + 210, 1], [isoR + 210, 6],
    [b2r1, 5], [b2r1, 3], [b2r1 + 260, 1], [b2r1 + 260, 6],
    [b2r2, 5], [b2r2, 3], [b2r2 + 250, 1], [b2r2 + 250, 6],
    [b2Dhw, 5], [b2Dhw, 4], [b2Dhw + 900, 1], [b2Dhw + 900, 6],
  ].map(([at, kind]) => at * 8 + kind);
  return {
    timeline: {
      unix_s: unixS, window_end_s: endS, observed_end_s: endS,
      boot_s: bootS, live: true, run_edges: true, records: packed,
    },
    run_contexts: [
      { at: b1r1, stop: b1r1 + 300, mode: "space", start_kind: "cooldown_restart",
        stop_kind: "low_rps_above_target", start_lwt_c: 32.0, start_target_c: 34.0,
        lwt_c: 36.2, rwt_c: 33.4, target_c: 34.0, flow_l_min: 7.4, min_rps: 18.0 },
      { at: b1r2, stop: b1r2 + 240, mode: "space", start_kind: "request_on",
        stop_kind: "low_rps_above_target", start_lwt_c: 31.8, start_target_c: 34.0,
        lwt_c: 36.5, rwt_c: 33.8, target_c: 34.0, flow_l_min: 7.1, min_rps: 17.5 },
      { at: b1r3, stop: b1r3 + 270, mode: "space", start_kind: "cooldown_restart",
        stop_kind: "low_rps_above_target", start_lwt_c: 31.5, start_target_c: 34.0,
        lwt_c: 36.1, rwt_c: 33.6, target_c: 34.0, flow_l_min: 7.8, min_rps: 18.2 },
      { at: longR, stop: longR + 1200, mode: "space", start_kind: "request_on",
        stop_kind: "normal", start_lwt_c: 29.0, start_target_c: 34.0,
        lwt_c: 34.0, rwt_c: 30.2, target_c: 34.0, flow_l_min: 17.5 },
      { at: isoR, stop: isoR + 210, mode: "space", start_kind: "target_raised",
        start_target_prev_c: 33.0, stop_kind: "request_withdrawal", start_lwt_c: 31.0,
        start_target_c: 35.0, lwt_c: 34.8, rwt_c: 32.2, target_c: 35.0, flow_l_min: 15.8 },
      { at: b2r1, stop: b2r1 + 260, mode: "space", start_kind: "request_on",
        stop_kind: "request_withdrawal", start_lwt_c: 33.0, start_target_c: 35.0,
        lwt_c: 35.2, rwt_c: 33.1, target_c: 35.0, flow_l_min: 16.4 },
      { at: b2r2, stop: b2r2 + 250, mode: "space", start_kind: "request_on",
        stop_kind: "target_changed", start_lwt_c: 33.2, start_target_c: 35.0,
        lwt_c: 35.6, rwt_c: 33.4, target_c: 33.0, target_prev_c: 35.0, flow_l_min: 16.2 },
      { at: b2Dhw, stop: b2Dhw + 900, mode: "dhw", start_kind: "normal",
        stop_kind: "normal", start_lwt_c: 42.0, start_target_c: 48.0,
        lwt_c: 48.5, rwt_c: 45.1, target_c: 48.0, flow_l_min: 18.0 },
    ],
    b1Id: `b:${b1r1 + bootS - endS}`,
    b1r2Id: `b:${b1r2 + bootS - endS}`,
    b2Id: `b:${b2r1 + bootS - endS}`,
  };
}

function makeCyclingHistories(bootId, epoch, t0, offset = 0) {
  const rps = Array.from({ length: SAMPLES }, (_, i) => {
    if (i >= 45 && i <= 54) return i % 2 ? 420 : 0;
    if (i >= 235 && i <= 245) return i % 2 ? 360 : 0;
    return 180 + (i % 7) * 10 + offset;
  });
  const state = Array.from({ length: SAMPLES }, (_, i) => ((i >= 45 && i <= 54) || (i >= 235 && i <= 245) || (i % 12 < 6) ? 10 : 0));
  return {
    "x10a:comp_rps": { ok: true, id: "comp_rps", source: "x10a", epoch, boot_id: bootId, dt: 300, unit: "rps", b0: RING_B0, t0, v: rps },
    "modbus:compressor_state": { ok: true, id: "compressor_state", source: "modbus", epoch, boot_id: bootId, dt: 300, unit: "", b0: RING_B0, t0, v: state },
  };
}

async function captureCyclingEvidence(page, context) {
  const directory = process.env.DAIKIN_BROWSER_EVIDENCE_DIR;
  if (!directory) return;
  assert.ok(path.isAbsolute(directory), "cycling evidence directory must be absolute");
  const clip = await page.evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(CYCLING_ROW)});
    row.scrollIntoView({block: "center", behavior: "instant"});
    const r = row.getBoundingClientRect();
    return {x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height};
  })()`);
  const image = page.screenshotClip ? await page.screenshotClip(clip) : Buffer.from((await page.send(
    "Page.captureScreenshot", {format: "png", captureBeyondViewport: true, clip: {...clip, scale: 1}})).data, "base64");
  fs.mkdirSync(directory, {recursive: true});
  fs.writeFileSync(path.join(directory, context.replaceAll("/", "-") + ".png"), image);
}

async function assertCyclingAppearance(parent, server, context, b1Id) {
  const view = await parent.evaluate(`({
    width: innerWidth,
    height: innerHeight,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })`);
  const touch = parent.inputMode === "touch";
  const lock = touch ? undefined : process.env.DAIKIN_BROWSER_CYCLING_LOCK;
  let isolated;
  let sweepError = null;
  const sweep = async () => {
    try {
      // Language caches, media overrides and polling stay inside this disposable browser so the
      // parent page measuring live history motion remains untouched in light mode.
      isolated = await (touch
        ? launchWebKit({ viewport: { width: view.width, height: view.height }, allowedOrigin: new URL(server.url).origin })
        : launchBrowser());
      const page = isolated.page;
      if (!touch) {
        await page.viewport(view.width, view.height);
        await page.send("Emulation.setTimezoneOverride", { timezoneId: view.timeZone });
      }
      await page.navigate(server.url);
      await page.waitFor("typeof S !== 'undefined' && S.status && Array.isArray(S._values)");
      await page.focusEmulation(true);
      await page.evaluate(`S.descOpen = new Set(); S.dashboardCard = "diagnosis";
        showStage("dashboard"); renderApp(); true`);
      await tap(page, CYCLING_BTN);
      await page.waitFor(`S.descOpen.has("model:health_cycling") && !S.histBusy.size && Boolean(document.querySelector(${JSON.stringify(HOURS)}))`);
      await page.evaluate("pollStop(); pollSchedule = () => {}; true");
      await page.waitFor("!_pollBusy && !S.clickHold");
      await tap(page, `${HOURS}[data-cycling-hour="19"]`, { isPlotBand: true });
      await page.waitFor(`!document.querySelector(${JSON.stringify(READOUT)})?.hidden`);
      const theme = scheme => page.colorScheme ? page.colorScheme(scheme) : page.send(
        "Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      for (const scheme of ["light", "dark"]) {
        await theme(scheme);
        for (const locale of ["en", "de"]) {
          await evaluate(page, async l => { await setLang(l); renderApp(); }, locale);
          await settle(page);
          const fit = await evaluate(page, ({ rowSel, stepSel, burstStepSel, stepsLegendSel }) => {
            const parseColor = (raw) => {
              if (!raw) return null;
              const srgb = raw.match(/^color\(srgb\s+([0-9.eE+-]+)\s+([0-9.eE+-]+)\s+([0-9.eE+-]+)(?:\s*\/\s*([0-9.eE+-]+%?))?\)$/i);
              if (srgb) {
                const aRaw = srgb[4];
                const a = aRaw == null ? 1 : (aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw));
                return [Number(srgb[1]), Number(srgb[2]), Number(srgb[3]), a];
              }
              const rgb = raw.match(/^rgba?\(\s*([0-9.]+%?)[,\s]+([0-9.]+%?)[,\s]+([0-9.]+%?)(?:[,/\s]+([0-9.]+%?))?\s*\)$/i);
              if (rgb) {
                const ch = (v) => v.endsWith("%") ? parseFloat(v) / 100 : parseFloat(v) / 255;
                const aRaw = rgb[4];
                const a = aRaw == null ? 1 : (aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw));
                return [ch(rgb[1]), ch(rgb[2]), ch(rgb[3]), a];
              }
              return null;
            };
            const blend = (fg, bg) => {
              const a = Math.max(0, Math.min(1, fg[3]));
              return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
            };
            const lum = ([r, g, b]) => {
              const lin = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
            };
            const contrast = (c1, c2) => {
              const l1 = lum(c1), l2 = lum(c2);
              return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            };
            const card = document.querySelector(rowSel);
            const rect = card.getBoundingClientRect();
            const bodyEl = card.querySelector(".vdesc-body");
            const areaEl = card.querySelector(".vhist-area");
            const stepEl = document.querySelector(stepSel);
            const burstEl = document.querySelector(burstStepSel);
            const legendIconEl = document.querySelector(`${stepsLegendSel} i`);
            const bodyRaw = bodyEl ? getComputedStyle(bodyEl).backgroundColor : null;
            const areaCs = areaEl ? getComputedStyle(areaEl) : null;
            const stepCs = stepEl ? getComputedStyle(stepEl) : null;
            const burstCs = burstEl ? getComputedStyle(burstEl) : null;
            const legendRaw = legendIconEl ? getComputedStyle(legendIconEl).color : null;
            const bodyBg = parseColor(bodyRaw);
            const areaFill = areaCs ? parseColor(areaCs.fill) : null;
            const stepStroke = stepCs ? parseColor(stepCs.stroke) : null;
            const legendColor = parseColor(legendRaw);
            const areaBg = bodyBg && areaFill
              ? blend([areaFill[0], areaFill[1], areaFill[2], areaFill[3] * parseFloat(areaCs.opacity || "1")], bodyBg)
              : bodyBg;
            const stepEff = stepStroke ? [stepStroke[0], stepStroke[1], stepStroke[2], stepStroke[3] * parseFloat(stepCs.opacity || "1")] : null;
            const stepOverBg = bodyBg && stepEff ? blend(stepEff, bodyBg) : null;
            const stepOverArea = areaBg && stepEff ? blend(stepEff, areaBg) : null;
            return {
              lang: document.documentElement.lang,
              dark: matchMedia("(prefers-color-scheme: dark)").matches,
              fits: rect.left >= -1 && rect.right <= innerWidth + 1 && card.scrollWidth <= card.clientWidth + 1,
              rawColors: { bodyRaw, areaFill: areaCs?.fill, stepStroke: stepCs?.stroke, legendRaw },
              stepContrastBg: stepOverBg && bodyBg ? contrast(stepOverBg, bodyBg) : 0,
              stepContrastArea: stepOverArea && areaBg ? contrast(stepOverArea, areaBg) : 0,
              stepWidth: stepCs ? parseFloat(stepCs.strokeWidth) : 0,
              burstWidth: burstCs ? parseFloat(burstCs.strokeWidth) : 0,
              legendMatchesStep: Boolean(legendColor && stepStroke &&
                [0, 1, 2, 3].every(i => Math.abs(legendColor[i] - stepStroke[i]) <= 0.02)),
            };
          }, { rowSel: CYCLING_ROW, stepSel: STEP_LINE, burstStepSel: BURST_STEP_LINE, stepsLegendSel: STEPS_LEGEND });
          assert.equal(fit.lang, locale);
          assert.equal(fit.dark, scheme === "dark");
          assert.equal(fit.fits, true, `${context}/${scheme}/${locale}: cycling burst view must fit without overflow`);
          assert.ok(fit.stepContrastBg >= 4.5, `${context}/${scheme}/${locale}: Starts step line contrast vs card bg (${fit.stepContrastBg.toFixed(2)}) must be >= 4.5 (${JSON.stringify(fit.rawColors)})`);
          assert.ok(fit.stepContrastArea >= 4.5, `${context}/${scheme}/${locale}: Starts step line contrast vs curve area (${fit.stepContrastArea.toFixed(2)}) must be >= 4.5 (${JSON.stringify(fit.rawColors)})`);
          assert.ok(fit.stepWidth >= 1.5, `${context}/${scheme}/${locale}: Starts step line strokeWidth (${fit.stepWidth}) must be >= 1.5`);
          assert.ok(fit.burstWidth > fit.stepWidth, `${context}/${scheme}/${locale}: burst step strokeWidth (${fit.burstWidth}) must exceed regular step (${fit.stepWidth})`);
          assert.equal(fit.legendMatchesStep, true, `${context}/${scheme}/${locale}: Starts legend icon color must match step line (${JSON.stringify(fit.rawColors)})`);
        }
      }
      assert.deepEqual(page.diagnostics, [], `${context}: isolated appearance sweep must emit no browser errors`);
    } catch (error) {
      sweepError = error;
      throw error;
    }
  };
  const closeBrowser = async () => {
    if (!isolated) return false;
    await isolated.close({ checkDiagnostics: !sweepError });
    return true;
  };
  await withCyclingCleanup(() => withChromiumAppearanceSlot(lock, sweep, closeBrowser),
    () => parent.focusEmulation(true));
}

export async function assertCyclingChart(page, server, context) {
  const status = await page.evaluate(`(() => {
    window.__cyclingBrowserOriginal = {
      lang: LANG,
      state: {
        ...S,
        descOpen: new Set(S.descOpen),
        hist: new Map(S.hist),
        histPin: new Map(S.histPin),
        histHidden: new Map(S.histHidden),
        histBusy: new Set(S.histBusy),
        histRequests: new Map(S.histRequests),
        histAwait: new Map(S.histAwait),
      },
    };
    return structuredClone(S.status);
  })()`);

  const histT0 = UNIX - (SAMPLES - 1) * 300;
  let { timeline, run_contexts, b1Id, b1r2Id, b2Id } = makeCyclingTraceAndContexts(0, UNIX);
  const check = {
    id: "cycling", verdict: "info", evidence: "heuristic",
    starts: 9, mean_run_s: 420, space_runs: 7, space_mean_run_s: 390,
    dhw_runs: 1, dhw_mean_run_s: 900, censored_runs: 1,
    flow_typical_l_min: 17.6, observed_s: 86400, required_s: 86400,
    hours_epoch: 1, timeline, run_contexts,
  };
  Object.assign(status, {
    boot_id: "cycling-browser-fixture",
    uptime_s: NOW,
    ui: { ...status.ui, lang: "en" },
    hp: { ...status.hp, connected: true },
    diagnostics: { ...status.diagnostics, enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a", "modbus"] },
    modbus: { ...status.modbus, host: "192.0.2.20", enabled: true, connected: true, profile: "homehub" },
    history: {
      epoch: 1,
      rows: [{ id: "comp_rps", label: "Compressor speed" }],
      modbus_rows: [{ id: "compressor_state", label: "Compressor" }],
    },
    ntp: { ...status.ntp, synced: true, time: new Date(UNIX * 1000).toISOString() },
    health: {
      status: "info", source: "x10a", source_fresh: true, source_age_s: 0,
      persist: "flash", full_span: true, span_s: 86400,
      checks: [
        { id: "fault", verdict: "ok", evidence: "manufacturer", active: 0, observed_s: 3600 },
        check,
      ],
    },
  });

  let tick = 0, revision = 0, includeContexts = true;
  const values = () => ({
    values: [
      { concept: "comp_rps", label: "Compressor speed", value: String(18 + (++tick % 5)), unit: "rps", reg: 0x20, group: "Operation" },
    ],
    modbus: [
      { off: 31, label: "Compressor", value: 1, unit: "", history: "compressor_state", concept: "compressor_state" },
    ],
  });

  const publish = async () => {
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await page.waitFor("!_pollBusy && !S.clickHold && !S.scrub");
    revision += 1;
    status.uptime_s = NOW + revision;
    status.ntp.time = status.ntp.synced ? new Date((UNIX + revision) * 1000).toISOString() : null;
    if (check.timeline) {
      const next = makeCyclingTraceAndContexts(revision, UNIX + revision);
      check.timeline = next.timeline;
      if (includeContexts) check.run_contexts = next.run_contexts;
      else delete check.run_contexts;
    }
    const histories = makeCyclingHistories(status.boot_id, status.history.epoch, histT0, revision % 3);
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
      S.scrub = null; S.clickHold = false; S.insp = null;
      S.cyclingSelection = null; S.cyclingExpandedRun = null;
      S.dashboardCard = "diagnosis";
      showStage("dashboard");
      return true;
    })()`);
    await publish();

    // 1. Open Compressor inspector (#schem [data-insp="comp"]) and verify it has NO cycling bands/overlays.
    await tap(page, COMP_HIT);
    await page.waitFor(`S.insp === "comp" && Boolean(document.querySelector("#inspHist [data-hist=comp_rps]"))`);
    await settle(page);
    assert.deepEqual(await page.evaluate(`({
      line: Boolean(document.querySelector("#inspHist [data-hist=comp_rps] .vhist-line")),
      bands: document.querySelectorAll("#inspHist .vhist-cycling-band").length,
      stepLine: document.querySelectorAll("#inspHist path.vhist-cycling-step").length,
      y2: document.querySelectorAll("#inspHist .vhist-y2").length,
      legendBtn: document.querySelectorAll("#inspHist [data-cycling-bands-show]").length,
      stepsLegend: document.querySelectorAll("#inspHist .vhist-legend-cycling-steps").length,
      readout: document.querySelectorAll("#inspHist .vhist-cycling-readout").length,
    })`), { line: true, bands: 0, stepLine: 0, y2: 0, legendBtn: 0, stepsLegend: 0, readout: 0 },
    `${context}: schematic Compressor inspector remains plain comp_rps without cycling overlays`);
    await tap(page, "#inspClose");
    await page.waitFor("!S.insp && !S.clickHold");

    // 2. Open Diagnosis -> Compressor starts: comp_rps curve + overlaid step line (with amber burst segments) + right Y2 axis + 23 grouped selection blocks + 23 hour grid lines, no vhist-head or vertical burst bands.
    await tap(page, CYCLING_BTN);
    await page.waitFor(`S.descOpen.has("model:health_cycling") && !S.histBusy.size && Boolean(document.querySelector(${JSON.stringify(PLOT)}))`);
    await settle(page);
    const initial = await evaluate(page, ({ plotSel, bandsSel, hoursSel, hourGridSel, hintSel, stepSel, burstStepSel, y2Sel, stepsLegendSel, burstsLegendSel, legendShowSel, readoutSel, rowSel }) => {
      const plot = document.querySelector(plotSel);
      const svg = plot.querySelector("svg");
      const children = [...svg.children].map(el => el.tagName + (el.className?.baseVal ? "." + el.className.baseVal.split(" ").join(".") : ""));
      const lastLineIdx = children.findLastIndex(c => c.includes("vhist-line"));
      const stepIdx = children.findIndex(c => c.includes("vhist-cycling-step"));
      const burstStepIdx = children.findIndex(c => c.includes("vhist-cycling-step.is-burst"));
      const bands = [...plot.querySelectorAll(bandsSel)];
      const hours = [...plot.querySelectorAll(hoursSel)];
      const burst2Col = plot.querySelector(`${hoursSel}[data-cycling-hour="4"]`);
      const singleCol = plot.querySelector(`${hoursSel}[data-cycling-hour="10"]`);
      const hint = document.querySelector(hintSel);
      const step = svg.querySelector(stepSel);
      const burstStep = svg.querySelector(burstStepSel);
      const readout = document.querySelector(readoutSel);
      const body = document.querySelector(`${rowSel} .vdesc-body`);
      const order = Array.from(body.children, node => node.hasAttribute("data-chart") ? "data-chart" : node.className);
      return {
        bands: bands.length,
        hours: hours.length,
        hourGrids: plot.querySelectorAll(hourGridSel).length,
        burstCols: hours.filter(h => h.classList.contains("is-burst")).length,
        burst2HoursAttr: burst2Col?.dataset.cyclingHours,
        burst2WidthRatio: burst2Col && singleCol ? Number(burst2Col.getAttribute("width")) / Number(singleCol.getAttribute("width")) : 0,
        selectedHours: hours.filter(h => h.classList.contains("selected")).length,
        hasHead: Boolean(document.querySelector(`${rowSel} .vhist-head`)),
        hintVisible: Boolean(hint && !hint.hidden && hint.textContent.trim().length > 0),
        stepD: Boolean(step?.getAttribute("d")),
        burstStepD: Boolean(burstStep?.getAttribute("d")),
        y2Ticks: [...document.querySelectorAll(y2Sel)].map(el => el.textContent.trim()),
        stepsLegend: document.querySelectorAll(stepsLegendSel).length,
        burstsLegend: document.querySelectorAll(burstsLegendSel).length,
        legendBtn: document.querySelectorAll(legendShowSel).length,
        startDots: document.querySelectorAll("[data-cycling-start]").length,
        readoutHidden: readout?.hidden,
        stepOverCurve: stepIdx > lastLineIdx && burstStepIdx > stepIdx && lastLineIdx >= 0,
        noClipPath: !svg.querySelector("clipPath"),
        noLegacyGridOrExplain: !body.querySelector(".checkup-cycling-grid, .checkup-cycling-explain, .checkup-cycling-bursts"),
        sections: order,
      };
    }, {
      plotSel: PLOT, bandsSel: BANDS, hoursSel: HOURS, hourGridSel: HOUR_GRIDS, hintSel: HINT,
      stepSel: STEP_LINE, burstStepSel: BURST_STEP_LINE, y2Sel: Y2_LABELS,
      stepsLegendSel: STEPS_LEGEND, burstsLegendSel: BURSTS_LEGEND, legendShowSel: LEGEND_SHOW,
      readoutSel: READOUT, rowSel: CYCLING_ROW,
    });
    assert.equal(initial.bands, 0, `${context}: vertical burst overlay bands removed`);
    assert.equal(initial.hours, 23, `${context}: 24 hours merged into 23 blocks (one 2-hour burst block)`);
    assert.equal(initial.hourGrids, 23, `${context}: all 23 internal 1-hour grid lines remain visible`);
    assert.equal(initial.burstCols, 2, `${context}: both bursts mark their selection blocks with .is-burst`);
    assert.equal(initial.burst2HoursAttr, "4,3", `${context}: cross-boundary Burst 2 spans hours 4 and 3`);
    assert.ok(Math.abs(initial.burst2WidthRatio - 2) < 0.05, `${context}: Burst 2 block spans 2x single hour width`);
    assert.equal(initial.selectedHours, 0, `${context}: nothing pre-selected on opening Compressor starts`);
    assert.equal(initial.hasHead, false, `${context}: .vhist-head omitted in cycling chart`);
    assert.equal(initial.hintVisible, true, `${context}: subtle hour selection hint shown before first selection`);
    assert.equal(initial.stepD, true, `${context}: cumulative Starts step line rendered`);
    assert.equal(initial.burstStepD, true, `${context}: amber burst step-line overlay rendered`);
    assert.ok(initial.y2Ticks.length > 0, `${context}: right Y2 start-count ticks rendered`);
    assert.ok(initial.y2Ticks.includes("8"), `${context}: right Y2 labels peak 8 starts (${initial.y2Ticks.join(",")})`);
    assert.equal(initial.stepsLegend, 1, `${context}: static Starts step-line legend rendered`);
    assert.equal(initial.burstsLegend, 1, `${context}: static Cycling bursts step-line legend rendered`);
    assert.equal(initial.legendBtn, 0, `${context}: no toggle button for burst bands`);
    assert.equal(initial.startDots, 0, `${context}: no baseline start dots rendered`);
    assert.equal(initial.readoutHidden, true, `${context}: hourly readout hidden on initial open`);
    assert.equal(initial.stepOverCurve, true, `${context}: step lines paint above comp_rps curve`);
    assert.equal(initial.noClipPath, true, `${context}: no burst clipPath present`);
    assert.equal(initial.noLegacyGridOrExplain, true, `${context}: omits legacy completed-runs table and explain block`);
    assert.deepEqual(initial.sections, [
      "checkup-diagnosis-brief checkup-cycling-state",
      "data-chart",
      "vdesc-p checkup-cycling-normal",
    ], `${context}: cycling card renders state, chart, and normal block in order`);

    // 3. Tap Burst 1 hour (ageH=19) -> selects amber burst block + low-flow finding + burst-marked expandable run table; pin not set.
    await tap(page, `${HOURS}[data-cycling-hour="19"]`, { isPlotBand: true });
    await page.waitFor(`!document.querySelector(${JSON.stringify(READOUT)})?.hidden`);
    await settle(page);
    const b1Open = await evaluate(page, ({ readoutSel, hintSel }) => {
      const readout = document.querySelector(readoutSel);
      const selectedHours = [...document.querySelectorAll(".vhist-cycling-hour-col.selected")];
      const readoutCs = getComputedStyle(readout);
      const firstCell = readout.querySelector("tr.checkup-run-row.is-burst-run td:first-child");
      const firstCellCs = firstCell ? getComputedStyle(firstCell) : null;
      const burstDur = readout.querySelector("tr.checkup-run-row.is-burst-run .checkup-run-dur");
      const burstDurCs = burstDur ? getComputedStyle(burstDur) : null;
      const warnProbe = document.createElement("span");
      warnProbe.style.color = "var(--warn)";
      readout.appendChild(warnProbe);
      const warnColor = getComputedStyle(warnProbe).color;
      warnProbe.remove();
      return {
        selectedAges: selectedHours.map(el => el.dataset.cyclingHour),
        isBurstCol: selectedHours.every(el => el.classList.contains("is-burst")),
        hintHidden: document.querySelector(hintSel)?.hidden,
        isBurst: readout.classList.contains("is-burst"),
        header: readout.querySelector("strong")?.textContent,
        finding: readout.querySelector(".checkup-period-finding")?.textContent,
        runRows: readout.querySelectorAll("tr[data-run-row]").length,
        burstRows: readout.querySelectorAll("tr.checkup-run-row.is-burst-run").length,
        subHidden: [...readout.querySelectorAll("tr.checkup-run-sub")].every(tr => tr.hidden),
        pinned: S.histPin.has("comp_rps"),
        readoutBorderLeft: readoutCs.borderLeftWidth,
        readoutPaddingLeft: readoutCs.paddingLeft,
        burstCellBorderLeft: firstCellCs?.borderLeftWidth,
        burstCellPaddingLeft: firstCellCs?.paddingLeft,
        burstDurWeight: burstDurCs?.fontWeight,
        burstDurIsWarn: Boolean(burstDurCs && burstDurCs.color === warnColor && burstDurCs.color !== firstCellCs?.color),
      };
    }, { readoutSel: READOUT, hintSel: HINT });
    assert.deepEqual(b1Open.selectedAges, ["19"]);
    assert.equal(b1Open.isBurstCol, true, `${context}: Burst 1 selection column carries .is-burst`);
    assert.equal(b1Open.hintHidden, true);
    assert.equal(b1Open.isBurst, true);
    assert.match(b1Open.header, /3 starts · 3 short heating runs/);
    assert.match(b1Open.finding, /Above target · flow below typical/);
    assert.equal(b1Open.runRows, 3, `${context}: Burst 1 renders all 3 expandable run rows`);
    assert.equal(b1Open.burstRows, 3, `${context}: Burst 1 marks all 3 burst runs`);
    assert.equal(b1Open.subHidden, true, `${context}: run explanations start collapsed`);
    assert.equal(b1Open.pinned, false, `${context}: burst tap does not pin cursor timestamp`);
    assert.equal(b1Open.readoutBorderLeft, "0px", `${context}: cycling readout has no vertical left border`);
    assert.equal(b1Open.readoutPaddingLeft, "0px", `${context}: cycling readout is flush left`);
    assert.equal(b1Open.burstCellBorderLeft, "0px", `${context}: burst row has no vertical left border`);
    assert.equal(b1Open.burstCellPaddingLeft, "0px", `${context}: burst row first cell is flush left`);
    assert.equal(b1Open.burstDurWeight, "600", `${context}: burst duration stays semibold`);
    assert.equal(b1Open.burstDurIsWarn, true, `${context}: burst duration keeps amber --warn color`);

    // 4. Expand run row -> renders 3-column aligned vertical timeline rail (.cycling-rail) and survives live 2-second poll.
    await tap(page, `${READOUT} tr[data-run-row="${b1Id}"]`);
    await page.waitFor(`document.querySelector(${JSON.stringify(READOUT + ' tr[data-run-row="' + b1Id + '"]')})?.getAttribute('aria-expanded') === 'true'`);
    await publish();
    const afterPoll = await evaluate(page, ({ readoutSel, b1Id }) => {
      const sub = document.querySelector(`${readoutSel} tr[data-run-sub="${b1Id}"]`);
      return {
        readoutHidden: document.querySelector(readoutSel)?.hidden,
        selectedCount: document.querySelectorAll(".vhist-cycling-hour-col.is-burst.selected").length,
        expanded: document.querySelector(`${readoutSel} tr[data-run-row="${b1Id}"]`)?.getAttribute("aria-expanded"),
        subHidden: sub?.hidden,
        steps: sub?.querySelectorAll(".cycling-rail .cycling-rail-step").length ?? 0,
        lines: sub?.querySelectorAll(".cycling-rail .cycling-rail-line").length ?? 0,
        legacyBoxes: sub?.querySelectorAll(".cycling-phase-box, .cycling-phase-arrow").length ?? 0,
      };
    }, { readoutSel: READOUT, b1Id });
    assert.deepEqual(afterPoll, {
      readoutHidden: false, selectedCount: 1, expanded: "true", subHidden: false,
      steps: 2, lines: 1, legacyBoxes: 0,
    },
      `${context}: burst selection and expanded timeline rail survive live poll`);
    await captureCyclingEvidence(page, `${context}/x10a-burst-selected`);

    // Expand second run (with prior pause) -> renders 3-column aligned Pause -> Start Heating -> Stop Heating rail.
    await tap(page, `${READOUT} tr[data-run-row="${b1r2Id}"]`);
    await page.waitFor(`document.querySelector(${JSON.stringify(READOUT + ' tr[data-run-row="' + b1r2Id + '"]')})?.getAttribute('aria-expanded') === 'true'`);
    const rail2 = await evaluate(page, ({ readoutSel, b1r2Id }) => {
      const row = document.querySelector(`${readoutSel} tr[data-run-row="${b1r2Id}"]`);
      const sub = document.querySelector(`${readoutSel} tr[data-run-sub="${b1r2Id}"]`);
      const firstStep = sub.querySelector(".cycling-rail-step");
      const topSpan = row.querySelector(".checkup-run-span")?.getBoundingClientRect().left ?? 0;
      const topDur = row.querySelector("td:nth-child(2)")?.getBoundingClientRect().left ?? 0;
      const topStop = row.querySelector(".checkup-stop-text")?.getBoundingClientRect().left ?? 0;
      const railTm = firstStep.querySelector(".cycling-rail-tm")?.getBoundingClientRect().left ?? 0;
      const railDur = firstStep.querySelector(".cycling-rail-dur")?.getBoundingClientRect().left ?? 0;
      const railEvt = firstStep.querySelector(".cycling-rail-event")?.getBoundingClientRect().left ?? 0;
      return {
        heads: [...sub.querySelectorAll(".cycling-rail-event")].map(el => el.textContent),
        lines: sub.querySelectorAll(".cycling-rail-line").length,
        pauseTime: sub.querySelector(".cycling-rail-tm")?.textContent?.trim(),
        durs: [...sub.querySelectorAll(".cycling-rail-dur")].map(el => el.textContent.trim()),
        col1Diff: Math.abs(railTm - topSpan),
        col2Diff: Math.abs(railDur - topDur),
        col3Diff: Math.abs(railEvt - topStop),
      };
    }, { readoutSel: READOUT, b1r2Id });
    assert.deepEqual(rail2.heads, ["Pause", "Start Heating", "Stop Heating"],
      `${context}: subsequent burst run renders Pause -> Start Heating -> Stop Heating timeline rail`);
    assert.equal(rail2.lines, 2);
    assert.match(rail2.pauseTime, /^\d{2}:\d{2}:\d{2}$/, `${context}: Pause rail step shows HH:MM:SS start time`);
    assert.equal(rail2.durs[2], "", `${context}: Stop step leaves Duration column empty`);
    assert.ok(rail2.col1Diff <= 2 && rail2.col2Diff <= 2 && rail2.col3Diff <= 2,
      `${context}: 3-column timeline rail aligns with Start / Duration / Stop context columns (${JSON.stringify(rail2)})`);

    // Re-expand first run, toggle via keyboard Space and re-verify Enter.
    await tap(page, `${READOUT} tr[data-run-row="${b1Id}"]`);
    await evaluate(page, sel => document.querySelector(sel).focus(), `${READOUT} tr[data-run-row="${b1Id}"]`);
    await key(page, " ", "Space", 32);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(READOUT + ' tr[data-run-row="' + b1Id + '"]')})?.getAttribute('aria-expanded')`), "false");
    await key(page, "Enter", "Enter", 13);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(READOUT + ' tr[data-run-row="' + b1Id + '"]')})?.getAttribute('aria-expanded')`), "true");

    // 4b. Cross-hour run (ageH=17) shows full start-stop span & total duration; idle hour (ageH=10) shows idle message only.
    await tap(page, `${HOURS}[data-cycling-hour="17"]`, { isPlotBand: true });
    await page.waitFor(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour === "17"`);
    await settle(page);
    const crossHour = await evaluate(page, ({ readoutSel }) => {
      const r = document.querySelector(readoutSel);
      return {
        isBurst: r.classList.contains("is-burst"),
        header: r.querySelector("strong")?.textContent,
        finding: r.querySelector(".checkup-period-finding")?.textContent,
        span: r.querySelector(".checkup-run-span")?.textContent,
        dur: r.querySelector("tbody tr td:nth-child(2)")?.textContent,
      };
    }, { readoutSel: READOUT });
    assert.equal(crossHour.isBurst, false);
    assert.match(crossHour.header, /1 active run/);
    assert.equal(crossHour.finding, "Continuous run across the hour boundary.");
    assert.match(crossHour.span, /^\d{2}:\d{2}–\d{2}:\d{2}$/, `${context}: cross-hour run prints full real start-stop span`);
    assert.equal(crossHour.dur, "20 min");

    await tap(page, `${HOURS}[data-cycling-hour="10"]`, { isPlotBand: true });
    await page.waitFor(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour === "10"`);
    await settle(page);
    assert.deepEqual(await evaluate(page, ({ readoutSel }) => ({
      finding: document.querySelector(`${readoutSel} .checkup-period-finding`)?.textContent,
      tables: document.querySelectorAll(`${readoutSel} table`).length,
    }), { readoutSel: READOUT }), { finding: "No timed start recorded in this period.", tables: 0 },
    `${context}: idle hour displays empty-hour message without run table`);

    // 5. Re-tap selected hour toggles it off; keyboard arrows step across hours; Escape closes readout cleanly.
    await tap(page, `${HOURS}[data-cycling-hour="10"]`, { isPlotBand: true });
    await settle(page);
    assert.deepEqual(await evaluate(page, ({ readoutSel, hintSel }) => ({
      readoutHidden: document.querySelector(readoutSel)?.hidden,
      hintHidden: document.querySelector(hintSel)?.hidden,
      selected: document.querySelectorAll(".vhist-cycling-hour-col.selected").length,
      pinned: S.histPin.has("comp_rps"),
    }), { readoutSel: READOUT, hintSel: HINT }), { readoutHidden: true, hintHidden: false, selected: 0, pinned: false },
    `${context}: tapping selected hour clears selection without pinning`);

    await evaluate(page, sel => document.querySelector(sel).focus(), PLOT);
    await key(page, "ArrowLeft", "ArrowLeft", 37);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour`), "0",
      `${context}: ArrowLeft from unselected starts at latest hour (ageH=0)`);
    await key(page, "ArrowLeft", "ArrowLeft", 37);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour`), "1");
    await key(page, "ArrowRight", "ArrowRight", 39);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour`), "0");
    await key(page, "Escape", "Escape", 27);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(READOUT)})?.hidden`), true,
      `${context}: Escape dismisses active hourly selection`);

    // Pressing Escape while focus is inside the cycling readout table also closes selection and moves focus to plot.
    await tap(page, `${HOURS}[data-cycling-hour="19"]`, { isPlotBand: true });
    await page.waitFor(`!document.querySelector(${JSON.stringify(READOUT)})?.hidden`);
    await tap(page, `${READOUT} tr[data-run-row="${b1Id}"]`);
    await evaluate(page, sel => document.querySelector(sel).focus(), `${READOUT} tr[data-run-row="${b1Id}"]`);
    await key(page, "Escape", "Escape", 27);
    await settle(page);
    assert.deepEqual(await evaluate(page, ({ readoutSel }) => ({
      readoutHidden: document.querySelector(readoutSel)?.hidden,
      expandedRun: S.cyclingExpandedRun,
      focusedPlot: Boolean(document.activeElement?.matches?.("[data-cycling-scope]")),
    }), { readoutSel: READOUT }), { readoutHidden: true, expandedRun: null, focusedPlot: true },
    `${context}: Escape from cycling readout dismisses selection and returns focus to plot`);

    // 6. Tapping right half of cross-boundary Burst 2 selects the full 2-hour amber block (ageH=4,3),
    //    shows all 3 chronological runs (2 burst-marked + 1 neighboring DHW), survives live poll, and steps cleanly with arrows.
    await tap(page, `${HOURS}[data-cycling-hour="4"]`, { xFraction: 0.75, isPlotBand: true });
    await page.waitFor(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour === "4"`);
    await settle(page);
    await publish();
    const b2Open = await evaluate(page, ({ readoutSel }) => {
      const sel = document.querySelector(".vhist-cycling-hour-col.selected");
      const r = document.querySelector(readoutSel);
      const burstRow = r?.querySelector("tr.checkup-run-row.is-burst-run");
      const nonBurstRow = r?.querySelector("tr.checkup-run-row:not(.is-burst-run)");
      const burstCellCs = burstRow ? getComputedStyle(burstRow.querySelector("td:first-child")) : null;
      const nonBurstCellCs = nonBurstRow ? getComputedStyle(nonBurstRow.querySelector("td:first-child")) : null;
      const burstDurCs = burstRow ? getComputedStyle(burstRow.querySelector(".checkup-run-dur")) : null;
      const nonBurstDurCs = nonBurstRow ? getComputedStyle(nonBurstRow.querySelector(".checkup-run-dur")) : null;
      const warnProbe = document.createElement("span");
      warnProbe.style.color = "var(--warn)";
      r?.appendChild(warnProbe);
      const warnColor = r ? getComputedStyle(warnProbe).color : "";
      warnProbe.remove();
      return {
        age: sel?.dataset.cyclingHour,
        ages: sel?.dataset.cyclingHours,
        isBurstCol: sel?.classList.contains("is-burst"),
        isBurstReadout: r?.classList.contains("is-burst"),
        header: r?.querySelector("strong")?.textContent,
        finding: r?.querySelector(".checkup-period-finding")?.textContent,
        totalRows: r?.querySelectorAll("tr.checkup-run-row").length,
        burstRows: r?.querySelectorAll("tr.checkup-run-row.is-burst-run").length,
        nonBurstDhw: r?.querySelectorAll("tr.checkup-run-row:not(.is-burst-run) .mode-dot.dhw").length,
        burstCellBorderLeft: burstCellCs?.borderLeftWidth,
        nonBurstCellBorderLeft: nonBurstCellCs?.borderLeftWidth,
        burstDurIsWarn: Boolean(burstDurCs && burstDurCs.color === warnColor),
        nonBurstDurIsNormal: Boolean(nonBurstDurCs && nonBurstCellCs && nonBurstDurCs.color === nonBurstCellCs.color && nonBurstDurCs.color !== warnColor),
      };
    }, { readoutSel: READOUT });
    assert.deepEqual(b2Open, {
      age: "4",
      ages: "4,3",
      isBurstCol: true,
      isBurstReadout: true,
      header: b2Open.header,
      finding: b2Open.finding,
      totalRows: 3,
      burstRows: 2,
      nonBurstDhw: 1,
      burstCellBorderLeft: "0px",
      nonBurstCellBorderLeft: "0px",
      burstDurIsWarn: true,
      nonBurstDurIsNormal: true,
    });
    assert.match(b2Open.header, /3 starts · 2 short heating runs/, `${context}: merged 2-hour block totals all starts and burst runs`);
    assert.match(b2Open.finding, /Compressor request withdrawn · Flow target lowered/, `${context}: merged 2-hour block explains full Burst 2`);

    await evaluate(page, sel => document.querySelector(sel).focus(), PLOT);
    await key(page, "ArrowLeft", "ArrowLeft", 37);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour`), "5",
      `${context}: ArrowLeft steps out of merged 2-hour block directly to ageH=5`);
    await key(page, "ArrowRight", "ArrowRight", 39);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour`), "4",
      `${context}: ArrowRight enters merged 2-hour block cleanly`);
    await key(page, "ArrowRight", "ArrowRight", 39);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour`), "2",
      `${context}: ArrowRight steps past merged 2-hour block directly to ageH=2`);
    await key(page, "Escape", "Escape", 27);
    await settle(page);

    if (page.inputMode !== "touch") {
      // 6b. Horizontal click-and-drag across normal hours (12 -> 10) previews overlay live before release,
      //     shows blue readout upon release, and tapping inside clears immediately.
      await drag(page, `${HOURS}[data-cycling-hour="12"]`, `${HOURS}[data-cycling-hour="10"]`, {
        onMove: async () => {
          const mid = await evaluate(page, ({ readoutSel }) => {
            const ov = document.querySelector(".vhist-cycling-sel");
            const r = document.querySelector(readoutSel);
            return {
              selected: ov?.classList.contains("selected"),
              hiddenAttr: ov?.hasAttribute("hidden"),
              isBurst: ov?.classList.contains("is-burst"),
              range: ov?.dataset.cyclingRange,
              readoutHidden: r?.hidden,
            };
          }, { readoutSel: READOUT });
          assert.deepEqual(mid, {
            selected: true, hiddenAttr: false, isBurst: false, range: "12,11,10", readoutHidden: true,
          }, `${context}: drag preview updates chart selection live without opening readout before release`);
        },
      });
      await settle(page);
      const blueRange = await evaluate(page, ({ readoutSel }) => {
        const ov = document.querySelector(".vhist-cycling-sel");
        const r = document.querySelector(readoutSel);
        return {
          selected: ov?.classList.contains("selected"),
          isBurst: ov?.classList.contains("is-burst"),
          range: ov?.dataset.cyclingRange,
          readoutHidden: r?.hidden,
          readoutBurst: r?.classList.contains("is-burst"),
          colsSelected: document.querySelectorAll(".vhist-cycling-hour-col.selected").length,
        };
      }, { readoutSel: READOUT });
      assert.deepEqual(blueRange, {
        selected: true, isBurst: false, range: "12,11,10", readoutHidden: false, readoutBurst: false, colsSelected: 0,
      }, `${context}: released normal multi-hour drag highlights continuous blue span`);

      // Tap inside active dragged range clears immediately.
      await tap(page, `${HOURS}[data-cycling-hour="11"]`, { isPlotBand: true });
      await settle(page);
      assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(READOUT)})?.hidden`), true,
        `${context}: tapping inside active multi-hour range clears selection immediately`);

      // Drag across non-burst hour 5 and burst block 4,3 (ending at left half of block 4,3) -> amber partial/multi-hour range,
      // survives live poll, and tap outside switches directly to hour 10.
      await drag(page, `${HOURS}[data-cycling-hour="5"]`, `${HOURS}[data-cycling-hour="4"]`, { fromX: 0.1, toX: 0.4 });
      await settle(page);
      await publish();
      const partialRange = await evaluate(page, ({ readoutSel }) => {
        const ov = document.querySelector(".vhist-cycling-sel");
        const r = document.querySelector(readoutSel);
        return {
          selected: ov?.classList.contains("selected"),
          isBurst: ov?.classList.contains("is-burst"),
          range: ov?.dataset.cyclingRange,
          readoutBurst: r?.classList.contains("is-burst"),
          colsSelected: document.querySelectorAll(".vhist-cycling-hour-col.selected").length,
          finding: r?.querySelector(".checkup-period-finding")?.textContent,
        };
      }, { readoutSel: READOUT });
      assert.equal(partialRange.selected, true);
      assert.equal(partialRange.isBurst, true);
      assert.equal(partialRange.range, "5,4");
      assert.equal(partialRange.readoutBurst, true);
      assert.equal(partialRange.colsSelected, 0);
      assert.match(partialRange.finding, /Compressor request withdrawn/);
      assert.doesNotMatch(partialRange.finding, /Flow target lowered/);

      await tap(page, `${HOURS}[data-cycling-hour="10"]`, { isPlotBand: true });
      await settle(page);
      assert.equal(await page.evaluate(`document.querySelector(".vhist-cycling-hour-col.selected")?.dataset.cyclingHour`), "10",
        `${context}: tapping outside active range switches cleanly to tapped hour`);
    }

    // 7. Modbus-only compressor_state state timeline + amber step lane + merged multi-hour block + modbus_no_cause.
    const savedHp = structuredClone(status.hp);
    const savedDiag = structuredClone(status.diagnostics);
    const savedRows = structuredClone(status.history.rows);
    status.hp = { ...status.hp, connected: false, values: 0 };
    status.diagnostics = { enabled: true, source: "modbus", effective_source: "modbus", available_sources: ["modbus"] };
    status.health.source = "modbus";
    status.history.rows = [];
    status.history.epoch += 1;
    includeContexts = false;
    await publish();
    await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(STATE_PLOT)}))`);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelectorAll(${JSON.stringify(STATE_BANDS)}).length`), 0,
      `${context}: Modbus-only compressor_state removes overlaid burst bands`);
    assert.equal(await page.evaluate(`document.querySelectorAll(${JSON.stringify(STATE_HOURS)}).length`), 23,
      `${context}: Modbus-only compressor_state merges Burst 2 into 23 clickable blocks`);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(STATE_HOURS + '[data-cycling-hour="4"]')})?.dataset.cyclingHours`), "4,3",
      `${context}: Modbus-only compressor_state marks merged Burst 2 hours 4,3`);
    assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(HIST_HOST + ' .vhist-cycling-step-lane path.vhist-cycling-step')}))`), true,
      `${context}: Modbus-only compressor_state renders cumulative Starts step lane`);
    assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(HIST_HOST + ' .vhist-cycling-step-lane path.vhist-cycling-step.is-burst')}))`), true,
      `${context}: Modbus-only compressor_state renders amber burst step-lane segments`);
    const mbY2 = await evaluate(page, sel => [...document.querySelectorAll(sel)].map(el => el.textContent.trim()), Y2_LABELS);
    assert.ok(mbY2.length > 0, `${context}: Modbus-only compressor_state renders right Y2 ticks`);
    assert.ok(mbY2.includes("8"), `${context}: Modbus-only compressor_state Y2 labels peak 8 starts (${mbY2.join(",")})`);
    await tap(page, `${STATE_HOURS}[data-cycling-hour="4"]`, { isPlotBand: true });
    await page.waitFor(`!document.querySelector(${JSON.stringify(READOUT)})?.hidden`);
    const mbReadout = await evaluate(page, ({ readoutSel }) => {
      const r = document.querySelector(readoutSel);
      return {
        finding: r.querySelector(".checkup-period-finding")?.textContent,
        headers: [...r.querySelectorAll("th")].map(th => th.textContent),
        totalRows: r.querySelectorAll("tbody tr").length,
        burstRows: r.querySelectorAll("tbody tr.is-burst-run").length,
        expandRows: r.querySelectorAll("tr[data-run-row]").length,
      };
    }, { readoutSel: READOUT });
    assert.match(mbReadout.finding, /Modbus has no stop context for these runs/);
    assert.deepEqual(mbReadout.headers, ["Start", "Stop", "Duration"]);
    assert.equal(mbReadout.totalRows, 3, `${context}: Modbus-only merged block shows all 3 runs`);
    assert.equal(mbReadout.burstRows, 2, `${context}: Modbus-only merged block marks the 2 burst runs`);
    assert.equal(mbReadout.expandRows, 0, `${context}: Modbus-only hour table has no expandable X10A rows`);
    if (page.inputMode !== "touch") {
      await drag(page, `${STATE_HOURS}[data-cycling-hour="5"]`, `${STATE_HOURS}[data-cycling-hour="4"]`, { toX: 0.75 });
      await settle(page);
      const mbDrag = await evaluate(page, ({ readoutSel }) => {
        const ov = document.querySelector(".vhist-state-plot .vhist-cycling-sel");
        const r = document.querySelector(readoutSel);
        return {
          selected: ov?.classList.contains("selected"),
          isBurst: ov?.classList.contains("is-burst"),
          range: ov?.dataset.cyclingRange,
          totalRows: r?.querySelectorAll("tbody tr").length,
          burstRows: r?.querySelectorAll("tbody tr.is-burst-run").length,
        };
      }, { readoutSel: READOUT });
      assert.deepEqual(mbDrag, { selected: true, isBurst: true, range: "5,4,3", totalRows: 3, burstRows: 2 },
        `${context}: Modbus-only horizontal drag highlights continuous amber span and shows runs table`);
    }
    await captureCyclingEvidence(page, `${context}/modbus-state-burst`);

    // Restore X10A mode and check stale notice & unavailable verdict.
    status.hp = savedHp;
    status.diagnostics = savedDiag;
    status.history.rows = savedRows;
    status.history.epoch += 1;
    status.health.source = "x10a";
    includeContexts = true;
    status.health.source_fresh = false;
    await publish();
    assert.match(await page.evaluate(`document.querySelector(${JSON.stringify(CYCLING_ROW + ' .checkup-cycling-note')})?.textContent || ''`),
      /Diagnostic source is currently stale/);
    status.health.source_fresh = true;
    Object.assign(check, { verdict: "unavailable", starts: null, space_runs: null, dhw_runs: null, censored_runs: null });
    await publish();
    assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(HIST_HOST)}))`), false,
      `${context}: unavailable cycling verdict hides chart`);

    // 8. Isolated dark/light & locale fit sweep on active X10A burst chart without mutating parent page.
    Object.assign(check, { verdict: "info", starts: 9, space_runs: 7, dhw_runs: 1, censored_runs: 1 });
    await publish();
    const languageCache = await page.evaluate("localStorage.getItem('uiLang')");
    await withCyclingCleanup(async () => {
      await page.evaluate("pollStop(); localStorage.removeItem('uiLang'); true");
      await page.waitFor("!_pollBusy");
      await page.evaluate(`pollStop(); window.__cyclingAppearanceParent = {
        lang: LANG,
        dark: matchMedia("(prefers-color-scheme: dark)").matches,
        panel: Boolean(document.querySelector(${JSON.stringify(PLOT)})),
      }; true`);
      await assertCyclingAppearance(page, server, context, b1Id);
      const isolation = await page.evaluate(`(() => {
        const before = window.__cyclingAppearanceParent;
        return {
          lang: LANG === before.lang,
          dark: matchMedia("(prefers-color-scheme: dark)").matches === before.dark,
          panel: Boolean(document.querySelector(${JSON.stringify(PLOT)})) === before.panel,
          stopped: (${cyclingPollStopped})(_pollTimer, _pollBusy),
          languageCache: localStorage.getItem("uiLang"),
        };
      })()`);
      assert.deepEqual(isolation, { lang: true, dark: true, panel: true, stopped: true, languageCache: null },
        `${context}: appearance matrix must leave its parent page untouched`);
    }, () => evaluate(page, cached => {
      try {
        if (cached === null) localStorage.removeItem("uiLang");
        else localStorage.setItem("uiLang", cached);
      } finally {
        delete window.__cyclingAppearanceParent;
      }
    }, languageCache));

    assert.deepEqual(page.diagnostics, [], `${context}: cycling burst chart checks must emit zero browser errors`);
    console.log(`cycling burst chart checked: ${context}`);
  } finally {
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await page.waitFor("!_pollBusy");
    server.setTelemetry();
    await page.evaluate(`(async () => {
      const original = window.__cyclingBrowserOriginal;
      if (original) {
        for (const key of Object.keys(S)) if (!Object.hasOwn(original.state, key)) delete S[key];
        Object.assign(S, original.state);
        S.clickHold = false;
        S.inspSig = null;
        S.inspHistSig = null;
        delete _html.valueGroups;
        renderApp();
        window.scrollTo(0, 0);
      }
      delete window.__cyclingBrowserOriginal;
      return true;
    })()`);
    await page.frame();
    await settle(page);
    await page.focusEmulation(false);
  }
}
