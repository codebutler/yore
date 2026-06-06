// Live verification of Calendar Slice D1a (the event editor): New opens a
// customDialog form; filling a title + Save creates an event that renders as a
// chip; the category Select (onOpen→openMenu, reactive slot) updates its label;
// clicking a chip re-opens the editor populated, and Save updates the chip.
// Real page.mouse/locator clicks + keyboard (never dispatchEvent).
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

const chipCount = (label) => page.evaluate((l) => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return [...(r?.querySelectorAll("[data-cal-chip]") ?? [])].filter((c) => (c.textContent ?? "").includes(l)).length;
}, label);

// 1. New → the editor dialog opens.
await page.locator("[data-cal-new]").first().click();
const editorOpened = await page.locator("[data-cal-editor]").first().waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
ok("New opens the event editor dialog", editorOpened);
await page.waitForTimeout(300);
// Category interactions are scoped to the dialog — the sidebar's category filter
// also shows "Personal"/"Work" labels (behind the modal scrim), so an unscoped
// getByText would match those instead.
const editor = page.locator("[data-cal-editor]");

// 2. The category Select (reactive slot) updates its label when picked.
const catBefore = await page.evaluate(() => globalThis.__pcBoot.winRoot("[data-cal-editor]")?.querySelector("[data-cal-editor]")?.textContent ?? "");
ok("editor seeds the default category (Personal)", catBefore.includes("Personal"), `body has Personal: ${catBefore.includes("Personal")}`);
// Open the category select + pick Work via the real menu.
await editor.getByText("Personal", { exact: true }).first().click();
await page.waitForTimeout(200);
const workItem = page.getByRole("menuitem", { name: "Work" }).first();
const menuOpened = await workItem.waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
ok("clicking the category select opens the option menu", menuOpened);
if (menuOpened) await workItem.click();
await page.waitForTimeout(200);
const catAfter = await page.evaluate(() => globalThis.__pcBoot.winRoot("[data-cal-editor]")?.querySelector("[data-cal-editor]")?.textContent ?? "");
ok("the category Select label updates reactively to the pick (Work)", catAfter.includes("Work"), `body has Work: ${catAfter.includes("Work")}`);

// 3. Fill the title + Save → a chip appears.
await page.getByPlaceholder("(no title)").first().fill("Editor Test");
await page.getByRole("button", { name: "Save" }).first().click();
const created = await page.waitForFunction(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return !!r && [...r.querySelectorAll("[data-cal-chip]")].some((c) => (c.textContent ?? "").includes("Editor Test"));
}, null, { timeout: 8000 }).then(() => true).catch(() => false);
ok("filling a title + Save creates an event chip on the grid", created);
ok("exactly one 'Editor Test' chip exists", (await chipCount("Editor Test")) === 1, `count=${await chipCount("Editor Test")}`);

// 4. The created chip carries the picked category (work).
const chipCat = await page.evaluate(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  const chip = [...(r?.querySelectorAll("[data-cal-chip]") ?? [])].find((c) => (c.textContent ?? "").includes("Editor Test"));
  return chip?.getAttribute("data-cal-category") ?? "";
});
ok("the created chip carries the chosen category (work)", chipCat === "work", `category=${chipCat}`);

// 5. Click the chip → editor re-opens populated → edit title → Save → chip updates.
await page.locator("[data-cal-chip]").filter({ hasText: "Editor Test" }).first().click();
const reopened = await page.locator("[data-cal-editor]").first().waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
ok("clicking a chip re-opens the editor", reopened);
const titleVal = await page.getByPlaceholder("(no title)").first().inputValue();
ok("the editor is populated with the event's title", titleVal === "Editor Test", `value=${JSON.stringify(titleVal)}`);
await page.getByPlaceholder("(no title)").first().fill("Edited Event");
await page.getByRole("button", { name: "Save" }).first().click();
const updated = await page.waitForFunction(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  const chips = [...(r?.querySelectorAll("[data-cal-chip]") ?? [])];
  return chips.some((c) => (c.textContent ?? "").includes("Edited Event")) && !chips.some((c) => (c.textContent ?? "").includes("Editor Test"));
}, null, { timeout: 8000 }).then(() => true).catch(() => false);
ok("editing the title updates the chip in place (no duplicate)", updated, `edited=${await chipCount("Edited Event")} old=${await chipCount("Editor Test")}`);

// 6. Re-open the chip → Delete → the chip is removed.
await page.locator("[data-cal-chip]").filter({ hasText: "Edited Event" }).first().click();
await page.locator("[data-cal-editor]").first().waitFor({ timeout: 8000 });
const hasDelete = await page.getByRole("button", { name: "Delete" }).first().waitFor({ timeout: 3000 }).then(() => true).catch(() => false);
ok("an existing event's editor shows a Delete button", hasDelete);
await page.getByRole("button", { name: "Delete" }).first().click();
const deleted = await page.waitForFunction(() => {
  const r = globalThis.__pcBoot.winRoot("[data-cal-month]");
  return !!r && ![...r.querySelectorAll("[data-cal-chip]")].some((c) => (c.textContent ?? "").includes("Edited Event"));
}, null, { timeout: 8000 }).then(() => true).catch(() => false);
ok("Delete removes the event chip from the grid", deleted, `remaining=${await chipCount("Edited Event")}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
