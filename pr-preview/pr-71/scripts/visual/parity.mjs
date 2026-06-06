// v1↔v2 parity review page (run: `bun scripts/visual/parity.mjs`).
//
// Eric's manual-review tool: for every built v2 app it captures the v2 window,
// places it next to the v1 reference (scripts/visual/ref-v1/<id>.png, from
// ref-v1.sh), and computes a pixel "diff" image. Emits a self-contained HTML page
// to /parity (committed → served on the PR preview at /pr-preview/pr-N/parity/).
//
// The diff: v1 and v2 windows differ in size (the rewrite is not pixel-identical),
// and png-diff.mjs only diffs equal dimensions. So we PAD both onto a common
// white canvas (max width × max height) and pixelmatch that — the red highlights
// then surface BOTH misalignment and any size mismatch, which is exactly the
// fidelity signal. A large %/size delta is the cue to go fix that app.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdir, copyFile, writeFile, readFile, access } from "node:fs/promises";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const REF = join(HERE, "ref-v1");
const OUT = join(REPO, "parity");
const PORT = 8789, BASE = `http://localhost:${PORT}`;

// The built v2 apps to review. Extend as new apps land (and capture their v1 ref
// via scripts/visual/ref-v1.sh).
const APPS = [
  { id: "calc", title: "Calculator" },
  { id: "clock", title: "Clock" },
  { id: "filer", title: "Filer" },
  { id: "text", title: "Text" },
  { id: "mines", title: "Mines" },
  { id: "stickies", title: "Stickies" },
  { id: "calendar", title: "Calendar" },
];

const exists = (p) => access(p).then(() => true).catch(() => false);

async function waitForServer() {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error("dev server never came up");
}

// Pad a PNG onto a W×H white canvas (top-left anchored), so two differently-sized
// shots become comparable.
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
    changed,
    pct: (changed / (W * H)) * 100,
    sizeV1: `${a.width}×${a.height}`,
    sizeV2: `${b.width}×${b.height}`,
    sizeMismatch: a.width !== b.width || a.height !== b.height,
  };
}

