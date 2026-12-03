import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../tools/browser/cdp_browser.mjs";
import { startFixtureServer } from "../tools/browser/fixture_server.mjs";
import { assertHistoryMotion, HISTORY_MOTION_MUTATIONS } from "./test_browser_history_motion.mjs";
import { assertCyclingChart } from "./test_browser_cycling.mjs";
import { assertFaultChart } from "./test_browser_fault.mjs";
import { assertDhwTimeline } from "./test_browser_dhw.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pageFile = process.env.DAIKIN_BROWSER_PAGE;
if (!pageFile || !fs.statSync(pageFile, { throwIfNoEntry: false })?.isFile())
  throw new Error("DAIKIN_BROWSER_PAGE must name the production-marker-assembled dashboard page");

const mutation = process.env.DAIKIN_BROWSER_MUTATION || "";
if (mutation && ![
  "root-overflow", "modal-focus-delay", "history-flood", "route-hashchange-manual",
  "route-isolation-bypass",
  ...HISTORY_MOTION_MUTATIONS,
].includes(mutation))
  throw new Error(`unknown browser selftest mutation: ${mutation}`);

async function waitForHistoryContinuation(viewport) {
  const encoded = process.env.DAIKIN_BROWSER_HISTORY_BARRIER;
  if (encoded === undefined) return;
  const barrier = JSON.parse(encoded);
  assert.ok(barrier && typeof barrier === "object" && !Array.isArray(barrier) &&
    Object.keys(barrier).sort().join(",") === "nonce,viewport" &&
    barrier.viewport === viewport && typeof barrier.nonce === "string" && /^[a-f0-9]{32}$/.test(barrier.nonce) &&
    typeof process.send === "function" && process.connected,
  "history continuation requires its own live per-viewport IPC channel");
  try {
    await new Promise((resolve, reject) => {
      let done = false;
      const finish = error => {
        if (done) return;
        done = true;
        process.off("message", receive);
        process.off("disconnect", disconnected);
        if (error) reject(error); else resolve();
      };
      const disconnected = () => finish(new Error("history continuation parent disconnected"));
      const receive = message => {
        if (!message || typeof message !== "object" || Array.isArray(message) ||
            Object.keys(message).sort().join(",") !== "nonce,type,viewport" ||
            message.type !== "history-motion-continue" || message.viewport !== viewport ||
            message.nonce !== barrier.nonce) {
          finish(new Error("invalid history continuation release"));
          return;
        }
        finish();
      };
      process.on("message", receive);
      process.once("disconnect", disconnected);
      try {
        process.send({ type: "history-motion-ready", viewport, nonce: barrier.nonce }, error => {
          if (error) finish(error);
        });
      } catch (error) { finish(error); }
    });
  } finally {
    if (process.connected) process.disconnect();
  }
}

const layoutAudit = `(() => {
  const shown = (el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return !el.hidden && style.display !== "none" && style.visibility !== "hidden" &&
      Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
  };
  const describe = (el) => {
    const id = el.id ? "#" + el.id : "";
    const cls = typeof el.className === "string" && el.className.trim()
      ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".") : "";
    return el.tagName.toLowerCase() + id + cls;
  };
  const rootOverflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) -
    document.documentElement.clientWidth;
  const outside = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!shown(el) || el.closest(".schem-scroll")) continue;
    const rect = el.getBoundingClientRect();
    // Horizontal scrollers (#cardNav on mobile, <pre> code blocks on /mcp) intentionally clip
    // overflowing descendants inside their own scrollbox while obeying viewport bounds themselves.
    const scroller = el.closest("#cardNav, pre");
    const clip = scroller && scroller !== el && ["auto", "scroll"].includes(getComputedStyle(scroller).overflowX)
      ? scroller.getBoundingClientRect() : null;
    const left = clip ? Math.max(rect.left, clip.left) : rect.left;
    const right = clip ? Math.min(rect.right, clip.right) : rect.right;
    if (right < left) continue;
    if (left < -1 || right > innerWidth + 1) outside.push(describe(el));
  }
  const clipped = [];
  const candidates = document.querySelectorAll(
    "button, [role=button], [role=dialog], .field-label, .field-help, .hint, .section-label, " +
    ".hdr-title, .hdr-name, .conn-label, .conn-value, .vrow-label, .vrow-val, .dashboard-card-label, .ota-alert-message, " +
    ".recovery-banner .crash-title, .recovery-banner .crash-meta, " +
    "#valueGroups .vitem.open .vdesc-inner, #valueGroups .vitem.open .vdesc-body, " +
    "#valueGroups .vitem.open .vdesc-p"
  );
  for (const el of candidates) {
    if (!shown(el)) continue;
    const style = getComputedStyle(el);
    if (el.matches('[data-dashboard-card="diagnosis"] .vrow-label') &&
        style.textOverflow === "ellipsis" && el.title === el.textContent.trim()) continue;
    const clipsX = ["hidden", "clip"].includes(style.overflowX);
    const clipsY = ["hidden", "clip"].includes(style.overflowY);
    if ((clipsX && el.scrollWidth > el.clientWidth + 1) ||
        (clipsY && el.scrollHeight > el.clientHeight + 1)) clipped.push(describe(el));
  }
  return { rootOverflow, outside: [...new Set(outside)].slice(0, 12),
    clipped: [...new Set(clipped)].slice(0, 12), width: innerWidth, lang: document.documentElement.lang };
})()`;

const accessibilityAudit = `(() => {
  const shown = (el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return !el.hidden && style.display !== "none" && style.visibility !== "hidden" &&
      Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
  };
  const text = (el) => String(el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
  const name = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim();
    const refs = (el.getAttribute("aria-labelledby") || "").split(/\\s+/).filter(Boolean)
      .map((id) => text(document.getElementById(id))).filter(Boolean).join(" ");
    if (refs) return refs;
    if (el.id) {
      const label = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (label && text(label)) return text(label);
    }
    const wrapper = el.closest("label");
    if (wrapper && text(wrapper)) return text(wrapper);
    if (text(el)) return text(el);
    return (el.getAttribute("title") || "").trim();
  };
  const describe = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") +
    (el.getAttribute("role") ? "[role=" + el.getAttribute("role") + "]" : "");
  const unnamed = [];
  const controls = document.querySelectorAll(
    'button, input:not([type="hidden"]), select, textarea, a[href], [role="button"], [role="dialog"], [tabindex="0"]'
  );
  for (const el of controls) {
    if (!shown(el) || el.disabled || el.getAttribute("aria-hidden") === "true") continue;
    if (!name(el)) unnamed.push(describe(el));
  }
  const colorOnly = [];
  const dot = document.getElementById("settingsDot");
  if (dot && shown(dot) && name(document.getElementById("btnSettings")) === t("nav.settings"))
    colorOnly.push("settings connection dot has no textual alert");
  const stateDot = document.getElementById("svDot");
  if (stateDot && shown(stateDot) && !text(document.getElementById("svStatus")))
    colorOnly.push("schematic state dot has no textual status");
  for (const value of document.querySelectorAll(".conn-val.ok, .conn-val.warn, .conn-val.err")) {
    if (!shown(value)) continue;
    const row = value.closest(".conn-row");
    if (!row || !name(row)) colorOnly.push("connection state colour has no row name");
  }
  return { unnamed: [...new Set(unnamed)], colorOnly: [...new Set(colorOnly)] };
})()`;

function assertLayout(result, context) {
  assert.ok(result.rootOverflow <= 1,
    `${context}: horizontal viewport overflow ${result.rootOverflow}px at ${result.width}px`);
  assert.deepEqual(result.outside, [], `${context}: visible elements escape the viewport`);
  assert.deepEqual(result.clipped, [], `${context}: visible text is clipped`);
}

async function assertSymmetricBorder(page, selector, context) {
  const border = await page.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return null;
    const style = getComputedStyle(element);
    const probe = document.createElement("span");
    probe.style.color = "var(--err)";
    document.body.appendChild(probe);
    const expectedColor = getComputedStyle(probe).color;
    probe.remove();
    return {
      widths: [style.borderTopWidth, style.borderRightWidth,
        style.borderBottomWidth, style.borderLeftWidth],
      styles: [style.borderTopStyle, style.borderRightStyle,
        style.borderBottomStyle, style.borderLeftStyle],
      colors: [style.borderTopColor, style.borderRightColor,
        style.borderBottomColor, style.borderLeftColor],
      expectedColor,
    };
  })()`);
  assert.ok(border, `${context}: bordered alert must exist`);
  assert.deepEqual(border.widths, ["1px", "1px", "1px", "1px"],
    `${context}: red alert border must be equally thin on every side`);
  assert.equal(new Set(border.styles).size, 1,
    `${context}: alert border style must be symmetric`);
  assert.equal(new Set(border.colors).size, 1,
    `${context}: alert border colour must be symmetric`);
  assert.deepEqual(border.colors, Array(4).fill(border.expectedColor),
    `${context}: every alert border side must use the error colour`);
}

async function assertAccessibility(page, context, { nativeTree = false } = {}) {
  const result = await page.evaluate(accessibilityAudit);
  assert.deepEqual(result.unnamed, [], `${context}: visible controls require accessible names`);
  assert.deepEqual(result.colorOnly, [], `${context}: state must not be conveyed by colour alone`);

  if (!nativeTree) return;
  const tree = await page.accessibilityTree();
  const namedRoles = new Set(["button", "textbox", "combobox", "dialog", "link"]);
  const unnamedAx = tree.filter((node) => !node.ignored && namedRoles.has(node.role?.value) &&
    !(node.name?.value || "").trim()).map((node) => `${node.role.value}@${node.backendDOMNodeId || "?"}`);
  assert.deepEqual(unnamedAx, [], `${context}: browser accessibility tree contains unnamed controls`);
}

async function assertSetup(page, server, viewport) {
  await page.navigate(server.url + "setup.html");
  await page.viewport(viewport.width, viewport.height);
  const context = `${viewport.name}/setup`;
  assertLayout(await page.evaluate(layoutAudit), context);
  await assertAccessibility(page, context, { nativeTree: true });
  assert.equal(await page.evaluate(`(() => {
    const message = document.getElementById("msg");
    return message.getAttribute("role") === "status" &&
      message.getAttribute("aria-live") === "polite" &&
      message.getAttribute("aria-atomic") === "true" &&
      ["ssid", "pass"].every(id => document.getElementById(id).getAttribute("aria-describedby") === "msg");
  })()`), true, `${context}: feedback must be announced and associated with both fields`);
  const initialTree = await page.accessibilityTree();
  assert.ok(initialTree.some(node => node.role?.value === "status" &&
    node.properties?.some(property => property.name === "live" && property.value?.value === "polite")),
  `${context}: native browser tree must expose the live status region`);

  const submit = async (ssid, pass) => {
    await page.evaluate(`(() => {
      document.getElementById("ssid").value = ${JSON.stringify(ssid)};
      document.getElementById("pass").value = ${JSON.stringify(pass)};
      document.getElementById("btn").click();
      return true;
    })()`);
  };
  const start = server.setupRequests.length;
  await submit("fixture", "short");
  await page.waitFor("document.getElementById('msg').textContent.includes('Password must be empty')");
  assert.equal(server.setupRequests.length, start, `${context}: invalid input must not reach the device`);
  const ssid = " my wifi ";
  for (const [status, body, expected] of [
    [400, { error: "Rejected fixture credentials" }, "Rejected fixture credentials"],
    [500, { error: "Could not save settings" }, "Could not save settings"],
    [503, { error: "out of memory" }, "Device busy"],
  ]) {
    server.setSetupReply({ status, body });
    const before = server.setupRequests.length;
    await submit(ssid, "fixture-password");
    await page.waitFor(`document.getElementById('msg').textContent.includes(${JSON.stringify(expected)}) && !document.getElementById('btn').disabled`);
    assert.equal(server.setupRequests.length, before + 1, `${context}/${status}: one write attempt`);
    assert.deepEqual(server.setupRequests.at(-1), { ssid, pass: "fixture-password" },
      `${context}/${status}: exact opaque credentials reach the endpoint`);
    assert.equal(await page.evaluate("document.getElementById('ssid').value"), ssid,
      `${context}/${status}: rejection preserves the editable draft`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/${status}`);
    await assertAccessibility(page, `${context}/${status}`, { nativeTree: true });
  }
  server.setSetupReply({ status: 200, body: { ok: true, reboot: true } });
  await submit(ssid, "");
  await page.waitFor("document.getElementById('msg').textContent.includes('Saved — rebooting')");
  assert.equal(await page.evaluate("document.getElementById('btn').disabled"), true,
    `${context}: an accepted save stays disabled while rebooting`);
  assert.deepEqual(server.setupRequests.at(-1), { ssid, pass: "" },
    `${context}: open-network credentials remain an explicit empty password`);
  assertLayout(await page.evaluate(layoutAudit), `${context}/accepted`);
  const unexpected = page.diagnostics.filter(message =>
    !/^page log: Failed to load resource: the server responded with a status of (400|500|503)\b/.test(message));
  assert.deepEqual(unexpected, [], `${context}: only the deliberately rejected HTTP resources may log errors`);
  page.clearDiagnostics();
  console.log(`browser setup checked: ${viewport.name}; exact gzip asset, rejected/accepted writes and native live feedback`);
}

async function assertMcpDashboard(page, server, viewport) {
  await page.navigate(server.url + "mcp");
  await page.viewport(viewport.width, viewport.height);
  await page.waitFor("document.getElementById('endpoint-url')?.textContent.includes('/mcp')");
  const context = `${viewport.name}/mcp`;
  assertLayout(await page.evaluate(layoutAudit), context);
  await assertAccessibility(page, context, { nativeTree: true });
  const initial = await page.evaluate(`(() => ({
    endpoint: document.getElementById("endpoint-url").textContent,
    clientJson: document.getElementById("client-json").textContent,
    curl: document.getElementById("curl-example").textContent,
    buttons: [...document.querySelectorAll("[data-copy]")].map((b) => ({
      target: b.dataset.copy,
      label: b.textContent,
    })),
  }))()`);
  const expectedUrl = `${new URL(server.url).origin}/mcp`;
  assert.equal(initial.endpoint, expectedUrl, `${context}: endpoint URL must match page origin`);
  const parsedJson = JSON.parse(initial.clientJson);
  assert.equal(parsedJson?.mcpServers?.["daikin-altherma-esp32"]?.url, expectedUrl,
    `${context}: client JSON must include exact MCP server URL`);
  assert.ok(initial.curl.includes("2025-11-25") && initial.curl.includes(expectedUrl),
    `${context}: curl snippet must include protocol version and exact URL`);
  assert.equal(initial.buttons.length, 3, `${context}: three copy buttons expected`);
  for (const { target, label } of initial.buttons) {
    await page.evaluate(`document.querySelector('[data-copy="' + ${JSON.stringify(target)} + '"]').click(); true`);
    await page.waitFor(`(() => {
      const btn = document.querySelector('[data-copy="' + ${JSON.stringify(target)} + '"]');
      return btn && (btn.textContent === "Copied" || btn.textContent === "Select and copy manually");
    })()`);
    assert.ok(label.length > 0, `${context}/${target}: initial button label must be non-empty`);
  }
  assert.deepEqual(page.diagnostics, [], `${context}: /mcp page must emit no console or page errors`);
  console.log(`browser /mcp checked: ${viewport.name}; rendered JSON/curl snippets, layout, AX and copy feedback`);
}

async function assertLivePollFullDashboard(page, server, context) {
  await page.evaluate(`window.__livePollSaved = {
    status: JSON.parse(JSON.stringify(S.status)),
    values: JSON.parse(JSON.stringify(S._values || [])),
    modbus: JSON.parse(JSON.stringify(S._modbus || [])),
    card: S.dashboardCard,
    open: [...S.descOpen],
  }; true`);
  try {
    const baseStatus = server.defaultStatus();
    const fullChecks = [
      { id: "cycling", verdict: "ok", evidence: "measured", starts: 2, observed_s: 86400, required_s: 86400 },
      { id: "dhw_loss", verdict: "collecting", evidence: "measured", windows: 0, observed_s: 3600, required_s: 14400 },
      {
        id: "defrost", verdict: "info", evidence: "measured", count: 3, paired_count: 3, share_pct: 15,
        defrost_s: 151, run_s: 1000, observed_s: 86400, required_s: 86400,
        outdoor_source: "x10a", outdoor_min_c: -4.5, outdoor_mean_c: -2.0, outdoor_samples: 10,
        last_observed_start: { unix_s: 2000000000, route: "space_heating", outdoor_c: -2.5 },
      },
      { id: "pressure", verdict: "ok", evidence: "measured", current_bar: 1.8, min_bar: 1.7, observed_s: 86400, required_s: 86400 },
      { id: "flow", verdict: "ok", evidence: "measured", min_l_min: 14.2, observed_s: 86400, required_s: 86400 },
      { id: "heater", verdict: "ok", evidence: "measured", buh_s: 0, bsh_s: 0, observed_s: 86400, required_s: 86400 },
      { id: "retries", verdict: "ok", evidence: "measured", seen: false, observed_s: 86400, required_s: 86400 },
      { id: "fault", verdict: "ok", evidence: "manufacturer", active: 0, observed_s: 86400 },
    ];
    const x10aStatus = {
      ...baseStatus,
      wifi: { ...baseStatus.wifi, connected: false, ip: "" },
      net: {
        ip: "192.0.2.99",
        transport: "eth",
        eth: { present: true, link: true, lease: true, speed_mbps: 100, full_duplex: true },
      },
      diagnostics: { enabled: true, source: "x10a", effective_source: "x10a", available_sources: ["x10a"] },
      health: {
        status: "info", source: "x10a", source_fresh: true, full_span: true,
        span_s: 86400, covered_s: 86400, persist: "fresh", checks: fullChecks,
      },
      refrigerant_service: {
        state: "limited", continuous_s: 3600, samples: 120, blocker: "compressor_not_running",
      },
    };
    server.setTelemetry({ status: x10aStatus, values: server.defaultValues(), histories: {} });
    await page.evaluate(`(() => {
      pollStop();
      pollSchedule = window.__browserPollSchedule;
      S.descOpen.clear();
      S.descOpen.add("service:refrigerant");
      S.dashboardCard = "diagnosis";
      pollNow();
      return true;
    })()`);
    await page.waitFor("S.status?.net?.ip === '192.0.2.99' && S.status?.diagnostics?.effective_source === 'x10a' && !_pollBusy");
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await page.frame();
    const x10aObserved = await page.evaluate(`(() => ({
      pollFails: _pollFails,
      browserHidden: document.getElementById("cardBrowser").hidden,
      navButtons: document.querySelectorAll("#cardNav [data-card]").length,
      valueRows: document.querySelectorAll("#valueGroups .vrow, #valueGroups .vdesc").length,
      hdrIp: document.getElementById("hdrIp").textContent,
      defrostNotice: !!document.querySelector('button[data-defrost-inspect]'),
      defrostAlert: document.getElementById("gDefrostState").classList.contains("sc-defrost-alert"),
      defrostRow: !!document.querySelector('[data-desc="model:health_defrost"]'),
      serviceText: document.querySelector('[data-desc="service:refrigerant"]')?.closest(".vitem")?.textContent || "",
    }))()`);
    assert.equal(x10aObserved.pollFails, 0, `${context}/x10a: real poll must reset _pollFails`);
    assert.equal(x10aObserved.browserHidden, false, `${context}/x10a: #cardBrowser must be visible`);
    assert.ok(x10aObserved.navButtons >= 2, `${context}/x10a: #cardNav must be populated`);
    assert.ok(x10aObserved.valueRows > 0, `${context}/x10a: #valueGroups must render live rows`);
    assert.equal(x10aObserved.hdrIp, "192.0.2.99", `${context}/x10a: #hdrIp must show Ethernet net.ip`);
    assert.ok(x10aObserved.defrostRow && !x10aObserved.defrostNotice && !x10aObserved.defrostAlert,
      `${context}/x10a: live polling must render the defrost diagnosis row without SVG alert or jump button`);
    assert.ok(x10aObserved.serviceText.includes(await page.evaluate(`t("service.help.limited")`)),
      `${context}/x10a: refrigerant service state=limited must render help text`);
    assert.deepEqual(page.diagnostics, [], `${context}/x10a: live poll must emit no browser errors`);

    const modbusStatus = {
      ...baseStatus,
      hp: { ...baseStatus.hp, connected: false },
      modbus: { host: "192.0.2.50", port: 502, unit_id: 1, enabled: true, connected: true },
      diagnostics: { enabled: true, source: "modbus", effective_source: "modbus", available_sources: ["x10a", "modbus"] },
      health: {
        status: "ok", source: "modbus", source_fresh: true, full_span: true,
        span_s: 86400, covered_s: 86400, persist: "fresh", checks: fullChecks,
      },
    };
    const modbusValues = {
      values: [],
      modbus: [
        { label: "Leaving water temperature", value: "36.2", unit: "°C", concept: "lwt" },
        { label: "Outdoor air temperature", value: "6.4", unit: "°C", concept: "outdoor_temp" },
      ],
    };
    server.setTelemetry({ status: modbusStatus, values: modbusValues, histories: {} });
    await page.evaluate(`(() => {
      pollSchedule = window.__browserPollSchedule;
      pollNow();
      return true;
    })()`);
    await page.waitFor("S.status?.diagnostics?.effective_source === 'modbus' && S._modbus?.length === 2 && !_pollBusy");
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await page.frame();
    const modbusObserved = await page.evaluate(`(() => ({
      pollFails: _pollFails,
      browserHidden: document.getElementById("cardBrowser").hidden,
      diagHeading: document.querySelector('[data-dashboard-card="diagnosis"] .section-label')?.textContent || "",
      valueRows: document.querySelectorAll("#valueGroups .vrow").length,
    }))()`);
    assert.equal(modbusObserved.pollFails, 0, `${context}/modbus: real poll must reset _pollFails`);
    assert.equal(modbusObserved.browserHidden, false, `${context}/modbus: #cardBrowser must remain visible`);
    assert.ok(modbusObserved.diagHeading.includes("Modbus"), `${context}/modbus: diagnosis card must label Modbus`);
    assert.ok(modbusObserved.valueRows > 0, `${context}/modbus: Modbus values must render in #valueGroups`);
    assert.deepEqual(page.diagnostics, [], `${context}/modbus: live poll must emit no browser errors`);
    console.log(`browser live-poll checked: ${context}; X10A + Modbus HTTP poll -> full dashboard & header IP`);
  } finally {
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    await page.waitFor("!_pollBusy");
    server.setTelemetry();
    await page.evaluate(`(() => {
      const saved = window.__livePollSaved;
      if (saved) {
        S.status = saved.status;
        S._values = saved.values;
        S._modbus = saved.modbus;
        S.dashboardCard = saved.card;
        S.descOpen = new Set(saved.open);
        delete window.__livePollSaved;
        renderApp();
      }
      return true;
    })()`);
  }
}

async function assertFlowSwitchWords(page, context) {
  const fits = await page.evaluate(`(() => {
    const previous = S._values;
    try {
      S._values = previous.filter(row => !/water flow switch/i.test(row.label || ""));
      const row = { label: "Water flow switch", value: "1" };
      S._values.push(row);
      return ["1", "0"].map(value => {
        row.value = value; renderApp();
        const text = document.getElementById("svFlowSwitch").getBBox();
        const pill = document.querySelector("#gFlowSwitch rect").getBBox();
        return { text: document.getElementById("svFlowSwitch").textContent,
          left: text.x - pill.x, right: pill.x + pill.width - text.x - text.width };
      });
    } finally { S._values = previous; renderApp(); }
  })()`);
  for (const fit of fits) assert.ok(fit.left >= 4 && fit.right >= 4,
    `${context}: flow-switch word ${JSON.stringify(fit.text)} needs 4 px padding (${fit.left}/${fit.right})`);
}

async function assertModalKeyboard(page, modalId, context, { route = true } = {}) {
  assert.deepEqual(await page.evaluate(`(() => {
    const modal = document.getElementById(${JSON.stringify(modalId)});
    return {
      role: document.activeElement?.getAttribute("role") || "",
      modal: document.activeElement?.closest("#" + CSS.escape(modal.id)) !== null,
      locked: document.documentElement.classList.contains("modal-open"),
    };
  })()`), { role: "dialog", modal: true, locked: true },
  `${context}: opening a modal must focus and announce its dialog`);

  await page.key("Tab", { code: "Tab", keyCode: 9 });
  assert.equal(await page.evaluate(`document.activeElement?.closest(
    "#" + CSS.escape(${JSON.stringify(modalId)})) !== null`), true,
  `${context}: Tab must enter the open modal`);

  if (route) {
    await page.evaluate(`(() => {
      window.__browserPopstateSettled = false;
      window.__browserHashchangeSettled = false;
      window.__browserHashchangeCount = 0;
      const manualHashchange = ${mutation === "route-hashchange-manual"};
      window.addEventListener("popstate", () => {
        window.__browserPopstateSettled = true;
      }, { once: true });
      window.addEventListener("hashchange", () => {
        window.__browserHashchangeCount++;
        if (window.__browserHashchangeCount >= (manualHashchange ? 2 : 1))
          window.__browserHashchangeSettled = true;
      }, { once: !manualHashchange });
      return true;
    })()`);
  }
  await page.key("Escape", { code: "Escape", keyCode: 27 });
  const closeSettled = `document.getElementById(${JSON.stringify(modalId)}).hidden &&
    location.hash === "#settings" && ${route ? "window.__browserPopstateSettled === true && window.__browserHashchangeSettled === true" : "true"}`;
  if (route && mutation === "route-hashchange-manual") {
    await page.waitFor(`document.getElementById(${JSON.stringify(modalId)}).hidden &&
      location.hash === "#settings" && window.__browserPopstateSettled === true &&
      window.__browserHashchangeCount === 1 && window.__browserHashchangeSettled === false`);
    assert.equal(await page.evaluate(`Boolean(${closeSettled})`), false,
      "route close must remain unsettled until the final hashchange is observed");
    await page.evaluate("window.dispatchEvent(new HashChangeEvent('hashchange')); true");
  }
  await page.waitFor(closeSettled);
  assert.equal(await page.evaluate("document.documentElement.classList.contains('modal-open')"), false,
    `${context}: Escape must close the modal and release scroll lock`);
}

async function openModalWithKeyboard(page, modalId, selector, context, { route = true } = {}) {
  const trigger = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { found: false };
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    el.focus();
    return { found: true, focused: document.activeElement === el, disabled: !!el.disabled,
      visible: !el.hidden && style.display !== "none" && style.visibility !== "hidden" &&
        rect.width > 0 && rect.height > 0 };
  })()`);
  assert.deepEqual(trigger, { found: true, focused: true, disabled: false, visible: true },
    `${context}: the visible Settings entry must be keyboard-focusable`);
  if (!route && mutation !== "route-isolation-bypass")
    await page.evaluate("_applyingRoute = true; true");
  try {
    await page.key("Enter", { code: "Enter", keyCode: 13 });
    await page.waitFor(`(() => {
      const modal = document.getElementById(${JSON.stringify(modalId)});
      const active = document.activeElement;
      return !modal.hidden && document.documentElement.classList.contains("modal-open") &&
        active?.getAttribute("role") === "dialog" && active.closest("#" + CSS.escape(modal.id));
    })()`);
    const routeState = await page.evaluate(`({
      actual: parseRoute(location.hash).hash,
      expected: routeHash("settings", ${JSON.stringify(modalId)}),
    })`);
    if (route) {
      assert.equal(routeState.actual, routeState.expected,
        `${context}: routed keyboard open must publish the exact popup hash`);
    } else {
      assert.equal(routeState.actual, "#settings",
        `${context}: route-isolated keyboard open must keep the Settings hash`);
    }
  } finally {
    if (!route) await page.evaluate("_applyingRoute = false; true");
  }
}

async function assertReducedMotion(page, context, { modal = false } = {}) {
  const result = await page.evaluate(`(() => {
    const probe = document.createElement("span");
    probe.className = "vdesc vrow-chev";
    document.body.appendChild(probe);
    const transition = getComputedStyle(probe).transitionDuration;
    probe.remove();
    const spinner = document.createElement("span");
    spinner.className = "otaspin";
    document.body.appendChild(spinner);
    const spinnerAnimation = getComputedStyle(spinner).animationName;
    spinner.remove();
    const visibleModal = Array.from(document.querySelectorAll(".modal:not([hidden])"))[0] || null;
    return {
      media: matchMedia("(prefers-reduced-motion: reduce)").matches,
      view: getComputedStyle(document.querySelector(".view.active")).animationName,
      spinner: spinnerAnimation,
      transition,
      modal: visibleModal ? getComputedStyle(visibleModal.querySelector(".modal-card")).animationName : null,
      backdrop: visibleModal ? getComputedStyle(visibleModal.querySelector(".modal-backdrop")).animationName : null,
    };
  })()`);
  assert.deepEqual(result, {
    media: true,
    view: "none",
    spinner: "none",
    transition: "0s",
    modal: modal ? "none" : null,
    backdrop: modal ? "none" : null,
  }, `${context}: reduced motion must disable view, modal, progress and disclosure motion`);
}

async function activateLocale(page, locale) {
  const result = await page.evaluate(`(async () => {
    const loaded = await setLang(${JSON.stringify(locale)});
    if (LANG !== ${JSON.stringify(locale)}) throw new Error("locale did not activate");
    renderApp();
    return { loaded, lang: document.documentElement.lang };
  })()`);
  assert.equal(result.lang, locale, `${locale}: html lang must follow the active catalog`);
  await page.frame();
}

async function assertStatusTruth(page, context) {
  await page.evaluate(`(() => {
    window.__statusTruthPrevious = { status: S.status, open: new Set(S.descOpen) };
    S.status = { ...S.status, sys: { ...S.status.sys, config_unreadable: true },
      env3: { ...S.status.env3, enabled: true, connected: true, fresh: true, temperature_c: 12.4 } };
    renderApp();
    return true;
  })()`);
  try {
    for (const [stage, id] of [["dashboard", "configWarningDash"], ["settings", "configWarningSettings"]]) {
      await page.evaluate(`showStage(${JSON.stringify(stage)}); renderApp(); renderApp(); true`);
      await page.frame();
      assert.equal(await page.evaluate(`(() => {
        const note = document.getElementById(${JSON.stringify(id)});
        return !note.hidden && note.getAttribute("role") === "alert" &&
          note.innerText.includes(t("config.unreadable_title")) &&
          note.innerText.includes(t("config.unreadable_meta")) &&
          !note.querySelector("button, [role=button], input, a, [tabindex]");
      })()`), true, `${context}/${stage}: current unreadable settings warning persists without dismissal`);
      assertLayout(await page.evaluate(layoutAudit), `${context}/${stage}`);
      await assertAccessibility(page, `${context}/${stage}`, { nativeTree: true });
      await captureNativeEvidence(page, `${context}/${stage}`, id);
    }
  } finally {
    await page.evaluate(`S.status = window.__statusTruthPrevious.status;
      S.descOpen = window.__statusTruthPrevious.open; delete window.__statusTruthPrevious;
      S.clickHold = false; showStage("dashboard"); renderApp(); true`);
  }
}

async function assertUnknownCompressorActivity(page, context) {
  await page.evaluate(`(() => {
    window.__unknownActivityPrevious = { ...S };
    S.status = { ...S.status, hp: { ...S.status.hp, connected: true },
      modbus: { ...S.status.modbus, enabled: false, connected: false },
      history: { ...S.status.history, rows: [
        ...(S.status.history?.rows || []).filter(row => row.id !== "inv_current"),
        { id: "inv_current", label: "INV primary current(A)" } ] } };
    S._modbus = [];
    S._values = S._values.map((row) => ({ ...row,
      value: /inv frequency/i.test(row.label) ? null : row.value }));
    S._values.push(
      { label: "INV primary current(A)", value: "6.0", unit: "A", reg: 0x21,
        held_unknown: true, group: "Electrical" },
      { label: "Outdoor air temp.(R1T)", value: "5.2", unit: "°C", reg: 0x20,
        held_unknown: true, group: "Outdoor unit" },
      { label: "Water pump operation", value: "0", binary: true, reg: 0x60, group: "Operation" },
      { label: "Flow sensor(l/min)", value: "0.0", unit: "l/min", reg: 0x61, group: "Water circuit" });
    window.__unknownActivityValues = S._values;
    return true;
  })()`);
  try {
    for (const outdoorPresent of [true, false]) {
      await page.evaluate(`S._values = window.__unknownActivityValues.filter(row =>
        ${outdoorPresent} || ![0x20, 0x21].includes(row.reg)); true`);
      for (const moving of [false, true]) {
        await page.evaluate(`(() => {
          S._values = S._values.map((row) => ({ ...row,
            value: /water pump operation/i.test(row.label) ? ${moving ? '"1"' : '"0"'}
              : /flow sensor/i.test(row.label) ? ${moving ? '"12.0"' : '"0.0"'} : row.value }));
          S.clickHold = false; renderApp(); return true;
        })()`);
        await page.frame();
        assert.deepEqual(await page.evaluate(`({ unknown: S.live.ouUnknown,
          activityUnknown: document.getElementById("svStatus").textContent === t("dyn.state_gate"),
          pumpOn: S.live.pumpOn, electrical: S.live.pel })`),
        { unknown: outdoorPresent, activityUnknown: true, pumpOn: moving, electrical: null },
        `${context}/${outdoorPresent}/${moving}: unread compressor cannot become a stopped-unit status or electrical estimate`);
        assertLayout(await page.evaluate(layoutAudit), `${context}/${outdoorPresent}/${moving}`);
      }
      await captureNativeEvidence(page, `${context}/${outdoorPresent ? "unread" : "missing"}`, "schem");
      for (const key of ["phe", "dt", "pel", "cop"]) {
        await clickElement(page, key === "phe" ? '[data-insp="phe"] > text'
                                               : `[data-insp="${key}"]`);
        await page.frame();
        assert.equal(await page.evaluate(`(() => {
          const lead = INSPECT_I18N[LANG]?.held?.lead || tx(HELD_OVER_NOW.lead);
          const expected = ${outdoorPresent} ? heldUnknownText()
            : ${key === "pel" || key === "cop"} ? lead + " INV primary current" : t("dyn.state_gate");
          return document.getElementById("inspBody").innerText.includes(expected);
        })()`), true,
        `${context}/${outdoorPresent}/${key}: inspector cannot infer a stop or pump-only heat from missing witnesses`);
      }
    }
    await page.evaluate(`(() => {
      S._values = window.__unknownActivityValues.map(row => ({ ...row,
        value: /inv primary current/i.test(row.label) ? null : row.value }));
      S.status.modbus = { ...S.status.modbus, host: "192.0.2.30", enabled: true, connected: true };
      S._modbus = [{ off: 31, label: "Compressor run", value: 1, binary: true, unit: "" }];
      S.clickHold = false; renderApp(); return true;
    })()`);
    for (const key of ["pel", "cop"]) {
      await clickElement(page, `[data-insp="${key}"]`);
      await page.frame();
      assert.deepEqual(await page.evaluate(`(() => {
        const text = document.getElementById("inspect").innerText;
        const lead = INSPECT_I18N[LANG]?.held?.lead || tx(HELD_OVER_NOW.lead);
        return { running: S.live.compressorOn, electrical: S.live.pel,
          namesMissingInput: text.includes(lead + " INV primary current"),
          claimsUnknownAge: text.includes(heldUnknownText()) };
      })()`), { running: true, electrical: null, namesMissingInput: true, claimsUnknownAge: false },
      `${context}/${key}: HomeHub-confirmed operation names the missing current without an age claim`);
      assertLayout(await page.evaluate(layoutAudit), `${context}/${key}`);
    }
  } finally {
    await page.waitFor("!S.clickHold");
    await page.evaluate(`Object.assign(S, window.__unknownActivityPrevious);
      S.inspSig = null; S.inspHistSig = null;
      delete window.__unknownActivityPrevious; delete window.__unknownActivityValues;
      S.clickHold = false; renderApp(); window.scrollTo(0, 0); true`);
  }
}

// Native A4 metadata belongs to each cached /values row. Use the actual Modbus card/accordions,
// including the exact numeric enums, rather than a second renderer or an X10A fallback fixture.
const nativeAltherma4Rows = Object.freeze([
  { off: 9, space: "holding", label: "Quiet mode selection", value: 1, unit: "", enum: "altherma4_quiet_selection",
    labelKey: "a4.quiet_selection", valueKey: "enum.automatic", helpKey: "a4.quiet_help" },
  { off: 12, space: "discrete", label: "Quiet mode active", value: 1, unit: "", binary: true,
    labelKey: "a4.quiet_active", valueKey: "state.on", helpKey: "a4.quiet_active_help" },
  { off: 13, space: "discrete", label: "Holiday active", value: 0, unit: "", binary: true,
    labelKey: "a4.holiday_active", valueKey: "state.off", helpKey: "a4.holiday_active_help" },
  { off: 38, space: "input", label: "Current operation mode", value: 0, unit: "", enum: "altherma4_current_operation_mode",
    valueKey: "enum.none", helpKey: "a4.current_help" },
  { off: 49, space: "input", label: "Flow rate", value: 2.6, unit: "L/min", helpKey: "a4.flow_help" },
  { off: 54, space: "holding", label: "Weather-dependent Main Heating offset", value: -3, unit: "K",
    labelKey: "a4.heating_offset", helpKey: "a4.heating_offset_help" },
  { off: 58, space: "holding", label: "Imposed power limit", value: 6, unit: "kW",
    labelKey: "a4.imposed_power_limit", helpKey: "a4.limit_help" },
  { off: 65, space: "input", label: "Demand response mode", value: 2, unit: "", enum: "altherma4_demand_response",
    labelKey: "a4.demand_response", valueKey: "enum.forced_on", helpKey: "a4.demand_help" },
  { off: 68, space: "input", label: "Circulation pump speed", value: 45, unit: "%", helpKey: "a4.pump_help" },
  { off: 74, space: "input", label: "Leaving water temperature pre-PHE outdoor", value: 7.3, unit: "°C",
    labelKey: "a4.pre_phe_outdoor", helpKey: "a4.pre_phe_outdoor_help" },
  { off: 79, space: "input", label: "Water pressure", value: 2, unit: "bar", helpKey: "a4.pressure_help" },
  { off: 80, space: "input", label: "Space heating/cooling target Main zone", value: 28, unit: "°C",
    labelKey: "a4.main_target" },
  { off: 83, space: "input", label: "Unit operation mode", value: 4, unit: "", enum: "altherma4_unit_operation_mode",
    labelKey: "a4.unit_operation", valueKey: "enum.actuator", helpKey: "a4.operation_help" },
]);

// Use native pointer events so delegated navigation, focus and hit testing all participate.
async function clickElement(page, selector, { touch = false, yFraction = .5 } = {}) {
  // Native input must reach this owned fixture tab. Chrome may open an internal help/update tab
  // in a fresh profile; a background fixture also throttles the disclosure's bounded hold timer.
  await page.send("Page.bringToFront");
  await page.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (!button) throw new Error("missing pointer target: " + ${JSON.stringify(selector)});
    button.scrollIntoView({ block: "center", behavior: "instant" });
    return true;
  })()`);
  // A shorter selected card can clamp the document scroll position after the preceding click.
  // Flush that real layout before taking coordinates, as the inspector pointer fixtures do.
  await page.frame();
  const point = await page.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    const rect = button.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error("hidden pointer target: " + ${JSON.stringify(selector)});
    const point = { x: rect.left + (button.matches("summary") ? Math.min(20, rect.width / 2) : rect.width / 2),
      y: rect.top + rect.height * ${yFraction} };
    const control = "button, [role=button], summary";
    if (document.elementFromPoint(point.x, point.y)?.closest(control) !== button.closest(control))
      throw new Error("pointer target is obstructed: " + ${JSON.stringify(selector)});
    return point;
  })()`);
  if (touch) {
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    try {
      await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally {
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    }
    return;
  }
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await page.send("Input.dispatchMouseEvent",
    { type: "mousePressed", button: "left", clickCount: 1, ...point });
  await page.send("Input.dispatchMouseEvent",
    { type: "mouseReleased", button: "left", clickCount: 1, ...point });
}

async function activateDashboardCardForSelector(page, selector) {
  const key = await page.evaluate(`document.querySelector(${JSON.stringify(selector)})
    ?.closest(".vgroup[data-dashboard-card]")?.dataset.dashboardCard || null`);
  if (!key) return;
  const navSelector = `#cardNav button[data-card=${JSON.stringify(key)}]`;
  if (await page.evaluate(`document.querySelector(${JSON.stringify(navSelector)})
    ?.getAttribute("aria-pressed") === "true"`)) return;
  await clickElement(page, navSelector);
  await page.waitFor(`document.querySelector(${JSON.stringify(navSelector)})
    ?.getAttribute("aria-pressed") === "true"`);
}

