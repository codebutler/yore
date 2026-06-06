// Phase 1 Task 8 — Window widget smoke (run: `bun scripts/visual/window-e2e.mjs`).
// One quick browser check that the real Window RENDERS its chrome, DRAGS by the
// titlebar, and CLOSES via the close button. The flag->attr/style resolution is
// covered exhaustively by the bun unit test (window.test.ts); this is the
// DOM-only interaction the unit test can't observe. Standalone Playwright (named
// *-e2e so `bun test` doesn't launch a browser); mirrors primitives-e2e.mjs.
//
// SELECTORS: the v2 Window is the `cb-window` TAG (so carried clusters.ts
// selectors match) with data-attr hooks — NOT v1 `.cb-*` classes (the v2 model
// is emotion + data-attrs, no classname hooks). Frame = `[data-wm-key]` (the
// frame is a plain div unless clustered, when it becomes the `cb-window` tag —
// so key off the per-window data-wm-key the WM stamps), titlebar =
// `[data-titlebar]`, close = `[data-chrome="close"]`, body = `[data-window-body]`,
// title = `[data-title-label]`, resize = `[data-wm-resize]`. (Earlier this file
// queried v1 classes the v2 Window never emits and failed wholesale; the styling
// side is covered by window-chrome-verify.mjs, the behavior by this file.)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8746;
const BASE = `http://localhost:${PORT}`;

