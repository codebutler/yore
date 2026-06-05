// Phase 1 Task 10 smoke — the Spec Page app (run:
// `bun scripts/visual/specpage-e2e.mjs`). Launches the app inside a SES
// compartment, asserts it renders its real docs content with ZERO console
// errors, and screenshots the window. Standalone Playwright (named *-e2e so
// `bun test` doesn't launch a browser).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8747;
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

  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const host = await page.evaluateHandle(async () => {
    await globalThis.__pcBoot.launchApp("specpage");
    await new Promise((r) => requestAnimationFrame(r));
    return globalThis.__pcBoot.winRoot("[data-window-body]");
  });

  const probe = await host.evaluate((h) => {
    const root = h;
    return {
      text: root ? root.textContent : "(no shadow root)",
      hasTitlebar: !!root?.querySelector(".cb-titlebar"),
      iconCount: root ? root.querySelectorAll(".px-icon").length : 0,
    };
  });

  check("titlebar rendered (real Window chrome)", probe.hasTitlebar);
  check("masthead present", probe.text.includes("pc-ui v2"));
  check("'What it is' section present", probe.text.includes("What it is"));
  check("'Foundation' section present", probe.text.includes("Foundation (Phase 1)"));
  check("real prose (SES compartment) present", probe.text.includes("SES compartment"));
  check("section glyphs rendered", probe.iconCount >= 4, String(probe.iconCount));
  check("zero console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

  const shot = join(REPO, "scripts", "visual", "specpage-phase1.png");
  const box = await host.evaluate((h) => {
    const frame = h.querySelector(".cb-window");
    if (!frame) return null;
    const r = frame.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  await page.screenshot({
    path: shot,
    clip: box ? { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 16 } : undefined,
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
