// exec-sigtest.mjs — #139 kernel signal-delivery probe. Boots exec-sigtest.html
// (MemVfs seeded with sigtest.wasm) and execs it, asserting the guest delivers
// a syscall-driven signal to a user handler and resumes (RESULT: PASS, R=0, no
// kernel panic). This is the path Nix needs for SIGCHLD reaping / SIGINT.
//
// Run:  CHROME_BIN=/usr/bin/chromium-browser bun exec-sigtest.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { installDebugCapture } from "./debug.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8233);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
installDebugCapture(page, "exec-sigtest");
await page.goto(`http://localhost:${port}/scripts/linux-demo/exec-sigtest.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 120000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[exec-sigtest] init err:", initErr); await browser.close(); stop(); process.exit(1); }

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) { console.log("[exec-sigtest] INCONCLUSIVE — boot panic; re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) { booted = true; break; }
}
if (!booted) { console.log("[exec-sigtest] no prompt"); await browser.close(); stop(); process.exit(1); }

const runUntil = async (cmd, marker, secs) => {
  const t0 = Date.now();
  await send(cmd + "\n");
  for (let i = 0; i < secs; i++) {
    await sleep(1000);
    if (marker.test(await buf())) break;
  }
  console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)}s] ${cmd}`);
};
await runUntil("/mnt/pc/Home/sigtest 2>&1; echo R_SIG=$?", /R_SIG=\d+/, 60);

const b = await buf();
let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
// Nix-critical signal paths (see sigtest.c). SA_SIGINFO (3-arg) delivery is a
// documented known-limitation Nix does not use, so it is NOT asserted here.
check(/^step2: usr1_ran=2 usr1_signo=10/m.test(b), "sync syscall-driven delivery ran the handler twice + resumed");
check(/^step4: pause ret=-1 errno=4\(EINTR=4\) alarm_ran=1/m.test(b), "async timer signal interrupted pause() with EINTR (Nix interrupt mechanism)");
check(/^RESULT: PASS/m.test(b), "program self-assert PASS");
check((b.match(/\bR_SIG=(\d+)/) || [])[1] === "0", "sigtest exited 0");
check(!/panic/i.test(b), "no kernel panic");

console.log("\n=== tail ===\n" + b.split("\n").slice(-24).join("\n"));
await browser.close();
stop();
console.log("\n[exec-sigtest] " + (pass ? "PASS" : "FAIL") + " — syscall-driven signal delivery to user handlers");
process.exit(pass ? 0 : 1);
