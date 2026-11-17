// scripts/wl-eyes-drive.mjs — boot the Linux app, run waylandproxyd + wl-eyes in
// the guest, and capture the [virtio-wl] / [wayland] / [greenfield] console logs
// + a screenshot of the resulting yore-window. Phase 2 / 2c instrumentation.
//
// Usage: node scripts/wl-eyes-drive.mjs [port] [outPng]
import { chromium } from "playwright";

const PORT = process.argv[2] || "8231";
const OUT = process.argv[3] || "/tmp/wl-eyes-shot.png";
const URL = `http://localhost:${PORT}/index.html?user=eyes&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on("console", (m) => {
  const t = m.text();
  if (/virtio-wl|wayland|greenfield|wl-eyes|SHM|shm|pfn|NEW_ALLOC|EYES-DBG/.test(t)) {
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

// Boot the kernel + open a guest console directly through the app registry.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const linux = await reg.loadAppModule("linux");
  // Stash a console session on window for the driver to write to.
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

// Helper: send a shell line + wait.
/** @param {string} line @param {number} [waitMs] */
async function sh(line, waitMs = 1500) {
  await page.evaluate((l) => {
    const sess = window.__wlSess;
    if (!sess) throw new Error("Linux console session is absent");
    sess.write(l + "\n");
  }, line);
  await page.waitForTimeout(waitMs);
}

// Wait for the shell prompt to appear.
await page.waitForTimeout(6000);
await sh("echo READY-$?", 2000);

// Launch the Wayland stack in the guest.
await sh("export XDG_RUNTIME_DIR=/tmp", 800);
await sh("export WAYLAND_DISPLAY=wayland-0", 800);
await sh("waylandproxyd & sleep 1; echo PROXY-UP", 3000);
await sh("wl-eyes & echo EYES-LAUNCHED", 1000);
// Give the guest time to handshake, alloc shm, draw, and commit. Pump the
// scheduler repeatedly so wl-eyes's dispatch loop runs (flush post-configure
// attach+commit, then steady-state frames).
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(1500);
  await sh("true", 300);
}

// Dump guest console output.
const out = await page.evaluate(() => window.__wlOut || "");
console.log("===== GUEST CONSOLE =====");
console.log(out);
console.log("===== END GUEST CONSOLE =====");

// Nudge the pointer over the surface → wl-eyes repaints (pupils track) → a fresh
// commit Greenfield reads after the buffer is painted. Also exercises the input
// path. Then keep pumping the guest scheduler so the commit flushes.
await page.evaluate(async () => {
  const mod = await import("/sdk/platform/vendors/wayland/compositor.ts");
  const host = await import("/sdk/lib/linux/internal/wayland-window-host.ts");
  window.__comp = await mod.getWaylandCompositor(host.waylandWindowHost);
});
for (let k = 0; k < 8; k++) {
  await page.evaluate((n) => {
    const comp = window.__comp;
    if (!comp) throw new Error("Wayland compositor is absent");
    return comp.pointerMove(120 + (n % 5) * 30, 90 + (n % 3) * 20);
  }, k);
  await sh("true", 200);
  await page.waitForTimeout(700);
}

// Poll the canvas a few times — Greenfield repaints on frames; catch a painted one.
let canvasInfo = null;
for (let i = 0; i < 10; i++) {
  canvasInfo = await page.evaluate(() => {
    const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
    for (const w of wins) {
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
      const canvas = root && root.querySelector("canvas");
      if (!canvas || canvas.width <= 1) continue;
      const ctx = canvas.getContext("2d");
      try {
        if (!ctx) throw new Error("Wayland canvas has no 2D context");
        const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let sum = 0,
          nz = 0;
        for (let j = 0; j < d.length; j += 4) {
          const red = d[j],
            green = d[j + 1],
            blue = d[j + 2];
          if (red === undefined || green === undefined || blue === undefined)
            throw new Error("Incomplete pixel sample");
          sum += red + green + blue;
          if (d[j] || d[j + 1] || d[j + 2]) nz++;
        }
        return { w: canvas.width, h: canvas.height, sum, nonzero: nz };
      } catch (e) {
        return { error: String(e) };
      }
    }
    return { none: true };
  });
  if (typeof canvasInfo.nonzero === "number" && canvasInfo.nonzero > 0) break;
  await page.waitForTimeout(500);
}
console.log("CANVAS-POLLED>", JSON.stringify(canvasInfo));

// Sample the wayland window's canvas to see if real pixels landed.
const _unusedCanvasInfo = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
  for (const w of wins) {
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
    const canvas = root && root.querySelector("canvas");
    if (!canvas) continue;
    const ctx = canvas.getContext("2d");
    let sum = 0,
      nonzero = 0;
    try {
      if (!ctx) throw new Error("Wayland canvas has no 2D context");
      const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < d.length; i += 4) {
        const red = d[i],
          green = d[i + 1],
          blue = d[i + 2];
        if (red === undefined || green === undefined || blue === undefined)
          throw new Error("Incomplete pixel sample");
        sum += red + green + blue;
        if (d[i] || d[i + 1] || d[i + 2]) nonzero++;
      }
    } catch (e) {
      return { error: String(e), w: canvas.width, h: canvas.height };
    }
    return { w: canvas.width, h: canvas.height, sum, nonzero };
  }
  return { none: true };
});
console.log("CANVAS>", JSON.stringify(canvasInfo));

const winCount = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length,
);
console.log(".yore-window[app=linux] count:", winCount);

await page.screenshot({ path: OUT, fullPage: false });
console.log("screenshot:", OUT);

// Also try to screenshot the wayland surface window canvas specifically.
try {
  const wlWin = page.locator('.yore-window[app="linux"]').last();
  await wlWin.screenshot({ path: OUT.replace(/\.png$/, "-win.png") });
  console.log("window screenshot:", OUT.replace(/\.png$/, "-win.png"));
} catch (e) {
  console.log("no window screenshot:", e instanceof Error ? e.message : String(e));
}

await browser.close();
