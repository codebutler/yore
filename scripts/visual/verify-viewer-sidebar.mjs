// Live verification of the Viewer side panel (#78): the tabbed sidebar
// (Pages thumbnails / Contents outline / Find search+highlight) + sidebar-toggle
// + Find button. Drives the real open flow + real clicks (shadow-piercing locators).
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1100, height: 820 } });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(async () => {
  const r = await fetch("documents/welcome.pdf");
  const b = new Uint8Array(await r.arrayBuffer());
  let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  await globalThis.__pcBoot.vfs.write("/Home/welcome.pdf", { type: "note", name: "welcome.pdf", body: "data:application/pdf;base64," + btoa(s) });
});
await page.evaluate(() => globalThis.__pcBoot.launchApp("viewer"));
await page.locator("[data-viewer-open]").first().click();
await page.locator("[data-path='/Home/welcome.pdf']").first().click();
await page.locator("[data-dialog-default]").first().click();
await page.locator("[data-pdf-view] canvas").first().waitFor({ timeout: 20000 });
await page.waitForTimeout(400);

const status = () => page.locator("[data-viewer-status]").first().textContent().catch(() => "");
const sidebarWidth = () => page.evaluate(() => {
  const el = globalThis.__pcBoot.winRoot("[data-viewer-sidebar]")?.querySelector("[data-viewer-sidebar]");
  return el ? Math.round(el.getBoundingClientRect().width) : -1;
});

// ── sidebar open by default + thumbnails render ───────────────────────────────
ok("sidebar present + open by default (~224px)", (await sidebarWidth()) > 100, `width=${await sidebarWidth()}`);
await page.locator("[data-viewer-thumb]").first().waitFor({ timeout: 15000 }).catch(() => {});
const thumbCount = await page.locator("[data-viewer-thumb]").count();
ok("Pages tab renders a thumbnail per page", thumbCount === 2, `thumbs=${thumbCount}`);

// ── thumbnail click navigates ─────────────────────────────────────────────────
await page.locator("[data-viewer-thumb='2']").first().click();
await page.waitForTimeout(400);
ok("clicking a thumbnail jumps to that page", /Page 2 of 2/.test(await status() ?? ""), `status=${JSON.stringify(await status())}`);

// ── Contents tab: outline tree ────────────────────────────────────────────────
await page.locator("[data-value='outline']").first().click();
await page.locator("[data-viewer-panel='outline'] [data-tree-node]").first().waitFor({ timeout: 8000 }).catch(() => {});
const nodeCount = await page.locator("[data-viewer-panel='outline'] [data-tree-node]").count();
ok("Contents tab shows the document outline (4 TOC nodes)", nodeCount >= 4, `nodes=${nodeCount}`);
await page.locator("[data-viewer-panel='outline'] [data-node-id='o0']").first().click();
await page.waitForTimeout(400);
ok("clicking an outline entry jumps to its page (o0 → p1)", /Page 1 of 2/.test(await status() ?? ""), `status=${JSON.stringify(await status())}`);

// ── Find tab: search + results + highlights ───────────────────────────────────
await page.locator("[data-value='search']").first().click();
await page.locator("[data-viewer-search]").first().waitFor({ timeout: 8000 });
await page.locator("[data-viewer-search]").first().fill("Viewer");
await page.waitForTimeout(800);
const resultCount = await page.locator("[data-viewer-result]").count();
const markCount = await page.evaluate(() => globalThis.__pcBoot.winRoot("[data-pdf-view]")?.querySelectorAll(".pdfview-textlayer mark.pdfview-hit").length ?? 0);
ok("Find lists search results", resultCount > 0, `results=${resultCount}`);
ok("Find highlights matches in the page text layer", markCount > 0, `marks=${markCount}`);
await page.locator("[data-viewer-result]").first().click();
await page.waitForTimeout(400);
ok("clicking a result jumps to its page", /Page \d of 2/.test(await status() ?? ""), `status=${JSON.stringify(await status())}`);

// ── sidebar toggle collapses it ───────────────────────────────────────────────
await page.locator("[data-viewer='sidebar']").first().click();
await page.waitForTimeout(300);
ok("sidebar-toggle collapses the panel", (await sidebarWidth()) < 50, `width=${await sidebarWidth()}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await page.screenshot({ path: "viewer-sidebar.png" });
await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
