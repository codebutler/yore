// Document-window titlebar e2e + capture (run: `bun scripts/visual/docwindow-e2e.mjs`).
// Phase 4, slice 1a — the Window `document` config seams:
//   • file-icon | non-uppercased filename | chevron click zone ([data-document-title])
//   • a REACTIVE label accessor → live retitle (rename in place)
//   • a REACTIVE dirty flag → [data-dirty] on the frame → red close-button tint
//   • onTitleClick (250ms defer) / onTitleDoubleClick (pre-empts the menu)
// Launches js/test-apps/doc-probe and asserts each seam, then captures clean / dirty /
// renamed PNGs for the visual check against the v1 .cb-title[data-document-title].
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8783, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer() { for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); } throw new Error("no server"); }
const checks = []; const check = (n, ok, d) => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
let exitCode = 0;

try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 640, height: 420 } });
  const logs = [], errs = [];
  page.on("console", m => { if (m.type() === "error") errs.push(m.text()); else logs.push(m.text()); });
  page.on("pageerror", e => errs.push("PE:" + e.message));
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(800);

  await page.evaluate(async () => {
    await globalThis.__pcBoot.launchApp("doc-probe");
    await new Promise(r => setTimeout(r, 150));
  });

  // Read the titlebar state out of the app's shadow root.
  const read = () => page.evaluate(() => {
    const root = globalThis.__pcBoot.winRoot("[data-window-body]");
    const frame = root.querySelector("[data-wm-key]");
    const zone = root.querySelector("[data-document-title]");
    const label = root.querySelector("[data-title-label]");
    const icon = zone ? zone.querySelector("span") : null; // the file glyph
    const r = frame ? frame.getBoundingClientRect() : null;
    return {
      hasZone: !!zone,
      hasNoDrag: zone ? zone.hasAttribute("data-no-drag") : false,
      label: label ? label.textContent : null,
      dirty: frame ? frame.hasAttribute("data-dirty") : null,
      hasIcon: !!icon,
      rect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
    };
  });
  const clickBody = (text) => page.evaluate((t) => {
    const root = globalThis.__pcBoot.winRoot("[data-window-body]");
    const btn = [...root.querySelectorAll('[role="button"]')].find(b => (b.textContent || "").includes(t));
    if (btn) btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return !!btn;
  }, text);
  const clip = (r) => ({ x: Math.max(0, r.x - 4), y: Math.max(0, r.y - 4), width: r.w + 8, height: r.h + 8 });

  // --- 1. document titlebar renders the icon|label|chevron click zone -------
  const r0 = await read();
  check("document title zone renders ([data-document-title])", r0.hasZone);
  check("zone opts out of window drag ([data-no-drag])", r0.hasNoDrag);
  check("leading file glyph present", r0.hasIcon);
  check("filename is non-uppercased + from the accessor", r0.label === "My Notes.txt", "label=" + r0.label);
  check("starts clean (no [data-dirty])", r0.dirty === false);
  if (r0.rect) await page.screenshot({ path: join(REPO, "scripts", "visual", "docwindow-clean.png"), clip: clip(r0.rect) });

  // --- 2. reactive dirty → [data-dirty] toggles live ------------------------
  await clickBody("toggle dirty"); await page.waitForTimeout(60);
  const r1 = await read();
  check("toggling dirty sets [data-dirty] on the frame (reactive effect)", r1.dirty === true);
  // Hover the close button so the red X glyph (opacity 0 until hover, v1 parity)
  // shows in the capture — making the dirty tint unmistakable in the diff.
  const closeC = await page.evaluate(() => {
    const c = globalThis.__pcBoot.winRoot("[data-window-body]").querySelector('[data-chrome="close"]');
    const r = c.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(closeC.x, closeC.y); await page.waitForTimeout(220);
  if (r1.rect) await page.screenshot({ path: join(REPO, "scripts", "visual", "docwindow-dirty.png"), clip: clip(r1.rect) });
  await page.mouse.move(5, 5); await page.waitForTimeout(60);
  await clickBody("toggle dirty"); await page.waitForTimeout(60);
  check("toggling back clears [data-dirty]", (await read()).dirty === false);

  // --- 3. reactive label accessor → live retitle (rename in place) ----------
  await clickBody("rename file"); await page.waitForTimeout(60);
  const r2 = await read();
  check("renaming updates the titlebar label in place (reactive child)", r2.label === "Renamed Report.txt", "label=" + r2.label);
  if (r2.rect) await page.screenshot({ path: join(REPO, "scripts", "visual", "docwindow-renamed.png"), clip: clip(r2.rect) });

  // --- 4. single click → onTitleClick after the 250ms defer -----------------
  logs.length = 0;
  await page.evaluate(() => globalThis.__pcBoot.winRoot("[data-window-body]").querySelector("[data-document-title]").dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await page.waitForTimeout(330);
  // The sandbox console prefixes app logs with the app id ("[doc-probe] …"), so
  // match by substring rather than exact equality.
  const logged = (s) => logs.some(l => l.includes(s));
  check("single click fires onTitleClick (after 250ms defer)", logged("titleClick"), "logs=" + JSON.stringify(logs));

  // --- 5. double click pre-empts the menu, fires onTitleDoubleClick ---------
  logs.length = 0;
  await page.evaluate(() => {
    const z = globalThis.__pcBoot.winRoot("[data-window-body]").querySelector("[data-document-title]");
    z.dispatchEvent(new MouseEvent("click", { bubbles: true }));   // arms the 250ms timer
    z.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); // must cancel it
  });
  await page.waitForTimeout(330);
  check("double click fires onTitleDoubleClick", logged("titleDoubleClick"), "logs=" + JSON.stringify(logs));
  check("double click PRE-EMPTS the single-click menu (no titleClick)", !logged("titleClick"), "logs=" + JSON.stringify(logs));

  check("no console/page errors", errs.length === 0, errs.join(" | "));
  await browser.close();
} catch (e) { console.error("err:", e); exitCode = 1; } finally { server.kill(); }
if (checks.some(c => !c)) exitCode = 1;
process.exit(exitCode);
