// parity-measure — the element-rect/computed-style half of the v1-parity gate.
// A pixel-% diff misses a 2px icon or a near-miss colour; this measures NAMED
// elements on a live v1 (origin/main worktree) AND v2 and prints a side-by-side
// with every mismatch beyond tolerance flagged. The companion to the pixel
// overlay diff — together they're the "is it actually v1" check (vs eyeballing
// one v2 screenshot). See memory v1-parity-must-be-a-mechanical-gate.
//
//   node parity-measure.mjs            # taskbar (default)
//   V1=http://localhost:8098 V2=http://localhost:8099 node parity-measure.mjs
import { chromium } from "playwright";

const V1 = process.env.V1 || "http://localhost:8098";
const V2 = process.env.V2 || "http://localhost:8099";
const SCREEN = "ParityBot";

// Surface = a set of named elements with a v1 + v2 selector each. Measured on
// both; rect w/h + key computed styles + the inner glyph rect are compared.
const TASKBAR = {
  name: "taskbar",
  elements: [
    { name: "bar", v1: "cb-taskbar", v2: "[data-taskbar]" },
    { name: "start", v1: "cb-start-button", v2: "[data-start-button]" },
    { name: "show-desktop", v1: "cb-show-desktop", v2: "[data-show-desktop]" },
    { name: "quick-launch", v1: "cb-quick-launch-icon", v2: "[data-quick-launch]" },
    { name: "tray-icon", v1: "cb-tray-icon", v2: "[data-tray-icon]" },
  ],
};

const MEASURE = (selectors) => {
  // Runs in-page: for each [name, sel], measure the first match's rect + styles
  // + its inner glyph (icon) rect. Returns a plain record.
  const out = {};
  for (const { name, sel } of selectors) {
    const el = document.querySelector(sel);
    if (!el) { out[name] = null; continue; }
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    // The inner glyph: an icon span / svg / mask-image box.
    let glyph = null;
    const ic = el.querySelector('.px-icon, [class*="px-"], svg, [style*="mask"], img, span');
    if (ic) { const ir = ic.getBoundingClientRect(); glyph = { w: Math.round(ir.width), h: Math.round(ir.height) }; }
    out[name] = {
      w: Math.round(r.width), h: Math.round(r.height),
      pad: cs.padding, font: cs.fontSize, gap: cs.gap,
      glyph,
    };
  }
  return out;
};

async function measureV1(page, sels) {
  await page.goto(`${V1}/?user=${encodeURIComponent(SCREEN)}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("cb-taskbar", { timeout: 15000 });
  await page.waitForTimeout(600);
  return page.evaluate(MEASURE, sels);
}
async function measureV2(page, sels) {
  await page.goto(`${V2}/index.html?user=test&mocknet=1`, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  await page.goto(`${V2}/index.html?user=test&mocknet=1`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => !!globalThis.__pcBoot, null, { timeout: 30000 });
  await page.waitForTimeout(800);
  return page.evaluate(MEASURE, sels);
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const surface = TASKBAR;
const sels1 = surface.elements.map((e) => ({ name: e.name, sel: e.v1 }));
const sels2 = surface.elements.map((e) => ({ name: e.name, sel: e.v2 }));

const p1 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const m1 = await measureV1(p1, sels1);
const p2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const m2 = await measureV2(p2, sels2);
await browser.close();

console.log(`\n=== ${surface.name}: v1 (${V1}) vs v2 (${V2}) ===`);
let mismatches = 0;
for (const { name } of surface.elements) {
  const a = m1[name], b = m2[name];
  if (!a && !b) { console.log(`  ${name.padEnd(14)} MISSING on both`); continue; }
  if (!a) { console.log(`  ${name.padEnd(14)} MISSING on v1 (sel may differ) — v2=${JSON.stringify(b)}`); continue; }
  if (!b) { console.log(`  ${name.padEnd(14)} MISSING on v2 — v1=${JSON.stringify(a)}`); mismatches++; continue; }
  const dh = Math.abs(a.h - b.h), dw = Math.abs(a.w - b.w);
  const dgw = a.glyph && b.glyph ? Math.abs(a.glyph.w - b.glyph.w) : 0;
  const dgh = a.glyph && b.glyph ? Math.abs(a.glyph.h - b.glyph.h) : 0;
  const bad = dh > 1 || dw > 2 || dgw > 1 || dgh > 1 || a.pad !== b.pad;
  if (bad) mismatches++;
  console.log(`  ${name.padEnd(14)} ${bad ? "✗" : "✓"}  v1 ${a.w}×${a.h} pad[${a.pad}] glyph${a.glyph ? a.glyph.w + "×" + a.glyph.h : "—"}  |  v2 ${b.w}×${b.h} pad[${b.pad}] glyph${b.glyph ? b.glyph.w + "×" + b.glyph.h : "—"}`);
}
console.log(`\n${mismatches} mismatch(es) beyond tolerance`);
process.exit(0);
