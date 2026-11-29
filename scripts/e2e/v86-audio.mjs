import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// v86-audio.mjs — end-to-end proof of the v86 audio bus mirror (#727): the
// worker's SB16/PC-speaker bus events reach the main-thread v86-audio-bridge.
//
// Boots FreeDOS (the 720 KB v86 classic image, cached same-origin — CI's
// cache step pins it; i.copy.sh works for curl but not sandboxed Chromium)
// with `yore.machines.audioDebug` on, rings the BIOS bell from the DOS prompt
// (Ctrl+G through `echo`), and asserts the bridge logged the PIT square-wave
// turning ON — i.e. port-61h gate + PIT counter-2 events crossed the
// worker→main mirror and programmed the oscillator. Headless Chromium renders
// audio silently; the debug channel (the project's instrumentation rule) is
// the assertion surface.
//
// Usage: node scripts/e2e/v86-audio.mjs [port]
// (expects dev-server.py already running on the port; default 8935)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";
import { existsSync } from "fs";

const PORT = process.argv[2] || "8935";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

/** @param {string} msg */
function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const localImage = existsSync(new URL("./.cache/freedos722.img", import.meta.url))
  ? `${BASE}/scripts/e2e/.cache/freedos722.img`
  : null;
if (!localImage) fail("scripts/e2e/.cache/freedos722.img missing (curl it from i.copy.sh first)");

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
// Boot windows (Tips / welcome sticky) composite above app windows and eat
// clicks; sweep them continuously instead of once (see lib/quiet-desktop.mjs).
await suppressBootWindows(page);

// The bridge's [machines-audio] lines are the assertion channel.
/** @type {string[]} */
const audioLog = [];
await page.addInitScript(installBrowserInspection);
page.on("console", (m) => {
  const t = m.text();
  if (t.startsWith("[machines-audio]")) {
    audioLog.push(t);
    console.log(`  ${t}`);
  }
});

await page.goto(`${BASE}/?user=E2E&saver=0&welcome=0`, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  localStorage.setItem("yore.machines.audioDebug", "1");
  await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
    type: "module",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 20_000 });
// Await real desktop startup: SW control alone does not bind host services.
await page.evaluate(() => import("/shell/main.ts"));

// Kill the boot-seeded windows (Tips + welcome sticky) that intercept clicks.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  for (const id of ["tips", "stickies"]) {
    try {
      reg.killApp(id);
      await Promise.resolve();
    } catch {
      /* not running */
    }
  }
});

// Boot FreeDOS via the real backend, image patched to the same-origin copy.
await page.evaluate(async (imageUrl) => {
  const { v86Backend } = await import("/apps/machines/backends/v86.ts");
  const orig = v86Backend.catalog.bind(v86Backend);
  v86Backend.catalog = () =>
    orig().map((p) =>
      p.id === "freedos" ? { ...p, config: { ...p.config, fda: { url: imageUrl } } } : p,
    );
  const store = await import("/apps/machines/store.ts");
  await store.createVm({ name: "E2E FreeDOS", backendId: "v86", profileId: "freedos" });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
}, localImage);
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("E2E FreeDOS").first().click();
await manager.getByText("Start", { exact: true }).click();
await page.locator('.yore-window[app="machines"] canvas').waitFor({ timeout: 30_000 });
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.yore-window[app="machines"]')].find((w) =>
    window.__pcE2E?.root(w)?.querySelector("canvas"),
  );
  if (!vm) throw new Error("no canvas in VM window");
  const mountedCanvas = window.__pcE2E?.root(vm)?.querySelector("canvas");
  if (!(vm instanceof HTMLElement) || !mountedCanvas)
    throw new Error("VM window/canvas is missing");
  window.__vmWin = vm;
  window.__vmCanvas = mountedCanvas;
});
console.log("v86 worker constructed; waiting for FreeDOS boot…");

// Wait for the console to settle at the DOS prompt (canvas-hash settle, the
// machines-guest-services pattern).
async function canvasHash() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 97) {
      const byte = d[i];
      if (byte === undefined) throw new Error("Missing pixel byte");
      h = (h * 31 + byte) | 0;
    }
    return h;
  });
}
let settled = false;
let last = null;
const bootDeadline = Date.now() + 120_000;
while (Date.now() < bootDeadline) {
  await page.waitForTimeout(3000);
  const h = await canvasHash();
  if (h !== 0 && h === last) {
    settled = true;
    break;
  }
  last = h;
}
if (!settled) fail("FreeDOS console never settled (boot timeout)");
console.log("FreeDOS console settled");

// Focus the guest and ring the BIOS bell: `echo ^G` — Ctrl+G types the BEL
// character; on Enter, DOS echoes it and INT 10h teletype output beeps
// (port 61h gate + PIT counter 2 → the events under test).
await page.evaluate(() => {
  window.__vmWin?.classList.add("active");
  window.__vmCanvas?.focus();
});
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
for (const key of ["KeyE", "KeyC", "KeyH", "KeyO", "Space"]) {
  await page.keyboard.press(key);
  await page.waitForTimeout(60);
}
await page.keyboard.press("Control+KeyG");
await page.waitForTimeout(60);
await page.keyboard.press("Enter");

// The bell is ~a fraction of a second: wait for the ON line, then (usually)
// the off line as the BIOS ends the beep.
const deadline = Date.now() + 15_000;
let sawOn = false;
while (Date.now() < deadline) {
  sawOn = audioLog.some((l) => l.includes("pcspeaker ON"));
  if (sawOn) break;
  await page.waitForTimeout(500);
}
const vmWin = page.locator('.yore-window[app="machines"]').last();
await vmWin.screenshot({ path: `${SHOT_DIR}/v86-audio-freedos.png` });
if (!sawOn) {
  fail(
    `bell rung but no "pcspeaker ON" from the bridge — got: ${JSON.stringify(audioLog.slice(-5))} (see v86-audio-freedos.png)`,
  );
}
console.log(
  `E2E PASS: guest bell → PIT/gate events crossed the mirror → oscillator ON (v86-audio-freedos.png)`,
);
await browser.close();
process.exit(0);
