// Phase 1 Task 8 — Window widget smoke (run: `bun scripts/visual/window-e2e.mjs`).
// One quick browser check that the real Window RENDERS its chrome, DRAGS by the
// titlebar, and CLOSES via the close button. The flag->attr/style resolution is
// covered exhaustively by the bun unit test (window.test.ts); this is the
// DOM-only interaction the unit test can't observe. Standalone Playwright (named
// *-e2e so `bun test` doesn't launch a browser); mirrors primitives-e2e.mjs.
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

  const host = await page.evaluateHandle(async () => {
    const h = await globalThis.__pcBoot.launchApp("hello");
    await new Promise((r) => requestAnimationFrame(r));
    return h;
  });

  const q = (sel) => host.evaluate((h, s) => {
    const el = h.shadowRoot.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, sel);
  const frameStyle = () => host.evaluate((h) => {
    const f = h.shadowRoot.querySelector(".cb-window");
    return f ? { left: f.style.left, top: f.style.top, display: f.style.display } : null;
  });
  const exists = (sel) => host.evaluate((h, s) => !!h.shadowRoot.querySelector(s), sel);

  // 1. Chrome renders: frame + titlebar + close button + body + resize handle.
  check("Window frame renders (.cb-window)", await exists(".cb-window"));
  check("Titlebar renders (.cb-titlebar)", await exists(".cb-titlebar"));
  check("Close button renders (.cb-close)", await exists(".cb-close"));
  check("Body renders (.cb-window-body)", await exists(".cb-window-body"));
  check("Resize handle renders (.cb-resize)", await exists(".cb-resize"));
  {
    const label = await host.evaluate((h) => h.shadowRoot.querySelector(".cb-title-label")?.textContent);
    check("Titlebar shows the window label", label === "Hello", String(label));
  }

  // 2. Drag by the titlebar moves the window. The WM's global composedPath()
  // pointer handler (data-wm-drag) owns the move; we drive a real pointer drag.
  const before = await frameStyle();
  {
    const tb = await q(".cb-titlebar");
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

  // 3. Close button removes the window from the DOM.
  {
    const cb = await q(".cb-close");
    await page.mouse.click(cb.x + cb.w / 2, cb.y + cb.h / 2);
    await page.waitForTimeout(60);
    check("Close button removes the window", !(await exists(".cb-window")));
  }

  check("zero console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

  // Re-launch for a clean screenshot of the rendered chrome.
  const shotHost = await page.evaluateHandle(async () => {
    const h = await globalThis.__pcBoot.launchApp("hello");
    await new Promise((r) => requestAnimationFrame(r));
    return h;
  });
  const fb = await shotHost.evaluate((h) => {
    const f = h.shadowRoot.querySelector(".cb-window");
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
