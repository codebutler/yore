// exec-cc.mjs — #139 Layer 3 "Step C": prove a Nix builder compiles a C program
// from source in-guest using the `cc` wrapper (clang.wasm + wasm-ld.wasm +
// cc-sysroot.cpio, vendored under vendor/linux-wasm/ and served lazily over the
// guest-tools 9P export, exactly as the Linux app wires them in kernel-service.js;
// pc-init drops `cc` on PATH). Boots exec-cc.html, sets up a local Nix store, and
// `nix build`s a derivation whose builder runs `cc -O2 -o $out/bin/prog hello.c`,
// then runs the freshly-built wasm32 binary.
//
// Run:  CHROME_BIN=/usr/bin/chromium-browser bun exec-cc.mjs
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
installDebugCapture(page, "exec-cc");
await page.goto(`http://localhost:${port}/scripts/linux-demo/exec-cc.html`, {
  waitUntil: "domcontentloaded",
});
await page
  .waitForFunction(() => window.__ready || window.__err, null, { timeout: 60000 })
  .catch(() => {});

const initErr = await page.evaluate(() => window.__err);
if (initErr) {
  console.log("[exec-cc] init err:", initErr);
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
    console.log("[exec-cc] INCONCLUSIVE — boot panic; re-run");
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
  console.log("[exec-cc] no prompt\n" + (await buf()).slice(-600));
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
const conf =
  [
    "experimental-features = nix-command flakes",
    "build-users-group =",
    "sandbox = false",
    "filter-syscalls = false",
    "system = wasm32-linux",
  ].join("\\n") + "\\n";
await run(
  "mkdir -p /nix/store /nix/var/nix/db /etc/nix /dev/pts; mount -t devpts devpts /dev/pts 2>&1; printf '" +
    conf +
    "' > /etc/nix/nix.conf; cp /mnt/pc/Home/hello.c /root/hello.c; echo SETUP=$?",
  "SETUP=\\d",
  30,
);
const expr = `derivation { name = "ccprog"; system = "wasm32-linux"; builder = "/bin/sh"; args = [ "/mnt/pc/Home/build.sh" ]; }`;
await run(
  `/bin/nix build --impure --no-link --print-out-paths --expr '${expr}' 2>&1 | tail -16; echo R_BUILD=$?`,
  "R_BUILD=\\d",
  300,
);
await run(
  "O=$(ls -d /nix/store/*-ccprog 2>/dev/null | head -1); chmod +x $O/bin/prog; $O/bin/prog; echo R_RUN=$?",
  "R_RUN=\\d",
  60,
);

const b = await buf();
let pass = true;
const check = (cond, label) => {
  pass = pass && cond;
  console.log(`  ${cond ? "ok " : "XX "} ${label}`);
};
check(/CC_STDENV_OK/.test(b), "the Nix builder ran `cc` to compile + link C from source");
check(/\/nix\/store\/\w+-ccprog\b/.test(b), "the build registered an output in the store");
check(/built-by-cc-via-nix/.test(b), "the nix-built wasm32 binary runs and prints its output");
check((b.match(/\bR_RUN=(\d+)/) || [])[1] === "0", "the built binary exited 0");

console.log(
  "\n[exec-cc] " +
    (pass ? "PASS" : "FAIL") +
    " — Nix builds a C program from source in-guest via cc",
);
await browser.close();
stop();
process.exit(pass ? 0 : 1);
