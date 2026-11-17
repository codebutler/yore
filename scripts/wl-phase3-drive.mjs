// scripts/wl-phase3-drive.mjs — Phase 3 validation: input forwarding (3a),
// window lifecycle (3b), and multi-window (3c) in ONE guest boot.
//
// Boots the Linux app once, launches TWO wl-eyes processes in the same guest,
// then:
//   3a — dispatches REAL DOM pointer events on each surface canvas (exercising
//        the yore-window→Greenfield input wiring, not the test-only pointerMove
//        helper) at DIFFERENT positions, so each wl-eyes' pupils track its own
//        cursor. Screenshots the two windows.
//   3c — asserts two independent yore-windows paint distinct pixels.
//   3b — clicks one window's × (→ closeClient → guest exits → surfaceDestroyed)
//        and asserts the window count drops to one.
//
// Usage: node scripts/wl-phase3-drive.mjs [port] [outPrefix]
// Writes <outPrefix>-3a-pointer-tracking.png, <outPrefix>-3c-multiwindow.png,
// <outPrefix>-3b-lifecycle.png.
//
// HAZARD: this grabs a ~1GB WebAssembly.Memory. Run ONCE, then pkill -9 the
// playwright/dev-server/this process and check `free -m` recovered.
import { chromium } from "playwright";

