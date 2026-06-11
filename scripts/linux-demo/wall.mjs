// wall.mjs — headless test for utmp session accounting + wall(1) broadcast
// (the "proper wall fix"): every hvc console boots through getty → login
// (autologin root), which records the session in /var/run/utmp via musl's
// file-backed utmpx (vendor/linux-wasm/patches/musl/). Asserts:
//   1. `who` on console 0 lists root sessions on hvc0/hvc1/hvc2;
//   2. `wall MESSAGE-FILE` from console 0 lands on consoles 1 AND 2.
// (The message goes through a file, not `echo | wall` — pipes-of-builtins
// hit the NOMMU no-fork wall, docs/linux.md "Known limitations".)
//
// Setup (once):  cd scripts/linux-demo && bun install
//                bunx playwright install chromium     # if not already present
// Run:           PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun wall.mjs
//                (SHOT=wall.png to capture a screenshot; CHROME_BIN to override)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8133);

const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message));

const url = `http://localhost:${port}/scripts/linux-demo/wall.html`;
console.log("[run] goto", url);
await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[run] FAIL — init error:", initErr); await browser.close(); stop(); process.exit(1); }

const cons = (i) => page.evaluate((n) => window.__c[n] || "", i);
const send = (i, s) => page.evaluate(({ i, s }) => window["__send" + i](s), { i, s });
// "shell is up" = its prompt appeared. Don't anchor to end-of-buffer: early
// syslog lines (e.g. a login record beating syslogd's /dev/log socket) may
// trail the prompt on the boot console.
const promptSeen = (t) => t.includes("~ #");
const dump = async (msg) => {
  const [c0, c1, c2] = await Promise.all([cons(0), cons(1), cons(2)]);
  console.log("[run] FAIL — " + msg + "\n--c0--\n" + c0 + "\n--c1--\n" + c1 + "\n--c2--\n" + c2);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  await browser.close(); stop(); process.exit(1);
};

// 1. Wait until all three consoles have a shell prompt (getty → autologin →
//    login -f root → sh on each hvc line).
let booted = false;
const bootDeadline = Date.now() + 60000;
while (Date.now() < bootDeadline) {
  await new Promise((r) => setTimeout(r, 1000));
  const [c0, c1, c2] = await Promise.all([cons(0), cons(1), cons(2)]);
  if (promptSeen(c0) && promptSeen(c1) && promptSeen(c2)) { booted = true; break; }
}
if (!booted) await dump("not all consoles reached a prompt");
console.log("[run] all three consoles at a prompt");

// 2. `who` on console 0 must list the sessions login(1) recorded in utmp.
//    (All 8 hvc lines autologin at boot; we assert the three we're driving.)
await send(0, "who\n");
let whoOk = false;
const whoDeadline = Date.now() + 15000;
while (Date.now() < whoDeadline) {
  await new Promise((r) => setTimeout(r, 500));
  const c0 = await cons(0);
  if (/^root\s+hvc0/m.test(c0) && /^root\s+hvc1/m.test(c0) && /^root\s+hvc2/m.test(c0)) { whoOk = true; break; }
}
if (!whoOk) await dump("`who` did not list root sessions on hvc0/hvc1/hvc2 (utmp accounting broken?)");
console.log("[run] `who` lists hvc0/hvc1/hvc2 sessions — utmp accounting works");

// 3. Broadcast from console 0. The marker must NOT be in consoles 1/2 yet.
const MSG = "WALL_BROADCAST_42";
const [pre1, pre2] = await Promise.all([cons(1), cons(2)]);
if (pre1.includes(MSG) || pre2.includes(MSG)) await dump("marker leaked before wall ran");
await send(0, `echo ${MSG} > /tmp/m && wall /tmp/m\n`);

// 4. The message must land on consoles 1 AND 2 (and 0 — wall hits every tty).
let walled = false;
const wallDeadline = Date.now() + 20000;
while (Date.now() < wallDeadline) {
  await new Promise((r) => setTimeout(r, 500));
  const [c1, c2] = await Promise.all([cons(1), cons(2)]);
  if (c1.includes(MSG) && c2.includes(MSG)) { walled = true; break; }
}
if (!walled) await dump("wall message did not reach the other consoles");

if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
await browser.close();
stop();
console.log("\n[run] PASS — wall(1) broadcast from hvc0 reached hvc1 + hvc2 (utmp-backed)");
process.exit(0);
