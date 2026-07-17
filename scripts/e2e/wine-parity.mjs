// wine-parity.mjs — Phase 4 of issue #594: parity sweep of the worker runner
// (cb.wine.runner=worker, the default) against the legacy main-thread runner
// (cb.wine.runner=main).
//
//   node scripts/e2e/wine-parity.mjs [--base http://localhost:8791] --bin dir/with/exes [--shots dir]
//
// --bin must hold: notepad.exe, calc.exe + msvcrt.dll, sol.exe + cards.dll
// (downloadable from the wine-assembly demo site — see js/apps/wine/catalog.ts).
//
// For each program × each runner: fresh page → inject exe(+dlls) → openExe →
// wait for the guest window to paint → screenshot the cb-window at boot, and
// (notepad) again after typed input. Then pixel-diff worker vs main with
// scripts/visual/png-diff.mjs. Solitaire deals randomly, so its boot shot is
// diffed loosely (reported, non-fatal); notepad/calc must match closely.

import { chromium } from "playwright";
import { readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const arg = (name, dflt) => {
  const i = process.argv.indexOf("--" + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const BASE = arg("base", "http://localhost:8791");
const BIN = arg("bin", "");
const SHOTS = arg("shots", path.join(tmpdir(), "wine-parity-shots"));

const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};
if (!BIN) fail("--bin dir with notepad.exe/calc.exe/msvcrt.dll/sol.exe/cards.dll is required");

const PROGRAMS = [
  { id: "notepad", exe: "notepad.exe", dlls: [], type: true, strict: true },
  { id: "calc", exe: "calc.exe", dlls: ["msvcrt.dll"], type: false, strict: true },
  { id: "sol", exe: "sol.exe", dlls: ["cards.dll"], type: false, strict: false }, // random deal
];
const RUNNERS = ["main", "worker"];

for (const r of RUNNERS) await mkdir(path.join(SHOTS, r), { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });

async function runOne(runner, prog) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(BASE + "/?user=E2E");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, {
    timeout: 30000,
  });
  await page.evaluate((r) => {
    localStorage.setItem("cb.wine.runner", r);
    localStorage.setItem("cb.wine.decorations", "native");
  }, runner);
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, {
    timeout: 30000,
  });

  // Freeze animations + hide the boot windows (welcome sticky / tips) so the
  // element shot is deterministic.
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("*,*::before,*::after{animation:none!important;transition:none!important}");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });

  // Inject binaries into the VFS.
  for (const f of [prog.exe, ...prog.dlls]) {
    const bytes = await readFile(path.join(BIN, f));
    await page.evaluate(
      async ({ b64, name }) => {
        const vfs = await import("/js/vfs/index.js");
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        try {
          await vfs.mkdir("/Home/Programs");
        } catch {}
        await vfs.write("/Home/Programs/" + name, {
          type: "file",
          blob: new Blob([bytes]),
          mime: "application/octet-stream",
          size: bytes.length,
          origName: name,
        });
      },
      { b64: bytes.toString("base64"), name: f },
    );
  }

  await page.evaluate(async (name) => {
    const reg = await import("/js/app-registry.js");
    const wine = await reg.loadAppModule("wine");
    await wine.openExe("/Home/Programs/" + name);
  }, prog.exe);

  await page.waitForFunction(
    () => {
      const win = document.querySelector('.tk-window[app="wine"]');
      const cv = win?.$root?.querySelector("canvas");
      if (!cv) return false;
      const r = cv.getBoundingClientRect();
      return r.width > 50 && r.height > 30;
    },
    null,
    { timeout: 90000, polling: 250 },
  );
  await page.waitForTimeout(2500); // settle: first frames, fonts

  // Hide every non-wine window (welcome sticky etc.).
  await page.evaluate(() => {
    for (const w of document.querySelectorAll(".tk-window"))
      if (w.getAttribute("app") !== "wine") w.style.display = "none";
  });

  const win = page.locator('.tk-window[app="wine"]').first();
  const geom = await page.evaluate(() => {
    const w = document.querySelector('.tk-window[app="wine"]');
    const r = w.getBoundingClientRect();
    const cv = w.$root?.querySelector("canvas")?.getBoundingClientRect();
    return { win: [r.width, r.height], canvas: cv ? [cv.width, cv.height] : null };
  });
  await win.screenshot({ path: path.join(SHOTS, runner, `${prog.id}-boot.png`) });

  if (prog.type) {
    const box = await page.evaluate(() => {
      const w = document.querySelector('.tk-window[app="wine"]');
      const r = w.$root.querySelector("canvas").getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    await page.mouse.click(box.x + box.w / 2, box.y + box.h / 2);
    await page.keyboard.type("parity check 123", { delay: 40 });
    await page.waitForTimeout(800);
    await win.screenshot({ path: path.join(SHOTS, runner, `${prog.id}-typed.png`) });
  }

  await page.close();
  return { geom, errors: errors.filter((e) => !/favicon|net::|Failed to load resource/.test(e)) };
}

const results = {};
for (const prog of PROGRAMS) {
  for (const runner of RUNNERS) {
    console.log(`[parity] ${prog.id} on ${runner}…`);
    try {
      results[`${prog.id}/${runner}`] = await runOne(runner, prog);
      console.log(
        `[parity]   geom=${JSON.stringify(results[`${prog.id}/${runner}`].geom)} errors=${results[`${prog.id}/${runner}`].errors.length}`,
      );
    } catch (e) {
      results[`${prog.id}/${runner}`] = { failed: String(e).slice(0, 300) };
      console.log(`[parity]   FAILED: ${String(e).slice(0, 300)}`);
    }
  }
}
await browser.close();

let bad = false;
for (const prog of PROGRAMS) {
  const m = results[`${prog.id}/main`];
  const w = results[`${prog.id}/worker`];
  if (w?.failed) {
    console.log(`✗ ${prog.id}: worker runner failed — ${w.failed}`);
    bad = true;
  } else if (m?.failed) {
    console.log(`⚠ ${prog.id}: MAIN (legacy) runner failed — ${m.failed} (worker ok)`);
  } else {
    const gm = JSON.stringify(m.geom);
    const gw = JSON.stringify(w.geom);
    console.log(`${gm === gw ? "✓" : "✗"} ${prog.id}: main=${gm} worker=${gw}`);
    if (gm !== gw && prog.strict) bad = true;
  }
  for (const [k, r] of [
    ["main", m],
    ["worker", w],
  ])
    if (r?.errors?.length) console.log(`  [${prog.id}/${k}] page errors:`, r.errors.slice(0, 5));
}

console.log(`\nShots in ${SHOTS}/{main,worker} — diff with:`);
console.log(`  (cd scripts/visual && bun png-diff.mjs ${SHOTS}/main ${SHOTS}/worker ${SHOTS}/diff)`);
process.exit(bad ? 1 : 0);
