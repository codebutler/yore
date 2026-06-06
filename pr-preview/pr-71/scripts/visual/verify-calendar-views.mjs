// Live verification of Calendar Slice E1 (view-switcher tabs + agenda view):
// the tabs switch the main host between the month grid and a chronological
// agenda list; the title adapts; seeded events appear in both. Real clicks.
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

// Stable window anchor (the sidebar is present in every view).
const q = (sel, attr) => page.evaluate(([s, a]) => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-sidebar]");
  const el = r?.querySelector(s);
  return a ? (el?.getAttribute(a) ?? null) : (el ? (el.textContent ?? "") : null);
}, [sel, attr]);
const count = (sel) => page.evaluate((s) => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-sidebar]");
  return r ? r.querySelectorAll(s).length : 0;
}, sel);

const title0 = await q("[data-cal-title]");
const [mName, yStr] = (title0 ?? "").split(" ");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
await page.evaluate(async ({ y, mi }) => {
  const mk = (d, title) => { const s = new Date(y, mi, d, 10, 0, 0, 0).getTime(); return { type: "event", creator: "calendar", name: title, body: JSON.stringify({ id: title, title, dtStart: s, dtEnd: s + 3600_000, category: "work" }) }; };
  await globalThis.__pcBoot.vfs.write("/Home/Library/Calendar/Alpha", mk(10, "Alpha Meeting"));
  await globalThis.__pcBoot.vfs.write("/Home/Library/Calendar/Beta", mk(18, "Beta Review"));
}, { y: Number(yStr), mi: MONTHS.indexOf(mName) });
await page.waitForTimeout(600);

ok("starts in month view (grid present)", await count("[data-cal-month]") === 1);

// Switch to Agenda.
await page.locator('[data-value="agenda"]').first().click();
await page.waitForTimeout(300);
ok("Agenda tab swaps the grid for the agenda list", await count("[data-cal-agenda]") === 1 && await count("[data-cal-month]") === 0);
ok("the title adapts to 'Agenda'", (await q("[data-cal-title]")) === "Agenda", `title=${await q("[data-cal-title]")}`);
const agendaText = await q("[data-cal-agenda]");
ok("the agenda lists the seeded events chronologically", (agendaText ?? "").includes("Alpha Meeting") && (agendaText ?? "").includes("Beta Review") && (agendaText ?? "").indexOf("Alpha Meeting") < (agendaText ?? "").indexOf("Beta Review"));
ok("the agenda groups events under day headers", await count("[data-cal-agenda-day]") >= 1, `dayheads=${await count("[data-cal-agenda-day]")}`);

// Switch back to Month.
await page.locator('[data-value="month"]').first().click();
await page.waitForTimeout(300);
ok("Month tab restores the grid", await count("[data-cal-month]") === 1 && await count("[data-cal-agenda]") === 0);
ok("the title returns to the month", (await q("[data-cal-title]")) === title0, `title=${await q("[data-cal-title]")}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