function html(rows) {
  const cell = (rel) => rel ? `<img src="${rel}" loading="lazy">` : `<span class="none">—</span>`;
  const body = rows.map((r) => `
    <tr>
      <td class="name">${r.title}<div class="meta">${r.meta}</div></td>
      <td>${cell(r.v1)}</td>
      <td>${cell(r.v2)}</td>
      <td>${cell(r.diff)}</td>
    </tr>`).join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>pc-ui v1↔v2 parity</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 ui-monospace, monospace; margin: 0; padding: 20px; background: #f4f6fb; color: #1a2238; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p.sub { margin: 0 0 20px; color: #5a6478; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #c4ccdd; padding: 10px; vertical-align: top; text-align: left; background: #fff; }
  th { background: #e6ebf5; position: sticky; top: 0; }
  td.name { font-weight: 600; white-space: nowrap; }
  td.name .meta { font-weight: 400; color: #6a7488; font-size: 12px; margin-top: 6px; white-space: normal; max-width: 180px; }
  img { max-width: 360px; display: block; background:
    repeating-conic-gradient(#eee 0% 25%, #fff 0% 50%) 50% / 16px 16px; image-rendering: pixelated; }
  .none { color: #9aa3b5; }
  .warn { color: #c44; }
</style></head><body>
<h1>pc-ui — v1 ↔ v2 window parity</h1>
<p class="sub">Manual review target: v2 should match v1 exactly. The diff pads both shots to a common canvas and pixel-matches — red = differing pixels (misalignment, missing/extra elements, size mismatch). Regenerate: <code>bun scripts/visual/parity.mjs</code> (v1 refs via <code>scripts/visual/ref-v1.sh</code>).</p>
<table>
  <tr><th>app</th><th>v1 (target)</th><th>v2 (current)</th><th>diff</th></tr>
  ${body}
</table>
</body></html>`;
}

let exitCode = 0;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
try {
  await mkdir(join(OUT, "v1"), { recursive: true });
  await mkdir(join(OUT, "v2"), { recursive: true });
  await mkdir(join(OUT, "diff"), { recursive: true });
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(800);

  const rows = [];
  for (const app of APPS) {
    const refPath = join(REF, `${app.id}.png`);
    const hasRef = await exists(refPath);
    // Render v2 at the SAME dimensions as the v1 reference so the diff is a true
    // overlay (content/styling), not dominated by a window-size offset. We force
    // the v2 window frame to the v1 png's exact width×height before capture; the
    // window's own intrinsic size shows as a [data-window-size] attr for the
    // separate size-fidelity check below.
    let v1dims = null;
    if (hasRef) {
      const v1png = PNG.sync.read(await readFile(refPath));
      v1dims = { w: v1png.width, h: v1png.height };
    }

    // 1. capture v2 — launch, pin to a fixed spot, force v1's dims, screenshot, drop.
    const cap = await page.evaluate(async ({ id, dims }) => {
      await globalThis.__pcBoot.launchApp(id);
      for (let i = 0; i < 10; i++) await new Promise(r => requestAnimationFrame(r));
      await new Promise(r => setTimeout(r, 600));
      const frame = globalThis.__pcBoot.winRoot("[data-wm-key]")?.querySelector("[data-wm-key]");
      if (!frame) return null;
      frame.style.left = "20px"; frame.style.top = "20px";
      const intrinsic = { w: Math.round(frame.getBoundingClientRect().width), h: Math.round(frame.getBoundingClientRect().height) };
      if (dims) { frame.style.width = `${dims.w}px`; frame.style.height = `${dims.h}px`; }
      // let the forced size settle (canvas apps re-layout)
      await new Promise(r => setTimeout(r, 120));
      const r = frame.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, intrinsic };
    }, { id: app.id, dims: v1dims });
    let v2rel = null;
    if (cap && cap.w > 0) {
      await page.screenshot({ path: join(OUT, "v2", `${app.id}.png`), clip: { x: cap.x, y: cap.y, width: cap.w, height: cap.h } });
      v2rel = `v2/${app.id}.png`;
    }
    await page.evaluate(() => { try { const host = [...document.body.children].find((d) => d.shadowRoot && d.shadowRoot.querySelector("[data-wm-key]")); host?.remove(); } catch {} });
    await page.waitForTimeout(120);

    // 2. v1 ref + 3. diff (now at matched dimensions → no size-offset noise).
    let v1rel = null, diffrel = null, meta = "";
    if (hasRef) {
      await copyFile(refPath, join(OUT, "v1", `${app.id}.png`));
      v1rel = `v1/${app.id}.png`;
      if (v2rel) {
        const d = await makeDiff(refPath, join(OUT, "v2", `${app.id}.png`), join(OUT, "diff", `${app.id}.png`));
        diffrel = `diff/${app.id}.png`;
        // Intrinsic-size fidelity: does v2's NATURAL window size match v1's?
        const sizeOff = cap && (cap.intrinsic.w !== v1dims.w || cap.intrinsic.h !== v1dims.h);
        meta = `${d.pct.toFixed(1)}% differ @ ${v1dims.w}×${v1dims.h}` +
          `<br>v2 intrinsic ${cap.intrinsic.w}×${cap.intrinsic.h}` +
          (sizeOff ? ` <span class="warn">(≠ v1 ${v1dims.w}×${v1dims.h})</span>` : ` ✓`);
      }
    } else {
      meta = `<span class="warn">no v1 ref</span> (capture via ref-v1.sh)`;
    }
    if (!v2rel) meta += `<br><span class="warn">v2 capture failed</span>`;
    rows.push({ title: app.title, meta, v1: v1rel, v2: v2rel, diff: diffrel });
    console.log(`${app.id}: v1=${!!v1rel} v2=${!!v2rel} diff=${!!diffrel}`);
  }

  // ── Chrome surfaces (taskbar, Start menu) — captured by selector off the live
  // v2 desktop, not as app windows. v1 refs come from ref-v1-chrome.sh. (Eric:
  // "you also need to include things like the taskbar".) The apps were each
  // removed after capture, so the desktop is clean here.
  const SURFACES = [
    { id: "taskbar", title: "Taskbar", capture: () => page.$("[data-taskbar]") },
    {
      id: "startmenu",
      title: "Start menu",
      capture: async () => {
        await page.evaluate(() => document.querySelector("[data-start-button]")?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
        await page.waitForTimeout(250);
        return page.$("[data-pcui-float]");
      },
    },
  ];
  for (const s of SURFACES) {
    const el = await s.capture().catch(() => null);
    let v2rel = null;
    if (el) {
      await el.screenshot({ path: join(OUT, "v2", `${s.id}.png`) });
      v2rel = `v2/${s.id}.png`;
    }
    await page.keyboard.press("Escape").catch(() => {});
    const refPath = join(REF, `${s.id}.png`);
    let v1rel = null, diffrel = null, meta = "";
    if (await exists(refPath)) {
      await copyFile(refPath, join(OUT, "v1", `${s.id}.png`));
      v1rel = `v1/${s.id}.png`;
      if (v2rel) {
        const d = await makeDiff(refPath, join(OUT, "v2", `${s.id}.png`), join(OUT, "diff", `${s.id}.png`));
        diffrel = `diff/${s.id}.png`;
        meta = `${d.pct.toFixed(1)}% differ<br>v1 ${d.sizeV1} · v2 ${d.sizeV2}` + (d.sizeMismatch ? `<br><span class="warn">size mismatch</span>` : "");
      }
    } else {
      meta = `<span class="warn">no v1 ref</span> (ref-v1-chrome.sh)`;
    }
    if (!v2rel) meta += `<br><span class="warn">v2 capture failed</span>`;
    rows.push({ title: s.title, meta, v1: v1rel, v2: v2rel, diff: diffrel });
    console.log(`${s.id}: v1=${!!v1rel} v2=${!!v2rel} diff=${!!diffrel}`);
  }

  await writeFile(join(OUT, "index.html"), html(rows));
  console.log(`\nparity page → ${join(OUT, "index.html")}`);
  await browser.close();
} catch (e) { console.error("err:", e); exitCode = 1; } finally { server.kill(); }
process.exit(exitCode);
