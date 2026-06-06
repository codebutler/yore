// Stickies rename (#80) live verify. Right-click → Rename… → dialog → renameById;
// reactive title updates in place; persists across reload. Reuses dev :8129.
import { chromium } from "playwright";

const URL = "http://localhost:8129/index.html?user=test&mocknet=1";
const DIR = "/Home/Library/Stickies";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  — " + extra : ""}`); };

const boot = async () => {
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp && !!globalThis.__pcBoot?.vfs, null, { timeout: 30000 });
};
const stickyCount = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelectorAll("[data-wm-key]").length ?? 0);
const recNames = () => page.evaluate(async (dir) => { try { return (await globalThis.__pcBoot.vfs.list(dir)).filter((e) => e.type !== "folder").map((e) => e.name); } catch { return []; } }, DIR);

await boot();
// Clear the store → launching auto-creates one "Sticky 1".
await page.evaluate(async (dir) => { try { const items = await globalThis.__pcBoot.vfs.list(dir); for (const it of items) if (it.type !== "folder") await globalThis.__pcBoot.vfs.remove(it.path); } catch {} }, DIR);
await page.evaluate(() => globalThis.__pcBoot.launchApp("stickies"));
await page.waitForFunction(() => (globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelectorAll("[data-wm-key]").length ?? 0) === 1, null, { timeout: 8000 });
let names = await recNames();
ok("one sticky auto-created", (await stickyCount()) === 1 && names.length === 1, names.join(","));
const orig = names[0];

// Right-click the note body → sticky menu → Rename…
await page.locator("[data-note-body]").first().click({ button: "right" });
await page.waitForTimeout(250);
const renameItem = page.getByRole("menuitem", { name: /rename/i }).first();
ok("sticky menu has a Rename… item", (await renameItem.count()) >= 1);
await renameItem.click();
// promptDialog = a modal window with a text input + a "Rename" OK button.
const dlgInput = page.locator('dialog input, [data-wm-key] input, input').first();
await dlgInput.waitFor({ timeout: 4000 });
await dlgInput.fill("Groceries");
const okBtn = page.getByRole("button", { name: /^rename$/i }).first();
ok("rename dialog shows a Rename button", (await okBtn.count()) >= 1);
await okBtn.click();
await page.waitForTimeout(500);

names = await recNames();
ok("renameById persisted the new name (→ Groceries)", names.includes("Groceries") && !names.includes(orig), names.join(","));

// Activate the sticky (so its titlebar shows) and read the reactive title.
await page.locator("[data-note-body]").first().click();
await page.waitForTimeout(250);
const title = await page.evaluate(() => {
  const r = globalThis.__pcBoot.winRoot("[data-stickies]");
  const el = r?.querySelector("[data-title-label]");
  return el ? (el.textContent || "").trim() : "(no title)";
});
ok("the titlebar reactively shows the new name", /groceries/i.test(title), `title=${title}`);

// Reload → the rename persists + the title is the new name.
await boot();
await page.evaluate(() => globalThis.__pcBoot.launchApp("stickies"));
await page.waitForFunction(() => (globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelectorAll("[data-wm-key]").length ?? 0) >= 1, null, { timeout: 8000 });
const afterReload = await recNames();
ok("rename persists across reload", afterReload.includes("Groceries"), afterReload.join(","));

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
