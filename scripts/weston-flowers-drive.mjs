// scripts/weston-flowers-drive.mjs — boot the Linux app, run waylandproxyd +
// weston-flowers (the real upstream weston cairo demo) in the guest, and capture
// a screenshot of the resulting yore-window. Phase 4b. Modeled on wl-eyes-drive.mjs.
//
// Usage: node scripts/weston-flowers-drive.mjs [port] [outPng]
import { chromium } from "playwright";

const PORT = process.argv[2] || "8231";
const OUT = process.argv[3] || "/tmp/weston-flowers-shot.png";
const URL = `http://localhost:${PORT}/index.html?user=flowers&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on("console", (m) => {
  const t = m.text();
  if (/virtio-wl|wayland|greenfield|weston|flower|SHM|shm|pfn|NEW_ALLOC/.test(t)) {
    console.log("PAGE>", t);
  }
});
page.on("pageerror", (e) => {
  console.log("PAGEERR>", e.message);
});

await page.addInitScript(() => {
  window.__linuxWlDebug = true;
});
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);

// Boot the kernel + open a guest console through the app registry.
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

// Wait for the shell prompt.
await page.waitForTimeout(6000);
await sh("echo READY-$?", 2000);

// Launch the Wayland stack + weston-flowers in the guest.
await sh("export XDG_RUNTIME_DIR=/tmp", 800);
await sh("export WAYLAND_DISPLAY=wayland-0", 800);
await sh("waylandproxyd & sleep 1; echo PROXY-UP", 3000);
await sh("weston-flowers & echo FLOWERS-LAUNCHED", 1500);

// weston-flowers animates on its own (frame-callback driven). Pump the guest
// scheduler repeatedly so its dispatch loop runs: handshake → xdg configure →
// shm alloc → cairo draw → attach+commit, then steady-state animation frames.
for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(1500);
  await sh("true", 300);
}

const out = await page.evaluate(() => window.__wlOut || "");
console.log("===== GUEST CONSOLE =====");
console.log(out);
console.log("===== END GUEST CONSOLE =====");

// Get the compositor and drive a couple of frame-pumps so a painted commit lands.
try {
  await page.evaluate(async () => {
    const mod = await import("/sdk/platform/vendors/wayland/compositor.ts");
    const host = await import("/sdk/lib/linux/internal/wayland-window-host.ts");
    window.__comp = await mod.getWaylandCompositor(host.waylandWindowHost);
  });
} catch (e) {
  console.log("no compositor module:", String(e instanceof Error ? e.message : e));
}
for (let k = 0; k < 8; k++) {
  await sh("true", 200);
  await page.waitForTimeout(700);
}

// Poll the wayland window's canvas for real (non-blank) pixels.
let canvasInfo = null;
for (let i = 0; i < 12; i++) {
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
      if (!ctx) throw new Error("Guest probe has no 2D canvas readback context");
      try {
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
  if ((canvasInfo.nonzero ?? 0) > 0) break;
  await page.waitForTimeout(500);
}
console.log("CANVAS>", JSON.stringify(canvasInfo));

const winCount = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length,
);
console.log(".yore-window[app=linux] count:", winCount);

await page.screenshot({ path: OUT, fullPage: false });
console.log("screenshot:", OUT);

try {
  const wlWin = page.locator('.yore-window[app="linux"]').last();
  await wlWin.screenshot({ path: OUT.replace(/\.png$/, "-win.png") });
  console.log("window screenshot:", OUT.replace(/\.png$/, "-win.png"));
} catch (e) {
  console.log("no window screenshot:", String(e instanceof Error ? e.message : e));
}

await browser.close();
