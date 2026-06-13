// exec-cpp.mjs — Gate 0.1 of the Nix port (#139): prove the C++ RUNTIME works
// in-guest. Boots exec-cpp.html (a MemVfs seeded with cbcpp.wasm — C++ built
// against the wasm32-linux-musl libc++ stack from `vendor/linux-wasm/build.sh
// cxx`; see cbcpp/build.sh) and exec's /mnt/pc/Home/cbcpp from the 9P VFS.
// Asserts each CBCPP_* marker: static init, heap, RTTI, exceptions+unwinding,
// TLS+std::thread. Verdict via the program's own output + exit code.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun exec-cpp.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { installDebugCapture } from "./debug.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8217);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
installDebugCapture(page, "exec-cpp");
await page.goto(`http://localhost:${port}/scripts/linux-demo/exec-cpp.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[exec-cpp] init err:", initErr); await browser.close(); stop(); process.exit(1); }

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) { console.log("[exec-cpp] INCONCLUSIVE — boot panic; re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) { booted = true; break; }
}
if (!booted) { console.log("[exec-cpp] no prompt"); await browser.close(); stop(); process.exit(1); }

await send("/mnt/pc/Home/cbcpp 2>&1; echo R_PROG=$?\n");
for (let i = 0; i < 30; i++) {
  await sleep(1000);
  if (/R_PROG=\d+/.test(await buf())) break;
}

const b = await buf();
let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
check(/^CBCPP_START=1$/m.test(b), "program started (iostream up)");
check(/^CBCPP_STATIC_INIT=42$/m.test(b), "dynamic static initialization ran");
check(/^CBCPP_HEAP=100:item-99$/m.test(b), "heap + std::string/std::vector");
check(/^CBCPP_RTTI=downcast-ok:Derived$/m.test(b), "RTTI (dynamic_cast + virtual dispatch)");
check(/^CBCPP_EXCEPTIONS=boom:unwound=1$/m.test(b), "exceptions thrown/rethrown/caught + unwinding ran destructors");
check(/^CBCPP_TLS_MAIN=1$/m.test(b), "main-thread thread_local read/write");
check(/^CBCPP_PTHREAD_CREATE=0$/m.test(b), "pthread_create succeeded");
check(/^CBCPP_PTHREAD=105$/m.test(b), "raw pthread ran with its own TLS copy + join returned its value");
check(/^CBCPP_TLS=main:1:thread:107$/m.test(b), "thread_local per-thread copies + std::thread join");
check(/^CBCPP_DONE=0$/m.test(b), "reached end of main");
// #139 Gate 0.2 diagnostics (see cbcpp.cpp) — the values matter more than
// pass/fail while the clang bad_alloc hunt is on; they print in the tail.
check(/^CBCPP_PAGESZ=4096:4096:4096$/m.test(b), "page size is 4096 via sysconf/auxv/getpagesize");
check(/^CBCPP_MMAP_64K=1$/m.test(b), "direct anonymous mmap works");
check(/^CBCPP_MEMALIGN_4K_1M=1$/m.test(b), "posix_memalign(4K, 1M) works");
// Accept graceful OOM (at=N with N>10000) — brk corruption hit at <200; OOM at 800M is benign.
const stressM = b.match(/^CBCPP_MALLOC_STRESS=(\d+):at=(\d+)/m);
check(stressM && (stressM[1] === "1" || Number(stressM[2]) > 10000), "50k-allocation size-class sweep: no heap corruption (graceful OOM ok)");
check(/^CBCPP_NEW_STRESS=1$/m.test(b), "20k operator-new churn survives");
check(/^CBCPP_DIAG_DONE=0$/m.test(b), "diagnostics completed");
check((b.match(/\bR_PROG=(\d+)/) || [])[1] === "0", "program exited 0");
check(!/panic/i.test(b), "no kernel panic");

console.log("\n=== tail ===\n" + b.split("\n").slice(-20).join("\n"));
await browser.close();
stop();
console.log("\n[exec-cpp] " + (pass ? "PASS" : "FAIL") + " — the C++ runtime (libc++/libc++abi/libunwind, wasm EH) works in-guest");
process.exit(pass ? 0 : 1);
