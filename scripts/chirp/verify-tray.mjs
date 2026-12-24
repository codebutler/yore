// scripts/chirp/verify-tray.mjs
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
/** @type {string[]} */
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Traytest&mocknet=1&mocknostr=1`, {
  waitUntil: "load",
});
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("chirp");
});
await page.waitForSelector("#yore-tray > #chirp", { timeout: 5000 });

// Badge it (simulating an inbound notification while hidden), screenshot.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const chirp = await reg.loadAppModule("chirp");
  if (!chirp.hide) throw new Error("Chirp has no hide handler");
  chirp.hide();
  const tray = await import("/sdk/system/tray.ts");
  tray.update("chirp", { attention: true });
});
await page.waitForSelector('#yore-tray > #chirp[aria-pressed="true"]', {
  timeout: 3000,
});
await page
  .locator("#yore-tray")
  .screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-tray.png" });

// Click the tray icon → window shows on Notifications, attention cleared.
await page.locator("#yore-tray > #chirp").click();
await page.waitForSelector('.yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(300);
const onNotifTab = await page.evaluate(() => {
  const w = document.querySelector('.yore-window[app="chirp"]');
  /** @type {unknown} */ const root = w ? Reflect.get(w, "$root") : undefined;
  if (root != null && !(root instanceof Element) && !(root instanceof DocumentFragment))
    throw new TypeError("Chirp probe requires a DOM window root");
  const v = root?.querySelector('.chirp-view[data-view="notifications"]');
  if (v && !(v instanceof HTMLElement))
    throw new TypeError("Chirp notification view is not an HTMLElement");
  return v && !v.hidden;
});
if (!onNotifTab) throw new Error("tray click did not open Notifications tab");
if (await page.$('#yore-tray > #chirp[aria-pressed="true"]'))
  throw new Error("attention not cleared after view");

// Quit removes the icon.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.quitApp("chirp");
});
await page.waitForTimeout(800);
if (await page.$("#yore-tray > #chirp")) throw new Error("tray icon survived quit");
console.log("TRAY OK");
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
