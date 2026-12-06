// Execute every shipped public-report producer. Endpoint fixtures keep private sentinels in the
// operational routes, so requesting an unredacted route is an executable negative control.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync("main/www/js/app_state.js", "utf8");
const PRIVATE = "PRIVATE-IDENTITY-'\\n\"ü";
const PRIVATE_URL = "https://private.invalid/house/person/token/manifest.json";

function harness({ configured = true, failure = "", secure = true, extraStatus = null, log = "raw 0xA1 32B 01 02\nota: downloading <redacted> (1.2.3 -> 1.2.4, dev channel)\n", valuesPayload = '{"temperature":42.5}', valuesGate = null, withAbort = false, fetchHook = null } = {}) {
  const state = { calls: [], signals: [], copies: [], downloads: [], opens: [], selected: null };
  const elements = new Map();
  function element(tag) {
    return {
      tag, value: "", hidden: tag.endsWith("Modal") && tag !== "bugModal", disabled: false, style: {}, dataset: {}, lastChild: {},
      classList: { toggle() {}, add() {}, remove() {} },
      querySelector() { return null; },
      appendChild() {}, setAttribute() {}, focus() {}, remove() {},
      select() { state.selected = this; },
      click() { state.downloads.push({ name: this.download, blob: state.blobs.get(this.href) }); },
    };
  }
  const document = {
    body: { appendChild() {}, classList: { toggle() {}, add() {}, remove() {} } },
    documentElement: { classList: { toggle() {}, add() {}, remove() {} } },
    createElement: element,
    getElementById(id) { if (!elements.has(id)) elements.set(id, element(id)); return elements.get(id); },
    execCommand(command) {
      assert.equal(command, "copy"); state.copies.push(state.selected.value); return true;
    },
  };
  state.blobs = new Map();
  class ReportURL extends URL {
    static createObjectURL(blob) { const id = `blob:report-${state.blobs.size}`; state.blobs.set(id, blob); return id; }
    static revokeObjectURL() {}
  }
  const rawStatus = {
    wifi: { ssid: configured ? PRIVATE : "", ip: configured ? PRIVATE : "", mac: PRIVATE },
    mqtt: { broker: configured ? PRIVATE : "" },
    ntp: { server: configured ? PRIVATE : "" }, syslog: { host: configured ? PRIVATE : "" },
    ...(extraStatus || {}),
  };
  const redact = node => typeof node === "string" ? (node ? "<redacted>" : "")
    : Array.isArray(node) ? node.map(redact)
    : Object.fromEntries(Object.entries(node).map(([k, v]) => [k, redact(v)]));
  const fetch = async (url, opts) => {
    state.calls.push(url);
    state.signals.push(opts?.signal || null);
    if (fetchHook) {
      const override = await fetchHook(url, opts);
      if (override !== undefined) return override;
    }
    if (failure === "network") throw new Error("network unavailable");
    if (failure === "http") return { ok: false, status: 503, async text() { return PRIVATE; } };
    if (url.startsWith("/values") && valuesGate) {
      if (opts?.signal) {
        await new Promise((resolve, reject) => {
          if (opts.signal.aborted) { reject(new Error("aborted")); return; }
          const onAbort = () => reject(new Error("aborted"));
          opts.signal.addEventListener("abort", onAbort, { once: true });
          valuesGate.promise.then(() => { opts.signal.removeEventListener("abort", onAbort); resolve(); });
        });
      } else {
        await valuesGate.promise;
      }
    }
    const redacted = url.includes("redact=1");
    const payload = url.startsWith("/status") ? JSON.stringify(redacted ? redact(rawStatus) : rawStatus)
      : url.startsWith("/ota/status") ? JSON.stringify({ effective_manifest_url: redacted ? "<redacted>" : PRIVATE_URL,
          effective_firmware_base_url: redacted ? "<redacted>" : PRIVATE_URL })
      : url.startsWith("/diag") ? (redacted ? log : PRIVATE + "\n" + log)
      : valuesPayload;
    return { ok: true, status: 200, async text() { return payload; } };
  };
  const context = vm.createContext({ document, fetch, URL: ReportURL, URLSearchParams, Blob,
    ...(withAbort ? { AbortController } : {}),
    location: { hash: "" },
    $: id => document.getElementById(id), t: key => key,
    window: { isSecureContext: secure, open: (...args) => state.opens.push(args) },
    navigator: { clipboard: { async writeText(text) { state.copies.push(text); } } },
    setTimeout() {}, console,
  });
  vm.runInContext(source + "\nglobalThis.api = { S, copyDiagnostics, collectBugReport, openBug, closeBug, bugPrepare };", context);
  context.api.S.stage = "settings";
  context.api.S.status = { version: "1.2.3", platform: "esp32s3", app_elf_sha256: "abc123",
    wifi: rawStatus.wifi, ntp: { ...rawStatus.ntp, time: "2026-10-10T00:00:00Z" },
    last_crash: { reason: "panic", fault: true, coredump: true, task: "httpd", pc: "0x40001234",
      backtrace: ["0x40001234", "0x40004321"] },
  };
  return { state, document, api: context.api, fetch };
}

