
// ── Boot ─────────────────────────────────────────────────────────────────
function wire() {
  wireModalFieldSelection(document);
  window.addEventListener("popstate", applyRouteFromLocation);
  // pushState traversal across hash routes fires popstate; a user editing the hash in the address
  // bar fires hashchange. Applying the same idempotent route handles both entry paths.
  window.addEventListener("hashchange", applyRouteFromLocation);
  // Preserve drafts in visible forms. Keep a route waiting for its saved settings pending
  // through pointer and keyboard activity on the underlying screen.
  const keepRouteDraft = () => {
    if (_routePopupNeedsHydration && !$(_routePopupNeedsHydration).hidden) _routePopupNeedsHydration = null;
  };
  document.addEventListener("input", keepRouteDraft);
  document.addEventListener("pointerdown", keepRouteDraft);
  wireTrendTooltipDismiss(document, window);
  document.addEventListener("keydown", keepRouteDraft);

  // Navigation: the gear opens Settings, the back chevron returns to the dashboard.
  $("btnSettings").onclick = () => go("settings");
  $("btnBack").onclick = goBack;
  $("btnBack").setAttribute("aria-label", t("nav.back"));   // the gear's own label is set by renderSettingsDot
  // Esc leaves the same way the chevron does — but only when nothing else has claimed it:
  // every modal and the schematic inspector install their own Esc handler, and one key closing a
  // dialog AND leaving the screen behind it would be a single gesture doing two things.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || S.stage === "dashboard") return;
    if (S.insp || MODALS.some((id) => !$(id).hidden)) return;
    goBack();
  });

  // The firmware version in the header is static DOM (renderHeaderMeta only rewrites its text), so
  // it takes a direct handler; replaceable card controls use delegation.
  const vl = $("verLink");
  vl.setAttribute("aria-label", t("aria.ota"));
  vl.onclick = checkFirmwareUpdate;

  // The OTA decision is transient rather than routed, but its lifecycle is otherwise identical to
  // the settings dialogs. Every dismissal resolves the suspended async flow as Cancel; only the
  // explicit primary action grants the install (and, for dev -> release, downgrade) permission.
  $("otaCancel").onclick = () => settleOtaDecision(false);
  $("otaBackdrop").onclick = () => settleOtaDecision(false);
  $("otaInstall").onclick = () => settleOtaDecision(true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("otaModal").hidden) settleOtaDecision(false);
  });

  const revealCardName = button => {
    const nav = $("cardNav"), style = getComputedStyle(nav);
    if (!button || style.overflowX !== "auto") return;
    const bounds = nav.getBoundingClientRect(), rect = button.getBoundingClientRect();
    const inset = parseFloat(style.paddingLeft) || 0;
    const left = bounds.left + nav.clientLeft + inset;
    const right = bounds.left + nav.clientLeft + nav.clientWidth - inset;
    if (rect.left < left) nav.scrollLeft += rect.left - left;
    else if (rect.right > right) nav.scrollLeft += rect.right - right;
  };
  $("cardNav").addEventListener("focusin", (e) => revealCardName(e.target.closest("[data-card]")));
  $("cardNav").addEventListener("click", (e) => {
    const button = e.target.closest("[data-card]");
    if (button) {
      selectDashboardCard(button.dataset.card);
      revealCardName(button);
    }
  });

  // Delegate value-row controls so they also work after structural grid replacement.
  // Tapping a row with a description toggles its explainer accordion.
  $("valueGroups").addEventListener("click", (e) => {
    // A scrub that ended on the plot must not fall through to the accordion header and collapse the
    // very panel the user was reading. On touch screens the gesture may start on the tooltip strip
    // above the plot, so the whole graph is part of this guard rather than only [data-hist].
    if (e.target.closest(".vhist-graph")) return;
    const desc = e.target.closest("[data-desc]");
    if (desc) toggleDesc(desc);
  });
  // Delegate trend scrubbing across structural replacements. Hover reads without capture; a press
  // captures the pointer and freezes trend-host updates until release.
  //
  // All plot containers use the same wiring function so their scrub behavior stays consistent.
  // Every lookup inside is scoped to the plot the event came from (`closest`, then the plot's own
  // children), never a document-wide id: the same row's chart can be on screen twice at once, and a
  // global lookup would move the cursor on whichever copy happened to be first in the DOM.
  //
  // Every pointerdown in a guarded poll container arms the timed click hold — see
  // renderCards. Registered before the plot handlers and deliberately unfiltered: the row headers
  // are the rows people actually tap, and they are not plots.
  // Arm the click-in-flight hold from EVERY per-poll container that setHtml guards, not just the
  // value grid. Unchanged-markup caching alone cannot protect a tap when a real state change needs
  // DOM replacement. The card navigation uses the same guard when its available entries change.
  for (const id of ["cardNav", "valueGroups", "settingsCards", "connTile"]) {
    const el = $(id);
    el.addEventListener("pointerdown", () => clickHold(CLICK_HOLD_DOWN_MS));
    // pointerup RE-ARMS a shorter hold rather than releasing: the click, the open animation and the
    // trend fetch all happen after the finger is up.
    for (const ev of ["pointerup", "pointercancel"]) el.addEventListener(ev, () => clickHold(CLICK_HOLD_UP_MS));
  }
  for (const host of ["valueGroups", "inspCard", "settingsCards"]) wireTrendScrub($(host));

  // Schematic inspector: the SVG hit targets are <g> elements, so Enter/Space need handling by hand
  // (a <g role="button"> gets no native activation). Delegated, because the SVG is static DOM.
  $("schem").addEventListener("click", (e) => {
    const hit = e.target.closest("[data-insp]");
    if (hit) inspectPick(hit.dataset.insp);
  });
  $("schem").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const hit = e.target.closest("[data-insp]");
    if (!hit) return;
    e.preventDefault();          // Space would otherwise scroll the page
    inspectPick(hit.dataset.insp);
  });
  $("inspClose").onclick = () => inspectPick();
  wireRestOfApp();
}