// Exercise the delegated pointer lifecycle, including the disclosure animation. Value fixtures may
// target any card; activate its actual navigation entry before measuring its pointer target.
async function clickDisclosure(page, selector) {
  await activateDashboardCardForSelector(page, selector);
  await clickElement(page, selector);
  await page.waitFor(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    const item = button?.closest(".vitem");
    return button?.getAttribute("aria-expanded") === "true" && item.classList.contains("open") &&
      item.getAnimations({ subtree: true }).every((animation) => animation.playState !== "running");
  })()`);
}

async function assertDashboardCardAppearance(page, context, viewport) {
  const appearance = await page.evaluate(`(() => {
    const browser = document.getElementById("cardBrowser");
    const nav = document.getElementById("cardNav");
    const shellStyle = getComputedStyle(browser), navStyle = getComputedStyle(nav);
    const buttons = Array.from(nav.querySelectorAll("button[data-card]"));
    const readButton = button => {
      const style = getComputedStyle(button);
      const icon = button.querySelector("svg.dashboard-card-icon");
      const label = button.querySelector("span.dashboard-card-label");
      const buttonRect = button.getBoundingClientRect(), labelRect = label?.getBoundingClientRect();
      const fillet = pseudo => {
        const decoration = getComputedStyle(button, pseudo);
        return { content: decoration.content, width: decoration.width, height: decoration.height,
          position: decoration.position, pointerEvents: decoration.pointerEvents,
          left: decoration.left, right: decoration.right, top: decoration.top, bottom: decoration.bottom,
          background: decoration.backgroundImage };
      };
      return { key: button.dataset.card, pressed: button.getAttribute("aria-pressed"),
        hovered: button.matches(":hover"),
        structure: !!icon && !!label &&
          button.querySelectorAll("svg.dashboard-card-icon").length === 1 &&
          button.querySelectorAll("span.dashboard-card-label").length === 1 &&
          label.textContent === button.textContent.trim(),
        noChevron: button.querySelectorAll(".dashboard-card-chevron").length === 0,
        decorative: !!icon && icon.getAttribute("aria-hidden") === "true" && icon.getAttribute("focusable") === "false",
        iconDisplay: icon ? getComputedStyle(icon).display : null,
        iconWidth: icon?.getBoundingClientRect().width,
        labelFits: !!label && label.scrollWidth <= label.clientWidth + 1 &&
          labelRect.left >= buttonRect.left + parseFloat(style.paddingLeft) - 1 &&
          labelRect.right <= buttonRect.right - parseFloat(style.paddingRight) + 1,
        labelWhiteSpace: label ? getComputedStyle(label).whiteSpace : null,
        shrink: style.flexShrink,
        color: style.color, background: style.backgroundColor, weight: style.fontWeight,
        fontSize: style.fontSize, lineHeight: style.lineHeight,
        radii: [style.borderTopLeftRadius, style.borderTopRightRadius,
          style.borderBottomRightRadius, style.borderBottomLeftRadius],
        minHeight: style.minHeight, gap: style.gap,
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
        borderColors: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor],
        width: buttonRect.width, right: buttonRect.right, bottom: buttonRect.bottom,
        marginBottom: style.marginBottom, shadow: style.boxShadow,
        before: fillet("::before"), after: fillet("::after") };
    };
    return { dark: matchMedia("(prefers-color-scheme: dark)").matches,
      coarse: matchMedia("(pointer: coarse)").matches,
      desktop: matchMedia("(min-width: 650px)").matches,
      shell: { radius: shellStyle.borderRadius,
        widths: [shellStyle.borderTopWidth, shellStyle.borderRightWidth,
          shellStyle.borderBottomWidth, shellStyle.borderLeftWidth],
        colors: [shellStyle.borderTopColor, shellStyle.borderRightColor,
          shellStyle.borderBottomColor, shellStyle.borderLeftColor] },
      nav: { width: nav.getBoundingClientRect().width, background: navStyle.backgroundColor,
        gap: navStyle.gap, wrap: navStyle.flexWrap, overflowX: navStyle.overflowX,
        shadow: navStyle.boxShadow, scrollbar: navStyle.scrollbarWidth,
        padding: [navStyle.paddingTop, navStyle.paddingRight, navStyle.paddingBottom, navStyle.paddingLeft] },
      content: { left: document.getElementById("valueGroups").getBoundingClientRect().left,
        top: document.getElementById("valueGroups").getBoundingClientRect().top },
      buttons: buttons.map(readButton) };
  })()`);
  assert.equal(appearance.desktop, viewport.width >= 650, `${context}: prototype breakpoint is 650 px`);
  const colors = appearance.dark
    ? { nav: "rgb(29, 37, 45)", border: "rgb(57, 67, 77)", selected: "rgb(34, 43, 51)",
      activeText: "rgb(108, 201, 238)", normalText: "rgb(172, 182, 193)" }
    : { nav: "rgb(248, 250, 251)", border: "rgb(228, 232, 236)", selected: "rgb(255, 255, 255)",
      activeText: "rgb(19, 143, 186)", normalText: "rgb(108, 118, 129)" };
  assert.deepEqual(appearance.shell, { radius: "17px", widths: Array(4).fill("1px"),
    colors: Array(4).fill(colors.border) }, `${context}: prototype outer border is thin, complete and rounded`);
  assert.equal(appearance.nav.background, colors.nav, `${context}: prototype sidebar surface`);
  assert.equal(appearance.nav.gap, appearance.desktop ? "3px" : "5px", `${context}: prototype name spacing`);
  assert.deepEqual(appearance.nav.padding, appearance.desktop ? ["17px", "9px", "17px", "9px"]
    : ["10px", "17px", "0px", "17px"], `${context}: padding reserves the curved tab joins`);
  if (appearance.desktop) assert.equal(appearance.nav.width, 202, `${context}: desktop sidebar is 202 px wide`);
  assert.equal(appearance.nav.wrap, "nowrap", `${context}: names remain in one desktop column or mobile row`);
  assert.equal(appearance.nav.overflowX, appearance.desktop ? "visible" : "auto",
    `${context}: horizontal overflow belongs to the mobile name scroller`);
  if (appearance.desktop) assert.equal(appearance.nav.shadow, "none", `${context}: desktop uses its vertical seam`);
  else {
    assert.equal(appearance.nav.scrollbar, "none", `${context}: mobile scrollbar is hidden locally`);
    assert.match(appearance.nav.shadow, /inset/, `${context}: mobile seam is an inset bottom line`);
    assert.ok(appearance.nav.shadow.includes(colors.border), `${context}: mobile seam uses the frame colour`);
  }
  const normalWidth = appearance.buttons.find(button => button.pressed !== "true")?.width;
  for (const button of appearance.buttons) {
    const name = `${context}/${button.key}`;
    assert.equal(button.structure, true, `${name}: decorative icon and actual name are distinct elements`);
    assert.equal(button.noChevron, true, `${name}: card names have no trailing navigation chevron`);
    assert.equal(button.decorative, true, `${name}: the icon must stay decorative`);
    assert.equal(button.labelFits, true, `${name}: the complete name fits its own button`);
    assert.equal(button.labelWhiteSpace, appearance.desktop ? "normal" : "nowrap",
      `${name}: desktop labels may wrap while mobile names remain on one line`);
    assert.equal(button.shrink, "0", `${name}: card names do not shrink away`);
    assert.equal(button.fontSize, appearance.desktop ? "14px" : "12px", `${name}: prototype label size`);
    assert.equal(button.lineHeight, appearance.desktop ? "17.5px" : "15px", `${name}: prototype label line height`);
    assert.equal(button.minHeight, appearance.coarse ? "44px" : "40px", `${name}: readable pointer/touch target`);
    assert.equal(button.shadow, "none", `${name}: selected state uses the rounded fill without an inset side strip`);
    assert.equal(button.gap, appearance.desktop ? "10px" : "0px", `${name}: prototype icon/name spacing`);
    assert.deepEqual(button.padding, appearance.desktop ? ["10px", "12px", "10px", "12px"]
      : ["9px", "10px", button.pressed === "true" ? "20px" : "9px", "10px"],
    `${name}: selected mobile tab extends to the panel while its name keeps the baseline`);
    if (appearance.desktop) {
      assert.equal(button.iconDisplay, "block", `${name}: desktop shows its icon`);
      assert.equal(button.iconWidth, 17, `${name}: prototype icon width`);
    } else {
      assert.equal(button.iconDisplay, "none", `${name}: mobile names omit decorative icons`);
    }
    if (button.pressed === "true") {
      assert.equal(button.background, colors.selected, `${name}: selected tab shares the content surface`);
      assert.equal(button.color, colors.activeText, `${name}: prototype selected foreground`);
      assert.equal(button.weight, "650", `${name}: prototype selected weight`);
      const borders = appearance.desktop ? ["1px", "0px", "1px", "1px"] : ["1px", "1px", "0px", "1px"];
      assert.deepEqual(button.borders, borders, `${name}: the selected outline opens into the content panel`);
      assert.deepEqual(button.radii, appearance.desktop ? ["9px", "0px", "0px", "9px"]
        : ["9px", "9px", "0px", "0px"], `${name}: outside corners round while the joined edge stays open`);
      for (let index = 0; index < borders.length; index++) if (borders[index] !== "0px")
        assert.equal(button.borderColors[index], colors.border, `${name}: visible outline matches the frame`);
      assert.equal(button.marginBottom, "0px", `${name}: selected tab reaches the seam without a lower gap`);
      assert.ok(Math.abs((appearance.desktop ? button.right : button.bottom) -
        (appearance.desktop ? appearance.content.left : appearance.content.top)) <= 1,
      `${name}: open tab edge touches the content panel`);
      if (appearance.desktop) assert.ok(Math.abs(button.width - normalWidth - 10) <= 1,
        `${name}: selected desktop tab extends through the ten-pixel sidebar seam`);
      for (const decoration of [button.before, button.after]) {
        assert.deepEqual([decoration.content, decoration.position, decoration.pointerEvents,
          decoration.width, decoration.height], ['""', "absolute", "none", "17px", "17px"],
        `${name}: non-interactive seventeen-pixel fillets round the two inside corners`);
        assert.match(decoration.background, /radial-gradient/, `${name}: join fillets are inverse quarter circles`);
        assert.ok(decoration.background.includes("16px") && decoration.background.includes("17px") &&
          decoration.background.includes(colors.border) && decoration.background.includes(colors.selected),
        `${name}: fillet geometry shares the one-pixel outline and content surface`);
      }
      assert.deepEqual(appearance.desktop
        ? [button.before.right, button.before.top, button.after.right, button.after.bottom]
        : [button.before.left, button.before.bottom, button.after.right, button.after.bottom],
      appearance.desktop ? ["0px", "-17px", "0px", "-17px"] : ["-17px", "0px", "-17px", "0px"],
      `${name}: both fillets meet the open tab edge`);
    } else {
      assert.deepEqual(button.borders, Array(4).fill("1px"), `${name}: inactive border reserves stable name geometry`);
      assert.deepEqual(button.radii, Array(4).fill("9px"), `${name}: inactive names retain their rounded corners`);
      assert.equal(button.marginBottom, appearance.desktop ? "0px" : "10px", `${name}: inactive mobile names clear the panel seam`);
      assert.ok(["none", "normal"].includes(button.before.content) && ["none", "normal"].includes(button.after.content),
        `${name}: only the selected tab draws join fillets`);
      assert.equal(button.weight, "500", `${name}: prototype inactive weight`);
      if (!button.hovered) assert.equal(button.color, colors.normalText, `${name}: prototype inactive foreground`);
    }
  }
}

async function assertMobileCardScroller(page, context, current) {
  const first = '#cardNav button[data-card="diagnosis"]';
  const last = '#cardNav button[data-card="modbus"]';
  const visible = selector => `(() => {
    const nav = document.getElementById("cardNav").getBoundingClientRect();
    const button = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return button.left >= nav.left - 1 && button.right <= nav.right + 1;
  })()`;
  const touchState = async () => {
    try {
      return await page.evaluate(`({ hidden: document.hidden, visibility: document.visibilityState,
        scrollLeft: document.getElementById("cardNav")?.scrollLeft,
        max: (() => { const nav = document.getElementById("cardNav");
          return nav && nav.scrollWidth - nav.clientWidth; })(),
        lastBounds: (() => { const nav = document.getElementById("cardNav");
          const button = nav?.lastElementChild; if (!button) return null;
          const n = nav.getBoundingClientRect(), b = button.getBoundingClientRect();
          return { nav: [n.left, n.right], button: [b.left, b.right] }; })(),
        focused: document.activeElement?.dataset?.card, width: innerWidth })`);
    } catch (error) { return { unavailable: error.message }; }
  };
  const traceTouch = process.env.DAIKIN_BROWSER_TOUCH_TRACE === "1";
  const foregroundTouch = async stage => {
    if (traceTouch) console.log(`raw touch ${context}/${stage}/before`, JSON.stringify(await touchState()));
    // A fresh owned Chrome profile can open an internal help/update tab after the preceding full
    // UI case. Unlike mouse clicks, CDP raw touch can wait indefinitely on that background target.
    await page.send("Page.bringToFront");
    await page.waitFor('document.visibilityState === "visible" && !document.hidden', { timeoutMs: 2000 });
  };
  const touchGesture = async (stage, events) => {
    let started = false, ended = false, phase = "foreground";
    try {
      await foregroundTouch(stage);
      for (const [index, event] of events.entries()) {
        phase = `${event.type}-${index}`;
        if (event.type === "touchStart") started = true;
        await page.send("Input.dispatchTouchEvent", event);
        if (event.type === "touchEnd") ended = true;
      }
      if (traceTouch) console.log(`raw touch ${context}/${stage}/complete`, JSON.stringify(await touchState()));
    } catch (error) {
      throw new Error(`${context}/${stage}/${phase}: native touch delivery failed; ` +
        `${JSON.stringify(await touchState())}; ${error.message}`, { cause: error });
    } finally {
      if (started && !ended) {
        try {
          await page.send("Page.bringToFront");
          await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, 2000);
        } catch (error) { console.error(`${context}/${stage}: touchEnd cleanup failed: ${error.message}`); }
      }
    }
  };
  await page.evaluate(`(() => {
    document.querySelector(${JSON.stringify(first)}).focus();
    document.activeElement.blur();
    document.getElementById("cardNav").scrollIntoView({ block: "center", behavior: "instant" });
    return true;
  })()`);
  await page.frame();
  const dimensions = await page.evaluate(`(() => {
    const nav = document.getElementById("cardNav");
    return { overflow: nav.scrollWidth - nav.clientWidth, width: nav.clientWidth,
      lines: new Set(Array.from(nav.querySelectorAll("button"),
        button => Math.round(button.getBoundingClientRect().top))).size };
  })()`);
  assert.equal(dimensions.lines, 1, `${context}: every mobile name stays in one horizontal row`);
  assert.ok(dimensions.overflow > dimensions.width,
    `${context}: fixture has enough names to prove real horizontal navigation`);
  assert.equal(await page.evaluate(visible(last)), false, `${context}: last Modbus starts offscreen`);

  const nativeScroll = async (stage, direction, gesture) => {
    await foregroundTouch(stage);
    const before = await page.evaluate(`(() => {
      const nav = document.getElementById("cardNav"), rect = nav.getBoundingClientRect();
      const state = { moved: false, ended: false, controller: new AbortController() };
      nav.__browserCardScroll = state;
      nav.addEventListener("scroll", () => { state.moved = true; state.ended = false; },
        { signal: state.controller.signal });
      nav.addEventListener("scrollend", () => { if (state.moved) state.ended = true; },
        { signal: state.controller.signal });
      return { x: nav.scrollLeft, max: nav.scrollWidth - nav.clientWidth,
        left: rect.left + 25, right: rect.right - 25, y: rect.top + rect.height / 2 };
    })()`);
    try {
      assert.ok((direction > 0 ? before.max - before.x : before.x) > 0,
        `${context}/${stage}: a native gesture requires remaining scroll room in its direction`);
      await gesture(before);
      // touchEnd acknowledges delivery, not the end of the compositor's inertial fling. Waiting
      // only for the first delta can race the next visibility check and start a swipe at max.
      // A real scrollend settles that gesture before another direction or endpoint is sampled.
      await page.waitFor(`(() => {
        const nav = document.getElementById("cardNav"), delta = nav.scrollLeft - ${before.x};
        return nav.__browserCardScroll?.moved && nav.__browserCardScroll.ended &&
          (delta * ${direction} > 10 || (delta * ${direction} > 0 &&
          (${direction} > 0 ? nav.scrollLeft >= nav.scrollWidth - nav.clientWidth - 1 : nav.scrollLeft <= 1)));
      })()`, { timeoutMs: 2000 });
      if (traceTouch) console.log(`native scroll ${context}/${stage}/settled`, JSON.stringify(await touchState()));
    } catch (error) {
      throw new Error(`${context}/${stage}: native scrolling failed from ${JSON.stringify(before)}; ` +
        `${JSON.stringify(await touchState())}; ${error.message}`, { cause: error });
    } finally {
      await page.evaluate(`(() => { const nav = document.getElementById("cardNav");
        nav.__browserCardScroll?.controller.abort(); delete nav.__browserCardScroll; return true; })()`);
    }
  };
  const swipe = async direction => nativeScroll(`swipe-${direction > 0 ? "right" : "left"}`, direction, async points => {
    const from = direction > 0 ? points.right : points.left;
    const to = direction > 0 ? points.left : points.right;
    const touch = x => ({ x, y: points.y, id: 1, radiusX: 1, radiusY: 1, force: 1 });
    await touchGesture(`swipe-${direction > 0 ? "right" : "left"}`, [
      { type: "touchStart", touchPoints: [touch(from)] },
      ...[0.25, 0.5, 0.75, 1].map(fraction => ({ type: "touchMove",
        touchPoints: [touch(from + (to - from) * fraction)] })),
      { type: "touchEnd", touchPoints: [] },
    ]);
  });
  const rejectEndpoint = async direction => {
    let dispatched = false;
    await assert.rejects(nativeScroll("endpoint-control", direction, async () => { dispatched = true; }),
      /requires remaining scroll room/, `${context}: a no-op endpoint cannot count as a native gesture`);
    assert.equal(dispatched, false, `${context}: endpoint guard rejects before dispatching native input`);
  };
  await rejectEndpoint(-1);
  let backgroundTarget;
  try {
    if (process.env.DAIKIN_BROWSER_TOUCH_BACKGROUND_CONTROL === "1") {
      ({ targetId: backgroundTarget } = await page.send("Target.createTarget", { url: "about:blank" }));
      await page.send("Target.activateTarget", { targetId: backgroundTarget });
      await page.waitFor("document.hidden", { timeoutMs: 2000 });
    }
    await swipe(1);
  } finally {
    if (backgroundTarget) await page.send("Target.closeTarget", { targetId: backgroundTarget });
  }
  await swipe(-1);
  assert.equal((await current()).key, "diagnosis", `${context}: swiping names does not select a different card`);
  const swipeBudget = Math.ceil(dimensions.overflow / Math.max(1, dimensions.width - 50)) + 2;
  for (let count = 0; count < swipeBudget && !await page.evaluate(visible(last)); count++) await swipe(1);
  await page.waitFor(visible(last));
  await page.evaluate('document.activeElement?.blur?.(); true');
  await captureNativeEvidence(page, `${context}/swiped-last`, "cardBrowser");

  // A native horizontal wheel/trackpad gesture must use the same contained scroller.
  await foregroundTouch("wheel");
  await page.evaluate(`document.querySelector(${JSON.stringify(first)}).focus(); document.activeElement.blur(); true`);
  await nativeScroll("wheel", 1, async points => {
    await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: (points.left + points.right) / 2,
      y: points.y, deltaY: 0, deltaX: points.max + dimensions.width });
  });
  await page.waitFor(visible(last));
  await rejectEndpoint(1);
  const tap = await page.evaluate(`(() => {
    const rect = document.querySelector(${JSON.stringify(last)}).getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, id: 1 };
  })()`);
  await touchGesture("tap-modbus", [
    { type: "touchStart", touchPoints: [tap] }, { type: "touchEnd", touchPoints: [] },
  ]);
  await page.waitFor('S.dashboardCard === "modbus"');
  assert.deepEqual(await current(), { key: "modbus", selected: ["modbus"], visible: ["modbus"], labelled: true },
    `${context}: native tap on the revealed last name selects its actual card`);
  const beforePoll = await page.evaluate('document.getElementById("cardNav").scrollLeft');
  const repaintedValue = await page.evaluate(`(() => {
    S.clickHold = false; S._values[0].value = "13"; renderApp();
    return document.querySelector('#valueGroups [data-dashboard-card="group:Operation"] .vrow-val')
      ?.childNodes[0]?.textContent.trim();
  })()`);
  assert.equal(repaintedValue, "13", `${context}: changed-value poll really installs a new values frame`);
  assert.equal((await current()).key, "modbus", `${context}: selected card survives a changed-value poll repaint`);
  const afterPoll = await page.evaluate('document.getElementById("cardNav").scrollLeft');
  assert.ok(Math.abs(afterPoll - beforePoll) <= 1, `${context}: poll repaint preserves horizontal position`);
  assertLayout(await page.evaluate(layoutAudit), `${context}/scrolled-last`);

  // Browser keyboard focus must reveal names without a test-side scrollIntoView call.
  await page.evaluate(`document.querySelector(${JSON.stringify(first)}).focus(); true`);
  const keys = await page.evaluate('Array.from(document.querySelectorAll("#cardNav button"), button => button.dataset.card)');
  for (const key of keys.slice(1)) {
    await page.key("Tab", { code: "Tab", keyCode: 9 });
    assert.equal(await page.evaluate('document.activeElement?.dataset.card'), key,
      `${context}: Tab reaches ${key} in reading order`);
  }
  await page.waitFor(visible(last), { timeoutMs: 2000 });
  assert.equal(await page.evaluate(visible(last)), true, `${context}: keyboard focus scrolls the last name into view`);
  const modbusLength = await page.evaluate('S._modbus.length');
  const readerPosition = await page.evaluate(`(() => {
    S.clickHold = false;
    S._modbus.push(...Array.from({ length: 40 }, (_, index) => ({ off: 1000 + index,
      label: "Fixture long-card reading " + index, value: index, unit: "°C", profile: "altherma4" })));
    renderApp();
    window.scrollTo(0, document.documentElement.scrollHeight - innerHeight);
    return { y: scrollY, navBottom: document.getElementById("cardNav").getBoundingClientRect().bottom };
  })()`);
  assert.ok(readerPosition.y > 100 && readerPosition.navBottom < 0,
    `${context}: fixture really places the reader down a long card while the nav keeps keyboard focus`);
  await page.evaluate(`(() => {
    window.__browserCardFocusBeforeMembership = document.activeElement;
    S.clickHold = false;
    S._values.push({ group: "Fixture additional source", label: "Fixture extra", value: "1" });
    renderApp(); return true;
  })()`);
  assert.equal(await page.evaluate(`!!document.querySelector(
    '#cardNav button[data-card="group:Fixture additional source"]')`), true,
    `${context}: added source actually rebuilds the installed navigation`);
  assert.equal(await page.evaluate('document.activeElement !== window.__browserCardFocusBeforeMembership'), true,
    `${context}: membership repaint replaces the previously focused button`);
  assert.equal(await page.evaluate('document.activeElement?.dataset.card'), "modbus",
    `${context}: membership rebuild restores focus to the same source`);
  await page.waitFor(visible(last), { timeoutMs: 2000 });
  assert.equal(await page.evaluate(visible(last)), true,
    `${context}: restored focus is visible after the horizontal navigation rebuild`);
  assert.ok(Math.abs(await page.evaluate("scrollY") - readerPosition.y) <= 1,
    `${context}: restoring nav focus does not move the reader vertically up the long card`);
  await page.evaluate('S.clickHold = false; S._values.pop(); renderApp(); delete window.__browserCardFocusBeforeMembership; true');
  assert.equal(await page.evaluate(`!!document.querySelector(
    '#cardNav button[data-card="group:Fixture additional source"]')`), false,
    `${context}: removed source really disappears from the installed navigation`);
  await page.waitFor(visible(last), { timeoutMs: 2000 });
  assert.equal(await page.evaluate(visible(last)), true, `${context}: removing the extra source keeps focused Modbus visible`);
  assert.ok(Math.abs(await page.evaluate("scrollY") - readerPosition.y) <= 1,
    `${context}: removing a source also preserves the reader's vertical position`);
  await page.evaluate(`S.clickHold = false; S._modbus.splice(${modbusLength}); renderApp(); true`);
  // Capture the settled selection after the native focus/rebuild checks, so a transient browser
  // tap highlight is not mistaken for the card's persistent selected styling.
  await page.evaluate('document.activeElement?.blur?.(); true');
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
  await page.frame();
  await captureNativeEvidence(page, `${context}/tapped-modbus`, "cardBrowser");
}

