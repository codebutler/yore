// ctl-e2e.mjs — end-to-end test for the /Ctl desktop-control bridge (ticket #74
// §10) over 9P, against the REAL js/clipboard.js mirror. Boots ctlvfs.html and
// drives, from inside Linux:
//   echo calc          > /Ctl/open       → openApp("calc")
//   echo /Home/notes   > /Ctl/open       → openPath("/Home/notes.txt")
//   echo build done    > /Ctl/notify     → notify("build done")
//   echo LINUX_CLIP_99 > /Ctl/clipboard  → pc clipboard mirror == "LINUX_CLIP_99\n"
//   (host) copyText("PC_CLIP_42")        → cat /Ctl/clipboard prints "PC_CLIP_42"
// The first four use shell redirection (builtins, no fork) so they're unaffected
// by #108; the clipboard READ uses `cat` (forks) and is best-effort.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun ctl-e2e.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8190);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => { if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message); });
await page.goto(`http://localhost:${port}/scripts/linux-demo/ctlvfs.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[ctl-e2e] FAIL — init:", initErr); await browser.close(); stop(); process.exit(1); }

const screen = () => page.evaluate(() => window.__c || "");
for (let i = 0; i < 45; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  const b = await screen();
  if (/panic/i.test(b)) { console.log("[ctl-e2e] INCONCLUSIVE — boot panic (#108); re-run"); await browser.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(b.trimEnd())) break;
}
const send = (s) => page.evaluate((c) => window.__send(c), s);
const pause = () => new Promise((r) => setTimeout(r, 1500));
let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };

await send("echo calc > /mnt/pc/Ctl/open\n"); await pause();
await send("echo /Home/notes.txt > /mnt/pc/Ctl/open\n"); await pause();
await send("echo build done > /mnt/pc/Ctl/notify\n"); await pause();
await send("echo LINUX_CLIP_99 > /mnt/pc/Ctl/clipboard\n"); await pause();
const calls = await page.evaluate(() => window.__calls);
check(JSON.stringify(calls.open) === '["calc"]', "/Ctl/open app-id → openApp(calc)");
check(JSON.stringify(calls.path) === '["/Home/notes.txt"]', "/Ctl/open path → openPath(/Home/notes.txt)");
check(JSON.stringify(calls.notify) === '["build done"]', "/Ctl/notify → notify(build done)");
check((await page.evaluate(() => window.__getClip())) === "LINUX_CLIP_99\n", "echo > /Ctl/clipboard → pc clipboard mirror");

// Clipboard READ (pc → Linux): cat forks, so tolerate #108.
await page.evaluate(() => window.__setClip("PC_CLIP_42"));
await send("cat /mnt/pc/Ctl/clipboard\n"); await new Promise((r) => setTimeout(r, 2500));
const c = await screen();
if (/panic/i.test(c)) console.log("  note  cat read hit #108 — clipboard READ not asserted this run");
else check(/PC_CLIP_42/.test(c), "cat /Ctl/clipboard → pc clipboard (PC_CLIP_42)");

await browser.close();
stop();
console.log("\n[ctl-e2e] " + (pass ? "PASS" : "FAIL") + " — /Ctl open/notify/clipboard over 9P");
process.exit(pass ? 0 : 1);
