// parity-gate — the runnable, deterministic v1↔v2 parity gate (MASTER-PLAN.md §2).
// This is the WORKHORSE: for an already-ported surface it certifies parity with ZERO
// LLM — pixel + element-rect + automated feature assertions, all mechanical. An LLM
// only ever runs to FIX what this flags, never to re-verify a passing surface.
//
//   bun scripts/visual/parity-gate.mjs <surface-id> [--json] [--port N]
//
// Checks (a surface PASSES only if every applicable one is green):
//   G1  ref EXISTS         — scripts/visual/ref-v1/<id>.png. MISSING = HARD FAIL
//                            (you may not claim a green compare against nothing).
//   CAPTURE valid          — the app actually LAUNCHED and RENDERED: window present,
//                            no console/page errors during launch, and the screenshot
//                            is NON-BLANK. A blank/failed capture FAILS LOUD — it never
//                            silently becomes a "100% diff" the way the old gate did
//                            (that lie is what made a working Paint read as "doesn't render").
//   G2  pixel overlay      — at MATCHED dims (window forced to the v1 ref's W×H), padded
//                            to a common canvas, pixelmatched. diffPct <= threshold.
//   G3  element-rect       — per-surface contract: each element's rect/computed-style
//                            measured in v2 and compared to the expected v1 value.
//   G6  feature assertions — per-surface contract: scripted interactions (open the menu,
//                            check spellcheck, …) each assert their result.
//
// The per-surface contract lives at scripts/visual/contracts/<id>.mjs (cached on disk —
// authored ONCE from v1 source, run mechanically forever). No contract ⇒ G3/G6 skipped
// (pixel-only), which is reported, not silently treated as full parity.
//
// Exit 0 on pass, 1 otherwise — callers (workflow / CI) gate on it mechanically.
// --port N reuses an already-running dev server on N (skips spawn) for fast iteration.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { writeFile, readFile, access, mkdir } from "node:fs/promises";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const REF = join(HERE, "ref-v1");
const OUT = join(HERE, "gate");
const CONTRACTS = join(HERE, "contracts");
const THRESHOLD = Number(process.env.PARITY_MAX_DIFF ?? "1.0");

const id = process.argv[2];
const jsonOnly = process.argv.includes("--json");
const portArg = (() => { const i = process.argv.indexOf("--port"); return i > 0 ? Number(process.argv[i + 1]) : null; })();
// --mock-time <epoch-ms|ISO> freezes the clock (boot honors ?mockTime) so time-dependent
// surfaces (clock, calendar's "today") are deterministic. The v1 ref must be captured at
// the SAME instant (see scripts/visual/shoot-clock-ref.mjs).
const mockTimeArg = (() => { const i = process.argv.indexOf("--mock-time"); return i > 0 ? process.argv[i + 1] : null; })();
if (!id) { console.error("usage: parity-gate.mjs <surface-id> [--json] [--port N] [--mock-time <epoch-ms|ISO>]"); process.exit(2); }

const exists = (p) => access(p).then(() => true).catch(() => false);

function padTo(src, W, H) {
  const out = new PNG({ width: W, height: H });
  out.data.fill(255);
  PNG.bitblt(src, out, 0, 0, src.width, src.height, 0, 0);
  return out;
}

// A free ephemeral port per run ELIMINATES the stale-server class of bug: the old gate
// bound a FIXED 8790 and waitForServer() accepted whatever was already there — so a
// leftover server from a prior run silently served the WRONG tree → blank/100% diff.
function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
  });
}

