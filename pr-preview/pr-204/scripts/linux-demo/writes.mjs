// writes.mjs — headless test for Phase B writes (ticket #74): Linux writing
// files to pc's real VFS over 9P. Boots over the real js/vfs (realvfs.html),
// writes/overwrites/appends a file from inside Linux with shell redirection
// (`>`/`>>` — builtins, no fork, so unaffected by the #108 do_exit panic), and
// asserts the bytes round-trip by reading them back through vfs.readBlob on the
// host side.
//
// Setup (once):  cd scripts/linux-demo && bun install
// Run:           PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun writes.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8185);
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
if (initErr) { console.log("[writes] FAIL — init error:", initErr); await browser.close(); stop(); process.exit(1); }

const boot = () => page.evaluate(() => window.__boot || "");
const readVfs = (p) => page.evaluate(async (pp) => {
  try { return await (await (await import("/js/vfs/index.js")).readBlob(pp)).text(); }
  catch (e) { return "ERR:" + e.message; }
}, p);

// Wait for a prompt (or bail if the kernel panics on boot — issue #108).
for (let i = 0; i < 45; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  const b = await boot();
  if (/panic/i.test(b)) { console.log("[writes] INCONCLUSIVE — kernel panic on boot (#108); re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) break;
}

const FILE = "/Home/wtest.txt";
async function run(cmd, expect, label) {
  await page.evaluate((c) => window.__sendInput(c), cmd);
  await new Promise((r) => setTimeout(r, 2500));
  const got = await readVfs(FILE);
  const ok = got === expect;
  console.log(`  ${ok ? "ok" : "FAIL"}  ${label}: vfs sees ${JSON.stringify(got)}` + (ok ? "" : ` (expected ${JSON.stringify(expect)})`));
  return ok;
}

let pass = true;
pass = (await run("echo hello-from-linux > " + "/mnt/pc" + FILE + "\n", "hello-from-linux\n", "write")) && pass;
pass = (await run("echo hi > /mnt/pc" + FILE + "\n", "hi\n", "overwrite (O_TRUNC)")) && pass;
pass = (await run("echo more >> /mnt/pc" + FILE + "\n", "hi\nmore\n", "append")) && pass;

await browser.close();
stop();
console.log("\n[writes] " + (pass ? "PASS" : "FAIL") + " — Linux → pc VFS write/overwrite/append over 9P");
process.exit(pass ? 0 : 1);
