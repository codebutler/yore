// Widget pixel-parity capture + diff pipeline (run: `bun scripts/visual/widgets/parity.mjs`).
//
// The FIRST deliverable of the widget-pixel-parity plan
// (docs/superpowers/plans/2026-06-01-widget-pixel-parity.md, Stage 2): the
// side-by-side v1 | v2 | diff page for EVERY visual widget in the spec catalog.
//
// Pipeline (one dev-server on the current tree serves both galleries):
//   1. v1 gallery — the static page scripts/visual/widgets/v1-gallery/index.html
//      renders each widget's AUTHENTIC v1 form (real cb-* components + base.css /
//      icons.css markup) into a [data-widget="<id>"] cell. The v1 source files
//      (css/*.css, js/components/cb-*.js, js/apps/buzz/identicon.js) still live in
//      the current tree, so NO origin/main worktree is needed — the page is a
//      plain static file, no SES, no app-mount. Screenshot each cell →
//      widget-parity/v1/<id>.png.
//   2. v2 gallery — boot the SW + launch the `widget-gallery` SES app (its App()
//      renders every manifest widget via OUR emotion widgets in matching
//      [data-widget="<id>"] cells at the SAME manifest size). Screenshot each
//      cell from the window's shadow root → widget-parity/v2/<id>.png.
//   3. diff — pad both shots onto a common canvas (max w × max h) + pixelmatch
//      (the parity.mjs / png-diff.mjs helper shape) → widget-parity/diff/<id>.png
//      + a % differ per widget.
//   4. page — emit widget-parity/index.html: a table GROUPED by catalog section,
//      per widget a row (name | v1 | v2 | diff | %), checkerboard bg +
//      image-rendering:pixelated, RELATIVE image paths (deploys under
//      /pr-preview/pr-N/widget-parity/), sorted worst-%-first within each group.
//      Widgets whose manifest v1Source is "" show "no v1 ref".
//
// Standalone Playwright; emits to scripts/visual/widget-parity/ (self-contained,
// committed → served on the PR preview at /pr-preview/pr-N/widget-parity/).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdir, writeFile, readFile, access } from "node:fs/promises";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { WIDGETS } from "./manifest.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");
const OUT = join(REPO, "scripts", "visual", "widget-parity");
const PORT = 8763;
const BASE = `http://localhost:${PORT}`;
const V1_GALLERY = `${BASE}/scripts/visual/widgets/v1-gallery/index.html`;

const exists = (p) => access(p).then(() => true).catch(() => false);

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dev server never came up");
}

// Pad a PNG onto a W×H white canvas (top-left anchored) so two differently-sized
// shots become comparable (same shape as parity.mjs / png-diff.mjs).
function padTo(src, W, H) {
  const out = new PNG({ width: W, height: H });
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 255; out.data[i + 1] = 255; out.data[i + 2] = 255; out.data[i + 3] = 255;
  }
  PNG.bitblt(src, out, 0, 0, src.width, src.height, 0, 0);
  return out;
}

async function makeDiff(v1Path, v2Path, outPath) {
  const a = PNG.sync.read(await readFile(v1Path));
  const b = PNG.sync.read(await readFile(v2Path));
  const W = Math.max(a.width, b.width), H = Math.max(a.height, b.height);
  const pa = padTo(a, W, H), pb = padTo(b, W, H);
  const d = new PNG({ width: W, height: H });
  const changed = pixelmatch(pa.data, pb.data, d.data, W, H, { threshold: 0.1, includeAA: false });
  await writeFile(outPath, PNG.sync.write(d));
  return {
    pct: (changed / (W * H)) * 100,
    sizeV1: `${a.width}×${a.height}`,
    sizeV2: `${b.width}×${b.height}`,
    sizeMismatch: a.width !== b.width || a.height !== b.height,
  };
}

// Freeze animations/transitions inside a (possibly shadow) root.
const FREEZE = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";

// ── v1 gallery capture (static page) ───────────────────────────────────────────
async function captureV1(page) {
  await page.goto(V1_GALLERY, { waitUntil: "networkidle" });
  // boot.js sets data-gallery-ready="1" on <html> when every cell is stamped.
  await page.waitForSelector("html[data-gallery-ready]", { timeout: 15000 });
  // Wait for the web fonts (VT323 / Cairo) to be fully loaded + laid out before
  // clipping — networkidle alone doesn't guarantee glyph metrics are settled, so
  // text edges would fringe in the diff if v1/v2 settle the font at different
  // moments. document.fonts.ready resolves once every @font-face has loaded.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500); // identicon SVG settle
  await page.addStyleTag({ content: FREEZE });
  await page.waitForTimeout(100);

  const captured = new Set();
  for (const w of WIDGETS) {
    const box = await page.evaluate((id) => {
      const el = document.querySelector(`[data-widget="${id}"]`);
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }, w.id);
    if (!box || box.width < 1 || box.height < 1) {
      console.log(`  v1 ${w.id}: NO CELL`);
      continue;
    }
    await page.screenshot({
      path: join(OUT, "v1", `${w.id}.png`),
      clip: { x: box.x, y: box.y, width: box.width, height: box.height },
    });
    captured.add(w.id);
  }
  return captured;
}