function assertPrivateAbsent(text) {
  assert.ok(!text.includes(PRIVATE), "private operational identity escaped into a public report");
  assert.ok(!text.includes("PRIVATE-HVAC"), "unknown MQTT HVAC text escaped into a public report");
  assert.ok(!text.includes(PRIVATE_URL), "effective private OTA override escaped into a public report");
}

for (const configured of [true, false]) for (const secure of [true, false]) {
  const h = harness({ configured, secure });
  // Confirm the fixtures would expose a bypass. These reads never happen in the producer itself.
  assert.ok((await (await h.fetch("/diag")).text()).includes(PRIVATE));
  assert.ok((await (await h.fetch("/ota/status")).text()).includes(PRIVATE_URL));
  h.state.calls.length = 0;
  await h.api.copyDiagnostics();
  assert.deepEqual(h.state.calls, ["/diag?redact=1"]);
  assertPrivateAbsent(h.state.copies.at(-1));
  assert.match(h.state.copies.at(-1), /raw 0xA1 32B 01 02/);
  assert.match(h.state.copies.at(-1), /1\.2\.3 -> 1\.2\.4, dev channel/);
  assert.match(h.state.copies.at(-1), /reset: panic/);
  h.state.calls.length = 0;
  const report = await h.api.collectBugReport(); // real producer, never a test stub
  assert.equal(report.failed, false);
  assertPrivateAbsent(report.text);
  assert.deepEqual(h.state.calls, ["/status?redact=1", "/values", "/ota/status?redact=1", "/diag?verbose=1&redact=1"]);
  assert.ok(!h.state.calls.some(url => url.startsWith("/coredump")));
  if (!configured) assert.match(report.text, /"broker":""/);
  h.document.getElementById("bugWhat").value = "Observed a reboot";
  await h.api.bugPrepare(); // display, clipboard and Markdown download all use the production flow
  const displayed = h.document.getElementById("bugText").value;
  assertPrivateAbsent(displayed);
  await h.document.getElementById("bugCopy").onclick();
  assert.equal(h.state.copies.at(-1), displayed);
  assert.equal(h.state.opens.length, 1);
  assert.ok(!h.state.opens[0][0].includes(encodeURIComponent(PRIVATE)));
  h.document.getElementById("bugDownload").onclick();
  assert.equal(await h.state.downloads.at(-1).blob.text(), displayed);
  assert.equal(h.state.downloads.at(-1).name, "daikin-report-1.2.3.md");
}

for (const failure of ["http", "network"]) {
  const h = harness({ failure });
  await h.api.copyDiagnostics();
  const crash = h.state.copies.at(-1);
  assertPrivateAbsent(crash);
  assert.match(crash, /Could not be read from the device:/);
  assert.match(crash, failure === "http" ? /HTTP 503/ : /network unavailable/);
  const report = await h.api.collectBugReport();
  assert.equal(report.failed, true);
  assertPrivateAbsent(report.text);
  assert.equal((report.text.match(/Could not be read from the device:/g) || []).length, 4);
  h.document.getElementById("bugWhat").value = "Observed a read failure";
  await h.api.bugPrepare();
  assert.match(h.document.getElementById("bugText").value, /Could not be read from the device:/);
}