// Pointer + keyboard scrubbing for every trend plot inside `gv`.
// A phone user naturally starts a drag on the visible tooltip as well as on the coloured plot below
// it. The tooltip itself has pointer-events:none, so that start targets .vhist-graph. Resolve both
// surfaces to the one plot they control; this also keeps iOS useful when pointer capture is refused
// and later events continue to target the graph rather than [data-hist].
function trendPlotFromTarget(target) {
  if (!target || typeof target.closest !== "function") return null;
  return target.closest("[data-hist]") ||
    target.closest(".vhist-graph")?.querySelector("[data-hist]") || null;
}

// Tapping or clicking anywhere outside a chart plot or its legend dismisses pinned (and any stray
// live) tooltips without replacing DOM nodes before click, so a tap on a button, link, or row
// outside the chart still activates on the very first touch. Multi-touch pinch-zoom, scroll/pan
// drags, and viewport scale changes preserve the tooltip.
const TOOLTIP_TAP_SLOP_PX = 10;

function viewportMetrics(win) {
  const vv = win?.visualViewport;
  return {
    scale: Number.isFinite(vv?.scale) ? vv.scale : 1,
    offsetLeft: Number.isFinite(vv?.offsetLeft) ? vv.offsetLeft : 0,
    offsetTop: Number.isFinite(vv?.offsetTop) ? vv.offsetTop : 0,
  };
}

function viewportZoomedOrPanned(start, end) {
  if (!start || !end) return false;
  return Math.abs(end.scale - start.scale) > 0.01 ||
    Math.abs(end.offsetLeft - start.offsetLeft) > 8 ||
    Math.abs(end.offsetTop - start.offsetTop) > 8;
}

function isTrendSurface(target) {
  const el = target && typeof target.closest === "function" ? target : target?.parentElement;
  return Boolean(el?.closest?.(".vhist-graph, .vhist-legend"));
}

function dismissTrendTooltips(target) {
  if (S.scrub) return;
  if (isTrendSurface(target)) return;
  let cleared = false;
  if (S.histPin?.size) {
    S.histPin.clear();
    S.inspHistSig = null;
    cleared = true;
  }
  if (typeof document !== "undefined") {
    document.querySelectorAll?.(".vhist-pinned").forEach((el) => { el.hidden = true; });
    document.querySelectorAll?.(".vhist-live:not([hidden])").forEach((el) => { el.hidden = true; });
  }
  if (cleared && typeof _html === "object" && _html) {
    delete _html.valueGroups;
    delete _html.settingsCards;
  }
}

// Track document-level pointer and zoom gestures so pinch-to-zoom (whether fingers start inside
// or outside the plot) and pan/scroll drags keep pinned tooltips visible while an intentional
// outside tap or click dismisses them on release.
function wireTrendTooltipDismiss(doc = document, win = typeof window !== "undefined" ? window : null) {
  const active = new Map();
  let gestureTainted = false;
  let safariGesture = false;
  let lastScale = viewportMetrics(win).scale;
  let suppressClick = false;
  let suppressTimer = 0;

  const armSuppressClick = () => {
    suppressClick = true;
    clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => { suppressClick = false; }, 0);
  };

  const abortActiveScrub = () => {
    if (S.trendPointer) scrubEnd(S.trendPointer.plot);
  };

  const markMultiTouchOrZoom = () => {
    gestureTainted = true;
    S.trendMultiTouch = true;
    armSuppressClick();
    abortActiveScrub();
  };

  const resetIfIdle = () => {
    if (active.size === 0 && !safariGesture) {
      gestureTainted = false;
      S.trendMultiTouch = false;
    }
  };

  doc.addEventListener("pointerdown", (e) => {
    if (e.button != null && e.button !== 0) return;
    const type = e.pointerType || "mouse";
    const primary = e.isPrimary !== false;
    // Prune any orphaned primary pointer of the same type (e.g. after a detached capture).
    if (primary) {
      for (const [id, info] of active) {
        if (id !== e.pointerId && info.type === type && info.primary) active.delete(id);
      }
    }
    const x = Number.isFinite(e.clientX) ? e.clientX : 0;
    const y = Number.isFinite(e.clientY) ? e.clientY : 0;
    const sx = Number.isFinite(e.screenX) ? e.screenX : x;
    const sy = Number.isFinite(e.screenY) ? e.screenY : y;
    active.set(e.pointerId, {
      x, y, sx, sy, type, primary,
      moved: false,
      outside: !isTrendSurface(e.target),
      vp: viewportMetrics(win),
    });
    if (!primary || active.size > 1 || safariGesture) markMultiTouchOrZoom();
  }, { capture: true });

  doc.addEventListener("pointermove", (e) => {
    const info = active.get(e.pointerId);
    if (!info || info.moved) return;
    const x = Number.isFinite(e.clientX) ? e.clientX : info.x;
    const y = Number.isFinite(e.clientY) ? e.clientY : info.y;
    const sx = Number.isFinite(e.screenX) ? e.screenX : x;
    const sy = Number.isFinite(e.screenY) ? e.screenY : y;
    if (Math.hypot(x - info.x, y - info.y) > TOOLTIP_TAP_SLOP_PX ||
        Math.hypot(sx - info.sx, sy - info.sy) > TOOLTIP_TAP_SLOP_PX) {
      info.moved = true;
    }
  }, { capture: true });

  doc.addEventListener("pointerup", (e) => {
    const info = active.get(e.pointerId);
    active.delete(e.pointerId);
    const tainted = gestureTainted || safariGesture;
    let shouldDismiss = false;
    if (info) {
      const x = Number.isFinite(e.clientX) ? e.clientX : info.x;
      const y = Number.isFinite(e.clientY) ? e.clientY : info.y;
      const sx = Number.isFinite(e.screenX) ? e.screenX : x;
      const sy = Number.isFinite(e.screenY) ? e.screenY : y;
      const moved = info.moved ||
        Math.hypot(x - info.x, y - info.y) > TOOLTIP_TAP_SLOP_PX ||
        Math.hypot(sx - info.sx, sy - info.sy) > TOOLTIP_TAP_SLOP_PX;
      const nowVp = viewportMetrics(win);
      const vpChanged = viewportZoomedOrPanned(info.vp, nowVp);
      if (Math.abs(nowVp.scale - info.vp.scale) > 0.01) abortActiveScrub();
      if (!tainted && !moved && !vpChanged && info.outside && !isTrendSurface(e.target)) {
        shouldDismiss = true;
      } else {
        armSuppressClick();
      }
    }
    resetIfIdle();
    if (shouldDismiss) dismissTrendTooltips(e.target);
  }, { capture: true });

  doc.addEventListener("pointercancel", (e) => {
    active.delete(e.pointerId);
    gestureTainted = true;
    armSuppressClick();
    resetIfIdle();
  }, { capture: true });

  // Keyboard or assistive-technology activation fires click without pointerdown/pointerup
  // (detail === 0). Ignore pointer-generated clicks (handled on pointerup) and suppressed ones.
  doc.addEventListener("click", (e) => {
    if (suppressClick || e.detail !== 0) return;
    dismissTrendTooltips(e.target);
  });

  // WebKit fires touchstart before pointerdown and may claim a two-finger pinch before dispatching
  // a second pointerdown; cancel any active chart scrub and taint the gesture immediately.
  doc.addEventListener("touchstart", (e) => {
    const count = e.touches?.length || 0;
    if (count > 1) markMultiTouchOrZoom();
    else if (count === 1 && active.size === 0) {
      safariGesture = false;
      gestureTainted = false;
      S.trendMultiTouch = false;
    }
  }, { capture: true, passive: true });

  for (const ev of ["touchend", "touchcancel"]) {
    doc.addEventListener(ev, (e) => {
      if ((e.touches?.length || 0) === 0 && !safariGesture) resetIfIdle();
    }, { capture: true, passive: true });
  }

  // Safari pinch-zoom lifecycle events (iOS & iPadOS WebKit).
  for (const ev of ["gesturestart", "gesturechange"]) {
    doc.addEventListener(ev, () => {
      safariGesture = true;
      markMultiTouchOrZoom();
    }, { capture: true });
  }
  doc.addEventListener("gestureend", () => {
    safariGesture = false;
    armSuppressClick();
    resetIfIdle();
  }, { capture: true });

  // Pinch-zooming changes visualViewport.scale even when the browser withholds pointer events.
  win?.visualViewport?.addEventListener?.("resize", () => {
    const scale = viewportMetrics(win).scale;
    if (Math.abs(scale - lastScale) > 0.005) {
      lastScale = scale;
      markMultiTouchOrZoom();
      resetIfIdle();
    }
  });

  // Clear transient gesture state if the tab loses focus or visibility so it cannot wedge.
  const clearTransient = () => {
    active.clear();
    safariGesture = false;
    gestureTainted = false;
    S.trendMultiTouch = false;
  };
  win?.addEventListener?.("blur", clearTransient);
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") clearTransient();
  });
}