// ── v2 gallery capture (SES widget-gallery app) ────────────────────────────────
async function captureV2(page) {
  // Cold load registers the SW + reloads; settle, then launch the app.
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  // Same font-readiness wait as the v1 capture — settle VT323 / Cairo metrics
  // before launching + clipping so text edges don't fringe in the diff.
  await page.evaluate(() => document.fonts.ready);
  // launchApp no longer returns a host el (the #73 e2e migration); reach the
  // gallery's shadow root via the __pcBoot.winRoot(marker) debug bridge instead.
  await page.evaluate(() => globalThis.__pcBoot.launchApp("widget-gallery"));
  await page.waitForFunction(
    () => (globalThis.__pcBoot.winRoot?.("[data-widget]")?.querySelectorAll("[data-widget]").length ?? 0) > 0,
    null,
    { timeout: 15000 },
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  await page.waitForTimeout(400);
  await page.evaluate(() => document.fonts.ready);
  // Freeze animations INSIDE the window's shadow root (a document-level sheet
  // can't cross the boundary).
  await page.evaluate((freeze) => {
    const r = globalThis.__pcBoot.winRoot("[data-widget]");
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(freeze);
    r.adoptedStyleSheets = [...r.adoptedStyleSheets, sheet];
  }, FREEZE);
  await page.waitForTimeout(150);

  const captured = new Set();
  for (const w of WIDGETS) {
    const box = await page.evaluate((id) => {
      const r = globalThis.__pcBoot.winRoot("[data-widget]");
      const el = r?.querySelector(`[data-widget="${id}"]`);
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const rect = el.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }, w.id);
    if (!box || box.width < 1 || box.height < 1) {
      console.log(`  v2 ${w.id}: NO CELL`);
      continue;
    }
    await page.screenshot({
      path: join(OUT, "v2", `${w.id}.png`),
      clip: { x: box.x, y: box.y, width: box.width, height: box.height },
    });
    captured.add(w.id);
  }
  return captured;
}

// ── page build ──────────────────────────────────────────────────────────────
// Catalog section order (matches the spec's widget-catalog headings + the order
// the groups appear in manifest.mjs).
const GROUP_ORDER = [
  "Primitives",
  "Foundation",
  "Form",
  "Content",
  "Layout / chrome",
  "Navigation / selection",
  "Data",
  "Window / app root",
  "Media",
  "DOM-only",
];

function buildHtml(rows) {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const cell = (rel) => (rel ? `<img src="${rel}" loading="lazy">` : `<span class="none">—</span>`);

  // Group → sort worst-%-first within each group (no-v1 / failed rows sink to the
  // bottom of their group via a -1 sort key, after the measured ones).
  const byGroup = new Map();
  for (const g of GROUP_ORDER) byGroup.set(g, []);
  for (const r of rows) {
    if (!byGroup.has(r.group)) byGroup.set(r.group, []);
    byGroup.get(r.group).push(r);
  }

  let body = "";
  for (const [group, grp] of byGroup) {
    if (!grp.length) continue;
    grp.sort((x, y) => {
      const kx = x.pct == null ? -1 : x.pct;
      const ky = y.pct == null ? -1 : y.pct;
      return ky - kx;
    });
    body += `<tr class="grouphead"><td colspan="5">${esc(group)}</td></tr>`;
    for (const r of grp) {
      const pctCell = r.pct == null
        ? `<span class="${r.noV1 ? "none" : "warn"}">${r.pctLabel}</span>`
        : `<span class="${r.pct < 0.5 ? "good" : r.pct < 5 ? "mid" : "bad"}">${r.pct.toFixed(2)}%</span>` +
          (r.sizeMismatch ? `<br><span class="warn">size ${esc(r.sizeV1)}→${esc(r.sizeV2)}</span>` : "");
      body += `
    <tr>
      <td class="name">${esc(r.name)}<div class="meta">${esc(r.id)}</div></td>
      <td>${cell(r.v1)}</td>
      <td>${cell(r.v2)}</td>
      <td>${cell(r.diff)}</td>
      <td class="pct">${pctCell}</td>
    </tr>`;
    }
  }

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>pc-ui — widget pixel parity (v1 ↔ v2)</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 ui-monospace, monospace; margin: 0; padding: 20px; background: #f4f6fb; color: #1a2238; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p.sub { margin: 0 0 20px; color: #5a6478; max-width: 980px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #c4ccdd; padding: 10px; vertical-align: top; text-align: left; background: #fff; }
  th { background: #e6ebf5; position: sticky; top: 0; z-index: 1; }
  tr.grouphead td { background: #1a2238; color: #fff; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; font-size: 12px; }
  td.name { font-weight: 600; white-space: nowrap; }
  td.name .meta { font-weight: 400; color: #6a7488; font-size: 12px; margin-top: 6px; }
  td.pct { white-space: nowrap; font-variant-numeric: tabular-nums; }
  img { max-width: 340px; display: block; background:
    repeating-conic-gradient(#ddd 0% 25%, #fff 0% 50%) 50% / 16px 16px; image-rendering: pixelated; }
  .none { color: #9aa3b5; }
  .warn { color: #c4541f; }
  .good { color: #1a8a3a; font-weight: 700; }
  .mid  { color: #b8860b; font-weight: 700; }
  .bad  { color: #c43; font-weight: 700; }
</style></head><body>
<h1>pc-ui — widget pixel parity (v1 ↔ v2)</h1>
<p class="sub">Every visually-rendered widget in the spec catalog, v1 (current desktop) vs v2 (our emotion + recipe widgets). The diff pads both shots onto a common canvas and pixel-matches — red = differing pixels. Target: ~0% per widget (only unavoidable edge-AA), re-created in emotion (NOT by adopting v1 CSS). Sorted worst-%-first within each group. Regenerate: <code>bun scripts/visual/widgets/parity.mjs</code>.</p>
<table>
  <tr><th>widget</th><th>v1 (target)</th><th>v2 (current)</th><th>diff</th><th>%</th></tr>
  ${body}
</table>
</body></html>`;
}

// ── main ────────────────────────────────────────────────────────────────────
let exitCode = 0;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
try {
  await mkdir(join(OUT, "v1"), { recursive: true });
  await mkdir(join(OUT, "v2"), { recursive: true });
  await mkdir(join(OUT, "diff"), { recursive: true });
  await waitForServer();

  const browser = await chromium.launch({ args: ["--no-sandbox"] });

  // 1. v1 gallery (static page).
  console.log("→ capturing v1 gallery cells…");
  const v1page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 });
  const v1Captured = await captureV1(v1page);
  await v1page.close();
  console.log(`  v1 captured: ${v1Captured.size}/${WIDGETS.length}`);

  // 2. v2 gallery (SES app).
  console.log("→ capturing v2 gallery cells…");
  const v2page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 });
  const v2Captured = await captureV2(v2page);
  await v2page.close();
  console.log(`  v2 captured: ${v2Captured.size}/${WIDGETS.length}`);

  await browser.close();

  // 3. diff each pair + 4. assemble rows.
  console.log("→ diffing pairs…");
  const rows = [];
  for (const w of WIDGETS) {
    const v1Path = join(OUT, "v1", `${w.id}.png`);
    const v2Path = join(OUT, "v2", `${w.id}.png`);
    const hasV1Shot = v1Captured.has(w.id) && (await exists(v1Path));
    const hasV2Shot = v2Captured.has(w.id) && (await exists(v2Path));
    const noV1Ref = !w.v1Source; // manifest declares no v1 source for this widget

    const row = {
      id: w.id,
      name: w.name,
      group: w.group,
      v1: hasV1Shot ? `v1/${w.id}.png` : null,
      v2: hasV2Shot ? `v2/${w.id}.png` : null,
      diff: null,
      pct: null,
      pctLabel: "",
      noV1: false,
      sizeMismatch: false,
      sizeV1: "",
      sizeV2: "",
    };

    if (hasV1Shot && hasV2Shot) {
      const d = await makeDiff(v1Path, v2Path, join(OUT, "diff", `${w.id}.png`));
      row.diff = `diff/${w.id}.png`;
      row.pct = d.pct;
      row.sizeMismatch = d.sizeMismatch;
      row.sizeV1 = d.sizeV1;
      row.sizeV2 = d.sizeV2;
    } else if (noV1Ref) {
      row.noV1 = true;
      row.pctLabel = hasV2Shot ? "no v1 ref" : "no v1 ref · v2 missing";
    } else if (!hasV1Shot) {
      row.pctLabel = hasV2Shot ? "v1 capture failed" : "both missing";
    } else {
      row.pctLabel = "v2 capture failed";
    }
    rows.push(row);
  }

  await writeFile(join(OUT, "index.html"), buildHtml(rows));
  console.log(`\nwidget-parity page → ${join(OUT, "index.html")}\n`);

  // Console summary — worst-%-first overall.
  const measured = rows.filter((r) => r.pct != null).sort((a, b) => b.pct - a.pct);
  const unmeasured = rows.filter((r) => r.pct == null);
  console.log(`=== ${measured.length} widgets diffed, ${unmeasured.length} unmeasured ===`);
  console.log(`v1 captured: ${v1Captured.size}/${WIDGETS.length}  ·  v2 captured: ${v2Captured.size}/${WIDGETS.length}\n`);
  console.log("worst → best:");
  for (const r of measured) {
    console.log(`  ${r.pct.toFixed(2).padStart(6)}%  ${r.id}${r.sizeMismatch ? `  (size ${r.sizeV1}→${r.sizeV2})` : ""}`);
  }
  if (unmeasured.length) {
    console.log("\nunmeasured:");
    for (const r of unmeasured) console.log(`     —     ${r.id}  (${r.pctLabel})`);
  }
} catch (e) {
  console.error("err:", e);
  exitCode = 1;
} finally {
  server.kill();
}
process.exit(exitCode);