// Preserve the explicit device truncation witness and a final record without a newline. The browser
// trusts source-side framing/redaction; it must not erase evidence or substitute a false no-data claim.
for (const log of ["[... truncated ...]\n[ 2] raw 0xA1 32B 01 02\n", "[ 3] error=202"]) {
  const h = harness({ log });
  const report = await h.api.collectBugReport();
  assert.ok(report.text.includes(log.trim()));
  await h.api.copyDiagnostics();
  assert.ok(h.state.copies.at(-1).includes(log.trim()));
}

// Redacted fields nested inside arrays must still appear in the summary line, index-free and once.
{
  const h = harness({ extraStatus: { peers: [{ label: PRIVATE }, { label: PRIVATE }], tags: [PRIVATE, PRIVATE] } });
  const report = await h.api.collectBugReport();
  assertPrivateAbsent(report.text);
  const redactedLine = report.text.split("\n").find(line => line.startsWith("redacted: "));
  assert.ok(redactedLine, "bug report must list redacted paths");
  const paths = redactedLine.slice("redacted: ".length).split(", ");
  assert.equal(paths.filter(p => p === "peers.label").length, 1, "array object path listed once without index");
  assert.equal(paths.filter(p => p === "tags").length, 1, "primitive array path listed once without index");
}
{
  const h = harness({ valuesPayload: '{"huge":"' + "x".repeat(65000) + '"}' });
  const report = await h.api.collectBugReport();
  assert.ok(report.text.length <= 60000, `bug report length ${report.text.length} exceeded 60000`);
  assert.ok(report.text.includes("[truncated to fit 60000 chars]"), "non-diag overflow must include hard cap notice");
}
{
  let releaseValues;
  const gate = { promise: new Promise((resolve) => { releaseValues = resolve; }) };
  const h = harness({ valuesGate: gate });
  h.document.getElementById("bugWhat").value = "Delayed close";
  const pending = h.api.bugPrepare();
  h.api.closeBug();
  releaseValues();
  await pending;
  assert.equal(h.document.getElementById("bugText").value, "bug.collecting",
    "closing bug dialog must discard stale in-flight report completion");
  assert.equal(h.document.getElementById("bugCopy").disabled, true);
  assert.equal(h.document.getElementById("bugDownload").disabled, true);
  assert.equal(h.document.getElementById("bugCopy").onclick, null);
  assert.equal(h.document.getElementById("bugDownload").onclick, null);
  assert.deepEqual(h.state.calls, ["/status?redact=1"],
    "closing bug dialog must stop remaining sequential fetches without requesting /values, /ota/status or /diag");
}

