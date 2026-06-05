// v1↔v2 SHELL parity review page (run: `bun scripts/visual/shell-parity.mjs`).
//
// The chrome-surface twin of parity.mjs (which diffs app WINDOWS). For every
// shell surface — (1) taskbar, (2) desktop, (3) Start menu, (4) a sample dialog,
// (5) a sample context-menu — it captures the v2 surface at the SAME region the
// v1 reference used, places the two side by side, and computes a pixel diff.
// Emits a self-contained HTML page to scripts/visual/shell-parity/ (committed →
// served on the PR preview at /pr-preview/pr-N/… with RELATIVE asset paths).
//
// MATCHED DIMS: region-anchored surfaces (taskbar, desktop) are captured by a
// viewport CLIP at the exact box v1 used (read from ref-v1-shell/shell-regions
// .json). Floaters (Start menu, dialog, context-menu) differ in size between v1
// and v2 (the rewrite isn't pixel-identical), so — like parity.mjs — both shots
// are PADDED onto a common white canvas (max W × max H) before pixelmatch; the
// red highlights then surface BOTH misalignment AND any size mismatch, which is
// the fidelity signal. A large %/size delta is the cue to go fix that surface.
//
// v1 refs come from scripts/visual/ref-v1-shell.sh (origin/main worktree). If a
// ref is missing the row still renders (v2-only) with a "no v1 ref" note.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdir, copyFile, writeFile, readFile, access } from "node:fs/promises";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const REF = join(HERE, "ref-v1-shell");
const OUT = join(HERE, "shell-parity");
const PORT = 8791, BASE = `http://localhost:${PORT}`;
const VW = 1280, VH = 860;

const exists = (p) => access(p).then(() => true).catch(() => false);

async function waitForServer() {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("dev server never came up");
}

// Pad a PNG onto a W×H white canvas (top-left anchored) so two differently-sized
// shots become comparable (same trick parity.mjs uses).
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