async function assertDashboardCardNavigation(page, context, viewport) {
  const customGroup = 'Installer "A&B" <view>';
  const groups = ["Operation", "Domestic hot water", "Water circuit", "Refrigerant / outdoor",
    "Protection", "Electrical", "Device", "Other values", customGroup];
  const expected = ["diagnosis", "model", ...groups.map(group => `group:${group}`), "modbus"];
  const mobile = viewport.width < 650;
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: mobile, maxTouchPoints: 1 });
  await page.evaluate(`(() => {
    window.__browserCardsOriginal = { ...S };
    window.__browserCardsFetch = window.fetch;
    window.__browserCardsRequests = [];
    window.fetch = (...args) => {
      window.__browserCardsRequests.push({ url: String(args[0]), method: args[1]?.method || "GET" });
      return window.__browserCardsFetch(...args);
    };
    S.status = structuredClone(S.status);
    S.status.hp.connected = true;
    S.status.diagnostics.enabled = true;
    S.status.health = { status: "ok", full_span: true, source_fresh: true, source_age_s: 1,
      span_s: 86400, checks: [{ id: "fault", verdict: "ok", evidence: "manufacturer", active: 0 }] };
    S.status.modbus = { ...S.status.modbus, host: "card.fixture.invalid", enabled: true, connected: true };
    S._values = ${JSON.stringify(groups)}.map((group, index) => ({
      group, label: "Fixture reading " + index, value: "12", unit: "°C", reg: 0x61, off: index,
    }));
    S._modbus = [{ off: 49, label: "Flow rate", value: 2.6, unit: "L/min", profile: "altherma4" }];
    S.dashboardCard = "diagnosis";
    S.descOpen = new Set(); S.scrub = null; S.clickHold = false;
    renderApp();
    return true;
  })()`);
  try {
    await page.frame();
    const entries = await page.evaluate(`Array.from(document.querySelectorAll("#cardNav button[data-card]"),
      button => ({ key: button.dataset.card, label: button.textContent.trim(),
        type: button.type, controls: button.getAttribute("aria-controls") }))`);
    assert.deepEqual(entries.map(entry => entry.key), expected,
      `${context}: navigation follows actual cards in their existing semantic order`);
    assert.ok(entries.every(entry => entry.label && entry.type === "button" && entry.controls === "valueGroups"),
      `${context}: every available card has a named native button controlling the content`);
    assert.equal(entries.find(entry => entry.key === `group:${customGroup}`).label, customGroup,
      `${context}: firmware custom group text survives escaped attributes and markup`);
    const current = async () => page.evaluate(`(() => {
      const selected = Array.from(document.querySelectorAll("#cardNav button[data-card]"))
        .filter(button => button.getAttribute("aria-pressed") === "true");
      const visible = Array.from(document.querySelectorAll("#valueGroups .vgroup[data-dashboard-card]"))
        .filter(card => !card.hidden && getComputedStyle(card).display !== "none");
      return { key: S.dashboardCard, selected: selected.map(button => button.dataset.card),
        visible: visible.map(card => card.dataset.dashboardCard),
        labelled: selected.length === 1 && document.getElementById("valueGroups")
          .getAttribute("aria-labelledby") === selected[0].id };
    })()`);
    assert.deepEqual(await current(), { key: "diagnosis", selected: ["diagnosis"],
      visible: ["diagnosis"], labelled: true }, `${context}: diagnosis opens by default`);
    await assertDashboardCardAppearance(page, context, viewport);
    await page.evaluate("document.activeElement?.blur?.(); true");
    await captureNativeEvidence(page, `${context}/diagnosis`, "cardBrowser");
    const placement = await page.evaluate(`(() => {
      const nav = document.getElementById("cardNav").getBoundingClientRect();
      const content = document.getElementById("valueGroups").getBoundingClientRect();
      return { left: nav.right <= content.left + 1, above: nav.bottom <= content.top + 1,
        lines: new Set(Array.from(document.querySelectorAll("#cardNav button"),
          button => Math.round(button.getBoundingClientRect().top))).size };
    })()`);
    assert.equal(viewport.name === "phone" ? placement.above : placement.left, true,
      `${context}: navigation is ${viewport.name === "phone" ? "above the card" : "left of the card"}`);
    if (mobile) {
      assert.equal(placement.lines, 1, `${context}: mobile names occupy exactly one horizontally scrollable row`);
      await assertMobileCardScroller(page, context, current);
    }

    for (const key of expected) {
      await clickElement(page, `#cardNav button[data-card=${JSON.stringify(key)}]`);
      assert.deepEqual(await current(), { key, selected: [key], visible: [key], labelled: true },
        `${context}/${key}: native click shows exactly the requested card`);
      assertLayout(await page.evaluate(layoutAudit), `${context}/${key}`);
    }
    await clickElement(page, '#cardNav button[data-card="group:Water circuit"]');
    await assertDashboardCardAppearance(page, `${context}/middle-water`, viewport);
    await page.evaluate("document.activeElement?.blur?.(); true");
    await captureNativeEvidence(page, `${context}/middle-water`, "cardBrowser");
    // A pending disclosure click or active trend must not make card navigation appear unresponsive.
    await page.evaluate('S.clickHold = true; S.scrub = "fixture-trend"; true');
    await clickElement(page, '#cardNav button[data-card="model"]');
    assert.deepEqual(await current(), { key: "model", selected: ["model"], visible: ["model"], labelled: true },
      `${context}: navigation remains immediate while row rendering is held`);
    await page.evaluate("S.clickHold = false; S.scrub = null; renderApp(); true");
    assert.equal((await current()).key, "model", `${context}: a poll repaint preserves the selected card`);

    await page.evaluate(`(() => {
      S._values[0].concept = "flow";
      S._modbus[0].concept = "flow";
      renderCards();
      const model = document.querySelector('#cardNav button[data-card="model"]');
      if (document.querySelector('#cardNav button[data-card="modbus"]'))
        throw new Error("paired HomeHub reading must begin without its own card");
      model.addEventListener("pointerdown", () => {
        S.clickHold = true;
        S.status.hp.connected = false;
        S.status.diagnostics.enabled = false;
        S._values = [];
        renderCards();
      }, { once: true });
      return true;
    })()`);
    await clickElement(page, '#cardNav button[data-card="model"]');
    assert.deepEqual(await current(), { key: "modbus", selected: ["modbus"], visible: ["modbus"], labelled: true },
      `${context}: a source change during a native tap installs fallback content and navigation together`);
    await page.evaluate(`(() => {
      S.clickHold = false;
      S.status.hp.connected = true;
      S.status.diagnostics.enabled = true;
      S._values = ${JSON.stringify(groups)}.map((group, index) => ({
        group, label: "Fixture reading " + index, value: "12", unit: "°C", reg: 0x61, off: index,
      }));
      S._modbus = [{ off: 49, label: "Flow rate", value: 2.6, unit: "L/min", profile: "altherma4" }];
      renderApp(); return true;
    })()`);

    await page.evaluate(`(() => {
      const button = document.querySelector('#cardNav button[data-card="diagnosis"]');
      button.scrollIntoView({ block: "center", behavior: "instant" }); button.focus();
      return true;
    })()`);
    await page.key("Enter", { code: "Enter", keyCode: 13 });
    assert.equal((await current()).key, "diagnosis", `${context}: Enter activates a focused card name`);
    await page.evaluate('document.querySelector(\'#cardNav button[data-card="model"]\').focus(); true');
    await page.key(" ", { code: "Space", keyCode: 32 });
    assert.equal((await current()).key, "model", `${context}: Space activates a focused card name`);
    await page.evaluate("showStage('settings'); showStage('dashboard'); renderApp(); true");
    assert.equal((await current()).key, "model", `${context}: Settings round trip preserves card choice`);

    // A passive service observation used to keep Diagnostics visible despite the master setting.
    // Keep that real payload and the health rows present while changing only the saved opt-in.
    await page.evaluate(`(() => {
      S.status.refrigerant_service = { kind: "observation", state: "waiting",
        continuous_s: 0, samples: 0, blocker: "compressor_not_running" };
      renderApp(); return true;
    })()`);
    await clickElement(page, '#cardNav button[data-card="diagnosis"]');
    await page.waitFor("!S.clickHold");
    await page.evaluate(`(() => {
      document.querySelector('#cardNav button[data-card="diagnosis"]').focus();
      S.status.diagnostics.enabled = false; renderApp(); return true;
    })()`);
    assert.equal(await page.evaluate(`!!document.querySelector(
      '#cardNav [data-card="diagnosis"], #valueGroups [data-dashboard-card="diagnosis"]')`), false,
      `${context}: disabled diagnostics removes its name and whole card, including passive observations`);
    assert.deepEqual(await current(), { key: "model", selected: ["model"], visible: ["model"], labelled: true },
      `${context}: disabling the selected diagnosis opens Model with correct accessible naming`);
    assert.equal(await page.evaluate('document.activeElement?.dataset.card'), "model",
      `${context}: removing the focused diagnosis restores focus to Model`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/diagnostics-disabled`);
    await page.evaluate("document.activeElement?.blur?.(); true");
    await captureNativeEvidence(page, `${context}/diagnostics-disabled`, "cardBrowser");
    await clickElement(page, '#cardNav button[data-card="group:Water circuit"]');
    await page.waitFor("!S.clickHold");
    await page.evaluate("renderApp(); true");
    assert.equal((await current()).key, "group:Water circuit",
      `${context}: polling with diagnostics disabled preserves another selected card`);
    await page.evaluate("S.status.diagnostics.enabled = true; renderApp(); true");
    assert.equal((await current()).key, "group:Water circuit",
      `${context}: enabling diagnostics preserves a valid current selection`);
    assert.equal(await page.evaluate('!!document.querySelector(\'#cardNav [data-card="diagnosis"]\')'), true,
      `${context}: enabling diagnostics restores its navigation entry`);
    await page.evaluate('S.status.diagnostics.enabled = false; S.dashboardCard = "diagnosis"; renderApp(); true');
    assert.equal((await current()).key, "model", `${context}: a fresh disabled dashboard defaults to Model`);
    await assertAccessibility(page, context, { nativeTree: true });
    assert.deepEqual(await page.evaluate("window.__browserCardsRequests"), [],
      `${context}: switching cards performs no requests or configuration writes`);
    await page.evaluate("document.activeElement?.blur?.(); true");
    await captureNativeEvidence(page, `${context}/selected`, "cardBrowser");
  } finally {
    await page.evaluate(`(() => {
      Object.assign(S, window.__browserCardsOriginal);
      window.fetch = window.__browserCardsFetch;
      delete window.__browserCardsOriginal; delete window.__browserCardsFetch;
      delete window.__browserCardsRequests;
      S.inspSig = null; S.inspHistSig = null;
      renderApp(); window.scrollTo(0, 0); return true;
    })()`);
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await page.frame();
  }
}

async function captureNativeEvidence(page, context, target = "valueGroups", ancestor = null) {
  const directory = process.env.DAIKIN_BROWSER_EVIDENCE_DIR;
  if (!directory || (!/^(desktop\/en|phone\/de)(\/|$)/.test(context) &&
      !context.endsWith("/diagnosis/cycling") && !context.endsWith("/diagnosis/heater") &&
      !context.endsWith("/diagnosis/heater-partial"))) return;
  assert.ok(path.isAbsolute(directory), "browser evidence directory must be absolute");
  fs.mkdirSync(directory, { recursive: true });
  const elementQuery = ancestor
    ? `document.querySelector(${JSON.stringify(target)}).closest(${JSON.stringify(ancestor)})`
    : `document.getElementById(${JSON.stringify(target)})`;
  // Accordion classes change before their first expanded layout. Capture the settled surface,
  // while allowing the schematic's intentional, continuously running CSS animations.
  await page.waitFor(`(() => {
    const element = ${elementQuery};
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && element.getAnimations({subtree:true})
      .every(animation => !(animation instanceof CSSTransition) || animation.playState !== "running");
  })()`);
  const scroll = ancestor === "#inspCard" ? await page.evaluate("[scrollX, scrollY]") : null;
  if (scroll) await page.evaluate("scrollTo({ top: 0, behavior: 'instant' }); true");
  try {
    const clip = await page.evaluate(`(() => {
      const element = ${elementQuery};
      const rect = element.getBoundingClientRect();
      return { x: rect.left + scrollX, y: rect.top + scrollY,
        width: rect.width, height: rect.height, scale: 1 };
    })()`);
    const capture = await page.send("Page.captureScreenshot",
      { format: "png", captureBeyondViewport: true, clip });
    fs.writeFileSync(path.join(directory, `${context.replaceAll("/", "-")}.png`),
      Buffer.from(capture.data, "base64"));
  } finally {
    if (scroll) await page.evaluate(`scrollTo({ left: ${scroll[0]}, top: ${scroll[1]}, behavior: 'instant' }); true`);
  }
}

async function assertDiagnosisSummaryRows(page, context) {
  const layout = await page.evaluate(`(() => {
    const card = document.querySelector('[data-dashboard-card="diagnosis"]');
    const reference = document.querySelector('[data-dashboard-card="group:Operation"]');
    const labelSize = getComputedStyle(reference.querySelector('.vrow-label')).fontSize;
    const valueSize = getComputedStyle(reference.querySelector('.vrow-val')).fontSize;
    const rows = Array.from(card.querySelectorAll('button.vrow-desc'));
    const mismatchedFonts = rows.flatMap(row => {
      const label = getComputedStyle(row.querySelector('.vrow-label')).fontSize;
      const value = getComputedStyle(row.querySelector('.vrow-val')).fontSize;
      return label === labelSize && value === valueSize ? [] : [{ id: row.dataset.desc, label, value }];
    });
    const invalid = rows.flatMap(row => {
      const bounds = row.getBoundingClientRect();
      const label = row.querySelector('.vrow-label').getBoundingClientRect();
      const end = row.querySelector('.vrow-end').getBoundingClientRect();
      const value = row.querySelector('.vrow-val');
      const box = value.getBoundingClientRect();
      if (row.dataset.desc === 'model:health_fault' && value.textContent === '') {
        const hiddenVal = getComputedStyle(value).display === 'none';
        const aria = (row.getAttribute('aria-label') || '').trim();
        const separateLine = label.bottom <= end.top || end.bottom <= label.top;
        const overflow = end.right > bounds.right + 1 || label.left < bounds.left - 1;
        return !hiddenVal || !aria || separateLine || overflow
          ? [{ id: row.dataset.desc, value: '', hiddenVal, aria, separateLine, overflow }] : [];
      }
      const range = document.createRange();
      range.selectNodeContents(value);
      const fragments = Array.from(range.getClientRects()).filter(rect => rect.width && rect.height);
      const wrapped = fragments.some(rect => Math.abs(rect.top - fragments[0].top) > 2);
      const clipped = fragments.some(rect => rect.left < box.left - 1 || rect.right > box.right + 1);
      const separateLine = label.bottom <= end.top || end.bottom <= label.top;
      const overflow = end.right > bounds.right + 1 || label.left < bounds.left - 1;
      return !fragments.length || wrapped || clipped || separateLine || overflow
        ? [{ id: row.dataset.desc, value: value.innerText, wrapped, clipped, separateLine, overflow }] : [];
    });
    return { count: rows.length, labelSize, valueSize, mismatchedFonts, invalid };
  })()`);
  assert.ok(layout.count > 0, `${context}: diagnosis summary must render`);
  assert.deepEqual(layout.mismatchedFonts, [],
    `${context}: diagnosis must use the same label (${layout.labelSize}) and value (${layout.valueSize}) sizes as Operation`);
  assert.deepEqual(layout.invalid, [], `${context}: complete diagnosis readings must fit beside their labels`);
}

async function assertFlowInspector(page, context, missingDay) {
  const hour = Math.floor(1791868800 / 3600) * 3600;
  const chartStart = hour + 150;
  const chartSpan = 7 * 300;
  const intervals = [[hour, hour + 300], [hour + 600, hour + 1200], [hour + 2100, hour + 2400]];
  const windows = { t0: hour, slot_s: 300,
    hour_masks: [(1 << 0) | (1 << 2) | (1 << 3) | (1 << 7) | (1 << 10), ...Array(23).fill(0)],
    locations_missing: false };
  await page.evaluate(`(() => {
    S.status.health.source = "x10a";
    S.status.hp.connected = true;
    S.status.modbus = { ...S.status.modbus, enabled: true, connected: true,
      host: "flow.fixture.invalid", profile: "homehub", profile_basis: "affirmative" };
    S._values = [...S._values.filter(row => !/flow sensor|^water pressure$|water pump signal/i.test(row.label)),
      { label: "Flow sensor", value: "14.2", unit: "L/min", reg: 0x62, concept: "flow" },
      { label: "Water pressure", value: "1.4", unit: "bar", reg: 0x60 },
      { label: "Water pump signal (0:max-100:stop)", value: "4", unit: "", reg: 0x60 }];
    S._modbus = [{ off: 49, label: "Flow rate", value: 14.6, unit: "L/min", concept: "flow" }];
    S.status.history.rows = [...S.status.history.rows.filter(row => row.id !== "flow"),
      { id: "flow", label: "Flow sensor" }];
    S.status.history.modbus_rows = [{ id: "flow", label: "Flow rate" }];
    syncHistSources();
    S.histHidden.delete("flow");
    S.histPin.delete("flow");
    S.descOpen.clear();
    S.status.ntp = { ...S.status.ntp, synced: true, time: new Date(${hour + 3600} * 1000).toISOString() };
    const ring = { at: Date.now(), receivedAt: Date.now(), receivedDeviceTime: ${hour + 3600},
      gen: 1, dt: 300, unit: "L/min", t0: ${chartStart}, held: [] };
    S.hist.set("flow", { ...ring, v: [142, null, 150, 145, 120, 151, 153, 146] });
    S.hist.set(histCacheKey("flow", "modbus"), { ...ring, v: [146, 148, 154, null, 123, 153, 154, 149] });
    renderApp();
    return true;
  })()`);
  // Verify the Flow schematic inspector stays free of diagnosis overlays/briefs.
  await page.waitFor(`document.getElementById("inspect").getAnimations({subtree: true})
    .every(animation => animation.playState !== "running")`);
  await clickElement(page, '#schem [data-insp="flow"]');
  await page.waitFor(`S.insp === "flow" && document.querySelector("#inspHist [data-hist=flow]") &&
    document.getElementById("inspect").getAnimations({subtree: true})
      .every(animation => animation.playState !== "running")`);
  assert.deepEqual(await page.evaluate(`(() => {
    const rows = document.getElementById("inspRows");
    return {
      flowBands: document.querySelectorAll("#inspHist .vhist-flow-band").length,
      diagBoxes: Boolean(document.getElementById("inspFlowDiagnosis") || document.getElementById("inspPressure")),
      visibleRows: /Modbus/i.test(rows.textContent) && !rows.innerText.includes(t("check.pressure")) &&
        !/water pressure|water pump signal/i.test(rows.innerText),
      disclosure: Boolean(document.querySelector("#inspCard details")),
    };
  })()`), { flowBands: 0, diagBoxes: false, visibleRows: true, disclosure: false },
  `${context}: flow schematic inspector shows clean readings without diagnosis bands or boxes`);
  await clickElement(page, "#inspClose");
  await page.waitFor(`!S.insp && !S.clickHold &&
    document.getElementById("inspect").getAnimations({subtree: true})
      .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);

  const flowBtn = "#valueGroups [data-desc='model:health_flow']";
  const flowItem = "#valueGroups .vitem:has(> [data-desc='model:health_flow'])";
  const flowHost = `${flowItem} [data-chart]`;
  const flowBrief = `${flowItem} .checkup-diagnosis-brief`;
  await activateDashboardCardForSelector(page, "[data-desc='model:health_flow']");
  await clickDisclosure(page, flowBtn);
  await page.waitFor(`S.descOpen.has("model:health_flow") && Boolean(document.querySelector(${JSON.stringify(flowHost + " [data-hist=flow]")}))`);
  const diagnosisText = () => page.evaluate(`document.querySelector(${JSON.stringify(flowItem + " .vdesc-body")}).innerText`);
  const bandCount = () => page.evaluate(`document.querySelectorAll(${JSON.stringify(flowHost + " .vhist-flow-band")}).length`);
  const statusCopy = (key) => page.evaluate(`t(${JSON.stringify(key)})`);
  assert.deepEqual(await page.evaluate(`(() => {
    const body = document.querySelector(${JSON.stringify(flowItem + " .vdesc-body")});
    const chart = document.querySelector(${JSON.stringify(flowHost)});
    const brief = document.querySelector(${JSON.stringify(flowBrief)});
    const before = (a, b) => a.nextElementSibling === b &&
      a.getBoundingClientRect().bottom <= b.getBoundingClientRect().top + 1;
    return {
      cardOrder: body.firstElementChild === chart && before(chart, brief),
      simpleCopy: body.innerText.includes(t("check.flow.explain")) && body.innerText.includes(t("check.flow.assessment")),
      hasDisclosure: Boolean(document.querySelector(${JSON.stringify(flowBtn)})),
    };
  })()`), { cardOrder: true, simpleCopy: true, hasDisclosure: true },
  `${context}: flow diagnosis row renders chart first, then brief and assessment inside Diagnosis card`);
  const waiting = await diagnosisText();
  assert.ok(waiting.includes(await statusCopy("check.flow.waiting")) && !waiting.includes(missingDay),
    `${context}: flow collection asks for a qualifying heating period`);
  assert.equal(await bandCount(), 0, `${context}: waiting cannot mark a fabricated lowest reading`);
  await assertLayout(await page.evaluate(layoutAudit), `${context}/waiting`);
  await assertAccessibility(page, `${context}/waiting`, { nativeTree: true });
  await captureNativeEvidence(page, `${context}/waiting`, flowItem, "#valueGroups");

  await page.evaluate(`(() => {
    const report = S.status.health.checks.find(c => c.id === "flow");
    Object.assign(report, {
      verdict: "collecting", min_l_min: 5.9, observed_s: 60,
      hydronic: { confirmed: true, current: true, dated: true, method: 2, samples: 12, reason_code: 0,
        first_evidence_unix_s: ${hour}, last_evidence_unix_s: ${hour + 3600},
        flow_l_min: { min: 11, mean: 12, max: 13 } },
    });
    delete report.minimum_windows;
    S.clickHold = false;
    renderApp();
    return true;
  })()`);
  const undatedMinimum = await diagnosisText();
  assert.ok(undatedMinimum.includes(await page.evaluate("histFmt1(11) + ' l/min'")) &&
    undatedMinimum.includes(await statusCopy("check.flow.runup")) &&
    undatedMinimum.includes(await statusCopy("check.flow.locations_missing")) &&
    !undatedMinimum.includes(await page.evaluate("histFmt1(5.9) + ' l/min'")),
  `${context}: older reports retain the heating minimum and explain the missing recorded times`);
  assert.equal(await page.evaluate(`(() => {
    const result = document.querySelector(${JSON.stringify(flowBrief + " > .checkup-diagnosis-result")});
    return result?.firstElementChild.textContent === t("check.flow.lowest") + " · X10A" &&
      result.querySelector("strong.num")?.textContent === histFmt1(11) + " l/min" &&
      !document.getElementById("inspPressure") && !document.getElementById("inspFlowDiagnosis");
  })()`), true, `${context}: flow retains its labeled minimum in the shared result style`);
  assert.equal(await bandCount(), 0, `${context}: the plot cannot infer locations from an older report or curve samples`);

  await page.evaluate(`S.status.health.checks.find(c => c.id === "flow").minimum_windows =
    ${JSON.stringify(windows)}; renderApp(); true`);
  assert.equal(await bandCount(), intervals.length, `${context}: three recorded heating intervals intersect the chart`);
  assert.ok(!(await diagnosisText()).includes(await statusCopy("check.flow.locations_missing")),
    `${context}: the preserved locations clear the older-report caveat`);
  const rendered = await page.evaluate(`(() => {
    const plot = document.querySelector(${JSON.stringify(flowHost + " [data-hist=flow]")});
    const bands = [...plot.querySelectorAll("svg .vhist-flow-band")];
    const legend = document.querySelector(${JSON.stringify(flowHost + " button[data-flow-min-show]")});
    const style = getComputedStyle(bands[0]);
    const clip = plot.querySelector("clipPath");
    const clippedPaths = [...clip.querySelectorAll("path")];
    const drawnPaths = [...plot.querySelectorAll("svg > .vhist-area:not(.mb)")];
    const filled = (x, y) => clippedPaths.some(p => p.isPointInFill(new DOMPoint(x, y)));
    const colour = document.createElement("canvas").getContext("2d");
    colour.fillStyle = style.fill;
    colour.fillRect(0, 0, 1, 1);
    const [red, green, blue] = colour.getImageData(0, 0, 1, 1).data;
    return { minimum: Number(plot.dataset.flowMinimum), width: HIST_W,
      violet: blue > red && red > green && Number(style.fillOpacity) > 0 && Number(style.fillOpacity) < 1 &&
        getComputedStyle(legend).color === style.fill,
      clipped: bands.every(b => b.parentElement.getAttribute("clip-path") === "url(#" + clip.id + ")") &&
        clippedPaths.length > 0 && clippedPaths.map(p => p.getAttribute("d")).join() ===
          drawnPaths.map(p => p.getAttribute("d")).join() &&
        !filled(HIST_W / 7, HIST_H - 1) && !filled(HIST_W / 2, 1) && filled(HIST_W / 2, HIST_H - 1),
      legend: legend.textContent === t("check.flow.show"),
      legacyLine: !!plot.querySelector(".vhist-flow-min"),
      bands: bands.map(band => ({ from: Number(band.dataset.flowBand), x: Number(band.getAttribute("x")),
        width: Number(band.getAttribute("width")) })) };
  })()`);
  const scale = (time) => (time - chartStart) / chartSpan * rendered.width;
  assert.deepEqual(rendered.bands, intervals.map(([from, to]) => ({
    from, x: Number(Math.max(0, scale(from)).toFixed(3)),
    width: Number((Math.min(rendered.width, scale(to)) - Math.max(0, scale(from))).toFixed(3)),
  })), `${context}: UTC windows are clipped to the plotted range and adjacent ties share one band`);
  assert.deepEqual([rendered.minimum, rendered.violet, rendered.clipped, rendered.legend, rendered.legacyLine],
    [11, true, true, true, false], `${context}: only the area under the X10A curve is tinted violet, with no fill over gaps`);

  const selectedInterval = async ([from, to]) => page.evaluate(`(() => {
    const selected = document.querySelector(${JSON.stringify(flowHost + " .vhist-flow-band.selected")});
    const readout = document.querySelector(${JSON.stringify(flowHost + " .vhist-flow-readout")});
    const legend = document.querySelector(${JSON.stringify(flowHost + " [data-flow-min-show]")});
    const plot = document.querySelector(${JSON.stringify(flowHost + " [data-hist=flow]")});
    const brief = document.querySelector(${JSON.stringify(flowBrief)});
    const format = new Intl.DateTimeFormat(LANG, { dateStyle: "short", timeStyle: "short" });
    const from = new Date(${from} * 1000), to = new Date(${to} * 1000);
    const expectedTime = format.formatRange ? format.formatRange(from, to) : format.format(from) + " – " + format.format(to);
    return Number(selected?.dataset.flowBand) === ${from} && !readout.hidden &&
      legend.getAttribute("aria-expanded") === "true" && legend.getAttribute("aria-controls") === readout.id &&
      plot.getBoundingClientRect().bottom <= readout.getBoundingClientRect().top &&
      readout.getBoundingClientRect().bottom <= brief.getBoundingClientRect().top &&
      readout.querySelector("strong").textContent === expectedTime &&
      readout.querySelector("span").textContent === t("check.flow.readout", histFmt1(11) + " L/min");
  })()`);
  const legend = `${flowHost} [data-flow-min-show]`;
  const legendClosed = () => page.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(legend)});
    return document.querySelector(${JSON.stringify(flowHost + " .vhist-flow-readout")}).hidden &&
      !document.querySelector(${JSON.stringify(flowHost + " .vhist-flow-band.selected")}) &&
      button.getAttribute("aria-expanded") === "false";
  })()`);
  const activateLegend = () => clickElement(page, legend, { touch: context.startsWith("phone/") });
  assert.equal(await legendClosed(), true, `${context}: the legend starts closed`);
  await activateLegend();
  assert.equal(await selectedInterval(intervals[0]), true,
    `${context}: the legend opens a recorded window even inside a curve gap`);
  await activateLegend();
  assert.equal(await legendClosed(), true, `${context}: activating the legend again closes the explanation`);
  assert.equal(await bandCount(), intervals.length, `${context}: closing the legend keeps all minimum shading`);
  const minimumArea = `${flowHost} [data-flow-band="${intervals[1][0]}"]`;
  await clickElement(page, minimumArea, { yFraction: .05 });
  assert.equal(await selectedInterval(intervals[1]), false,
    `${context}: clicking above the filled area leaves the minimum unselected`);
  await page.waitFor("!S.scrub");
  await page.evaluate('S.clickHold = false; S.histPin.delete("flow"); renderApp(); true');
  await clickElement(page, minimumArea, { touch: context.startsWith("phone/"), yFraction: .85 });
  assert.equal(await selectedInterval(intervals[1]), true,
    `${context}: native input explains the full recorded interval and ten-minute heating condition`);
  await captureNativeEvidence(page, `${context}/tapped`, flowItem, "#valueGroups");
  assert.equal(await page.evaluate('S.histPin.has("flow")'), false,
    `${context}: selecting diagnosis evidence leaves the numeric curve unpinned`);
  await page.evaluate(`document.querySelector(${JSON.stringify(legend)}).focus(); true`);
  await page.key("Enter", { code: "Enter", keyCode: 13 });
  assert.equal(await legendClosed(), true,
    `${context}: Enter closes the explanation opened by a chart tap`);
  await page.waitFor("!S.scrub");
  assert.equal(await page.evaluate(`(() => {
    const selector = ${JSON.stringify(legend)};
    const line = ${JSON.stringify(flowHost + " .vhist-line:not(.mb)")};
    const wasFocused = document.activeElement.matches(selector);
    const before = document.querySelector(line).getAttribute("d");
    const trend = S.hist.get("flow");
    const v = [...trend.v];
    v[2] += 10;
    S.hist.set("flow", { ...trend, gen: trend.gen + 1, v });
    S.clickHold = false;
    renderApp();
    return before !== document.querySelector(line).getAttribute("d") &&
      wasFocused && document.activeElement.matches(selector);
  })()`), true, `${context}: rebuilding a closed explanation preserves legend focus`);
  assert.equal(await legendClosed(), true, `${context}: rebuilding the chart keeps the explanation closed`);
  await page.key("Enter", { code: "Enter", keyCode: 13 });
  assert.equal(await selectedInterval(intervals[2]), true,
    `${context}: reopening the explanation moves to the next recorded interval`);
  await page.waitFor("!S.scrub && !S.histBusy.size");
  assert.equal(await page.evaluate(`(() => {
    const selected = document.querySelector(${JSON.stringify(flowHost + " .vhist-flow-band.selected")});
    const legend = document.activeElement;
    S.clickHold = false;
    recoverOpenHistory();
    return !!selected && selected === document.querySelector(${JSON.stringify(flowHost + " .vhist-flow-band.selected")}) &&
      legend === document.querySelector(${JSON.stringify(flowHost + " [data-flow-min-show]")}) && legend === document.activeElement;
  })()`), true, `${context}: unchanged polling preserves the selected band and legend focus`);
  await page.send("Page.bringToFront");
  await page.evaluate(`document.querySelector(${JSON.stringify(flowHost + " [data-hist=flow]")}).focus(); true`);
  await page.key("End", { code: "End", keyCode: 35 });
  assert.deepEqual(await page.evaluate(`(() => {
    const plot = document.querySelector(${JSON.stringify(flowHost + " [data-hist=flow]")});
    const path = Array.from(plot.querySelectorAll(".vhist-line:not(.mb)")).at(-1);
    const marker = plot.querySelector(".vhist-mark.vhist-live[data-source=x10a]");
    const y = Number(path.getAttribute("d").split(" ").at(-1));
    return {
      activePlot: document.activeElement === plot,
      hidden: marker.hidden,
      cur: plot.dataset.cur,
      viewOk: !!scrubView(plot),
      deltaOk: Math.abs(parseFloat(marker.style.top) * HIST_H / 100 - y) < .2,
    };
  })()`), { activePlot: true, hidden: false, cur: "7", viewOk: true, deltaOk: true },
  `${context}: keyboard scrubbing still reads the plotted numeric curve`);
  await page.evaluate(`document.querySelector(${JSON.stringify(flowHost + " [data-hist=flow]")}).blur(); true`);
  await assertLayout(await page.evaluate(layoutAudit), `${context}/measured`);
  await captureNativeEvidence(page, `${context}/measured`, flowItem, "#valueGroups");

  assert.deepEqual(await page.evaluate(`(() => {
    const host = document.querySelector(${JSON.stringify(flowHost)});
    return {
      hasX10a: Boolean(host.querySelector(".vhist-line:not(.mb)")),
      hasModbus: Boolean(host.querySelector(".vhist-line.mb")),
      hasSourceToggle: Boolean(host.querySelector("[data-hist-series='x10a'], [data-hist-series='modbus']")),
    };
  })()`), { hasX10a: true, hasModbus: false, hasSourceToggle: false },
  `${context}: flow diagnosis row plots only the active X10A curve without dual-source series toggles`);

  assert.equal(await page.evaluate(`(() => {
    return document.querySelector(${JSON.stringify(flowItem)}).innerText.includes(t("service.metric.range", "11", "12", "13", "l/min"));
  })()`), false, `${context}: raw aggregate statistics do not appear in the flow diagnosis row`);

  await page.evaluate(`(() => {
    for (const key of ["flow", histCacheKey("flow", "modbus")]) {
      S.hist.set(key, { ...S.hist.get(key), t0: null });
    }
    renderApp();
    return true;
  })()`);
  assert.equal(await bandCount(), 0, `${context}: an undated trend cannot locate a dated diagnostic window`);
  assert.ok((await diagnosisText()).includes(await page.evaluate("histFmt1(11) + ' l/min'")),
    `${context}: the confirmed heating minimum remains visible without a UTC chart axis`);
  await page.evaluate(`(() => {
    for (const key of ["flow", histCacheKey("flow", "modbus")]) {
      S.hist.set(key, { ...S.hist.get(key), t0: ${chartStart} });
    }
    renderApp();
    return true;
  })()`);
  await page.evaluate(`(() => {
    const x10a = S.hist.get("flow");
    const mb = S.hist.get(histCacheKey("flow", "modbus"));
    window.__savedFlowHist = [x10a, mb];
    S.status.diagnostics.enabled = false;
    syncHistSources();
    if (x10a) S.hist.set("flow", { ...x10a, at: Date.now(), receivedAt: Date.now() });
    if (mb) S.hist.set(histCacheKey("flow", "modbus"), { ...mb, at: Date.now(), receivedAt: Date.now() });
    renderApp();
    return true;
  })()`);
  assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(flowBtn)}))`), false,
    `${context}: opting out hides Diagnosis card and flow diagnosis row`);
  await clickElement(page, '#schem [data-insp="flow"]');
  await page.waitFor(`S.insp === "flow" && !S.clickHold && Boolean(document.querySelector("#inspHist [data-hist=flow]")) &&
    document.getElementById("inspect").classList.contains("open") &&
    document.getElementById("inspect").getAnimations({subtree: true})
      .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);
  assert.deepEqual(await page.evaluate(`({
    graph: Boolean(document.querySelector("#inspHist .vhist-line")),
    bands: document.querySelectorAll("#inspHist .vhist-flow-band").length,
    readings: document.getElementById("inspRows").getBoundingClientRect().height > 0,
  })`), { graph: true, bands: 0, readings: true },
  `${context}: opting out hides diagnostic evidence and keeps the ordinary flow inspector readings`);
  await clickElement(page, "#inspClose");
  await page.waitFor(`!S.insp && !S.clickHold &&
    document.getElementById("inspect").getAnimations({subtree: true})
      .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);
  await page.evaluate(`(() => {
    const [x10a, mb] = window.__savedFlowHist || [];
    delete window.__savedFlowHist;
    S.status.diagnostics.enabled = true;
    syncHistSources();
    if (x10a) S.hist.set("flow", { ...x10a, at: Date.now(), receivedAt: Date.now() });
    if (mb) S.hist.set(histCacheKey("flow", "modbus"), { ...mb, at: Date.now(), receivedAt: Date.now() });
    S.dashboardCard = "diagnosis";
    S.descOpen.add("model:health_flow");
    renderApp();
    return true;
  })()`);
  assert.equal(await bandCount(), intervals.length, `${context}: opting in restores the dated heating bands`);
  await page.evaluate(`(() => {
    const report = S.status.health.checks.find(c => c.id === "flow");
    report.water_agreement = {
      method: 2, settling_s: 600, stable_window_s: 300, max_drift_k: 0.5,
      min_flow_l_min: 5, max_gap_s: 15, reason_code: 0, reason: "qualified",
      settling_remaining_s: null, current_limitations_mask: 2, population_limitations_mask: 3,
      r1_r4: { supported: true, qualified_s: 35, windows: 1, samples: 4,
        delta_k: { min: -0.3, mean: -0.25, max: -0.1 } },
      r2_r1: { supported: true, qualified_s: 15, windows: 2, samples: 3,
        delta_k: { min: 0.2, mean: 0.3, max: 0.4 } },
    };
    renderApp();
    return true;
  })()`);
  const agreementCheck = await page.evaluate(`(() => {
    const brief = document.querySelector(${JSON.stringify(flowBrief)});
    const item = document.querySelector(${JSON.stringify(flowItem)});
    const labels = t("check.hydronic.agree_labels").split("|");
    const limits = t("check.hydronic.agree_limits").split("|");
    const meta = t("check.hydronic.agree_meta").split("|");
    const text = brief.innerText;
    return {
      r1r4: text.includes(labels[0]),
      r2r1: text.includes(labels[1]),
      status: text.includes(labels[2]) && text.includes(t("check.status.ok")) && text.includes(limits[1]),
      limits: text.includes(labels[3]) && text.includes(limits[0]),
      caveat: text.includes(meta[2]),
      briefOverflow: brief.scrollWidth <= brief.clientWidth + 1,
      cardOverflow: item.scrollWidth <= item.clientWidth + 1,
    };
  })()`);
  assert.deepEqual(agreementCheck, {
    r1r4: true, r2r1: true, status: true, limits: true, caveat: true,
    briefOverflow: true, cardOverflow: true,
  }, `${context}: localized water-temperature agreement renders without overflow`);
  assertLayout(await page.evaluate(layoutAudit), `${context}/agreement`);
  await assertAccessibility(page, `${context}/agreement`, { nativeTree: true });
  await page.evaluate(`(() => {
    S.status.health.source = "modbus";
    S.status.health.checks.find(c => c.id === "flow").min_l_min = 7.3;
    renderApp();
  })()`);
  assert.equal(await bandCount(), 0, `${context}: a legacy Modbus report cannot use X10A diagnosis bands`);
  assert.ok((await page.evaluate(`document.querySelector(${JSON.stringify(flowBrief)}).innerText.trim()`)).includes(await statusCopy("check.flow.unavailable")),
    `${context}: legacy Modbus reports have neutral unavailable copy`);
  const setHeatingMinimum = async (source, reason = "observed") => {
    await page.waitFor("!S.scrub");
    return page.evaluate(`(() => {
      S.clickHold = false;
      S.status.health.checks.find(c => c.id === "flow").heating_minimum =
        ${JSON.stringify({ source, reason, min_l_min: reason === "observed" ? 11 : null,
          minimum_windows: reason === "observed" ? windows : null })};
      renderApp();
      return true;
    })()`);
  };
  await setHeatingMinimum("x10a");
  assert.equal(await bandCount(), intervals.length, `${context}: X10A remains eligible in Modbus diagnosis mode`);
  const lastMinimumArea = `${flowHost} [data-flow-band="${intervals[2][0]}"]`;
  await clickElement(page, lastMinimumArea, { touch: context.startsWith("phone/"), yFraction: .85 });
  assert.equal(await selectedInterval(intervals[2]), true, `${context}: the X10A time can be selected before a switch`);
  await setHeatingMinimum("modbus");
  assert.equal(await selectedInterval(intervals[2]), false,
    `${context}: an identical minimum and time from Modbus cannot inherit the X10A selection`);
  assert.equal(await page.evaluate(`(() => {
    const plot = document.querySelector(${JSON.stringify(flowHost + " [data-hist=flow]")});
    const clip = [...plot.querySelectorAll("#flowObservationClip path")];
    const areas = [...plot.querySelectorAll("svg > .vhist-area.mb")];
    const x10aLines = plot.querySelectorAll("svg > .vhist-line:not(.mb)").length;
    return plot.dataset.flowMinSource === "modbus" && x10aLines === 0 && clip.length > 0 &&
      clip.map(p => p.getAttribute("d")).join() === areas.map(p => p.getAttribute("d")).join() &&
      !clip.some(p => p.isPointInFill(new DOMPoint(3 * HIST_W / 7, HIST_H - 1)));
  })()`), true, `${context}: Modbus flow plots only the Modbus curve and clips the violet area to it`);
  assert.ok((await diagnosisText()).includes(" · Modbus"), `${context}: the fallback minimum names Modbus`);
  await clickElement(page, lastMinimumArea, { touch: context.startsWith("phone/"), yFraction: .85 });
  assert.equal(await selectedInterval(intervals[2]), true,
    `${context}: tapping the Modbus area shows its recorded time between the chart and explanation`);
  await assertLayout(await page.evaluate(layoutAudit), `${context}/modbus-minimum`);
  await captureNativeEvidence(page, `${context}/modbus-minimum`, flowItem, "#valueGroups");
  await page.waitFor("!S.scrub");
  await page.evaluate(`(() => {
    const windows = S.status.health.checks.find(c => c.id === "flow").heating_minimum.minimum_windows;
    windows.hour_masks = [1, ...Array(23).fill(0)];
    S.clickHold = false;
    renderApp();
  })()`);
  assert.equal(await bandCount(), 1, `${context}: the Modbus fixture has a single minimum window`);
  await activateLegend();
  assert.equal(await selectedInterval(intervals[0]), true, `${context}: the lone Modbus window opens`);
  await activateLegend();
  assert.equal(await legendClosed(), true, `${context}: a second tap closes the lone Modbus window`);
  await page.waitFor("!S.scrub");
  await page.evaluate("S.clickHold = false; S._modbus[0].flow_scale_unverified = true; renderApp(); true");
  assert.equal(await bandCount(), 0, `${context}: an unverified Modbus curve cannot be shaded`);
  await setHeatingMinimum("modbus", "unsupported");
  assert.ok((await page.evaluate(`document.querySelector(${JSON.stringify(flowBrief)}).innerText.trim()`)).includes(await statusCopy("check.flow.unavailable")),
    `${context}: an unsupported Modbus report cannot reuse the old minimum`);
  await page.evaluate("S.status.health.persist = 'unknown'; renderApp(); true");
  assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(flowBtn)}))`), false,
    `${context}: an unreadable snapshot cannot display a flow diagnosis row`);
  assert.equal(await bandCount(), 0, `${context}: an unreadable snapshot cannot leave old minimum bands`);
}

async function assertPlantDiagnosis(page, context) {
  // Exercise the shipped renderer with independently scoped observations, including a real zero,
  // an absent heater channel and stale-source evidence. These fixtures do not certify a plant.
  await page.evaluate(`(() => {
    window.__browserDiagnosisOriginal = {
      status: S.status, open: new Set(S.descOpen), card: S.dashboardCard,
      values: S._values, modbus: S._modbus, insp: S.insp,
      hist: new Map(S.hist), histPin: new Map(S.histPin),
      histHidden: new Map(S.histHidden), histEpoch: S.histEpoch,
      histIdentity: S.histIdentity, histUptime: S.histUptime, flowMinSelection: S.flowMinSelection,
      dhwCoolSelection: S.dhwCoolSelection,
    };
    S.status = structuredClone(S.status);
    S.status.hp = { ...S.status.hp, connected: true };
    S.status.modbus = { ...S.status.modbus, enabled: true, connected: true };
    S._values = S._values.filter(row => !/^water pressure$|flow (sensor|rate)/i.test(row.label) &&
      row.concept !== "flow" && row.label !== "Defrost Operation");
    S._values.push({ label: "Water Pressure", value: "1.5", unit: "bar", reg: 0x62, off: 11, conv: 105,
      group: "Water circuit", concept: "water_pressure" },
    { label: "Flow Rate (l/min)", value: "16.1", unit: "L/min", reg: 0x61, group: "Water circuit", concept: "flow" },
    { label: "Defrost Operation", value: "0", binary: true, concept: "defrost_state", group: "Operation" });
    S._modbus = [...(S._modbus || []).filter(row => row.concept !== "flow" && row.concept !== "water_pressure"),
      { label: "Volume flow", value: "19.8", unit: "L/min", concept: "flow", off: 49 }];
    S.insp = null;
    const heaterCategories = ["emergency", "error", "defrost_recovery", "dhw_route", "silent",
      "cold_outdoor", "mild_outdoor", "compressor_off", "quiet_mild_heating"];
    const heaterChannel = supported => ({ supported,
      on_s: supported ? 30 : null, union_s: supported ? 0 : null,
      overlap_s: supported ? 0 : null, unknown_context_s: supported ? 30 : null,
      unclassified_s: supported ? 30 : null, readable_s: supported ? 7200 : null,
      saturated: false, quiet_mild_notice: false,
      categories: Object.fromEntries(heaterCategories.map(id => [id, {
        supported: supported ? true : null,
        positive_s: null, evaluable_on_s: null, positive_samples: null }])) });
    const heaterContext = { confirmed: true, dated: true, coverage_partial: true,
      restore_pending: false, persistence_pending: true, archive_incomplete: false,
      clock_uncertain: false, storage_loss: false, dropped: 0,
      buh: heaterChannel(true), bsh: heaterChannel(false) };
    heaterContext.buh.categories.emergency = { supported: true,
      positive_s: 0, evaluable_on_s: 0, positive_samples: 1 };
    S.status.history = {
      ...(S.status.history || {}),
      rows: [
        ...((S.status.history?.rows || []).filter(row => !["water_pressure", "defrost_state"].includes(row.id))),
        { id: "water_pressure", label: "Water Pressure" },
        { id: "defrost_state", label: "Defrost Operation" },
      ],
    };
    S.status.refrigerant_service = {
      kind: 'observation', mode: 'heating', state: 'limited', continuous_s: 15,
      samples: 4, source_generation: 71, blocker: null,
      special_phases_known: true, limitations: ['pressure_sides_incomplete'],
      metrics: { compressor_rps: { min: 20, mean: 27.5, max: 40 },
        discharge_c: { min: 46.5, mean: 60.5, max: 81.4 },
        eev_command_pls: { min: 200, mean: 230.5, max: 250 },
        high_pressure_bar: { min: 7.3, mean: 14.6, max: 21.9 },
        low_pressure_bar: { min: 3.2, mean: 4.1, max: 5 },
        sat_to_water_gap_k: { min: -3.5, mean: -1.2, max: 1.5 },
        sat_minus_liquid_k: { min: -2, mean: 0.5, max: 3 },
        suction_minus_low_sat_k: { min: 2.1, mean: 4.5, max: 6.8 },
        discharge_minus_high_sat_k: { min: 15, mean: 21.4, max: 28.1 } },
      metric_meta: {
        compressor_rps: { samples: 4, source: { kind: 'x10a', reg: 48, offset: 0, conv: 152 } },
        discharge_c: { samples: 4, source: { kind: 'x10a', reg: 32, offset: 4, conv: 105 } },
        eev_command_pls: { samples: 4, source: { kind: 'x10a', reg: 48, offset: 3, conv: 151 } },
        high_pressure_bar: { samples: 2, source: { kind: 'x10a', reg: 98, offset: 15, conv: 105 } },
        low_pressure_bar: { samples: 4, source: { kind: 'x10a', reg: 32, offset: 14, conv: 105 } },
        sat_to_water_gap_k: { samples: 4, source: { kind: 'x10a_pair', a: { reg: 98, offset: 15, conv: 405 }, b: { reg: 97, offset: 2, conv: 105 } } },
        sat_minus_liquid_k: { samples: 3, source: { kind: 'x10a_pair', a: { reg: 98, offset: 15, conv: 405 }, b: { reg: 97, offset: 6, conv: 105 } } },
        suction_minus_low_sat_k: { samples: 4, source: { kind: 'x10a_pair', a: { reg: 32, offset: 6, conv: 105 }, b: { reg: 32, offset: 14, conv: 405 } } },
        discharge_minus_high_sat_k: { samples: 4, source: { kind: 'x10a_pair', a: { reg: 32, offset: 4, conv: 105 }, b: { reg: 98, offset: 15, conv: 405 } } }
      }
    };
    S.status.health = {
      status: "warn", source: "x10a", full_span: true, span_s: 86400, source_fresh: true, source_age_s: 1,
      available: 8, assessable: 2, evaluated: 2,
      checks: [
        { id: "fault", verdict: "info", evidence: "manufacturer", active: 0 },
        { id: "dhw_loss", verdict: "info", evidence: "heuristic", max_k_h: 1,
          windows: 4, high_windows: 1, high_with_pump: 1, high_pump_off: 0,
          quiet_high_windows: 1, draw_windows: 1, pump_windows: 2,
          observed_s: 14285, required_s: 3600, circulation_known_s: 14285,
          circulation_on_s: 3600, aborts: 3, abort_reasons: ["charge", "blind"],
          best_aborted_s: 2400 },
        { id: "cycling", verdict: "ok", evidence: "observation", reason: "class_population_incomplete",
          starts: 17, mean_run_s: null, space_runs: 12, space_mean_run_s: 960,
          dhw_runs: 2, dhw_mean_run_s: 900, censored_runs: 3,
          observed_s: 77760, required_s: 77760, classified_runtime_s: 5400, censored_runtime_s: 600,
          hours_epoch: 1,
          hours: [
            { bucket: 0, starts: 2, run_s: 1800, observed_s: 3600, space_s: 0, dhw_s: 0 },
            { bucket: 1, starts: 1, run_s: 900, observed_s: 1800, elapsed_s: 1800,
              space_s: 900, dhw_s: 0 }
          ],
          stop_context: {
            confirmed: true, readable_s: 3600, observed_hours: 2, dated: false,
            coverage_partial: true, restore_pending: true, persistence_pending: true,
            pending: true, dropped: 1, witnessed_stops_recent_heating: 4,
            unclassified_stops: 1, unknown_stops: 2, partial_stops: 3, censored_stops: 1,
            target_changed: 2, time_overflow: 0, saturated: false,
            categories: {
              low_rps_above_main_target: { supported: true, positive: 3, evaluable: 4, complete: 2 },
              request_withdrawal: { supported: true, positive: 3, evaluable: 4, complete: 2 },
              defrost: { supported: false, positive: null, evaluable: null, complete: null },
              dhw_transition: { supported: true, positive: 0, evaluable: 0, complete: 0 },
              route_mode_transition: { supported: true, positive: 1, evaluable: 4, complete: 4 }
            }
          } },
        { id: "defrost", verdict: "ok", evidence: "observation",
          reason: "defrost_events_insufficient", count: 1, paired_count: 1,
          share_pct: null, defrost_s: 30, run_s: 7200,
          outdoor_source: "x10a", outdoor_min_c: 2, outdoor_mean_c: 3, outdoor_samples: 10,
          last_observed_start: { unix_s: null, route: "dhw_route", outdoor_c: 0 } },
        { id: "pressure", verdict: "warn", evidence: "heuristic", min_bar: 0.4,
          current_bar: 1.5, min_unix_s: 1791869910, confirmed_low: true,
          confirmed_critical: true, observed_s: 77760, required_s: 77760 },
        { id: "flow", verdict: "ok", evidence: "observation", min_l_min: 10.7,
          observed_s: 60, required_s: 0 },
        { id: "heater", verdict: "ok", evidence: "observation", buh_s: 43200,
          bsh_s: 64800, buh_observed_s: 72000, bsh_observed_s: 72000,
          observed_s: 72000, required_s: 0, context: heaterContext },
        { id: "retries", verdict: "info", evidence: "experimental", seen: 1,
          counters: ["high_pressure"], observed_s: 7200, required_s: 0 }
      ]
    };
    S.status.diagnostics = { ...(S.status.diagnostics || {}), enabled: true, effective_source: "x10a" };
    S.status.uptime_s = 86400;
    S.status.ntp = { ...S.status.ntp, synced: true, time: new Date(1791870900 * 1000).toISOString() };
    syncHistSources();
    S.hist.set("water_pressure", {
      at: Date.now(), receivedAt: Date.now(), gen: 1, dt: 300, unit: "bar", b0: 280,
      t0: 1791868800, held: [], v: [15, 15, 12, 9, 4, 8, 3, 15],
    });
    S.hist.set("defrost_state", {
      at: Date.now(), receivedAt: Date.now(), gen: 1, dt: 300, unit: "", b0: 280,
      t0: 1791868800, held: [], v: [0, 10, 0, null, 0, 10, 0, 0],
    });
    S.insp = null;
    S.descOpen.clear();
    renderApp();
    return true;
  })()`);
  try {
    assert.equal(await page.evaluate(`!document.getElementById('cardBrowser').hidden &&
      !!document.querySelector('#valueGroups [data-dashboard-card="group:Operation"] .vrow-val')`), true,
    `${context}: live value cards render below the schematic with X10A defrost outdoor samples`);
    const selector = "[data-desc^='model:health_']";
    const defrostBtn = "#valueGroups [data-desc='model:health_defrost']";
    const defrostItem = "#valueGroups .vitem:has(> [data-desc='model:health_defrost'])";
    const defrostHint = "button[data-defrost-inspect]";
    const defrostPlot = `${defrostItem} [data-hist='defrost_state']`;
    const defrostWait = () => page.waitFor(`S.descOpen.has('model:health_defrost') &&
      Boolean(document.querySelector(${JSON.stringify(defrostPlot)}))`);
    const hasElement = selector => page.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
    const expectDefrostPill = async (state) => {
      const actual = await page.evaluate(`(() => {
        const pill = document.getElementById('gDefrostState');
        const label = pill.querySelector('[data-i18n="schem.defrost_pill"]');
        const shape = pill.querySelector('rect.sc-pill');
        const frame = shape.getBoundingClientRect();
        const text = label.getBoundingClientRect();
        const center = frame.left + frame.width / 2;
        const labelCenter = text.left + text.width / 2;
        return {
          plainLabel: label.textContent.trim() === t('schem.defrost_pill') && !/[❄❅❆⚠]/.test(pill.textContent),
          noWarningEl: !pill.querySelector('.sc-defrost-warning'),
          activeClass: pill.classList.contains('sc-defrost-alert'),
          accessibleNotice: pill.getAttribute('aria-label').includes(t('check.defrost.notice')),
          centered: Math.abs(labelCenter - center) <= 1,
          fit: text.left >= frame.left - 0.5 && text.right <= frame.right + 0.5,
        };
      })()`);
      assert.deepEqual(actual, { plainLabel: true, noWarningEl: true, activeClass: false,
        accessibleNotice: false, centered: true, fit: true },
      `${context}/${state}: the defrost schematic pill stays clean and centered`);
    };
    const defrostRows = () => page.evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(defrostItem + " .checkup-defrost-row")}), row => ({
      cells: Array.from(row.children, cell => [cell.tagName, cell.childElementCount, cell.innerText]),
    }))`);
    const expectDefrostRows = async (count, share) => {
      const labels = await page.evaluate(`[t('check.defrost.starts_label'), t('check.defrost.share')]`);
      assert.deepEqual(await defrostRows(), labels.map((label, i) => ({
        cells: [["SPAN", 0, label], ["SPAN", 0, [count, share][i]]],
      })), `${context}: the defrost disclosure shows the two standard defrost measurement rows`);
    };
    assert.equal(await page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`), 8,
      `${context}: render all 8 diagnosis disclosures under Diagnosis`);
    assert.equal(await page.evaluate(`Boolean(
      document.querySelector("[data-desc='model:health_pressure']") &&
      document.querySelector("[data-desc='model:health_flow']") &&
      document.querySelector("[data-desc='model:health_dhw_loss']") &&
      document.querySelector("[data-desc='model:health_heater']") &&
      document.querySelector("[data-desc='model:health_defrost']"))`), true,
      `${context}: pressure, flow, DHW tank cooling, heater, and defrost diagnoses live in the Diagnosis card`);
    assert.equal(await hasElement(defrostHint), false, `${context}: no defrost inspector jump button`);
    await expectDefrostPill("observation");
    await activateDashboardCardForSelector(page, "[data-desc='model:health_fault']");
    await assertDiagnosisSummaryRows(page, `${context}/compact-summary`);
    await captureNativeEvidence(page, `${context}/overview`,
      "[data-desc='model:health_fault']", ".card");
    await page.evaluate(`(() => {
      window.__browserDiagnosisSummaryOriginal = S.status.health.checks;
      S.status.health.checks = structuredClone(S.status.health.checks);
      S.status.health.checks[0].active = null;
      Object.assign(S.status.health.checks[4], { verdict: "warn", min_bar: 0.4, confirmed_critical: true });
      Object.assign(S.status.health.checks[6], { buh_s: 59, bsh_s: null, bsh_observed_s: 0 });
      Object.assign(S.status.health.checks[7], { verdict: "ok", seen: 0, counters: [] });
      renderApp();
      return true;
    })()`);
    try {
      await assertDiagnosisSummaryRows(page, `${context}/compact-unconfirmed`);
    } finally {
      await page.evaluate(`S.status.health.checks = window.__browserDiagnosisSummaryOriginal;
        delete window.__browserDiagnosisSummaryOriginal; renderApp(); true`);
    }
    const selectors = await page.evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}),
      el => '[data-desc="' + el.dataset.desc + '"]')`);
    selectors.push("[data-desc='service:refrigerant']");
    for (const row of selectors) await clickDisclosure(page, row);
    // The real pointer lifecycle protects the accordion for 600ms after release. Polling is
    // stopped in this fixture, so wait for that protection before explicitly repainting new data.
    await page.waitFor("S.clickHold === false");
    await page.frame();
    assertLayout(await page.evaluate(layoutAudit), `${context}/expanded`);
    await assertAccessibility(page, `${context}/expanded`, { nativeTree: true });
    const blocks = await page.evaluate(`Array.from(document.querySelectorAll(
      "[data-desc^='model:health_'], [data-desc='service:refrigerant']"), row => {
      const body = row.closest('.vitem').querySelector('.vdesc-body');
      return { id: row.dataset.desc, count: body.children.length,
        firstValue: body.children[0]?.firstElementChild?.className,
        normal: body.children[2]?.querySelector('.vdesc-n')?.innerText,
        lastNormal: body.lastElementChild?.querySelector('.vdesc-n')?.innerText,
        text: Array.from(body.children, block => block.innerText) };
    })`);
    assert.equal(blocks.length, 9, `${context}: include all 8 health rows plus the independent refrigerant observation`);
    const normalLabel = await page.evaluate("t('normal.label')");
    for (const block of blocks) {
      if (block.id === "model:health_cycling") continue;
      if (block.id === "model:health_fault") {
        assert.ok(block.text.every(text => text.trim()), `${context}/${block.id}: no empty block`);
        assert.ok(!block.text.some(text => text.includes(normalLabel)),
          `${context}/${block.id}: unit fault must not render a generic Normal block`);
        continue;
      }
      if (block.id === "model:health_retries") {
        assert.ok(block.text.every(text => text.trim()), `${context}/${block.id}: no empty block`);
        assert.ok(!block.text.some(text => text.includes(normalLabel)),
          `${context}/${block.id}: retries must not render a generic Normal block`);
        const retriesState = await page.evaluate(`(() => {
          const panel = document.querySelector("[data-desc='model:health_retries']")?.closest('.vitem')
            ?.querySelector('.checkup-retries-panel');
          const chips = [...(panel?.querySelectorAll('[data-retry-counter]') || [])];
          const seen = chips.filter(el => el.classList.contains('is-seen')).map(el => el.dataset.retryCounter);
          return { hasPanel: !!panel, chipCount: chips.length, seen };
        })()`);
        assert.equal(retriesState.hasPanel, true, `${context}/${block.id}: dedicated retries panel renders`);
        assert.equal(retriesState.chipCount, 5, `${context}/${block.id}: all 5 protection chips render`);
        assert.deepEqual(retriesState.seen, ["high_pressure"], `${context}/${block.id}: increased counter chip marked`);
        continue;
      }
      if (block.id === "service:refrigerant") {
        assert.equal(block.count, 1, `${context}/${block.id}: wrapped inside .ref-wrap`);
        assert.ok(!block.text.some(text => text.includes(normalLabel)),
          `${context}/${block.id}: refrigerant observation must not render a generic Normal block`);
        const refState = await page.evaluate(`(() => {
          const item = document.querySelector("[data-desc='service:refrigerant']")?.closest('.vitem');
          const wrap = item?.querySelector('.vdesc-body > .ref-wrap');
          const rowVal = item?.querySelector('.vrow-val')?.innerText?.trim() || "";
          const flowBoxes = [...(wrap?.querySelectorAll('.ref-flow .ref-flow-box') || [])];
          const stages = [...(wrap?.querySelectorAll('.ref-stages > .ref-stage') || [])];
          const stageBadges = [...(wrap?.querySelectorAll('.ref-stages .ref-badge') || [])].map(el => el.innerText.trim());
          const diffBadges = [...(wrap?.querySelectorAll('.ref-diffs .ref-badge') || [])].map(el => el.innerText.trim());
          const details = wrap?.querySelector('details[data-ref-disclosure="limits"]');
          return {
            hasWrap: !!wrap,
            rowVal,
            expectedRowVal: t('service.short.limited', checkupDuration(15)),
            hasHead: !!wrap?.querySelector('.ref-head .ref-dot'),
            hasFlow: wrap?.querySelector('.ref-flow')?.getAttribute('aria-hidden') === 'true',
            flowBoxCount: flowBoxes.length,
            stageCount: stages.length,
            hasPair: !!wrap?.querySelector('.ref-stage .ref-pair'),
            eevNote: wrap?.querySelector('.ref-metric-note')?.innerText?.includes(t('service.eev.note')) === true,
            lowDim: stages[3]?.classList.contains('dim') === true,
            stageBadges,
            diffBadges,
            hasBanner: !!wrap?.querySelector('.ref-banner'),
            hasFoot: wrap?.querySelector('.wf-foot')?.innerText?.includes(t('service.common')) === true,
            hasDetails: !!details,
            detailsOpen: details?.open === true,
          };
        })()`);
        assert.equal(refState.hasWrap, true, `${context}/${block.id}: .ref-wrap rendered`);
        assert.equal(refState.rowVal, refState.expectedRowVal, `${context}/${block.id}: collapsed summary shows limited duration`);
        assert.equal(refState.hasHead, true, `${context}/${block.id}: neutral run header rendered`);
        assert.equal(refState.hasFlow, true, `${context}/${block.id}: aria-hidden SVG flow rendered`);
        assert.equal(refState.flowBoxCount, 4, `${context}/${block.id}: 4 flow boxes rendered`);
        assert.equal(refState.stageCount, 4, `${context}/${block.id}: 4 stage cards rendered`);
        assert.equal(refState.hasPair, true, `${context}/${block.id}: stage 2 pairs discharge + high pressure`);
        assert.equal(refState.eevNote, true, `${context}/${block.id}: stage 3 shows command-only note`);
        assert.equal(refState.lowDim, false, `${context}/${block.id}: populated low pressure is not dimmed`);
        assert.deepEqual(refState.stageBadges, [await page.evaluate("t('service.metric.samples', 2)")],
          `${context}/${block.id}: inline stage sample badge appears only for mismatching count`);
        assert.deepEqual(refState.diffBadges, [
          await page.evaluate("t('service.metric.samples', 3)"),
        ], `${context}/${block.id}: diff badges show mismatching derived inputs only`);
        assert.equal(refState.hasBanner, true, `${context}/${block.id}: neutral context banner rendered`);
        assert.equal(refState.hasFoot, true, `${context}/${block.id}: concise scope footer rendered`);
        assert.equal(refState.hasDetails, true, `${context}/${block.id}: limits disclosure rendered`);
        assert.equal(refState.detailsOpen, false, `${context}/${block.id}: limits disclosure starts collapsed`);
        continue;
      }
      if (block.id === "model:health_pressure") {
        assert.ok(block.text.every(text => text.trim()), `${context}/${block.id}: no empty block`);
        continue;
      }
      if (["model:health_dhw_loss", "model:health_defrost", "model:health_flow", "model:health_heater"].includes(block.id)) {
        assert.ok(block.text.every(text => text.trim()), `${context}/${block.id}: no empty block`);
        assert.equal(block.lastNormal, normalLabel, `${context}/${block.id}: Normal last`);
        continue;
      }
      assert.equal(block.count, 3, `${context}/${block.id}: exactly three blocks`);
      assert.equal(block.firstValue, 'vdesc-n', `${context}/${block.id}: value first`);
      assert.equal(block.normal, normalLabel, `${context}/${block.id}: Normal last`);
      assert.ok(block.text.every(text => text.trim()), `${context}/${block.id}: no empty block`);
    }
    const refrigerantText = () => page.evaluate(`document.querySelector("[data-desc='service:refrigerant']")
      .closest('.vitem').innerText`);
    assert.ok(!(await refrigerantText()).includes(await page.evaluate("t('service.metric.meta_limit')")),
      `${context}: meta_limit stays tucked inside closed limits disclosure`);
    assert.doesNotMatch(await refrigerantText(), /0x62|0x20|source_generation|"conv"/,
      `${context}: raw source coordinates stay outside the owner-facing explanation`);
    await clickElement(page, "[data-desc='service:refrigerant'] ~ .vdesc [data-ref-disclosure='limits'] > summary");
    await page.waitFor("S.descOpen.has('ref:limits') && document.querySelector('[data-ref-disclosure=\"limits\"]')?.open === true && S.clickHold === false");
    await page.evaluate("renderApp(); true");
    await page.frame();
    assert.equal(await page.evaluate("document.querySelector('[data-ref-disclosure=\"limits\"]')?.open === true"), true,
      `${context}: limits disclosure stays open across renderApp()`);
    for (const [key, args] of [["samples", [2]], ["samples", [4]], ["meta_limit", []]]) {
      const expected = await page.evaluate(`t(${JSON.stringify("service.metric." + key)},
        ...${JSON.stringify(args)})`);
      assert.ok((await refrigerantText()).includes(expected),
        `${context}: actual expanded service retains localized metadata ${key}/${args.join()}`);
    }
    assert.doesNotMatch(await refrigerantText(), /0x62|0x20|source_generation|"conv"/,
      `${context}: raw source coordinates stay outside the owner-facing explanation`);
    assert.equal(await page.evaluate(`(document.querySelector("[data-desc='service:refrigerant']")?.closest('.vitem')?.querySelector('.ref-stages')?.innerText || '').includes(t('service.metric.input_none'))`), false,
      `${context}: populated selected stage metrics do not add a generic source sentence`);
    await clickElement(page, "[data-desc='service:refrigerant'] ~ .vdesc [data-ref-disclosure='limits'] > summary");
    await page.waitFor("!S.descOpen.has('ref:limits') && document.querySelector('[data-ref-disclosure=\"limits\"]')?.open === false && S.clickHold === false");
    const heaterItem = "#valueGroups .vitem:has(> [data-desc='model:health_heater'])";
    const heaterBriefState = (index) => page.evaluate(`(() => {
      const item = document.querySelector(${JSON.stringify(heaterItem)});
      const blocks = item ? [...item.querySelectorAll(".checkup-heater-block")] : [];
      const block = blocks[${index}];
      const result = block?.querySelector(".checkup-diagnosis-result");
      return {
        exists: Boolean(block),
        count: blocks.length,
        title: block?.querySelector(".checkup-heater-title")?.textContent || "",
        label: result?.firstElementChild?.textContent || "",
        value: result?.querySelector("strong.num")?.textContent || "",
        text: block?.innerText || "",
      };
    })()`);
    await page.evaluate("window.__heaterOrigHealth = structuredClone(S.status.health); window.__heaterOrigDiag = structuredClone(S.status.diagnostics); true");
    const buhInitial = await heaterBriefState(0);
    assert.equal(buhInitial.count, 2, `${context}: heater disclosure shows BUH and BSH sections`);
    assert.equal(buhInitial.label, `${await page.evaluate("t('check.heater_insp.runtime')")} · X10A`);
    assert.equal(buhInitial.value, await page.evaluate("checkupDuration(43200)"));
    assert.ok(buhInitial.text.includes("<1 s"), `${context}: BUH retains early flag sample`);
    assert.ok(buhInitial.text.includes(await page.evaluate("t('check.heater_insp.limit')")));
    assertLayout(await page.evaluate(layoutAudit), `${context}/heater-buh`);
    await captureNativeEvidence(page, `${context}/heater`, heaterItem, "#valueGroups");

    // Reactive poll update: legacy-null runtime with active independent BSH context + saturated/archive_incomplete.
    await page.evaluate(`(() => {
      const row = S.status.health.checks.find(c => c.id === 'heater');
      row.buh_s = row.bsh_s = null;
      row.context.bsh = structuredClone(row.context.buh);
      Object.assign(row.context.bsh, { on_s: 120, union_s: 3, unclassified_s: 117,
        unknown_context_s: 120, quiet_mild_notice: true });
      row.context.bsh.categories.emergency = { supported: true,
        positive_s: 3, evaluable_on_s: 10, positive_samples: 2 };
      Object.assign(row.context, { archive_incomplete: true, restore_pending: true });
      row.context.bsh.saturated = true;
      renderApp();
      return true;
    })()`);
    await page.frame();
    const buhReactive = await heaterBriefState(0);
    assert.equal(buhReactive.exists, true);
    assert.equal(buhReactive.value, "", `${context}: reactive poll clears legacy runtime on BUH`);
    assert.ok(buhReactive.text.includes("<1 s"), `${context}: reactive poll retains BUH flag sample`);
    assert.ok(buhReactive.text.includes(await page.evaluate("t('check.heater_insp.archive_incomplete')")),
      `${context}: reactive poll reveals incomplete archive on open heater disclosure`);

    const bshPartial = await heaterBriefState(1);
    assert.equal(bshPartial.exists, true, `${context}: BSH section shows 24 h heater diagnosis`);
    assert.ok(bshPartial.text.includes(`≥${await page.evaluate("checkupDuration(3)")}`),
      `${context}: saturated BSH category retains lower bound in the real DOM`);
    assert.ok(bshPartial.text.includes(await page.evaluate("t('check.heater_context.notice')")));
    assert.ok(bshPartial.text.includes(await page.evaluate("t('check.heater_insp.archive_incomplete')")));
    assert.ok(bshPartial.text.includes(await page.evaluate("t('check.heater_insp.limit')")));
    assertLayout(await page.evaluate(layoutAudit), `${context}/heater-bsh`);
    await captureNativeEvidence(page, `${context}/heater-partial`, heaterItem, "#valueGroups");

    // Verify BUH and BSH schematic inspectors remain clean of diagnosis blocks.
    for (const [which, hit] of [["buh", '#schem [data-insp="buh"]'], ["bsh", '#schem #gBshState[data-insp="bsh"]']]) {
      await clickElement(page, hit);
      await page.waitFor(`S.insp === ${JSON.stringify(which)} && document.getElementById("inspect").classList.contains("open") &&
        document.getElementById("inspect").getAnimations({subtree: true}).every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);
      assert.equal(await page.evaluate('Boolean(document.getElementById("inspFlowDiagnosis") || document.querySelector("#inspCard .checkup-diagnosis-brief"))'),
        false, `${context}: ${which} schematic inspector has no diagnosis section`);
      await clickElement(page, "#inspClose");
      await page.waitFor("!S.insp && !S.clickHold");
    }

    // Modbus mode & disabled diagnostics transitions: check in EN and DE to avoid redundant transitions across all 13 locales.
    if (["en", "de"].includes(context.split("/")[1])) {
      await page.evaluate(`(() => {
        S.status.diagnostics.effective_source = "modbus";
        S.status.health.source = "modbus";
        const row = S.status.health.checks.find(c => c.id === "heater");
        row.bsh_s = 180;
        renderApp();
        return true;
      })()`);
      await page.frame();
      const buhModbus = await heaterBriefState(0);
      const bshModbus = await heaterBriefState(1);
      assert.equal(bshModbus.exists, true);
      assert.equal(bshModbus.label, `${await page.evaluate("t('check.heater_insp.runtime')")} · Modbus`);
      assert.equal(bshModbus.value, await page.evaluate("checkupDuration(180)"));
      assert.ok(!bshModbus.text.includes(await page.evaluate("t('check.heater_context.notice')")),
        `${context}: Modbus BSH must omit X10A quiet-mild notice`);
      assert.ok(!bshModbus.text.includes(await page.evaluate("t('check.heater_insp.archive_incomplete')")),
        `${context}: Modbus BSH must omit X10A archive state`);
      assert.equal(buhModbus.exists, true);
      assert.ok(buhModbus.text.includes(await page.evaluate("t('check.heater_insp.unavailable')")),
        `${context}: Modbus BUH reports unavailable`);

      // Diagnostics disabled hides the Diagnosis card and heater disclosure.
      await page.evaluate("S.status.diagnostics.enabled = false; renderApp(); true");
      assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(heaterItem)}))`), false,
        `${context}: disabling diagnostics hides Diagnosis card and heater disclosure`);
    }
    await page.evaluate(`(() => {
      S.status.health = window.__heaterOrigHealth;
      S.status.diagnostics = window.__heaterOrigDiag;
      delete window.__heaterOrigHealth;
      delete window.__heaterOrigDiag;
      S.dashboardCard = "diagnosis";
      renderApp();
      return true;
    })()`);
    if (context.split("/")[1] === "en") {
      const serviceRow = "[data-desc='service:refrigerant']";
      await page.evaluate(`(() => {
        const fetchLive = window.fetch;
        const live = S.status;
        const values = { values: S._values, modbus: S._modbus };
        window.__servicePoll = { fetchLive, live, phase: "recording", requests: [],
          valuesRequest: S.valuesRequest, statusRequest: S.statusRequest,
          statusAcceptedRequest: S.statusAcceptedRequest, transportUnavailable: S.transportUnavailable,
          transportBusy: S.transportBusy, values: S._values, modbus: S._modbus,
          statusDue: _statusDue, pollFails: _pollFails, otaCached: S.otaCached };
        const fixture = window.__servicePoll;
        window.fetch = (url, options) => {
          if (url === "/status") {
            fixture.requests.push(url);
            if (fixture.phase === "unreachable") return Promise.resolve(new Response(null, { status: 500 }));
            const interrupted = fixture.phase === "interrupted";
            return Promise.resolve(Response.json({ ...live, hp: { ...live.hp, connected: !interrupted },
              refrigerant_service: interrupted
                ? { kind: "observation", state: "interrupted", blocker: "poll_gap",
                    continuous_s: 0, samples: 0 }
                : { ...live.refrigerant_service, state: "observing" } }));
          }
          if (url === "/values") {
            fixture.requests.push(url);
            return Promise.resolve(Response.json(fixture.phase === "interrupted" ? { values: [] } : values));
          }
          return fetchLive(url, options);
        };
        return true;
      })()`);
      const poll = (phase) => page.evaluate(`(async () => {
        window.__servicePoll.phase = ${JSON.stringify(phase)};
        _statusDue = 0;
        await pollTick();
        return window.__servicePoll.requests.slice();
      })()`);
      try {
        assert.deepEqual(await poll("recording"), ["/status", "/values"]);
        assert.match(await refrigerantText(), /RECORDING.*4 readings/s);
        assert.deepEqual(await page.evaluate(`(() => {
          const item = document.querySelector(${JSON.stringify(serviceRow)}).closest(".vitem");
          return {
            stages: item.querySelectorAll(".ref-stage").length,
            diffs: item.querySelectorAll(".ref-diffs").length,
            diffCards: item.querySelectorAll(".ref-diffs-grid .ref-metric").length,
            hasNote: !!item.querySelector(".ref-diffs-note"),
            text: item.textContent || "",
          };
        })()`).then(({ stages, diffs, diffCards, hasNote, text }) => {
          assert.equal(stages, 4);
          assert.equal(diffs, 1);
          assert.equal(diffCards, 4);
          assert.equal(hasNote, true);
          assert.match(text, /mean -1\.2 K/);
          assert.match(text, /mean 4\.5 K/);
          assert.match(text, /No normal band or charge verdict/);
          return true;
        }), true);
        assertLayout(await page.evaluate(layoutAudit), `${context}/service-diffs`);
        const expanded = await page.evaluate(`(() => {
          const row = document.querySelector(${JSON.stringify(serviceRow)});
          row.focus();
          S.clickHold = true;
          return row === document.activeElement && row.getAttribute("aria-expanded") === "true";
        })()`);
        assert.equal(expanded, true);
        assert.deepEqual(await poll("unreachable"), ["/status", "/values", "/status"]);
        assert.equal(await page.evaluate(`(() => {
          const row = document.querySelector(${JSON.stringify(serviceRow)});
          return S.status.refrigerant_service.state === "observing" &&
            S.transportUnavailable === "status" && row.closest(".vitem").hidden &&
            document.activeElement?.dataset.card === "diagnosis";
        })()`), true, `${context}: a failed status retires the expanded and focused recording immediately`);
        await page.evaluate("S.clickHold = false; renderApp(); true");
        assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(serviceRow)})`), false);
        assert.deepEqual(await poll("interrupted"), ["/status", "/values", "/status", "/status", "/values"]);
        assert.deepEqual(await page.evaluate(`(() => {
          const row = document.querySelector(${JSON.stringify(serviceRow)});
          return { value: row.querySelector(".vrow-val").innerText, open: row.getAttribute("aria-expanded") };
        })()`), { value: "PAUSED", open: "false" },
          `${context}: current HTTP status reports X10A interruption without reopening stale content`);
        await clickDisclosure(page, serviceRow);
        await page.waitFor("!S.clickHold");
        assert.match(await refrigerantText(), /0 readings/);
        assert.doesNotMatch(await refrigerantText(), /4 readings|27\.5/);
        await page.evaluate("S.otaCached = true; renderApp(); true");
        assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(serviceRow)})`), false,
          `${context}: an OTA snapshot cannot show a current refrigerant row`);
      } finally {
        await page.evaluate(`(() => {
          const saved = window.__servicePoll;
          window.fetch = saved.fetchLive;
          _statusDue = saved.statusDue; _pollFails = saved.pollFails;
          Object.assign(S, { status: saved.live, _values: saved.values, _modbus: saved.modbus,
            valuesRequest: saved.valuesRequest, statusRequest: saved.statusRequest,
            statusAcceptedRequest: saved.statusAcceptedRequest, otaCached: saved.otaCached,
            transportUnavailable: saved.transportUnavailable, transportBusy: saved.transportBusy,
            clickHold: false });
          S.descOpen.add("service:refrigerant");
          delete window.__servicePoll;
          renderApp();
          return true;
        })()`);
      }
    }
    // Pressure schematic inspector & pill remain clean; full diagnosis + pinned marker live under model:health_pressure.
    await page.evaluate('S.histPin.delete("water_pressure"); true');
    await clickElement(page, "#gWaterPressure .sc-pill");
    await page.waitFor(`S.insp === 'wp' && !S.clickHold &&
      document.getElementById("inspect").getAnimations({subtree:true})
        .every(animation => !(animation instanceof CSSTransition) || animation.playState !== "running")`);
    assert.deepEqual(await page.evaluate(`(() => {
      const pill = document.getElementById("gWaterPressure");
      const rows = document.getElementById("inspRows");
      return {
        current: document.getElementById("inspNow").textContent.replace(/\\u00a0/g, " ") === histFmt1(1.5) + " bar",
        hasWarningPill: Boolean(pill.querySelector(".sc-pressure-warning") || document.getElementById("svWpSignal")),
        hasFindingInInsp: Boolean(document.getElementById("inspPressure") || document.getElementById("inspPressureFinding")),
        relatedRowsEmpty: rows.childElementCount === 0,
      };
    })()`), {
      current: true,
      hasWarningPill: false, hasFindingInInsp: false, relatedRowsEmpty: true,
    }, `${context}: Water pressure schematic pill and inspector remain free of diagnosis overlays`);
    const pressureTwin = nativeAltherma4Rows.find(row => row.off === 79);
    const flowTwin = nativeAltherma4Rows.find(row => row.off === 49);
    const showsOnlyPressureTwin = await page.evaluate(`(() => {
      const oldStatus = S.status.modbus;
      const oldRows = S._modbus;
      const twin = { ...${JSON.stringify(pressureTwin)}, concept: "water_pressure", profile: "altherma4" };
      S.status.modbus = { ...oldStatus, profile: "altherma4" };
      S._modbus = [twin, { ...${JSON.stringify(flowTwin)}, concept: "flow", profile: "altherma4" }];
      try {
        renderInspect();
        const rows = Array.from(document.querySelectorAll("#inspRows .inspect-row"));
        return rows.length === 1 && rows[0].matches(".mb-row") &&
          rows[0].querySelector(".mb-tag")?.textContent === t("src.modbus_tag") &&
          rows[0].lastElementChild.textContent === displayValue(twin) + " " + displayUnit(twin);
      } finally {
        S.status.modbus = oldStatus;
        S._modbus = oldRows;
        renderInspect();
      }
    })()`);
    assert.equal(showsOnlyPressureTwin, true,
      `${context}: the matching Altherma 4 pressure reading is the only table row in schematic wp inspector`);
    await clickElement(page, "#inspClose");
    await page.waitFor(`!S.insp && !S.clickHold &&
      document.getElementById("inspect").getAnimations({subtree: true})
        .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);

    const pressureItem = "#valueGroups .vitem:has(> [data-desc='model:health_pressure'])";
    const pressureHost = `${pressureItem} [data-chart]`;
    const expandedPressure = await page.evaluate(`(() => {
      const item = document.querySelector(${JSON.stringify(pressureItem)});
      const trend = item.querySelector(".vhist");
      const marker = trend.querySelector(".vhist-pressure-finding");
      const plotRect = trend.querySelector(".vhist-plot").getBoundingClientRect();
      const yRects = Array.from(trend.querySelectorAll(".vhist-y-label"), label => label.getBoundingClientRect());
      const thresholdRects = Array.from(trend.querySelectorAll(".vhist-thresh-label"),
        label => label.getBoundingClientRect());
      const finding = item.querySelector(".checkup-diagnosis-brief");
      const result = finding.querySelector(".checkup-diagnosis-result");
      const value = result.querySelector("strong.num");
      const valueRange = document.createRange();
      valueRange.selectNodeContents(value);
      const valueBox = valueRange.getBoundingClientRect();
      return {
        chartFirst: item.querySelector(".vdesc-body").firstElementChild?.hasAttribute("data-chart") &&
          Boolean(item.querySelector(".vdesc-body").firstElementChild.querySelector("[data-hist='water_pressure']")),
        noHeading: !trend.querySelector(".vhist-head, .vhist-range"),
        hasGrid: trend.querySelectorAll(".vhist-grid").length >= 1,
        hasYLabels: trend.querySelectorAll(".vhist-y .vhist-y-label").length >= 1,
        plotHasNoYLabels: trend.querySelectorAll(".vhist-plot .vhist-y-label").length === 0,
        yLeftOfPlot: yRects.length >= 1 && yRects.every(rect => rect.right <= plotRect.left - 2),
        noThreshOverlap: yRects.every(label => thresholdRects.every(threshold =>
          label.bottom <= threshold.top || label.top >= threshold.bottom)),
        hasLowThresh: !!trend.querySelector(".vhist-thresh.low"),
        hasCritThresh: !!trend.querySelector(".vhist-thresh.crit"),
        hasWarnCurve: !!trend.querySelector(".vhist-line.warn"),
        hasErrCurve: !!trend.querySelector(".vhist-line.err"),
        hasLowLegend: !!trend.querySelector(".vhist-legend-low"),
        hasCritLegend: !!trend.querySelector(".vhist-legend-crit"),
        marker: marker && [marker.style.left, marker.classList.contains("err"), getComputedStyle(marker).pointerEvents],
        findingLabel: result.querySelector("span").textContent === t("check.pressure.finding") + " · X10A",
        findingValue: value.textContent === histFmt1(0.4) + "\\u00a0bar",
        findingSeverity: finding.querySelector("p").textContent.split(" · ")[0] === t("check.detail.pressure.warn"),
        findingTime: finding.querySelector("p").textContent.split(" · ").slice(1).join(" · ") ===
          new Date(1791869910 * 1000).toLocaleString(LANG, { dateStyle: "short", timeStyle: "short" }),
        findingValueFits: valueRange.getClientRects().length === 1 &&
          valueBox.right <= result.getBoundingClientRect().right + 1 &&
          valueBox.left >= result.querySelector("span").getBoundingClientRect().right,
        explanationClosed: !document.querySelector("#checkupPressureExplanation"),
      };
    })()`);
    assert.deepEqual(expandedPressure, {
      chartFirst: true,
      noHeading: true, hasGrid: true, hasYLabels: true, plotHasNoYLabels: true,
      yLeftOfPlot: true, noThreshOverlap: true, hasLowThresh: true, hasCritThresh: true,
      hasWarnCurve: true, hasErrCurve: true, hasLowLegend: true, hasCritLegend: true,
      marker: ["57.14%", true, "none"],
      findingLabel: true, findingValue: true, findingSeverity: true, findingTime: true,
      findingValueFits: true, explanationClosed: true,
    }, `${context}: Diagnosis pressure row retains the critical X10A finding and 24 h chart`);
    const pressurePlot = `${pressureHost} [data-pressure-assessment]`;
    await clickElement(page, pressurePlot);
    await page.waitFor('!!document.getElementById("checkupPressureExplanation")');
    const explanation = await page.evaluate(`(() => {
      const plot = document.querySelector(${JSON.stringify(pressurePlot)});
      const detail = document.getElementById("checkupPressureExplanation");
      return detail.previousElementSibling.matches(".vhist-graph") &&
        !!detail.previousElementSibling.querySelector(".vhist-axis") &&
        plot.getAttribute("aria-describedby") === detail.id &&
        detail.firstElementChild.matches(".vdesc-n") &&
        detail.firstElementChild.textContent === "X10A · " + t("check.pressure.rules") &&
        detail.lastElementChild.matches("p") &&
        detail.lastElementChild.textContent === t("check.pressure.sustained", histFmt1(0.5) + "\\u00a0bar");
    })()`);
    assert.equal(explanation, true, `${context}: tapping the pressure plot reveals the rule below the chart`);
    await captureNativeEvidence(page, `${context}/schematic-pressure`, pressureItem, "#valueGroups");
    if (/\/(en|de)\//.test(context)) {
      const lifecycle = await page.evaluate(`(() => {
        const plot = document.querySelector(${JSON.stringify(pressureHost + " [data-hist='water_pressure']")});
        const explanation = document.getElementById("checkupPressureExplanation");
        const findingSel = ${JSON.stringify(pressureItem + " .checkup-diagnosis-brief")};
        const reading = S._values.find(row => row.concept === "water_pressure");
        const c = S.status.health.checks.find(c => c.id === "pressure");
        const original = { ...c };
        reading.value = "1.6"; c.current_bar = 1.6;
        renderApp();
        const retained = plot === document.querySelector(${JSON.stringify(pressureHost + " [data-hist='water_pressure']")}) &&
          explanation === document.getElementById("checkupPressureExplanation");
        c.min_unix_s = null;
        renderApp();
        const undated = !document.querySelector(${JSON.stringify(pressureHost + " .vhist-pressure-finding")}) &&
          !!document.getElementById("checkupPressureExplanation");
        Object.assign(c, { verdict: "collecting", current_bar: 0.4, confirmed_critical: false, confirmed_low: false });
        reading.value = "0.4";
        renderApp();
        const pending = document.querySelector(findingSel).textContent === t("check.pressure.pending");
        S.status.diagnostics.effective_source = "modbus";
        S.status.health.source = "modbus";
        renderApp();
        const modbus = !document.querySelector(${JSON.stringify(pressureItem)}) &&
          !document.getElementById("checkupPressureExplanation");
        S.status.diagnostics.effective_source = "x10a";
        S.status.health.source = "x10a";
        Object.assign(c, original); reading.value = "1.5";
        renderApp();
        return { retained, undated, pending, modbus };
      })()`);
      assert.deepEqual(lifecycle, { retained: true, undated: true, pending: true, modbus: true },
        `${context}: the pressure plot survives scalar updates and hides cleanly in Modbus mode`);
    }
    await clickElement(page, pressurePlot);
    await page.waitFor('!document.getElementById("checkupPressureExplanation")');
    assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(pressureItem + " .checkup-diagnosis-brief")}))`), true,
      `${context}: clearing the selected sample keeps the finding visible`);
    const cyclingDetail = () => page.evaluate(`(() => {
      const row = document.querySelector("[data-desc='model:health_cycling']").closest(".vitem");
      const body = row.querySelector(".vdesc-body");
      const state = body.querySelector(".checkup-cycling-state");
      const normalEl = body.querySelector(".checkup-cycling-normal");
      return {
        hasLegacyGridOrExplain: !!body.querySelector(".checkup-cycling-grid, .checkup-cycling-explain"),
        total: body.querySelector(".checkup-cycling-total")?.textContent,
        assessment: body.querySelector(".checkup-cycling-assessment")?.textContent,
        order: Array.from(body.children, node => node.hasAttribute("data-chart") ? "data-chart" : node.className),
        stateOrder: state ? Array.from(state.children, node => node.className) : [],
        normalLabel: normalEl?.querySelector(".vdesc-n")?.textContent,
        normalText: normalEl?.textContent,
        hasLegacyChart: !!body.querySelector(".checkup-cycling-chart, [data-checkup-hours]"),
        hasChartSlot: !!body.querySelector("[data-chart]"),
        hasTrendPlot: !!body.querySelector("[data-chart] .vhist-plot"),
        oldStopBox: !!body.querySelector(".checkup-stop-box"),
      };
    })()`);
    const cycling = await cyclingDetail();
    assert.equal(cycling.hasLegacyChart, false,
      `${context}: legacy hourly cycling chart and slot must be gone`);
    assert.equal(cycling.hasLegacyGridOrExplain, false,
      `${context}: completed-runs grid and standalone explain block must be omitted`);
    const cyclingCopy = await page.evaluate(`[
      t("check.cycling.total_24h", "≥" + t("check.starts", 17)),
      t("check.cycling.waiting"),
      t("normal.label"),
      modelDescriptionCopy("health_cycling")?.[1] ?? MODEL_DESCRIPTIONS.health_cycling.normal
    ]`);
    assert.equal(cycling.total, cyclingCopy[0], `${context}: headline shows total starts in 24h`);
    assert.equal(cycling.assessment, cyclingCopy[1], `${context}: brief assessment without explain preamble`);
    assert.deepEqual(cycling.order, cycling.hasChartSlot ? [
      "checkup-diagnosis-brief checkup-cycling-state",
      "data-chart",
      "vdesc-p checkup-cycling-normal",
    ] : [
      "checkup-diagnosis-brief checkup-cycling-state",
      "vdesc-p checkup-cycling-normal",
    ], `${context}: cycling disclosure renders ordered layout`);
    assert.ok(cycling.stateOrder.indexOf("vdesc-p checkup-cycling-total") < cycling.stateOrder.indexOf("vdesc-p checkup-cycling-assessment"),
      `${context}: cycling summary places total before assessment`);
    assert.equal(cycling.normalLabel, cyclingCopy[2], `${context}: Normal block renders localized label`);
    assert.ok(cycling.normalText?.includes(cyclingCopy[3]), `${context}: Normal block renders normal guidance`);
    assert.equal(cycling.oldStopBox, false, `${context}: cycling detail omits the technical stop table`);
    await captureNativeEvidence(page, `${context}/cycling-with-starts`,
      "[data-desc='model:health_cycling']", ".vitem");
    // The same disclosure separates unavailable cycling data from a genuine observed zero.
    await page.evaluate(`(() => {
      Object.assign(S.status.health.checks[2], { starts: null, verdict: 'unavailable', split: false,
        space_runs: null, dhw_runs: null, censored_runs: null, hours: [] });
      renderApp(); return true;
    })()`);
    await page.frame();
    assertLayout(await page.evaluate(layoutAudit), `${context}/cycling-unavailable`);
    assert.equal(await page.evaluate(`document.querySelector("[data-desc='model:health_cycling'] .vrow-val").innerText`),
      await page.evaluate("t('check.status.unavailable')"), `${context}: preserve core cycling verdict`);
    const unavailable = await cyclingDetail();
    assert.equal(unavailable.total, await page.evaluate("t('check.status.unavailable')"),
      `${context}: lead with the status when there is no start count`);
    assert.equal(unavailable.hasLegacyGridOrExplain, false, `${context}: no invented completed runs or explain block`);
    assert.equal(unavailable.assessment,
      await page.evaluate(`t("check.cycling.unavailable")`),
      `${context}: state unavailable concisely without redundant copy`);
    assert.equal(unavailable.normalLabel, cyclingCopy[2], `${context}: unavailable keeps Normal label`);
    assert.equal(unavailable.hasChartSlot, false,
      `${context}: unavailable cycling check omits chart slot`);
    assert.equal(unavailable.hasTrendPlot, false,
      `${context}: unavailable cycling check omits chart`);
    assert.deepEqual(unavailable.order, [
      "checkup-diagnosis-brief checkup-cycling-state",
      "vdesc-p checkup-cycling-normal",
    ], `${context}: unavailable cycling disclosure keeps ordered layout without chart`);
    assert.equal(unavailable.oldStopBox, false);
    const diagnosisBadge = () => page.evaluate(`document.querySelector("[data-desc='model:health_fault']")
      .closest('.card').querySelector('.section-badge')`);
    assert.equal(await diagnosisBadge(), null,
      `${context}: diagnosis card renders no header summary badge`);
    assert.equal(await page.evaluate(`Boolean(document.querySelector("[data-desc='model:health_dhw_loss']"))`), true,
      `${context}: Diagnosis card renders model:health_dhw_loss`);
    assert.equal(await page.evaluate(`Boolean(document.querySelector(".checkup-dhw-detail"))`), false,
      `${context}: legacy .checkup-dhw-detail must not exist`);
    await captureNativeEvidence(page, `${context}/expanded`);
    await captureNativeEvidence(page, `${context}/cycling`,
      "[data-desc='model:health_cycling']", ".vitem");
    // A finding stays in the defrost disclosure row inside Diagnosis; the schematic pill stays clean.
    await page.evaluate(`(() => {
      const check = S.status.health.checks[3];
      Object.assign(check, { verdict: 'info', evidence: 'heuristic', reason: null,
        count: 6, paired_count: 6, defrost_s: 1440, share_pct: 20 });
      renderApp(); return true;
    })()`);
    assert.equal(await diagnosisBadge(), null,
      `${context}: raised defrost finding stays on its row without adding a card header badge`);
    await expectDefrostPill("fresh-X10A-info");
    await defrostWait();
    assert.equal(await hasElement(`${defrostPlot} .vhist-state-on.defrost-on`), true,
      `${context}: the defrost disclosure embeds the defrost timeline with active samples`);
    assert.equal(await hasElement(`${defrostPlot} .vhist-state-gap`), true,
      `${context}: the defrost timeline retains missing samples`);
    await expectDefrostRows("6", "20 %");
    const activeBlocks = await page.evaluate(`(() => {
      const range = document.querySelector(${JSON.stringify(defrostItem + " .vhist-state .vhist-range")});
      return { text: range.innerText, visible: range.getBoundingClientRect().height > 0 };
    })()`);
    assert.deepEqual(activeBlocks, {
      text: await page.evaluate("t('hist.defrost_total', (2).toLocaleString(LANG))"), visible: true,
    },
      `${context}: the chart shows observed five-minute blocks independently of the start count`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/defrost-hint`);
    await assertAccessibility(page, `${context}/defrost-hint`, { nativeTree: true });
    await captureNativeEvidence(page, `${context}/defrost-hint`, defrostItem, "#valueGroups");

    const { activeSample, gapSample } = await page.evaluate(`(() => {
      const plot = document.querySelector(${JSON.stringify(defrostPlot)});
      plot.focus();
      const values = scrubView(plot).v;
      return { activeSample: values.indexOf(10), gapSample: values.indexOf(null) };
    })()`);
    assert.ok(activeSample > 0 && gapSample > 0, `${context}: the fixture contains an active sample and a gap`);
    await page.key("Home", { code: "Home", keyCode: 36 });
    for (let step = 0; step < activeSample; step++)
      await page.key("ArrowRight", { code: "ArrowRight", keyCode: 39 });
    await page.key("Enter", { code: "Enter", keyCode: 13 });
    assert.deepEqual(await page.evaluate(`(() => {
      const plot = document.querySelector(${JSON.stringify(defrostPlot)});
      const graph = plot.parentElement;
      const axis = graph.querySelector('.vhist-axis').getBoundingClientRect();
      const time = graph.querySelector('.vhist-time.vhist-pinned');
      const tip = graph.querySelector('.vhist-tip.vhist-pinned');
      const tipBox = tip?.getBoundingClientRect();
      const view = scrubView(plot);
      const interval = scrubTime(view, ${activeSample}) + '–' + scrubTime(view, ${activeSample + 1});
      return {
        selectedTime: tip?.textContent.includes(interval),
        selectedState: tip?.textContent.endsWith(t('hist.defrost_active')),
        singleReadout: time && getComputedStyle(time).display === 'none',
        belowScale: !!tipBox?.height && axis.height > 0 &&
          tipBox.top >= Math.max(plot.getBoundingClientRect().bottom, axis.bottom) - 1,
      };
    })()`), { selectedTime: true, selectedState: true, singleReadout: true, belowScale: true },
    `${context}: a native keyboard selection pins the active state and interval below the time scale`);
    await captureNativeEvidence(page, `${context}/defrost-selected`, defrostItem, "#valueGroups");
    await page.evaluate(`document.querySelector(${JSON.stringify(defrostPlot)}).focus({ preventScroll: true }); true`);
    await page.key("Home", { code: "Home", keyCode: 36 });
    for (let step = 0; step < gapSample; step++)
      await page.key("ArrowRight", { code: "ArrowRight", keyCode: 39 });
    assert.equal(await page.evaluate(`(() => {
      const plot = document.querySelector(${JSON.stringify(defrostPlot)});
      const tip = plot.parentElement.querySelector('.vhist-tip.vhist-live');
      return !tip.hidden && tip.textContent === scrubTime(scrubView(plot), ${gapSample}) + ' · ' + t('hist.nm');
    })()`), true, `${context}: a gap shows its selected time and no measurement`);

    // Updating the daily defrost assessment keeps the existing plot mounted.
    await page.evaluate(`(() => {
      window.__browserDefrostPlot = document.querySelector(${JSON.stringify(defrostPlot)});
      Object.assign(S.status.health.checks[3], { verdict: 'ok', defrost_s: 360, share_pct: 5 });
      renderApp(); return true;
    })()`);
    await defrostWait();
    await expectDefrostRows("6", "5 %");
    assert.equal(await page.evaluate(`window.__browserDefrostPlot === document.querySelector(${JSON.stringify(defrostPlot)})`),
      true, `${context}: updating the diagnosis keeps the existing plot mounted`);
    await page.evaluate("S.clickHold = false; renderApp(); true");
    await expectDefrostPill("completed-OK");
    await captureNativeEvidence(page, `${context}/defrost-ok`, defrostItem, "#valueGroups");
    await captureNativeEvidence(page, `${context}/refrigerant`,
      "[data-desc='service:refrigerant']", ".vitem");
    // An optional input may contribute no readings while the other pressure side admits the
    // window. Its selected source is retained, but zero accepted samples cannot create a range.
    await page.evaluate(`(() => {
      const service = S.status.refrigerant_service;
      service.source_generation = 72;
      service.metrics.high_pressure_bar = null;
      service.metric_meta.high_pressure_bar.samples = 0;
      renderApp(); return true;
    })()`);
    await page.frame();
    assertLayout(await page.evaluate(layoutAudit), `${context}/refrigerant-zero`);
    await assertAccessibility(page, `${context}/refrigerant-zero`, { nativeTree: true });
    for (const [key, args] of [["samples", [0]]]) {
      const expected = await page.evaluate(`t(${JSON.stringify("service.metric." + key)},
        ...${JSON.stringify(args)})`);
      assert.ok((await refrigerantText()).includes(expected),
        `${context}: zero-count service retains localized inline badge ${key}`);
    }
    await clickElement(page, "[data-desc='service:refrigerant'] ~ .vdesc [data-ref-disclosure='limits'] > summary");
    await page.waitFor("S.descOpen.has('ref:limits') && document.querySelector('[data-ref-disclosure=\"limits\"]')?.open === true && S.clickHold === false");
    assertLayout(await page.evaluate(layoutAudit), `${context}/refrigerant-zero-disclosure`);
    assert.ok((await refrigerantText()).includes(await page.evaluate("t('service.metric.meta_limit')")),
      `${context}: zero-count service retains localized meta_limit inside disclosure`);
    assert.ok(!(await refrigerantText()).includes(await page.evaluate("t('service.metric.input_none')")),
      `${context}: a selected zero-count input is not described as unselected`);
    const unavailableInputCount = await page.evaluate(`(() => {
      const text = document.querySelector("[data-desc='service:refrigerant']").closest('.vitem').innerText;
      return text.split(t('sys.nodata')).length - 1;
    })()`);
    assert.ok(unavailableInputCount >= 1,
      `${context}: the selected zero-count pressure input stays unavailable rather than displaying measured zero`);
    await captureNativeEvidence(page, `${context}/refrigerant-zero`,
      "[data-desc='service:refrigerant']", ".vitem");
    // A different profile has a selected high side and no assigned low side. This is distinct
    // from the selected-but-unread input above, without inventing a low-side measurement.
    await page.evaluate(`(() => {
      const service = S.status.refrigerant_service;
      service.source_generation = 73;
      service.metrics.high_pressure_bar = { min: 7.3, mean: 14.6, max: 21.9 };
      service.metric_meta.high_pressure_bar = { samples: 4,
        source: { kind: 'x10a', reg: 32, offset: 12, conv: 105 } };
      service.metrics.low_pressure_bar = null;
      service.metric_meta.low_pressure_bar = { samples: 0, source: null };
      service.metrics.suction_minus_low_sat_k = null;
      service.metric_meta.suction_minus_low_sat_k = { samples: 0, source: null };
      renderApp(); return true;
    })()`);
    await page.frame();
    assertLayout(await page.evaluate(layoutAudit), `${context}/refrigerant-unselected`);
    assert.ok((await refrigerantText()).includes(await page.evaluate("t('service.metric.input_none')")),
      `${context}: an unselected low side is explicitly distinguished from a selected unread input`);
    assert.equal(await page.evaluate(`(() => {
      const wrap = document.querySelector("[data-desc='service:refrigerant']")?.closest('.vitem')?.querySelector('.ref-wrap');
      const stages = [...(wrap?.querySelectorAll('.ref-stages > .ref-stage') || [])];
      const flowBoxes = [...(wrap?.querySelectorAll('.ref-flow .ref-flow-box') || [])];
      return stages[3]?.classList.contains('dim') === true && flowBoxes[3]?.classList.contains('is-dim') === true;
    })()`), true, `${context}: unselected low pressure dims stage 4 card and flow box`);
    assert.doesNotMatch(await refrigerantText(), /0x62|0x20|source_generation|"conv"/,
      `${context}: unselected view leaks no raw register coordinates`);
    await captureNativeEvidence(page, `${context}/refrigerant-unselected`,
      "[data-desc='service:refrigerant']", ".vitem");
    await page.evaluate(`(() => {
      const h = S.status.health;
      h.source_fresh = false;
      h.source_age_s = 120;
      h.checks[0] = { id: 'fault', verdict: 'collecting', evidence: 'manufacturer',
        reason: 'source_stale', active: null };
      h.checks[4].current_bar = null;
      renderApp();
      return true;
    })()`);
    await page.frame();
    assertLayout(await page.evaluate(layoutAudit), `${context}/stale`);
    await assertDiagnosisSummaryRows(page, `${context}/compact-stale`);
    assert.equal(await page.evaluate(`document.querySelector("[data-desc='model:health_fault'] .vrow-val").innerText`),
      await page.evaluate("t('check.status.collecting')"),
      `${context}: stale current fault state cannot render an all-clear`);
    await captureNativeEvidence(page, `${context}/stale`);
    // The production pump-off case is collecting flow in a partial day. Pressure still needs
    // the day; a flow observation needs eligible pump runtime and must not inherit that wait.
    await page.evaluate(`(() => {
      S.status.health = {
        source: 'x10a', status: 'collecting', full_span: false, span_s: 900,
        source_fresh: true, source_age_s: 1, available: 3, assessable: 1, evaluated: 0,
        checks: [
          { id: 'defrost', verdict: 'collecting', evidence: 'heuristic', reason: 'day_incomplete',
            count: 3, paired_count: 3, share_pct: 2, defrost_s: 18, run_s: 900,
            observed_s: 900, required_s: 77760 },
          { id: 'pressure', verdict: 'collecting', evidence: 'heuristic', reason: 'input_coverage',
            min_bar: 1.5, current_bar: 1.5, min_unix_s: 1791871200, confirmed_low: false,
            confirmed_critical: false, observed_s: 900, required_s: 77760 },
          { id: 'flow', verdict: 'collecting', evidence: 'observation', reason: 'input_coverage',
            min_l_min: null, observed_s: 0, required_s: 0 }
        ]
      };
      renderApp();
      return true;
    })()`);
    await page.frame();
    assertLayout(await page.evaluate(layoutAudit), `${context}/flow-waiting`);
    await assertAccessibility(page, `${context}/flow-waiting`, { nativeTree: true });
    const missingDay = await page.evaluate("checkupDuration(85500)");
    const waitingStatus = await page.evaluate("S.status");
    if (!(await page.evaluate("S.descOpen.has('model:health_defrost')"))) {
      await clickDisclosure(page, defrostBtn);
    }
    await defrostWait();
    await expectDefrostRows("3", "2 %");
    assert.equal(await hasElement(defrostHint), false, `${context}: collecting has no hint shortcut`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/defrost-collecting`);
    await captureNativeEvidence(page, `${context}/defrost-collecting`, defrostItem, "#valueGroups");
    await page.evaluate(`S.clickHold = false; Object.assign(S.status.health.checks[0], { share_pct: null, defrost_s: null, run_s: null });
      renderApp(); true`);
    await expectDefrostRows("3", "—");
    await page.evaluate("S.status.health.checks[0].count = null; renderApp(); true");
    assert.deepEqual(await defrostRows(), [], `${context}: two missing readings leave the defrost chart and text without measurement rows`);
    await page.evaluate(`S.clickHold = false; window.__browserDefrostRing = S.hist.get('defrost_state');
      Object.assign(S.status.health.checks[0], {
      count: 6, paired_count: 6, defrost_s: 180, run_s: 900, share_pct: 20, verdict: 'info', reason: null,
    }); S.status.diagnostics.enabled = false; renderApp(); true`);
    assert.equal(await hasElement(defrostItem), false, `${context}: opting out hides Diagnosis card and defrost disclosure`);
    await clickElement(page, '#gDefrostState');
    await page.waitFor(`S.insp === 'defrost' && !S.clickHold && !!document.querySelector("#inspHist [data-hist='defrost_state']") &&
      document.getElementById("inspect").classList.contains("open") &&
      document.getElementById("inspect").getAnimations({subtree: true})
        .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);
    assert.equal(await hasElement("#inspHist [data-hist='defrost_state']"), true,
      `${context}: opting out keeps the independent defrost history in schematic inspector`);
    assert.equal(await page.evaluate("document.getElementById('inspRows').childElementCount"), 0,
      `${context}: schematic defrost inspector has no diagnosis measurement rows`);
    await expectDefrostPill("diagnostics-off-with-X10A-note");
    await clickElement(page, "#inspClose");
    await page.waitFor(`!S.insp && !S.clickHold &&
      document.getElementById("inspect").getAnimations({subtree: true})
        .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);

    await page.evaluate(`(() => {
      const x10a = window.__browserDefrostRing || S.hist.get('defrost_state');
      delete window.__browserDefrostRing;
      S.status.diagnostics.enabled = true;
      S.dashboardCard = 'diagnosis';
      S.descOpen.add('model:health_defrost');
      Object.assign(S.status.health, { status: 'info', full_span: true, span_s: 86400, source_fresh: false });
      Object.assign(S.status.health.checks[0], { verdict: 'info', reason: 'source_stale',
        count: 6, paired_count: 6, share_pct: 20, defrost_s: 180, run_s: 900 });
      S.status.hp.connected = false;
      S.status.modbus = { ...S.status.modbus, enabled: true, connected: true };
      S._modbus = [{ off: 35, label: 'Defrost / Restart', history: 'modbus_defrost_state', value: '1', binary: true }];
      S.status.history.modbus_rows = [
        ...(S.status.history.modbus_rows || []).filter(row => row.id !== 'modbus_defrost_state'),
        { id: 'modbus_defrost_state', label: 'Defrost / Restart' },
      ];
      syncHistSources();
      S.hist.set('defrost_state', { ...x10a, at: Date.now(), receivedAt: Date.now(), refreshFailed: true });
      S.hist.set(histCacheKey('modbus_defrost_state', 'modbus'), {
        at: Date.now(), receivedAt: Date.now(), gen: 1, dt: 300, unit: '', b0: 280,
        t0: 1791868800, held: [], v: [0, 10, null, 0, 0, 10, 0, 0],
      });
      renderApp(); return true;
    })()`);
    assert.deepEqual(await defrostRows(), [], `${context}: a stale report supplies no current diagnosis values`);
    assert.equal(await hasElement(`${defrostPlot} .vhist-state-track.x10a .vhist-retained`),
      true, `${context}: retained X10A history stays in defrost disclosure while Modbus is live`);
    const diagModbusDefrostPlot = `${defrostItem} [data-hist='modbus_defrost_state'][data-source='modbus']`;
    assert.equal(await hasElement(diagModbusDefrostPlot), false,
      `${context}: retained X10A diagnosis disclosure never borrows live Modbus history`);
    await page.evaluate("recoverOpenHistory(); true");
    assert.equal(await hasElement(defrostPlot), true,
      `${context}: refreshing an open disclosure preserves the X10A source`);
    assert.equal(await hasElement(diagModbusDefrostPlot), false,
      `${context}: recovery cannot replace retained X10A with the Modbus chart`);

    await page.evaluate(`S.status.diagnostics.effective_source = 'modbus';
      S.status.health.source = 'modbus'; renderApp(); true`);
    assert.equal(await hasElement(defrostItem), false,
      `${context}: Modbus mode hides X10A defrost diagnosis disclosure`);
    await clickElement(page, '#gDefrostState');
    const modbusDefrostPlot = "#inspHist [data-hist='modbus_defrost_state'][data-source='modbus']";
    await page.waitFor(`S.insp === 'defrost' && !S.clickHold && !!document.querySelector(${JSON.stringify(modbusDefrostPlot)}) &&
      document.getElementById("inspect").classList.contains("open") &&
      document.getElementById("inspect").getAnimations({subtree: true})
        .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);
    assert.equal(await page.evaluate("document.getElementById('inspRows').childElementCount"), 0,
      `${context}: combined Modbus inspector has no X10A measurement rows`);
    assert.deepEqual(await page.evaluate(`(() => {
      const text = document.getElementById('inspBody').innerText;
      return [text.includes(t('check.defrost.modbus.about')), text.includes(t('check.defrost.modbus.normal')),
        document.getElementById('inspNow').innerText];
    })()`), [true, true, "—"], `${context}: fallback explains the combined flag and keeps the live X10A value unknown`);
    await clickElement(page, "#inspClose");
    await page.waitFor(`!S.insp && !S.clickHold &&
      document.getElementById("inspect").getAnimations({subtree: true})
        .every(a => !(a instanceof CSSTransition) || a.playState !== "running")`);
    await page.evaluate(`S.status = ${JSON.stringify(waitingStatus)}; S.dashboardCard = "diagnosis"; renderApp(); true`);
    await assertFlowInspector(page, `${context}/flow-inspector`, missingDay);
  } finally {
    await page.evaluate(`(() => {
      S.status = window.__browserDiagnosisOriginal.status;
      S.descOpen = window.__browserDiagnosisOriginal.open;
      S.dashboardCard = window.__browserDiagnosisOriginal.card;
      S._values = window.__browserDiagnosisOriginal.values;
      S._modbus = window.__browserDiagnosisOriginal.modbus;
      S.insp = window.__browserDiagnosisOriginal.insp;
      S.inspSig = S.inspHistSig = null;
      S.hist = window.__browserDiagnosisOriginal.hist;
      S.histPin = window.__browserDiagnosisOriginal.histPin;
      S.histHidden = window.__browserDiagnosisOriginal.histHidden;
      S.histEpoch = window.__browserDiagnosisOriginal.histEpoch;
      S.histIdentity = window.__browserDiagnosisOriginal.histIdentity;
      S.histUptime = window.__browserDiagnosisOriginal.histUptime;
      S.flowMinSelection = window.__browserDiagnosisOriginal.flowMinSelection;
      S.dhwCoolSelection = window.__browserDiagnosisOriginal.dhwCoolSelection;
      delete window.__browserDiagnosisOriginal;
      delete window.__browserDefrostPlot;
      renderApp();
      return true;
    })()`);
    await page.frame();
  }
}

async function assertWorkingFigure(page, context) {
  await page.evaluate(`(() => {
    window.__browserWorkingFigureOriginal = {
      status: S.status, open: new Set(S.descOpen), card: S.dashboardCard,
      clickHold: S.clickHold,
    };
    S.status = structuredClone(S.status);
    S.status.diagnostics = { ...(S.status.diagnostics || {}), enabled: true, effective_source: "x10a" };
    S.status.health = {
      status: "warn", full_span: true, span_s: 86400, source_fresh: true, source_age_s: 2,
      available: 8, assessable: 1, evaluated: 1,
      checks: [{ id: "fault", verdict: "warn", evidence: "manufacturer", active: 1, code: "E5" }],
    };
    S.status.gas_comparison = {
      configured: true, elec_price: 0.30, gas_price: 0.10, gas_efficiency_pct: 88,
      break_even_az: 2.64, currency: "EUR",
    };
    S.status.working_figure = {
      supported: true, state: "cheaper", pel_source: "x10a_ct", source_fresh: true,
      is_estimate: true, is_compressor_only: false, az: 3.45, break_even_az: 2.64,
      neutral_band_pct: 20, tariffs_configured: true, currency: "EUR", gas_efficiency_pct: 88,
      heat_kwh: 34.5, elec_kwh: 10.0, gas_equiv_kwh: 39.2, cost_wp: 3.00, cost_gas: 3.92,
      cost_delta: -0.92, cost_delta_pct: -23.5, full_window: true, coverage_pct: 99,
      observed_s: 85500, outdoor_mean_c: 4.5, outdoor_min_c: 1.2, defrost_s: 0, buh_s: 0,
      bsh_excluded_s: 0, idle_unknown_s: 0, limited_buh: false, unpaired_buh: false, ct_unwired: false,
      routes: {
        space: { s: 43200, heat_kwh: 28.0, elec_kwh: 7.8, az: 3.59 },
        dhw: { s: 7200, heat_kwh: 6.5, elec_kwh: 2.1, az: 3.10 },
        defrost: { s: 0, heat_kwh: 0.0, elec_kwh: 0.0 },
        idle: { s: 3600, unknown_s: 0, elec_kwh: 0.1 },
      },
      lift_source: "air", lift_observed_s: 50400, lift_coverage_pct: 100, lift_mean_k: 34.2,
      sink_hx_offset_k: 2.0, source_hx_offset_k: -5.0,
      carnot_cop_raw: 9.0, carnot_cop_hx: 7.4, carnot_ratio_raw_pct: 38.3, carnot_ratio_hx_pct: 46.6,
    };
    renderApp();
    return true;
  })()`);
  try {
    await activateDashboardCardForSelector(page, "[data-desc='observation:working_figure']");
    await assertDiagnosisSummaryRows(page, `${context}/summary`);
    await clickDisclosure(page, "[data-desc='observation:working_figure']");
    await page.waitFor("S.clickHold === false");
    await page.frame();
    const cheaperState = await page.evaluate(`(() => {
      const row = document.querySelector("[data-desc='observation:working_figure']");
      const body = row?.closest(".vitem")?.querySelector(".vdesc-body");
      const badge = document.querySelector("[data-dashboard-card='diagnosis'] .section-badge");
      return {
        kpis: body ? body.querySelectorAll(".wf-kpis-4 .wf-kpi").length : 0,
        subheads: body ? body.querySelectorAll(".wf-subhead").length : 0,
        hasScale: !!body?.querySelector(".wf-scale"),
        hasTariffCta: !!body?.querySelector(".wf-actions, [data-act='gas-comparison']"),
        badge,
      };
    })()`);
    assert.equal(cheaperState.kpis, 4, `${context}: tariffs-configured working figure renders 4 KPI tiles`);
    assert.equal(cheaperState.subheads, 2, `${context}: Stage A route & Stage B Carnot subheads render`);
    assert.equal(cheaperState.hasScale, true, `${context}: Break-Even scale bar renders when tariffs configured`);
    assert.equal(cheaperState.hasTariffCta, false, `${context}: configured working figure must omit inline tariff CTA`);
    assert.equal(cheaperState.badge, null,
      `${context}: diagnosis card renders no header summary badge`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/cheaper`);
    await assertAccessibility(page, `${context}/cheaper`, { nativeTree: true });

    await page.evaluate(`(() => {
      S.status.gas_comparison = { configured: false };
      S.status.working_figure = {
        ...S.status.working_figure,
        state: "measured", pel_source: "x10a_inv", is_estimate: true, is_compressor_only: true,
        az: 3.20, break_even_az: null, tariffs_configured: false,
        cost_wp: null, cost_gas: null, cost_delta: null, cost_delta_pct: null,
      };
      renderApp();
      return true;
    })()`);
    await page.frame();
    const measuredState = await page.evaluate(`(() => {
      const row = document.querySelector("[data-desc='observation:working_figure']");
      const body = row?.closest(".vitem")?.querySelector(".vdesc-body");
      return {
        val: row?.querySelector(".vrow-val")?.innerText || "",
        kpis: body ? body.querySelectorAll(".wf-kpis .wf-kpi").length : 0,
        hasScale: !!body?.querySelector(".wf-scale"),
        hasTariffCta: !!body?.querySelector(".wf-actions, [data-act='gas-comparison']"),
      };
    })()`);
    assert.ok(measuredState.val.startsWith("~"), `${context}: estimated inverter mode retains ~ prefix`);
    assert.equal(measuredState.kpis, 2, `${context}: unconfigured tariffs render 2 KPI tiles`);
    assert.equal(measuredState.hasScale, false, `${context}: scale bar omitted when tariffs unconfigured`);
    assert.equal(measuredState.hasTariffCta, false, `${context}: unconfigured working figure must omit inline tariff CTA`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/measured`);

    await page.evaluate(`(() => {
      S.status.working_figure = {
        ...S.status.working_figure,
        state: "limited", pel_source: "x10a_ct", is_estimate: true, is_compressor_only: false,
        limited_buh: true, buh_s: 3600,
      };
      renderApp();
      return true;
    })()`);
    await page.frame();
    const limitedState = await page.evaluate(`(() => {
      const row = document.querySelector("[data-desc='observation:working_figure']");
      const text = row?.closest(".vitem")?.querySelector(".vdesc-body")?.innerText || "";
      return {
        val: row?.querySelector(".vrow-val")?.innerText || "",
        hasBuhLimitedWarning: text.includes(t("wf.banner.buh_limited")),
      };
    })()`);
    assert.equal(limitedState.val.includes("·"), false, `${context}: limited working figure renders only AZ without suffix`);
    assert.equal(limitedState.hasBuhLimitedWarning, true,
      `${context}: limited BUH warning must appear on backup heater operation`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/limited`);

    await page.evaluate(`(() => {
      S.status.health = { ...S.status.health, source: "modbus" };
      S.status.working_figure = {
        ...S.status.working_figure,
        pel_source: "modbus", is_estimate: true, is_compressor_only: false,
        neutral_band_pct: 20, limited_buh: false, buh_s: 0,
      };
      renderApp();
      return true;
    })()`);
    await page.frame();
    const modbusState = await page.evaluate(`(() => {
      const row = document.querySelector("[data-desc='observation:working_figure']");
      const body = row?.closest(".vitem")?.querySelector(".vdesc-body");
      const factKeys = [...(body?.querySelectorAll(".wf-fact-k") || [])].map((el) => el.textContent);
      const foot = body?.querySelector(".wf-foot")?.innerText || "";
      return {
        present: !!row,
        hasRefrigerant: !!document.querySelector("[data-desc='observation:refrigerant_service']"),
        hasPowerFact: factKeys.includes(t("wf.ctx.power")),
        hasBaseFoot: foot.includes(t("wf.foot.base")),
      };
    })()`);
    assert.equal(modbusState.present, true,
      `${context}: working figure must render on HomeHub Modbus when /status.working_figure is present`);
    assert.equal(modbusState.hasRefrigerant, false,
      `${context}: refrigerant service stays hidden on Modbus`);
    assert.equal(modbusState.hasPowerFact, false,
      `${context}: HomeHub Modbus omits redundant Power fact row`);
    assert.equal(modbusState.hasBaseFoot, true,
      `${context}: working figure renders simplified basis footer on modbus`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/modbus`);

    await page.evaluate(`(() => {
      S.status.working_figure = {
        ...S.status.working_figure,
        state: "collecting", az: null, observed_s: 3600, coverage_pct: 4,
      };
      renderApp();
      return true;
    })()`);
    await page.frame();
    const collectingState = await page.evaluate(`(() => {
      const row = document.querySelector("[data-desc='observation:working_figure']");
      const body = row?.closest(".vitem")?.querySelector(".vdesc-body");
      const factKeys = [...(body?.querySelectorAll(".wf-fact-k") || [])].map((el) => el.textContent);
      return {
        val: row?.querySelector(".vrow-val")?.textContent || "",
        aria: row?.getAttribute("aria-label") || "",
        expectedAria: t("wf.label") + ": " + t("wf.state.collecting"),
        hasProg: !!body?.querySelector(".wf-prog-fill"),
        hasPeriodFact: factKeys.includes(t("wf.ctx.window")),
      };
    })()`);
    assert.equal(collectingState.val, "", `${context}: collecting state leaves collapsed value blank`);
    assert.equal(collectingState.aria, collectingState.expectedAria,
      `${context}: collecting state preserves accessible aria-label`);
    assert.equal(collectingState.hasProg, true, `${context}: collecting state renders progress bar`);
    assert.equal(collectingState.hasPeriodFact, false, `${context}: collecting state omits duplicate Period row`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/collecting`);

    await page.evaluate(`(() => {
      delete S.status.working_figure;
      renderApp();
      return true;
    })()`);
    await page.frame();
    assert.equal(await page.evaluate(`document.querySelector("[data-desc='observation:working_figure']")`), null,
      `${context}: working figure stays hidden when omitted from /status`);
  } finally {
    await page.evaluate(`(() => {
      S.status = window.__browserWorkingFigureOriginal.status;
      S.descOpen = window.__browserWorkingFigureOriginal.open;
      S.dashboardCard = window.__browserWorkingFigureOriginal.card;
      S.clickHold = window.__browserWorkingFigureOriginal.clickHold;
      delete window.__browserWorkingFigureOriginal;
      renderApp();
      return true;
    })()`);
    await page.frame();
  }
}

