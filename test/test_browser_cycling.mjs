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

function makeCyclingTraceAndContexts(shift = 0, unixS = UNIX) {
  const endS = 86400;
  const bootS = NOW + shift;
  const b1r1 = 14400 - shift, b1r2 = 14880 - shift, b1r3 = 15360 - shift;
  const longR = 22400 - shift;
  const b2r1 = 72000 - shift, b2r2 = 72480 - shift;
  const packed = [
    [1, 1],
    [b1r1, 5], [b1r1, 3], [b1r1 + 300, 1], [b1r1 + 300, 6],
    [b1r2, 5], [b1r2, 3], [b1r2 + 240, 1], [b1r2 + 240, 6],
    [b1r3, 5], [b1r3, 3], [b1r3 + 270, 1], [b1r3 + 270, 6],
    [longR, 5], [longR, 3], [longR + 1200, 1], [longR + 1200, 6],
    [b2r1, 5], [b2r1, 3], [b2r1 + 260, 1], [b2r1 + 260, 6],
    [b2r2, 5], [b2r2, 3], [b2r2 + 250, 1], [b2r2 + 250, 6],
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
      { at: b2r1, stop: b2r1 + 260, mode: "space", start_kind: "request_on",
        stop_kind: "request_withdrawal", start_lwt_c: 33.0, start_target_c: 35.0,
        lwt_c: 35.2, rwt_c: 33.1, target_c: 35.0, flow_l_min: 16.4 },
      { at: b2r2, stop: b2r2 + 250, mode: "space", start_kind: "request_on",
        stop_kind: "target_changed", start_lwt_c: 33.2, start_target_c: 35.0,
        lwt_c: 35.6, rwt_c: 33.4, target_c: 33.0, target_prev_c: 35.0, flow_l_min: 16.2 },
    ],
    b1Id: `b:${b1r1 + bootS - endS}`,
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
      await page.waitFor(`S.descOpen.has("model:health_cycling") && !S.histBusy.size && Boolean(document.querySelector(${JSON.stringify(BANDS)}))`);
      await page.evaluate("pollStop(); pollSchedule = () => {}; true");
      await page.waitFor("!_pollBusy && !S.clickHold");
      await tap(page, `${BANDS}[data-cycling-band="${b1Id}"]`, { isPlotBand: true });
      await page.waitFor(`!document.querySelector(${JSON.stringify(READOUT)})?.hidden`);
      const theme = scheme => page.colorScheme ? page.colorScheme(scheme) : page.send(
        "Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      for (const scheme of ["light", "dark"]) {
        await theme(scheme);
        for (const locale of ["en", "de"]) {
          await evaluate(page, async l => { await setLang(l); renderApp(); }, locale);
          await settle(page);
          const fit = await evaluate(page, ({ rowSel }) => {
            const card = document.querySelector(rowSel);
            const rect = card.getBoundingClientRect();
            return {
              lang: document.documentElement.lang,
              dark: matchMedia("(prefers-color-scheme: dark)").matches,
              fits: rect.left >= -1 && rect.right <= innerWidth + 1 && card.scrollWidth <= card.clientWidth + 1,
            };
          }, { rowSel: CYCLING_ROW });
          assert.equal(fit.lang, locale);
          assert.equal(fit.dark, scheme === "dark");
          assert.equal(fit.fits, true, `${context}/${scheme}/${locale}: cycling burst view must fit without overflow`);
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
  let { timeline, run_contexts, b1Id, b2Id } = makeCyclingTraceAndContexts(0, UNIX);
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
      S.cyclingBurstSelection = null; S.cyclingExpandedRun = null; S.cyclingBandsHidden = false;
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
      legendBtn: document.querySelectorAll("#inspHist [data-cycling-bands-show]").length,
      readout: document.querySelectorAll("#inspHist .vhist-cycling-readout").length,
    })`), { line: true, bands: 0, legendBtn: 0, readout: 0 },
    `${context}: schematic Compressor inspector remains plain comp_rps without cycling overlays`);
    await tap(page, "#inspClose");
    await page.waitFor("!S.insp && !S.clickHold");

    // 2. Open Diagnosis -> Compressor starts: comp_rps curve + full-height bands BEHIND curve, nothing pre-selected.
    await tap(page, CYCLING_BTN);
    await page.waitFor(`S.descOpen.has("model:health_cycling") && !S.histBusy.size && Boolean(document.querySelector(${JSON.stringify(PLOT)}))`);
    await settle(page);
    const initial = await evaluate(page, ({ plotSel, bandsSel, readoutSel, rowSel }) => {
      const plot = document.querySelector(plotSel);
      const svg = plot.querySelector("svg");
      const children = [...svg.children].map(el => el.tagName + (el.className?.baseVal ? "." + el.className.baseVal.split(" ")[0] : ""));
      const firstBandIdx = children.findIndex(c => c.includes("vhist-cycling-band"));
      const firstAreaIdx = children.findIndex(c => c.includes("vhist-area"));
      const bands = [...plot.querySelectorAll(bandsSel)];
      const readout = document.querySelector(readoutSel);
      const gridText = document.querySelector(`${rowSel} .checkup-cycling-grid`).textContent;
      const burstSummary = document.querySelector(`${rowSel} .checkup-cycling-bursts`)?.textContent;
      return {
        bands: bands.length,
        selected: bands.filter(b => b.classList.contains("selected")).length,
        readoutHidden: readout?.hidden,
        fullHeight: bands.every(b => Number(b.getAttribute("height")) === 88),
        behindCurve: firstBandIdx >= 0 && firstAreaIdx > firstBandIdx,
        noClipPath: !svg.querySelector("clipPath"),
        noPre5Min: !gridText.includes("< 5 min"),
        burstSummary,
      };
    }, { plotSel: PLOT, bandsSel: BANDS, readoutSel: READOUT, rowSel: CYCLING_ROW });
    assert.equal(initial.bands, 2, `${context}: two cycling burst bands rendered`);
    assert.equal(initial.selected, 0, `${context}: nothing pre-selected on opening Compressor starts`);
    assert.equal(initial.readoutHidden, true, `${context}: burst readout hidden on initial open`);
    assert.equal(initial.fullHeight, true, `${context}: burst bands are full SVG plot height`);
    assert.equal(initial.behindCurve, true, `${context}: burst bands paint behind comp_rps curve`);
    assert.equal(initial.noClipPath, true, `${context}: burst bands are not clipped to the curve area`);
    assert.equal(initial.noPre5Min, true, `${context}: completed-run summary omits < 5 min contradiction`);
    assert.match(initial.burstSummary, /^2 cycling bursts \(5 short heating runs < 10 min\)\.$/);

    // 3. Tap Burst 1 band -> opens readout + low-flow finding + expandable run table; pin not set.
    await tap(page, `${BANDS}[data-cycling-band="${b1Id}"]`, { isPlotBand: true });
    await page.waitFor(`!document.querySelector(${JSON.stringify(READOUT)})?.hidden`);
    await settle(page);
    const b1Open = await evaluate(page, ({ readoutSel, b1Id }) => {
      const readout = document.querySelector(readoutSel);
      const selected = [...document.querySelectorAll(".vhist-cycling-band.selected")];
      return {
        selectedIds: selected.map(el => el.dataset.cyclingBand),
        header: readout.querySelector("strong")?.textContent,
        finding: readout.querySelector(".checkup-period-finding")?.textContent,
        runRows: readout.querySelectorAll("tr[data-run-row]").length,
        subHidden: [...readout.querySelectorAll("tr.checkup-run-sub")].every(tr => tr.hidden),
        pinned: S.histPin.has("comp_rps"),
      };
    }, { readoutSel: READOUT, b1Id });
    assert.deepEqual(b1Open.selectedIds, [b1Id]);
    assert.match(b1Open.header, /3 short heating runs/);
    assert.match(b1Open.finding, /Short runs, low flow:/);
    assert.equal(b1Open.runRows, 3, `${context}: Burst 1 renders 3 expandable run rows`);
    assert.equal(b1Open.subHidden, true, `${context}: run explanations start collapsed`);
    assert.equal(b1Open.pinned, false, `${context}: band tap does not pin cursor timestamp`);

    // 4. Expand run row -> survives live 2-second poll without losing band selection or run expansion.
    await tap(page, `${READOUT} tr[data-run-row="${b1Id}"]`);
    await page.waitFor(`document.querySelector(${JSON.stringify(READOUT + ' tr[data-run-row="' + b1Id + '"]')})?.getAttribute('aria-expanded') === 'true'`);
    await publish();
    const afterPoll = await evaluate(page, ({ readoutSel, b1Id }) => ({
      readoutHidden: document.querySelector(readoutSel)?.hidden,
      selectedCount: document.querySelectorAll(".vhist-cycling-band.selected").length,
      expanded: document.querySelector(`${readoutSel} tr[data-run-row="${b1Id}"]`)?.getAttribute("aria-expanded"),
      subHidden: document.querySelector(`${readoutSel} tr[data-run-sub="${b1Id}"]`)?.hidden,
    }), { readoutSel: READOUT, b1Id });
    assert.deepEqual(afterPoll, { readoutHidden: false, selectedCount: 1, expanded: "true", subHidden: false },
      `${context}: band selection and expanded run row survive live poll`);
    await captureCyclingEvidence(page, `${context}/x10a-burst-selected`);

    // Toggle run row back via keyboard Space and re-verify Enter.
    await evaluate(page, sel => document.querySelector(sel).focus(), `${READOUT} tr[data-run-row="${b1Id}"]`);
    await key(page, " ", "Space", 32);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(READOUT + ' tr[data-run-row="' + b1Id + '"]')})?.getAttribute('aria-expanded')`), "false");
    await key(page, "Enter", "Enter", 13);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(READOUT + ' tr[data-run-row="' + b1Id + '"]')})?.getAttribute('aria-expanded')`), "true");

    // 5. Tap outside bands (mid-chart between b1 and b2) -> clears band selection and pins timestamp.
    await tap(page, PLOT, { xFraction: 0.5 });
    await settle(page);
    assert.deepEqual(await evaluate(page, ({ readoutSel }) => ({
      readoutHidden: document.querySelector(readoutSel)?.hidden,
      selected: document.querySelectorAll(".vhist-cycling-band.selected").length,
      pinned: S.histPin.has("comp_rps"),
    }), { readoutSel: READOUT }), { readoutHidden: true, selected: 0, pinned: true },
    `${context}: tapping outside burst band clears selection and pins cursor`);

    // Clear pin with Escape; tap Burst 2 band, then press Escape -> clears Burst 2 selection.
    await evaluate(page, sel => document.querySelector(sel).focus(), PLOT);
    await key(page, "Escape", "Escape", 27);
    await settle(page);
    await tap(page, `${BANDS}[data-cycling-band="${b2Id}"]`, { isPlotBand: true });
    await page.waitFor(`!document.querySelector(${JSON.stringify(READOUT)})?.hidden`);
    await evaluate(page, sel => document.querySelector(sel).focus(), PLOT);
    await key(page, "Escape", "Escape", 27);
    await settle(page);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(READOUT)})?.hidden`), true,
      `${context}: Escape dismisses active cycling burst selection`);

    // Pressing Escape while focus is inside the cycling readout table also closes the burst and moves focus to plot.
    await tap(page, `${BANDS}[data-cycling-band="${b1Id}"]`, { isPlotBand: true });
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
    `${context}: Escape from cycling readout dismisses burst and returns focus to plot`);

    // 6. Toggle legend button [data-cycling-bands-show] -> hides bands, re-enables on second click.
    await tap(page, `${BANDS}[data-cycling-band="${b2Id}"]`, { isPlotBand: true });
    await tap(page, LEGEND_SHOW);
    await settle(page);
    assert.deepEqual(await page.evaluate(`({
      pressed: document.querySelector(${JSON.stringify(LEGEND_SHOW)})?.getAttribute("aria-pressed"),
      bands: document.querySelectorAll(${JSON.stringify(BANDS)}).length,
      readout: document.querySelectorAll(${JSON.stringify(READOUT)}).length,
    })`), { pressed: "false", bands: 0, readout: 0 },
    `${context}: hiding cycling bands clears bands and readout`);
    await tap(page, LEGEND_SHOW);
    await settle(page);
    assert.deepEqual(await page.evaluate(`({
      pressed: document.querySelector(${JSON.stringify(LEGEND_SHOW)})?.getAttribute("aria-pressed"),
      bands: document.querySelectorAll(${JSON.stringify(BANDS)}).length,
    })`), { pressed: "true", bands: 2 },
    `${context}: showing cycling bands restores bands`);

    // 7. Modbus-only compressor_state state timeline + burst bands + modbus_no_cause 3-column table.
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
    assert.equal(await page.evaluate(`document.querySelectorAll(${JSON.stringify(STATE_BANDS)}).length`), 2,
      `${context}: Modbus-only compressor_state renders overlaid burst bands`);
    await tap(page, `${STATE_BANDS}[data-cycling-band="${b2Id}"]`, { isPlotBand: true });
    await page.waitFor(`!document.querySelector(${JSON.stringify(READOUT)})?.hidden`);
    const mbReadout = await evaluate(page, ({ readoutSel }) => {
      const r = document.querySelector(readoutSel);
      return {
        finding: r.querySelector(".checkup-period-finding")?.textContent,
        headers: [...r.querySelectorAll("th")].map(th => th.textContent),
        expandRows: r.querySelectorAll("tr[data-run-row]").length,
      };
    }, { readoutSel: READOUT });
    assert.match(mbReadout.finding, /Modbus reports compressor on\/off states only/);
    assert.deepEqual(mbReadout.headers, ["Start", "Stop", "Duration"]);
    assert.equal(mbReadout.expandRows, 0, `${context}: Modbus-only burst table has no expandable X10A rows`);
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
