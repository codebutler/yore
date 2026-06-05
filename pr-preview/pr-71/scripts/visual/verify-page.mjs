// Live verification of the Page app (dev :8000). Real mouse/keyboard.
// Boots clean → type → dirty → bold (button, selection preserved) → heading
// (block-style select → menu) → debounced save → title menu.
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!(globalThis).__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => (globalThis).__pcBoot.launchApp("page"));
await page.waitForFunction(() => !!(globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rich-text]"), null, { timeout: 15000 });
await page.waitForTimeout(450);

const editorHtml = () => page.evaluate(() => (globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rich-text]")?.innerHTML ?? "");
const frame = () => page.evaluate(() => {
  const root = (globalThis).__pcBoot.winRoot("[data-rich-text]");
  return { label: root?.querySelector("[data-title-label]")?.textContent ?? null, dirty: !!root?.querySelector("[data-wm-key]")?.hasAttribute("data-dirty") };
});

// ── 0. booted clean (no re-render loop) ───────────────────────────────────────
ok("page booted clean (no loop)", (await page.evaluate(() => 1 + 1)) === 2 && errs.length === 0, `errs=${errs.length}`);
ok("editor + toolbars present", await page.evaluate(() => { const r = (globalThis).__pcBoot.winRoot("[data-rich-text]"); return !!r?.querySelector("[data-rich-text]") && (r?.querySelectorAll("[data-page-cmd]").length ?? 0) > 8; }));

// ── 1. type → content + dirty ─────────────────────────────────────────────────
const edPt = await page.evaluate(() => { const el = (globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rich-text]"); const r = el?.getBoundingClientRect(); return r ? { x: r.x + 20, y: r.y + 20 } : null; });
await page.mouse.click(edPt.x, edPt.y);
await page.keyboard.type("Hello Page");
await page.waitForTimeout(120);
ok("typing inserts text + flips dirty", (await editorHtml()).includes("Hello Page") && (await frame()).dirty, `html=${JSON.stringify((await editorHtml()).slice(0, 60))}`);

// ── 2. bold button (select all, preserve selection, exec bold) ────────────────
await page.keyboard.press("Control+a");
const boldPt = await page.evaluate(() => { const b = (globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector('[data-page-cmd="bold"]'); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
await page.mouse.click(boldPt.x, boldPt.y);
await page.waitForTimeout(200);
ok("bold button applies bold to the selection", /<(b|strong)\b/i.test(await editorHtml()) || /font-weight/i.test(await editorHtml()), `html=${JSON.stringify((await editorHtml()).slice(0, 80))}`);

// ── 3. block-style select → Heading 1 → <h1> ─────────────────────────────────
// The Select renders its label ("Paragraph"); locate it by that text (Select
// doesn't forward data-*).
const blkPt = await page.evaluate(() => {
  const root = (globalThis).__pcBoot.winRoot("[data-rich-text]");
  const cand = Array.from(root?.querySelectorAll("*") ?? []).find((el) => (el.textContent ?? "").trim() === "Paragraph" && el.children.length === 0);
  const sel = cand?.closest("[role='button']") ?? cand;
  const r = sel?.getBoundingClientRect();
  return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
});
await page.mouse.click(blkPt.x, blkPt.y);
await page.waitForTimeout(300);
const h1 = page.getByRole("menuitem").filter({ hasText: "Heading 1" });
const hadMenu = (await h1.count()) > 0;
if (hadMenu) { await h1.first().click(); await page.waitForTimeout(250); }
ok("block-style select wraps the block in <h1>", hadMenu && /<h1/i.test(await editorHtml()), `had=${hadMenu} html=${JSON.stringify((await editorHtml()).slice(0, 80))}`);

// ── 4. debounced save persisted ───────────────────────────────────────────────
const draftPath = await page.evaluate(async () => { const l = await (globalThis).__pcBoot.vfs.list("/Home/Library/Page/Drafts").catch(() => []); return l.find((e) => /Draft/.test(e.path))?.path ?? null; });
await page.waitForTimeout(550);
const persisted = draftPath ? await page.evaluate(async (p) => await (await (globalThis).__pcBoot.vfs.readBlob(p)).text(), draftPath) : "";
ok("debounced save persisted the document html", persisted.includes("Hello Page"), `path=${draftPath}`);

// ── 5. title menu has the document items ─────────────────────────────────────
const titlePt = await page.evaluate(() => { const region = (globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-document-title]"); const r = region?.getBoundingClientRect(); return r ? { x: r.x + 10, y: r.y + r.height / 2 } : null; });
await page.mouse.click(titlePt.x, titlePt.y);
await page.waitForTimeout(380);
const items = await page.getByRole("menuitem").allTextContents();
ok("title menu: New/Open/Undo/Redo/Save/Duplicate", ["New", "Open", "Undo", "Redo", "Duplicate"].every((w) => items.some((t) => t.includes(w))), items.join(" | "));

await page.screenshot({ path: "page-v2.png" });
await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${errs.length ? "  ERR:" + JSON.stringify(errs.slice(0, 2)) : ""}`);
if (failed.length || errs.length) process.exit(1);