async function assertCardValueColorConsistency(page, context) {
  await page.evaluate(`(() => {
    window.__browserColorConsistencyOriginal = {
      status: S.status,
      values: S._values,
      modbus: S._modbus,
      open: new Set(S.descOpen),
      card: S.dashboardCard,
      insp: S.insp,
      stage: S.stage,
      transportUnavailable: S.transportUnavailable,
      clickHold: S.clickHold,
    };
    S.status = structuredClone(S.status);
    S.status.hp = { ...(S.status.hp || {}), connected: true };
    S.status.detect = { ...(S.status.detect || {}), valid: true, capacity_kw: 8 };
    S.status.diagnostics = { ...(S.status.diagnostics || {}), enabled: true, effective_source: "x10a" };
    S.status.mqtt = { ...(S.status.mqtt || {}), configured: false, connected: false };
    S.status.wifi = { ...(S.status.wifi || {}), connected: true, rssi: -55, ssid: "ExampleNet" };
    S.status.modbus = { ...(S.status.modbus || {}), host: "homehub.fixture.invalid", enabled: true, connected: true, profile: "homehub" };
    S.status.health = {
      full_span: true, span_s: 86400, source_fresh: true, source_age_s: 2,
      available: 8, assessable: 3, evaluated: 3,
      checks: [
        { id: "fault", verdict: "warn", evidence: "manufacturer", active: 1, code: "E5" },
        { id: "cycling", verdict: "info", evidence: "project", starts: 20, mean_s: 360 },
        { id: "retries", verdict: "ok", evidence: "experimental", seen: 0 },
      ],
    };
    S.status.refrigerant_service = {
      state: "observing", continuous_s: 900, samples: 15,
      metrics: { compressor_rps: { min: 25, mean: 30, max: 35 } },
    };
    S.status.working_figure = {
      supported: true, state: "measured", pel_source: "x10a_inv", source_fresh: true,
      is_estimate: true, is_compressor_only: true, az: 2.21, break_even_az: null,
      tariffs_configured: false, full_window: true, coverage_pct: 99, observed_s: 85500,
      heat_kwh: 22.1, elec_kwh: 10.0, outdoor_mean_c: 4.5, outdoor_min_c: 1.2,
      defrost_s: 0, buh_s: 0, bsh_excluded_s: 0, limited_buh: false, unpaired_buh: false, ct_unwired: false,
    };
    S._values = [
      { label: "Operation Mode", value: "Heating", unit: "", reg: 0x60 },
      { label: "DHW Tank Temp. (R5T)", value: "45.0", unit: "°C", reg: 0x61 },
      { label: "DHW setpoint", value: "48", unit: "°C", reg: 0x61 },
    ];
    S._modbus = [
      { off: 33, label: "DHW reheat", value: 0, unit: "" },
      { off: 50, label: "Outdoor temperature", value: 4.5, unit: "°C", concept: "outdoor_temp" },
    ];
    S.descOpen = new Set(["observation:working_figure"]);
    S.insp = "tank";
    S.inspSig = null;
    S.inspHistSig = null;
    S.transportUnavailable = null;
    S.clickHold = false;
    showStage("dashboard");
    renderApp();
    return true;
  })()`);
  try {
    await page.frame();
    const dashColors = await page.evaluate(`(() => {
      const resolveVar = (expr) => {
        const probe = document.createElement("span");
        probe.style.color = expr;
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      const colorOf = (sel) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el).color : null;
      };
      return {
        tokens: {
          muted: resolveVar("var(--muted)"),
          fg: resolveVar("var(--fg)"),
          ok: resolveVar("var(--ok)"),
          warn: resolveVar("var(--warn)"),
          err: resolveVar("var(--err)"),
          mb: resolveVar("var(--src-mb)"),
        },
        wfMeasured: colorOf("[data-desc='observation:working_figure'] .vrow-val"),
        refrigerantObserving: colorOf("[data-desc='service:refrigerant'] .vrow-val"),
        checkFaultErr: colorOf("[data-desc='model:health_fault'] .vrow-val.err"),
        checkCyclingWarn: colorOf("[data-desc='model:health_cycling'] .vrow-val.warn"),
        checkRetriesDim: colorOf("[data-desc='model:health_retries'] .vrow-val.dim"),
        wfFactVal: colorOf("[data-desc='observation:working_figure'] + .vdesc .wf-fact-v"),
        wfKpiVal: colorOf("[data-desc='observation:working_figure'] + .vdesc .wf-kpi-val"),
        operationVal: colorOf("[data-dashboard-card='group:Operation'] .vrow-val"),
        modbusOnlyVal: colorOf("[data-dashboard-card='modbus'] .vrow-val.src-val-mb"),
        modelHeading: colorOf("[data-dashboard-card='model'] .vname"),
        inspectNow: colorOf("#inspNow"),
        inspectRowX10a: colorOf("#inspRows .inspect-row:not(.mb-row) span:last-child"),
        inspectRowMb: colorOf("#inspRows .inspect-row.mb-row span:last-child"),
      };
    })()`);
    const t = dashColors.tokens;
    assert.equal(dashColors.wfMeasured, t.muted, `${context}: neutral working figure must be muted`);
    assert.equal(dashColors.refrigerantObserving, t.muted, `${context}: neutral refrigerant service row must be muted`);
    assert.equal(dashColors.wfFactVal, t.muted, `${context}: working figure fact values must be muted`);
    assert.equal(dashColors.operationVal, t.muted, `${context}: neutral Operation card row value must be muted`);
    assert.equal(dashColors.inspectRowX10a, t.muted, `${context}: neutral schematic inspector row value must be muted`);
    assert.equal(dashColors.checkFaultErr, t.err, `${context}: fault verdict must keep error colour`);
    assert.equal(dashColors.checkCyclingWarn, t.warn, `${context}: info verdict must keep warn colour`);
    assert.equal(dashColors.checkRetriesDim, t.muted, `${context}: experimental retries observation must remain muted`);
    assert.equal(dashColors.modbusOnlyVal, t.mb, `${context}: Modbus card row value must keep petrol colour`);
    assert.equal(dashColors.inspectRowMb, t.mb, `${context}: Modbus inspector row must keep petrol colour`);
    assert.equal(dashColors.modelHeading, t.fg, `${context}: model heading must stay foreground ink`);
    assert.equal(dashColors.inspectNow, t.fg, `${context}: inspector headline reading must stay foreground ink`);
    assert.equal(dashColors.wfKpiVal, t.fg, `${context}: working figure KPI tile must stay foreground ink`);

    await page.evaluate(`(() => {
      S.status.working_figure = {
        ...S.status.working_figure,
        state: "partial", full_window: false,
      };
      renderApp();
      showStage("settings");
      return true;
    })()`);
    await page.frame();
    const settingsColors = await page.evaluate(`(() => {
      const colorOf = (sel) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el).color : null;
      };
      return {
        wfPartial: colorOf("[data-desc='observation:working_figure'] .vrow-val"),
        connDisabled: colorOf("#connTile [data-edit='mqtt'] .conn-val"),
        connOk: colorOf("#connTile [data-edit='wifi'] .conn-val.ok"),
        boardVal: colorOf("#settingsCards .hardware-config-open.settings-split-action.vrow-val"),
        protocolLinkOk: colorOf("[data-desc='protocol:link'] .vrow-val.ok"),
      };
    })()`);
    assert.equal(settingsColors.wfPartial, t.muted, `${context}: provisional working figure must be muted`);
    assert.equal(settingsColors.connDisabled, t.muted, `${context}: disabled connection row value must be muted`);
    assert.equal(settingsColors.connOk, t.ok, `${context}: connected WiFi row value must keep ok colour`);
    assert.equal(settingsColors.boardVal, t.muted, `${context}: Settings hardware split value must be muted`);
    assert.equal(settingsColors.protocolLinkOk, t.ok, `${context}: connected X10A protocol link row must keep ok colour`);

    await page.evaluate(`(() => {
      S.transportUnavailable = "status";
      renderSettings();
      return true;
    })()`);
    await page.frame();
    const dimmedConn = await page.evaluate(`(() => {
      const el = document.querySelector("#connTile .conn-val.dim");
      return el ? getComputedStyle(el).color : null;
    })()`);
    assert.equal(dimmedConn, t.muted, `${context}: dimmed connection row value must be muted`);
  } finally {
    await page.evaluate(`(() => {
      const orig = window.__browserColorConsistencyOriginal;
      S.status = orig.status;
      S._values = orig.values;
      S._modbus = orig.modbus;
      S.descOpen = orig.open;
      S.dashboardCard = orig.card;
      S.insp = orig.insp;
      S.inspSig = null;
      S.inspHistSig = null;
      S.transportUnavailable = orig.transportUnavailable;
      S.clickHold = orig.clickHold;
      delete window.__browserColorConsistencyOriginal;
      showStage(orig.stage || "dashboard");
      renderApp();
      return true;
    })()`);
    await page.frame();
  }
}

