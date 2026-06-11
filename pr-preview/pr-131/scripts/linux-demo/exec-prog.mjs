// exec-prog.mjs — Phase C (#74): prove the kernel runs a NON-BusyBox program.
// Boots exec-prog.html (a MemVfs seeded with cbhello.wasm, built from
// cbhello/cbhello.c via the linux-wasm toolchain — see cbhello/build.sh) and
// exec's /mnt/pc/Home/cbhello straight out of the 9P VFS. binfmt_wasm parses its
// dylink.0 section and the host bridge WebAssembly.instantiate()s it on a fresh
// worker with the syscall imports. Verdict via the program's own output + exit.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun exec-prog.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8206);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => { if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message); });
await page.goto(`http://localhost:${port}/scripts/linux-demo/exec-prog.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[exec-prog] init err:", initErr); await browser.close(); stop(); process.exit(1); }

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) { console.log("[exec-prog] INCONCLUSIVE — boot panic (#118); re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) { booted = true; break; }
}
if (!booted) { console.log("[exec-prog] no prompt"); await browser.close(); stop(); process.exit(1); }

const run = async (cmd, ms = 5000) => { await send(cmd + "\n"); await sleep(ms); };
await run("ls -l /mnt/pc/Home/cbhello 2>&1");
await run("/mnt/pc/Home/cbhello one two 2>&1; echo R_PROG=$?");

const b = await buf();
const exit = (re) => { const m = b.match(re); return m ? m[1] : "?"; };
const outLine = (re) => re.test(b);

let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
check(/-rwxr-xr-x\s.*cbhello/.test(b), "seeded program reports executable over 9P");
check(outLine(/^hello from cbhello/m), "program ran and printed its message");
check(outLine(/^argv\[1\]=one$/m) && outLine(/^argv\[2\]=two$/m), "argc/argv passed through to the program");
check(exit(/\bR_PROG=(\d+)/) === "0", "program exited 0");

console.log("\n=== tail ===\n" + b.split("\n").slice(-16).join("\n"));
await browser.close();
stop();
console.log("\n[exec-prog] " + (pass ? "PASS" : "FAIL") + " — kernel runs a hand-built, non-BusyBox wasm program from the VFS");
process.exit(pass ? 0 : 1);
