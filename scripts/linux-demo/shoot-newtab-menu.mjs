// shoot-newtab-menu.mjs — screenshot the Terminal "+" right-click defaults
// menu (for before/after of the shell-provider work). Usage:
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun shoot-newtab-menu.mjs out.png
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const out = process.argv[2] || "newtab-menu.png";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8197);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => {
  try {
    server.kill();
  } catch {}
};
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
await page.addInitScript(() => {
  try {
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  } catch {}
});
await page.goto(`http://localhost:${String(port)}/?user=tux`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#yore-taskbar", { timeout: 20000 });

await page.evaluate(async () => {
  const r = await import("/sdk/system/apps.ts");
  await r.openApp("terminal");
});
await page.waitForSelector('.yore-window[app="terminal"]', { timeout: 15000 });
await new Promise((r) => setTimeout(r, 3000)); // let the first tab settle

const btn = page.locator('.yore-window[app="terminal"] .term-newtab').first();
await btn.dispatchEvent("contextmenu", { bubbles: true, cancelable: true, composed: true });
await new Promise((r) => setTimeout(r, 500));

// Clip to the terminal window + the body-mounted menu.
const clip = await page.evaluate(() => {
  const w = document.querySelector('.yore-window[app="terminal"]').getBoundingClientRect();
  const m = document
    .querySelector(".yore-context-menu, .yore-menu, yore-menu")
    ?.getBoundingClientRect();
  const x1 = Math.min(w.left, m?.left ?? w.left) - 8;
  const y1 = Math.min(w.top, m?.top ?? w.top) - 8;
  const x2 = Math.max(w.right, m?.right ?? w.right) + 8;
  const y2 = Math.max(w.bottom, m?.bottom ?? w.bottom) + 8;
  return { x: Math.max(0, x1), y: Math.max(0, y1), width: x2 - x1, height: y2 - y1 };
});
await page.screenshot({ path: out, clip });
console.log("saved", out);
await browser.close();
stop();
process.exit(0);
