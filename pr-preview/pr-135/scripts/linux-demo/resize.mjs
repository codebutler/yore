// resize.mjs — headless test for TIOCSWINSZ (ticket #74). Boots one kernel
// console, reads `stty size`, resizes the console (the renderer→session→kernel
// winsize path), and asserts `stty size` reports the new dimensions — i.e. the
// host winsize reached the guest tty via wasm_driver_hvc_winsize → __hvc_resize.
//
// Setup (once):  cd scripts/linux-demo && bun install
// Run:           PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun resize.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8170);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
await page.goto(`http://localhost:${port}/scripts/linux-demo/multitty.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});

const c0 = () => page.evaluate(() => window.__c?.[0] || "");
// 1. Wait for a shell prompt.
for (let i = 0; i < 45; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  if (/[#$]\s*$/.test((await c0()).trimEnd())) break;
}
// 2. Baseline size.
await page.evaluate(() => window.__send0("stty size\n"));
await new Promise((r) => setTimeout(r, 1500));
const before = (await c0()).trim().split("\n").map((s) => s.trim()).filter((l) => /^\d+\s+\d+$/.test(l)).pop() || "(none)";

// 3. Resize to 100x40, then poke reads so the hvc poll picks up the new winsize.
await page.evaluate(() => window.__resize0(100, 40));
for (let i = 0; i < 4; i++) {
  await page.evaluate(() => window.__send0("stty size\n"));
  await new Promise((r) => setTimeout(r, 1200));
}
const after = await c0();
stop();
await browser.close();

console.log("baseline stty size:", before);
const sizes = after.trim().split("\n").map((s) => s.trim());
const ok = sizes.some((l) => /^40\s+100$/.test(l)); // `stty size` prints "rows cols"
console.log("[resize] " + (ok ? "PASS" : "FAIL") + " — stty size reports 40 100 after resize to 100x40");
process.exit(ok ? 0 : 1);
