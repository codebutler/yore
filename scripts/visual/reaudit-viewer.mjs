import { chromium } from "playwright";

const BASE = "http://localhost:8000";
const out = { errors: [], measures: {}, behaviors: {}, artifacts: [] };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
page.on("console", (m) => { if (m.type() === "error" && !/Removing/.test(m.text())) out.errors.push("console.error: " + m.text()); });
page.on("pageerror", (e) => out.errors.push("pageerror: " + e.message));

await page.goto(`${BASE}/index.html?user=test`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp && !!navigator.serviceWorker?.controller, null, { timeout: 30000 });
await page.evaluate(async () => {
  const r = await fetch("documents/welcome.pdf");
  const b = new Uint8Array(await r.arrayBuffer());
  let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  await globalThis.__pcBoot.vfs.write("/Home/welcome.pdf", { type: "note", name: "welcome.pdf", body: "data:application/pdf;base64," + btoa(s) });
});
await page.evaluate(async () => { await globalThis.__pcBoot.launchApp("viewer"); });

// install deep-query for measurement only (locators handle clicks)
await page.evaluate(() => {
  globalThis.__dq = (sel) => { const seen = new Set(), stk = [document]; while (stk.length) { const n = stk.pop(); if (!n || seen.has(n)) continue; seen.add(n); const h = n.querySelector?.(sel); if (h) return h; for (const el of n.querySelectorAll?.("*") ?? []) if (el.shadowRoot) stk.push(el.shadowRoot); } return null; };
  globalThis.__dqa = (sel) => { const r = [], seen = new Set(), stk = [document]; while (stk.length) { const n = stk.pop(); if (!n || seen.has(n)) continue; seen.add(n); for (const el of n.querySelectorAll?.(sel) ?? []) r.push(el); for (const el of n.querySelectorAll?.("*") ?? []) if (el.shadowRoot) stk.push(el.shadowRoot); } return r; };
});

// open → pick file → Open
await page.locator('[data-viewer-open]').click({ timeout: 15000 });
await page.locator('[data-path="/Home/welcome.pdf"]').click({ timeout: 10000 });
await page.locator('[data-dialog-default]').click();
await page.locator('[data-pdf-view] canvas').first().waitFor({ timeout: 20000 });
await page.waitForTimeout(900);

// ── (a) MEASURE ──────────────────────────────────────────────────────────
out.measures = await page.evaluate(() => {
  const dq = globalThis.__dq, dqa = globalThis.__dqa;
  const cs = (el) => el ? getComputedStyle(el) : null;
  const m = {};
  const prevBtn = dq('[data-viewer="prev"]');
  if (prevBtn) { const s = cs(prevBtn); m.prevBtn = { minWidth: s.minWidth, renderWidth: prevBtn.getBoundingClientRect().width.toFixed(1), height: s.height, borderRadius: s.borderRadius }; }
  const pageInput = dq('[data-viewer-page-input]');
  if (pageInput) { const s = cs(pageInput); m.pageInput = { borderColor: s.borderColor, borderWidth: s.borderTopWidth, borderRadius: s.borderRadius, padding: `${s.paddingTop} ${s.paddingRight} ${s.paddingBottom} ${s.paddingLeft}`, textAlign: s.textAlign, width: s.width }; }
  const zoomSel = dq('[data-select]');
  if (zoomSel) { const s = cs(zoomSel); const lbl = zoomSel.querySelector('span'); m.zoomSelect = { whiteSpace: s.whiteSpace, width: s.width, renderHeight: zoomSel.getBoundingClientRect().height.toFixed(1), labelLineCount: lbl ? lbl.getClientRects().length : null, labelText: zoomSel.textContent, hasDataViewerZoom: zoomSel.hasAttribute("data-viewer-zoom") }; }
  const zoomStat = dq('[data-viewer-zoom-status]');
  if (zoomStat) m.zoomStatus = { fontVariantNumeric: cs(zoomStat).fontVariantNumeric, text: zoomStat.textContent };
  m.deadHook_dataViewerZoom_count = dqa('[data-viewer-zoom]').length;
  const pdfView = dq('[data-pdf-view]');
  if (pdfView) m.pdfViewBg = cs(pdfView).backgroundColor;
  // body min-height check on the BODY_STYLE box (the toolbar's parent flex column)
  return m;
});

// ── (b) BEHAVIOR + SPURIOUS-ARTIFACT scan ────────────────────────────────
const snap = () => page.evaluate(() => ({
  status: globalThis.__dq('[data-viewer-status]')?.textContent,
  zoom: globalThis.__dq('[data-viewer-zoom-status]')?.textContent,
  pageField: globalThis.__dq('[data-viewer-page-input]')?.value,
  canvasCount: globalThis.__dqa('[data-pdf-view] canvas').length,
}));

out.behaviors.initial = await snap();
await page.locator('[data-viewer="next"]').click();
await page.waitForTimeout(1000);
out.behaviors.afterNext = await snap();
await page.locator('[data-viewer="zoom-in"]').click();
await page.waitForTimeout(700);
out.behaviors.afterZoomIn = await snap();

// zoom dropdown
await page.locator('[data-select]').click();
await page.waitForTimeout(400);
out.behaviors.menu = await page.evaluate(() => {
  const items = globalThis.__dqa('[data-menu-item], [role="menuitem"]');
  return { menuItemCount: items.length, sampleTexts: items.map((i) => i.textContent.trim()).slice(0, 12) };
});
// pick "Fit page" from the menu to confirm zoom dropdown selection works
const picked = await page.evaluate(() => {
  const items = globalThis.__dqa('[data-menu-item], [role="menuitem"]');
  const fp = items.find((i) => /Fit page/i.test(i.textContent));
  if (fp) { const r = fp.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }
  return null;
});
if (picked) { await page.mouse.click(picked.x, picked.y); await page.waitForTimeout(800); }
out.behaviors.afterFitPage = await page.evaluate(() => ({ zoomLabel: globalThis.__dq('[data-select]')?.textContent, zoomStatus: globalThis.__dq('[data-viewer-zoom-status]')?.textContent }));

// type page 1 + Enter; assert commit + blur
await page.locator('[data-viewer-page-input]').click();
await page.keyboard.press("Control+a");
await page.keyboard.type("1");
await page.keyboard.press("Enter");
await page.waitForTimeout(1000);
out.behaviors.afterEnter = await page.evaluate(() => {
  const pi = globalThis.__dq('[data-viewer-page-input]');
  let focused = false; const seen = new Set(); const stk = [document];
  while (stk.length) { const n = stk.pop(); if (!n || seen.has(n)) continue; seen.add(n); if (n.activeElement === pi) focused = true; for (const el of n.querySelectorAll?.("*") ?? []) if (el.shadowRoot) stk.push(el.shadowRoot); }
  return { pageField: pi?.value, focused, status: globalThis.__dq('[data-viewer-status]')?.textContent };
});

// spurious-artifact scan
out.artifacts = await page.evaluate(() => {
  const flags = [];
  const lbl = globalThis.__dq('[data-select] span');
  if (lbl && lbl.getClientRects().length > 1) flags.push("zoom-select label wraps to " + lbl.getClientRects().length + " lines");
  if (globalThis.__dqa('progress').length) flags.push("progress element still in DOM after load");
  return flags;
});

await page.screenshot({ path: "scripts/visual/reaudit-viewer.png" });
await browser.close();
console.log(JSON.stringify(out, null, 2));