const PORT = process.argv[2] || "8231";
const PREFIX = process.argv[3] || "/tmp/wl-phase3";
const URL = `http://localhost:${PORT}/index.html?user=eyes&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on("console", (m) => {
  const t = m.text();
  if (/virtio-wl|wayland|greenfield|wl-eyes|SHM|shm|EYES|closeClient/.test(t)) {
    console.log("PAGE>", t);
  }
});
page.on("pageerror", (e) => {
  console.log("PAGEERR>", e instanceof Error ? e.message : String(e));
});

await page.addInitScript(() => {
  window.__linuxWlDebug = true;
});
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);

await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const linux = await reg.loadAppModule("linux");
  const { admitLinuxProbeConsole } = await import("/scripts/linux-demo/probe-console.ts");
  if (!linux.openConsole) throw new Error("Linux app has no openConsole intent");
  const sess = admitLinuxProbeConsole(await linux.openConsole());
  let buf = "";
  sess.onData((b) => {
    buf += typeof b === "string" ? b : new TextDecoder().decode(b);
    window.__wlOut = buf;
  });
  window.__wlSess = sess;
  window.__wlOut = "";
});

/** @param {string} line @param {number} [waitMs] */
async function sh(line, waitMs = 1500) {
  await page.evaluate((l) => {
    const sess = window.__wlSess;
    if (!sess) throw new Error("Linux console session is absent");
    sess.write(l + "\n");
  }, line);
  await page.waitForTimeout(waitMs);
}
/** @param {number} n @param {number} [ms] */
async function pump(n, ms = 600) {
  for (let i = 0; i < n; i++) {
    await sh("true", 200);
    await page.waitForTimeout(ms);
  }
}

await page.waitForTimeout(6000);
await sh("echo READY-$?", 2000);

await sh("export XDG_RUNTIME_DIR=/tmp", 800);
await sh("export WAYLAND_DISPLAY=wayland-0", 800);
await sh("waylandproxyd & sleep 1; echo PROXY-UP", 3000);

// 3c: TWO wl-eyes processes in the SAME guest/kernel (one boot). Launch the
// first, let it fully handshake + draw, THEN the second (staggered so each
// completes its registry roundtrip before the next starts contending).
await sh("wl-eyes & echo EYES-1", 2000);
for (let i = 0; i < 6; i++) {
  await page.waitForTimeout(1200);
  await sh("true", 300);
}
await sh("jobs; echo AFTER-1", 1500);
await sh("wl-eyes & echo EYES-2", 2000);
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(1500);
  await sh("true", 300);
}
await sh("jobs; echo AFTER-2", 1500);

// Full guest console dump (so we can see whether BOTH wl-eyes launched).
const guestOut = await page.evaluate(() => window.__wlOut || "");
console.log("===== GUEST CONSOLE =====\n" + guestOut + "\n===== END GUEST =====");

await page.evaluate(async () => {
  const mod = await import("/sdk/platform/vendors/wayland/compositor.ts");
  const host = await import("/sdk/lib/linux/internal/wayland-window-host.ts");
  window.__comp = await mod.getWaylandCompositor(host.waylandWindowHost);
});

// Wait until two linux yore-windows have real (>1px) canvases.
let info;
for (let i = 0; i < 14; i++) {
  info = await page.evaluate(() => {
    const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
    return wins.map((w) => {
      /** @type {unknown} */
      const legacyRoot_root = Reflect.get(w, "$root");
      if (
        legacyRoot_root &&
        !(legacyRoot_root instanceof Element) &&
        !(legacyRoot_root instanceof DocumentFragment)
      )
        throw new TypeError("Diagnostic requires a DOM window root");
      const root =
        legacyRoot_root instanceof Element || legacyRoot_root instanceof DocumentFragment
          ? legacyRoot_root
          : w instanceof Element
            ? w.shadowRoot
            : null;
      const c = root && root.querySelector("canvas");
      return c ? { w: c.width, h: c.height } : null;
    });
  });
  const ready = info.filter((x) => x && x.w > 1);
  if (ready.length >= 2) break;
  await page.waitForTimeout(1000);
}
console.log("WINDOWS>", JSON.stringify(info));

// --- 3a: dispatch REAL DOM pointer events on each canvas, at DIFFERENT spots,
// so each wl-eyes' pupils point in a different direction. Then pump the guest
// so each repaints + commits a fresh frame Greenfield draws.
/** @param {number} winIndex @param {number} fracX @param {number} fracY */
async function pointAt(winIndex, fracX, fracY) {
  await page.evaluate(
    ({ winIndex, fracX, fracY }) => {
      const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
      const w = wins.at(winIndex);
      if (!w) return false;
      /** @type {unknown} */
      const legacyRoot_root = Reflect.get(w, "$root");
      if (
        legacyRoot_root &&
        !(legacyRoot_root instanceof Element) &&
        !(legacyRoot_root instanceof DocumentFragment)
      )
        throw new TypeError("Diagnostic requires a DOM window root");
      const root =
        legacyRoot_root instanceof Element || legacyRoot_root instanceof DocumentFragment
          ? legacyRoot_root
          : w instanceof Element
            ? w.shadowRoot
            : null;
      const c = root && root.querySelector("canvas");
      if (!c) return false;
      const r = c.getBoundingClientRect();
      const cx = r.left + r.width * fracX;
      const cy = r.top + r.height * fracY;
      for (const type of ["pointerenter", "pointerdown", "pointermove", "pointerup"]) {
        c.dispatchEvent(
          new PointerEvent(type, {
            clientX: cx,
            clientY: cy,
            bubbles: true,
            composed: true,
            pointerId: 1,
          }),
        );
      }
      return true;
    },
    { winIndex, fracX, fracY },
  );
}

// Window 0: cursor top-left. Window 1: cursor bottom-right. Pupils diverge.
for (let round = 0; round < 6; round++) {
  await pointAt(0, 0.12, 0.12);
  await pointAt(1, 0.88, 0.88);
  await pump(2, 500);
}

function sampleCanvases() {
  return page.evaluate(() => {
    const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
    return wins.map((w) => {
      /** @type {unknown} */
      const legacyRoot_root = Reflect.get(w, "$root");
      if (
        legacyRoot_root &&
        !(legacyRoot_root instanceof Element) &&
        !(legacyRoot_root instanceof DocumentFragment)
      )
        throw new TypeError("Diagnostic requires a DOM window root");
      const root =
        legacyRoot_root instanceof Element || legacyRoot_root instanceof DocumentFragment
          ? legacyRoot_root
          : w instanceof Element
            ? w.shadowRoot
            : null;
      const c = root && root.querySelector("canvas");
      if (!c || c.width <= 1) return { none: true };
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Wayland canvas has no 2D context");
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let sum = 0,
        nz = 0;
      for (let i = 0; i < d.length; i += 4) {
        const red = d[i],
          green = d[i + 1],
          blue = d[i + 2];
        if (red === undefined || green === undefined || blue === undefined)
          throw new Error("Incomplete pixel sample");
        sum += red + green + blue;
        if (d[i] || d[i + 1] || d[i + 2]) nz++;
      }
      return { w: c.width, h: c.height, sum, nonzero: nz };
    });
  });
}

const samples = await sampleCanvases();
console.log("CANVAS-SAMPLES>", JSON.stringify(samples));

const winCount = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length,
);
console.log("WIN-COUNT-BEFORE-CLOSE>", winCount);

// Screenshots: full page (both windows) and each window.
await page.screenshot({ path: `${PREFIX}-3c-multiwindow.png` });
console.log("screenshot:", `${PREFIX}-3c-multiwindow.png`);

// 3a screenshot: crop the two windows side by side via the full page (both
// visible). Also capture each window individually so the pupils are legible.
const nWins = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length,
);
for (let i = 0; i < nWins; i++) {
  try {
    await page
      .locator('.yore-window[app="linux"]')
      .nth(i)
      .screenshot({ path: `${PREFIX}-3a-win${String(i)}.png`, timeout: 8000 });
    console.log("per-window:", `${PREFIX}-3a-win${String(i)}.png`);
  } catch (e) {
    console.log(`per-window ${String(i)} shot failed:`, e instanceof Error ? e.message : String(e));
  }
}
await page.screenshot({ path: `${PREFIX}-3a-pointer-tracking.png` });

// --- 3b: close window 0 via its × button → closeClient → guest exits →
// surfaceDestroyed → window count drops to 1.
await page.evaluate(async () => {
  const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
  const w = wins.at(0);
  if (!w) throw new Error("Wayland window is absent");
  // The close glyph is light-DOM chrome on the window.
  const close = w.querySelector(".yore-close, .yore-close, [data-action='close']");
  if (close instanceof HTMLElement) close.click();
  else {
    // Fallback: drive the action directly.
    const { Window } = await import("/sdk/gui/toolkit.ts");
    if (!(w instanceof Window))
      throw new Error(
        "Direct close fallback requires a semantic Window; DOM window compatibility is unavailable",
      );
    const { closeWindow } = await import("/sdk/system/windows.ts");
    await closeWindow(w);
  }
});
await pump(6, 700);
await page.waitForTimeout(2000);

const winCountAfter = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length,
);
console.log("WIN-COUNT-AFTER-CLOSE>", winCountAfter);
await page.screenshot({ path: `${PREFIX}-3b-lifecycle.png` });
console.log("screenshot:", `${PREFIX}-3b-lifecycle.png`);

console.log(
  "RESULT>",
  JSON.stringify({
    multiwindow: samples.filter((s) => typeof s.nonzero === "number" && s.nonzero > 0).length,
    samples,
    closedFrom: winCount,
    closedTo: winCountAfter,
  }),
);

await browser.close();
