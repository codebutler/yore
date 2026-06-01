// Capture v1 CHROME surfaces (taskbar, Start menu) as parity targets — the
// companion to shoot-windows.mjs (which captures app windows). Chrome isn't a
// windowed app, so it's grabbed by element selector off the booted v1 desktop.
//
//   bun shoot-chrome.mjs --url http://localhost:8098 --out ./ref-v1
//
// Appends taskbar.png / startmenu.png to --out (does not wipe). Used by
// ref-v1-chrome.sh against an origin/main worktree.
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const BASE = arg("url", "http://localhost:8098");
const OUT = arg("out", "./ref-v1");
const SCREEN_NAME = "parity";

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(10000);
const shot = [];
try {
  // Boot v1, skipping the first-run Log On panel (?user=) + the mobile warning.
  await page.addInitScript(() => { try { localStorage.setItem("cb.boot.mobileWarningDismissed", "1"); } catch {} });
  await page.goto(`${BASE}/?user=${encodeURIComponent(SCREEN_NAME)}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("cb-taskbar", { timeout: 15000 });
  await page.waitForTimeout(800);

  // Taskbar — the always-present bottom bar.
  const bar = await page.$("cb-taskbar");
  if (bar) { await bar.screenshot({ path: `${OUT}/taskbar.png` }); shot.push("taskbar"); }

  // Start menu — click the Start button, capture the opened menu.
  try {
    await page.click("cb-start-button", { timeout: 4000 });
    await page.waitForSelector("cb-start-menu", { timeout: 4000 });
    await page.waitForTimeout(300);
    const menu = await page.$("cb-start-menu");
    if (menu) { await menu.screenshot({ path: `${OUT}/startmenu.png` }); shot.push("startmenu"); }
  } catch (e) {
    console.warn("startmenu capture skipped:", String(e).slice(0, 120));
  }
  console.log("v1 chrome shots:", shot.join(", ") || "(none)");
} catch (e) {
  console.error("shoot-chrome error:", e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
