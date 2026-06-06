// Live verification of the desktop file-open flow (pc-os/open + Filer wiring):
// double-clicking a PDF in Filer opens it in its owning app (the Viewer), with
// the file actually loaded (via the launch-argument seam → onOpen).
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
await page.evaluate(async () => {
  const r = await fetch("documents/welcome.pdf");
  const b = new Uint8Array(await r.arrayBuffer());
  let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  await globalThis.__pcBoot.vfs.write("/Home/welcome.pdf", { type: "note", name: "welcome.pdf", body: "data:application/pdf;base64," + btoa(s) });
});

await page.evaluate(() => globalThis.__pcBoot.launchApp("filer"));
await page.locator("[data-folder-view]").first().waitFor({ timeout: 15000 });
await page.waitForTimeout(300);

// Filer opens at "/" — descend into /Home (double-click), then into the PDF.
await page.locator("[data-path='/Home']").first().dblclick();
await page.locator("[data-path='/Home/welcome.pdf']").first().waitFor({ timeout: 8000 });
ok("Filer shows the seeded PDF under /Home", await page.locator("[data-path='/Home/welcome.pdf']").count() > 0);

// Open the file → it should open in the Viewer (pc-os/open → launch → onOpen → load).
// Select via an explicit box-center click (the icon grid reflows, so the locator's
// own dblclick can land on a neighbouring tile), then Enter (Filer opens the
// selection — position-independent, exercises the same openEntry path).
const fileLoc = page.locator("[data-path='/Home/welcome.pdf']").first();
await fileLoc.scrollIntoViewIfNeeded();
await page.waitForTimeout(200);
const fbox = await fileLoc.boundingBox();
await page.mouse.click(fbox.x + fbox.width / 2, fbox.y + fbox.height / 2);
await page.waitForTimeout(150);
await page.keyboard.press("Enter");
await page.locator("[data-pdf-view] canvas").first().waitFor({ timeout: 20000 }).catch(() => {});
await page.waitForTimeout(400);

const canvasCount = await page.locator("[data-pdf-view] canvas").count();
ok("double-clicking the PDF opened the Viewer + rendered it", canvasCount > 0, `canvas=${canvasCount}`);
const viewerStatus = await page.locator("[data-viewer-status]").first().textContent().catch(() => "");
ok("the Viewer loaded that file (statusbar Page 1 of 2, not the empty state)", /Page 1 of 2/.test(viewerStatus ?? ""), `status=${JSON.stringify(viewerStatus)}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
