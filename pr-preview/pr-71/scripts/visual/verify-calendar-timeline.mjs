// Live verification of Calendar Slice E2 (week/day timeline): the Week tab shows
// a 7-column hourly grid with a timed event positioned by its start hour; the Day
// tab collapses to 1 column; clicking a timed block opens the editor. Real clicks.
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1200, height: 880 } });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("calendar"));
await page.locator("[data-cal-month]").first().waitFor({ timeout: 20000 });
await page.waitForTimeout(400);

const count = (sel) => page.evaluate((s) => { const r = globalThis.__pcBoot.winRoot("[data-cal-sidebar]"); return r ? r.querySelectorAll(s).length : 0; }, sel);
const title = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-cal-sidebar]")?.querySelector("[data-cal-title]")?.textContent ?? "");

// Seed a timed event on the 1st of the visible month at 10:00 (within the week shown).
const t0 = await title();
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const [mName, yStr] = t0.split(" ");
await page.evaluate(async ({ y, mi }) => {
  const s = new Date(y, mi, 1, 10, 0, 0, 0).getTime();
  await globalThis.__pcBoot.vfs.write("/Home/Library/Calendar/Kickoff", { type: "event", creator: "calendar", name: "Kickoff", body: JSON.stringify({ id: "tl1", title: "Kickoff", dtStart: s, dtEnd: s + 3600_000, category: "work" }) });
}, { y: Number(yStr), mi: MONTHS.indexOf(mName) });
await page.waitForTimeout(500);

// Week view: 7 columns + the event as a positioned timed block.
await page.locator('[data-value="week"]').first().click();
await page.waitForTimeout(300);
ok("Week tab renders the timeline", await count("[data-cal-timeline]") === 1);
ok("week view has 7 day columns", await count("[data-cal-tl-col]") === 7, `cols=${await count("[data-cal-tl-col]")}`);
ok("the timed event renders as a block", await count("[data-cal-tl-event]") === 1, `blocks=${await count("[data-cal-tl-event]")}`);
const blockTop = await page.evaluate(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-sidebar]");
  const b = r?.querySelector("[data-cal-tl-event]");
  return b ? getComputedStyle(b).top : null;
});
ok("the 10:00 block is positioned at 300px (10h × 30px/hr)", blockTop === "300px", `top=${blockTop}`);
ok("the week title is a date range", /–/.test(await title()), `title=${await title()}`);

// Day view: single column.
await page.locator('[data-value="day"]').first().click();
await page.waitForTimeout(300);
ok("Day tab collapses to 1 column", await count("[data-cal-tl-col]") === 1, `cols=${await count("[data-cal-tl-col]")}`);

// Clicking a timed block opens the editor populated.
// (Day view shows the focused day = the 1st, where the event lives.)
await page.locator("[data-cal-tl-event]").first().click();
const edited = await page.locator("[data-cal-editor]").first().waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
ok("clicking a timed block opens the editor", edited);
if (edited) {
  await page.waitForTimeout(200);
  const v = await page.getByPlaceholder("(no title)").first().inputValue();
  ok("the editor is populated with the block's event", v === "Kickoff", `value=${JSON.stringify(v)}`);
}

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
