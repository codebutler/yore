// Phase-1 sandbox-escape regression gate (run: `bun scripts/visual/escape-e2e.mjs`).
// Launches js/apps/escape-probe (windowed) and js/apps/visual-escape-probe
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

  await browser.close();
} catch (e) { console.error("escape-e2e error:", e); exitCode = 1; } finally { server.kill(); }

if (assertions.some((a) => !a.ok)) exitCode = 1;
console.log(exitCode === 0 ? "\nsandbox escapes: ALL BLOCKED ✓" : "\nSANDBOX ESCAPE OPEN ✗");
process.exit(exitCode);
