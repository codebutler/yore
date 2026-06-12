// exec.mjs — Phase C ground truth (ticket #74 §C): exec an arbitrary program
// from the 9P VFS. The kernel's `binfmt_wasm` + the host bridge
// (`wasm_load_executable` → `WebAssembly.instantiate`) already instantiate any
// position-independent wasm with a `dylink.0` section — so "host-instantiated
// exec" works for programs beyond the baked-in BusyBox. The only thing that
// blocked running a program out of pc's VFS was the file mode: the 9P server
// reported every file 0644 (non-executable) and chmod is a no-op, so MAY_EXEC
// rejected it. `server.js` `modeOf` now reports files 0755.
//
// This boots over a writable MemVfs (mounted at /mnt/pc), copies the existing
// busybox .wasm into the VFS named "echo", and runs it from /mnt/pc — proving
// the file is executable, vm_mmap works over trans_cb, and the program runs.
// Also checks exec of a copy on the root ramfs. Verdict via exit code + output.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun exec.mjs   (SHOT n/a)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8205);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => { if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message); });
await page.goto(`http://localhost:${port}/scripts/linux-demo/index.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[exec] init err:", initErr); await browser.close(); stop(); process.exit(1); }

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) { console.log("[exec] INCONCLUSIVE — boot panic (#118); re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) { booted = true; break; }
}
if (!booted) { console.log("[exec] no prompt"); await browser.close(); stop(); process.exit(1); }

const run = async (cmd, ms = 4000) => { await send(cmd + "\n"); await sleep(ms); };
// busybox is multi-call: invoked as "echo" it runs the echo applet → clean output.
await run("cp /bin/busybox /echo; /echo RAMFS_MARK_42; echo R_RAM=$?");
await run("cp /bin/busybox /mnt/pc/Home/echo 2>&1; ls -l /mnt/pc/Home/echo 2>&1");
await run("/mnt/pc/Home/echo VFS_MARK_99 2>&1; echo R_VFS=$?", 5000);

const b = await buf();
const exit = (re) => { const m = b.match(re); return m ? m[1] : "?"; };
const outLine = (mark) => new RegExp("^" + mark + "\\s*$", "m").test(b);
const xbit = /-rwxr-xr-x\s.*\/mnt\/pc\/Home\/echo/.test(b) || /-rwx.*echo/.test(b);

let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
check(exit(/\bR_RAM=(\d+)/) === "0" && outLine("RAMFS_MARK_42"), "exec a program from ramfs (arbitrary path)");
check(xbit, "VFS file reports executable (0755) over 9P");
check(exit(/\bR_VFS=(\d+)/) === "0" && outLine("VFS_MARK_99"), "exec a program from the 9P VFS (/mnt/pc)");

await browser.close();
stop();
console.log("\n[exec] " + (pass ? "PASS" : "FAIL") + " — host-instantiated exec of an arbitrary program (ramfs + 9P VFS)");
process.exit(pass ? 0 : 1);
