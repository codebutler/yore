// scripts/wl-phase3-track.mjs — definitive 3a artifact: ONE wl-eyes, pointer
// driven to TWO contrasting positions via REAL DOM pointer events on the
// surface canvas; capture the window at each so the pupils visibly track.
// Also re-confirms 3b (× → guest exits → window closes).
//
// Usage: node scripts/wl-phase3-track.mjs [port] [outPrefix]
import { chromium } from "playwright";

const PORT = process.argv[2] || "8231";
const PREFIX = process.argv[3] || "/tmp/wl-track";
const URL = `http://localhost:${PORT}/index.html?user=eyes&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("console", (m) => {
  const t = m.text();
  if (/wl-eyes|missing globals|closeClient|surfaceDestroyed/.test(t)) console.log("PAGE>", t);
});
page.on("pageerror", (e) => {
  console.log("PAGEERR>", e.message);
});

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const linux = await reg.loadAppModule("linux");
  const { admitLinuxProbeConsole } = await import("/scripts/linux-demo/probe-console.ts");
  if (!linux.openConsole) throw new Error("Linux app has no openConsole intent");
  const sess = admitLinuxProbeConsole(await linux.openConsole());
  window.__wlSess = sess;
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
async function pump(n, ms = 500) {
  for (let i = 0; i < n; i++) {
    await sh("true", 200);
    await page.waitForTimeout(ms);
  }
}

await page.waitForTimeout(6000);
await sh("export XDG_RUNTIME_DIR=/tmp", 600);
await sh("export WAYLAND_DISPLAY=wayland-0", 600);
await sh("waylandproxyd & sleep 1; echo UP", 3000);
await sh("wl-eyes & echo EYES", 1500);
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(1500);
  await sh("true", 300);
}

await page.evaluate(async () => {
  const mod = await import("/sdk/platform/vendors/wayland/compositor.ts");
  const host = await import("/sdk/lib/linux/internal/wayland-window-host.ts");
  window.__comp = await mod.getWaylandCompositor(host.waylandWindowHost);
});
// Wait for the canvas to paint.
for (let i = 0; i < 12; i++) {
  const ok = await page.evaluate(() => {
    const w = document.querySelector('.yore-window[app="linux"]');
    const c =
      w &&
      (() => {
        /** @type {unknown} */ const legacyRoot = Reflect.get(w, "$root");
        const root = legacyRoot || w.shadowRoot;
        if (!(root instanceof Element) && !(root instanceof DocumentFragment))
          throw new TypeError("Diagnostic requires a DOM window root");
        return root;
      })().querySelector("canvas");
    return c && c.width > 1;
  });
  if (ok) break;
  await page.waitForTimeout(1000);
}

/** @param {number} fracX @param {number} fracY */
async function pointAt(fracX, fracY) {
  await page.evaluate(
    ({ fracX, fracY }) => {
      const w = document.querySelector('.yore-window[app="linux"]');
      const c = (() => {
        if (!w) throw new Error("Diagnostic Linux DOM window is absent");
        /** @type {unknown} */ const legacyRoot = Reflect.get(w, "$root");
        const root = legacyRoot || w.shadowRoot;
        if (!(root instanceof Element) && !(root instanceof DocumentFragment))
          throw new TypeError("Diagnostic requires a DOM window root");
        return root;
      })().querySelector("canvas");
      if (!c) throw new Error("Diagnostic Linux canvas is absent");
      const r = c.getBoundingClientRect();
      const cx = r.left + r.width * fracX;
      const cy = r.top + r.height * fracY;
      for (const type of ["pointerenter", "pointermove"]) {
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
    },
    { fracX, fracY },
  );
}

// Position A: top-left → pupils point up-left.
for (let r = 0; r < 5; r++) {
  await pointAt(0.1, 0.1);
  await pump(2, 450);
}
await page
  .locator('.yore-window[app="linux"]')
  .first()
  .screenshot({ path: `${PREFIX}-A-topleft.png` });
console.log("shot A:", `${PREFIX}-A-topleft.png`);

// Position B: bottom-right → pupils point down-right.
for (let r = 0; r < 5; r++) {
  await pointAt(0.9, 0.9);
  await pump(2, 450);
}
await page
  .locator('.yore-window[app="linux"]')
  .first()
  .screenshot({ path: `${PREFIX}-B-botright.png` });
console.log("shot B:", `${PREFIX}-B-botright.png`);

// 3b: close via ×.
const before = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length,
);
await page.evaluate(() => {
  const w = document.querySelector('.yore-window[app="linux"]');
  const close = w?.querySelector(".yore-close");
  if (close) {
    if (!(close instanceof HTMLElement))
      throw new TypeError("Diagnostic close control requires HTMLElement");
    close.click();
  }
});
await pump(6, 700);
await page.waitForTimeout(1500);
const after = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length,
);
console.log("CLOSE>", JSON.stringify({ before, after }));

await browser.close();