function html(rows) {
  const cell = (rel) => (rel ? `<img src="${rel}" loading="lazy">` : `<span class="none">—</span>`);
  const body = rows.map((r) => `
    <tr>
      <td class="name">${r.title}<div class="meta">${r.meta}</div></td>
      <td>${cell(r.v1)}</td>
      <td>${cell(r.v2)}</td>
      <td>${cell(r.diff)}</td>
    </tr>`).join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>pc-ui v1↔v2 shell parity</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 ui-monospace, monospace; margin: 0; padding: 20px; background: #f4f6fb; color: #1a2238; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p.sub { margin: 0 0 20px; color: #5a6478; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #c4ccdd; padding: 10px; vertical-align: top; text-align: left; background: #fff; }
  th { background: #e6ebf5; position: sticky; top: 0; }
  td.name { font-weight: 600; white-space: nowrap; }
  td.name .meta { font-weight: 400; color: #6a7488; font-size: 12px; margin-top: 6px; white-space: normal; max-width: 200px; }
  img { max-width: 460px; display: block; background:
    repeating-conic-gradient(#eee 0% 25%, #fff 0% 50%) 50% / 16px 16px; image-rendering: pixelated; }
  .none { color: #9aa3b5; }
  .warn { color: #c44; }
</style></head><body>
<h1>pc-ui — v1 ↔ v2 shell parity</h1>
<p class="sub">Manual review target: the v2 desktop shell should match v1 exactly. The diff pads both shots to a common canvas and pixel-matches — red = differing pixels (misalignment, missing/extra chrome, size mismatch). Regenerate: <code>bun scripts/visual/shell-parity.mjs</code> (v1 refs via <code>scripts/visual/ref-v1-shell.sh</code>).</p>
<table>
  <tr><th>surface</th><th>v1 (target)</th><th>v2 (current)</th><th>diff</th></tr>
  ${body}
</table>
</body></html>`;
}

// One row per surface. `capture(page)` returns the path to the written v2 PNG (in
// OUT/v2/) or null on failure; it reads the v1 region from `regions[id]` when it
// needs a matched clip.
function buildSurfaces(regions) {
  // Pull the v1-measured region for a region-anchored surface, falling back to a
  // sane default if the ref/JSON is absent (lets the v2 side still render).
  const region = (id, fallback) => regions[id] || fallback;

  return [
    {
      id: "taskbar",
      title: "Taskbar",
      note: "full bottom bar",
      async capture(page) {
        await page.waitForSelector("[data-taskbar]", { timeout: 8000 });
        await page.waitForTimeout(300);
        const box = await page.evaluate(() => {
          const el = document.querySelector("[data-taskbar]");
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { y: Math.round(r.top), height: Math.round(r.height) };
        });
        const clip = box
          ? { x: 0, y: box.y, width: VW, height: box.height }
          : region("taskbar", { x: 0, y: VH - 30, width: VW, height: 30 });
        const out = join(OUT, "v2", "taskbar.png");
        await page.screenshot({ path: out, clip });
        return out;
      },
    },
    {
      id: "desktop",
      title: "Desktop",
      note: "wallpaper + icon region (above the bar)",
      async capture(page) {
        // Match v1's desktop clip (full viewport minus the taskbar). v2 has no
        // wallpaper/desktop-icons yet, so this surfaces that gap as a big diff.
        const barH = await page.evaluate(() => {
          const el = document.querySelector("[data-taskbar]");
          return el ? Math.round(el.getBoundingClientRect().height) : 30;
        });
        const clip = region("desktop", { x: 0, y: 0, width: VW, height: VH - barH });
        const out = join(OUT, "v2", "desktop.png");
        await page.screenshot({ path: out, clip });
        return out;
      },
    },
    {
      id: "startmenu",
      title: "Start menu",
      note: "opened launcher popup",
      async capture(page) {
        // Click the v2 Start button → a body-mounted floater holding a [role=menu].
        await page.evaluate(() => {
          document.querySelector("[data-start-button]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await page.waitForSelector('[data-pcui-float] [role="menu"]', { timeout: 6000 });
        await page.waitForTimeout(250);
        const el = await page.$('[data-pcui-float] [role="menu"]');
        if (!el) return null;
        const out = join(OUT, "v2", "startmenu.png");
        await el.screenshot({ path: out });
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(150);
        return out;
      },
    },
    {
      id: "dialog",
      title: "Dialog",
      note: "modal confirm (dialog-host). NOTE: driven via the dialog-probe app, so the body text differs from v1's sample — the chrome/layout is the parity target.",
      async capture(page) {
        // Drive the v2 dialog through the established e2e seam: launch the
        // dialog-probe (non-shipping) app, click its "Confirm" button. The dialog
        // mounts into a body-level <div> shadow root carrying [data-modal]; the
        // modal scrim is [data-modal-scrim]. __pcBoot.openDialog isn't exposed,
        // and SES blocks import() in evaluate, so the probe is the clean seam.
        await page.evaluate(async () => {
          await globalThis.__pcBoot.launchApp("dialog-probe");
        });
        for (let i = 0; i < 6; i++) await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
        await page.waitForTimeout(200);
        const clicked = await page.evaluate(() => {
          const root = globalThis.__pcBoot.winRoot("[data-window-body]");
          const btn = root && [...root.querySelectorAll('[role="button"]')].find((b) => b.textContent.trim() === "Confirm");
          if (!btn) return false;
          btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          return true;
        });
        if (!clicked) return null;
        // The dialog window lives in a body-level shadow root; find it + its box
        // in page coords (a closed-over shadow element can't be a Playwright
        // handle for .screenshot, so we clip the viewport at its bounding box).
        for (let i = 0; i < 6; i++) await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
        await page.waitForTimeout(300);
        const box = await page.evaluate(() => {
          const sr = [...document.body.children].map((d) => d.shadowRoot).filter(Boolean).find((s) => s.querySelector("[data-modal]"));
          const el = sr && sr.querySelector("[data-modal]");
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
        });
        let out = null;
        if (box && box.width > 0) {
          out = join(OUT, "v2", "dialog.png");
          await page.screenshot({ path: out, clip: box });
        }
        // Tear down: Escape (cancels the dialog), then kill the probe window.
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(120);
        await page.evaluate(() => { try { const host = [...document.body.children].find((d) => d.shadowRoot && d.shadowRoot.querySelector("[data-window-body]")); host?.remove(); } catch {} });
        await page.waitForTimeout(120);
        return out;
      },
    },
    {
      id: "contextmenu",
      title: "Context menu",
      note: "opened at a point with mock items",
      async capture(page) {
        // __pcBoot.openMenuAt is the host-realm menu engine (already exposed; SES
        // blocks import() in evaluate). Same mock items as the v1 sample.
        await page.evaluate(() => {
          globalThis.__shellMenu = globalThis.__pcBoot.openMenuAt({
            x: 420, y: 320,
            items: [
              // v1 parity: the sample items are label-only (no leading glyph) —
              // matches the v1 shoot-shell.mjs sample. menu-host.ts still SUPPORTS
              // an item `icon` (as v1 js/menu.js does), it's just not exercised here.
              { label: "Open" },
              { label: "Get Info" },
              { separator: true },
              { label: "Move to Trash" },
            ],
          });
        });
        await page.waitForSelector('[data-pcui-float] [role="menu"]', { timeout: 6000 });
        await page.waitForTimeout(200);
        const el = await page.$('[data-pcui-float] [role="menu"]');
        if (!el) return null;
        const out = join(OUT, "v2", "contextmenu.png");
        await el.screenshot({ path: out });
        await page.evaluate(() => { try { globalThis.__shellMenu?.close?.(); } catch {} });
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(120);
        return out;
      },
    },
  ];
}

let exitCode = 0;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
try {
  await mkdir(join(OUT, "v1"), { recursive: true });
  await mkdir(join(OUT, "v2"), { recursive: true });
  await mkdir(join(OUT, "diff"), { recursive: true });
  await waitForServer();

  // Load the v1 ref regions (matched-clip boxes) if present.
  let regions = {};
  if (await exists(join(REF, "shell-regions.json"))) {
    try { regions = JSON.parse(await readFile(join(REF, "shell-regions.json"), "utf8")).regions || {}; } catch {}
  }

  const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-gpu"] });
  const page = await browser.newPage({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(12000);
  // Boot v2 — the SW transpiles .ts and reloads once on a cold profile, so we
  // navigate twice (same as parity.mjs / the e2es).
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(800);
  // Freeze animations/transitions for stable shots (document-level; floaters +
  // the taskbar live in the light DOM / body shadows that this still reaches for
  // the bar, and each floater realizes fresh so a one-shot freeze is enough).
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}" }).catch(() => {});
  await page.waitForTimeout(200);

  const rows = [];
  for (const s of buildSurfaces(regions)) {
    let v2path = null;
    try {
      v2path = await s.capture(page);
    } catch (e) {
      console.warn(`${s.id}: v2 capture failed —`, String(e?.message || e).split("\n")[0]);
    }
    const v2rel = v2path ? `v2/${s.id}.png` : null;

    const refPath = join(REF, `${s.id}.png`);
    const hasRef = await exists(refPath);
    let v1rel = null, diffrel = null;
    let meta = s.note ? `<span>${s.note}</span>` : "";
    if (hasRef) {
      await copyFile(refPath, join(OUT, "v1", `${s.id}.png`));
      v1rel = `v1/${s.id}.png`;
      if (v2rel) {
        const d = await makeDiff(refPath, v2path, join(OUT, "diff", `${s.id}.png`));
        diffrel = `diff/${s.id}.png`;
        meta = `${d.pct.toFixed(1)}% differ<br>v1 ${d.sizeV1} · v2 ${d.sizeV2}` +
          (d.sizeMismatch ? `<br><span class="warn">size mismatch</span>` : "") +
          (s.note ? `<br><span style="color:#6a7488">${s.note}</span>` : "");
      }
    } else {
      meta = `<span class="warn">no v1 ref</span> (run ref-v1-shell.sh)` + (s.note ? `<br><span style="color:#6a7488">${s.note}</span>` : "");
    }
    if (!v2rel) meta += `<br><span class="warn">v2 capture failed</span>`;
    rows.push({ title: s.title, meta, v1: v1rel, v2: v2rel, diff: diffrel });
    console.log(`${s.id}: v1=${!!v1rel} v2=${!!v2rel} diff=${!!diffrel}`);
  }

  await writeFile(join(OUT, "index.html"), html(rows));
  console.log(`\nshell parity page → ${join(OUT, "index.html")}`);
  await browser.close();
} catch (e) { console.error("err:", e); exitCode = 1; } finally { server.kill(); }
process.exit(exitCode);
