// scripts/wl-selfwake-verify.mjs — definitive idle self-wake proof (Phase 4f).
//
// The 4e diagnosis: when the guest is FULLY IDLE (waylandproxyd + client both in
// poll()), the CPU worker is parked in arch_cpu_idle's wait64, not its JS event
// loop, so the old postMessage IN-delivery never ran → the cursor didn't track.
// The fix delivers unsolicited events from the MAIN thread (host WlDevice) and
// wakes the parked guest by replicating raise_interrupt() on raised_irqs[0]
// (kernel export wasm_raised_irqs_ptr, patch 0014).
//
// This harness proves it WITHOUT any masking shell activity: after the eyes
// render, the guest is left fully idle, then REAL DOM pointer events are
// dispatched on the surface canvas and the window is captured — with NO sh()
// pumping between the move and the capture. If the pupils track, only the
// host-injected IRQ could have woken the guest. Then it launches weston-flowers
// and captures two frames with NO input, proving frame-callback self-animation.
//
// Usage: node scripts/wl-selfwake-verify.mjs [port] [outPrefix]
import { chromium } from "playwright";
import { readFileSync } from "node:fs";

const PORT = process.argv[2] || "8231";
const PREFIX = process.argv[3] || "/tmp/wl-selfwake";
const URL = `http://localhost:${PORT}/index.html?user=eyes&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
/** @type {string[]} */
const keep = [];
page.on("console", (m) => {
  const t = m.text();
  if (
    /host idle-wake armed|pushIn client|IN push|wl-eyes|wasm_raised_irqs_ptr|push_in dropped/.test(
      t,
    )
  )
    keep.push(t);
});
page.on("pageerror", (e) => {
  console.log("PAGEERR>", e.message);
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

await page.waitForTimeout(6000);
await sh("export XDG_RUNTIME_DIR=/tmp", 600);
await sh("export WAYLAND_DISPLAY=wayland-0", 600);
await sh("waylandproxyd & sleep 1; echo UP", 3000);
await sh("wl-eyes & echo EYES", 1500);
// Handshake/initial-render pumping is fine — it's guest-INITIATED work (SENDs
// that drive their own SAB round-trip). The self-wake test below does NOT pump.
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(1500);
  await sh("true", 300);
}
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

// Dispatch a real pointer event on the surface canvas. NO sh() afterward.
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

/** @param {string} p */
const winShot = (p) => page.locator('.yore-window[app="linux"]').first().screenshot({ path: p });

// Let the guest go FULLY IDLE (no sh, no input) before the test.
await page.waitForTimeout(2500);

// Position A: top-left. Single real pointer event, then ONLY wait — the parked
// guest must be woken by the host-injected IRQ alone for the pupils to move.
await pointAt(0.12, 0.12);
await page.waitForTimeout(1800);
await winShot(`${PREFIX}-pos1.png`);

// Position B: bottom-right. Again no pumping.
await pointAt(0.88, 0.88);
await page.waitForTimeout(1800);
await winShot(`${PREFIX}-pos2.png`);

const a = readFileSync(`${PREFIX}-pos1.png`);
const b = readFileSync(`${PREFIX}-pos2.png`);
const tracked = !(a.length === b.length && a.equals(b));
console.log("===== CURSOR SELF-WAKE =====");
console.log(
  `pos1 ${String(a.length)}B  pos2 ${String(b.length)}B  =>  pupils tracked WITHOUT pumping: ${String(tracked)}`,
);

// ---- weston-flowers self-animation (frame-callback delivery, no input) ----
await sh("weston-flowers & echo FLOWERS", 2500);
for (let i = 0; i < 6; i++) {
  await page.waitForTimeout(1200);
  await sh("true", 300); // initial render only
}
// Two windows now (eyes + flowers); grab the newest.
const flowersIdx = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length - 1,
);
/** @param {string} p */
const flowerShot = (p) =>
  page.locator('.yore-window[app="linux"]').nth(flowersIdx).screenshot({ path: p });
// NO input, NO sh: if the flower animates, frame-callback events are being
// delivered to the idle guest via the same host self-wake path.
await page.waitForTimeout(1500);
await flowerShot(`${PREFIX}-flower1.png`);
await page.waitForTimeout(2500);
await flowerShot(`${PREFIX}-flower2.png`);
let animated = false;
try {
  const f1 = readFileSync(`${PREFIX}-flower1.png`);
  const f2 = readFileSync(`${PREFIX}-flower2.png`);
  animated = !(f1.length === f2.length && f1.equals(f2));
} catch (e) {
  console.log("flower compare skipped:", String(e instanceof Error ? e.message : e));
}
console.log("===== WESTON-FLOWERS SELF-ANIMATION =====");
console.log(`flower self-animated WITHOUT input: ${String(animated)}`);

console.log("===== KEY LOGS =====");
for (const l of keep.slice(0, 40)) console.log("LOG>", l);

await browser.close();
console.log(JSON.stringify({ tracked, animated }));
