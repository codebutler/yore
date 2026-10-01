// scripts/wl-eyes-cursor-diag.mjs — Phase 4e cursor-tracking diagnosis.
//
// Boots Linux + waylandproxyd + wl-eyes (ONE boot), then drives REAL DOM
// pointer events on the surface canvas (NOT the programmatic __comp.pointerMove)
// and instruments every hop:
//   DOM pointermove fires? → pointerMotion(cs) called w/ sane coords?
//   → Greenfield forwardLocalMotion delivers wl_pointer.enter/motion?
//   → guest wl-eyes repaints+commits? → fresh bitmap painted to canvas?
// Captures the pupil region at two cursor positions to prove tracking.
//
// Usage: node scripts/wl-eyes-cursor-diag.mjs [port] [outPng]
import { chromium } from "playwright";

const PORT = process.argv[2] || "8243";
const OUT = process.argv[3] || "/tmp/4e-cursor.png";
const URL = `http://localhost:${PORT}/index.html?user=eyes&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on("console", (m) => {
  const t = m.text();
  if (/virtio-wl|wayland|greenfield|wl-eyes|SHM|EYES-DBG|DIAG|export /.test(t)) {
    console.log("PAGE>", t);
  }
});
page.on("pageerror", (e) => console.log("PAGEERR>", e.message));

await page.addInitScript(() => {
  window.__linuxWlDebug = true;
});
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);

// Boot the kernel + open a guest console.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const linux = await reg.loadAppModule("linux");
  const sess = await linux.openConsole();
  let buf = "";
  sess.onData((b) => {
    buf += typeof b === "string" ? b : new TextDecoder().decode(b);
    window.__wlOut = buf;
  });
  window.__wlSess = sess;
  window.__wlOut = "";
});

async function sh(line, waitMs = 1500) {
  await page.evaluate((l) => window.__wlSess.write(l + "\n"), line);
  await page.waitForTimeout(waitMs);
}

await page.waitForTimeout(6000);

// --- ENV VALIDATION ------------------------------------------------------
// (a) Confirm no export lines echoed to the interactive Terminal on boot.
// (b) Confirm WAYLAND_DISPLAY/XDG_RUNTIME_DIR are set silently (from profile).
await sh("echo READY-$?", 1500);
await sh("echo ENVCHECK WAYLAND_DISPLAY=$WAYLAND_DISPLAY XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR", 1500);
const bootOut = await page.evaluate(() => window.__wlOut || "");
const echoedExport = /export\s+(WAYLAND_DISPLAY|XDG_RUNTIME_DIR)/.test(bootOut);
const envLine = (bootOut.match(/ENVCHECK[^\n]*/g) || []).pop() || "(none)";
console.log("DIAG ENV: export-echoed-in-terminal =", echoedExport);
console.log("DIAG ENV: interactive env line =", JSON.stringify(envLine));

// --- Launch wl-eyes via the BARE command (relies on profile env) ---------
await sh("wl-eyes & echo EYES-LAUNCHED", 1000);
// Let it handshake, configure, draw, commit. Pump the scheduler.
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(1500);
  await sh("true", 300);
}

const guestOut1 = await page.evaluate(() => window.__wlOut || "");
console.log("===== GUEST CONSOLE (post-launch) =====");
console.log(guestOut1.slice(-2000));
console.log("===== END =====");

// Grab the compositor + instrument the hops.
await page.evaluate(async () => {
  const mod = await import("/sdk/platform/renderer/dom/vendors/wayland/compositor.ts");
  const host = await import("/sdk/lib/linux/internal/wayland-window-host.ts");
  window.__comp = await mod.getWaylandCompositor(host.waylandWindowHost);
  // Instrument Greenfield's pointerMotion action to count server-side delivery.
  const actions = window.__comp.session.userShell.actions;
  window.__diag = { motionCalls: 0, lastCoords: null };
  const origMotion = actions.pointerMotion.bind(actions);
  actions.pointerMotion = (cs, x, y) => {
    window.__diag.motionCalls++;
    window.__diag.lastCoords = { x, y };
    return origMotion(cs, x, y);
  };
});

// Find the wayland window canvas + its bounding rect in page coords.
function findCanvasRect() {
  return page.evaluate(() => {
    const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
    for (const w of wins) {
      const root = w.$root || w.shadowRoot;
      const canvas = root && root.querySelector("canvas");
      if (!canvas || canvas.width <= 1) continue;
      const r = canvas.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, cw: canvas.width, ch: canvas.height };
    }
    return null;
  });
}

let rect = null;
for (let i = 0; i < 10; i++) {
  rect = await findCanvasRect();
  if (rect) break;
  await page.waitForTimeout(800);
}
console.log("DIAG canvas rect:", JSON.stringify(rect));
if (!rect) {
  console.log("DIAG FATAL: no painted wayland canvas — wl-eyes never rendered");
  await page.screenshot({ path: OUT, fullPage: false });
  await browser.close();
  process.exit(2);
}

// Sample the pupil region. wl-eyes is 360x220, two eyes. Pupils are the dark
// pixels; track the centroid of dark pixels in each eye half to see them move.
async function pupilCentroids() {
  return page.evaluate(() => {
    const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
    for (const w of wins) {
      const root = w.$root || w.shadowRoot;
      const canvas = root && root.querySelector("canvas");
      if (!canvas || canvas.width <= 1) continue;
      const ctx = canvas.getContext("2d");
      const W = canvas.width,
        H = canvas.height;
      const d = ctx.getImageData(0, 0, W, H).data;
      // Dark-pixel centroid per half (pupils are near-black on white sclera).
      const halves = [
        { x0: 0, x1: W / 2, sx: 0, sy: 0, n: 0 },
        { x0: W / 2, x1: W, sx: 0, sy: 0, n: 0 },
      ];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const lum = d[i] + d[i + 1] + d[i + 2];
          if (lum < 90 && d[i + 3] > 10) {
            const h = x < W / 2 ? halves[0] : halves[1];
            h.sx += x;
            h.sy += y;
            h.n++;
          }
        }
      }
      return halves.map((h) =>
        h.n ? { x: +(h.sx / h.n).toFixed(1), y: +(h.sy / h.n).toFixed(1), n: h.n } : null,
      );
    }
    return null;
  });
}

// Drive REAL DOM pointer events: dispatch pointermove on the canvas via
// page.mouse.move over the window (hits the canvas, browser hit-tests it).
async function moveTo(cssX, cssY, label) {
  const px = rect.x + cssX;
  const py = rect.y + cssY;
  // Multiple intermediate moves so the first establishes focus (enter) and
  // subsequent ones deliver motion (forwardLocalMotion sets focus then returns).
  // NO shell activity here — the guest MUST self-wake from the IN-vring IRQ
  // (pushIn → injectIn → raise_interrupt). If it only repaints with sh("true")
  // pumping, the self-wake path is broken (that would be the real bug).
  await page.mouse.move(px - 6, py - 6);
  await page.mouse.move(px, py);
  await page.mouse.move(px + 1, py + 1);
  await page.waitForTimeout(1100);
  const diag = await page.evaluate(() => window.__diag);
  const cent = await pupilCentroids();
  console.log(
    `DIAG move(${label}) cssTarget=(${cssX},${cssY}) -> motionCalls=${diag.motionCalls} lastCoords=${JSON.stringify(diag.lastCoords)} pupils=${JSON.stringify(cent)}`,
  );
  return cent;
}

console.log("DIAG === driving REAL DOM pointer events ===");
const baseline = await pupilCentroids();
console.log("DIAG baseline pupils:", JSON.stringify(baseline));

// Position 1: top-left of surface. Position 2: bottom-right.
const p1 = await moveTo(rect.w * 0.2, rect.h * 0.25, "top-left");
await page.screenshot({ path: OUT.replace(/\.png$/, "-pos1.png") });
const p2 = await moveTo(rect.w * 0.8, rect.h * 0.75, "bottom-right");
await page.screenshot({ path: OUT.replace(/\.png$/, "-pos2.png") });

// Verdict: did the pupils move between the two positions?
function moved(a, b) {
  if (!a || !b) return false;
  let dx = 0;
  for (let i = 0; i < 2; i++) {
    if (a[i] && b[i]) dx += Math.abs(a[i].x - b[i].x) + Math.abs(a[i].y - b[i].y);
  }
  return dx;
}
const delta = moved(p1, p2);
console.log(
  "DIAG PUPIL-DELTA pos1->pos2 =",
  delta,
  delta > 2 ? "=> TRACKING ✓" : "=> NOT TRACKING ✗",
);

// Final combined screenshot (window).
try {
  const wlWin = page.locator('.yore-window[app="linux"]').last();
  await wlWin.screenshot({ path: OUT });
  console.log("window screenshot:", OUT);
} catch {
  await page.screenshot({ path: OUT, fullPage: false });
}

await browser.close();