function wireTrendScrub(gv) {
  gv.addEventListener("click", (e) => {
    const phaseButton = e.target.closest("[data-hist-phase]");
    if (phaseButton) {
      e.stopPropagation();
      histPhaseToggle(phaseButton.dataset.histId, phaseButton.dataset.histPhase);
      return;
    }
    const overlayButton = e.target.closest("[data-hist-overlay]");
    if (overlayButton) {
      e.stopPropagation();
      histTankOverlayToggle(overlayButton.dataset.histOverlay);
      return;
    }
    const button = e.target.closest("[data-hist-series]");
    if (!button) return;
    e.stopPropagation();
    histSeriesToggle(button.dataset.histId, button.dataset.histSeries);
  });
  gv.addEventListener("pointermove", (e) => {
    const plot = trendPlotFromTarget(e.target);
    if (!plot || plot.closest("[hidden], [inert]") || S.trendMultiTouch) return;
    if (e.pointerType === "touch" && !S.scrub) return;
    const pointer = S.trendPointer;
    if (S.scrub && (!pointer || pointer.plot !== plot || pointer.id !== e.pointerId)) return;
    if (pointer) scrubArm(plot);              // a live drag keeps re-arming the watchdog
    scrubMove(plot, scrubIndex(plot, e.clientX));
  });
  gv.addEventListener("pointerdown", (e) => {
    const plot = trendPlotFromTarget(e.target);
    if (!plot || plot.closest("[hidden], [inert]") || S.scrub || S.trendMultiTouch || e.isPrimary === false) return;
    if (e.button != null && e.button !== 0) return;
    const view = scrubView(plot);
    const i = scrubIndex(plot, e.clientX, view);
    if (i < 0 || plot.closest(".vitem:not(.open)")) return;
    S.trendPointer = { plot, id: e.pointerId, x: e.clientX, y: e.clientY };
    S.scrub = plot.dataset.hist;
    scrubArm(plot);
    try { plot.setPointerCapture(e.pointerId); } catch { /* capture is an optimisation, not a requirement */ }
    scrubMove(plot, i);
  });
  // The authoritative end of a captured drag: fires on pointerup, on pointercancel AND when the
  // element is removed from the DOM — the one exit the explicit handlers below cannot see.
  gv.addEventListener("lostpointercapture", (e) => {
    const plot = trendPlotFromTarget(e.target);
    if (plot && S.trendPointer?.plot === plot && S.trendPointer.id === e.pointerId)
      scrubEnd(plot);
  });
  // A mouse leaving clears the readout; a touch ends on pointerup/cancel. pointerout covers the
  // former without also firing for every child element (pointerleave doesn't bubble to this
  // delegate, so the related-target check does that job here). Moving between the overlaid tooltip
  // and plot is still INSIDE the same graph and must not collapse the readout into a hover loop.
  gv.addEventListener("pointerout", (e) => {
    const graph = e.target.closest(".vhist-graph");
    const plot = trendPlotFromTarget(e.target);
    if (!plot || S.scrub) return;
    if (e.relatedTarget && plot.parentElement.contains(e.relatedTarget)) return;
    scrubEnd(plot);
  });
  for (const ev of ["pointerup", "pointercancel"]) {
    gv.addEventListener(ev, (e) => {
      const plot = trendPlotFromTarget(e.target);
      if (!plot || S.trendPointer?.plot !== plot || S.trendPointer.id !== e.pointerId) return;
      // A release ON the plot PINS the sample under it (pointercancel does not — a gesture the
      // browser took away is not a choice the user made). The transient crosshair is torn down
      // either way; the pin is re-emitted by the render that follows, so what the user let go of is
      // exactly what stays on screen.
      // Read the geometry BEFORE tearing anything down: scrubEnd may rebuild, and `plot` is then a
      // detached node whose bounding box is all zeroes.
      const label = plot.dataset.hist;
      const i = e.type === "pointerup" && !plot.closest("[hidden], [inert]") ? scrubIndex(plot, e.clientX) : -1;
      scrubEnd(plot);
      if (i >= 0)
        histPinToggle(label, i, plot.dataset.source || "");
    });
  }
  // Keyboard: the plot is focusable, so arrow keys step through samples and the tooltip is the
  // readout. Without this the trend would be mouse/touch-only — the one control on the dashboard
  // that a keyboard couldn't reach.
  gv.addEventListener("keydown", (e) => {
    const plot = trendPlotFromTarget(e.target);
    if (!plot || plot.closest("[hidden], [inert]")) return;
    const n = scrubCount(plot);
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!step && !["Home", "End", "Escape", "Enter", " "].includes(e.key)) return;
    e.preventDefault();                       // arrows would otherwise scroll the page
    if (e.key === "Escape") {
      e.stopPropagation();
      S.histPin.delete(plot.dataset.hist);
      S.clickHold = false;
      scrubEnd(plot);
      return renderTrendHosts();
    }
    if (e.key === "Enter" || e.key === " ") {   // pin what the arrow keys are reading out
      const view = scrubView(plot);
      if (!view) return renderTrendHosts();
      const cur = plot.dataset.cur == null ? n - 1 : +plot.dataset.cur;
      return histPinToggle(plot.dataset.hist, cur, plot.dataset.source || "", view);
    }
    const cur = plot.dataset.cur == null ? n - 1 : +plot.dataset.cur;
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : cur + step;
    plot.dataset.cur = Math.max(0, Math.min(n - 1, next));
    scrubMove(plot, +plot.dataset.cur);
  });
  gv.addEventListener("focusout", (e) => {
    if (S.trendRebuilding) return;
    const plot = trendPlotFromTarget(e.target);
    if (plot) { delete plot.dataset.cur; scrubEnd(plot); }
  });
}

