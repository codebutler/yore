// exec-make.mjs — #139 Layer 3 (Step B): prove a real `make` (pdpmake,
// vendor/linux-wasm/make.wasm, built by scripts/linux-demo/maketool/build.sh)
// runs in-guest via the production guest-tools path. Boots exec-make.html
// (make.wasm served over the `tools` 9P export, mounted to /opt/bin by pc-init,
// symlinked to /bin/make) and runs a Makefile whose recipe spawns the shell
// (system() -> posix_spawn -> clone(CLONE_VFORK)) and uses $() substitution.
//
// Run:  CHROME_BIN=/usr/bin/chromium-browser bun exec-make.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { installDebugCapture } from "./debug.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8139);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => {
  try {
    server.kill();
  } catch {}
};
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
installDebugCapture(page, "exec-make");
await page.goto(`http://localhost:${port}/scripts/linux-demo/exec-make.html`, {
  waitUntil: "domcontentloaded",
});
await page
  .waitForFunction(() => window.__ready || window.__err, null, { timeout: 60000 })
  .catch(() => {});

const initErr = await page.evaluate(() => window.__err);
if (initErr) {
  console.log("[exec-make] init err:", initErr);
  await browser.close();
  stop();
  process.exit(1);
}

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 60; i++) {
  await sleep(1000);
  const b = (await buf()).trimEnd();
  if (/panic/i.test(b)) {
    console.log("[exec-make] INCONCLUSIVE — boot panic; re-run");
    await browser.close();
    stop();
    process.exit(2);
  }
  if (/[#$]\s*$/.test(b)) {
    booted = true;
    break;
  }
}
if (!booted) {
  console.log("[exec-make] no prompt\n" + (await buf()).slice(-600));
  await browser.close();
  stop();
  process.exit(1);
}

const run = async (cmd, marker, secs = 60) => {
  await send(cmd + "\n");
  for (let i = 0; i < secs; i++) {
    await sleep(1000);
    if (new RegExp(marker).test(await buf())) break;
  }
};
await run("ls -l /bin/make 2>&1; echo R_LS=$?", "R_LS=\\d", 20);
await run(
  "cp /mnt/pc/Home/Makefile /tmp/Makefile && cd /tmp && make 2>&1; echo R_MAKE=$?",
  "R_MAKE=\\d",
  60,
);

const b = await buf();
const outLine = (re) => re.test(b);
let pass = true;
const check = (cond, label) => {
  pass = pass && cond;
  console.log(`  ${cond ? "ok " : "XX "} ${label}`);
};
check(
  /\/opt\/bin\/make/.test(b),
  "/bin/make symlink resolves to the guest-tools mount (/opt/bin/make)",
);
check(
  outLine(/^MAKE_RECIPE_OK=via-cmdsub$/m),
  "make ran a recipe that spawned the shell and used $()",
);
check((b.match(/\bR_MAKE=(\d+)/) || [])[1] === "0", "make exited 0");

console.log(
  "\n[exec-make] " + (pass ? "PASS" : "FAIL") + " — a real make runs in-guest as a guest tool",
);
await browser.close();
stop();
process.exit(pass ? 0 : 1);
