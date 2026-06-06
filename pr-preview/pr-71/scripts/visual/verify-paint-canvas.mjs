// Windowed-Canvas CanvasController live verify (the Paint foundation). Launches
// paint-canvas-probe and asserts the inert projection (no .canvas, numeric
// snapshot id, string PNG) + the full draw→pick→snapshot→clear→restore→floodFill
// →toDataURL→drawImageURL roundtrip with the read-back colours matching. Reuses
// dev :8099.
import { chromium } from "playwright";

const URL = "http://localhost:8099/index.html?user=test&mocknet=1";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 700, height: 480 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  — " + extra : ""}`); };

await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("paint-canvas-probe"));
await page.waitForFunction(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-paintcanvas-report]")?.querySelector("[data-paintcanvas-report]");
  const t = el ? (el.textContent || "") : "";
  return t && t !== "running";
}, null, { timeout: 15000 });

const report = await page.evaluate(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-paintcanvas-report]")?.querySelector("[data-paintcanvas-report]");
  return el ? (el.textContent || "") : "";
});
let r = {};
try { r = JSON.parse(report); } catch { /* leave empty → fails below */ }
console.log("  report:", report);

ok("inert projection: no .canvas, numeric snapshot id, string PNG (no host object crosses)", r.noCanvasProp === true && r.snapIsNumber === true && r.pngOk === true);
ok("size() reports the backing dimensions", r.sizeOk === true);
ok("stampLine + pickColorAt: drew red, read it back", r.drewRed === true);
ok("clear repaints (read blue after clear)", r.clearedBlue === true);
ok("snapshot/restore round-trips the bitmap (red restored)", r.restoredRed === true);
ok("floodFill fills a region (read green)", r.filledGreen === true);
ok("drawImageURL load roundtrip resolved", r.imgLoaded === true, r.err ? `err=${r.err}` : "");

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
