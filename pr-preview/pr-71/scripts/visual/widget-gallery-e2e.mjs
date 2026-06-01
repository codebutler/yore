// Widget Gallery v2 smoke + capture (run: `bun scripts/visual/widget-gallery-e2e.mjs`).
// Launches the v2 widget-gallery app inside its SES compartment, asserts it boots
// with ZERO console errors and that every manifest widget rendered a
// [data-widget="<id>"] cell, then screenshots the full window + each cell
// (scripts/visual/widget-parity/v2/<id>.png — the v2 half of the parity harness).
// Standalone Playwright (named *-e2e so `bun test` doesn't launch a browser).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";
import { WIDGETS } from "./widgets/manifest.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8761;
const BASE = `http://localhost:${PORT}`;
const OUT_DIR = join(REPO, "scripts", "visual", "widget-parity", "v2");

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

mkdirSync(OUT_DIR, { recursive: true });
const server = startServer();
let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push("PAGEERROR: " + e.message));

  // Cold load registers the SW + reloads; settle, then launch the app.
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const host = await page.evaluateHandle(async () => {
    const h = await globalThis.__pcBoot.launchApp("widget-gallery");
    await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => setTimeout(r, 300));
    return h;
  });

  // Freeze animations/transitions INSIDE the window's shadow root (a document-
  // level sheet can't cross the boundary).
  await host.evaluate((h) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}");
    h.shadowRoot.adoptedStyleSheets = [...h.shadowRoot.adoptedStyleSheets, sheet];
  });

  const ids = WIDGETS.map((w) => w.id);
  const found = await host.evaluate((h) => {
    const root = h.shadowRoot;
    const cells = Array.from(root.querySelectorAll("[data-widget]"));
    return cells.map((c) => c.getAttribute("data-widget"));
  });
  const missing = ids.filter((id) => !found.includes(id));
  const extra = found.filter((id) => !ids.includes(id));

  check("titlebar rendered (real Window chrome)", await host.evaluate((h) => !!h.shadowRoot.querySelector("[data-titlebar]")));
  check("every manifest widget has a [data-widget] cell", missing.length === 0, missing.length ? "missing: " + missing.join(", ") : `${found.length} cells`);
  check("no unexpected cells", extra.length === 0, extra.join(", "));
  check("zero console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

  // Full-window baseline shot.
  const frameBox = await host.evaluate((h) => {
    const frame = h.shadowRoot.querySelector("[data-wm-key]");
    if (!frame) return null;
    const r = frame.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const fullShot = join(REPO, "scripts", "visual", "widget-gallery-v2.png");
  await page.screenshot({
    path: fullShot,
    clip: frameBox
      ? { x: Math.max(0, frameBox.x - 6), y: Math.max(0, frameBox.y - 6), width: frameBox.width + 12, height: frameBox.height + 12 }
      : undefined,
  });
  console.log("full screenshot:", fullShot);

  // Per-cell shots (the v2 half of the parity harness).
  let shot = 0;
  for (const id of found) {
    const box = await host.evaluate((h, wid) => {
      const el = h.shadowRoot.querySelector(`[data-widget="${wid}"]`);
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }, id);
    if (!box || box.width < 1 || box.height < 1) { check(`cell ${id} has a layout box`, false, JSON.stringify(box)); continue; }
    await page.screenshot({ path: join(OUT_DIR, `${id}.png`), clip: { x: box.x, y: box.y, width: box.width, height: box.height } });
    shot++;
  }
  check("captured a shot per cell", shot === found.length, `${shot}/${found.length}`);
  console.log("per-cell shots →", OUT_DIR);

  await browser.close();
} catch (e) {
  console.error("gallery e2e error:", e);
  exitCode = 1;
} finally {
  server.kill();
}

if (assertions.some((a) => !a.ok)) exitCode = 1;
process.exit(exitCode);
