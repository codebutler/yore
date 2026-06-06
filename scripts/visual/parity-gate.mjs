// parity-gate — the runnable, deterministic v1↔v2 PIXEL gate (MASTER-PLAN.md §2,
// gates G1+G2). Emits a machine verdict, NOT a manual-review page (that gap — a
// review page nobody read + no verdict — is how 16 apps shipped "✅ parity" while
// visibly wrong). The parity-remediation workflow's GATE step runs this per surface.
//
//   bun scripts/visual/parity-gate.mjs <surface-id> [--json]
//
// G1 — v1 ref EXISTS: reads scripts/visual/ref-v1/<id>.png (capture first with
//      shoot-windows against the v1 worktree, or ref-v1.sh). MISSING ref = HARD FAIL
//      (refExists:false, pass:false) — you may NOT claim a green compare against nothing.
// G2 — pixel overlay at MATCHED dims: launches v2 <id> on a private server, forces the
//      window to the v1 ref's exact W×H, screenshots, pads both to a common canvas, and
//      pixelmatches. Reports diffPct + changedPixels + the intrinsic-size check + a diff PNG.
//
// pass = refExists && intrinsicMatch && diffPct <= threshold (PARITY_MAX_DIFF, default 1.0).
// Exit 0 on pass, 1 otherwise — so a caller (workflow / CI) gates on it mechanically.
// G3 (element measurement), G4 (icons), G6 (interaction) stay with the audit/adversarial
// agents; this is the visual core I most failed to actually run.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { writeFile, readFile, access, mkdir } from "node:fs/promises";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const REF = join(HERE, "ref-v1");
const OUT = join(HERE, "gate");
const PORT = 8790, BASE = `http://localhost:${PORT}`;
const THRESHOLD = Number(process.env.PARITY_MAX_DIFF ?? "1.0");

const id = process.argv[2];
const jsonOnly = process.argv.includes("--json");
if (!id) { console.error("usage: parity-gate.mjs <surface-id> [--json]"); process.exit(2); }

const exists = (p) => access(p).then(() => true).catch(() => false);
function padTo(src, W, H) {
  const out = new PNG({ width: W, height: H });
  out.data.fill(255);
  PNG.bitblt(src, out, 0, 0, src.width, src.height, 0, 0);
  return out;
}

async function waitForServer() {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error("v2 dev server never came up on " + PORT);
}

function emit(v) {
  if (jsonOnly) console.log(JSON.stringify(v));
  else {
    console.log(`\nparity-gate "${v.surface}":`);
    console.log(`  refExists      ${v.refExists}${v.refExists ? "" : "  ← HARD FAIL (no v1 ref — capture it first)"}`);
    if (v.refExists) {
      console.log(`  diffPct        ${v.diffPct?.toFixed(2)}%  (threshold ${THRESHOLD}%)  changed=${v.changedPixels}`);
      console.log(`  v1 dims        ${v.sizeV1}`);
      console.log(`  v2 intrinsic   ${v.intrinsicV2}  ${v.intrinsicMatch ? "✓ matches v1" : "← ≠ v1 (size divergence)"}`);
      console.log(`  diff image     ${v.diffPng}`);
    }
    console.log(`  VERDICT        ${v.pass ? "PASS ✓" : "FAIL ✗"}\n`);
  }
  process.exit(v.pass ? 0 : 1);
}

const refPath = join(REF, `${id}.png`);
if (!(await exists(refPath))) {
  emit({ surface: id, refExists: false, pass: false, note: "no v1 ref at " + refPath });
}

const v1png = PNG.sync.read(await readFile(refPath));
const v1dims = { w: v1png.width, h: v1png.height };

await mkdir(OUT, { recursive: true });
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
let verdict = { surface: id, refExists: true, pass: false };
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  // double-navigate so the SW controls the page (raw .tsx → transpiled on the 2nd load)
  await page.goto(`${BASE}/index.html?user=test&mocknet=1`, { waitUntil: "networkidle" }); await page.waitForTimeout(1000);
  await page.goto(`${BASE}/index.html?user=test&mocknet=1`, { waitUntil: "networkidle" }); await page.waitForTimeout(700);

  const cap = await page.evaluate(async ({ id, dims }) => {
    await globalThis.__pcBoot.launchApp(id);
    for (let i = 0; i < 10; i++) await new Promise(r => requestAnimationFrame(r));
    await new Promise(r => setTimeout(r, 600));
    const frame = globalThis.__pcBoot.winRoot("[data-wm-key]")?.querySelector("[data-wm-key]");
    if (!frame) return null;
    frame.style.left = "20px"; frame.style.top = "20px";
    const ib = frame.getBoundingClientRect();
    const intrinsic = { w: Math.round(ib.width), h: Math.round(ib.height) };
    frame.style.width = `${dims.w}px`; frame.style.height = `${dims.h}px`;
    await new Promise(r => setTimeout(r, 150));
    const r = frame.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, intrinsic };
  }, { id, dims: v1dims });

  if (!cap || cap.w <= 0) throw new Error(`v2 "${id}" capture failed (no window)`);
  const v2Path = join(OUT, `${id}-v2.png`);
  await page.screenshot({ path: v2Path, clip: { x: cap.x, y: cap.y, width: cap.w, height: cap.h } });
  await browser.close();

  const a = v1png, b = PNG.sync.read(await readFile(v2Path));
  const W = Math.max(a.width, b.width), H = Math.max(a.height, b.height);
  const pa = padTo(a, W, H), pb = padTo(b, W, H);
  const d = new PNG({ width: W, height: H });
  // per-pixel color-distance tolerance 0.2 (not 0.1): 0.1 over-counts sub-pixel font/
  // border antialiasing on text-heavy windows (tasks/viewer read ~2% at TRUE parity),
  // so a flat threshold could never pass them. 0.2 drops faint AA while a real element
  // divergence (different/shifted/missing element = large color distance) still counts —
  // verified the known-broken surfaces (clock/stickies/calendar) still fail clearly.
  const changed = pixelmatch(pa.data, pb.data, d.data, W, H, { threshold: 0.2, includeAA: false });
  const diffPng = join(OUT, `${id}-diff.png`);
  await writeFile(diffPng, PNG.sync.write(d));
  const diffPct = (changed / (W * H)) * 100;
  const intrinsicMatch = cap.intrinsic.w === v1dims.w && cap.intrinsic.h === v1dims.h;
  verdict = {
    surface: id, refExists: true, diffPct, changedPixels: changed,
    sizeV1: `${v1dims.w}×${v1dims.h}`, intrinsicV2: `${cap.intrinsic.w}×${cap.intrinsic.h}`,
    intrinsicMatch, diffPng, threshold: THRESHOLD,
    pass: intrinsicMatch && diffPct <= THRESHOLD,
  };
} catch (e) {
  verdict = { surface: id, refExists: true, pass: false, error: String(e?.message ?? e) };
} finally {
  server.kill();
}
emit(verdict);