async function waitForServer(base) {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/index.html`)).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error("v2 dev server never came up at " + base);
}

// Blank-capture detector: a real window is chrome + content = MANY colors with no single
// dominant one. A blank/background-only frame is ~1 color covering ~everything.
function blankness(png) {
  const counts = new Map(); const d = png.data; const n = png.width * png.height;
  for (let i = 0; i < d.length; i += 4) {
    const k = ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let max = 0; for (const c of counts.values()) if (c > max) max = c;
  return { uniqueColors: counts.size, dominantFrac: max / n };
}

async function loadContract() {
  const p = join(CONTRACTS, `${id}.mjs`);
  if (!(await exists(p))) return null;
  return (await import(pathToFileURL(p).href)).default;
}

function emit(v) {
  if (jsonOnly) { console.log(JSON.stringify(v)); process.exit(v.pass ? 0 : 1); }
  console.log(`\nparity-gate "${v.surface}":`);
  console.log(`  ref exists     ${v.refExists}${v.refExists ? "" : "  ← HARD FAIL (no v1 ref — capture it first)"}`);
  if (v.capture) {
    const c = v.capture;
    console.log(`  capture        ${c.valid ? "valid ✓" : "INVALID ✗ — " + c.reason}`);
    if (c.consoleErrors?.length) console.log(`    console errs ${c.consoleErrors.length}: ${c.consoleErrors.slice(0, 3).join(" | ")}`);
    if (c.dominantFrac != null) console.log(`    non-blank    dominantColor=${(c.dominantFrac * 100).toFixed(1)}%  uniqueColors=${c.uniqueColors}`);
  }
  if (v.refExists && v.diffPct != null) {
    console.log(`  pixel diff     ${v.diffPct.toFixed(2)}%  (threshold ${THRESHOLD}%)  changed=${v.changedPixels}`);
    console.log(`  v1 dims        ${v.sizeV1}`);
    console.log(`  v2 intrinsic   ${v.intrinsicV2}  ${v.intrinsicMatch ? "✓ matches v1" : "← ≠ v1 (size divergence)"}`);
    console.log(`  diff image     ${v.diffPng}`);
  }
  if (v.elements) {
    console.log(`  element-rect   ${v.elements.filter(e => e.pass).length}/${v.elements.length} pass`);
    for (const e of v.elements.filter(e => !e.pass)) console.log(`    ✗ ${e.name}: ${e.detail}`);
  }
  if (v.features) {
    console.log(`  features       ${v.features.filter(f => f.pass).length}/${v.features.length} pass`);
    for (const f of v.features.filter(f => !f.pass)) console.log(`    ✗ ${f.name}: ${f.detail}`);
  }
  if (!v.contractFound) console.log(`  contract       NONE (pixel-only — G3/G6 not verified; not full parity)`);
  console.log(`  VERDICT        ${v.pass ? "PASS ✓" : "FAIL ✗"}\n`);
  process.exit(v.pass ? 0 : 1);
}

const refPath = join(REF, `${id}.png`);
if (!(await exists(refPath))) emit({ surface: id, refExists: false, pass: false, note: "no v1 ref at " + refPath });

const v1png = PNG.sync.read(await readFile(refPath));
const v1dims = { w: v1png.width, h: v1png.height };
const contract = await loadContract();

await mkdir(OUT, { recursive: true });
const port = portArg ?? (await freePort());
const base = `http://localhost:${port}`;
const server = portArg ? null : spawn("python3", ["dev-server.py", String(port)], { cwd: REPO, stdio: "ignore" });
let verdict = { surface: id, refExists: true, contractFound: !!contract, pass: false };
let browser;
try {
  await waitForServer(base);
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const consoleErrors = [];
  page.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  // double-navigate so the SW controls the page (raw .tsx → transpiled on the 2nd load)
  const url = `${base}/index.html?user=test&mocknet=1${mockTimeArg ? `&mockTime=${encodeURIComponent(mockTimeArg)}` : ""}`;
  await page.goto(url, { waitUntil: "networkidle" }); await page.waitForTimeout(1000);
  await page.goto(url, { waitUntil: "networkidle" }); await page.waitForTimeout(700);

  // Launch + force matched dims, and report whether real CONTENT rendered (not just a frame).
  const cap = await page.evaluate(async ({ id, dims }) => {
    await globalThis.__pcBoot.launchApp(id);
    for (let i = 0; i < 10; i++) await new Promise(r => requestAnimationFrame(r));
    await new Promise(r => setTimeout(r, 600));
    const root = globalThis.__pcBoot.winRoot("[data-wm-key]");
    const frame = root?.querySelector("[data-wm-key]");
    if (!frame) return { ok: false, reason: "no window rendered (launchApp produced no [data-wm-key])" };
    // content-rendered: the window has painted descendants beyond an empty frame
    const painted = [...frame.querySelectorAll("*")].filter((el) => {
      const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1;
    }).length;
    frame.style.left = "20px"; frame.style.top = "20px";
    const ib = frame.getBoundingClientRect();
    const intrinsic = { w: Math.round(ib.width), h: Math.round(ib.height) };
    frame.style.width = `${dims.w}px`; frame.style.height = `${dims.h}px`;
    await new Promise(r => setTimeout(r, 150));
    const r = frame.getBoundingClientRect();
    return { ok: true, x: r.x, y: r.y, w: r.width, h: r.height, intrinsic, painted };
  }, { id, dims: v1dims });

  // Hard fail LOUD on a bad launch — never let it slide into a meaningless pixel diff.
  if (!cap.ok) throw new Error(cap.reason);
  if (cap.w <= 0 || cap.h <= 0) throw new Error(`window has zero size (${cap.w}×${cap.h})`);
  if (cap.painted < 3) throw new Error(`window rendered but is EMPTY (only ${cap.painted} painted nodes — likely a launch crash)`);

  const v2Path = join(OUT, `${id}-v2.png`);
  await page.screenshot({ path: v2Path, clip: { x: cap.x, y: cap.y, width: cap.w, height: cap.h } });
  const b = PNG.sync.read(await readFile(v2Path));
  const blank = blankness(b);
  // > 99% one color OR < 4 distinct colors ⇒ the screenshot is blank/background-only.
  const captureBlank = blank.dominantFrac > 0.99 || blank.uniqueColors < 4;
  const captureValid = !captureBlank && consoleErrors.length === 0;
  verdict.capture = {
    valid: captureValid,
    reason: captureBlank ? "screenshot is blank/background-only" : consoleErrors.length ? "console/page errors during launch" : "",
    paintedNodes: cap.painted, consoleErrors, ...blank,
  };
  if (!captureValid) throw new Error("CAPTURE INVALID — " + verdict.capture.reason + " (refusing to emit a pixel verdict on a bad capture)");

  // G3 — element-rect / computed-style assertions
  if (contract?.elements?.length) {
    verdict.elements = await page.evaluate(({ specs }) => {
      const root = globalThis.__pcBoot.winRoot("[data-wm-key]");
      return specs.map((s) => {
        const el = root?.querySelector(s.sel);
        if (!el) return { name: s.name, pass: false, detail: `selector not found: ${s.sel}` };
        const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
        const fails = [];
        for (const [prop, expect] of Object.entries(s.style ?? {})) {
          const got = cs[prop]; if (got !== expect) fails.push(`${prop}=${got}≠${expect}`);
        }
        const tol = s.tolPx ?? 1;
        if (s.rect?.w != null && Math.abs(r.width - s.rect.w) > tol) fails.push(`width=${r.width.toFixed(1)}≠${s.rect.w}`);
        if (s.rect?.h != null && Math.abs(r.height - s.rect.h) > tol) fails.push(`height=${r.height.toFixed(1)}≠${s.rect.h}`);
        return { name: s.name, pass: fails.length === 0, detail: fails.join(", ") };
      });
    }, { specs: contract.elements });
  }

  // G6 — feature assertions (scripted interactions). Each gets the live page; locators
  // pierce open shadow roots, so contract code reaches window content directly.
  if (contract?.features?.length) {
    verdict.features = [];
    for (const f of contract.features) {
      try { const res = await f.run({ page }); verdict.features.push({ name: f.name, pass: !!res.pass, detail: res.detail ?? "" }); }
      catch (e) { verdict.features.push({ name: f.name, pass: false, detail: "threw: " + String(e?.message ?? e) }); }
    }
  }

  await browser.close(); browser = null;

  // G2 — pixel overlay at matched dims
  const a = v1png;
  const W = Math.max(a.width, b.width), H = Math.max(a.height, b.height);
  const pa = padTo(a, W, H), pb = padTo(b, W, H);
  const d = new PNG({ width: W, height: H });
  // tolerance 0.2 (not 0.1): 0.1 over-counts sub-pixel font/border AA on text-heavy
  // windows (real-parity surfaces read ~2%); 0.2 drops faint AA while a real element
  // divergence (shifted/missing element = large color distance) still counts.
  const changed = pixelmatch(pa.data, pb.data, d.data, W, H, { threshold: 0.2, includeAA: false });
  const diffPng = join(OUT, `${id}-diff.png`);
  await writeFile(diffPng, PNG.sync.write(d));
  const diffPct = (changed / (W * H)) * 100;
  const intrinsicMatch = cap.intrinsic.w === v1dims.w && cap.intrinsic.h === v1dims.h;

  const elementsPass = !verdict.elements || verdict.elements.every((e) => e.pass);
  const featuresPass = !verdict.features || verdict.features.every((f) => f.pass);
  Object.assign(verdict, {
    diffPct, changedPixels: changed,
    sizeV1: `${v1dims.w}×${v1dims.h}`, intrinsicV2: `${cap.intrinsic.w}×${cap.intrinsic.h}`,
    intrinsicMatch, diffPng, threshold: THRESHOLD,
    pass: captureValid && intrinsicMatch && diffPct <= THRESHOLD && elementsPass && featuresPass,
  });
} catch (e) {
  verdict.pass = false;
  verdict.error = String(e?.message ?? e);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) server.kill();
}
emit(verdict);
