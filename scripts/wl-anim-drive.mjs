// scripts/wl-anim-drive.mjs — boot the guest, run waylandproxyd + wl-anim (the
// self-animating frame-callback client), then STOP touching the guest and prove
// the animation keeps advancing on host self-wake ALONE. The decisive test for
// "does a steady-state render loop self-sustain end-to-end" (what GTK needs) —
// weston-flowers is static and can't show this.
//
// Usage: node scripts/wl-anim-drive.mjs [port] [outPng]
import { chromium } from "playwright";

const PORT = process.argv[2] || "8231";
const OUT = process.argv[3] || "/tmp/wl-anim-shot.png";
const URL = `http://localhost:${PORT}/index.html?user=anim&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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
  let buf = "";
  sess.onData((b) => {
    buf += typeof b === "string" ? b : new TextDecoder().decode(b);
    window.__wlOut = buf;
  });
  window.__wlSess = sess;
  window.__wlOut = "";
});

/** @param {string} line @param {number} [waitMs] */
async function sh(line, waitMs = 1200) {
  await page.evaluate((l) => {
    const sess = window.__wlSess;
    if (!sess) throw new Error("Linux console session is absent");
    sess.write(l + "\n");
  }, line);
  await page.waitForTimeout(waitMs);
}
const frameCount = () =>
  page.evaluate(() => ((window.__wlOut || "").match(/wl-anim: frame \d+/g) || []).length);
const lastFrame = () =>
  page.evaluate(() => {
    const m = (window.__wlOut || "").match(/wl-anim: frame (\d+)/g) || [];
    return m.length ? parseInt(m[m.length - 1].split(" ").pop() ?? "", 10) : -1;
  });

await page.waitForTimeout(6000);
await sh("echo READY-$?", 1500);
await sh("export XDG_RUNTIME_DIR=/tmp", 500);
await sh("export WAYLAND_DISPLAY=wayland-0", 500);
await sh("export WL_WIRE_TRACE=1", 500);
await sh("waylandproxyd & sleep 1; echo PROXY-UP", 2500);
await sh("wl-anim & echo ANIM-LAUNCHED", 1500);

// Phase A: a few pumps to get past handshake + first configure (which kicks the
// loop). Keep this SHORT so it can't be mistaken for driving the animation.
for (let i = 0; i < 4; i++) {
  await page.waitForTimeout(800);
  await sh("true", 200);
}

// Phase B: the decisive idle window. NO shell writes for 8s. If the frame
// counter advances here, the render loop is self-sustaining on self-wake alone.
const f0 = await lastFrame();
const c0 = await frameCount();
console.log(
  `IDLE-START: lastFrame=${String(f0)} frameLines=${String(c0)}  (now going silent for 8s, no pumps)`,
);
await page.waitForTimeout(8000);
const f1 = await lastFrame();
const c1 = await frameCount();
console.log(`IDLE-END:   lastFrame=${String(f1)} frameLines=${String(c1)}`);
console.log(
  `IDLE-DELTA: frame counter advanced ${String(f1 - f0)} (${String(c1 - c0)} new frame-log lines) during 8s of ZERO shell activity`,
);
console.log(
  f1 - f0 > 0
    ? "RESULT wl-anim PASS — self-sustaining animation via host self-wake"
    : "RESULT wl-anim FAIL — animation did NOT advance while idle",
);

const out = await page.evaluate(() => window.__wlOut || "");
console.log("===== GUEST CONSOLE (tail) =====");
console.log(out.split("\n").slice(-60).join("\n"));
console.log("===== END =====");

// Screenshot the animated window.
try {
  const wlWin = page.locator('.yore-window[app="linux"]').last();
  await wlWin.screenshot({ path: OUT });
  console.log("window screenshot:", OUT);
} catch (e) {
  console.log("no window screenshot:", String(e instanceof Error ? e.message : e));
}

await browser.close();