// The remaining delegated wiring, split out only so the scrub handlers above can be a function of
// their container — same one-time setup, same order as before.
function wireRestOfApp() {
  // Delegate Settings card controls across possible replacements. Hardware's left action expands
  // its explanation, its right action opens the
  // board modal, the Firmware row runs the OTA check, and the Protocol card's RX/TX dropdowns re-run
  // pin auto-detection on change. The check stays on this screen — it
  // reports into the Firmware row's own slot (otaInline paints both slots), so nothing has to
  // navigate to make the flow visible.
  $("settingsCards").addEventListener("click", (e) => {
    // A scrub that ended on a memory row's chart must not fall through to the accordion header and
    // collapse the panel the user was reading — the same guard #valueGroups carries.
    if (e.target.closest(".vhist-graph")) return;
    const desc = e.target.closest("[data-desc]");
    if (desc) {
      const probe = desc.dataset.desc === "protocol:diagnosis";
      toggleDesc(desc);                       // memory rows and Hardware's left action expand
      if (probe) onProtocolDiagnosticsDisclosure();
      return;
    }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "board") openBoard();
    else if (act.dataset.act === "ota") checkFirmwareUpdate();
  });
  $("settingsCards").addEventListener("change", (e) => {
    if (e.target.id === "e32Rx" || e.target.id === "e32Tx") onPinPick();
    else if (e.target.id === "e32Chan") onChannelPick();
    else if (e.target.id === "e32Lang") onLangPick();
    else if (e.target.id === "hpProbeRegister") onHpProbeRegisterPick();
    else if (["hpProbeSize", "hpProbeConv"].includes(e.target.id)) onHpProbeDraftInput(e.target);
  });
  $("settingsCards").addEventListener("input", (e) => {
    if (["hpProbeReg", "hpProbeOffset"].includes(e.target.id))
      onHpProbeDraftInput(e.target);
  });
  $("settingsCards").addEventListener("submit", (e) => {
    if (e.target.id !== "hpProbeForm") return;
    e.preventDefault();
    runHpProbe();
  });
  // Delegate Connections actions across changed-status replacements; each pencil opens its own
  // WiFi/MQTT/Syslog/NTP edit modal.
  $("connTile").addEventListener("click", (e) => {
    const edit = e.target.closest("[data-edit]");
    if (!edit) return;
    if (edit.dataset.edit === "wifi") openWifi();
    else if (edit.dataset.edit === "mqtt") openMqtt();
    else if (edit.dataset.edit === "syslog") openSyslog();
    else if (edit.dataset.edit === "ntp") openNtp();
    // The Modbus row. It had no branch here at all: the row posts data-edit (like every other row in
    // this tile) while the only "homehub" handler listened for data-act on the separate card, so the
    // pencil opened nothing and the address could not be edited from the tile the row lives in.
    else if (edit.dataset.edit === "homehub") openHomehub();
  });
  // Crash banner: Copy diagnostics / Delete report (ask → del | keep). The download link is a plain
  // <a download> (no handler). The delete is keyed on the SIGNATURE the banner was drawn with, so a
  // new crash landing between the two taps can't be deleted by a question asked about the old one.
  $("crashBanner").addEventListener("click", (e) => {
    const act = e.target.closest("[data-cact]");
    if (!act) return;
    const sig = $("crashBanner").dataset.sig;
    if (act.dataset.cact === "ask")       { S.crashAsk = sig; renderCrashBanner(); }
    else if (act.dataset.cact === "keep") { S.crashAsk = "";  renderCrashBanner(); }
    else if (act.dataset.cact === "del")  deleteCrashReport(sig);
    else if (act.dataset.cact === "copy") copyDiagnostics();
  });
  // Terminal OTA failures are mirrored at the top of both base screens. Their static close buttons
  // retain keyboard focus across language and status repaints; delegation keeps one handler per
  // card rather than one lifecycle per repaint.
  for (const id of ["otaAlertDash", "otaAlertSettings"]) {
    $(id).addEventListener("click", (e) => {
      if (!e.target.closest?.("[data-ota-alert-close]")) return;
      dismissOtaAlert();
    });
  }
  $("wfCancel").onclick = closeWifi;
  $("wifiBackdrop").onclick = closeWifi;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("wifiModal").hidden) closeWifi(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && S.insp) inspectPick(); });
  $("wifiForm").addEventListener("submit", (e) => {
    e.preventDefault();
    // NOT trimmed: leading/trailing spaces are valid SSID bytes (an AP may legitimately name itself
    // " home " or "wifi "), so the field is an opaque identifier — trimming it would submit, and try
    // to join, a different network than the one the user selected.
    const ssid = $("wfSSID").value;
    const pass = $("wfPass").value;
    const ssidBytes = new TextEncoder().encode(ssid).length;
    const passBytes = new TextEncoder().encode(pass).length;
    let valid = true;
    if (!ssidBytes || ssidBytes > 32) {
      $("wfSSID").classList.add("invalid");
      $("wfSSIDError").hidden = false;
      valid = false;
    } else {
      $("wfSSID").classList.remove("invalid");
      $("wfSSIDError").hidden = true;
    }
    if (passBytes > 0 && (passBytes < 8 || passBytes > 63)) {
      $("wfPass").classList.add("invalid");
      $("wfPassError").hidden = false;
      valid = false;
    } else {
      $("wfPass").classList.remove("invalid");
      $("wfPassError").hidden = true;
    }
    if (!valid) { toast(t("toast.check_wifi"), "err"); return; }
    saveReboot("/set_wifi", { ssid, pass }, {
      btn: "wfBtn",
      showError: wifiFieldError,
      close: closeWifi,
      then: renderApp,
    });
  });
  $("wfSSID").addEventListener("input", () => { $("wfSSID").classList.remove("invalid"); $("wfSSIDError").hidden = true; });
  $("wfPass").addEventListener("input", () => { $("wfPass").classList.remove("invalid"); $("wfPassError").hidden = true; });

  $("mqCancel").onclick = closeMqtt;
  $("mqttBackdrop").onclick = closeMqtt;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("mqttModal").hidden) closeMqtt(); });
  $("mqttForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (awaitingPopupStatus("mqttModal")) return;
    const broker = $("mqBroker").value.trim();
    if (!validMqtt(broker)) {
      $("mqBroker").classList.add("invalid");
      showSettingError($("mqError"), "", "mq.err_format");
      toast(t("toast.check_broker"), "err");
      return;
    }
    // The base topic is deliberately NOT re-validated here. Its rules live in logic/mqtt_base.hpp,
    // where CI gates them against the very slug function that decides the Home Assistant device id;
    // a looser copy in JS would re-open exactly the collision the setting exists to close (the
    // lwt_select lesson). The device refuses with a machine code, which the dialog turns into the
    // localized sentence below — one definition of the rule, translated rather than duplicated.
    saveReboot("/set_mqtt", {
      broker,
      // user is an opaque credential like pass — NOT trimmed. Spaces can be significant in a broker
      // username, and mangling it here would fail auth against a broker that would otherwise accept it.
      user: $("mqUser").value,
      pass: $("mqPass").value,
      clear_creds: $("mqClearCreds").checked,   // explicit credential clear (blank fields keep them)
      ...($("mqBase").value.trim() === $("mqBase").dataset.original ? {}
        : { base: $("mqBase").value.trim() }),
    }, {
      btn: "mqBtn",
      showError: (message, key, code) => {
        const baseRejected = code?.startsWith("mqtt_base_");
        const field = baseRejected ? "mqBase" : "mqBroker";
        const box = baseRejected ? "mqBaseError" : "mqError";
        const baseKey = "err." + code;
        $(field).classList.add("invalid");
        return showSettingError($(box), message, baseRejected && t(baseKey) !== baseKey ? baseKey : key);
      },
      close: closeMqtt,
      then: renderApp,
      busyMsg: t("toast.verifying_mqtt"),   // the endpoint pre-flights the broker (DNS→TCP→CONNECT)
      busyLabel: "btn.verifying",
    });
  });
  $("mqBroker").addEventListener("input", () => {
    S.mqAutoUpgrade = null;
    $("mqBroker").classList.remove("invalid"); $("mqError").hidden = true;
  });
  // Typing credentials upgrades a plaintext/bare broker scheme to TLS (the bridge refuses
  // plaintext + creds); clearing them again reverts ONLY an auto-upgrade that this handler itself
  // performed (leaving an existing or user-entered anonymous mqtts:// or wss:// URI intact, along
  // with any WebSocket path). Typing in the broker field itself resets auto-upgrade tracking.
  const handleCredsInput = () => {
    const typed = $("mqUser").value.length > 0 || $("mqPass").value.length > 0;
    const hasCreds = typed || (!!S.status?.mqtt?.has_creds && !$("mqClearCreds").checked);
    const broker = $("mqBroker").value.trim();
    if (hasCreds) {
      if (broker) {
        let upgraded = null;
        if (!broker.includes("://")) {
          upgraded = "mqtts://" + broker;
        } else if (broker.startsWith("mqtt://")) {
          upgraded = "mqtts://" + broker.substring(7);
        } else if (broker.startsWith("ws://")) {
          upgraded = "wss://" + broker.substring(5);
        }
        if (upgraded) {
          S.mqAutoUpgrade = { from: broker, to: upgraded };
          $("mqBroker").value = upgraded;
        }
      }
    } else if (S.mqAutoUpgrade && broker === S.mqAutoUpgrade.to) {
      $("mqBroker").value = S.mqAutoUpgrade.from;
      S.mqAutoUpgrade = null;
    }
  };
  $("mqUser").addEventListener("input", () => { $("mqBroker").classList.remove("invalid"); $("mqError").hidden = true; handleCredsInput(); });
  $("mqPass").addEventListener("input", () => { $("mqBroker").classList.remove("invalid"); $("mqError").hidden = true; handleCredsInput(); });
  // Deliberately does NOT strip an mqtts:// broker back to plaintext the way clearing the cred fields
  // does: dropping credentials is not a request to drop TLS, and an anonymous mqtts:// broker is a
  // valid target. The scheme stays the user's call.
  $("mqClearCreds").addEventListener("change", (e) => {
    setMqttClear(e.target.checked);
    $("mqBroker").classList.remove("invalid"); $("mqError").hidden = true;
  });

  $("slHost").addEventListener("input", () => { $("slHost").classList.remove("invalid"); $("slError").hidden = true; });

  $("slCancel").onclick = closeSyslog;
  $("syslogBackdrop").onclick = closeSyslog;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("syslogModal").hidden) closeSyslog(); });
  $("syslogForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (awaitingPopupStatus("syslogModal")) return;
    const raw = $("slHost").value.trim();   // host:port is an address, not a credential — OK to trim
    let host = "";
    let port = 514;
    if (raw) {
      const idx = raw.lastIndexOf(":");
      if (idx !== -1 && raw.indexOf("]", idx) === -1) {
        host = raw.substring(0, idx);
        // Validate the FULL port string. `parseInt(...) || 514` silently turned "0", "abc" and
        // "514abc" into 514 — masking a typo as a valid save. Require all-digits in 1–65535 instead.
        const portStr = raw.substring(idx + 1);
        if (!/^\d+$/.test(portStr) || +portStr < 1 || +portStr > 65535) {
          $("slHost").classList.add("invalid");
          showSettingError($("slError"), "", "sl.err_port");
          toast(t("toast.check_syslog_port"), "err");
          return;
        }
        port = +portStr;
      } else {
        host = raw;
      }
    }
    saveReboot("/set_syslog", { host, port }, {
      btn: "slBtn",
      showError: (msg, key, code) => {
        $("slHost").classList.add("invalid");
        return showSettingError($("slError"), msg, connPreflightErrorKey(code, msg) || key);
      },
      close: closeSyslog,
      then: renderApp,
      busyMsg: host ? t("toast.verifying_syslog") : t("toast.saving_syslog"),
      busyLabel: host ? "btn.verifying" : "btn.saving",
    });
  });

  $("ntpServer").addEventListener("input", () => { $("ntpServer").classList.remove("invalid"); $("ntpError").hidden = true; });
  $("ntpCancel").onclick = closeNtp;
  $("ntpBackdrop").onclick = closeNtp;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("ntpModal").hidden) closeNtp(); });
  $("ntpForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (awaitingPopupStatus("ntpModal")) return;
    const server = $("ntpServer").value.trim();
    saveReboot("/set_ntp", { server }, {
      btn: "ntpBtn",
      showError: (msg, key, code) => {
        $("ntpServer").classList.add("invalid");
        return showSettingError($("ntpError"), msg, connPreflightErrorKey(code, msg) || key);
      },
      close: closeNtp,
      then: renderApp,
      busyMsg: server ? t("toast.verifying_ntp") : t("toast.saving_ntp"),
      busyLabel: server ? "btn.verifying" : "btn.saving",
    });
  });

  // HomeHub modal. Saves LIVE via /set_hp (no reboot) rather than through saveReboot(): switching the
  // pump link is the one config change the poll engine picks up at the top of its next cycle, exactly
  // like the RX/TX pin picker it sits beside. Port/unit are range-checked here so a typo is an inline
  // field error instead of a round-trip; the device validates them again (logic/config_model.hpp).
  for (const id of ["hhHost", "hhPort", "hhUnit"])
    $(id).addEventListener("input", () => { $(id).classList.remove("invalid"); $("hhError").hidden = true; });
  $("hhSearch").onclick = searchHomehub;
  $("hhCancel").onclick = closeHomehub;
  $("homehubBackdrop").onclick = closeHomehub;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("homehubModal").hidden) closeHomehub(); });
  $("homehubForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (awaitingPopupStatus("homehubModal")) return;
    const bad = (id, key) => {
      $(id).classList.add("invalid");
      toast(showSettingError($("hhError"), "", key), "err");
    };
    const host = $("hhHost").value.trim();
    const port = +($("hhPort").value.trim() || 502);
    const unit = +($("hhUnit").value.trim() || 1);
    if (new TextEncoder().encode(host).length > 512) return bad("hhHost", "hh.err_host");
    if (!Number.isInteger(port) || port < 1 || port > 65535) return bad("hhPort", "hh.err_port");
    if (!Number.isInteger(unit) || unit < 1 || unit > 247)   return bad("hhUnit", "hh.err_unit");
    if (S.busy) { toast(t("toast.applying"), "info"); return; }
    S.busy = true;
    setBusy("hhBtn", true, host ? "btn.verifying" : "btn.saving");
    if (host) toast(t("toast.verifying_homehub"), "info");
    const ok = await applyLive({ mb_host: host, mb_port: port, mb_unit_id: unit }, t("hh.saved"),
      (err, unreachable) => {
        $("hhHost").classList.add("invalid");
        const key = unreachable ? "toast.unreachable"
          : (connPreflightErrorKey(err.code, err.message) || (err.message ? null : "toast.rejected"));
        const text = showSettingError($("hhError"), err.message, key);
        toast(text || t("toast.rejected"), "err");
      });
    setBusy("hhBtn", false);
    S.busy = false;
    if (!ok) return;
    closeHomehub();
    await refreshStatus();
  });

  $("bdCancel").onclick = closeBoard;
  $("boardBackdrop").onclick = closeBoard;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("boardModal").hidden) closeBoard(); });

  // Bound DIRECTLY, not delegated like the card rows above: the footer link is static markup in
  // index.html that no render path rebuilds, so there is no container to delegate through — and the
  // handler outlives every poll, which is the point of keeping it out of #settingsCards.
  $("footBug").onclick = openBug;
  $("bugCancel").onclick = closeBug;
  $("bugClose").onclick = closeBug;
  $("bugBackdrop").onclick = closeBug;
  $("bugGo").onclick = bugPrepare;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("bugModal").hidden) closeBug(); });
  $("bdPreset").addEventListener("change", applyPreset);
  // Board identity and configurable peripherals are independent. Editing LED/reset therefore keeps
  // the explicit board selection; it only refreshes ENV III's collision-free candidate pins.
  $("bdLedType").addEventListener("change", () => { syncBoardFields(); refreshEnv3PinOptions(); });
  $("bdBtnPin").addEventListener("change", () => { syncBoardFields(); refreshEnv3PinOptions(); });
  $("bdLedPin").addEventListener("change", refreshEnv3PinOptions);
  for (const id of ["bdLedInv", "bdBtnInv"])
    $(id).addEventListener("change", () => { $("bdError").hidden = true; });
  $("envSensor").addEventListener("change", () => { syncEnv3Fields(); $("bdError").hidden = true; });
  for (const id of ["envSda", "envScl"])
    $(id).addEventListener("change", () => { $("bdError").hidden = true; });
  $("boardForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!boardSettingsAvailable()) {
      toast(t(S.otaBusy || S.otaInstalling || S.transportBusy ? "toast.busy_retry" : "toast.unreachable"), "err");
      return;
    }
    if (boardDraftIdentity !== boardSettingsIdentity()) {
      closeBoard();
      toast(t("board.draft_stale"), "err");
      return;
    }
    const type = +$("bdLedType").value;
    // Belt-and-braces beside boardPinOptions' fallback: an empty select (a device that offered no
    // local pins at all) must read as "no indicator", never as GPIO0 — `+""` is 0, and 0 is a real
    // pin number the request path then has to reject. -1 is the honest answer for "nothing to pick".
    const pinOf = (id) => { const v = parseInt($(id).value, 10); return Number.isFinite(v) ? v : -1; };
    const env = env3FormPayload();
    if (env.enabled && (!Number.isInteger(env.sda) || !Number.isInteger(env.scl) || env.sda === env.scl)) {
      toast(showSettingError($("bdError"), "", "env.err_pins"), "err"); return;
    }
    const draftIdentity = boardDraftIdentity;
    saveReboot("/set_board", {
      ...(Number.isInteger(S.status.board.config_revision) && S.status.boot_id
        ? { boot_id: S.status.boot_id, config_revision: S.status.board.config_revision } : {}),
      preset_id: $("bdPreset").value || "custom",
      // Type "None" is the wire's led_gpio = -1; the pin select keeps its last value so re-enabling
      // the indicator doesn't make the user find their pin again.
      led_gpio: type < 0 ? -1 : pinOf("bdLedPin"),
      led_type: type < 0 ? 0 : type,
      led_inverted: $("bdLedInv").checked,
      btn_gpio: pinOf("bdBtnPin"),
      btn_active_low: $("bdBtnInv").checked,
      env3_enabled: env.enabled,
      env3_sda: env.enabled ? env.sda : +(S.status?.env3?.sda ?? 2),
      env3_scl: env.enabled ? env.scl : +(S.status?.env3?.scl ?? 1),
    }, {
      btn: "bdBtn",
      showError: (msg, key, code) => showSettingError($("bdError"), msg, env3SaveErrorKey(code) || key),
      close: closeBoard,
      then: renderApp,
      busyMsg: t(env.enabled ? "env.checking" : "toast.saving_board"),
      busyLabel: env.enabled ? "env.checking" : "btn.saving",
      mapError: env3SaveError,
      onError: (code) => {
        if (code !== "board_draft_stale") return;
        rejectedBoardDraft = draftIdentity;
        closeBoard();
        void refreshStatus();
      },
    });
  });
}

