// Desktop shell e2e + capture (run: `bun scripts/visual/shell-e2e.mjs`).
// The boot now lands on a desktop with a taskbar instead of a lone hello window.
// Asserts: the taskbar + Start button mount; clicking Start opens an app-launcher
// menu listing the registry (Calculator/Clock/Filer/Text/Mines); choosing an app
// launches it (its window appears). Captures the desktop with the Start menu open
// and with an app launched.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8787, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer() { for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); } throw new Error("no server"); }
const checks = []; const check = (n, ok, d) => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
let exitCode = 0;

try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errs = [];
  page.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
  page.on("pageerror", e => errs.push("PE:" + e.message));
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(800);

  // --- 1. the taskbar + Start button mount ----------------------------------
  const bar = await page.evaluate(() => ({
    taskbar: !!document.querySelector("[data-taskbar]"),
    start: !!document.querySelector("[data-start-button]"),
    startText: document.querySelector("[data-start-button]")?.textContent || "",
  }));
  check("taskbar mounts on boot", bar.taskbar);
  check("Start button present", bar.start && /start/i.test(bar.startText), `text=${bar.startText}`);

  // --- 2. Start opens an app-launcher menu listing the registry -------------
  await page.evaluate(() => document.querySelector("[data-start-button]").dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await page.waitForTimeout(250);
  const menu = await page.evaluate(() => {
    const float = document.querySelector("[data-pcui-float]");
    return float ? float.textContent : null;
  });
  const APPS = ["Calculator", "Clock", "Filer", "Text", "Mines"];
  const listsAll = menu && APPS.every(a => menu.includes(a));
  check("Start menu lists every registered app", !!listsAll, `menu=${JSON.stringify(menu)}`);
  await page.screenshot({ path: join(REPO, "scripts", "visual", "shell-start-menu.png") });

  // --- 3. choosing an app launches it (its window appears) ------------------
  const clicked = await page.evaluate(() => {
    const float = document.querySelector("[data-pcui-float]");
    const item = [...float.querySelectorAll('[role="menuitem"]')].find(r => (r.textContent || "").includes("Calculator"));
    if (item) item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return !!item;
  });
  check("'Calculator' is a clickable menu item", clicked);
  await page.waitForTimeout(500);
  const launched = await page.evaluate(() =>
    [...document.body.querySelectorAll("div")].some(d => d.shadowRoot && d.shadowRoot.querySelector('[data-app="Calc"]')),
  );
  check("clicking an app launches its window", launched);
  await page.screenshot({ path: join(REPO, "scripts", "visual", "shell-desktop.png") });

  check("no console/page errors", errs.length === 0, errs.join(" | "));
  await browser.close();
} catch (e) { console.error("err:", e); exitCode = 1; } finally { server.kill(); }
if (checks.some(c => !c)) exitCode = 1;
process.exit(exitCode);
