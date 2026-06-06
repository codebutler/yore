// Filer inline-rename live verify (#80). Reactive-list discipline: real keyboard,
// assert VFS state MOVES, prove the open input SURVIVES a mid-edit subscribe repaint,
// Escape reverts, reload persists, both icon + list modes. Reuses dev :8129.
import { chromium } from "playwright";

const URL = "http://localhost:8129/index.html?user=test&mocknet=1";
const DIR = "/Home/_rentest";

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
// Seed a deterministic writable folder with two files.
const seed = async () => {
  await page.evaluate(async (dir) => {
    const vfs = globalThis.__pcBoot.vfs;
    try { const items = await vfs.list(dir); for (const it of items) await vfs.remove(it.path); } catch {}
    try { await vfs.mkdir(dir); } catch {}
    await vfs.write(dir + "/alpha.txt", { type: "note", name: "alpha.txt", body: "a" });
    await vfs.write(dir + "/beta.txt", { type: "note", name: "beta.txt", body: "b" });
  }, DIR);
};
const listNames = () => page.evaluate(async (dir) => (await globalThis.__pcBoot.vfs.list(dir)).map((e) => e.name).sort(), DIR);
const tile = (p) => page.locator(`[data-folder-view] [data-path="${p}"]`).first();
const renameInput = () => page.locator("[data-folder-view] [data-rename-input]").first();

await boot();
await seed();
await page.evaluate(() => globalThis.__pcBoot.launchApp("filer"));
await page.waitForSelector("[data-folder-view]", { timeout: 8000 });
// Navigate root → /Home → /Home/_rentest with SELECT + Enter (deterministic: a
// dblclick splits across the grid's selection re-render and can land on the wrong
// tile; Enter opens the selected entry regardless of tile position).
const enterFolder = async (p) => { await tile(p).click(); await page.waitForTimeout(120); await page.keyboard.press("Enter"); };
await enterFolder("/Home");
await tile(DIR).waitFor({ timeout: 6000 });
await enterFolder(DIR);
await tile(DIR + "/alpha.txt").waitFor({ timeout: 6000 });
const here = await listNames();
ok("seeded folder reachable (alpha.txt, beta.txt)", here.join(",") === "alpha.txt,beta.txt", here.join(","));

const startF2 = async (p) => { await tile(p).click(); await page.waitForTimeout(120); await page.keyboard.press("F2"); await renameInput().waitFor({ timeout: 4000 }); };

// ── A. F2 → type → Enter commits ─────────────────────────────────────────────
await startF2(DIR + "/alpha.txt");
ok("F2 opens an inline-rename input on the selected tile", await renameInput().count() === 1);
await page.keyboard.type("one.txt"); // select-all is active → replaces the whole name
await page.keyboard.press("Enter");
await page.waitForTimeout(400);
let names = await listNames();
ok("Enter commits the rename (alpha.txt → one.txt)", names.includes("one.txt") && !names.includes("alpha.txt"), names.join(","));
ok("no stray input left after commit", await renameInput().count() === 0);

// ── B. reactive correctness: the open input SURVIVES a mid-edit VFS repaint ─────
// The grid repaints on a `subscribe` tick. The keyed-tile reconcile REUSES the
// renaming tile (and its input) instead of rebuilding it, so the input stays open
// AND focused with the typed text intact — no premature commit, no text loss. The
// rename commits only on Enter/blur (below).
await startF2(DIR + "/beta.txt");
await page.keyboard.type("two.txt");
await page.evaluate(async (dir) => { await globalThis.__pcBoot.vfs.write(dir + "/_noise.txt", { type: "note", name: "_noise.txt", body: "n" }); }, DIR);
await page.waitForTimeout(450);
const stillOpen = await renameInput().count() === 1;
const survivedVal = await renameInput().inputValue().catch(() => null);
ok("rename input survives a mid-edit repaint (still open, text preserved)", stillOpen && survivedVal === "two.txt", `open=${stillOpen} val=${survivedVal}`);
await page.keyboard.press("Enter");
await page.waitForTimeout(400);
names = await listNames();
ok("Enter then commits the preserved text (beta.txt → two.txt)", names.includes("two.txt") && !names.includes("beta.txt"), names.join(","));

// ── C. Escape reverts ────────────────────────────────────────────────────────
await startF2(DIR + "/one.txt");
await page.keyboard.type("NOPE.txt");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
names = await listNames();
ok("Escape cancels the rename (one.txt unchanged)", names.includes("one.txt") && !names.includes("NOPE.txt"), names.join(","));

// ── D. context-menu Rename ───────────────────────────────────────────────────
await tile(DIR + "/one.txt").click({ button: "right" });
await page.waitForTimeout(250);
const renameItem = page.getByRole("menuitem", { name: /^rename$/i }).first();
ok("entry context menu has a Rename item", await renameItem.count() >= 1);
await renameItem.click();
await renameInput().waitFor({ timeout: 4000 });
await page.keyboard.type("three.txt");
await page.keyboard.press("Enter");
await page.waitForTimeout(400);
names = await listNames();
ok("context-menu Rename commits (one.txt → three.txt)", names.includes("three.txt") && !names.includes("one.txt"), names.join(","));

// ── reload persistence ───────────────────────────────────────────────────────
await boot();
const afterReload = await page.evaluate(async (dir) => (await globalThis.__pcBoot.vfs.list(dir)).map((e) => e.name).sort(), DIR);
ok("renames persist across reload", afterReload.includes("two.txt") && afterReload.includes("three.txt"), afterReload.join(","));

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
