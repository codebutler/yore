// substitute-http.mjs — Phase E/N2-proper end-to-end, the FULL real loop:
// PRODUCE a real binary cache on disk (nixcache/produce.mjs — signed + xz,
// cache.nixos.org layout) → SERVE it over HTTP (the dev-server) → the guest
// INSTALLS a program from it: fetch narinfo + nar.xz over HTTP, verify the
// Ed25519 Sig under the pinned cache key, decompress xz in-browser, check
// FileHash + NarHash, lay into /nix, mount, run. No in-memory fixtures — real
// artifacts over the wire.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun substitute-http.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { rm, readFile } from "node:fs/promises";
import { produceCache } from "./nixcache/produce.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8211);

// 1. Produce a REAL signed/xz binary cache under a dev-server-served path.
const servedDir = resolve(here, "nixcache/served");
await rm(servedDir, { recursive: true, force: true });
const prog = new Uint8Array(await readFile(resolve(here, "cbhello/cbhello.wasm")));
const { trustedKey, paths } = await produceCache(
  [{ name: "cbhello", version: "1.0", files: { "bin/cbhello": prog } }],
  { outDir: servedDir },
);
const storeDir = paths[0].storeDir;
const cacheBaseUrl = `http://localhost:${port}/scripts/linux-demo/nixcache/served/`;
console.log(`[substitute-http] produced signed+xz cache; storeDir ${storeDir}`);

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
page.on("pageerror", (e) => {
  if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message);
});
await page.addInitScript((fx) => {
  window.__fixture = fx;
}, { cacheBaseUrl, trustedKey, storeDir });
await page.goto(`http://localhost:${port}/scripts/linux-demo/substitute-http.html`, {
  waitUntil: "domcontentloaded",
});
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) {
  console.log("[substitute-http] init err:", initErr);
  await browser.close();
  stop();
  process.exit(1);
}

const buf = () => page.evaluate(() => window.__boot || "");
const send = (s) => page.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let booted = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const b = await buf();
  if (/panic/i.test(b)) {
    console.log("[substitute-http] INCONCLUSIVE — boot panic (#118); re-run");
    await browser.close();
    stop();
    process.exit(2);
  }
  if (/[#$]\s*$/.test(b.trimEnd())) {
    booted = true;
    break;
  }
}
if (!booted) {
  console.log("[substitute-http] no prompt");
  await browser.close();
  stop();
  process.exit(1);
}

const sub = await page.evaluate(() => window.__substituted);
const storePath = sub.storePath;
console.log("[substitute-http] installed from HTTP cache →", storePath);
const run = async (cmd, ms = 4500) => {
  await send(cmd + "\n");
  await sleep(ms);
};
await run(
  "mkdir -p /nix; mount -t 9p -o trans=cb,version=9p2000.L,msize=65536,aname=nix cb /nix; echo M_NIX=$?",
  3500,
);
await run("ls -l " + storePath + "/bin/cbhello 2>&1");
await run(storePath + "/bin/cbhello from-http-cache 2>&1; echo R_PROG=$?", 5000);

const b = await buf();
const exit = (re) => {
  const m = b.match(re);
  return m ? m[1] : "?";
};
const outLine = (re) => re.test(b);

let pass = true;
const check = (cond, label) => {
  console.log(`  ${cond ? "ok " : "FAIL"} ${label}`);
  pass = cond && pass;
};
check(sub.over === "http", "installed from a real on-disk binary cache fetched over HTTP");
check(sub.count === 1, "substituter realized the closure from the HTTP cache");
check(exit(/\bM_NIX=(\d+)/) === "0", "installed /nix store mounts over 9P");
check(/-rwxr-xr-x\s.*cbhello/.test(b), "installed binary is present + executable over 9P");
check(outLine(/^hello from cbhello/m), "program runs from the HTTP-installed /nix/store path");
check(outLine(/^argv\[1\]=from-http-cache$/m), "argv passed through to the installed program");
check(exit(/\bR_PROG=(\d+)/) === "0", "installed program exits 0");

console.log("\n=== tail ===\n" + b.split("\n").slice(-16).join("\n"));
await browser.close();
stop();
console.log(
  "\n[substitute-http] " +
    (pass ? "PASS" : "FAIL") +
    " — N2: a program installs from a real signed+xz binary cache over HTTP and runs",
);
process.exit(pass ? 0 : 1);