// B09 (fetch cancellation): closing the modal mid-collection (with and without AbortController)
// must abort the active fetch signal and never issue remaining sequential endpoints; superseding
// with a newer bugPrepare() must abort/stop the older collection while the newer one finishes.
for (const withAbort of [true, false]) {
  let valuesReached;
  const reachedPromise = new Promise((resolve) => { valuesReached = resolve; });
  let releaseValues;
  const gate = { promise: new Promise((resolve) => { releaseValues = resolve; }) };
  const h = harness({
    withAbort,
    valuesGate: gate,
    fetchHook: async (url) => { if (url === "/values") valuesReached(); },
  });
  h.api.openBug();
  h.document.getElementById("bugWhat").value = "Close mid-fetch";
  const pending = h.api.bugPrepare();
  await reachedPromise;
  assert.deepEqual(h.state.calls, ["/status?redact=1", "/values"]);
  const valuesSignal = h.state.signals[1];
  if (withAbort) {
    assert.ok(valuesSignal && !valuesSignal.aborted, "in-flight /values fetch must carry a live AbortSignal");
  }
  h.api.closeBug();
  if (withAbort) {
    assert.equal(valuesSignal.aborted, true, "closing bug modal must abort the active fetch signal");
  } else {
    releaseValues();
  }
  await pending;
  assert.deepEqual(h.state.calls, ["/status?redact=1", "/values"],
    `closing modal mid-fetch (withAbort=${withAbort}) must not issue /ota/status or /diag`);
  assert.equal(h.document.getElementById("bugCopy").disabled, true);
  assert.equal(h.document.getElementById("bugDownload").disabled, true);
}
{
  let firstValuesReached;
  const firstReached = new Promise((resolve) => { firstValuesReached = resolve; });
  let valuesCalls = 0;
  let releaseFirstValues;
  const firstGate = new Promise((resolve) => { releaseFirstValues = resolve; });
  const h = harness({
    withAbort: true,
    fetchHook: async (url, opts) => {
      if (url === "/values") {
        valuesCalls++;
        if (valuesCalls === 1) {
          firstValuesReached();
          await new Promise((resolve, reject) => {
            if (opts?.signal?.aborted) { reject(new Error("aborted")); return; }
            opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            firstGate.then(resolve);
          });
          return { ok: true, status: 200, async text() { return '{"stale":1}'; } };
        }
        return { ok: true, status: 200, async text() { return '{"fresh":2}'; } };
      }
      return undefined;
    },
  });
  h.api.openBug();
  h.document.getElementById("bugWhat").value = "First run";
  const first = h.api.bugPrepare();
  await firstReached;
  const firstSignal = h.state.signals[1];
  assert.ok(firstSignal && !firstSignal.aborted);

  h.api.openBug();
  h.document.getElementById("bugWhat").value = "Second run";
  const second = h.api.bugPrepare();
  assert.equal(firstSignal.aborted, true, "reopening/superseding must abort the previous collection signal");
  releaseFirstValues();
  await Promise.all([first, second]);
  assert.equal(h.state.calls.filter(u => u === "/ota/status?redact=1").length, 1,
    "superseded collection must not fetch /ota/status");
  assert.equal(h.state.calls.filter(u => u === "/diag?verbose=1&redact=1").length, 1,
    "superseded collection must not fetch /diag");
  assert.ok(h.document.getElementById("bugText").value.includes('{"fresh":2}'),
    "newer collection must populate the report text");
  assert.equal(h.document.getElementById("bugCopy").disabled, false);
  assert.equal(h.document.getElementById("bugDownload").disabled, false);
}

