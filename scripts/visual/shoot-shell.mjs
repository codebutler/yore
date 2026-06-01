// Capture v1 SHELL surfaces (taskbar, desktop, Start menu, a sample dialog, a
// sample context-menu) as parity targets for the v2 desktop-shell rebuild — the
// companion to shoot-windows.mjs (app windows) and the older shoot-chrome.mjs
// (taskbar + Start menu only). This is the full chrome set the shell-parity tool
// diffs against.
//
//   bun shoot-shell.mjs --url http://localhost:8097 --out ./ref-v1-shell
//
// Each surface is captured at a fixed 1280×860 viewport so the v2 side can be
// shot at the SAME region for a true overlay diff. Region-anchored surfaces
// (taskbar, desktop) are captured by a viewport CLIP at a known box; floaters
// (Start menu, dialog, context-menu) are captured by their own element bbox plus
// a sidecar JSON recording that box, so the v2 capture can reproduce a matched
// region. READ-ONLY on v1 — only drives + screenshots a worktree-served build.
//
// Output: <out>/<surface>.png + <out>/shell-regions.json. Used by ref-v1-shell.sh
// against an origin/main worktree.
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const BASE = arg("url", "http://localhost:8097").replace(/\/$/, "");
const OUT = arg("out", "./ref-v1-shell");
const SCREEN_NAME = "test";
const VW = 1280, VH = 860;
// Freeze animations/transitions/caret so the shot is deterministic.
const FREEZE = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}::selection{background:transparent!important;color:inherit!important}`;

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
page.setDefaultTimeout(12000);

const shot = [];
const regions = {}; // surface -> {x,y,width,height} (the clip used, for the v2 side)
const errors = {};

// Screenshot a viewport CLIP (for region-anchored surfaces: taskbar, desktop).
async function shootClip(name, clip) {
  await page.screenshot({ path: `${OUT}/${name}.png`, clip });
  regions[name] = clip;
  shot.push(name);
}
// Screenshot an element handle by its own bbox; record the box for the v2 side.
async function shootEl(name, handle) {
  if (!handle) { errors[name] = "no element"; return; }
  const box = await handle.boundingBox();
  await handle.screenshot({ path: `${OUT}/${name}.png` });
  if (box) regions[name] = { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
  shot.push(name);
}

try {
  // Boot v1: skip the first-run Log On panel (?user=) + the mobile warning;
  // ?mocknet=1 forces the network online so the dial-up modal doesn't auto-open
  // over the desktop (matches the v2 capture's environment).
  await page.addInitScript(() => { try { localStorage.setItem("cb.boot.mobileWarningDismissed", "1"); } catch {} });
  await page.goto(`${BASE}/?user=${encodeURIComponent(SCREEN_NAME)}&mocknet=1`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("cb-taskbar", { timeout: 15000 });
  await page.waitForTimeout(800);
  await page.addStyleTag({ content: FREEZE }).catch(() => {});
  await page.waitForTimeout(200);

  // ── (1) Taskbar — the always-present bottom bar. Clip to its measured box so
  // the v2 side can clip the same region.
  try {
    const bar = await page.$("cb-taskbar");
    const box = bar && (await bar.boundingBox());
    if (box) {
      await shootClip("taskbar", {
        x: 0, y: Math.round(box.y), width: VW, height: Math.round(box.height),
      });
    } else errors.taskbar = "no taskbar box";
  } catch (e) { errors.taskbar = String(e?.message || e).split("\n")[0]; }

  // ── (2) Desktop — the wallpaper + icon region (everything above the taskbar).
  // Captured as the full viewport minus the taskbar height, so v1 (with icons /
  // wallpaper) and v2 (bare body, for now) diff over the same rectangle.
  try {
    const bar = await page.$("cb-taskbar");
    const box = bar && (await bar.boundingBox());
    const barH = box ? Math.round(box.height) : 30;
    await shootClip("desktop", { x: 0, y: 0, width: VW, height: VH - barH });
  } catch (e) { errors.desktop = String(e?.message || e).split("\n")[0]; }

  // ── (3) Start menu — click the Start button, capture the opened menu.
  try {
    await page.click("cb-start-button", { timeout: 4000 });
    await page.waitForSelector("cb-start-menu", { timeout: 4000 });
    await page.waitForTimeout(250);
    await shootEl("startmenu", await page.$("cb-start-menu"));
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(150);
  } catch (e) { errors.startmenu = String(e?.message || e).split("\n")[0]; }

  // ── (4) A sample dialog — a two-button confirm via the v1 dialog system.
  try {
    await page.evaluate(async () => {
      const d = await import("/js/dialog.js");
      // fire-and-forget; we just need it on screen to capture.
      d.confirmDialog("Move this item to the Trash?", { title: "Confirm" });
    });
    await page.waitForSelector("cb-window.cb-dialog", { timeout: 5000 });
    await page.waitForTimeout(300);
    await shootEl("dialog", await page.$("cb-window.cb-dialog"));
    await page.keyboard.press("Escape").catch(() => {});
    await page.evaluate(() => { document.querySelectorAll("cb-window.cb-dialog").forEach((d) => d.remove()); document.querySelectorAll(".cb-dialog-sheet-dim,.cb-modal-host").forEach((e) => e.remove()); }).catch(() => {});
    await page.waitForTimeout(150);
  } catch (e) { errors.dialog = String(e?.message || e).split("\n")[0]; }

  // ── (5) A sample context-menu — opened at a fixed point with mock items.
  try {
    await page.evaluate(async () => {
      const m = await import("/js/context-menu.js");
      m.openContextMenu(420, 320, [
        { label: "Open" },
        { label: "Get Info" },
        { separator: true },
        { label: "Move to Trash" },
      ]);
    });
    await page.waitForSelector(".cb-context-menu", { timeout: 5000 });
    await page.waitForTimeout(250);
    await shootEl("contextmenu", await page.$(".cb-context-menu"));
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(120);
  } catch (e) { errors.contextmenu = String(e?.message || e).split("\n")[0]; }

  await writeFile(`${OUT}/shell-regions.json`, JSON.stringify({ base: BASE, viewport: { width: VW, height: VH }, regions, shot, errors }, null, 2));
  console.log("v1 shell shots:", shot.join(", ") || "(none)");
  if (Object.keys(errors).length) console.warn("v1 shell errors:", JSON.stringify(errors));
} catch (e) {
  console.error("shoot-shell error:", e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
