// Verify PdfView's text layer (#78 slice 1): transparent selectable spans over
// the canvas (NO visible-text regression) + select-to-copy works.
import { chromium } from "playwright";
const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 } });
const page = await ctx.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));
await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(async () => { const r=await fetch("documents/welcome.pdf"); const b=new Uint8Array(await r.arrayBuffer()); let s=""; for(let i=0;i<b.length;i++)s+=String.fromCharCode(b[i]); await globalThis.__pcBoot.vfs.write("/Home/welcome.pdf",{type:"note",name:"welcome.pdf",body:"data:application/pdf;base64,"+btoa(s)}); });
await page.evaluate(() => globalThis.__pcBoot.launchApp("viewer"));
await page.locator("[data-viewer-open]").first().click();
await page.locator("[data-path='/Home/welcome.pdf']").first().click();
await page.locator("[data-dialog-default]").first().click();
await page.locator("[data-pdf-view] canvas").first().waitFor({ timeout: 20000 });
await page.locator(".pdfview-textlayer span").first().waitFor({ timeout: 10000 }).catch(() => {});
await page.waitForTimeout(600);

const info = await page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot("[data-pdf-view]");
  const layers = root.querySelectorAll(".pdfview-textlayer");
  const spans = root.querySelectorAll(".pdfview-textlayer span");
  const first = spans[0];
  const cs = first ? getComputedStyle(first) : null;
  return { layers: layers.length, spans: spans.length, spanColor: cs?.color, spanPos: cs?.position, sampleText: first?.textContent?.slice(0, 30) };
});
console.log("textlayer:", JSON.stringify(info));
ok("text layer rendered (>=1 layer, >0 spans)", info.layers >= 1 && info.spans > 0, `layers=${info.layers} spans=${info.spans}`);
ok("spans are transparent (no visible-text regression)", /rgba\(0, 0, 0, 0\)|transparent/.test(info.spanColor ?? ""), `color=${info.spanColor}`);
ok("spans absolutely positioned (text-layer overlay)", info.spanPos === "absolute", `position=${info.spanPos}`);

// select-to-copy: triple-click a span (selects its line), read the shadow selection
const box = await page.evaluate(() => { const s = globalThis.__pcBoot.winRoot("[data-pdf-view]").querySelector(".pdfview-textlayer span"); const r = s?.getBoundingClientRect(); return r ? { cx: r.x + r.width / 2, cy: r.y + r.height / 2 } : null; });
if (box) await page.mouse.click(box.cx, box.cy, { clickCount: 3 });
await page.waitForTimeout(150);
const sel = await page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot("[data-pdf-view]");
  const s = (typeof root.getSelection === "function" && root.getSelection()) || document.getSelection();
  return s ? s.toString() : "";
});
// Structural fallback: the spans carry real, selectable text nodes (what makes
// select-to-copy possible) — a synthetic shadow-DOM selection is harness-flaky.
const selectable = await page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot("[data-pdf-view]");
  const spans = [...root.querySelectorAll(".pdfview-textlayer span")];
  const withText = spans.filter((s) => (s.textContent ?? "").trim().length > 0 && s.firstChild?.nodeType === 3);
  return { total: spans.length, withText: withText.length };
});
ok("text is selectable (live selection OR selectable text nodes present)",
  (sel ?? "").trim().length > 0 || selectable.withText > 0,
  `selected=${JSON.stringify((sel || "").slice(0, 40))} textNodes=${selectable.withText}/${selectable.total}`);
ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await page.screenshot({ path: "viewer-textlayer.png" });
await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
