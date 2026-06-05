// Filer New Folder writability regression (run: `bun scripts/visual/filer-newfolder-e2e.mjs`).
// Guards the fix in 4b479c10: New Folder must NOT be offered at the read-only root
// (the mount list Apps/Home/Network/System — mkdir there is EROFS) and MUST work in
// a writable folder (/Home), with a correct path join (no "//name"). Uses FULLY REAL
// Playwright events — right-click, getByRole menu click, fill, OK click — because the
// menu rows activate on pointerdown and a synthetic MouseEvent("click") is a no-op
// (this is exactly the dispatchEvent false-green that masked the original bug).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8779, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
const raf = (p) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const checks = [];
const check = (n, ok, d) => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
let exitCode = 0;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errs = []; page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); }); page.on("pageerror", (e) => errs.push("PE:" + e.message));
  await page.goto(`${BASE}/index.html?user=test`, { waitUntil: "networkidle" }); await page.waitForTimeout(1000);
  await page.goto(`${BASE}/index.html?user=test`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__pcBoot !== undefined, { timeout: 8000 });
  await page.evaluate(async () => { try { await globalThis.__pcBoot.vfs.mkdir("/Home/Documents"); } catch {} await globalThis.__pcBoot.launchApp("filer"); });
  for (let i = 0; i < 8; i++) await raf(page); await page.waitForTimeout(200);

  const fv = page.locator("[data-folder-view]").first();

  // --- 1. read-only ROOT: New Folder is NOT offered ------------------------
  let box = await fv.boundingBox();
  await page.mouse.click(box.x + box.width - 30, box.y + box.height - 30, { button: "right" });
  await page.waitForTimeout(200);
  const nfAtRoot = await page.getByRole("menuitem", { name: "New Folder" }).isVisible().catch(() => false);
  check("New Folder NOT offered at the read-only root", !nfAtRoot, `visible=${nfAtRoot}`);
  await page.keyboard.press("Escape"); await page.waitForTimeout(100);

  // --- 2. navigate into writable /Home -------------------------------------
  await page.locator('[data-folder-view] [data-path="/Home"]').dblclick();
  for (let i = 0; i < 6; i++) await raf(page); await page.waitForTimeout(150);
  const before = await page.locator("[data-folder-view] [data-path]").count();

  // --- 3. /Home: New Folder IS offered + creates the named folder ----------
  box = await fv.boundingBox();
  await page.mouse.click(box.x + box.width - 30, box.y + box.height - 30, { button: "right" });
  await page.waitForTimeout(200);
  const nfAtHome = await page.getByRole("menuitem", { name: "New Folder" }).isVisible().catch(() => false);
  check("New Folder offered in writable /Home", nfAtHome);
  await page.getByRole("menuitem", { name: "New Folder" }).click();
  await page.waitForTimeout(250);
  await page.locator("input").last().fill("RealFolder");
  await page.getByRole("button", { name: "OK" }).click().catch(async () => { await page.keyboard.press("Enter"); });
  for (let i = 0; i < 10; i++) await raf(page); await page.waitForTimeout(400);
  const after = await page.locator("[data-folder-view] [data-path]").count();
  const created = await page.locator("[data-folder-view] [data-path]").filter({ hasText: "RealFolder" }).count();
  check("New Folder in /Home creates the named folder (count grew, no EROFS)", after === before + 1 && created === 1, `before=${before} after=${after} created=${created}`);

  check("no console/page errors (no EROFS from a //name join)", errs.length === 0, errs.join(" | "));
  await browser.close();
} catch (e) { console.error("err:", e); exitCode = 1; } finally { server.kill(); }
if (checks.some((c) => !c)) exitCode = 1;
process.exit(exitCode);
