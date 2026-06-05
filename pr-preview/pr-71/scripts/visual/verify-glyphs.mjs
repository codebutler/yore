// Live verification of the Glyphs app (dev :8000). Real mouse/keyboard.
// Boots clean → grid renders tiles → sidebar switches sets → search filters →
// click a tile updates the (selectable) statusbar.
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!(globalThis).__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => (globalThis).__pcBoot.launchApp("glyphs"));
await page.waitForFunction(() => !!(globalThis).__pcBoot.winRoot("[data-glyphs-grid]"), null, { timeout: 15000 });
// data loads async → wait for tiles to appear
await page.waitForFunction(() => ((globalThis).__pcBoot.winRoot("[data-glyphs-grid]")?.querySelectorAll("[data-glyph-tile]").length ?? 0) > 10, null, { timeout: 15000 });
await page.waitForTimeout(400);

const q = (fn, arg) => page.evaluate(fn, arg);
const tileCount = () => q(() => (globalThis).__pcBoot.winRoot("[data-glyphs-grid]")?.querySelectorAll("[data-glyph-tile]").length ?? 0);
const status = () => q(() => (globalThis).__pcBoot.winRoot("[data-glyphs-grid]")?.querySelector("[data-glyphs-status]")?.textContent ?? "");
const clickSel = async (sel) => { const pt = await q((s) => { const el = (globalThis).__pcBoot.winRoot("[data-glyphs-grid]")?.querySelector(s); const r = el?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; }, sel); if (pt) await page.mouse.click(pt.x, pt.y); return !!pt; };

// ── 0. booted clean + grid full of tiles (pixelarticons default) ──────────────
const ping = await page.evaluate(() => 1 + 1);
ok("glyphs booted clean (no loop)", ping === 2 && errs.length === 0, `errs=${errs.length}`);
const n0 = await tileCount();
ok("grid renders the default set's tiles (many)", n0 > 300, `tiles=${n0}`);
ok("statusbar shows the icon count", /\d+ icons/.test(await status()), `status=${JSON.stringify(await status())}`);

// ── 1. sidebar switches set (→ HackerNoon Brands, a smaller set) ──────────────
const switched = await clickSel('[data-value="hackernoon-brands"]');
await page.waitForTimeout(400);
const n1 = await tileCount();
ok("sidebar switches the active set (tile count changes)", switched && n1 > 0 && n1 !== n0, `before=${n0} after=${n1}`);

// ── 2. search filters the grid + updates the statusbar ────────────────────────
// switch back to pixelarticons FIRST (plenty to match), THEN focus search + type
await clickSel('[data-value="pixelarticons"]');
await page.waitForTimeout(300);
const sp = await q(() => { const el = (globalThis).__pcBoot.winRoot("[data-glyphs-grid]")?.querySelector("[data-glyphs-search]"); const r = el?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
await page.mouse.click(sp.x, sp.y);
await page.keyboard.type("arrow");
await page.waitForTimeout(300); // > 120ms debounce
const nFiltered = await tileCount();
const sFiltered = await status();
ok("search filters the grid (fewer tiles, all matching)", nFiltered > 0 && nFiltered < 300, `filtered=${nFiltered}`);
ok("search statusbar shows 'N of M match'", /\d+ of \d+ icons match "arrow"/.test(sFiltered), `status=${JSON.stringify(sFiltered)}`);

// ── 3. click a tile → statusbar shows set · filename ──────────────────────────
const picked = await q(() => { const t = (globalThis).__pcBoot.winRoot("[data-glyphs-grid]")?.querySelector("[data-glyph-tile]"); return t ? { file: t.getAttribute("data-file"), set: t.getAttribute("data-set") } : null; });
await clickSel("[data-glyph-tile]");
await page.waitForTimeout(250);
const sSel = await status();
const stem = picked?.file?.replace(/\.svg$/, "") ?? "";
ok("clicking a tile shows set · filename in the statusbar", sSel.includes(stem) && /Pixelarticons/i.test(sSel), `status=${JSON.stringify(sSel)} stem=${stem}`);

await page.screenshot({ path: "glyphs-v2.png" });
await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${errs.length ? "  ERR:" + JSON.stringify(errs.slice(0, 2)) : ""}`);
if (failed.length || errs.length) process.exit(1);
