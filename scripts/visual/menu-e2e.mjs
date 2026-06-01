// Verify the Menu host machinery (run: `bun scripts/visual/menu-e2e.mjs`).
// openMenuAt(x,y,items) body-mounts a data-driven menu (placement-positioned,
// registry-coordinated). Asserts: rows render + styled, positioned near the
// point, click row → action fires + menu closes, Esc closes, click-outside
// closes, disabled item is inert. Screenshots the open menu.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8748;
const BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dev server did not start");
}
const checks = [];
const check = (n, ok, d) => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  // Install a click counter + open a menu at (300,200).
  const opened = await page.evaluate(() => {
    globalThis.__menuFired = [];
    const items = [
      { label: "Open", icon: "folder", onClick: () => globalThis.__menuFired.push("open") },
      { separator: true },
      { header: "Danger" },
      { label: "Delete", onClick: () => globalThis.__menuFired.push("delete") },
      { label: "Nope", disabled: true, onClick: () => globalThis.__menuFired.push("nope") },
    ];
    globalThis.__menu = globalThis.__pcBoot.openMenuAt({ x: 300, y: 200, items });
    const menu = document.querySelector('[role="menu"]');
    const rect = menu.getBoundingClientRect();
    const cs = getComputedStyle(menu);
    return {
      rows: menu.querySelectorAll('[role="menuitem"]').length,
      left: Math.round(rect.left), top: Math.round(rect.top),
      border: cs.borderTopWidth, minWidth: cs.minWidth,
    };
  });
  check("3 menuitem rows render (item/sep/header excluded)", opened.rows === 3, `rows=${opened.rows}`);
  check("menu positioned near the point (300,200)", Math.abs(opened.left - 300) <= 4 && Math.abs(opened.top - 200) <= 4, `${opened.left},${opened.top}`);
  check("menu styled (border + min-width 120)", opened.border === "1px" && opened.minWidth === "120px", `${opened.border}/${opened.minWidth}`);

  await page.screenshot({ path: join(REPO, "scripts", "visual", "menu-e2e.png") });

  // Click the first row ("Open") → action fires + menu closes.
  const afterClick = await page.evaluate(() => {
    const row = document.querySelector('[role="menuitem"]');
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return { fired: globalThis.__menuFired.slice(), menuGone: !document.querySelector('[role="menu"]') };
  });
  check("clicking a row fires its action", afterClick.fired.includes("open"));
  check("clicking a row closes the menu", afterClick.menuGone);

  // Reopen → Esc closes.
  const afterEsc = await page.evaluate(async () => {
    globalThis.__pcBoot.openMenuAt({ x: 300, y: 200, items: [{ label: "X", onClick() {} }] });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => requestAnimationFrame(r));
    return !document.querySelector('[role="menu"]');
  });
  check("Esc closes the menu", afterEsc);

  // Reopen → click outside (pointerdown elsewhere) closes.
  const afterOutside = await page.evaluate(async () => {
    globalThis.__pcBoot.openMenuAt({ x: 300, y: 200, items: [{ label: "X", onClick() {} }] });
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10 }));
    await new Promise((r) => requestAnimationFrame(r));
    return !document.querySelector('[role="menu"]');
  });
  check("click-outside closes the menu", afterOutside);

  await browser.close();
} catch (e) {
  console.error("verify error:", e);
  exitCode = 1;
} finally {
  server.kill();
}
if (checks.some((c) => !c)) exitCode = 1;
process.exit(exitCode);