// B09: out-of-order diagnostic collections must never let an older promise overwrite a newer
// report, its clipboard/download actions, or its GitHub summary prefill; copy and download actions
// must stay unavailable while a new collection is pending.
{
  const h = harness({});
  const pendings = [];
  const origStatus = h.api.S.status;
  const vmContext = vm.createContext({
    document: h.document, URL: URL, URLSearchParams, Blob,
    location: { hash: "" },
    $: id => h.document.getElementById(id), t: key => key,
    window: { isSecureContext: true, open: (...args) => h.state.opens.push(args) },
    navigator: { clipboard: { async writeText(text) { h.state.copies.push(text); } } },
    setTimeout() {}, console,
  });
  vm.runInContext(source + `
    openPopup = (id) => { $(id).hidden = false; };
    closePopup = (id) => { $(id).hidden = true; };
    toast = () => {};
    downloadText = (name, text) => { globalThis.__downloads.push({ name, text }); };
    copyText = async (text) => { globalThis.__copies.push(text); return true; };
    collectBugReport = () => new Promise((resolve) => { globalThis.__pendings.push(resolve); });
    globalThis.bugApi = { S, openBug, closeBug, bugPrepare };
  `, vmContext);
  vmContext.__pendings = pendings;
  vmContext.__downloads = h.state.downloads;
  vmContext.__copies = h.state.copies;
  vmContext.bugApi.S.status = origStatus;

  // 1. Start the first collection, then close, reopen, and start the second collection.
  vmContext.bugApi.openBug();
  h.document.getElementById("bugWhat").value = "Old stale summary";
  const p1 = vmContext.bugApi.bugPrepare();
  assert.equal(h.document.getElementById("bugCopy").disabled, true);
  assert.equal(h.document.getElementById("bugDownload").disabled, true);
  assert.equal(h.document.getElementById("bugCopy").onclick, null);
  assert.equal(h.document.getElementById("bugDownload").onclick, null);

  vmContext.bugApi.closeBug();
  vmContext.bugApi.openBug();
  h.document.getElementById("bugWhat").value = "Fresh current summary";
  const p2 = vmContext.bugApi.bugPrepare();
  assert.equal(h.document.getElementById("bugCopy").disabled, true,
    "copy must stay disabled while second collection is pending");
  assert.equal(h.document.getElementById("bugDownload").disabled, true,
    "download must stay disabled while second collection is pending");
  assert.equal(pendings.length, 2);

  // 2. Resolve the newer second collection FIRST.
  pendings[1]({ text: "NEW REPORT BODY", failed: false });
  await p2;
  assert.equal(h.document.getElementById("bugText").value, "NEW REPORT BODY");
  assert.equal(h.document.getElementById("bugCopy").disabled, false);
  assert.equal(h.document.getElementById("bugDownload").disabled, false);

  // 3. Resolve the older first collection AFTER the second: must NOT overwrite text or actions.
  pendings[0]({ text: "OLD STALE BODY", failed: true });
  await p1;
  assert.equal(h.document.getElementById("bugText").value, "NEW REPORT BODY",
    "stale collection must not overwrite displayed report text");
  h.state.opens.length = 0;
  h.state.copies.length = 0;
  h.state.downloads.length = 0;
  await h.document.getElementById("bugCopy").onclick();
  assert.equal(h.state.copies.at(-1), "NEW REPORT BODY",
    "stale collection must not overwrite clipboard action");
  assert.ok(h.state.opens[0][0].includes("Fresh+current+summary"),
    "stale collection must not overwrite GitHub issue summary prefill");
  h.document.getElementById("bugDownload").onclick();
  assert.equal(h.state.downloads.at(-1).text, "NEW REPORT BODY",
    "stale collection must not overwrite download action");

  // 4. Starting a third collection after the second completed must disable & clear the second's
  //    copy/download actions immediately while pending; closing before resolve must discard it.
  vmContext.bugApi.openBug();
  h.document.getElementById("bugWhat").value = "Third summary";
  const p3 = vmContext.bugApi.bugPrepare();
  assert.equal(h.document.getElementById("bugCopy").disabled, true);
  assert.equal(h.document.getElementById("bugDownload").disabled, true);
  assert.equal(h.document.getElementById("bugCopy").onclick, null);
  assert.equal(h.document.getElementById("bugDownload").onclick, null);
  vmContext.bugApi.closeBug();
  pendings[2]({ text: "CLOSED DIALOG BODY", failed: false });
  await p3;
  assert.equal(h.document.getElementById("bugCopy").disabled, true);
  assert.equal(h.document.getElementById("bugDownload").disabled, true);
  assert.equal(h.document.getElementById("bugCopy").onclick, null);
  assert.equal(h.document.getElementById("bugDownload").onclick, null);

  // 5. Unexpected collectBugReport() rejection must never wedge bugText at bug.collecting or
  //    escape unhandled, and a stale rejection after close must be silently discarded.
  const toasts = [];
  vmContext.toast = (msg, type) => { toasts.push({ msg, type }); };
  vmContext.collectBugReport = () => Promise.reject(new Error("boom"));
  vmContext.bugApi.openBug();
  h.document.getElementById("bugWhat").value = "Unexpected throw";
  await vmContext.bugApi.bugPrepare();
  assert.match(h.document.getElementById("bugText").value, /Could not be read from the device: boom/);
  assert.equal(h.document.getElementById("bugCopy").disabled, true);
  assert.equal(h.document.getElementById("bugDownload").disabled, true);
  assert.deepEqual(toasts.at(-1), { msg: "bug.collect_fail", type: "err" });

  toasts.length = 0;
  let rejectStale;
  vmContext.collectBugReport = () => new Promise((_, reject) => { rejectStale = reject; });
  vmContext.bugApi.openBug();
  h.document.getElementById("bugWhat").value = "Stale throw";
  const pStale = vmContext.bugApi.bugPrepare();
  vmContext.bugApi.closeBug();
  rejectStale(new Error("late boom"));
  await pStale;
  assert.equal(toasts.length, 0, "stale rejection after close must not toast");
  assert.equal(h.document.getElementById("bugText").value, "bug.collecting");
}
console.log("public report privacy: actual crash, report, display, clipboard and download producers passed");
