// Live verification of the Calendar tray badge (#33 first real consumer of the
// per-app pc-os/tray cap + the new pc-os/lifecycle.show seam). Reuses the dev
// server on :8000. Proves, with REAL clicks: the icon renders namespaced; an
// EXTERNAL VFS write of a today-event flips the attention badge + tooltip count;
// clicking the icon restores a minimized window (lifecycle.show); closing the
// window tears the icon down (onCleanup → removeTrayIcon).
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const TRAY = '[data-tray-icon="calendar:calendar"]';

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 820 } })).newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test&mocknet=1", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });

await page.evaluate(() => globalThis.__pcBoot.launchApp("calendar"));
await page.waitForFunction(() => !!globalThis.__pcBoot.winRoot("[data-cal-view-host]"), null, { timeout: 15000 });
await page.locator(TRAY).first().waitFor({ timeout: 10000 });

ok("tray icon renders namespaced (calendar:calendar)", await page.locator(TRAY).count() >= 1);
ok("default tooltip 'Calendar', no attention (no events today)",
  (await page.locator(TRAY).first().getAttribute("aria-label")) === "Calendar"
  && (await page.locator(TRAY).first().getAttribute("data-attention")) === null);

// External VFS write of a today-event (pinned clock = real date, year forced to
// 2003 — seed at year-2003/this-month/this-day so countToday() sees it). This is
// exactly what another VFS client (Filer import) would do; watchVfs reconciles.
await page.evaluate(async () => {
  const d = new Date(); d.setFullYear(2003); d.setHours(12, 0, 0, 0);
  const ev = { id: "evt-tray-verify", title: "Tray Verify", dtStart: d.getTime(), dtEnd: d.getTime() + 3600000, category: "personal" };
  await globalThis.__pcBoot.vfs.write("/Home/Library/Calendar/Tray Verify", { type: "event", creator: "calendar", name: "Tray Verify", body: JSON.stringify(ev) });
});
await page.waitForFunction(
  (sel) => document.querySelector(sel)?.getAttribute("data-attention") === "",
  TRAY, { timeout: 8000 },
).catch(() => {});
ok("attention badge flips on after a today-event is written",
  (await page.locator(TRAY).first().getAttribute("data-attention")) === "");
ok("tooltip reports the count",
  (await page.locator(TRAY).first().getAttribute("aria-label")) === "Calendar — 1 event today",
  `aria-label=${await page.locator(TRAY).first().getAttribute("aria-label")}`);

// lifecycle.show raises the app. Background the calendar by launching a second
// window (calc steals focus → calendar loses data-active), then REAL-click the
// tray icon and assert the calendar re-activates (show → activate).
// The window frame (carrying data-active) is the [data-wm-key] element in the shadow.
const calActive = () => page.evaluate(() =>
  !!globalThis.__pcBoot.winRoot("[data-cal-view-host]")?.querySelector("[data-wm-key]")?.hasAttribute("data-active"));
ok("calendar is active right after launch", await calActive());

await page.evaluate(() => globalThis.__pcBoot.launchApp("calc"));
await page.waitForFunction(() =>
  globalThis.__pcBoot.winRoot("[data-cal-view-host]")?.querySelector("[data-wm-key]")?.hasAttribute("data-active") === false,
  null, { timeout: 6000 }).catch(() => {});
ok("calendar loses focus when calc opens on top", (await calActive()) === false);

await page.locator(TRAY).first().click();
await page.waitForFunction(() =>
  globalThis.__pcBoot.winRoot("[data-cal-view-host]")?.querySelector("[data-wm-key]")?.hasAttribute("data-active") === true,
  null, { timeout: 4000 }).catch(() => {});
ok("clicking the tray icon re-activates the calendar (lifecycle.show)", await calActive());

// Close the calendar (grab its own close button via winRoot — calc is also open —
// and real-click the element handle) → onCleanup disposer removes the tray icon.
const calClose = (await page.evaluateHandle(() =>
  globalThis.__pcBoot.winRoot("[data-cal-view-host]")?.querySelector('[data-chrome="close"]'))).asElement();
await calClose.click();
await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 0, TRAY, { timeout: 6000 }).catch(() => {});
ok("closing the calendar removes its tray icon (onCleanup → removeTrayIcon)", await page.locator(TRAY).count() === 0);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
