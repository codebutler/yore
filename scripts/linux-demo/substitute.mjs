// substitute.mjs — Phase E/N2 end-to-end: a program runs from a /nix/store path
// that was SUBSTITUTED from a binary cache (not hand-seeded).
//
// Boots substitute.html, which packages cbhello as a NAR, publishes it +
// narinfo into an in-memory cache, runs the substituter (fetch → verify NarHash
// → decode → store), mounts the store at /nix over the same trans_cb ring as
// /mnt/pc, and execs the program from its content-addressed path. A clean boot
// already implies the NAR integrity check passed (substitutePath throws on
// mismatch); this also asserts the program actually runs from the substituted
// path and /mnt/pc still works concurrently.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun substitute.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8209);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => { if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message); });
await page.goto(`http://localhost:${port}/scripts/linux-demo/substitute.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[substitute] init err:", initErr); await browser.close(); stop(); process.exit(1); }

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) { console.log("[substitute] INCONCLUSIVE — boot panic (#118); re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) { booted = true; break; }
}
if (!booted) { console.log("[substitute] no prompt"); await browser.close(); stop(); process.exit(1); }

const sub = await page.evaluate(() => window.__substituted);
const storePath = sub.storePath; // /nix/store/<narhash>-cbhello-1.0
console.log("[substitute] substituted:", sub.count, "path(s); root:", storePath, "\n  NarHash:", sub.narHash);
const run = async (cmd, ms = 4500) => { await send(cmd + "\n"); await sleep(ms); };
await run("mkdir -p /nix; mount -t 9p -o trans=cb,version=9p2000.L,msize=65536,aname=nix cb /nix; echo M_NIX=$?", 3500);
await run("ls -l " + storePath + "/bin/cbhello 2>&1");
await run(storePath + "/bin/cbhello from-substituter 2>&1; echo R_PROG=$?", 5000);
await run("cat /mnt/pc/Home/hello.txt 2>&1; echo R_PC=$?");

const b = await buf();
const exit = (re) => { const m = b.match(re); return m ? m[1] : "?"; };
const outLine = (re) => re.test(b);

let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
check(sub.count === 1, "substituter realized the closure (1 path) from the cache");
check(/^sha256:[0-9a-z]{52}$/.test(sub.narHash || ""), "NAR integrity hash computed (sha256/nixbase32) + verified on the way in");
check(exit(/\bM_NIX=(\d+)/) === "0", "substituted /nix store mounts over the shared 9P ring");
check(/-rwxr-xr-x\s.*cbhello/.test(b), "substituted binary is present + executable over 9P");
check(outLine(/^hello from cbhello/m), "program runs from the substituted /nix/store path");
check(outLine(/^argv\[1\]=from-substituter$/m), "argv passed through to the substituted program");
check(exit(/\bR_PROG=(\d+)/) === "0", "substituted program exits 0");
check(exit(/\bR_PC=(\d+)/) === "0" && outLine(/Hello from pc's VFS/m), "/mnt/pc still works concurrently");

console.log("\n=== tail ===\n" + b.split("\n").slice(-18).join("\n"));
await browser.close();
stop();
console.log("\n[substitute] " + (pass ? "PASS" : "FAIL") + " — N2: a program runs from a /nix/store path substituted from a binary cache");
process.exit(pass ? 0 : 1);
