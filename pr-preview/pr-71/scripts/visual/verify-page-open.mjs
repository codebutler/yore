// Live verification of pc-os/open's TYPE-based resolution + Page file-open: a Page
// document carries no file extension, so opening it from Filer routes via
// stat → record.type "page" → launchApp("page", path) → Page's onOpen/launchArg
// (loads the file, no stray draft).
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1200, height: 820 } });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
const MARKER = "Hello from a page document";
// A "page" record with NO file extension — forces the type-based resolution path.
await page.evaluate(async (html) => {
  await globalThis.__pcBoot.vfs.write("/Home/doc1", { type: "page", creator: "page", name: "doc1", body: `<p>${html}</p>` });
}, MARKER);

const draftCount = () => page.evaluate(async () => {
  try { return (await globalThis.__pcBoot.vfs.list("/Home/Library/Page/Drafts")).length; } catch { return 0; }
});
const before = await draftCount();

// Open it through Filer (exercises openEntry → pc-os/open → type resolution).
// Select via locator.click() (shadow-aware actionable click; a manual
// page.mouse.click at computed box-center misses through the shadow boundary),
// then Enter — the icon grid rebuilds on selection, so a double-click never lands
// on a stable target (Filer's Enter-on-selection is the reliable open path).
await page.evaluate(() => globalThis.__pcBoot.launchApp("filer"));
await page.locator("[data-folder-view]").first().waitFor({ timeout: 15000 });
await page.locator("[data-path='/Home']").first().dblclick();
const tile = page.locator("[data-path='/Home/doc1']").first();
await tile.waitFor({ timeout: 8000 });
await page.waitForTimeout(400); // let the grid settle after the dblclick-navigation reflow
ok("Filer shows the extension-less page document", await tile.count() === 1);
await tile.click();
await page.waitForTimeout(250);
await page.keyboard.press("Enter");

await page.locator("[data-rich-text]").first().waitFor({ timeout: 20000 }).catch(() => {});
await page.waitForTimeout(600);
const editorText = await page.evaluate(() => globalThis.__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rich-text]")?.textContent ?? "");
ok("opening it routes to Page and loads the document (type-based resolution)", editorText.includes(MARKER), `editor=${JSON.stringify(editorText.slice(0, 48))}`);

const after = await draftCount();
ok("no stray Page draft created", after === before, `before=${before} after=${after}`);
ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