async function assertNativeAltherma4(page, context, locale = "en") {
  const readingFormat = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1, maximumFractionDigits: 1,
  });
  const expectedFlow = readingFormat.format(12.3);
  try {
    await page.evaluate(`(() => {
      window.__browserNativeAltherma4Original = { ...S };
      S.status = structuredClone(S.status);
      S.status.hp.connected = false;
      S.status.diagnostics.enabled = false;
      S.status.modbus = { ...S.status.modbus, host: "native-altherma4.fixture.invalid",
        enabled: true, connected: true, profile: "altherma4" };
      // This fixture isolates native help and quiet-state truth with history disabled. Flow,
      // temperatures and power can offer real trends; their API/history contract is tested separately.
      S.status.history = { rows: [], modbus_rows: [], env3_rows: [] };
      S._values = [];
      S._modbus = ${JSON.stringify(nativeAltherma4Rows)}.map(
        ({ labelKey, valueKey, helpKey, ...row }) => ({ ...row, profile: "altherma4" }));
      S.descOpen = new Set();
      S.hist = new Map();
      S.histPin = new Map();
      S.histBusy = new Set();
      S.histRequests = new Map();
      S.insp = null;
      S.inspSig = null;
      S.inspHistSig = null;
      S.scrub = null;
      S.clickHold = false;
      renderApp();
      return true;
    })()`);
    await page.frame();
    assert.equal(await page.evaluate("document.querySelectorAll('#valueGroups .vrow').length"),
      nativeAltherma4Rows.length, `${context}: every native Modbus row must be visible with X10A down`);
    assert.deepEqual(await page.evaluate(`(() => ({
      x10aDown: x10aDown(),
      quiet: S.live?.quiet,
      active: document.getElementById("schem").classList.contains("quiet-on"),
      namedUnknown: document.getElementById("gQuietState").getAttribute("aria-label").endsWith(": —"),
      quietHistory: hasModbusHist("quiet_state"),
      selectionMetadata: S._modbus.find((row) => row.off === 9),
    }))()`), {
      x10aDown: true, quiet: null, active: false, namedUnknown: true, quietHistory: false,
      selectionMetadata: { off: 9, space: "holding", label: "Quiet mode selection", value: 1, unit: "",
        enum: "altherma4_quiet_selection", profile: "altherma4" },
    }, `${context}: quiet selection must not invent binary activity, a lit pill or a history source`);

    for (const row of nativeAltherma4Rows) {
      const selector = `#valueGroups button[data-desc=${JSON.stringify(row.label)}]`;
      const reading = await page.evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)});
        const source = S._modbus.find((row) => row.off === ${row.off});
        const spec = ${JSON.stringify(row)};
        const copy = descFor(source.label, source);
        const translated = copy && descriptionCopy(copy);
        const expectedHelp = spec.helpKey ? t(spec.helpKey)
          : translated ? translated[0] : LANG === "de" && copy?.de ? copy.de.what : copy?.what;
        return {
          found: !!button,
          label: button?.querySelector(".vrow-label")?.textContent,
          expectedLabel: spec.labelKey ? t(spec.labelKey) : displayHomeHubLabel(source),
          value: button?.querySelector(".vrow-val")?.childNodes[0]?.textContent,
          expectedValue: spec.valueKey ? t(spec.valueKey) : String(spec.value),
          unit: button?.querySelector(".vrow-unit")?.textContent || "",
          expectedHelp,
          activeCopy: [spec.labelKey, spec.valueKey, spec.helpKey].filter(Boolean)
            .every((key) => typeof I18N[LANG][key] === "string" && I18N[LANG][key].trim()),
          closed: button?.getAttribute("aria-expanded") === "false",
          trend: button?.getAttribute("data-trend") || "",
        };
      })()`);
      assert.equal(reading.found, true, `${context}/${row.off}: production accordion must exist`);
      assert.equal(reading.activeCopy, true, `${context}/${row.off}: active locale must supply every native key`);
      for (const field of ["expectedLabel", "expectedValue", "expectedHelp"]) {
        assert.ok(typeof reading[field] === "string" && reading[field].trim(),
          `${context}/${row.off}: ${field} requires active-locale copy`);
        assert.doesNotMatch(reading[field], /^(?:a4\.|enum\.)/,
          `${context}/${row.off}: untranslated keys must never appear`);
      }
      assert.equal(reading.label, reading.expectedLabel, `${context}/${row.off}: localized native label`);
      assert.equal(reading.value, reading.expectedValue, `${context}/${row.off}: exact numeric/enum display`);
      assert.equal(reading.unit, row.unit || "", `${context}/${row.off}: native unit must survive rendering`);
      assert.equal(reading.closed, true, `${context}/${row.off}: fixture must start collapsed`);
      assert.equal(reading.trend, "", `${context}/${row.off}: no unadvertised trend may be attached`);

      await clickDisclosure(page, selector);
      const expectedPrefix = `${row.space === "holding" ? "Holding" : row.space === "discrete" ? "Discrete" : "Input"} ${row.off}:`;
      assert.deepEqual(await page.evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)});
        const item = button.closest(".vitem");
        return { remembered: S.descOpen.has(${JSON.stringify(row.label)}),
          prefix: item.querySelector(".vdesc-body .vdesc-p .vdesc-n")?.textContent,
          help: item.querySelector(".vdesc-body .vdesc-p")?.innerText,
          visibleHelp: item.querySelector(".vdesc-body").getBoundingClientRect().height > 0,
          charts: item.querySelectorAll(".vhist, [data-hist]").length };
      })()`), { remembered: true, prefix: expectedPrefix,
        help: `${expectedPrefix} ${reading.expectedHelp}`, visibleHelp: true, charts: 0 },
      `${context}/${row.off}: pointer click must expose complete localized help without a fabricated trend`);
      assertLayout(await page.evaluate(layoutAudit), `${context}/${row.off}/open`);
    }
    await assertAccessibility(page, `${context}/all-open`, { nativeTree: true });
    assert.deepEqual(page.diagnostics, [], `${context}: native rendering and real clicks must emit no errors`);
    // Optional local evidence from the real page after every native disclosure was pointer-opened.
    // Capture just the values card, including its off-screen height, without creating CI artifacts.
    await captureNativeEvidence(page, `${context}/standalone`);
    // The same limits must survive both a live second opinion and a native stand-in under an
    // existing X10A row. The standalone card alone cannot establish those production routes.
    for (const connected of [true, false]) {
      await page.waitFor("!S.clickHold");
      await page.evaluate(`(() => {
        S.status.hp.connected = ${connected};
        S._values = [
          { label: "Flow sensor", value: "2.5", unit: "L/min", reg: 0x61, concept: "flow" },
          { label: "Water Pressure", value: "2.5", unit: "bar", reg: 0x61, concept: "water_pressure" },
        ];
        S._modbus = ${JSON.stringify(nativeAltherma4Rows.filter(r => [49, 79].includes(r.off)))}
          .map(({ labelKey, valueKey, helpKey, ...row }) => ({ ...row, profile: "altherma4",
            concept: row.off === 49 ? "flow" : "water_pressure" }));
        S.descOpen = new Set();
        renderApp();
      })()`);
      for (const [off, label, key, nativeValue] of [
        [49, "Flow sensor", "a4.flow_help", "2.6"],
        [79, "Water Pressure", "a4.pressure_help", "2"],
      ]) {
        const selector = `#valueGroups button[data-desc=${JSON.stringify(label)}]`;
        await clickDisclosure(page, selector);
        assert.deepEqual(await page.evaluate(`(() => {
          const button = document.querySelector(${JSON.stringify(selector)});
          const item = button.closest(".vitem");
          const text = Array.from(item.querySelectorAll(".vdesc-p"), e => e.innerText);
          return { help: text.includes(t(${JSON.stringify(key)})),
            value: button.querySelector(".vrow-val").childNodes[0].textContent,
            comparisons: item.querySelectorAll(".mb-line").length,
            deltas: item.querySelectorAll(".mb-delta").length };
        })()`), { help: true, value: connected ? "2.5" : nativeValue,
          comparisons: connected ? 1 : 0, deltas: 0 },
        `${context}/${off}/${connected ? "paired" : "stand-in"}: native limit stays visible without an unverified difference`);
        assertLayout(await page.evaluate(layoutAudit), `${context}/${off}/paired-limit`);
      }
      await assertAccessibility(page, `${context}/paired-limit/${connected}`, { nativeTree: true });
      assert.deepEqual(page.diagnostics, [], `${context}: paired limits must emit no browser errors`);
      await captureNativeEvidence(page, `${context}/${connected ? "paired" : "replacement"}`);
      for (const [target, key, nativeValue] of [
        ["flow", "a4.flow_help", "2.6"], ["wp", "a4.pressure_help", "2"],
      ]) {
        await page.waitFor("!S.clickHold");
        await page.evaluate("S.insp = null; renderInspect(); true");
        // Closing the preceding panel can clamp the document's scroll position on desktop.
        // Wait for its real collapse before measuring the next pointer target.
        await page.waitFor(`!document.getElementById("inspect").classList.contains("open") &&
          document.getElementById("inspect").getAnimations({subtree: true})
            .every(a => a.playState !== "running")`);
        const selector = `#schem [data-insp=${JSON.stringify(target)}]`;
        await page.evaluate(`document.querySelector(${JSON.stringify(selector)})
          .scrollIntoView({block: "center", behavior: "instant"}); true`);
        await page.frame();
        const point = await page.evaluate(`(() => {
          const hit = document.querySelector(${JSON.stringify(selector)});
          const rect = hit.getBoundingClientRect();
          const point = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
          return {...point, target: document.elementFromPoint(point.x, point.y)
            ?.closest("[data-insp]")?.dataset.insp};
        })()`);
        assert.equal(point.target, target, `${context}/${target}: settled pointer must reach the actual hit target`);
        const {x, y} = point;
        await page.send("Input.dispatchMouseEvent", {type: "mouseMoved", x, y});
        await page.send("Input.dispatchMouseEvent",
          {type: "mousePressed", button: "left", clickCount: 1, x, y});
        await page.send("Input.dispatchMouseEvent",
          {type: "mouseReleased", button: "left", clickCount: 1, x, y});
        try {
          await page.waitFor(`S.insp === ${JSON.stringify(target)} &&
            document.getElementById("inspect").classList.contains("open") &&
            document.getElementById("inspect").getAnimations({subtree: true})
              .every(a => a.playState !== "running")`);
        } catch (error) {
          console.error(context, target, connected, await page.evaluate(`({
            target: S.insp, open: document.getElementById("inspect").className,
            animations: document.getElementById("inspect").getAnimations({subtree: true})
              .map(a => ({state: a.playState, name: a.animationName,
                target: a.effect.target.id || a.effect.target.className,
                iterations: a.effect.getTiming().iterations})),
          })`));
          throw error;
        }
        const helpId = connected ? "inspRows" : "inspBody";
        const expectLocalizedPressure = connected && target === "wp";
        const expectedHeadline = expectLocalizedPressure
          ? `${readingFormat.format(2.5)}\u00a0bar`
          : connected ? "2.5" : nativeValue;
        assert.deepEqual(await page.evaluate(`(() => {
          const help = document.getElementById(${JSON.stringify(helpId)});
          const headline = document.getElementById("inspNow").innerText;
          return { help: help.getBoundingClientRect().height > 0 && help.innerText.includes(t(${JSON.stringify(key)})),
            headline: ${expectLocalizedPressure} ? headline : headline.split(" ")[0],
            deltas: document.getElementById("inspRows").querySelectorAll(".mb-delta").length };
        })()`), {help: true, headline: expectedHeadline, deltas: 0},
        `${context}/${target}/${connected}: real inspector click retains the native limit`);
        assertLayout(await page.evaluate(layoutAudit), `${context}/${target}/native-inspector`);
        await captureNativeEvidence(page,
          `${context}/inspector-${target}-${connected ? "paired" : "replacement"}`, "inspect");
      }
    }
    await page.waitFor("!S.clickHold");
    await page.evaluate(`(() => {
      S.status.hp.connected = false;
      S.status.modbus = { ...S.status.modbus, host: "fallback.fixture.invalid", enabled: true,
        connected: true, profile: "homehub", profile_basis: "fallback" };
      S._values = [{ label: "Flow sensor", value: "2.5", unit: "L/min", reg: 0x61, concept: "flow" }];
      S._modbus = [
        { off: 49, label: "Flow rate", value: 12.3, unit: "L/min", concept: "flow",
          flow_scale_unverified: true },
        { off: 30, label: "Circulation pump running", value: 1, unit: "", binary: true,
          concept: "pump_running" },
      ];
      S.insp = "flow";
      S.inspSig = null;
      S.inspHistSig = null;
      renderApp();
    })()`);
    assert.deepEqual(await page.evaluate(`(() => ({
      flowPill: document.getElementById("svFlow").textContent,
      dtPill: document.getElementById("svDt").textContent,
      pumpOn: document.getElementById("schem").classList.contains("pump-on"),
      waterFlowOn: document.getElementById("fPhe").classList.contains("on"),
      help: document.getElementById("inspBody").innerText.includes(t("mb.flow_scale_help")),
      deltas: document.getElementById("inspRows").querySelectorAll(".mb-delta").length,
    }))()`), {
      flowPill: expectedFlow, dtPill: "—", pumpOn: true, waterFlowOn: false, help: true, deltas: 0,
    }, `${context}/unverified-modbus-flow: renders provisional pill + caveat without hydraulic motion or numeric delta`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/unverified-modbus-flow`);
  } finally {
    // The last real click holds per-poll rebuilds briefly. Restore only after that production lease
    // releases, so the next fixture cannot be rendered against stale native-card markup.
    await page.waitFor("!S.clickHold");
    assert.equal(await page.evaluate(`(() => {
      const original = window.__browserNativeAltherma4Original;
      Object.assign(S, original);
      // Rendering caches describe DOM left by the fixture, not the restored logical state.
      S.inspSig = null;
      S.inspHistSig = null;
      renderApp();
      window.scrollTo(0, 0);
      delete window.__browserNativeAltherma4Original;
      return S.status === original.status && S._values === original._values &&
        S._modbus === original._modbus && S.descOpen === original.descOpen &&
        document.getElementById("inspect").classList.contains("open") === !!INSPECT[S.insp];
    })()`), true, `${context}: original status, values, disclosure and inspector DOM state must be restored`);
    await page.frame();
  }
}

async function assertHybridRoom(page, context, locale) {
  const decimal = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1, maximumFractionDigits: 1,
  });
  await page.waitFor("!S.clickHold");
  try {
    await page.evaluate(`(() => {
      window.__browserHybridRoomOriginal = { ...S };
      S.status = structuredClone(S.status);
      S.status.hp.connected = true;
      S.status.diagnostics.enabled = false;
      S.status.profile = { id: "altherma_hybrid", name: "Altherma Hybrid" };
      S.status.modbus = { ...S.status.modbus, host: "", enabled: false, connected: false };
      S.status.history = { rows: [], modbus_rows: [], env3_rows: [] };
      S._modbus = [];
      // These are the Hybrid catalog's own labels, including its default RT Temp. spelling.
      S._values = [
        { label: "I/U operation mode", value: "Heating", reg: 0x60 },
        { label: "Outlet Water Heat Exch. Temp. (R1T)", value: "35.0", unit: "°C", reg: 0x61, off: 2 },
        { label: "Outlet Water BUH Temp. (R2T)", value: "35.2", unit: "°C", reg: 0x61, off: 4 },
        { label: "Inlet water temp.(R4T)", value: "30.0", unit: "°C", reg: 0x61, off: 8 },
        { label: "RT Temp.", value: "21.5", unit: "°C", reg: 0x61, off: 12, concept: "room_temp" },
        { label: "RT setpoint", value: "22.0", unit: "°C", reg: 0x62, off: 5 },
      ];
      S.descOpen = new Set();
      S.hist = new Map();
      S.histPin = new Map();
      S.histBusy = new Set();
      S.histRequests = new Map();
      S.insp = null;
      S.inspSig = null;
      S.inspHistSig = null;
      S.scrub = null;
      S.clickHold = false;
      renderApp();
      return true;
    })()`);
    await page.frame();
    assert.deepEqual(await page.evaluate(`(() => {
      const room = document.querySelector("#schem [data-insp=room]");
      const rect = room.getBoundingClientRect();
      return {
        noSubstitute: !mbLive() && S._modbus.length === 0 &&
          !S._values.some(row => /^indoor ambient temp/i.test(row.label)),
        room: S.live.room, target: S.live.roomSet,
        visible: !document.getElementById("schem").classList.contains("no-room") &&
          getComputedStyle(room).display !== "none" && rect.width > 0 && rect.height > 0,
        roomText: document.getElementById("svRoom").textContent,
        targetText: document.getElementById("svRoomSet").textContent,
        preBuh: S.live.lwt, postBuh: S.live.r2t,
        preBuhText: document.getElementById("svLwt").textContent,
        postBuhText: document.getElementById("svR2t").textContent,
      };
    })()`), { noSubstitute: true, room: 21.5, target: 22, visible: true,
      roomText: decimal.format(21.5), targetText: decimal.format(22), preBuh: 35, postBuh: 35.2,
      preBuhText: decimal.format(35), postBuhText: decimal.format(35.2) },
    `${context}: the original Hybrid room reading and target must render without a substitute source`);

    await page.waitFor(`!document.getElementById("inspect").classList.contains("open") &&
      document.getElementById("inspect").getAnimations({subtree: true})
        .every(animation => animation.playState !== "running")`);
    await page.evaluate(`document.querySelector("#schem [data-insp=room]")
      .scrollIntoView({block: "center", behavior: "instant"}); true`);
    await page.frame();
    const point = await page.evaluate(`(() => {
      const hit = document.querySelector("#schem [data-insp=room] .sc-hitarea");
      const rect = hit.getBoundingClientRect();
      const point = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
      return {...point, target: document.elementFromPoint(point.x, point.y)
        ?.closest("[data-insp]")?.dataset.insp};
    })()`);
    assert.equal(point.target, "room", `${context}: pointer must reach the actual room hit target`);
    const {x, y} = point;
    await page.send("Input.dispatchMouseEvent", {type: "mouseMoved", x, y});
    await page.send("Input.dispatchMouseEvent",
      {type: "mousePressed", button: "left", clickCount: 1, x, y});
    await page.send("Input.dispatchMouseEvent",
      {type: "mouseReleased", button: "left", clickCount: 1, x, y});
    await page.waitFor(`S.insp === "room" && document.getElementById("inspect").classList.contains("open") &&
      document.getElementById("inspect").getAnimations({subtree: true})
        .every(animation => animation.playState !== "running")`);
    // The inspector preserves the source row's numeric text; the schematic formats it by locale.
    assert.deepEqual(await page.evaluate(`(() => ({
      label: inspCurRow(INSPECT.room)?.label,
      value: document.getElementById("inspNow").textContent,
      source: document.getElementById("inspSrc").textContent,
      expectedSource: displayReadingLabel("RT Temp.", inspCurRow(INSPECT.room)),
      substitute: !!mbForInspect("room"),
    }))()`), { label: "RT Temp.", value: "21.5 °C",
      source: await page.evaluate('displayReadingLabel("RT Temp.", inspCurRow(INSPECT.room))'),
      expectedSource: await page.evaluate('displayReadingLabel("RT Temp.", inspCurRow(INSPECT.room))'),
      substitute: false }, `${context}: a real room click must expose the original reading and its source`);
    assertLayout(await page.evaluate(layoutAudit), `${context}/inspector`);
    await assertAccessibility(page, `${context}/inspector`, { nativeTree: true });
    await captureNativeEvidence(page, `${context}/schematic`, "schem");
    await captureNativeEvidence(page, `${context}/inspector`, "inspect");

    for (const withheld of [false, true]) {
      await page.evaluate(`(() => {
        S._values = S._values.filter(row => row.label !== "RT Temp.");
        if (${withheld}) S._values.push({ label: "RT Temp.", value: null, unit: "°C",
          reg: 0x61, off: 12, concept: "room_temp" });
        renderApp();
        return true;
      })()`);
      await page.frame();
      assert.deepEqual(await page.evaluate(`(() => ({
        room: S.live.room,
        blank: document.getElementById("svRoom").textContent,
        hidden: document.getElementById("schem").classList.contains("no-room") &&
          getComputedStyle(document.querySelector("#schem [data-insp=room]")).display === "none",
        inspector: document.getElementById("inspNow").textContent,
        preBuh: S.live.lwt, postBuh: S.live.r2t,
      }))()`), { room: null, blank: "—", hidden: true, inspector: "—", preBuh: 35, postBuh: 35.2 },
      `${context}/${withheld ? "withheld" : "missing"}: no room reading must remain absent in drawing and inspector`);
      assertLayout(await page.evaluate(layoutAudit), `${context}/missing-room`);
    }
    await captureNativeEvidence(page, `${context}/missing-room`, "schem");
    assert.deepEqual(page.diagnostics, [], `${context}: room rendering and real clicks must emit no browser errors`);
  } finally {
    await page.waitFor("!S.clickHold");
    assert.equal(await page.evaluate(`(() => {
      const original = window.__browserHybridRoomOriginal;
      Object.assign(S, original);
      S.inspSig = null;
      S.inspHistSig = null;
      renderApp();
      window.scrollTo(0, 0);
      delete window.__browserHybridRoomOriginal;
      return S.status === original.status && S._values === original._values &&
        S._modbus === original._modbus && S.descOpen === original.descOpen &&
        document.getElementById("inspect").classList.contains("open") === !!INSPECT[S.insp];
    })()`), true, `${context}: the original source and inspector state must be restored`);
    await page.frame();
  }
}

async function assertHistoryReadouts(page, context) {
  // Use the shipped chart builders and delegated touch/keyboard wiring inside the same clipping
  // surface as an expanded value row. Synthetic rings keep this independent of device history.
  await page.evaluate(`(() => {
    window.__browserHistoryOriginal = { status:S.status, hist:S.hist, histPin:S.histPin,
      histHidden:S.histHidden,scrub:S.scrub,live:S.live,values:S._values,modbus:S._modbus };
    S.status = structuredClone(S.status);
    S.hist = new Map(); S.histPin = new Map(); S.histHidden = new Map(); S.scrub = null; S.live = null;
    S._values = []; S._modbus = [];
    const host = document.createElement("div");
    host.id = "browserHistoryFixture"; host.className = "vdesc-inner";
    // Keep the native finger stationary vertically as readouts grow; a fixture appended at the
    // document tail would invoke browser scroll anchoring and turn a horizontal drag into pan-y.
    host.style.cssText = "position:fixed;top:24px;left:50%;transform:translateX(-50%);" +
      "width:calc(100% - 32px);max-width:800px;z-index:10000;background:var(--bg)";
    document.body.appendChild(host);
    wireTrendScrub(host);
    window.__browserHistoryEvents = [];
    for (const type of ["pointerdown","pointermove","pointerup","pointercancel","lostpointercapture"])
      host.addEventListener(type,event => {
        window.__browserHistoryEvents.push({type,x:event.clientX,y:event.clientY,pointer:event.pointerType});
        window.__browserHistoryEvents = window.__browserHistoryEvents.slice(-12);
      });
    window.__browserHistoryRender = () => {
      const id = host.dataset.hist;
      host.innerHTML = '<div class="vdesc-body" style="margin:0;transform:none">' +
        (id === ENV3_COMBINED_ID ? env3HistHtml() : histHtml(id, id === "dhw_tank" ? "°C" : "", id)) + '</div>';
    };
    return true;
  })()`);
  await page.send("Page.bringToFront");
  await page.send("Emulation.setTouchEmulationEnabled", { enabled:true });
  try {
    for (const id of ["dhw_tank", "valve_dhw", "smart_grid_mode", "env3_combined"]) {
      await page.evaluate(`(() => {
        const id = ${JSON.stringify(id)}, end = Date.parse("2026-08-12T10:00:00Z") / 1000;
        const ring = (v, unit = "°C") => ({at:Date.now(),gen:1,dt:300,b0:100,
          t0:end - 5700,unit,held:[],v});
        S.hist.clear(); S.histPin.clear(); S.histHidden.clear(); S.scrub = null;
        S.status.hp = { ...(S.status.hp || {}), connected:true };
        S.status.modbus = { ...(S.status.modbus || {}), enabled:true, connected:true, host:"192.0.2.10", port:502, unit_id:1 };
        S.status.history = {rows:[{id,label:id}],modbus_rows:[{id,label:id}],env3_rows:[]};
        S.status.uptime_s = 36000;
        S.status.ntp = {synced:true,time:"2026-08-12T10:00:00Z"};
        S._values = id === "valve_dhw" ? [{concept:"valve_dhw",binary:true,value:"1"}]
          : id === "smart_grid_mode" ? [
              {binary_semantic:"smart_grid_contact_1",binary:true,value:"1"},
              {binary_semantic:"smart_grid_contact_2",binary:true,value:"0"},
            ] : [];
        S._modbus = id === "valve_dhw" ? [{history:"valve_dhw",binary:true,value:"1"}]
          : id === "smart_grid_mode" ? [{off:56,enum:"smart_grid_mode",value:2}] : [];
        if (id === ENV3_COMBINED_ID) {
          S.status.history.rows = []; S.status.history.modbus_rows = [];
          S.status.history.env3_rows = ENV3_COMBINED_SERIES.map(s => ({id:s.id,label:s.id}));
          S.status.env3 = {supported:true,enabled:true,fresh:true,
            temperature_c:21.5,humidity_pct:48,pressure_hpa:1007};
          for (const [index,s] of ENV3_COMBINED_SERIES.entries())
            S.hist.set(histCacheKey(s.id,"env3"),ring(Array.from({length:20},(_,i) =>
              i === 7 && index === 1 ? null : [205 + i,500 - i,10050 + i][index]),["°C","%","hPa"][index]));
        } else {
          const values = Array.from({length:20},(_,i) => id === "dhw_tank" ? 480 - i
            : id === "smart_grid_mode" ? (i % 4) * 10 : i < 10 ? 0 : 10);
          S.hist.set(id,ring(values.map((v,i) => id === "dhw_tank" && i === 7 ? null : v),id === "dhw_tank" ? "°C" : ""));
          S.hist.set(histCacheKey(id,"modbus"),ring(values.map(v => id === "dhw_tank" ? v + 2 : v),
            id === "dhw_tank" ? "°C" : ""));
        }
        document.getElementById("browserHistoryFixture").dataset.hist = id;
        window.__browserHistoryRender();
        document.getElementById("browserHistoryFixture").scrollIntoView({block:"center",behavior:"instant"});
        return true;
      })()`);
      const idleLayout = await page.evaluate(`(() => {
        const host = document.getElementById("browserHistoryFixture");
        const plot = host.querySelector("[data-hist]");
        const anchor = host.querySelector(".vhist-legend") || host.querySelector(".vhist-head");
        const axis = host.querySelector(".vhist-axis");
        const p = plot.getBoundingClientRect(), a = anchor.getBoundingClientRect();
        const ax = axis.getBoundingClientRect(), hr = host.getBoundingClientRect();
        const grids = [...plot.querySelectorAll(".vhist-grid")].map(el => el.getBoundingClientRect())
          .sort((x, y) => x.top - y.top);
        const yLabels = [...host.querySelectorAll(".vhist-y-label")].map(el => {
          const r = el.getBoundingClientRect(), st = getComputedStyle(el);
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom,
            mid: (r.top + r.bottom) / 2, cls: el.className,
            opacity: st.opacity, fontSize: parseFloat(st.fontSize) };
        }).sort((x, y) => x.top - y.top);
        return {
          noReserve: host.querySelector(".vhist-reserve") === null,
          topGap: p.top - a.bottom,
          plotHeight: p.height,
          hasYCol: host.querySelector(".vhist-y") !== null,
          plotHasNoYLabels: plot.querySelectorAll(".vhist-y-label").length === 0,
          gridCount: grids.length,
          yCount: yLabels.length,
          yOverlap: yLabels.some((r, k) => k > 0 && r.top < yLabels[k - 1].bottom - 0.5),
          yLeftOfPlot: yLabels.every(r => r.right <= p.left - 2 && r.left >= hr.left - 1),
          yAlignedVert: yLabels.every(r => r.top >= p.top - 1 && r.bottom <= p.bottom + 1),
          yMatchesGrid: grids.length === yLabels.length && yLabels.every((r, k) => {
            const gMid = (grids[k].top + grids[k].bottom) / 2;
            return Math.abs(r.mid - gMid) <= 1.5;
          }),
          yReadable: yLabels.every(r => r.opacity === "1" && r.fontSize >= 11),
          axisAligned: Math.abs(ax.left - p.left) < 1.5 && Math.abs(ax.right - p.right) < 1.5,
          envTempScale: yLabels.every(r => r.cls.includes("env-temperature")),
        };
      })()`);
      assert.equal(idleLayout.noReserve, true, `${context}/${id}: no hidden reservation strip may inflate idle height`);
      assert.ok(idleLayout.topGap >= 0 && idleLayout.topGap <= 16,
        `${context}/${id}: idle gap above plot must stay compact (got ${idleLayout.topGap})`);
      assert.equal(idleLayout.plotHasNoYLabels, true, `${context}/${id}: no Y-scale labels may sit inside .vhist-plot`);
      assert.equal(idleLayout.axisAligned, true, `${context}/${id}: lower time axis must align horizontally with plot`);
      if (["dhw_tank", "env3_combined"].includes(id)) {
        assert.ok(Math.abs(idleLayout.plotHeight - 88) < 1.5,
          `${context}/${id}: numeric plot height must be 88px (got ${idleLayout.plotHeight})`);
        assert.equal(idleLayout.hasYCol, true, `${context}/${id}: numeric plot must render left .vhist-y column`);
        assert.ok(idleLayout.gridCount >= 2 && idleLayout.yCount === idleLayout.gridCount,
          `${context}/${id}: numeric plots must render >= 2 dotted Y gridlines with matching labels`);
        assert.equal(idleLayout.yOverlap, false, `${context}/${id}: Y-scale labels must not overlap`);
        assert.equal(idleLayout.yLeftOfPlot, true, `${context}/${id}: Y-scale labels must sit cleanly to the left of the plot`);
        assert.equal(idleLayout.yAlignedVert, true, `${context}/${id}: Y-scale labels must stay vertically within plot bounds`);
        assert.equal(idleLayout.yMatchesGrid, true, `${context}/${id}: Y-scale labels must align vertically with dotted gridlines`);
        assert.equal(idleLayout.yReadable, true, `${context}/${id}: Y-scale labels must render at full opacity and readable size`);
        if (id === "env3_combined")
          assert.equal(idleLayout.envTempScale, true, `${context}/${id}: default ENV III Y-scale tracks temperature`);
      } else {
        assert.equal(idleLayout.hasYCol, false, `${context}/${id}: categorical timelines must remain full-width without .vhist-y`);
      }
      const point = async (fraction) => page.evaluate(`(() => {
        const plot = document.querySelector("#browserHistoryFixture [data-hist]");
        const r = plot.getBoundingClientRect();
        return {x:r.left + r.width * ${fraction},y:r.top + r.height / 2};
      })()`);
      const touch = async (type, position) => {
        await page.send("Input.dispatchTouchEvent", {
          type, touchPoints:position ? [{...position,id:1,radiusX:1,radiusY:1,force:1}] : [],
        });
        // Native touch movement can be coalesced until the compositor's next frame. A real finger
        // supplies successive frames; sending one jump and then only polling can leave a pending
        // movement (or one inside platform touch slop) without any pointermove for the UI to read.
        await page.evaluate("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
      };
      const waitForTime = async (fraction, phase) => {
        try {
          await page.waitFor(`(() => {
            const host=document.getElementById("browserHistoryFixture"),plot=host.querySelector("[data-hist]");
            const i=scrubIndex(plot,plot.getBoundingClientRect().left + plot.clientWidth * ${fraction});
            return host.querySelector(".vhist-time.vhist-live").textContent === scrubTime(historyView(plot.dataset.hist),i);
          })()`);
        } catch (error) {
          const state = await page.evaluate(`(() => {
            const host=document.getElementById("browserHistoryFixture"),plot=host.querySelector("[data-hist]");
            const r=plot.getBoundingClientRect(),time=host.querySelector(".vhist-time.vhist-live");
            const i=scrubIndex(plot,r.left + plot.clientWidth * ${fraction});
            return {id:plot.dataset.hist,scrub:S.scrub,actual:time.textContent,hidden:time.hidden,
              expected:scrubTime(historyView(plot.dataset.hist),i),sample:i,
              plot:{left:r.left,top:r.top,width:r.width,height:r.height},events:window.__browserHistoryEvents};
          })()`);
          throw new Error(`${context}/${id}/${phase}/${fraction}: native touch selection did not reach its sample; ` +
            `${JSON.stringify(state)}; ${error.message}`);
        }
      };
      const start = await point(0.2);
      await touch("touchStart", start);
      await touch("touchEnd");
      assert.equal(await page.evaluate(`S.histPin.has(${JSON.stringify(id)})`),true,
        `${context}/${id}: a real touch release pins its selected sample`);
      await page.evaluate("window.__browserHistoryRender(); true");
      const baseline = await page.evaluate(`(() => {
        const host = document.getElementById("browserHistoryFixture");
        const p = host.querySelector("[data-hist]").getBoundingClientRect();
        return {top:p.top + scrollY,height:p.height,
          tip:host.querySelector(".vhist-tip.vhist-pinned").textContent,
          time:host.querySelector(".vhist-time.vhist-pinned").textContent,
          timeTop:host.querySelector(".vhist-time.vhist-pinned").getBoundingClientRect().top + scrollY};
      })()`);
      if(["dhw_tank","env3_combined"].includes(id))
        assert.equal(baseline.tip.includes(baseline.time),false,
          `${context}/${id}: pinned measurement time belongs on the axis rather than in the bubble`);
      // Start far from the preceding tap so this is unambiguously a new drag rather than a second
      // tap. Its first destination also clears movement slop on narrow phone plots.
      let finger = await point(0.9);
      await touch("touchStart", finger);
      await waitForTime(0.9,"start");
      assert.equal(await page.evaluate("S.scrub"),id,`${context}/${id}: touchstart owns the active scrub`);
      const overlaps = {tip:false,time:false};
      for (const fraction of [0.35,0.25,0.2,0.8,1,0]) {
        const destination = await point(fraction);
        const steps = Math.min(8,Math.max(3,Math.ceil(Math.abs(destination.x-finger.x)/48)));
        for (let step=1;step<=steps;step++)
          await touch("touchMove",{x:finger.x+(destination.x-finger.x)*step/steps,y:destination.y});
        finger = destination;
        await waitForTime(fraction,"move");
        const state = await page.evaluate(`(() => {
          const host = document.getElementById("browserHistoryFixture");
          const plot = host.querySelector("[data-hist]");
          const pin = host.querySelector(".vhist-tip.vhist-pinned"), live = host.querySelector(".vhist-tip.vhist-live");
          const pinTime = host.querySelector(".vhist-time.vhist-pinned"), liveTime = host.querySelector(".vhist-time.vhist-live");
          const rect = el => {const r=el.getBoundingClientRect();return {left:r.left,right:r.right,
            top:r.top + scrollY,bottom:r.bottom + scrollY,height:r.height,width:r.width};};
          const p=rect(plot), a=rect(pin), b=rect(live), c=rect(pinTime), d=rect(liveTime), ax=rect(host.querySelector(".vhist-axis")), clip=rect(host);
          const layer = el => parseInt(getComputedStyle(el).zIndex) || 0;
          const foreground = (el,behind) => layer(el)>layer(behind) &&
            /^rgb\\(/.test(getComputedStyle(el).backgroundColor) && getComputedStyle(el).opacity === "1";
          const view=historyView(plot.dataset.hist,plot.dataset.source || "");
          const i=scrubIndex(plot,plot.getBoundingClientRect().left + plot.clientWidth * ${fraction});
          const valuesAligned = (el, expected) => {
            const values = [...el.querySelectorAll(".vhist-tip-rows > span:nth-child(even)")];
            return values.length === expected && values.every(value =>
              Math.abs(rect(value).left-rect(values[0]).left)<1 && getComputedStyle(value).textAlign === "left");
          };
          return {visible:!live.hidden && !liveTime.hidden && a.height > 0 && b.height > 0,
            valuesAligned:valuesAligned(pin,3) && valuesAligned(live,i === 7 ? 2 : 3),
            overlap:a.right > b.left && b.right > a.left, timeOverlap:c.right>d.left && d.right>c.left,
            shared:Math.abs(a.bottom-b.bottom)<1,
            sameAxis:Math.abs(c.top-d.top)<2 && Math.abs(ax.top-c.top)<2 && Math.abs(ax.top-d.top)<2,
            tipFront:foreground(live,pin),
            timeFront:foreground(liveTime,pinTime) && layer(pinTime)>layer(host.querySelector(".vhist-axis")) &&
              /^rgb\\(/.test(getComputedStyle(pinTime).backgroundColor) && getComputedStyle(pinTime).opacity === "1",
            abovePlot:a.bottom <= p.top - 8 && b.bottom <= p.top - 8,
            plotTop:p.top,plotHeight:p.height,pin:pin.textContent,pinTime:pinTime.textContent,
            axisTime:liveTime.textContent,expectedTime:scrubTime(view,i),
            selectedTimeInBubble:!STATE_HIST[plot.dataset.hist] && live.textContent.includes(scrubTime(view,i)),
            axisBelow:c.top >= p.bottom + 4 && d.top >= p.bottom + 4, pinTimeTop:c.top,
            inside:[a,b,c,d].every(r=>r.left >= clip.left - 1 && r.right <= clip.right + 1 && r.top >= clip.top - 1 && r.bottom <= clip.bottom + 1),
            bounds:{pin:a,live:b,pinTime:c,liveTime:d,clip},
            cross:!plot.querySelector(".vhist-cross.vhist-pinned").hidden};
        })()`);
        const label = `${context}/${id}/${fraction}`;
        assert.equal(state.visible,true,`${label}: both selected readouts remain available`);
        assert.equal(state.shared,true,`${label}: both bubbles share one compact row`);
        assert.equal(state.tipFront,true,`${label}: the opaque moving bubble must cover the pinned bubble`);
        assert.equal(state.timeFront,true,`${label}: the opaque moving time must cover the pinned time`);
        assert.equal(state.sameAxis,true,`${label}: both times share one lower axis row`);
        overlaps.tip ||= state.overlap; overlaps.time ||= state.timeOverlap;
        assert.equal(state.abovePlot,true,`${label}: both bubbles must remain above the curve`);
        assert.equal(state.inside,true,`${label}: neither readout nor time may be clipped: ${JSON.stringify(state.bounds)}`);
        assert.equal(state.axisBelow,true,`${label}: both selected times remain below the curve`);
        assert.ok(Math.abs(state.pinTimeTop-baseline.timeTop)<1,`${label}: showing or moving a preview must not move the pinned time: ${JSON.stringify({baseline,state:state.bounds})}`);
        assert.equal(state.axisTime,state.expectedTime,`${label}: the axis follows the selected sample`);
        assert.equal(state.selectedTimeInBubble,false,`${label}: measurement tooltips contain values, with time on the axis`);
        if(id === "env3_combined")
          assert.equal(state.valuesAligned,true,`${label}: measured values share a left-aligned column`);
        assert.equal(state.pin,baseline.tip,`${label}: movement must preserve the pinned reading`);
        assert.equal(state.pinTime,baseline.time,`${label}: movement must preserve its pinned instant`);
        assert.equal(state.cross,true,`${label}: the pinned crosshair remains visible`);
        assert.ok(Math.abs(state.plotTop-baseline.top)<1,`${label}: tooltip height must not move the plot`);
        assert.equal(state.plotHeight,baseline.height,`${label}: tooltip height must not stretch the plot`);
        if(fraction === 0.35)
          await captureNativeEvidence(page,`${context}/${id}/comparison`,"browserHistoryFixture");
        if(fraction === 0.2)
          await captureNativeEvidence(page,`${context}/${id}/overlap`,"browserHistoryFixture");
      }
      assert.deepEqual(overlaps,{tip:true,time:true},`${context}/${id}: native gestures must exercise both overlapping bubbles and times`);
      await captureNativeEvidence(page,`${context}/${id}`,"browserHistoryFixture");
      await touch("touchCancel");
      assert.equal(await page.evaluate(`(() => {
        const host = document.getElementById("browserHistoryFixture");
        return host.querySelector(".vhist-tip.vhist-live").hidden && host.querySelector(".vhist-time.vhist-live").hidden &&
          !host.querySelector(".vhist-tip.vhist-pinned").hidden && !host.querySelector(".vhist-time.vhist-pinned").hidden;
      })()`),true,`${context}/${id}: cancelling removes only the moving readout and its time`);
      assert.equal(await page.evaluate(`document.querySelector("#browserHistoryFixture .vhist-time.vhist-pinned").getBoundingClientRect().top + scrollY`),
        baseline.timeTop,`${context}/${id}: hiding the preview preserves the pinned time position`);
      await page.evaluate('document.querySelector("#browserHistoryFixture [data-hist]").focus(); true');
      await page.key("End",{code:"End",keyCode:35});
      assert.equal(await page.evaluate(`(() => {
        const host=document.getElementById("browserHistoryFixture"),plot=host.querySelector("[data-hist]");
        return !host.querySelector(".vhist-time.vhist-live").hidden &&
          host.querySelector(".vhist-time.vhist-live").textContent === scrubTime(historyView(plot.dataset.hist),scrubCount(plot)-1);
      })()`),true,`${context}/${id}: keyboard selection updates the same axis time`);
      await page.evaluate('document.querySelector("#browserHistoryFixture [data-hist]").blur(); true');
      if (["dhw_tank","env3_combined"].includes(id)) {
        const legend = await page.evaluate(`(() => {
          const host=document.getElementById("browserHistoryFixture"),id=host.dataset.hist;
          const sources=id === "dhw_tank" ? ["x10a","modbus"]
            : ["env3_temperature","env3_humidity","env3_pressure"];
          const pathClass={modbus:"mb",env3_humidity:"env-humidity",env3_pressure:"env-pressure"};
          const rings=JSON.stringify(Array.from(S.hist));
          const button=source=>host.querySelector('[data-hist-series="' + source + '"]');
          const initialActive=sources.every(source => button(source).getAttribute("aria-pressed") === "true" && !button(source).disabled);
          let gapBehavior=true;
          let auxBehavior=true;
          if (id === "dhw_tank") {
            const axisClean=!host.querySelector(".vhist-axis .vhist-gap, .vhist-axis .vhist-idle");
            scrubMove(host.querySelector("[data-hist]"), 7);
            const dualGapTip=host.querySelector(".vhist-tip.vhist-live");
            const dualOmitsMissing=!dualGapTip.hidden &&
              dualGapTip.textContent.includes("Modbus") && !dualGapTip.textContent.includes("X10A");
            button("modbus").click(); window.__browserHistoryRender();
            scrubMove(host.querySelector("[data-hist]"), 7);
            const soleGapTip=host.querySelector(".vhist-tip.vhist-live");
            const soleGapTime=host.querySelector(".vhist-time.vhist-live");
            const soleHidesEmptyTip=soleGapTip.hidden && !soleGapTime.hidden;
            button("modbus").click(); window.__browserHistoryRender();
            gapBehavior=axisClean && dualOmitsMissing && soleHidesEmptyTip;

            const xRing=S.hist.get("dhw_tank"), mbAuxKey=histCacheKey("smart_grid_mode","modbus"),
              mbRing=S.hist.get(histCacheKey("dhw_tank","modbus"));
            const sgV=Array.from({length:20},(_,i) => i >= 2 && i < 5 ? 20 : 0);
            S.hist.set("smart_grid_mode",{...xRing,unit:"",held:[],v:sgV});
            S.hist.set(mbAuxKey,{...mbRing,unit:"",held:[],v:sgV,refreshFailed:true});
            window.__browserHistoryRender();
            const boostLegend = () => [...host.querySelectorAll(".vhist-legend .vhist-legend-boost")];
            const noRetainedText = !(host.querySelector(".vhist-legend")?.textContent || "").includes(t("hist.retained"));
            const bothBoostShown = boostLegend().length === 2 &&
              boostLegend().some(el => el.textContent.includes("Modbus")) &&
              boostLegend().some(el => el.textContent.includes("X10A"));
            button("modbus").click(); window.__browserHistoryRender();
            const modbusHidden = boostLegend().length === 1 &&
              !boostLegend().some(el => el.textContent.includes("Modbus")) &&
              boostLegend().some(el => el.textContent.includes("X10A")) &&
              !host.querySelector(".vhist-phase-boost.vhist-phase-outline");
            button("modbus").click(); window.__browserHistoryRender();
            const modbusRestored = boostLegend().length === 2 &&
              !!host.querySelector(".vhist-phase-boost.vhist-phase-outline");
            S.hist.delete("smart_grid_mode"); S.hist.delete(mbAuxKey);
            window.__browserHistoryRender();
            auxBehavior = noRetainedText && bothBoostShown && modbusHidden && modbusRestored;
          }
          let yScaleSwitch = true;
          if (id === "env3_combined") {
            const hasYCls = (cls) => host.querySelectorAll(".vhist-y-label." + cls).length >= 2 &&
              [...host.querySelectorAll(".vhist-y-label")].every((el) => el.classList.contains(cls));
            const tempFirst = hasYCls("env-temperature");
            button("env3_temperature").click(); window.__browserHistoryRender();
            const humSecond = hasYCls("env-humidity");
            button("env3_humidity").click(); window.__browserHistoryRender();
            const pressThird = hasYCls("env-pressure");
            button("env3_temperature").click(); button("env3_humidity").click(); window.__browserHistoryRender();
            yScaleSwitch = tempFirst && humSecond && pressThird && hasYCls("env-temperature");
          }
          const changed=[];
          for (const source of sources.slice(1)) {
            const name=historyView(id).series.find(s=>s.source === source).name;
            button(source).click(); window.__browserHistoryRender();
            const plot=host.querySelector("[data-hist]");
            scrubMove(plot,+plot.dataset.n - 1);
            const cls=pathClass[source];
            changed.push(button(source).getAttribute("aria-pressed") === "false" && !button(source).disabled &&
              !host.querySelector(".vhist-line." + cls) && !host.querySelector(".vhist-area." + cls) &&
              !host.querySelector(".vhist-tip.vhist-pinned").textContent.includes(source === "modbus" ? "Modbus" : name) &&
              Array.from(host.querySelectorAll('.vhist-mark.vhist-live[data-source="' + source + '"]')).every(mark=>mark.hidden));
          }
          const last=sources[0],hidden=JSON.stringify(Array.from(S.histHidden.get(id)));
          const protectedLast=button(last).disabled && button(last).getAttribute("aria-pressed") === "true";
          button(last).click(); window.__browserHistoryRender();
          const unchanged=JSON.stringify(Array.from(S.histHidden.get(id))) === hidden;
          for (const source of sources.slice(1)) {button(source).click();window.__browserHistoryRender();}
          const beforePoll=button(sources[1]);
          beforePoll.focus(); S.clickHold=false;
          setHtml(host.id,host.innerHTML + "<!-- changed poll -->");
          const pollFocus=button(sources[1]) !== beforePoll && document.activeElement === button(sources[1]);
          return {initialActive,gapBehavior,auxBehavior,yScaleSwitch,hidden:changed.every(Boolean),protectedLast,unchanged,
            pollFocus,
            restored:sources.every(source=>button(source).getAttribute("aria-pressed") === "true" && !button(source).disabled) &&
              sources.slice(1).every(source=>!!host.querySelector(".vhist-line." + pathClass[source])),
            ringsUnchanged:JSON.stringify(Array.from(S.hist)) === rings};
        })()`);
        assert.deepEqual(legend,{initialActive:true,gapBehavior:true,auxBehavior:true,yScaleSwitch:true,hidden:true,protectedLast:true,unchanged:true,pollFocus:true,restored:true,ringsUnchanged:true},
          `${context}/${id}: legend clicks hide and restore independent series while retaining the final curve and source history`);
      } else {
        const stateLegend = await page.evaluate(`(() => {
          const host=document.getElementById("browserHistoryFixture"),id=host.dataset.hist;
          const rings=JSON.stringify(Array.from(S.hist));
          const rect=el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,
            top:r.top+scrollY,bottom:r.bottom+scrollY,height:r.height,width:r.width};};
          const plot=host.querySelector("[data-hist]");
          scrubMove(plot,+plot.dataset.n - 1);
          const liveTipEl=host.querySelector(".vhist-tip.vhist-live"),singlePlot=rect(plot),liveTip=rect(liveTipEl),clip=rect(host);
          const axis=rect(host.querySelector(".vhist-axis")),pinTime=rect(host.querySelector(".vhist-time.vhist-pinned"));
          const labels=[...host.querySelectorAll(".vhist-tip.vhist-live .vhist-tip-label")].map(el=>el.textContent);
          const initial={
            axisClean:!host.querySelector(".vhist-axis .vhist-gap, .vhist-axis .vhist-idle"),
            singleX10aTrack:host.querySelectorAll(".vhist-state-track").length === 1 &&
              !!host.querySelector(".vhist-state-track.x10a") && !host.querySelector(".vhist-state-track.modbus") &&
              !host.querySelector(".vhist-state-lane-label"),
            compactHeight:Math.abs(singlePlot.height - 14) < 1.5,
            sharedScale:Math.abs(axis.top - pinTime.top) < 2,
            noSourceToggles:host.querySelectorAll("[data-hist-series]").length === 0,
            singleTip:labels.length === 0 && !liveTipEl.textContent.includes("X10A") && !liveTipEl.textContent.includes("Modbus"),
            abovePlot:liveTip.bottom <= singlePlot.top - 8,
            inside:liveTip.left >= clip.left - 1 && liveTip.right <= clip.right + 1,
          };
          const prevValues=S._values, prevModbus=S._modbus;
          S._values=[]; S._modbus=[]; window.__browserHistoryRender();
          const emptyPlot=host.querySelector("[data-hist]");
          scrubMove(emptyPlot,+emptyPlot.dataset.n - 1);
          const emptyCapHidesTip=host.querySelector(".vhist-tip.vhist-live").hidden &&
            !host.querySelector(".vhist-time.vhist-live").hidden;
          S._values=prevValues; S._modbus=prevModbus;
          const prevHp={...S.status.hp};
          S.status.hp={...prevHp,connected:false};
          window.__browserHistoryRender();
          const mbPlot=host.querySelector("[data-hist]");
          scrubMove(mbPlot,+mbPlot.dataset.n - 1);
          const modbusFallback={
            singleModbusTrack:host.querySelectorAll(".vhist-state-track").length === 1 &&
              !!host.querySelector(".vhist-state-track.modbus") && !host.querySelector(".vhist-state-track.x10a"),
            modbusBadge:!!host.querySelector(".vhist-source.mb") && host.querySelectorAll("[data-hist-series]").length === 0,
            modbusTipVisible:!host.querySelector(".vhist-tip.vhist-live").hidden,
          };
          S.status.hp=prevHp;
          window.__browserHistoryRender();
          return { ...initial, emptyCapHidesTip, ...modbusFallback,
            ringsUnchanged:JSON.stringify(Array.from(S.hist)) === rings };
        })()`);
        assert.deepEqual(stateLegend,{
          axisClean:true,singleX10aTrack:true,compactHeight:true,sharedScale:true,noSourceToggles:true,
          singleTip:true,abovePlot:true,inside:true,emptyCapHidesTip:true,
          singleModbusTrack:true,modbusBadge:true,modbusTipVisible:true,ringsUnchanged:true,
        },`${context}/${id}: state timeline renders X10A alone while available, falls back to Modbus when X10A is down, and shares the lower time scale`);
      }
    }
    assert.deepEqual(page.diagnostics,[],`${context}: history interactions must emit no browser errors`);
  } finally {
    await page.send("Emulation.setTouchEmulationEnabled",{enabled:false});
    await page.evaluate(`(() => {
      const original=window.__browserHistoryOriginal;
      Object.assign(S,{status:original.status,hist:original.hist,histPin:original.histPin,
        histHidden:original.histHidden,scrub:original.scrub,live:original.live,_values:original.values,_modbus:original.modbus});
      document.getElementById("browserHistoryFixture").remove();
      delete window.__browserHistoryOriginal; delete window.__browserHistoryRender; delete window.__browserHistoryEvents;
      renderApp(); window.scrollTo(0,0); return true;
    })()`);
  }
}

let browser, server;
let bodyError = null;
try {
  server = await startFixtureServer({ pageFile, projectRoot: ROOT });
  browser = await launchBrowser();
} catch (error) {
  await server?.close();
  console.error(`browser render setup: ${error.message}`);
  process.exit(2);
}
try {
  const { page } = browser;
  await page.send("Page.bringToFront");
  await page.navigate(server.url);
  try {
    await page.waitFor("typeof S !== 'undefined' && S.status && Array.isArray(S._values) && document.querySelector('#settingsCards .vgroup')");
  } catch (error) {
    const state = await page.evaluate(`({ ready: document.readyState, title: document.title,
      hasApp: typeof S !== "undefined", hasStatus: typeof S !== "undefined" && !!S.status,
      body: document.body?.innerText?.slice(0, 120) || "" })`);
    throw new Error(`${error.message}; state=${JSON.stringify(state)}; diagnostics=${page.diagnostics.join(" | ")}`);
  }
  // Every case below installs synthetic source frames. Keep automatic polling stopped when the
  // owned tab is brought forward: the real visibility handler otherwise resumes polling and
  // replaces those frames with the server's baseline in the middle of a native pointer sequence.
  // Poll cadence and visibility-resume behavior have separate production-function contract tests.
  await page.evaluate("pollStop(); window.__browserPollSchedule = pollSchedule; pollSchedule = () => {}; true");
  assert.equal(await page.evaluate(`(() => {
    const feedback = document.getElementById("toasts");
    return feedback.getAttribute("role") === "status" &&
      feedback.getAttribute("aria-live") === "polite" &&
      feedback.getAttribute("aria-atomic") === "false";
  })()`), true, "dashboard feedback must announce new notices without repeating older toasts");

  assert.deepEqual(await page.evaluate(`(async () => {
    const response = await fetch('/favicon.ico');
    const decoded = await response.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', decoded);
    return { type: response.headers.get('Content-Type'), encoding: response.headers.get('Content-Encoding'),
      sha256: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') };
  })()`), { type: "image/vnd.microsoft.icon", encoding: "gzip",
    sha256: createHash("sha256").update(fs.readFileSync(path.join(ROOT, "main/www/favicon.ico"))).digest("hex") },
  "the real browser must decode the gzip favicon to every original ICO byte");

  const browserLocales = await page.evaluate("Array.from(UI_LANGS)");
  const fileLocales = fs.readdirSync(path.join(ROOT, "main/www/locales"))
    .filter((name) => /^[a-z]{2}\.js$/.test(name)).map((name) => name.slice(0, 2));
  assert.deepEqual([...browserLocales].sort(), ["en", ...fileLocales].sort(),
    "browser coverage must follow every shipped locale catalog");

  // Exercise the complete Settings entry surface, including diagnostics-dependent rows, through
  // the same production rendering path as a device with that explicitly enabled feature.
  await page.evaluate("S.status.diagnostics.enabled = true; renderApp(); true");
  const modalTriggers = Object.freeze({
    wifiModal: "#connTile [data-edit='wifi']",
    mqttModal: "#connTile [data-edit='mqtt']",
    circulationModal: "#settingsCards [data-act='circulation']",
    gasComparisonModal: "#settingsCards [data-act='gas-comparison']",
    syslogModal: "#connTile [data-edit='syslog']",
    ntpModal: "#connTile [data-edit='ntp']",
    homehubModal: "#connTile [data-edit='homehub']",
    boardModal: "#settingsCards [data-act='board']",
    bugModal: "#footBug",
  });
  const routedModalIds = await page.evaluate("Array.from(ROUTED_MODALS)");
  assert.deepEqual(Object.keys(modalTriggers).sort(), [...routedModalIds].sort(),
    "real-browser keyboard triggers must cover every routed modal");

  let viewports = [{ name: "phone", width: 320, height: 760 },
                     { name: "desktop", width: 1200, height: 900 }];
  const vpIndex = process.argv.indexOf("--viewport");
  if (vpIndex !== -1 && process.argv[vpIndex + 1]) {
    const requested = process.argv[vpIndex + 1];
    viewports = viewports.filter((v) => v.name === requested);
    if (viewports.length === 0)
      throw new Error(`unknown viewport requested: ${requested}`);
  }
  const cumulativeOtaNotes = [
    "v1.0.3-dev.15 — Hard-reset ESP32-S3 after serial flash",
    "v1.0.3-dev.17 — Fix OTA stress HTTP handoff",
    "v1.0.3-dev.18 — Maintenance and reliability improvements.",
    "v1.0.3-dev.19 — Preserve legacy bench restore compatibility",
    "v1.0.3-dev.20 — Accept exact legacy writer evidence",
  ];
  const otaMemoryError = "Not enough memory to check for updates — retry after reboot";

  // Keep the mutation selftest fast and focused: it proves the layout assertion itself can fail,
  // while the normal invocation below owns the full locale/state/browser matrix exactly once.
  if (mutation === "root-overflow") {
    await page.viewport(viewports[0].width, viewports[0].height);
    await activateLocale(page, "en");
    await page.evaluate(`(() => { showStage("dashboard"); const style = document.createElement("style");
      style.textContent = ".app{min-width:640px!important}"; document.head.appendChild(style); })()`);
    await page.frame();
    assertLayout(await page.evaluate(layoutAudit), "selftest/root-overflow");
    throw new Error("root-overflow mutation unexpectedly survived the layout gate");
  }

  if (mutation === "modal-focus-delay") {
    await page.viewport(viewports[1].width, viewports[1].height);
    await activateLocale(page, "pl");
    await page.evaluate(`(() => {
      showStage("settings");
      writeRoute("settings", null, { replace: true, parent: null });
      openOverlay = (id) => {
        const modal = document.getElementById(id);
        modal.hidden = false;
        setTimeout(() => {
          syncModalScrollLock();
          modal.querySelector('[role="dialog"]')?.focus?.({ preventScroll: true });
        }, 75);
      };
      return true;
    })()`);
    await openModalWithKeyboard(page, "circulationModal", modalTriggers.circulationModal,
      "selftest/desktop/pl/circulationModal");
    await assertModalKeyboard(page, "circulationModal", "selftest/desktop/pl/circulationModal");
    console.log("browser modal-focus selftest passed: delayed focus and scroll lock were awaited");
  } else if (mutation === "route-hashchange-manual") {
    await page.viewport(viewports[1].width, viewports[1].height);
    await activateLocale(page, "en");
    await page.evaluate(`(() => {
      showStage("settings");
      writeRoute("settings", null, { replace: true, parent: null });
      return true;
    })()`);
    await openModalWithKeyboard(page, "circulationModal", modalTriggers.circulationModal,
      "selftest/desktop/en/circulationModal");
    await assertModalKeyboard(page, "circulationModal", "selftest/desktop/en/circulationModal");
    await page.evaluate(`(() => {
      window.__browserOtaDecision = askOtaInstall({
        current: "1.0.3-dev.14", available: "1.0.3-dev.20", available_channel: "dev"
      }, "v1.0.3-dev.20 — delayed route completion", false,
      document.getElementById("e32Chan"), "settings");
      return true;
    })()`);
    await page.waitFor(`(() => {
      const modal = document.getElementById("otaModal");
      return !modal.hidden && document.activeElement?.closest("#otaModal") !== null;
    })()`);
    await page.key("Escape", { code: "Escape", keyCode: 27 });
    await page.waitFor("document.getElementById('otaModal').hidden");
    console.log("browser route-event selftest passed: popstate and the manually released hashchange were awaited");
  } else if (mutation === "route-isolation-bypass") {
    // Keep this mutation focused on the exact route-isolation boundary. Running the complete
    // locale/viewport matrix would exercise unrelated transient dialogs before reaching the first
    // isolated modal, so a timing failure there could hide whether this mutation still has teeth.
    await page.viewport(viewports[1].width, viewports[1].height);
    await activateLocale(page, "de");
    await page.evaluate(`(() => {
      showStage("settings");
      writeRoute("settings", null, { replace: true, parent: null });
      return true;
    })()`);
    await openModalWithKeyboard(page, "circulationModal", modalTriggers.circulationModal,
      "selftest/desktop/de/circulationModal", { route: false });
    throw new Error("route-isolation-bypass mutation unexpectedly survived the route gate");
  } else if (process.argv.includes("--history-only")) {
    for (const viewport of viewports) {
      await page.viewport(viewport.width, viewport.height);
      for (const locale of browserLocales) {
        await activateLocale(page, locale);
        await assertHistoryReadouts(page, `${viewport.name}/${locale}/history`);
        console.log(`history readouts checked: ${viewport.name}/${locale}`);
      }
    }
    assert.deepEqual(page.diagnostics, [], "history states must emit no browser errors");
    console.log(`focused history rendering passed: ${browserLocales.length} locales; ${viewports.length} viewports`);
  } else if (process.argv.includes("--room-only")) {
    for (const viewport of viewports) {
      await page.viewport(viewport.width, viewport.height);
      for (const locale of browserLocales) {
        await activateLocale(page, locale);
        await page.evaluate("showStage('dashboard'); window.scrollTo(0, 0); true");
        await assertHybridRoom(page, `${viewport.name}/${locale}/hybrid-room`, locale);
        console.log(`room render checked: ${viewport.name}/${locale}`);
      }
    }
    assert.deepEqual(page.diagnostics, [], "room source states must emit no browser errors");
    console.log(`focused room rendering passed: ${browserLocales.length} locales; ${viewports.length} viewports`);
  } else if (HISTORY_MOTION_MUTATIONS.includes(mutation) ||
             process.argv.includes("--history-motion-only") || process.argv.includes("--history-motion-case")) {
    for (const viewport of viewports) {
      await page.viewport(viewport.width, viewport.height);
      await assertHistoryMotion(page, server, `${viewport.name}/history-motion`);
    }
  } else if (process.argv.includes("--cards-only")) {
    // Small prototype-parity pass for sidebar iterations. The normal invocation still owns the
    // complete locale/modal matrix and the supervisor's independent negative controls.
    const focusedViewports = viewports.flatMap(viewport => viewport.name === "phone"
      ? [viewport, { name: "phone", width: 390, height: 844 }] : [viewport]);
    for (const scheme of ["light", "dark"]) {
      await page.send("Emulation.setEmulatedMedia", { media: "screen",
        features: [{ name: "prefers-color-scheme", value: scheme }] });
      for (const viewport of focusedViewports) {
        await page.viewport(viewport.width, viewport.height);
        for (const locale of ["en", "de"]) {
          await activateLocale(page, locale);
          await page.evaluate("showStage('dashboard'); window.scrollTo(0, 0); true");
          await assertDashboardCardNavigation(page, `${viewport.name}/${locale}/card-navigation/${viewport.width}/${scheme}`, viewport);
          console.log(`card prototype checked: ${viewport.name}/${viewport.width}/${locale}/${scheme}`);
        }
      }
    }
    assert.deepEqual(page.diagnostics, [], "prototype card states must emit no browser errors");
    console.log(`focused card prototype rendering passed: 2 locales; 2 themes; ${focusedViewports.map(viewport => viewport.width).join("/")} px`);
  } else if (process.argv.includes("--setup-only")) {
    for (const viewport of viewports) await assertSetup(page, server, viewport);
  } else if (process.argv.includes("--mcp-only")) {
    for (const viewport of viewports) await assertMcpDashboard(page, server, viewport);
  } else if (process.argv.includes("--status-truth-only")) {
    for (const viewport of viewports) {
      await page.viewport(viewport.width, viewport.height);
      for (const locale of browserLocales) {
        await activateLocale(page, locale);
        await assertStatusTruth(page, `${viewport.name}/${locale}/status-truth`);
      }
    }
    assert.deepEqual(page.diagnostics, [], "status observations must emit no browser errors");
    console.log(`focused status rendering passed: ${browserLocales.length} locales; ${viewports.length} viewports`);
  } else if (process.argv.includes("--dhw-only")) {
    for (const viewport of viewports) {
      await page.viewport(viewport.width, viewport.height);
      await activateLocale(page, "en");
      await assertDhwTimeline(page, server, `${viewport.name}/dhw`, { locales: viewport.name === "phone" });
    }
    assert.deepEqual(page.diagnostics, [], "DHW timeline states must emit no browser errors");
  } else if (process.argv.includes("--diagnosis-only") || process.argv.includes("--diagnosis-layout-only")) {
    // A focused rendering pass for diagnosis-copy iterations. The default full matrix below and
    // the supervisor's independent mutation controls remain unchanged.
    for (const viewport of viewports) {
      await page.viewport(viewport.width, viewport.height);
      if (!process.argv.includes("--diagnosis-layout-only")) {
        await activateLocale(page, "en");
        await assertCyclingChart(page, server, `${viewport.name}/diagnosis/cycling`);
        await assertDhwTimeline(page, server, `${viewport.name}/diagnosis/dhw`, { locales: viewport.name === "phone" });
        await assertFaultChart(page, `${viewport.name}/diagnosis/fault/en`, viewport.name);
        await activateLocale(page, "de");
        await assertFaultChart(page, `${viewport.name}/diagnosis/fault/de`, viewport.name);
        await activateLocale(page, "en");
        await assertLivePollFullDashboard(page, server, `${viewport.name}/diagnosis/live-poll`);
      }
      for (const locale of browserLocales) {
        await activateLocale(page, locale);
        await page.evaluate("showStage('dashboard'); window.scrollTo(0, 0); true");
        await page.frame();
        await assertPlantDiagnosis(page, `${viewport.name}/${locale}/diagnosis`);
        console.log(`diagnosis render checked: ${viewport.name}/${locale}`);
      }
    }
    assert.deepEqual(page.diagnostics, [], "diagnosis states must emit no browser errors");
    console.log(`focused diagnosis rendering passed: ${browserLocales.length} locales; ${viewports.length} viewports`);
  } else {

  // Full semantic matrix: every shipped locale, both supported viewport classes, both views and
  // every routed modal receive DOM naming/colour checks and a native Chrome AX-tree inspection.
  // The same matrix dispatches real keyboard events for navigation plus dialog focus, Tab and Esc.
  // Browser History itself is locale-independent, so exercise every modal's real route once per
  // viewport and keep the remaining translated cases on the same keyboard/modal lifecycle without
  // flooding one long-lived document with hundreds of duplicate push/back transitions.
  const routedKeyboardBudget = viewports.length * routedModalIds.length;
  let routedKeyboardOpens = 0;
  let isolatedKeyboardOpens = 0;
  let nativeAltherma4Checks = 0;
  let hybridRoomChecks = 0;
  for (const viewport of viewports) {
    if (!mutation) {
      await page.viewport(viewport.width, viewport.height);
      await activateLocale(page, "en");
      await assertHistoryMotion(page, server, `${viewport.name}/history-motion`);
      // assertHistoryMotion's finally has restored the fixture and stopped its witnesses. A fast
      // viewport must now pause until its sibling is also outside temporal observation.
      await waitForHistoryContinuation(viewport.name);
    }
    // The mutation seeds one complete locale's route budget, then exercises this same assertion on
    // the first extra route. It proves the boundary without running a deliberately flooded modal
    // matrix far enough to fail first on an unrelated transient-dialog timing condition.
    let routedKeyboardOpensInViewport =
      mutation === "history-flood" ? routedModalIds.length : 0;
    await page.viewport(viewport.width, viewport.height);
    if (!mutation) {
      await activateLocale(page, "en");
      await assertLivePollFullDashboard(page, server, `${viewport.name}/live-poll`);
    }
    for (const locale of browserLocales) {
      await activateLocale(page, locale);
      await page.evaluate("showStage('dashboard'); window.scrollTo(0, 0); true");
      await page.frame();
      assertLayout(await page.evaluate(layoutAudit), `${viewport.name}/${locale}/dashboard`);
      await assertAccessibility(page, `${viewport.name}/${locale}/dashboard`, { nativeTree: true });
      await assertDashboardCardNavigation(page, `${viewport.name}/${locale}/card-navigation`, viewport);
      await assertFlowSwitchWords(page, `${viewport.name}/${locale}/flow-switch`);
      await assertPlantDiagnosis(page, `${viewport.name}/${locale}/diagnosis`);
      await assertWorkingFigure(page, `${viewport.name}/${locale}/working-figure`);
      if (locale === browserLocales[0]) {
        await assertCardValueColorConsistency(page, `${viewport.name}/${locale}/value-colors`);
      }
      if (!mutation && locale === "en") {
        await assertDhwTimeline(page, server, `${viewport.name}/${locale}/dhw`, { locales: viewport.name === "phone" });
      }
      if (!mutation && (locale === "en" || locale === "de")) {
        await assertFaultChart(page, `${viewport.name}/${locale}/fault`, viewport.name);
      }
      await assertStatusTruth(page, `${viewport.name}/${locale}/status-truth`);
      await assertNativeAltherma4(page, `${viewport.name}/${locale}/native-altherma4`, locale);
      nativeAltherma4Checks++;
      await assertHybridRoom(page, `${viewport.name}/${locale}/hybrid-room`, locale);
      hybridRoomChecks++;
      await assertHistoryReadouts(page, `${viewport.name}/${locale}/history`);

      // Firmware errors are intentionally preserved verbatim because they carry the safe next step.
      // Unlike compact progress labels, they can be a sentence. Exercise the production failure
      // path so the message appears in the persistent card rather than widening the identity line.
      await page.evaluate(`otaFail(${JSON.stringify(otaMemoryError)}); renderApp(); true`);
      await page.frame();
      assertLayout(await page.evaluate(layoutAudit), `${viewport.name}/${locale}/dashboard/ota-error`);
      await assertSymmetricBorder(page, "#otaAlertDash",
        `${viewport.name}/${locale}/dashboard/ota-error`);
      assert.equal(await page.evaluate("document.querySelector('#otaAlertDash .ota-alert-message').innerText"), otaMemoryError,
        `${viewport.name}/${locale}/dashboard/ota-error: firmware reason must remain complete`);
      assert.equal(await page.evaluate("document.getElementById('otaStat').innerText"), "",
        `${viewport.name}/${locale}/dashboard/ota-error: terminal prose must leave the meta line`);
      assert.equal(await page.evaluate(`(() => {
        const close = document.querySelector("#otaAlertDash .ota-alert-close");
        close.focus();
        const observer = new MutationObserver(() => {});
        observer.observe(document.getElementById("otaAlertDash"),
          { subtree: true, childList: true, attributes: true, characterData: true });
        renderApp();
        const mutations = observer.takeRecords().length;
        observer.disconnect();
        return mutations === 0 && document.activeElement === close &&
          document.querySelector("#otaAlertDash .ota-alert-close") === close;
      })()`), true, `${viewport.name}/${locale}/dashboard/ota-error: repaint must preserve close focus`);
      await page.key("Enter", { code: "Enter", keyCode: 13 });
      await page.waitFor("document.getElementById('otaAlertDash').hidden && document.getElementById('otaAlertSettings').hidden");

      // Crash reports are the other persistent red evidence card. Keep the same all-sided border
      // contract there instead of letting either card regress to a heavy left accent stripe.
      await page.evaluate(`(() => {
        S.status.last_crash = { reason: "panic", fault: true, coredump: false };
        renderCrashBanner();
        return true;
      })()`);
      await page.frame();
      await assertSymmetricBorder(page, "#crashBanner",
        `${viewport.name}/${locale}/dashboard/crash-error`);
      await page.evaluate("S.status.last_crash = null; renderCrashBanner(); true");

      await page.evaluate("document.getElementById('btnSettings').focus(); true");
      await page.key("Enter", { code: "Enter", keyCode: 13 });
      await page.waitFor("document.getElementById('viewSettings').classList.contains('active')");
      assertLayout(await page.evaluate(layoutAudit), `${viewport.name}/${locale}/settings`);
      await assertAccessibility(page, `${viewport.name}/${locale}/settings`, { nativeTree: true });

      for (const busy of [false, true]) {
        await page.evaluate(`S.transportUnavailable = "status"; S.transportBusy = ${busy}; renderApp(); true`);
        assert.equal(await page.evaluate(`(() => {
          const note = document.getElementById("statusSnapshot");
          return !note.hidden && note.getAttribute("role") === "status" &&
            note.innerText.includes(t("ota.snapshot_value")) &&
            note.innerText.includes(t(${JSON.stringify(busy ? "toast.busy_retry" : "toast.unreachable")})) &&
            !document.querySelector("#connTile .conn-val.ok, #connTile .conn-detail, #connTile .signal");
        })()`), true, `${viewport.name}/${locale}/settings: lost status labels every retained frame as a snapshot`);
        assertLayout(await page.evaluate(layoutAudit), `${viewport.name}/${locale}/settings/status-loss`);
        await assertAccessibility(page, `${viewport.name}/${locale}/settings/status-loss`, { nativeTree: true });
      }
      await page.evaluate('S.transportUnavailable = null; S.transportBusy = false; renderApp(); true');
      assert.equal(await page.evaluate('document.getElementById("statusSnapshot").hidden'), true,
        `${viewport.name}/${locale}/settings: fresh status removes the snapshot warning`);

      if (locale === browserLocales[0]) {
        assert.equal(await page.evaluate(`(() => {
          const progress = t("ota.pct", 31);
          otaInline(progress, { ring: true, pct: 31 });
          const live = document.getElementById("otaProgressSettings");
          const oldVisual = document.getElementById("otaStatSet");
          if (!live || !oldVisual) return false;
          const observer = new MutationObserver(() => {});
          observer.observe(live, { subtree: true, childList: true, characterData: true });
          S.otaCached = true;
          renderSettings();
          const visual = document.getElementById("otaStatSet");
          const stable = oldVisual !== visual && visual.getAttribute("aria-hidden") === "true" &&
            visual.textContent === progress && live.isConnected && live.getAttribute("role") === "status" &&
            live.textContent === progress && observer.takeRecords().length === 0;
          otaInline(t("ota.pct", 42), { ring: true, pct: 42 });
          const changed = live.textContent === t("ota.pct", 42) && observer.takeRecords().length > 0;
          observer.disconnect();
          S.otaCached = false;
          otaInline("");
          renderSettings();
          return stable && changed;
        })()`), true, `${viewport.name}/${locale}/settings: card rebuild keeps the OTA announcement stable`);
      }

      await page.evaluate(`otaFail(${JSON.stringify(otaMemoryError)}); renderApp(); true`);
      await page.frame();
      assertLayout(await page.evaluate(layoutAudit), `${viewport.name}/${locale}/settings/ota-error`);
      await assertSymmetricBorder(page, "#otaAlertSettings",
        `${viewport.name}/${locale}/settings/ota-error`);
      assert.equal(await page.evaluate("document.querySelector('#otaAlertSettings .ota-alert-message').innerText"), otaMemoryError,
        `${viewport.name}/${locale}/settings/ota-error: firmware reason must remain complete`);
      assert.equal(await page.evaluate("document.getElementById('otaStatSet').innerText"), "",
        `${viewport.name}/${locale}/settings/ota-error: terminal prose must leave the version row`);
      assert.equal(await page.evaluate(`(() => {
        const close = document.querySelector("#otaAlertSettings .ota-alert-close");
        close.focus();
        const observer = new MutationObserver(() => {});
        observer.observe(document.getElementById("otaAlertSettings"),
          { subtree: true, childList: true, attributes: true, characterData: true });
        renderApp();
        const mutations = observer.takeRecords().length;
        observer.disconnect();
        return mutations === 0 && document.activeElement === close &&
          document.querySelector("#otaAlertSettings .ota-alert-close") === close;
      })()`), true, `${viewport.name}/${locale}/settings/ota-error: repaint must preserve close focus`);
      await page.key("Enter", { code: "Enter", keyCode: 13 });
      await page.waitFor("document.getElementById('otaAlertDash').hidden && document.getElementById('otaAlertSettings').hidden");

      for (const modalId of routedModalIds) {
        const exerciseRoute = mutation === "history-flood" || locale === browserLocales[0];
        if (exerciseRoute) {
          routedKeyboardOpens++;
          routedKeyboardOpensInViewport++;
          assert.ok(routedKeyboardOpensInViewport <= routedModalIds.length,
            "real browser History transitions must stay bounded to one locale per viewport");
        } else {
          isolatedKeyboardOpens++;
        }
        await openModalWithKeyboard(page, modalId, modalTriggers[modalId],
          `${viewport.name}/${locale}/${modalId}`, { route: exerciseRoute });
        if (modalId === "gasComparisonModal" && exerciseRoute) {
          assert.deepEqual(await page.evaluate(`({
            hasEff: document.getElementById("gcGasEff") !== null,
            tag: document.getElementById("gcCurrency")?.tagName,
            options: Array.from(document.querySelectorAll("#gcCurrency option"), (o) => o.value),
          })`), {
            hasEff: false,
            tag: "SELECT",
            options: ["EUR", "CHF", "GBP", "USD", "PLN", "CZK", "SEK", "NOK", "DKK", "UAH", "JPY", "CNY"],
          }, `${viewport.name}/${locale}/gasComparisonModal: currency must be a 12-option select without efficiency input`);
        }
        assertLayout(await page.evaluate(layoutAudit), `${viewport.name}/${locale}/${modalId}`);
        await assertAccessibility(page, `${viewport.name}/${locale}/${modalId}`, { nativeTree: true });
        await assertModalKeyboard(page, modalId, `${viewport.name}/${locale}/${modalId}`,
          { route: exerciseRoute });
      }

      // The OTA decision is deliberately transient rather than routed. Render the real skipped-dev
      // history in every shipped locale and viewport so a cumulative feed cannot silently turn the
      // modal into clipped, inaccessible or single-build-only output.
      await page.evaluate(`(() => {
        window.__browserOtaDecision = askOtaInstall({
          current: "1.0.3-dev.14", available: "1.0.3-dev.20", available_channel: "dev"
        }, ${JSON.stringify(cumulativeOtaNotes.join("\n"))}, false,
        document.getElementById("e32Chan"), "settings");
        return true;
      })()`);
      await page.waitFor(`(() => {
        const modal = document.getElementById("otaModal");
        return !modal.hidden && document.activeElement?.closest("#otaModal") !== null;
      })()`);
      assert.deepEqual(await page.evaluate(`(() => ({
        title: document.getElementById("otaModalTitle").textContent,
        expectedTitle: t("ota.dialog_title"),
        changesTitle: document.querySelector("#otaModal .ota-changes-title").textContent,
        expectedChangesTitle: t("ota.changes_title"),
        version: document.getElementById("otaVersionLine").textContent,
        notes: Array.from(document.querySelectorAll("#otaChanges li"), (item) => item.textContent),
        route: location.hash,
      }))()`), {
        title: await page.evaluate(`t("ota.dialog_title")`),
        expectedTitle: await page.evaluate(`t("ota.dialog_title")`),
        changesTitle: await page.evaluate(`t("ota.changes_title")`),
        expectedChangesTitle: await page.evaluate(`t("ota.changes_title")`),
        version: "v1.0.3-dev.14 → v1.0.3-dev.20",
        notes: cumulativeOtaNotes,
        route: "#settings",
      }, `${viewport.name}/${locale}/otaModal: complete skipped-build history must render literally`);
      assertLayout(await page.evaluate(layoutAudit), `${viewport.name}/${locale}/otaModal`);
      await assertAccessibility(page, `${viewport.name}/${locale}/otaModal`, { nativeTree: true });
      await page.key("Tab", { code: "Tab", keyCode: 9 });
      assert.equal(await page.evaluate(`document.activeElement?.closest("#otaModal") !== null`), true,
        `${viewport.name}/${locale}/otaModal: Tab must remain inside the transient decision`);
      await page.key("Escape", { code: "Escape", keyCode: 27 });
      await page.waitFor("document.getElementById('otaModal').hidden");
      assert.equal(await page.evaluate("window.__browserOtaDecision"), false,
        `${viewport.name}/${locale}/otaModal: Escape must resolve the OTA decision as cancel`);
      assert.equal(await page.evaluate("document.documentElement.classList.contains('modal-open')"),
        false, `${viewport.name}/${locale}/otaModal: Escape must release scroll lock`);

      await page.key("Escape", { code: "Escape", keyCode: 27 });
      await page.waitFor("document.getElementById('viewDash').classList.contains('active')");
      console.log(`browser render checked: ${viewport.name}/${locale}`);
    }
  }

  // Reduced-motion is CSS/media behavior rather than translated content, but exercise every locale
  // and viewport anyway. Dashboard, Settings, a real dialog, progress animation and disclosure
  // transitions cover each distinct motion mechanism without duplicating every same-class modal.
  await page.reducedMotion(true);
  for (const viewport of viewports) {
    await page.viewport(viewport.width, viewport.height);
    for (const locale of browserLocales) {
      await activateLocale(page, locale);
      await page.evaluate("showStage('dashboard'); true");
      await assertReducedMotion(page, `${viewport.name}/${locale}/dashboard/reduced-motion`);
      await page.evaluate("showStage('settings'); true");
      await assertReducedMotion(page, `${viewport.name}/${locale}/settings/reduced-motion`);
      await page.evaluate("openPopupForRoute('wifiModal'); true");
      await assertReducedMotion(page, `${viewport.name}/${locale}/wifiModal/reduced-motion`, { modal: true });
      await page.evaluate("closePopupForRoute('wifiModal'); true");
    }
  }
  await page.reducedMotion(false);

  // Keep these source-frame replacements in a fresh document, separate from the navigation and
  // native Altherma 4 fixtures. Restoring S alone cannot cancel requests or callbacks from an inspector.
  let unknownActivityChecks = 0;
  for (const viewport of viewports) {
    await page.viewport(viewport.width, viewport.height);
    await page.send("Page.bringToFront");
    await page.navigate(server.url);
    await page.send("Page.bringToFront");
    await page.waitFor("typeof S !== 'undefined' && S.status && Array.isArray(S._values)");
    await page.evaluate("pollStop(); pollSchedule = () => {}; true");
    for (const locale of browserLocales) {
      await activateLocale(page, locale);
      await page.evaluate("showStage('dashboard'); window.scrollTo(0, 0); true");
      await assertUnknownCompressorActivity(page, `${viewport.name}/${locale}/unknown-activity`);
      unknownActivityChecks++;
      console.log(`browser unknown activity checked: ${viewport.name}/${locale}`);
    }
  }
  assert.equal(unknownActivityChecks, viewports.length * browserLocales.length,
    "unknown and missing outdoor inputs require every locale and viewport");

  assert.equal(routedKeyboardOpens, routedKeyboardBudget,
    "every routed modal requires one real browser History roundtrip per viewport");
  assert.equal(isolatedKeyboardOpens,
    viewports.length * (browserLocales.length - 1) * routedModalIds.length,
    "every remaining locale requires the route-isolated keyboard/modal lifecycle");
  assert.equal(nativeAltherma4Checks, viewports.length * browserLocales.length,
    "native Altherma 4 must render and open its rows in every shipped locale and viewport");
  assert.equal(hybridRoomChecks, viewports.length * browserLocales.length,
    "Hybrid room readings and their inspector must render in every shipped locale and viewport");

  assert.deepEqual(page.diagnostics, [], "real page must emit no console errors or uncaught exceptions");
  for (const viewport of viewports) {
    await assertSetup(page, server, viewport);
    await assertMcpDashboard(page, server, viewport);
  }
  console.log(`browser render gate passed: ${browser.product}; ${browserLocales.length} locales; ` +
    `${viewports.length} viewports; native AX + keyboard on dashboard/settings/all routed modals; ` +
    "connected card tabs + single-row mobile swipe/wheel navigation + native pointer/keyboard selection; " +
    "native Altherma 4 numeric metadata + localized pointer-opened accordions; " +
    "Hybrid room source + pointer-opened inspector + honest absence; " +
    "bounded real History roundtrips; reduced motion on dashboard/settings/WiFi/progress/disclosures");
  }
} catch (error) {
  bodyError = error;
  throw error;
} finally {
  try { await browser.close({ checkDiagnostics: !bodyError }); }
  finally { await server.close(); }
}
