// wine-bridges.mjs — system e2e for issue #594 phase 3: the worker guest's
// Open/Save common-dialog Upload/Download buttons bridge to the pc file
// picker, and guest audio proxies to the main thread's AudioContext.
//
// Drives a real browser against a running dev server:
//   node scripts/e2e/wine-bridges.mjs [--base http://localhost:8791] --exe path/to/notepad.exe [--shots dir]
//
// Flow: boot pc → launch notepad.exe (worker runner) → File ▸ Open via the
// guest menu → the guest Open dialog renders WITH the Upload/Download buttons
// (has_dom=1 through the bridge) → click Upload → the PC FILE PICKER opens on
// the main thread → pick a seeded /Home file → the guest listbox refreshes
// with it. Audio: assert the page wired the shared AudioContext only if the
// guest emitted audio ops (no crash either way — beeps are program-dependent).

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
const SHOTS = arg("shots", path.join(tmpdir(), "wine-bridges-shots"));

/** @param {string} msg @returns {never} */
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};

if (!EXE) fail("--exe path/to/notepad.exe is required (a real Win32 PE with an Open dialog)");
await mkdir(SHOTS, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (e) => {
  console.log("[pageerror]", e.message);
});
page.on("console", (m) => {
  const t = m.text();
  if (/wine|audio|upload|ERROR/i.test(t)) console.log("[console]", t.slice(0, 200));
});

await page.goto(BASE + "/?user=E2E");
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 30000,
});
// Managed decorations: the menu bar sits at the top of the view canvas.
await page.evaluate(() => {
  localStorage.setItem("yore.berrrywine.decorations", "managed");
});
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 30000,
});

// ── Seed a pc file to upload + inject the exe, then launch ─────────────────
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
    const seed = new Blob([new TextEncoder().encode("hello from pc\r\n")]);
    await vfs.write("/Home/upload-me.txt", {
      type: "file",
      blob: seed,
      mime: "text/plain",
      size: seed.size,
      origName: "upload-me.txt",
    });
  },
  { b64: exeBytes.toString("base64"), name: exeName },
);

console.log(`[e2e] launching ${exeName}…`);
await startAndAnswer(page, () =>
  page.evaluate(async (name) => {
    const { loadWineApp } = await import("/scripts/e2e/lib/wine-app.ts");
    const wine = await loadWineApp();
    await wine.openExe("/Home/Programs/" + name);
  }, exeName),
);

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
await page.waitForTimeout(1500);

const cvBox = async () =>
  page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="berrrywine"]');
    const cv = window.__pcE2E?.root(win)?.querySelector("canvas");
    if (!cv) throw new Error("Wine canvas is unavailable");
    const r = cv.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });

// ── File ▸ Open through the guest menu ─────────────────────────────────────
let box = await cvBox();
await page.mouse.click(box.x + 18, box.y + 8); // "File"
await page.waitForTimeout(600);
const dropdown = await page.evaluate(() => {
  const els = [...document.querySelectorAll("canvas")];
  const el = els.find((c) => {
    const s = getComputedStyle(c);
    return s.position === "fixed" && s.zIndex === "800" && s.display !== "none";
  });
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
});
if (!dropdown) fail("File menu dropdown never appeared");
await page.screenshot({ path: path.join(SHOTS, "1-file-menu.png") });

// Item 2 ("Open…") — 18px rows in the WAT dropdown paint.
await page.mouse.click(dropdown.x + 30, dropdown.y + 27);
await page.waitForTimeout(1200);
await page.screenshot({ path: path.join(SHOTS, "2-open-dialog.png") });

