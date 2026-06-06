// Live functional verification of the PdfView widget via the pdf-probe app
// (dev :8000). Seeds welcome.pdf into the VFS (host-side, as a data: URL note),
// then drives the probe: load() renders the document to canvases, and zoom
// re-renders at a larger backing store. Confirms a real <canvas> with non-zero
// dimensions appears inside the PdfView, the controller reports a sane page
// count, and the scale actually changes.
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

// Seed welcome.pdf into the VFS as a data: URL note (readBytes decodes it back).
const seeded = await page.evaluate(async () => {
  const res = await fetch("documents/welcome.pdf");
  if (!res.ok) return `fetch ${res.status}`;
  const buf = new Uint8Array(await res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
  const b64 = btoa(bin);
  await globalThis.__pcBoot.vfs.write("/Home/_pdfprobe.pdf", {
    type: "note",
    name: "_pdfprobe.pdf",
    body: "data:application/pdf;base64," + b64,
  });
  return `bytes=${buf.length}`;
});
ok("seeded welcome.pdf into the VFS", /^bytes=\d+/.test(seeded), seeded);

await page.evaluate(() => globalThis.__pcBoot.launchApp("pdf-probe"));
await page.waitForFunction(() => !!globalThis.__pcBoot.winRoot("[data-pdf-report]"), null, { timeout: 15000 });
await page.waitForTimeout(300);

const root = () => globalThis.__pcBoot.winRoot("[data-pdf-report]");
const report = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-pdf-report]")?.querySelector("[data-pdf-report]")?.textContent ?? "");
const clickIn = async (sel) => {
  const pt = await page.evaluate((s) => {
    const el = globalThis.__pcBoot.winRoot("[data-pdf-report]")?.querySelector(s);
    const r = el?.getBoundingClientRect();
    return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
  }, sel);
  if (pt) await page.mouse.click(pt.x, pt.y);
  return !!pt;
};
const canvasDims = () => page.evaluate(() => {
  const c = globalThis.__pcBoot.winRoot("[data-pdf-view]")?.querySelector("[data-pdf-view] canvas");
  return c ? { w: c.width, h: c.height, cssW: c.style.width } : null;
});

// ── load() renders a canvas + reports a sane page count ───────────────────────
await clickIn("[data-pdf-load]");
await page.waitForFunction(
  () => !!globalThis.__pcBoot.winRoot("[data-pdf-view]")?.querySelector("[data-pdf-view] canvas"),
  null,
  { timeout: 20000 },
).catch(() => {});
await page.waitForTimeout(400);
const rep1 = await report();
const dims1 = await canvasDims();
ok("load() reports a sane page count (>=1) + inert controller", /"pages":[1-9]/.test(rep1) && /"frozen":true/.test(rep1) && /"allFunctions":true/.test(rep1) && /"pagesIsNumber":true/.test(rep1), `report=${rep1}`);
ok("PdfView rendered a canvas with non-zero backing dimensions", !!dims1 && dims1.w > 0 && dims1.h > 0, `dims=${JSON.stringify(dims1)}`);
ok("controller.pageText(1) extracts the page text (find seam)", /"textIsString":true/.test(rep1) && /Welcome|Viewer/.test(rep1), `report=${rep1}`);
ok("controller.renderThumbnail(1) returns a PNG data: URL (thumbnail seam)", /"thumb1":"data:image/.test(rep1), `report=${rep1}`);
ok("controller.outline() returns inert TOC nodes with resolved pages (Contents seam)", /"outlineIsArray":true/.test(rep1) && /"outlineLen":[1-9]/.test(rep1) && /"outline0":\{"label":"[^"]+","page":\d/.test(rep1), `report=${rep1}`);

// ── highlight(query) wraps matches in the text layer; clearHighlight removes them ─
await page.waitForFunction(() => !!globalThis.__pcBoot.winRoot("[data-pdf-view]")?.querySelector(".pdfview-textlayer span"), null, { timeout: 10000 }).catch(() => {});
const marks = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-pdf-view]")?.querySelectorAll(".pdfview-textlayer mark.pdfview-hit").length ?? 0);
const marksBefore = await marks();
await clickIn("[data-pdf-highlight]");
await page.waitForTimeout(250);
const marksAfter = await marks();
ok("highlight('Viewer') wraps matches in <mark.pdfview-hit>", marksBefore === 0 && marksAfter > 0, `before=${marksBefore} after=${marksAfter}`);
await clickIn("[data-pdf-clear]");
await page.waitForTimeout(250);
const marksCleared = await marks();
ok("clearHighlight() removes the marks", marksCleared === 0, `after-clear=${marksCleared}`);

// ── zoom 2x re-renders at a larger backing store ──────────────────────────────
await clickIn("[data-pdf-zoom]");
await page.waitForTimeout(700);
const rep2 = await report();
const dims2 = await canvasDims();
ok("setScale(2) changes the reported scale to 2", /"scale":2\b/.test(rep2), `report=${rep2}`);
ok("zoom re-rendered the canvas larger", !!dims1 && !!dims2 && dims2.w > dims1.w, `before=${JSON.stringify(dims1)} after=${JSON.stringify(dims2)}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
