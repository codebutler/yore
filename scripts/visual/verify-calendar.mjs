// Live verification of Calendar Slice C: the store reads events from the VFS, the
// month grid renders them as chips in the right day cell, watchVfs reactivity
// reflects an externally-written event, and the toolbar navigates months.
// Exercises the new pc-os/vfs.read seam end-to-end (store body read) + the
// reactive view-host slot. Real page.mouse/locator clicks (never dispatchEvent).
import { chromium } from "playwright";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1200, height: 820 } });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("calendar"));
await page.locator("[data-cal-month]").first().waitFor({ timeout: 20000 });
await page.waitForTimeout(400);

const titleNow = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-cal-month]")?.querySelector("[data-cal-title]")?.textContent ?? "");
const original = await titleNow();
ok("month view renders with a title (default = pinned current month)", /\w+ \d{4}/.test(original), `title=${JSON.stringify(original)}`);

// Parse "<Month> <Year>" → seed an event on the 15th of the VISIBLE month.
const [mName, yStr] = original.split(" ");
const monthIdx = MONTHS.indexOf(mName);
const year = Number(yStr);
ok("title parses to a real month + year", monthIdx >= 0 && year > 0, `m=${monthIdx} y=${year}`);
const dayKey = `${year}-${monthIdx}-15`;
const seed = await page.evaluate(async ({ year, monthIdx }) => {
  const dtStart = new Date(year, monthIdx, 15, 12, 0, 0, 0).getTime();
  const ev = { id: "cal-e1", title: "Team Lunch", dtStart, dtEnd: dtStart + 3600_000, category: "work" };
  await globalThis.__pcBoot.vfs.write("/Home/Library/Calendar/Team Lunch", { type: "event", creator: "calendar", name: "Team Lunch", body: JSON.stringify(ev) });
  return true;
}, { year, monthIdx });
ok("seeded an event record into the VFS folder", seed === true);

// watchVfs → store reload → reactive re-render: the chip should appear unprompted.
const chipShows = await page.waitForFunction(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return !!r && [...r.querySelectorAll("[data-cal-chip]")].some((c) => (c.textContent ?? "").includes("Team Lunch"));
}, null, { timeout: 8000 }).then(() => true).catch(() => false);
ok("watchVfs reactivity: the externally-written event renders as a chip (no reload)", chipShows);

const inRightCell = await page.evaluate((key) => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  const cell = r?.querySelector(`[data-cal-day="${key}"]`);
  return !!cell && [...cell.querySelectorAll("[data-cal-chip]")].some((c) => (c.textContent ?? "").includes("Team Lunch"));
}, dayKey);
ok("the chip lands in the correct day cell (the 15th)", inRightCell, `cell=${dayKey}`);

const chipLabel = await page.evaluate(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  const chip = [...(r?.querySelectorAll("[data-cal-chip]") ?? [])].find((c) => (c.textContent ?? "").includes("Team Lunch"));
  return chip?.textContent ?? "";
});
ok("a timed chip shows the start time + title (v1 chip label)", /\d{1,2}:\d{2} (AM|PM) Team Lunch/.test(chipLabel), `label=${JSON.stringify(chipLabel)}`);

// Navigate: Next → month advances + chip gone; Prev → back + chip returns.
await page.locator("[data-cal-next]").first().click();
await page.waitForTimeout(250);
const afterNext = await titleNow();
ok("Next advances the month", afterNext !== original, `${original} → ${afterNext}`);
const goneOnNext = await page.evaluate(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return ![...(r?.querySelectorAll("[data-cal-chip]") ?? [])].some((c) => (c.textContent ?? "").includes("Team Lunch"));
});
ok("the event is not shown on the next month", goneOnNext);

await page.locator("[data-cal-prev]").first().click();
await page.waitForTimeout(250);
ok("Prev returns to the original month", (await titleNow()) === original, `back=${await titleNow()}`);

// Today from another month returns to the pinned current month (== original).
await page.locator("[data-cal-next]").first().click();
await page.waitForTimeout(150);
await page.locator("[data-cal-today-btn]").first().click();
await page.waitForTimeout(250);
ok("Today jumps back to the pinned current month", (await titleNow()) === original, `today=${await titleNow()}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