// ── Live data: POLLING, and deliberately not a push ─────────────────────────────────────────────
// This used to be a /events WebSocket. It was removed, and the reasoning is worth having here
// because the pull to "make it live again" will come back (docs/ARCHITECTURE.md "Push vs. poll"):
// a push fails SILENTLY and GLOBALLY — one queue message dropped by IDF froze the status stream
// until the next reboot with nothing logged and values still flowing (legacy-238), and running the push
// from the poll task put the ~3.5 kB /status builder on the task that owns the X10A UART, which
// overflowed its stack (legacy-241). A poll fails LOUDLY and LOCALLY: one request, one visible error,
// retried on the next tick. Nothing about the dashboard needed the socket.
//
// Two cadences, ONE chain. /values (model-dependent) every 2 s feeds the drawing and the value rows; /status
// (~3.5 kB) every 8 s carries the slow half — model, health, heap, uptime, OTA, the banners. Both
// numbers are the transport's, not the plant's: the poll engine still reads the bus at 1 Hz and the
// schematic's motion is CSS, so this is how fast the SCREEN catches up, not how fast we measure.
//
// The chain is a recursive setTimeout and never setInterval: a slow answer has to delay the next
// request, not queue a second one behind it on a device with a single HTTP worker.
const POLL_VALUES_MS      = 2000;
const POLL_STATUS_MS      = 8000;
const POLL_BACKOFF_MAX_MS = 30000;
// Each poll fetch is BOUNDED, and that is not a nicety. `j()` sets no timeout, so a link that drops
// SILENTLY — no RST, no FIN: the ghost association wifi.cpp's ICMP watchdog exists for — leaves
// fetch waiting on the browser's own default, tens of seconds. For all of it the chain is held by
// _pollBusy, markUnreachable() never runs, and the drawing keeps presenting the last poll as the
// plant's current state. That is the one thing DESIGN.md §5.3 forbids, and it fails by ABSENCE:
// nothing on screen looks wrong. 6 s is 3x the values cadence; a device on a LAN answers /values in
// well under one. Deliberately NOT inside j() — /set_mqtt's pre-flight legitimately blocks ~8 s.
const POLL_TIMEOUT_MS     = 6000;
let _pollTimer = null;
let _pollFails = 0;
let _pollBusy  = false;
let _statusDue = 0;        // performance.now() instant the next /status is due (0 = right now)
// Bumped by every pollNow(). A tick that started earlier compares this against the value it
// captured and stops writing _statusDue when they differ — see pollTick().
let _pollGen   = 0;

