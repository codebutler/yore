// scripts/weston-wire-diag.mjs — boot the guest, run waylandproxyd (with the
// WL_WIRE_TRACE wire decoder ON) + weston-flowers, and dump the full guest
// console so we can read the obj/opcode conversation in BOTH directions and see
// exactly where the steady-state animation cycle breaks (weston stalls after a
// burst). Evidence-gathering for the animation root cause — not a fix.
//
// Usage: node scripts/weston-wire-diag.mjs [port]
import { chromium } from "playwright";

const PORT = process.argv[2] || "8231";
const URL = `http://localhost:${PORT}/index.html?user=flowers&mocknet=1`;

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
async function sh(line, waitMs = 1500) {
  await page.evaluate((l) => {
    const sess = window.__wlSess;
    if (!sess) throw new Error("Linux console session is absent");
    sess.write(l + "\n");
  }, line);
  await page.waitForTimeout(waitMs);
}

await page.waitForTimeout(6000);
await sh("echo READY-$?", 2000);

await sh("export XDG_RUNTIME_DIR=/tmp", 600);
await sh("export WAYLAND_DISPLAY=wayland-0", 600);
await sh("export WL_WIRE_TRACE=1", 600);
await sh("waylandproxyd & sleep 1; echo PROXY-UP", 3000);
await sh("weston-flowers & echo FLOWERS-LAUNCHED", 1500);

// Phase A: pump the guest scheduler so the handshake + first frames run.
for (let i = 0; i < 10; i++) {
  await page.waitForTimeout(1200);
  await sh("true", 250);
}

// Phase B: STOP pumping — let it sit idle for ~6s. If the animation is
// self-sustaining via the self-wake path, c->h commits keep flowing here with
// NO shell activity. If it stalls, we'll see the trace go quiet (or only
// h->c xdg ping) — the definitive evidence.
const beforeIdle = await page.evaluate(() => (window.__wlOut || "").length);
await page.waitForTimeout(6000);
const afterIdle = await page.evaluate(() => (window.__wlOut || "").length);

const out = await page.evaluate(() => window.__wlOut || "");
console.log("===== GUEST CONSOLE (full) =====");
console.log(out);
console.log("===== END GUEST CONSOLE =====");
console.log(
  `IDLE-WINDOW: console grew ${String(afterIdle - beforeIdle)} bytes during the 6s no-pump idle window`,
);

await browser.close();
