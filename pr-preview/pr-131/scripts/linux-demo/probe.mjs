// probe.mjs — dev aid: boot multitty.html, wait for the console-0 prompt,
// send PROBE_CMDS (";;"-separated) one at a time, dump console 0 + panic state.
// Usage: PROBE_CMDS='who;;wall /etc/passwd' bun probe.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { installDebugCapture } from "./debug.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8139);
const cmds = (process.env.PROBE_CMDS || "echo PROBE-DEFAULT").split(";;");

const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
installDebugCapture(page, "probe");
await page.goto(`http://localhost:${port}/scripts/linux-demo/multitty.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});

const c0 = () => page.evaluate(() => window.__c[0] || "");
const deadline = Date.now() + 60000;
let ok = false;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1000));
  const t = (await c0()).trimEnd();
  if (/panic/i.test(t)) { console.log("PANIC DURING BOOT\n" + t.slice(-800)); process.exit(2); }
  if (/[#$]\s*$/.test(t)) { ok = true; break; }
}
if (!ok) { console.log("NO PROMPT\n" + (await c0()).slice(-800)); process.exit(1); }

for (const cmd of cmds) {
  console.log(">>> " + cmd);
  await page.evaluate((s) => window.__send0(s + "\n"), cmd);
  await new Promise((r) => setTimeout(r, Number(process.env.CMD_WAIT_MS || 4000)));
  const t = await c0();
  if (/panic/i.test(t)) { console.log("PANIC AFTER: " + cmd + "\n" + t.slice(-1200)); process.exit(2); }
}
const t = await c0();
console.log("--- console 0 tail ---\n" + t.slice(-1500));
await browser.close();
stop();
process.exit(0);
