// Live verification of Calendar Slice D2 (recurrence builder): picking a freq
// reveals the byday/ends rows (show/hide reactive on freq), and saving a WEEKLY
// event expands it into multiple chips across the month (the recurrence engine +
// editor-util wired through the UI). Real clicks/typing.
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("calendar"));
await page.locator("[data-cal-month]").first().waitFor({ timeout: 20000 });
await page.waitForTimeout(400);

const chipCount = (label) => page.evaluate((l) => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return [...(r?.querySelectorAll("[data-cal-chip]") ?? [])].filter((c) => (c.textContent ?? "").includes(l)).length;
}, label);

// New → editor.
await page.locator("[data-cal-new]").first().click();
await page.locator("[data-cal-editor]").first().waitFor({ timeout: 8000 });
await page.getByPlaceholder("(no title)").first().fill("Standup");

// The freq Select forwards its data-* hook to the DOM (audit #9: Select data-*).
ok("the freq Select's data-cal-ed-freq hook reaches the DOM", await page.locator("[data-cal-ed-freq]").count() === 1, `count=${await page.locator("[data-cal-ed-freq]").count()}`);

// Initially freq = none → no byday/ends rows.
const bydayBefore = await page.locator("[data-cal-ed-byday]").count();
ok("byday row hidden while freq is 'Does not repeat'", bydayBefore === 0, `count=${bydayBefore}`);

// Pick Weekly via the freq Select → its option menu.
await page.getByText("Does not repeat", { exact: true }).first().click();
await page.waitForTimeout(150);
const weeklyItem = page.getByRole("menuitem", { name: "Weekly" }).first();
const menuOpened = await weeklyItem.waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
ok("the freq Select opens its option menu", menuOpened);
if (menuOpened) await weeklyItem.click();
await page.waitForTimeout(250);

// Show/hide reactivity: the byday + ends rows now appear.
const bydayAfter = await page.locator("[data-cal-ed-byday]").count();
ok("picking Weekly reveals the byday row (show/hide reactive on freq)", bydayAfter === 1, `count=${bydayAfter}`);
const freqLabelWeekly = await page.evaluate(() => (globalThis.__pcBoot.winRoot("[data-cal-editor]")?.querySelector("[data-cal-editor]")?.textContent ?? "").includes("Weekly"));
ok("the freq Select label updates to Weekly", freqLabelWeekly);

// Save → the weekly event expands into several chips across the visible month.
await page.getByRole("button", { name: "Save" }).first().click();
const expanded = await page.waitForFunction(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return !!r && [...r.querySelectorAll("[data-cal-chip]")].filter((c) => (c.textContent ?? "").includes("Standup")).length >= 4;
}, null, { timeout: 8000 }).then(() => true).catch(() => false);
ok("a WEEKLY event expands into ≥4 chips across the month", expanded, `count=${await chipCount("Standup")}`);

// All the expanded chips share the same weekday (the recurrence anchor).
const weekdays = await page.evaluate(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  const cells = [...(r?.querySelectorAll("[data-cal-day]") ?? [])];
  const days = [];
  for (const cell of cells) {
    if ([...cell.querySelectorAll("[data-cal-chip]")].some((c) => (c.textContent ?? "").includes("Standup"))) {
      const key = cell.getAttribute("data-cal-day"); // "y-m-d"
      const [y, m, d] = (key ?? "").split("-").map(Number);
      days.push(new Date(y, m, d).getDay());
    }
  }
  return days;
});
ok("every weekly occurrence falls on the same weekday", weekdays.length >= 4 && new Set(weekdays).size === 1, `weekdays=${JSON.stringify(weekdays)}`);

// Recurring per-instance delete (the data-destructive regression the audit caught):
// editing ONE occurrence + Delete must offer "this occurrence vs series", and
// "This occurrence" must drop only that one (exdate), leaving the rest.
const before = await chipCount("Standup");
await page.locator("[data-cal-chip]").filter({ hasText: "Standup" }).first().click();
await page.locator("[data-cal-editor]").first().waitFor({ timeout: 8000 });
await page.waitForTimeout(300);
await page.getByRole("button", { name: "Delete" }).first().click();
const scopePrompt = await page.getByRole("button", { name: "This occurrence" }).first().waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
ok("deleting a recurring occurrence offers 'this occurrence vs series'", scopePrompt);
await page.getByRole("button", { name: "This occurrence" }).first().click();
const after = await page.waitForFunction((b) => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return !!r && [...r.querySelectorAll("[data-cal-chip]")].filter((c) => (c.textContent ?? "").includes("Standup")).length === b - 1;
}, before, { timeout: 8000 }).then(() => true).catch(() => false);
ok("'This occurrence' removes only the one instance (series survives)", after, `before=${before} after=${await chipCount("Standup")}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
