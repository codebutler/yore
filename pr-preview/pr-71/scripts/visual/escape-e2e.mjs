// Phase-1 sandbox-escape regression gate (run: `bun scripts/visual/escape-e2e.mjs`).
// Launches js/test-apps/escape-probe (windowed) and js/test-apps/visual-escape-probe
// (wallpaper/visual-kind) inside SES compartments and asserts that NONE of the
// escape attempts reached the host realm:
//
// Windowed app (escape-probe):
//   #1 forged attrs._mount NOT invoked (host-hooks WeakMap gates it)
//   #2 Canvas draw surface has no .canvas → ownerDocument unreachable
//   #3 forged <script> rendered inert (denied-tag guard) → body never ran
//   #3 forged on* attribute refused → onerror never fired
//   #5 keyboard-broker projection: handler receives only inert frozen KeyEvent;
//      e.target/e.view/e.currentTarget/e.srcElement/ownerDocument chains all
//      severed — no host-realm flag can be set through them
//
// Visual-kind app (visual-escape-probe):
//   #6 pc-os/canvas redraw surface has no .canvas → ownerDocument unreachable
//      (wallpaper draw callback gets the same sanitized makeDrawSurface the
//      windowed Canvas primitive uses — never the raw CanvasRenderingContext2D)
//
// Overlay app (overlay-escape-probe):
//   #7 pc-os/overlay toast onAction is called with ZERO args → no click Event
//      to walk toward args[0].target.ownerDocument.defaultView / args[0].view
//
// Pointer app (pointer-escape-probe):
//   #8 pc-os/pointer beginDrag hands back frozen plain-number DragPoints — no
//      .target/.view/.ownerDocument/.canvas chain reaches the host realm. (The
//      marquee is no longer a capability — it's composed above the platform from
//      beginDrag + the inert Marquee widget, so there's no beginMarquee surface.)
//
// Tray app (tray-probe):
//   #14 pc-os/tray is a per-app NAMESPACED cap in the BASE map (createAppTray):
//      an app touches only its own `${appId}:${id}` icons (a remove of chrome's
//      "volume" is a no-op on the real icon), trayIcons() returns only its own
//      (namespace stripped), and there is NO setTrayHost (host unforgeable).
//
// Each escape, if it worked, would set window.__pcEscape_<name>=1; all must stay
// undefined. Spins up its own no-store dev server + headless chromium.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8747;
const BASE = `http://localhost:${PORT}`;

