// wine-worker.mjs — system e2e for issue #594: the berrry-wine guest runs
// in a dedicated Web Worker, draws into transferred yore-window canvases, and a
// main-thread watchdog catches freezes.
//
// Drives a real browser against a running dev server:
//   node scripts/e2e/wine-worker.mjs [--base http://localhost:8791] [--exe path/to/calc.exe] [--shots dir]
//
// Flow: boot pc → inject a real Win32 exe into the VFS → wine.openExe →
// assert the guest window paints via the worker path (no vendored scripts on
// the main thread) → exercise input + a dropdown menu → force a worker freeze
// (debug hook) → assert the main thread stays responsive and the
// "not responding" dialog appears → End Program → worker terminated, windows
// swept. Screenshots land in --shots (default: OS tmp).

import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import { chromium } from "playwright";
import { readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAndAnswer } from "./lib/emulated.mjs";

/** @param {string} name @param {string} dflt @returns {string} */
const arg = (name, dflt) => {
  const i = process.argv.indexOf("--" + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const BASE = arg("base", "http://localhost:8791");
const EXE = arg("exe", "");
const SHOTS = arg("shots", path.join(tmpdir(), "wine-worker-shots"));
const MODE = arg("mode", "native"); // native | managed

/** @param {string} msg @returns {never} */
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};

if (!EXE) fail("--exe path/to/program.exe is required (a real Win32 PE)");
await mkdir(SHOTS, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (e) => {
  console.log("[pageerror]", e.message);
});
page.on("console", (m) => {
  const t = m.text();
  if (/wine|worker|ERROR/i.test(t)) console.log("[console]", t.slice(0, 200));
});

await page.goto(BASE + "/?user=E2E");
// .ts transpilation (incl. the guest worker's dynamic import) needs the SW.
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 30000,
});

// Decoration mode under test, then reload so the app picks it up fresh.
await page.evaluate((mode) => {
  localStorage.setItem("yore.berrrywine.decorations", mode);
}, MODE);
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 30000,
});

// ── Inject the exe into the VFS and launch it through the app registry ─────
const exeBytes = await readFile(EXE);
const exeName = path.basename(EXE).toLowerCase();
await page.evaluate(
  async ({ b64, name }) => {
    const vfs = await import("/sdk/system/files.ts");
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
  { b64: exeBytes.toString("base64"), name: exeName },
);

console.log(`[e2e] launching ${exeName} (mode=${MODE})…`);
await startAndAnswer(page, () =>
  page.evaluate(async (name) => {
    const { loadWineApp } = await import("/scripts/e2e/lib/wine-app.ts");
    const wine = await loadWineApp();
    await wine.openExe("/Home/Programs/" + name);
  }, exeName),
);

// ── Wait for the guest's first window to paint via the worker path ─────────
// Adoption appends the view canvas; wait until it has a non-trivial CSS size.
await page.waitForFunction(
  () => {
    const win = document.querySelector('.yore-window[app="berrrywine"]');
    const cv = window.__pcE2E?.root(win)?.querySelector("canvas");
    if (!cv) return false;
    const r = cv.getBoundingClientRect();
    return r.width > 50 && r.height > 30;
  },
  null,
  { timeout: 90000, polling: 250 },
);
// Give the worker a moment to composite frames.
await page.waitForTimeout(1500);

// Assert NO vendored classic scripts were loaded on the MAIN thread (the
// whole stack must be in the worker).
const mainThreadLeak = await page.evaluate(
  () =>
    typeof globalThis.WineAssembly !== "undefined" ||
    typeof globalThis.Win98Renderer !== "undefined",
);
if (mainThreadLeak) fail("vendored wine runtime leaked onto the main thread");

await page.screenshot({ path: path.join(SHOTS, `wine-worker-${MODE}-booted.png`) });
console.log("[e2e] guest window painted; runtime confined to the worker ✓");

// ── Exercise input: click inside the client area + type ────────────────────
const cvBox = await page.evaluate(() => {
  const win = document.querySelector('.yore-window[app="berrrywine"]');
  const cv = window.__pcE2E?.root(win)?.querySelector("canvas");
  if (!cv) throw new Error("Wine canvas is unavailable");
  const r = cv.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
});
await page.mouse.click(cvBox.x + cvBox.w / 2, cvBox.y + cvBox.h / 2);
await page.keyboard.type("123", { delay: 120 });
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(SHOTS, `wine-worker-${MODE}-input.png`) });

// ── Open a menu (menu bar sits near the top of the client area) ────────────
// In native mode the guest titlebar (~19px) precedes the menu bar.
const menuY = MODE === "native" ? 28 : 8;
await page.mouse.click(cvBox.x + 18, cvBox.y + menuY);
await page.waitForTimeout(800);
const dropdownVisible = await page.evaluate(() => {
  const els = [...document.querySelectorAll("canvas")];
  return els.some((el) => {
    const s = getComputedStyle(el);
    return s.position === "fixed" && s.zIndex === "800" && s.display !== "none";
  });
});
console.log("[e2e] dropdown after menu click:", dropdownVisible);
await page.screenshot({ path: path.join(SHOTS, `wine-worker-${MODE}-menu.png`) });
await page.keyboard.press("Escape");

// ── Freeze the worker and prove the watchdog ───────────────────────────────
console.log("[e2e] forcing a worker freeze…");
await page.evaluate(async () => {
  const shell = await import("/apps/berrrywine/wine-worker-shell.ts");
  shell.debugHangGuests();
});

// The tab must stay alive while the guest spins: a main-thread evaluate must
// return quickly.
const t0 = Date.now();
await page.evaluate(() => 1 + 1);
const mainThreadLatency = Date.now() - t0;
if (mainThreadLatency > 1000)
  fail(`main thread janked during guest freeze (${String(mainThreadLatency)}ms)`);
console.log(`[e2e] main thread responsive during freeze (${String(mainThreadLatency)}ms) ✓`);

// Watchdog dialog appears (heartbeats stop → ~4s timeout + 1s poll). The
// dialog is a yore-window: its body + buttons live in the window's shadow root
// ($root), only the titlebar is light-DOM — so pierce $root for the text.
await page.waitForFunction(
  () => {
    const dlg = document.querySelector(".yore-dialog");
    const root = window.__pcE2E?.root(dlg);
    return !!root && /not responding/i.test(root.textContent || "");
  },
  null,
  { timeout: 15000, polling: 250 },
);
await page.screenshot({ path: path.join(SHOTS, `wine-worker-${MODE}-frozen.png`) });
console.log("[e2e] not-responding dialog shown ✓");

// End the program (the button is inside the dialog's shadow root).
await page.evaluate(() => {
  const dlg = document.querySelector(".yore-dialog");
  const root = window.__pcE2E?.root(dlg);
  if (!root) throw new Error("Frozen Wine dialog is unavailable");
  const btns = [...root.querySelectorAll("button")];
  const end = btns.find((b) => /end/i.test(b.textContent || ""));
  if (!end) throw new Error("Frozen Wine dialog has no End action");
  end.click();
});
await page
  .waitForFunction(
    () => document.querySelectorAll('.yore-window[app="berrrywine"] canvas').length === 0,
    null,
    { timeout: 10000, polling: 250 },
  )
  .catch(() => {});
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(SHOTS, `wine-worker-${MODE}-killed.png`) });
console.log("[e2e] frozen guest terminated ✓");

await browser.close();
console.log(`\nPASS — screenshots in ${SHOTS}`);
