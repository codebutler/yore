// Live verification of the HIGH audit fixes #2/#3: right-click "New Event" menus
// on a month-cell (v1 month.js) and a timeline-column (v1 week.js). Real
// right-clicks (button:"right"); the menu mounts body-level (openMenu).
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

const title = await page.evaluate(() => globalThis.__pcBoot.winRoot("[data-cal-sidebar]")?.querySelector("[data-cal-title]")?.textContent ?? "");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const [mName, yStr] = title.split(" ");
const dayKey = `${Number(yStr)}-${MONTHS.indexOf(mName)}-15`;

// Month cell right-click → "New Event" menu → opens the editor.
await page.locator(`[data-cal-day="${dayKey}"]`).first().click({ button: "right" });
const monthMenu = await page.getByRole("menuitem", { name: "New Event", exact: true }).first().waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
ok("month-cell right-click opens a 'New Event' menu", monthMenu);
if (monthMenu) await page.getByRole("menuitem", { name: "New Event", exact: true }).first().click();
const openedFromMenu = await page.locator("[data-cal-editor]").first().waitFor({ timeout: 6000 }).then(() => true).catch(() => false);
ok("'New Event' from the cell menu opens the editor", openedFromMenu);
if (openedFromMenu) { await page.keyboard.press("Escape"); await page.waitForTimeout(300); }

// Week column right-click → "New Event at <hour>" menu.
await page.locator('[data-value="week"]').first().click();
await page.waitForTimeout(300);
await page.locator("[data-cal-tl-col]").first().click({ button: "right", position: { x: 20, y: 150 } });
const tlMenu = await page.getByRole("menuitem", { name: /New Event at/ }).first().waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
ok("timeline-column right-click opens a 'New Event at <hour>' menu", tlMenu);
const tlItems = await page.getByRole("menuitem", { name: /New Event at/ }).count();
ok("the timeline menu offers both the clicked-hour + 9:00 AM items", tlItems >= 2, `items=${tlItems}`);
await page.keyboard.press("Escape");

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
