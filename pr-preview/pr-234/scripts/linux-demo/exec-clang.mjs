// exec-clang.mjs — Gate 0.2 (mprotect-fix probe) of the Nix port (#139): the GO/NO-GO probe — does
// a real ~100MB compiler binary load and run under the NOMMU cooperative
// guest? Boots exec-clang.html (MemVfs seeded with clang.wasm + lld.wasm from
// `vendor/linux-wasm/build.sh guest-clang`; CI extracts the clang-guest
// release asset into ./guest-clang/) and execs `clang --version` and
// `wasm-ld --version` from the 9P VFS.
//
// Probe-only changes to this file ride the asset-restore fast path in CI
// (#210): linux-wasm-clang.yml restores the recipe-keyed clang-guest release
// asset instead of rebuilding, so the workflow answers in minutes, not hours.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun exec-clang.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { installDebugCapture } from "./debug.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8219);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
installDebugCapture(page, "exec-clang");
await page.goto(`http://localhost:${port}/scripts/linux-demo/exec-clang.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 120000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[exec-clang] init err:", initErr); await browser.close(); stop(); process.exit(1); }

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) { console.log("[exec-clang] INCONCLUSIVE — boot panic; re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) { booted = true; break; }
}
if (!booted) { console.log("[exec-clang] no prompt"); await browser.close(); stop(); process.exit(1); }

// One command per prompt; a 100MB exec may take a while under NOMMU — poll
// generously for each result marker before declaring anything. wasm-ld
// (smaller) goes first so its verdict isn't confounded by whatever memory
// state the big clang exec leaves behind.
const runUntil = async (cmd, marker, secs) => {
  const t0 = Date.now();
  await send(cmd + "\n");
  for (let i = 0; i < secs; i++) {
    await sleep(1000);
    if (marker.test(await buf())) break;
  }
  console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)}s] ${cmd}`);
};
await runUntil("ls -l /mnt/pc/Home/ 2>&1; echo R_LS=$?", /R_LS=\d+/, 30);
await runUntil("/mnt/pc/Home/wasm-ld --version 2>&1; echo R_LD=$?", /R_LD=\d+/, 300);
await runUntil("/mnt/pc/Home/clang --version 2>&1; echo R_CLANG=$?", /R_CLANG=\d+/, 300);

const b = await buf();
let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
// ^-anchored: the kernel BOOT BANNER contains "(clang version 18.1.2 …, LLD
// 18.1.2)" mid-line (the kernel was built by that clang) — an unanchored
// match passes before the probe binaries ever run. Burned runs 2 and 4.
check(/^LLD 18\.1/m.test(b), "wasm-ld printed its version");
check((b.match(/\bR_LD=(\d+)/) || [])[1] === "0", "wasm-ld exited 0");
check(/^clang version 18\.1/m.test(b), "clang printed its version (driver + LLVM inited in-guest)");
check((b.match(/\bR_CLANG=(\d+)/) || [])[1] === "0", "clang exited 0");
check(!/panic/i.test(b), "no kernel panic");

// Full transcript (capped) — the run-2 postmortem lost the clang exec's
// kernel dump to a 25-line tail; never again.
const lines = b.split("\n");
console.log(`\n=== transcript (${lines.length} lines, last 400) ===\n` + lines.slice(-400).join("\n"));
await browser.close();
stop();
console.log("\n[exec-clang] " + (pass ? "PASS" : "FAIL") + " — Gate 0.2: a real compiler binary " + (pass ? "runs" : "does NOT yet run") + " under the NOMMU guest");
process.exit(pass ? 0 : 1);