// An abort signal that fires after `ms`, or undefined where AbortController is missing (then the
// browser's default bound applies — the same fallback the OTA reboot-watcher takes). The bound is a
// parameter because rebootPoll wants a SHORTER one: its probes are aimed at a board that is still
// down, where a long wait is the normal case rather than the pathological one.
function pollSignal(ms = POLL_TIMEOUT_MS) {
  if (!("AbortController" in window)) return undefined;
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);   // a settled request aborts to nothing
  return c.signal;
}

// Every scheduling path goes through here, and it CLEARS first. That is what makes "one chain" true
// rather than hopeful: pollNow() and a tick finishing can both schedule, and the last one to run
// leaves exactly one timer standing.
function pollSchedule(ms) {
  clearTimeout(_pollTimer);
  _pollTimer = setTimeout(pollTick, ms);
}

let _bootReadyResolve = null;
let _bootReady = null;
function finishBootSetup() {
  const resolve = _bootReadyResolve;
  _bootReadyResolve = null;
  _bootReady = null;
  if (resolve) resolve();
}

async function pollTick() {
  _pollTimer = null;
  // Nobody is looking. Skip the requests and re-check at the normal cadence — the tick itself is
  // kept alive (a few clamped, empty timer wake-ups) rather than stopping the chain, because a
  // chain that only restarts on an event is dead for good if that event never arrives.
  if (document.hidden || S.hpProbeBusy) { pollSchedule(POLL_VALUES_MS); return; }
  // A tick already in flight: never two /values builds queued on one HTTP worker.
  if (_pollBusy) { pollSchedule(POLL_VALUES_MS); return; }

  _pollBusy = true;
  let ok = true;
  let deferredPaint = false;
  // The generation this tick belongs to. A pollNow() landing while the request below is in flight
  // wants the NEXT tick to fetch /status; without this the resumed tick would overwrite its
  // _statusDue = 0 and silently drop that refresh (see the guard at the assignment).
  const gen = _pollGen;
  try {
    if (typeof yieldHistoryToPoll === "function") {
      const settling = yieldHistoryToPoll();
      if (settling) await settling;
    }
    const now = performance.now();
    if (now >= _statusDue) {
      // /values follows immediately.  Defer this full paint so the first load and every 8-second
      // status cycle build the 2,700-node UI once from the complete status+values frame, not once
      // with the previous values and again a few milliseconds later.  On a values failure the
      // status frame is still painted below; only unreachable status skips it via its own banner.
      ok = await refreshStatus(false);
      deferredPaint = ok;
      // `now` is the REQUEST START on purpose: the status cadence is start-to-start, so a slow
      // answer does not stretch it. What must not survive the await is the assignment itself when
      // pollNow() has since demanded a fresh /status — a tab left and re-entered while this
      // request was in flight would otherwise show a status frame up to POLL_STATUS_MS old, which
      // is exactly what returning to the tab is supposed to rule out.
      if (ok && gen === _pollGen) _statusDue = now + POLL_STATUS_MS;
    }
    // /status just failed => the device is unreachable; a second doomed request per tick only
    // doubles the wait for the timeout that decides the backoff.
    if (ok) ok = await refreshValues(!deferredPaint);
    // Wait until locale loading, static DOM localization and event wiring complete before the
    // initial paint, while still overlapping the network /status + /values fetches with /locale.js.
    if (_bootReady) await _bootReady;
    if (deferredPaint) renderApp();
  } catch (error) {
    ok = false;
    console.error("Live update failed", error);
  } finally {
    _pollBusy = false;
    _pollFails = ok ? 0 : Math.min(_pollFails + 1, 4);
    pollSchedule(_pollFails ? Math.min(POLL_VALUES_MS * 2 ** _pollFails, POLL_BACKOFF_MAX_MS)
                            : POLL_VALUES_MS);
  }

  if (ok && typeof recoverOpenHistory === "function") recoverOpenHistory();
  // An already queued disclosure must also settle after a failed live poll. A history endpoint
  // can still answer when /values fails. Leave automatic refreshes behind the live-health gate.
  if (typeof pumpHistoryQueue === "function") pumpHistoryQueue();
}

