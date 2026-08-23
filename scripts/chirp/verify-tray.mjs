// scripts/chirp/verify-tray.mjs
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Traytest&mocknet=1`, { waitUntil: "load" });
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.ts");
  await reg.openApp("chirp");
});
await page.waitForSelector('#yore-tray > [data-id="chirp"]', { timeout: 5000 });

// Badge it (simulating an inbound notification while hidden), screenshot.
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.ts");
  const chirp = await reg.loadAppModule("chirp");
  chirp.hide();
  const tray = await import("/js/taskbar/tray.ts");
  tray.update("chirp", { attention: true });
});
await page.waitForSelector('#yore-tray > [data-id="chirp"][aria-pressed="true"]', {
  timeout: 3000,
});
await page
  .locator("#yore-tray")
  .screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-tray.png" });

// Click the tray icon → window shows on Notifications, attention cleared.
await page.locator('#yore-tray > [data-id="chirp"]').click();
await page.waitForSelector('.yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(300);
const onNotifTab = await page.evaluate(() => {
  const w = document.querySelector('.yore-window[app="chirp"]');
  const v = w?.$root?.querySelector('.chirp-view[data-view="notifications"]');
  return v && !v.hidden;
});
if (!onNotifTab) throw new Error("tray click did not open Notifications tab");
if (await page.$('#yore-tray > [data-id="chirp"][aria-pressed="true"]'))
  throw new Error("attention not cleared after view");

// Quit removes the icon.
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.ts");
  reg.quitApp("chirp");
});
await page.waitForTimeout(800);
if (await page.$('#yore-tray > [data-id="chirp"]')) throw new Error("tray icon survived quit");
console.log("TRAY OK");
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