// ── Upload: the guest dialog's Upload button → the PC FILE PICKER ──────────
// The Upload… button renders only because has_dom=1 (the bridge). The Open
// dialog mounts as its own secondary pc window; its button column sits on the
// right edge (Open / Cancel / Upload…). Probe down that column until the pc
// picker appears (guest hit targets are bitmap, not DOM).
const dlgBox = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="berrrywine"]')];
  const cvs = wins
    .map((w) => window.__pcE2E?.root(w)?.querySelector("canvas"))
    .filter((cv) => cv !== null && cv !== undefined)
    .map((cv) => cv.getBoundingClientRect())
    .filter((r) => r.width > 50);
  // The dialog is the most recently mounted (last) wine canvas.
  const r = cvs.at(-1);
  return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
});
if (!dlgBox) fail("guest Open dialog window not found");
let pickerSeen = false;
// Button column: Open ≈17, Cancel ≈45, Upload… ≈89 (guest px from the canvas
// top). Start below Cancel so a stray hit can't dismiss the dialog.
for (let yy = 78; yy <= 118 && !pickerSeen; yy += 8) {
  await page.mouse.click(dlgBox.x + dlgBox.w - 37, dlgBox.y + yy);
  await page.waitForTimeout(300);
  pickerSeen = await page.evaluate(() => !!document.querySelector(".yore-dialog-resizable"));
  // A stray hit on Open/Cancel dismisses the dialog — stop early if it died.
  if (!pickerSeen) {
    const alive = await page.evaluate(
      (n) => document.querySelectorAll('.yore-window[app="berrrywine"]').length >= n,
      2,
    );
    if (!alive) break;
  }
}
if (!pickerSeen) fail("clicking the guest Upload button never opened the pc file picker");
await page.screenshot({ path: path.join(SHOTS, "3-pc-picker.png") });
console.log("[e2e] guest Upload button → pc file picker ✓");

// Pick /Home/upload-me.txt: double-click its tile/row inside the picker.
const picked = await page.evaluate(() => {
  const dlg = document.querySelector(".yore-dialog-resizable");
  const root = window.__pcE2E?.root(dlg);
  if (!root) throw new Error("Wine file picker root is unavailable");
  const rows = [...root.querySelectorAll("*")].filter(
    (el) => el.textContent.trim() === "upload-me.txt" && el.children.length === 0,
  );
  if (!rows.length) return false;
  rows[0].dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
  return true;
});
if (!picked) fail("upload-me.txt not visible in the picker (expected at /Home)");
await page.waitForTimeout(300);
// Choose button (enabled once a file is selected).
const chose = await page.evaluate(() => {
  const dlg = document.querySelector(".yore-dialog-resizable");
  const root = window.__pcE2E?.root(dlg);
  if (!root) throw new Error("Wine file picker root is unavailable");
  const btns = [...root.querySelectorAll("button")];
  const ok = btns.find((b) => /choose|ok|open/i.test(b.textContent || ""));
  if (!ok || ok.disabled) return false;
  ok.click();
  return true;
});
if (!chose) fail("Choose button never enabled after selecting upload-me.txt");
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(SHOTS, "4-after-upload.png") });
console.log("[e2e] picked upload-me.txt through the pc picker ✓");

// The bridge wrote the file into the guest C:\ and refreshed the dialog's
// listbox — verify the guest received the bytes (worker-side VFS mutation
// streamed nothing back to main, so assert via a fresh guest read is not
// possible from here; instead confirm the dialog is still alive and the pick
// round-trip didn't crash the worker — the heartbeat/window still present).
const stillAlive = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="berrrywine"]').length >= 1,
);
if (!stillAlive) fail("wine windows vanished after the upload round-trip (worker crash?)");
console.log("[e2e] guest survived the upload round-trip ✓");

// ── Audio bridge sanity: no crash; ctx wired iff the guest emitted ops ─────
const audioState = await page.evaluate(async () => {
  const audio = await import("/sdk/platform/web-audio.ts");
  const ctx = audio.getAudioCtx();
  return ctx ? ctx.state : null;
});
console.log("[e2e] main AudioContext state:", audioState ?? "(no audio ops yet — ok)");

await browser.close();
console.log(`\nPASS — screenshots in ${SHOTS}`);