// Poll right now, status included, and let the chain carry on from there. Used on the first tick
// and whenever the tab becomes visible: coming back must not leave the numbers from whenever the
// tab was last on screen sitting there looking current. It also drops the backoff — a reboot the
// user waited out should not be answered with a 30 s wait.
function pollNow() {
  _statusDue = 0;
  _pollFails = 0;
  // Invalidate any tick already awaiting a response, so its own bookkeeping cannot undo the
  // _statusDue reset above. The backoff is deliberately NOT protected the same way: a request that
  // really did fail while this ran should still count, and the next tick fetches /status anyway.
  _pollGen++;
  pollSchedule(0);
}

function pollStart() {
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollNow(); });
  pollNow();
}

// Stop the chain. The one caller is the GIF recorder (tools/uigif/scenes.js), which needs a STILL
// page: it pauses every CSS animation at a deterministic instant, and a poll landing after that
// could rebuild an element and hand it a fresh, unpaused one — a frame at a random animation phase,
// which is exactly the defect the recorder's whole-cycle arithmetic exists to avoid.
function pollStop() {
  clearTimeout(_pollTimer);
  _pollTimer = null;
}

async function boot() {
  if (!_bootReady) _bootReady = new Promise((resolve) => { _bootReadyResolve = resolve; });
  const bootLang = LANG;
  try {
    const localePromise = loadLocale(bootLang);
    if (typeof pollStart === "function") pollStart();  // overlap /status + /values with /locale.js
    if (!(await localePromise) && LANG === bootLang) LANG = "en";  // device-local asset failure degrades as one language
    applyStaticI18n();       // localise the static index.html markup (data-i18n) before the first render
    labelSchematicHits();    // name the clickable schematic parts from the INSPECT table
    wire();
    initNavigation();        // restore dashboard / Settings / exact popup from the address + history
    let hasOtaCache = false;
    try {
      hasOtaCache = typeof otaCacheStorage === "function" &&
        typeof OTA_RENDER_CACHE_KEY === "string" &&
        !!otaCacheStorage()?.getItem(OTA_RENDER_CACHE_KEY);
    } catch { hasOtaCache = false; }
    if (hasOtaCache && typeof resumeOta === "function")
      resumeOta();           // adopt a cached in-tab OTA download immediately; idle boots discover via /status
  } finally {
    finishBootSetup();
  }
}
boot();
