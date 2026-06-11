// threads.mjs — the N2 feasibility gates (#74, docs/linux.md §3): pthreads and
// POSIX file locking work in the linux-wasm guest.
//
// Boots threads.html (MemVfs seeded with cbthreads.wasm — see cbthreads/) and
// execs it. Asserts:
//   - two pthreads run to completion, pthread_join returns, return values
//     propagate, and the shared atomic counter is exact (400000). Until the
//     musl clone-varargs fix (vendor/linux-wasm/patches/musl-0001) this was
//     broken: pthread_create's clone dropped tls+ctid, the new thread ran with
//     TP=0 and its exit either exit(0)'d the whole process or left joins
//     hanging forever.
//   - flock() and fcntl(F_SETLK) succeed on the root ramfs AND on the 9P mount
//     (CONFIG_FILE_LOCKING=y; v9fs does client-local locking by default).
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun threads.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8208);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => { if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message); });
await page.goto(`http://localhost:${port}/scripts/linux-demo/threads.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[threads] init err:", initErr); await browser.close(); stop(); process.exit(1); }

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) { console.log("[threads] INCONCLUSIVE — boot panic (#118); re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) { booted = true; break; }
}
if (!booted) { console.log("[threads] no prompt"); await browser.close(); stop(); process.exit(1); }

await send("/mnt/pc/Home/cbthreads; echo RC=$?\n");
for (let i = 0; i < 25; i++) {
  await sleep(1000);
  if (/RC=\d/.test(await buf())) break;
}

const b = await buf();
const has = (m) => new RegExp("^" + m + "$", "m").test(b);
let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
check(has("CBTHREADS_START"), "program starts (stdio-independent markers)");
check(/^LOCK_RAM_FLOCK_OK_FCNTL_OK$/m.test(b), "flock + fcntl(F_SETLK) on the root ramfs");
check(/^LOCK_9P_FLOCK_OK_FCNTL_OK$/m.test(b), "flock + fcntl(F_SETLK) on the 9P mount");
check(has("JOINED_1") && has("JOINED_2"), "pthread_join returns for both threads");
check(has("RETVALS_OK"), "thread return values propagate through join");
check(has("COUNTER_OK"), "both threads completed their work (shared atomic = 400000)");
check(has("CBTHREADS_END") && /\bRC=0\b/.test(b), "clean exit (RC=0)");

console.log("\n=== tail ===\n" + b.split("\n").slice(-16).join("\n"));
await browser.close();
stop();
console.log("\n[threads] " + (pass ? "PASS" : "FAIL") + " — pthreads + file locking in the guest (N2 gates)");
process.exit(pass ? 0 : 1);
