// exec-prog-nix.mjs — Phase E/N1 end-to-end: a program runs from /nix/store.
// Boots exec-prog-nix.html (a read-only content-addressed /nix store seeded with
// cbhello, registered as the `nix` 9P export), mounts it at /nix over the same
// trans_cb ring as the pc-init /mnt/pc mount (two mounts, isolated by connection
// id), and exec's cbhello from its content-addressed store path. This is the N1
// milestone: "seeded /nix/store over 9P, program runs from it."
//
// (The /nix mount is issued post-boot here; baking it into pc-init for a
// boot-time mount is a follow-up — it needs an initramfs rebuild.)
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun exec-prog-nix.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8207);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => { if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message); });
await page.goto(`http://localhost:${port}/scripts/linux-demo/exec-prog-nix.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[exec-prog-nix] init err:", initErr); await browser.close(); stop(); process.exit(1); }

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) { console.log("[exec-prog-nix] INCONCLUSIVE — boot panic (#118); re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) { booted = true; break; }
}
if (!booted) { console.log("[exec-prog-nix] no prompt"); await browser.close(); stop(); process.exit(1); }

const storePath = await page.evaluate(() => window.__nixStorePath); // /nix/store/<hash>-cbhello-1.0
console.log("[exec-prog-nix] store path:", storePath);
const run = async (cmd, ms = 4500) => { await send(cmd + "\n"); await sleep(ms); };
// Mount the store at /nix over the same ring as /mnt/pc (aname=nix → store export).
await run("mkdir -p /nix; mount -t 9p -o trans=cb,version=9p2000.L,msize=65536,aname=nix cb /nix; echo M_NIX=$?", 3500);
await run("ls -l " + storePath + "/bin/cbhello 2>&1");
await run(storePath + "/bin/cbhello from-nix-store 2>&1; echo R_PROG=$?", 5000);
// /mnt/pc (the first mount) must still work concurrently.
await run("cat /mnt/pc/Home/hello.txt 2>&1; echo R_PC=$?");

const b = await buf();
const exit = (re) => { const m = b.match(re); return m ? m[1] : "?"; };
const outLine = (re) => re.test(b);

let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
check(exit(/\bM_NIX=(\d+)/) === "0", "/nix mounts (store export, aname=nix) over the shared ring");
check(/-rwxr-xr-x\s.*cbhello/.test(b), "store binary is present + executable over 9P");
check(outLine(/^hello from cbhello/m), "program runs from /nix/store");
check(outLine(/^argv\[1\]=from-nix-store$/m), "argv passed through to the store program");
check(exit(/\bR_PROG=(\d+)/) === "0", "store program exits 0");
check(exit(/\bR_PC=(\d+)/) === "0" && outLine(/Hello from pc's VFS/m), "/mnt/pc still works concurrently (two mounts, one ring)");

console.log("\n=== tail ===\n" + b.split("\n").slice(-18).join("\n"));
await browser.close();
stop();
console.log("\n[exec-prog-nix] " + (pass ? "PASS" : "FAIL") + " — N1: a program runs from a /nix/store mounted over 9P");
process.exit(pass ? 0 : 1);
