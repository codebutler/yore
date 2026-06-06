// Live verification of Calendar Slice C2 (sidebar): the mini-month browses
// independently (prev/next move it without moving the main view), a mini day-pick
// moves the main view's focus, and the category filter checkboxes hide/show
// events in the month grid. Real clicks (never dispatchEvent).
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

const mainTitle = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-cal-month]")?.querySelector("[data-cal-title]")?.textContent ?? "");
const miniLabel = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-cal-month]")?.querySelector("[data-cal-mini-label]")?.textContent ?? "");
const workChips = () => page.evaluate(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return [...(r?.querySelectorAll("[data-cal-chip]") ?? [])].filter((c) => c.getAttribute("data-cal-category") === "work").length;
});

ok("sidebar + mini-month render", await page.locator("[data-cal-sidebar]").count() === 1 && await page.locator("[data-cal-mini]").count() === 1);
const origMain = await mainTitle();
ok("mini-month tracks the main view's month initially", (await miniLabel()) === origMain, `main=${origMain} mini=${await miniLabel()}`);

// mini next/prev browse independently of the main view.
await page.locator("[data-cal-mini-next]").first().click();
await page.waitForTimeout(150);
const miniAdvanced = await miniLabel();
ok("mini-next advances the mini-month only (main view unchanged)", miniAdvanced !== origMain && (await mainTitle()) === origMain, `mini=${miniAdvanced} main=${await mainTitle()}`);

// Pick a mini day (the 15th of the browsed month) → main view jumps to it.
await page.locator("[data-cal-mini-day]").filter({ hasText: /^15$/ }).first().click();
await page.waitForTimeout(200);
ok("clicking a mini day moves the main view's focus to that month", (await mainTitle()) === miniAdvanced, `main=${await mainTitle()} expected=${miniAdvanced}`);

// Category filter: seed a 'work' event in the now-focused month, confirm it shows.
const t = await mainTitle();
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const [mName, yStr] = t.split(" ");
await page.evaluate(async ({ y, mi }) => {
  const s = new Date(y, mi, 15, 11, 0, 0, 0).getTime();
  await globalThis.__pcBoot.vfs.write("/Home/Library/Calendar/Sync", { type: "event", creator: "calendar", name: "Sync", body: JSON.stringify({ id: "cal-work1", title: "Sync", dtStart: s, dtEnd: s + 3600_000, category: "work" }) });
}, { y: Number(yStr), mi: MONTHS.indexOf(mName) });
await page.waitForFunction(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return !!r && [...r.querySelectorAll("[data-cal-chip]")].some((c) => c.getAttribute("data-cal-category") === "work");
}, null, { timeout: 8000 }).catch(() => {});
ok("a seeded 'work' event shows while its category is active", (await workChips()) >= 1, `work=${await workChips()}`);

// Toggle 'work' off → its chips hide; toggle on → they return.
await page.locator('[data-cal-cat="work"] input').first().click();
await page.waitForTimeout(250);
ok("unchecking the 'work' category hides its events", (await workChips()) === 0, `work=${await workChips()}`);
await page.locator('[data-cal-cat="work"] input').first().click();
await page.waitForTimeout(250);
ok("re-checking 'work' shows them again", (await workChips()) >= 1, `work=${await workChips()}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