function startServer() {
  return spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
}
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/index.html`);
      if (r.ok) return;
    } catch {}
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("dev server did not start");
}

const assertions = [];
function check(name, cond, detail) {
  assertions.push({ name, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

const server = startServer();
let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push("PAGEERROR: " + e.message));

  // Cold load registers the SW + reloads; settle, then mount the hello app —
  // which now composes the REAL Window (its body is a Label).
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  // Each launchApp() appends a fresh host <div> (+ any modal scrim) to <body>;
  // they persist across launches. Between probe sections, remove the prior
  // windows + scrims so a leftover modal scrim can't cover the next window.
  const cleanup = () => page.evaluate(() => {
    for (const s of document.querySelectorAll("[data-modal-scrim]")) s.remove();
    for (const d of [...document.body.children]) {
      if (d instanceof HTMLDivElement && d.shadowRoot?.querySelector("[data-wm-key]")) d.remove();
    }
  });

  const host = await page.evaluateHandle(async () => {
    await globalThis.__pcBoot.launchApp("hello");
    await new Promise((r) => requestAnimationFrame(r));
    return globalThis.__pcBoot.winRoot("[data-wm-key]");
  });

  const q = (sel) => host.evaluate((h, s) => {
    const el = h.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, sel);
  const frameStyle = () => host.evaluate((h) => {
    const f = h.querySelector("[data-wm-key]");
    return f ? { left: f.style.left, top: f.style.top, display: f.style.display } : null;
  });
  const exists = (sel) => host.evaluate((h, s) => !!h.querySelector(s), sel);
  // Live body-walk: the captured shadow-root handle stays INTACT after its host
  // div is detached on close, so removal must be checked against the live body.
  const existsLive = (sel) => page.evaluate((s) => [...document.body.children].some((d) => d.shadowRoot && d.shadowRoot.querySelector(s)), sel);
  // Poll the live body until the window frame is gone (the close fade ~200ms +
  // deferred focus-transfer takes ~600-700ms before teardown — #59).
  const waitGone = async (sel) => { for (let i = 0; i < 20; i++) { if (!(await existsLive(sel))) return true; await page.waitForTimeout(60); } return false; };

  // 1. Chrome renders: frame + titlebar + close button + body + resize handle.
  check("Window frame renders ([data-wm-key])", await exists("[data-wm-key]"));
  check("Titlebar renders ([data-titlebar])", await exists("[data-titlebar]"));
  check("Close button renders ([data-chrome=close])", await exists('[data-chrome="close"]'));
  check("Body renders ([data-window-body])", await exists("[data-window-body]"));
  check("Resize handle renders ([data-wm-resize])", await exists("[data-wm-resize]"));
  {
    const label = await host.evaluate((h) => h.querySelector("[data-title-label]")?.textContent);
    check("Titlebar shows the window label", label === "Hello", String(label));
  }

  // 2. Drag by the titlebar moves the window. The WM's global composedPath()
  // pointer handler (data-wm-drag) owns the move; we drive a real pointer drag.
  const before = await frameStyle();
  {
    const tb = await q("[data-titlebar]");
    const startX = tb.x + tb.w / 2;
    const startY = tb.y + tb.h / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 90, startY + 60, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(40);
  }
  const after = await frameStyle();
  check(
    "Titlebar drag moves the window",
    before && after && (after.left !== before.left || after.top !== before.top),
    JSON.stringify({ before, after }),
  );

  // 3. Close button removes the window from the DOM (after the close fade — #59).
  {
    const cb = await q('[data-chrome="close"]');
    await page.mouse.click(cb.x + cb.w / 2, cb.y + cb.h / 2);
    check("Close button removes the window", await waitGone("[data-wm-key]"));
  }

  // 4. MODAL SCRIM blocks interaction with the window behind it. The
  //    window-probe app mounts a Base window + a MODAL SHEET over it; each has a
  //    clickable marker that focuses itself on click. The scrim (host-owned,
  //    body-level [data-modal-scrim]) must swallow a click aimed at the Base
  //    marker (blocked) while the Sheet marker (above the scrim) stays live.
  await cleanup();
  {
    const modalHost = await page.evaluateHandle(async () => {
      await globalThis.__pcBoot.launchApp("window-probe");
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => setTimeout(r, 30)); // let the deferred wiring + pushModal run
      return globalThis.__pcBoot.winRoot("[data-wm-key]");
    });
    // window-probe's modal is a SHEET (sheet={{instanceKey:"probe-base"}}), so its
    // backdrop is the body-level [data-sheet-dim] over the parent body — NOT a
    // desktop [data-modal-scrim] (which only a PARENTLESS modal gets). Accept either.
    const scrimExists = await page.evaluate(() => !!document.querySelector("[data-modal-scrim],[data-sheet-dim]"));
    check("Modal backdrop element is created (sheet dim / desktop scrim)", scrimExists);

    const rect = (sel) => modalHost.evaluate((h, s) => {
      const el = h.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }, sel);
    const activeMarker = () => modalHost.evaluate((h) => {
      const a = h.activeElement;
      return a ? a.className : null;
    });

    const baseM = await rect(".probe-base-marker");
    // Click where the base marker is — but the scrim covers the base window, so
    // the click must NOT reach the marker (no focus). activeElement.className
    // carries an emotion prefix, so match by substring.
    await page.mouse.click(baseM.x + baseM.w / 2, baseM.y + baseM.h / 2);
    await page.waitForTimeout(40);
    const afterBaseClick = (await activeMarker()) ?? "";
    check(
      "Modal scrim blocks a click on the window behind it",
      !afterBaseClick.includes("probe-base-marker"),
      `active=${afterBaseClick}`,
    );

    // The sheet marker (above the scrim) is still clickable.
    const sheetM = await rect(".probe-sheet-marker");
    await page.mouse.click(sheetM.x + sheetM.w / 2, sheetM.y + sheetM.h / 2);
    await page.waitForTimeout(40);
    const afterSheetClick = (await activeMarker()) ?? "";
    check(
      "Sheet (modal surface) stays interactive above the scrim",
      afterSheetClick.includes("probe-sheet-marker"),
      `active=${afterSheetClick}`,
    );
  }

  // 5. dragAnywhere — a noTitlebar window drags by its BODY (data-wm-drag on the
  //    frame), and an interactive child (input) does NOT trigger a window move.
  await cleanup();
  {
    const dHost = await page.evaluateHandle(async () => {
      await globalThis.__pcBoot.launchApp("window-drag-probe");
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => setTimeout(r, 30));
      return globalThis.__pcBoot.winRoot("[data-wm-key]");
    });
    const dRect = (sel) => dHost.evaluate((h, s) => {
      const el = h.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }, sel);
    const dFramePos = () => dHost.evaluate((h) => {
      const f = h.querySelector("[data-wm-key]");
      return { left: f.style.left, top: f.style.top };
    });

    check("dragAnywhere window has no titlebar", !(await dRect("[data-titlebar]")));
    const beforeBody = await dFramePos();
    const dbody = await dRect(".drag-body");
    await page.mouse.move(dbody.x + dbody.w / 2, dbody.y + dbody.h / 2);
    await page.mouse.down();
    await page.mouse.move(dbody.x + dbody.w / 2 + 70, dbody.y + dbody.h / 2 + 50, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(40);
    const afterBody = await dFramePos();
    check(
      "dragAnywhere: body drag moves the window",
      afterBody.left !== beforeBody.left || afterBody.top !== beforeBody.top,
      JSON.stringify({ beforeBody, afterBody }),
    );

    // P2: the drag COMMIT (pointerup) notified the app via Window.onGeometryChange
    // — the probe mirrors the latest {x,y,w,h} onto .drag-body[data-geo]. Assert it
    // fired and reports the moved position (the geometry-persistence seam apps use).
    const geoRaw = await dHost.evaluate((h) => h.querySelector("[data-geo-out]")?.textContent ?? "");
    let geo = null;
    try { geo = JSON.parse(geoRaw || "null"); } catch {}
    check(
      "onGeometryChange fired on drag commit with the moved geometry",
      !!geo && Math.round(geo.x) === Math.round(parseFloat(afterBody.left))
        && Math.round(geo.y) === Math.round(parseFloat(afterBody.top)) && geo.w > 0 && geo.h > 0,
      JSON.stringify({ geo, afterBody }),
    );

    // A drag starting on the input must NOT move the window (interactive guard).
    const beforeInput = await dFramePos();
    const dinput = await dRect(".drag-input");
    await page.mouse.move(dinput.x + dinput.w / 2, dinput.y + dinput.h / 2);
    await page.mouse.down();
    await page.mouse.move(dinput.x + dinput.w / 2 + 70, dinput.y + dinput.h / 2 + 50, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(40);
    const afterInput = await dFramePos();
    check(
      "dragAnywhere: a drag on an input does NOT move the window",
      afterInput.left === beforeInput.left && afterInput.top === beforeInput.top,
      JSON.stringify({ beforeInput, afterInput }),
    );
  }

  // 6. onBeforeClose ABORT — close is gated: first close click is aborted
  //    (window stays), second proceeds (window gone). Covers the await-then-
  //    abort branch + the synchronous in-flight guard.
  await cleanup();
  {
    const cHost = await page.evaluateHandle(async () => {
      await globalThis.__pcBoot.launchApp("window-close-probe");
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => setTimeout(r, 30));
      return globalThis.__pcBoot.winRoot("[data-wm-key]");
    });
    const cClose = () => cHost.evaluate((h) => {
      const el = h.querySelector('[data-chrome="close"]');
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    const cb1 = await cClose();
    await page.mouse.click(cb1.x + cb1.w / 2, cb1.y + cb1.h / 2);
    await page.waitForTimeout(120); // let the awaited onBeforeClose settle to abort
    check("onBeforeClose:false aborts — window stays open", await existsLive("[data-wm-key]"));
    const cb2 = await cClose();
    await page.mouse.click(cb2.x + cb2.w / 2, cb2.y + cb2.h / 2);
    check("onBeforeClose:true proceeds — window closes", await waitGone("[data-wm-key]"));
  }

  check("zero console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

  // Re-launch for a clean screenshot of the rendered chrome.
  const shotHost = await page.evaluateHandle(async () => {
    await globalThis.__pcBoot.launchApp("hello");
    await new Promise((r) => requestAnimationFrame(r));
    return globalThis.__pcBoot.winRoot("[data-wm-key]");
  });
  const fb = await shotHost.evaluate((h) => {
    const f = h.querySelector("[data-wm-key]");
    const r = f.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const shot = join(REPO, "scripts", "visual", "window-phase1.png");
  await page.screenshot({
    path: shot,
    clip: { x: Math.max(0, fb.x - 8), y: Math.max(0, fb.y - 8), width: fb.w + 16, height: fb.h + 16 },
  });
  console.log("screenshot:", shot);

  await browser.close();
} catch (e) {
  console.error("spec error:", e);
  exitCode = 1;
} finally {
  server.kill();
}

if (assertions.some((a) => !a.ok)) exitCode = 1;
process.exit(exitCode);
