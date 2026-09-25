// scripts/wl-eyes-diag.mjs — reproduce + measure the two wl-eyes-in-pc bugs:
//   1. window slightly wrong size / eye clipped  → dump window vs canvas dims.
//   2. closing the window doesn't quit the guest → click ×, then `ps` for wl-eyes.
// Usage: node scripts/wl-eyes-diag.mjs [port]
import { chromium } from "playwright";

const PORT = process.argv[2] || "8231";
const URL = `http://localhost:${PORT}/index.html?user=eyes&mocknet=1`;

const browser = await chromium.launch({
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("PAGEERR>", e.message));
await page.addInitScript(() => {
  window.__linuxWlDebug = true;
});
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);

// Open a side console for `ps` checks (shares the one guest kernel).
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const linux = await reg.loadAppModule("linux");
  window.__linux = linux;
  const sess = await linux.openConsole();
  let buf = "";
  sess.onData((b) => {
    buf += typeof b === "string" ? b : new TextDecoder().decode(b);
    window.__ps = buf;
  });
  window.__psSess = sess;
  window.__ps = "";
});
await page.waitForTimeout(5000);

// Launch wl-eyes through the real UI path.
await page.evaluate(() => window.__linux.launchGuestApp("wl-eyes"));

// Wait for the window + a real (>1px) canvas frame.
let dims = null;
for (let i = 0; i < 40; i++) {
  dims = await page.evaluate(() => {
    const w = [...document.querySelectorAll('.yore-window[app="linux"]')].at(-1);
    if (!w) return null;
    const root = w.$root || w.shadowRoot;
    const canvas = root && root.querySelector("canvas");
    if (!canvas || canvas.width <= 1) return null;
    const tb = w.querySelector(".yore-titlebar, .yore-titlebar");
    const body = w.querySelector(".yore-window-body");
    const r = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { w: Math.round(b.width), h: Math.round(b.height) };
    };
    return {
      windowOuter: { w: w.offsetWidth, h: w.offsetHeight },
      windowStyle: { w: w.style.width, h: w.style.height },
      titlebar: r(tb),
      body: r(body),
      canvasAttr: { w: canvas.width, h: canvas.height },
      canvasCss: { w: canvas.style.width, h: canvas.style.height },
      canvasRect: r(canvas),
    };
  });
  if (dims) break;
  await page.waitForTimeout(500);
}
console.log("=== BUG 1: dimensions ===");
console.log(JSON.stringify(dims, null, 2));
if (dims) {
  // Canvas fills the body (CSS 100%), so it never clips; the quality metric is
  // how closely the body matches the surface (mismatch = sub-pixel scale).
  const dx = Math.abs(dims.canvasAttr.w - dims.body.w);
  const dy = Math.abs(dims.canvasAttr.h - dims.body.h);
  console.log(
    `surface ${dims.canvasAttr.w}x${dims.canvasAttr.h} vs body ${dims.body.w}x${dims.body.h} → off by ${dx}x${dy}px (want 0x0; ≤1 = sub-pixel, exact)`,
  );
}

// BUG 2: is wl-eyes running? Then close the window and re-check.
async function ps() {
  await page.evaluate(() => {
    window.__ps = "";
    window.__psSess.write("ps w 2>/dev/null | grep -c '[w]l-eyes'\n");
  });
  await page.waitForTimeout(1200);
  return page.evaluate(() => window.__ps || "");
}
console.log("\n=== BUG 2: close behavior ===");
console.log(
  "wl-eyes proc count BEFORE close:",
  JSON.stringify((await ps()).trim().split("\n").slice(-3)),
);

await page.evaluate(() => {
  const w = [...document.querySelectorAll('.yore-window[app="linux"]')].at(-1);
  const close = w && w.querySelector(".yore-close, .yore-close");
  if (close) close.click();
  else console.log("no close button found");
});
await page.waitForTimeout(3500);

const winGone = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length === 0,
);
console.log("pc window closed:", winGone);
console.log(
  "wl-eyes proc count AFTER close:",
  JSON.stringify((await ps()).trim().split("\n").slice(-3)),
);

await browser.close();
