// smoke.mjs — combined boot-once smoke test (issue #129, proposal 4).
//
// Each headless .mjs test pays a 30–60s kernel boot; this script boots the
// vendored kernel ONCE (over the real js/vfs, realvfs.html) and runs the
// cheap per-boot assertions in sequence:
//   1. boot + 9P mount over trans_cb (run.mjs's core checks)
//   2. read path: seeded file comes back via `cat` inside Linux
//   3. write path: `>` / O_TRUNC overwrite / `>>` append round-trip to the
//      real VFS (writes.mjs's checks)
//   4. `ls` of the written file (directory read-back over 9P)
//
// Tests needing a different harness page (multi-tty routing, /Ctl, exec,
// /nix) stay separate — they boot different HTML fixtures.
//
// Setup (once):  cd scripts/linux-demo && bun install
// Run:           PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun smoke.mjs
//                (SHOT=out.png for a screenshot; CHROME_BIN to override)
// Exit codes: 0 pass, 1 fail, 2 inconclusive (boot panic — re-run).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8141);

const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => { if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message); });

await page.goto(`http://localhost:${port}/scripts/linux-demo/realvfs.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[smoke] FAIL — init error:", initErr); await browser.close(); stop(); process.exit(1); }

const boot = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const readVfs = (p) => page.evaluate(async (pp) => {
  try { return await (await (await import("/js/vfs/index.js")).readBlob(pp)).text(); }
  catch (e) { return "ERR:" + e.message; }
}, p);

// ── 1. Boot once, wait for a shell prompt (bail on a boot panic — re-run). ──
for (let i = 0; i < 45; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  const b = await boot();
  if (/panic/i.test(b)) { console.log("[smoke] INCONCLUSIVE — kernel panic on boot; re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) break;
}

let pass = true;
const check = (ok, label, extra = "") => {
  console.log(`  ${ok ? "ok" : "FAIL"}  ${label}${extra}`);
  pass = pass && ok;
};

const b0 = await boot();
check(/9pnet: Installing 9P2000 support/.test(b0), "9P core registered");
check(!/9p mount failed/.test(b0), "/mnt/pc mounted (trans=cb)");
check(/[#$]\s*$/.test(b0.trimEnd()), "shell prompt reached");

// Poll the console transcript for a pattern (commands can take a few seconds
// to echo back through the hvc console — a fixed sleep is flaky).
async function waitForOutput(re, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (re.test(await boot())) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// ── 2. Read path: seeded VFS file is visible inside Linux. ──
await send("cat /mnt/pc/Home/pc-9p-proof.txt\n");
check(await waitForOutput(/written by pc's vfs\.write/), "cat reads a real-VFS file over 9P");

// ── 3. Write path: write / overwrite / append round-trip to the host VFS. ──
const FILE = "/Home/smoke-wtest.txt";
async function writeCheck(cmd, expect, label) {
  await send(cmd);
  await new Promise((r) => setTimeout(r, 2500));
  const got = await readVfs(FILE);
  check(got === expect, label, got === expect ? "" : `: vfs sees ${JSON.stringify(got)} (expected ${JSON.stringify(expect)})`);
}
await writeCheck(`echo hello-from-linux > /mnt/pc${FILE}\n`, "hello-from-linux\n", "write");
await writeCheck(`echo hi > /mnt/pc${FILE}\n`, "hi\n", "overwrite (O_TRUNC)");
await writeCheck(`echo more >> /mnt/pc${FILE}\n`, "hi\nmore\n", "append");

// ── 4. Directory read-back: the new file shows in ls. ──
await send("ls /mnt/pc/Home\n");
check(await waitForOutput(/smoke-wtest\.txt/), "ls lists the written file");

if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
if (!pass) console.log("\n── console transcript (tail) ──\n" + (await boot()).slice(-2000));
await browser.close();
stop();
console.log("\n[smoke] " + (pass ? "PASS" : "FAIL") + " — one boot: mount + read + write + ls over 9P");
process.exit(pass ? 0 : 1);
