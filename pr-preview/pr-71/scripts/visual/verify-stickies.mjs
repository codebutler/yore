// Live verification of the Stickies app core slice (multi-note create/list/body/
// geometry/delete + dir-watch + tray). Reuses the dev server on :8000. Real
// clicks/keyboard/mouse (locator clicks pierce shadow + handle actionability);
// persistence checked against the VFS record + across a page reload.
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const DIR = "/Home/Library/Stickies";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 820 } })).newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

const URL = "http://localhost:8000/index.html?user=test&mocknet=1";
const boot = async () => {
  // Double-navigate: the first load on a cold profile registers the SW and reloads
  // once, which would race a single goto. The second load is SW-controlled.
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
};
const count = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelectorAll("[data-wm-key]").length ?? 0);
const waitCount = (n) => page.waitForFunction((k) => (globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelectorAll("[data-wm-key]").length ?? 0) === k, n, { timeout: 8000 }).catch(() => {});
const firstArea = () => page.locator("[data-sticky] textarea").first();
const closeBtn = () => page.locator('[data-stickies] [data-chrome="close"]');
const launch = () => page.evaluate(() => globalThis.__pcBoot.launchApp("stickies"));
const trayClick = () => page.locator('[data-tray-icon="stickies:stickies"]').first().click();

await boot();
await page.evaluate(async (dir) => {
  try { const items = await globalThis.__pcBoot.vfs.list(dir); for (const it of items) if (it.type !== "folder") await globalThis.__pcBoot.vfs.remove(it.path); } catch {}
}, DIR);

await launch();
await waitCount(1);
ok("launching with an empty store auto-creates one sticky", await count() === 1, `count=${await count()}`);
ok("tray icon present (namespaced stickies:stickies)", await page.locator('[data-tray-icon="stickies:stickies"]').count() >= 1);

// Unloved delete: the fresh empty/default sticky hard-deletes with no prompt.
await closeBtn().first().click();
await waitCount(0);
ok("closing an unloved sticky deletes it silently (no dialog)", await count() === 0 && await page.locator("dialog.cb-dialog").count() === 0, `count=${await count()}`);

// Re-create + type a body → debounced save into the record.
await trayClick();
await waitCount(1);
await firstArea().click();
await page.keyboard.type("hello sticky");
await page.waitForTimeout(700);
const savedBody = await page.evaluate(async (dir) => {
  const items = await globalThis.__pcBoot.vfs.list(dir);
  const f = items.find((it) => it.type !== "folder");
  const rec = f ? await globalThis.__pcBoot.vfs.readById(f.id) : null;
  return rec?.body ?? "";
}, DIR);
ok("body edit persists into the VFS record", savedBody === "hello sticky", `body=${JSON.stringify(savedBody)}`);

// Drag the titlebar → geometry saves into the record.
const beforeLeft = await page.evaluate(() => globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelector("[data-wm-key]")?.style.left ?? "");
const tb = await page.evaluate(() => {
  const f = globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelector("[data-wm-key]");
  const drag = f?.querySelector("[data-wm-drag]") ?? f?.querySelector("[data-titlebar]") ?? f;
  const r = drag?.getBoundingClientRect();
  return r ? { x: r.x + r.width / 2, y: r.y + 6 } : null;
});
await page.mouse.move(tb.x, tb.y);
await page.mouse.down();
await page.mouse.move(tb.x + 80, tb.y + 50, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(300);
const savedGeom = await page.evaluate(async (dir) => {
  const items = await globalThis.__pcBoot.vfs.list(dir);
  const f = items.find((it) => it.type !== "folder");
  const rec = f ? await globalThis.__pcBoot.vfs.readById(f.id) : null;
  return rec ? { x: rec.x, y: rec.y } : null;
}, DIR);
ok("drag persists geometry into the record (onGeometryChange → patchById)",
  !!savedGeom && typeof savedGeom.x === "number" && savedGeom.x !== parseFloat(beforeLeft || "0"),
  JSON.stringify({ beforeLeft, savedGeom }));

// Reload → the saved sticky reopens with its body (persistence + P3 restore).
await boot();
await launch();
await waitCount(1);
ok("after reload, the saved sticky reopens (count 1, not a fresh auto-create)", await count() === 1, `count=${await count()}`);
ok("after reload, the body is restored", (await firstArea().inputValue()) === "hello sticky", `value=${JSON.stringify(await firstArea().inputValue())}`);

// Confirm-delete path: the "hello" sticky is loved → close prompts → Move to Trash.
// (v2 dialogs are modal Windows, not <dialog>; detect the prompt by its button.)
await closeBtn().first().click();
const trashBtn = page.getByRole("button", { name: /move to trash/i }).first();
await trashBtn.waitFor({ timeout: 4000 }).catch(() => {});
ok("closing a non-empty sticky prompts a confirm dialog", await trashBtn.count() >= 1);
await trashBtn.click();
await waitCount(0);
ok("accepting the prompt moves the sticky to Trash (count 0)", await count() === 0, `count=${await count()}`);

// Multi-window: two tray clicks → two independent sticky windows.
await trayClick();
await waitCount(1);
await trayClick();
await waitCount(2);
ok("multi-window: a second sticky opens from one app mount", await count() === 2, `count=${await count()}`);

ok("no page errors", errs.length === 0, errs.slice(0, 3).join(" | "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
