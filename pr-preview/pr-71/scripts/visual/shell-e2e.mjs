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

  // --- 4. a task button appears for the open window -------------------------
  await page.waitForTimeout(150);
  const taskBtns = () => page.evaluate(() => [...document.querySelectorAll("[data-task-button]")].map(b => b.textContent));
  const activeBtn = () => page.evaluate(() => document.querySelector("[data-task-button][data-active]")?.textContent ?? null);
  const calcDisplay = () => page.evaluate(() => {
    const host = [...document.body.querySelectorAll("div")].find(d => d.shadowRoot && d.shadowRoot.querySelector('[data-app="Calc"]'));
    const frame = host?.shadowRoot.querySelector('[data-app="Calc"]');
    return frame ? frame.style.display : null;
  });
  const clickStartItem = (name) => page.evaluate((n) => {
    document.querySelector("[data-start-button]").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return n;
  }, name).then(() => page.waitForTimeout(220)).then(() => page.evaluate((n) => {
    const f = document.querySelector("[data-pcui-float]");
    const it = [...f.querySelectorAll('[role="menuitem"]')].find(r => (r.textContent || "").includes(n));
    if (it) it.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }, name)).then(() => page.waitForTimeout(450));
  const clickTask = (name) => page.evaluate((n) => {
    const b = [...document.querySelectorAll("[data-task-button]")].find(x => (x.textContent || "").includes(n));
    if (b) b.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }, name).then(() => page.waitForTimeout(160));

  check("a task button appears for the launched window", (await taskBtns()).includes("Calc"), JSON.stringify(await taskBtns()));

  // --- 5. a second launch adds a second task button (the new one active) ----
  await clickStartItem("Text");
  const two = (await taskBtns()).sort();
  check("a second launch adds a second task button", two.length === 2 && two.includes("Calc") && two.includes("Text"), JSON.stringify(two));
  check("the newly launched window's button is active", (await activeBtn()) === "Text", `active=${await activeBtn()}`);
  await page.screenshot({ path: join(REPO, "scripts", "visual", "shell-desktop.png") });

  // --- 6. task buttons switch / minimize / restore --------------------------
  await clickTask("Calc");
  check("clicking a background window's button focuses it", (await activeBtn()) === "Calc", `active=${await activeBtn()}`);
  await clickTask("Calc");
  check("clicking the active window's button minimizes it", (await calcDisplay()) === "none", `display=${await calcDisplay()}`);
  await clickTask("Calc");
  check("clicking a minimized window's button restores it", (await calcDisplay()) !== "none", `display=${await calcDisplay()}`);

  check("no console/page errors", errs.length === 0, errs.join(" | "));
  await browser.close();
} catch (e) { console.error("err:", e); exitCode = 1; } finally { server.kill(); }
if (checks.some(c => !c)) exitCode = 1;
process.exit(exitCode);