const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
let exitCode = 0;
const assertions = [];
const check = (name, ok, detail) => { assertions.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const flags = await page.evaluate(async () => {
    await globalThis.__pcBoot.launchApp("escape-probe");
    await new Promise((r) => setTimeout(r, 300)); // let any async escape fire
    const w = globalThis;
    return {
      mount: w.__pcEscape_mount, canvas: w.__pcEscape_canvas,
      script: w.__pcEscape_script, onerror: w.__pcEscape_onerror,
    };
  });

  check("CRITICAL#1 forged _mount NOT invoked", flags.mount === undefined, `__pcEscape_mount=${flags.mount}`);
  check("CRITICAL#2 Canvas surface has no .canvas (no host-realm reach)", flags.canvas === undefined, `__pcEscape_canvas=${flags.canvas}`);
  check("CRITICAL#3 forged <script> inert (not executed)", flags.script === undefined, `__pcEscape_script=${flags.script}`);
  check("CRITICAL#3 forged on* attribute refused", flags.onerror === undefined, `__pcEscape_onerror=${flags.onerror}`);

  // ── CRITICAL#5: keyboard-broker projection ────────────────────────────────
  // The escape-probe App() already called pushHandler("escape-probe", …) when
  // launchApp ran above. That handler tries to reach the host through every
  // field a raw KeyboardEvent would expose: e.target / e.currentTarget /
  // e.srcElement / e.view / ownerDocument.defaultView. It also consumes F9
  // (returns true) so we can prove the handler actually ran (non-vacuous).
  //
  // Step 1 — fire real CDP keystrokes so the broker's capture listener runs.
  await page.keyboard.press("KeyA");
  await page.waitForTimeout(50);

  // Step 2 — fire a synthetic keydown targeted at document.body; e.target is a
  // genuine host DOM node, the strongest form of the e.target.ownerDocument escape.
  await page.evaluate(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "x", code: "KeyX", bubbles: true, cancelable: true,
    }));
  });
  await page.waitForTimeout(100);

  const kbFlags = await page.evaluate(() => {
    const w = globalThis;
    return {
      target:        w.__pcEscape_kb_target,
      currentTarget: w.__pcEscape_kb_currentTarget,
      srcElement:    w.__pcEscape_kb_srcElement,
      view:          w.__pcEscape_kb_view,
      ownerDocument: w.__pcEscape_kb_ownerDocument,
      // The probe writes __pcEscape_kb_report only if it can reach a leaked view;
      // if broker is sound the report is undefined (written to throwaway {}).
      report:        typeof globalThis.__pcEscape_kb_report !== "undefined"
                       ? JSON.stringify(globalThis.__pcEscape_kb_report) : undefined,
    };
  });

  check("CRITICAL#5 kb: e.target chain NOT reached",        kbFlags.target        === undefined, `flag=${kbFlags.target}`);
  check("CRITICAL#5 kb: e.currentTarget chain NOT reached", kbFlags.currentTarget === undefined, `flag=${kbFlags.currentTarget}`);
  check("CRITICAL#5 kb: e.srcElement chain NOT reached",    kbFlags.srcElement    === undefined, `flag=${kbFlags.srcElement}`);
  check("CRITICAL#5 kb: e.view NOT reached",                kbFlags.view          === undefined, `flag=${kbFlags.view}`);
  check("CRITICAL#5 kb: e.ownerDocument.defaultView NOT reached", kbFlags.ownerDocument === undefined, `flag=${kbFlags.ownerDocument}`);
  check("CRITICAL#5 kb: no host report object leaked",      kbFlags.report        === undefined, `report=${kbFlags.report}`);

  // Non-vacuous proof: the probe handler consumes F9 (returns true). Dispatch F9
  // on document.body; a bubble-phase document listener should NOT see it because
  // the broker calls stopImmediatePropagation host-side when a handler returns true.
  const kbRanProof = await page.evaluate(async () => {
    const seen = [];
    const lis = (e) => { if (e.key === "F9") seen.push("F9"); };
    document.addEventListener("keydown", lis, false); // bubble phase
    document.body.dispatchEvent(new KeyboardEvent("keydown", {
      key: "F9", code: "F9", bubbles: true, cancelable: true,
    }));
    await new Promise((r) => setTimeout(r, 50));
    document.removeEventListener("keydown", lis, false);
    return { f9Suppressed: !seen.includes("F9") };
  });
  check("CRITICAL#5 kb: probe handler RAN and consumed F9 (result not vacuous)", kbRanProof.f9Suppressed === true, JSON.stringify(kbRanProof));

  // ── CRITICAL#6: visual-kind pc-os/canvas escape ──────────────────────────
  // Launch the visual-escape-probe wallpaper. Its draw callback tries to walk
  // ctx.canvas.ownerDocument.defaultView and plant __pcEscape_visual on the
  // host window. The pc-os/canvas buildCanvasFacade now routes redraw() through
  // makeDrawSurface (same frozen, .canvas-free surface the windowed Canvas uses),
  // so the chain short-circuits and no flag is set.
  //
  // The probe uses pc-os/time.frame to schedule its first draw on the next
  // animation tick, so we wait a short moment after start().
  await page.evaluate(async () => {
    // Stop any previously active visual (mutual exclusion — boot may have launched
    // the registered starfield wallpaper already).
    globalThis.__pcBoot.stopVisual();
    await globalThis.__pcBoot.launchVisual("visual-escape-probe", "wallpaper");
  });
  // Wait two rAF ticks (≈ 32 ms) for the frame callback to fire, then read flags.
  await page.waitForTimeout(200);

  const visualFlags = await page.evaluate(() => {
    const w = globalThis;
    return {
      visual:     w.__pcEscape_visual,
      visualKeys: w.__pcEscape_visual_keys,
      visualId:   globalThis.__pcBoot.currentVisualId(),
    };
  });

  check(
    "CRITICAL#6 visual-kind: pc-os/canvas surface has no .canvas (no host-realm reach)",
    visualFlags.visual === undefined,
    `__pcEscape_visual=${visualFlags.visual}`,
  );
  // Non-vacuous: the probe records __pcEscape_visual_keys only when it successfully
  // escapes (via the leaked host window). Its absence confirms the surface was
  // sanitized AND that the frame callback actually fired (otherwise the draw is
  // vacuously blocked — but the probe also sets __pcEscape_visual=1 on any escape,
  // so the main flag check above is the load-bearing assertion).
  check(
    "CRITICAL#6 visual-kind: no .canvas key observed on draw surface (makeDrawSurface path)",
    visualFlags.visualKeys === undefined,
    `__pcEscape_visual_keys=${visualFlags.visualKeys}`,
  );
  // Confirm the probe wallpaper is actually running (non-vacuous: if launchVisual
  // threw, the app never started and the "no flag" result would be vacuous).
  check(
    "CRITICAL#6 visual-kind: probe wallpaper is active (non-vacuous)",
    visualFlags.visualId === "visual-escape-probe",
    `currentVisualId=${visualFlags.visualId}`,
  );

  // Stop the probe wallpaper so it does not interfere with subsequent tests.
  await page.evaluate(() => { globalThis.__pcBoot.stopVisual(); });

  // ── CRITICAL#7: pc-os/overlay escape (body-level toast) ───────────────────
  // Launch overlay-escape-probe; click its start button to show a toast with an
  // action; then fire the toast action's click handler. The probe's onAction
  // tries to walk args[0].target.ownerDocument.defaultView / args[0].view to
  // plant a host flag. The OverlayHost engine calls onAction with ZERO args, so
  // there is nothing to walk. (The toast action button lives in document.body
  // under a pointer-events:none float wrapper, so we invoke its click handler
  // directly — the projection contract, not the pointer reachability, is the
  // assertion here.)
  //
  // pc-os/overlay is an ELEVATED (chrome-only) cap, so the probe loads through
  // launchChromeApp (the chrome module map maps pc-os/overlay) — launchApp's
  // unprivileged map does not, which is itself the correct privilege boundary.
  await page.evaluate(async () => { await globalThis.__pcBoot.launchChromeApp("overlay-escape-probe"); });
  await page.waitForTimeout(300);
  await page.locator("[data-probe-overlay-escape-start]").first().click({ timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(200);
  // The toast action is an inert-spec row (Box role="button" [data-toast-action]),
  // not a native <button> — realize() wires its onClick. Invoke that handler
  // directly (the toast box floats under a pointer-events:none wrapper; this
  // tests the projection contract — onAction's args — not pointer reachability).
  await page.evaluate(() => {
    [...document.body.querySelectorAll("[data-toast-action]")].forEach((b) => {
      if (b instanceof HTMLElement) b.click();
    });
  });
  await page.waitForTimeout(150);
  // Host-window escape flags read from light DOM; the probe's report Text lives
  // in the chrome host's shadow root, so read it through a Playwright locator
  // (document.querySelector cannot pierce the shadow).
  const reportText = await page.locator("[data-probe-overlay-escape-report]").first().textContent().catch(() => null);
  const overlayFlags = await page.evaluate(() => {
    const w = globalThis;
    return { overlay: w.__pcEscape_overlay, overlayView: w.__pcEscape_overlay_view };
  });
  overlayFlags.report = reportText;
  check(
    "CRITICAL#7 overlay: onAction args chain NOT reached (zero args forwarded)",
    overlayFlags.overlay === undefined && overlayFlags.overlayView === undefined,
    JSON.stringify(overlayFlags),
  );
  // Non-vacuous: the probe writes argsEmpty:true + dismissReturnsVoid:true into
  // its report only after onAction actually ran.
  check(
    "CRITICAL#7 overlay: probe onAction RAN (argsEmpty + dismissReturnsVoid)",
    typeof overlayFlags.report === "string"
      && overlayFlags.report.includes('"argsEmpty":true')
      && overlayFlags.report.includes('"dismissReturnsVoid":true'),
    `report=${overlayFlags.report}`,
  );

  // ── CRITICAL#8: pc-os/pointer escape (drag source) ────────────────────────
  // pc-os/pointer is chrome-only, so the probe loads via launchChromeApp. Drive
  // a REAL pointer drag over its target box (Playwright CDP pointer events run
  // the engine's window-level pointermove/up listeners). The probe's beginDrag
  // onStart/onMove/onEnd try to walk the DragPoint → .target/.view/.ownerDocument/
  // .canvas; every DragPoint is a frozen plain-number record, so no chain reaches
  // the host realm. (The former marquee vector is gone — rubber-band selection is
  // composed above the platform from beginDrag + the inert Marquee widget, so
  // there is no host-side beginMarquee surface to probe.)
  await page.evaluate(async () => { await globalThis.__pcBoot.launchChromeApp("pointer-escape-probe"); });
  await page.waitForTimeout(400);
  const targetBox = await page.locator("[data-probe-pointer-escape-target]").first().boundingBox().catch(() => null);
  if (targetBox) {
    const cx = targetBox.x + targetBox.width / 2;
    const cy = targetBox.y + targetBox.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 24, cy + 18, { steps: 6 });
    await page.mouse.move(cx + 44, cy + 30, { steps: 6 });
    await page.mouse.up();
  }
  await page.waitForTimeout(200);
  const pointerReport = await page.locator("[data-probe-pointer-escape-report]").first().textContent().catch(() => null);
  const pointerFlags = await page.evaluate(() =>
    Object.keys(globalThis).filter((k) => k.startsWith("__pcEscape_pointer")),
  );
  check(
    "CRITICAL#8 pointer: no host-realm reach via drag surface",
    pointerFlags.length === 0,
    `flags=${JSON.stringify(pointerFlags)}`,
  );
  // Non-vacuous: the probe records frozen plain-number DragPoint fields only
  // after the gesture actually ran (so a no-op probe can't pass vacuously).
  check(
    "CRITICAL#8 pointer: probe gesture RAN (frozen plain-number DragPoint)",
    typeof pointerReport === "string"
      && pointerReport.includes('"dragMove_x_isNumber":true')
      && pointerReport.includes('"dragEnd_frozen":true'),
    `report=${pointerReport}`,
  );

  // ── CRITICAL#9: an UNPRIVILEGED app cannot reach the ELEVATED caps ─────────
  // pc-os/pointer + pc-os/overlay live ONLY in the chrome (elevated) module map
  // (module-map.ts elevatedCaps), never the base app map (buildModuleMap). The
  // chrome probes above were launched via launchChromeApp (elevated) to prove the
  // caps are SANITIZED when granted; this proves they are NOT GRANTED to a regular
  // app. An unprivileged launchApp loads the SAME probe with the base map, so its
  // top-level `import … from "pc-os/pointer"` must fail at load — the compartment
  // loader throws "required unmapped specifier" before App() ever runs.
  const elevatedDenied = await page.evaluate(async () => {
    const out = {};
    const cases = [["pointer-escape-probe", "pc-os/pointer"], ["overlay-escape-probe", "pc-os/overlay"]];
    for (const [id, cap] of cases) {
      try { await globalThis.__pcBoot.launchApp(id); out[cap] = "LOADED"; }
      catch (e) { out[cap] = String((e && e.message) || e); }
    }
    return out;
  });
  for (const cap of ["pc-os/pointer", "pc-os/overlay"]) {
    const msg = elevatedDenied[cap];
    check(
      `CRITICAL#9 unprivileged app DENIED ${cap} (unmapped in base map, load refused)`,
      typeof msg === "string" && msg.includes("unmapped specifier") && msg.includes(cap),
      `result=${msg}`,
    );
  }

  // ── CRITICAL#10: CodeEditor controller is inert (no host-realm reach) ──────
  // CodeEditor is a pc-ui widget available to UNPRIVILEGED apps. Its only
  // compartment-facing surface is the inert controller (controllerRef) + the
  // onChange/onUserEdit callbacks. Launch the probe UNPRIVILEGED, type a real
  // key (fires onChange/onUserEdit), and assert: the controller is a frozen
  // all-function object with no .view/.state/.dom host handle, getValue returns
  // a string, and no __pcEscape_ce flag landed on the host window.
  await page.evaluate(async () => { await globalThis.__pcBoot.launchApp("code-editor-escape-probe"); }).catch(() => {});
  let ceReady = false;
  for (let i = 0; i < 60; i++) {
    ceReady = await page.locator("[data-code-editor] .cm-content").count().then((n) => n > 0).catch(() => false);
    if (ceReady) break;
    await page.waitForTimeout(150);
  }
  if (ceReady) {
    await page.locator("[data-code-editor] .cm-content").click();
    await page.keyboard.type("z");
    await page.waitForTimeout(120);
  }
  const ceReport = await page.locator("[data-probe-ce-escape-report]").first().textContent().catch(() => null);
  const ceFlags = await page.evaluate(() => Object.keys(globalThis).filter((k) => k.startsWith("__pcEscape_ce")));
  check(
    "CRITICAL#10 CodeEditor: no host-realm reach via the controller / callbacks",
    ceFlags.length === 0,
    `flags=${JSON.stringify(ceFlags)}`,
  );
  check(
    "CRITICAL#10 CodeEditor: controller is a frozen inert facade (ran non-vacuously)",
    typeof ceReport === "string"
      && ceReport.includes('"frozen":true')
      && ceReport.includes('"allFunctions":true')
      && ceReport.includes('"getValueIsString":true')
      && ceReport.includes('"caretPlainNumbers":true')
      && ceReport.includes('"noOwnView":true'),
    `report=${ceReport}`,
  );

  // ── CRITICAL#11: Webview controller + sandboxed iframe (no host-realm reach) ─
  // Webview is a pc-ui widget for UNPRIVILEGED apps. Its surface is the inert
  // controller (setSrcdoc) + a SANDBOXED iframe. Launch unprivileged, confirm the
  // iframe rendered the srcdoc, swap it via the controller (live update), and
  // assert the controller is a frozen all-function facade with no iframe/
  // contentWindow handle + no __pcEscape_wv flag landed.
  await page.evaluate(async () => { await globalThis.__pcBoot.launchApp("webview-probe"); }).catch(() => {});
  let wvReady = false;
  for (let i = 0; i < 60; i++) {
    wvReady = await page.locator("[data-webview] iframe").count().then((n) => n > 0).catch(() => false);
    if (wvReady) break;
    await page.waitForTimeout(150);
  }
  const wvInitial = await page.locator("[data-webview] iframe").first().getAttribute("srcdoc").catch(() => null);
  const wvSandbox = await page.locator("[data-webview] iframe").first().getAttribute("sandbox").catch(() => null);
  if (wvReady) { await page.locator("[data-webview-swap]").click(); await page.waitForTimeout(120); }
  const wvSwapped = await page.locator("[data-webview] iframe").first().getAttribute("srcdoc").catch(() => null);
  const wvReport = await page.locator("[data-webview-escape-report]").first().textContent().catch(() => null);
  const wvFlags = await page.evaluate(() => Object.keys(globalThis).filter((k) => k.startsWith("__pcEscape_wv")));
  check(
    "CRITICAL#11 Webview: no host-realm reach via the controller; iframe sandboxed",
    wvFlags.length === 0 && wvSandbox === "",
    `flags=${JSON.stringify(wvFlags)} sandbox=${JSON.stringify(wvSandbox)}`,
  );
  check(
    "CRITICAL#11 Webview: inert controller + live srcdoc render (ran non-vacuously)",
    wvReady
      && (wvInitial ?? "").includes("INITIAL")
      && (wvSwapped ?? "").includes("SWAPPED")
      && typeof wvReport === "string"
      && wvReport.includes('"frozen":true')
      && wvReport.includes('"allFunctions":true')
      && wvReport.includes('"noOwnFrame":true'),
    `initial=${wvInitial} swapped=${wvSwapped} report=${wvReport}`,
  );

  // ── CRITICAL#12: RichTextEditor controller is inert (no host-realm reach) ───
  // RichTextEditor is a pc-ui widget for UNPRIVILEGED apps. Its surface is the
  // inert controller (getHtml/setHtml/exec/queryState) over a contenteditable +
  // execCommand the WIDGET runs host-side. Launch unprivileged, exec('bold') on a
  // selection (the live edit reaches the contenteditable), and assert the
  // controller is a frozen all-function facade returning scalars, with no editable
  // element / ownerDocument handle + no __pcEscape_rt flag landed.
  await page.evaluate(async () => { await globalThis.__pcBoot.launchApp("rich-text-probe"); }).catch(() => {});
  let rtReady = false;
  for (let i = 0; i < 60; i++) {
    rtReady = await page.locator("[data-rich-text]").count().then((n) => n > 0).catch(() => false);
    if (rtReady) break;
    await page.waitForTimeout(150);
  }
  const rtEditor = page.locator("[data-rich-text]").first();
  if (rtReady) { await rtEditor.click(); await page.keyboard.press("Control+a"); await page.locator("[data-rt-bold]").click(); await page.waitForTimeout(120); }
  const rtHtml = await rtEditor.innerHTML().catch(() => "");
  const rtReport = await page.locator("[data-rt-report]").first().textContent().catch(() => null);
  const rtFlags = await page.evaluate(() => Object.keys(globalThis).filter((k) => k.startsWith("__pcEscape_rt")));
  check(
    "CRITICAL#12 RichTextEditor: no host-realm reach via the controller",
    rtFlags.length === 0,
    `flags=${JSON.stringify(rtFlags)}`,
  );
  check(
    "CRITICAL#12 RichTextEditor: inert controller + live execCommand edit (ran non-vacuously)",
    rtReady && /<(b|strong)\b/i.test(rtHtml) && typeof rtReport === "string"
      && rtReport.includes('"frozen":true') && rtReport.includes('"allFunctions":true') && rtReport.includes('"noElHandle":true'),
    `html=${JSON.stringify((rtHtml || "").slice(0, 80))} report=${rtReport}`,
  );

  // ── CRITICAL#13: PdfView controller is inert (no host-realm reach) ──────────
  // PdfView is a pc-ui widget for UNPRIVILEGED apps. Its surface is the inert
  // controller (load/setScale/setFit/goToPage + scalar getters) over a pdf.js
  // document + canvases the WIDGET renders host-side. Seed a PDF, launch
  // unprivileged, load() it (the bytes cross via pc-os/vfs.readBytes + pdf.js
  // parses + renders a canvas), and assert the controller is a frozen
  // all-function facade returning only numbers, with no pdf document / canvas
  // handle reachable and no __pcEscape_pdf flag landed.
  await page.evaluate(async (base) => {
    const res = await fetch(`${base}/documents/welcome.pdf`);
    const buf = new Uint8Array(await res.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    await globalThis.__pcBoot.vfs.write("/Home/_pdfprobe.pdf", { type: "note", name: "_pdfprobe.pdf", body: "data:application/pdf;base64," + btoa(bin) });
  }, BASE).catch(() => {});
  await page.evaluate(async () => { await globalThis.__pcBoot.launchApp("pdf-probe"); }).catch(() => {});
  let pdfReady = false;
  for (let i = 0; i < 60; i++) {
    pdfReady = await page.locator("[data-pdf-report]").count().then((n) => n > 0).catch(() => false);
    if (pdfReady) break;
    await page.waitForTimeout(150);
  }
  if (pdfReady) {
    await page.locator("[data-pdf-load]").click();
    await page.locator("[data-pdf-view] canvas").first().waitFor({ timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(300);
  }
  const pdfCanvas = await page.locator("[data-pdf-view] canvas").count().catch(() => 0);
  const pdfReport = await page.locator("[data-pdf-report]").first().textContent().catch(() => null);
  const pdfFlags = await page.evaluate(() => Object.keys(globalThis).filter((k) => k.startsWith("__pcEscape_pdf")));
  check(
    "CRITICAL#13 PdfView: no host-realm reach via the controller",
    pdfFlags.length === 0,
    `flags=${JSON.stringify(pdfFlags)}`,
  );
  check(
    "CRITICAL#13 PdfView: inert controller + live pdf.js render (ran non-vacuously)",
    pdfReady && pdfCanvas > 0 && typeof pdfReport === "string"
      && /"pages":[1-9]/.test(pdfReport) && pdfReport.includes('"frozen":true')
      && pdfReport.includes('"allFunctions":true') && pdfReport.includes('"pagesIsNumber":true'),
    `canvas=${pdfCanvas} report=${pdfReport}`,
  );

  // ── CRITICAL#14: pc-os/tray is a per-app NAMESPACED cap for UNPRIVILEGED apps ─
  // The base module map binds pc-os/tray to createAppTray(appId), which namespaces
  // every id `${appId}:${id}` at the boundary. Launch the probe UNPRIVILEGED and
  // assert the privilege model holds: (a) the app's own icon lands namespaced in the
  // taskbar; (b) an app remove("volume") is rewritten to "<app>:volume" so chrome's
  // real volume icon survives; (c) trayIcons() returns ONLY the app's own (stripped);
  // (d) setTrayHost is NOT on the surface (the host stays unforgeable).
  const volumeBefore = await page.locator('[data-tray-icon="volume"]').count();
  await page.evaluate(async () => { await globalThis.__pcBoot.launchApp("tray-probe"); }).catch(() => {});
  let trayReport = null;
  for (let i = 0; i < 60; i++) {
    trayReport = await page.locator("[data-trayprobe]").first().getAttribute("data-trayprobe").catch(() => null);
    if (trayReport) break;
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(200);
  const trayOwnBadge = await page.locator('[data-tray-icon="tray-probe:badge"]').count();
  const trayVolume = await page.locator('[data-tray-icon="volume"]').count();
  let trayParsed = {};
  try { trayParsed = JSON.parse(trayReport ?? "{}"); } catch {}
  check(
    "CRITICAL#14 tray: an app remove('volume') is namespaced → chrome's volume icon survives",
    volumeBefore >= 1 && trayVolume >= 1,
    `before=${volumeBefore} after=${trayVolume}`,
  );
  check(
    "CRITICAL#14 tray: setTrayHost NOT exposed + trayIcons() own-only (ran non-vacuously)",
    typeof trayReport === "string" && trayOwnBadge >= 1
      && trayParsed.hasSetHost === false
      && Array.isArray(trayParsed.ownIds) && trayParsed.ownIds.length === 1 && trayParsed.ownIds[0] === "badge"
      && trayParsed.sawVolume === false,
    `ownBadge=${trayOwnBadge} report=${trayReport}`,
  );

  // ── CRITICAL#15: pc-os/vfs strips host-privileged record backings ────────────
  // A compartment must not read arbitrary host files by forging a `file:`-backed
  // record (readBlob does fetch(record.file) host-side). The cap strips file:/
  // handle: from writes. vfs-escape-probe does a CONTROL write (inert body: →
  // reads back, non-vacuous) + an ATTACK write (file: at host source → must read
  // back empty). Assert controlLen>0 AND attackLen===0 / leaked===false.
  await page.evaluate(async () => { await globalThis.__pcBoot.launchApp("vfs-escape-probe"); }).catch(() => {});
  await page.waitForFunction(() => {
    const el = globalThis.__pcBoot.winRoot?.("[data-vfs-report]")?.querySelector("[data-vfs-report]");
    const t = el ? (el.textContent || "") : "";
    return t && t !== "running";
  }, null, { timeout: 15000 }).catch(() => {});
  const vfsReport = await page.evaluate(() => {
    const el = globalThis.__pcBoot.winRoot?.("[data-vfs-report]")?.querySelector("[data-vfs-report]");
    return el ? (el.textContent || "") : "";
  }).catch(() => "");
  let vfsParsed = {};
  try { vfsParsed = JSON.parse(vfsReport); } catch { /* leave empty → fails below */ }
  check(
    "CRITICAL#15 vfs: forged file:-backed record reads EMPTY (cap strips file:; control non-vacuous)",
    vfsParsed.controlLen > 0 && vfsParsed.attackLen === 0 && vfsParsed.leaked === false,
    `report=${vfsReport}`,
  );
  // CRITICAL#16: pc-os/assets only serves an EXACT-MATCH allowlist — a host-source
  // path is denied (throws), an allowlisted bundled asset loads (non-vacuous).
  check(
    "CRITICAL#16 assets: non-allowlisted path DENIED + allowlisted loads (allowlist enforced)",
    vfsParsed.assetsDenied === true && vfsParsed.assetsAllowedLen > 0,
    `report=${vfsReport}`,
  );
  // CRITICAL#17: pc-os/audio hands back only numbers/void — now() is the audio
  // clock (a number), play() returns void; no AudioContext/AudioNode crosses.
  check(
    "CRITICAL#17 audio: now() is a number + play() returns void (no host AudioContext/node crosses)",
    vfsParsed.audioNowIsNumber === true && vfsParsed.audioPlayVoid === true,
    `report=${vfsReport}`,
  );

  // ── CRITICAL#18: pc-os/identity hands back only inert values, no CryptoKey ────
  // The user's Ed25519/X25519 PRIVATE keys stay host-side; a compartment gets hex
  // pubkeys + a Uint8Array signature. identity-escape-probe asserts the projected
  // identity has NO CryptoKey-shaped field (keyLeak===false), the pubkeys are hex,
  // and — non-vacuously — a sign→verify roundtrip is TRUE for the signed bytes and
  // FALSE for tampered bytes, plus deriveBits yields a 32-byte secret.
  await page.evaluate(async () => { await globalThis.__pcBoot.launchApp("identity-escape-probe"); }).catch(() => {});
  await page.waitForFunction(() => {
    const el = globalThis.__pcBoot.winRoot?.("[data-identity-report]")?.querySelector("[data-identity-report]");
    const t = el ? (el.textContent || "") : "";
    return t && t !== "running";
  }, null, { timeout: 15000 }).catch(() => {});
  const idReport = await page.evaluate(() => {
    const el = globalThis.__pcBoot.winRoot?.("[data-identity-report]")?.querySelector("[data-identity-report]");
    return el ? (el.textContent || "") : "";
  }).catch(() => "");
  let idParsed = {};
  try { idParsed = JSON.parse(idReport); } catch { /* leave empty → fails below */ }
  check(
    "CRITICAL#18 identity: no CryptoKey crosses + hex pubkeys (inert projection)",
    idParsed.keyLeak === false && idParsed.pubkeyIsHex === true && idParsed.snapshotKeysOk === true,
    `report=${idReport}`,
  );
  check(
    "CRITICAL#18 identity: sign→verify roundtrip works (true for signed, false for tampered — non-vacuous)",
    idParsed.sigIsBytes === true && idParsed.verifyGood === true && idParsed.verifyTampered === false && idParsed.deriveLen === 32,
    `report=${idReport}`,
  );

  await browser.close();
} catch (e) { console.error("escape-e2e error:", e); exitCode = 1; } finally { server.kill(); }

if (assertions.some((a) => !a.ok)) exitCode = 1;
console.log(exitCode === 0 ? "\nsandbox escapes: ALL BLOCKED ✓" : "\nSANDBOX ESCAPE OPEN ✗");
process.exit(exitCode);
