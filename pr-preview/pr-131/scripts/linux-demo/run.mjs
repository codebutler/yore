// run.mjs — headless end-to-end test for the Linux/Wasm VFS-over-9P bridge
// (ticket #74). Spawns the COOP/COEP dev-server over the repo, boots the
// vendored kernel in headless Chromium, and asserts that BusyBox `ls`/`cat`
// read files from the JS VFS at /mnt/pc over our trans_cb transport.
//
// Setup (once):  cd scripts/linux-demo && bun install
//                bunx playwright install chromium     # if not already present
// Run:           PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun run.mjs
//                (SHOT=out.png to capture a screenshot; CHROME_BIN to override)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { installDebugCapture } from "./debug.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8131);

// 1. Serve the repo with cross-origin isolation (SharedArrayBuffer).
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
installDebugCapture(page, "run");

const url = `http://localhost:${port}/scripts/linux-demo/index.html`;
console.log("[run] goto", url);
await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[run] FAIL — boot init error:", initErr); await browser.close(); stop(); process.exit(1); }

// 2. Wait for the shell prompt, then exercise /mnt/pc. Commands are sent one
// per prompt — batching several lines in one __sendInput can drop everything
// after the first newline (hvc input race seen under newer Chromium builds).
let sent = 0, last = 0;
const cmds = ["ls -la /mnt/pc/Home\n", "cat /mnt/pc/Home/hello.txt\n"];
const deadline = Date.now() + 45000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1000));
  const boot = await page.evaluate(() => window.__boot || "");
  if (boot.length > last) { process.stdout.write(boot.slice(last)); last = boot.length; }
  if (sent < cmds.length && /(\/|~) # $/.test(boot)) {
    await page.evaluate((c) => window.__sendInput(c), cmds[sent]);
    sent++;
  }
  if (sent === cmds.length && /Hello from pc's VFS/.test(boot)) break;
}

const boot = await page.evaluate(() => window.__boot || "");
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
await browser.close();
stop();

// 3. Assert: the mount succeeded and real files came back over 9P.
const ok =
  /9pnet: Installing 9P2000 support/.test(boot) &&
  !/9p mount failed/.test(boot) &&
  /hello\.txt/.test(boot) &&
  /Hello from pc's VFS/.test(boot);
console.log("\n[run] " + (ok ? "PASS" : "FAIL") + " — boot + 9P mount + ls/cat over trans_cb");
process.exit(ok ? 0 : 1);
