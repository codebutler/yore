// scripts/wl-anim-motion-shot.mjs — capture TWO screenshots ~1.4s apart while
// wl-anim animates idle (no shell pumps between shots), proving visible motion
// of the box. Outputs <out>-a.png and <out>-b.png.
import { chromium } from "playwright";

const PORT = process.argv[2] || "8231";
const OUT = process.argv[3] || "/tmp/wl-anim-motion";
const URL = `http://localhost:${PORT}/index.html?user=anim&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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
async function sh(line, waitMs = 1100) {
  await page.evaluate((l) => {
    const sess = window.__wlSess;
    if (!sess) throw new Error("Linux console session is absent");
    sess.write(l + "\n");
  }, line);
  await page.waitForTimeout(waitMs);
}
await page.waitForTimeout(6000);
await sh("echo READY-$?", 1200);
await sh("export XDG_RUNTIME_DIR=/tmp", 400);
await sh("export WAYLAND_DISPLAY=wayland-0", 400);
await sh("waylandproxyd & sleep 1; echo PROXY-UP", 2200);
await sh("wl-anim & echo ANIM-LAUNCHED", 1500);
for (let i = 0; i < 4; i++) {
  await page.waitForTimeout(700);
  await sh("true", 150);
}
const win = () => page.locator('.yore-window[app="linux"]').last();
await win().screenshot({ path: `${OUT}-a.png` });
console.log("shot A:", `${OUT}-a.png`);
await page.waitForTimeout(1400); // idle — animation advances on self-wake alone
await win().screenshot({ path: `${OUT}-b.png` });
console.log("shot B:", `${OUT}-b.png`);
await browser.close();
