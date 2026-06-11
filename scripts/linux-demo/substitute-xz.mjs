// substitute-xz.mjs — Phase E/N2 end-to-end with the REAL binary-cache wire
// format: a program runs from a /nix/store path whose NAR was xz-compressed
// (`Compression: xz`), decompressed in-browser by the vendored liblzma-wasm.
//
// This .mjs runs in bun, so it does the one thing the browser can't: build
// cbhello's NAR and xz-compress it with the system `xz`. It then injects the
// narinfo + the .xz bytes into substitute-xz.html (window.__fixture), which runs
// the substituter with the xz decompressor, mounts the store at /nix, and execs.
// A clean run proves liblzma-wasm decoded a real `nar.xz` and the integrity
// checks (FileHash over the .xz, NarHash over the NAR) both held.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun substitute-xz.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { encodeNar, filesToNode } from "../../js/linux/nar.js";
import { narHash } from "../../js/linux/nix-substitute.js";
import { nixBase32Encode } from "../../js/linux/nix-base32.js";
import { fingerprint } from "../../js/linux/nix-signature.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");

// Pipe bytes through `xz -9 -c` (the system compressor — only available here in
// the test harness, not the browser).
function xzCompress(bytes) {
  return new Promise((res, rej) => {
    const p = spawn("xz", ["-9", "-c"]);
    const chunks = [];
    p.stdout.on("data", (d) => chunks.push(d));
    p.on("error", rej);
    p.on("close", (code) =>
      code === 0 ? res(new Uint8Array(Buffer.concat(chunks))) : rej(new Error("xz exit " + code)),
    );
    p.stdin.write(Buffer.from(bytes));
    p.stdin.end();
  });
}

// Build the cbhello NAR, xz-compress it, and assemble the narinfo fixture.
const prog = new Uint8Array(readFileSync(resolve(here, "cbhello/cbhello.wasm")));
const nar = encodeNar(filesToNode({ "bin/cbhello": prog }, (p) => p.startsWith("bin/")));
const xz = await xzCompress(nar);
const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", nar));
const storeDir = nixBase32Encode(digest.subarray(0, 20)) + "-cbhello-1.0";
const storePath = "/nix/store/" + storeDir;
const url = "nar/" + storeDir + ".nar.xz";
const narHashStr = await narHash(nar);

// Sign the narinfo with a throwaway Ed25519 key — exactly as a binary cache
// signs its paths. The page pins the matching public key and the substituter
// must verify the Sig before trusting the path (the full trusted-cache model).
const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const pub = btoa(
  String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))),
);
const keyName = "cb-demo-1";
const fp = fingerprint({ storePath, narHash: narHashStr, narSize: nar.length, references: [] });
const sigBytes = new Uint8Array(
  await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, new TextEncoder().encode(fp)),
);
const trustedKey = keyName + ":" + pub;
const narinfo =
  [
    "StorePath: " + storePath,
    "URL: " + url,
    "Compression: xz",
    "FileHash: " + (await narHash(xz)),
    "FileSize: " + xz.length,
    "NarHash: " + narHashStr,
    "NarSize: " + nar.length,
    "References: ",
    "Sig: " + keyName + ":" + btoa(String.fromCharCode(...sigBytes)),
  ].join("\n") + "\n";
const fixture = { storeDir, url, narinfo, xzB64: Buffer.from(xz).toString("base64"), trustedKey };
console.log(`[substitute-xz] NAR ${nar.length} B → xz ${xz.length} B; signed; store ${storeDir}`);

const port = Number(process.env.PORT || 8210);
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
}, fixture);
await page.goto(`http://localhost:${port}/scripts/linux-demo/substitute-xz.html`, {
  waitUntil: "domcontentloaded",
});
await page
  .waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 })
  .catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) {
  console.log("[substitute-xz] init err:", initErr);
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
    console.log("[substitute-xz] INCONCLUSIVE — boot panic (#118); re-run");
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
  console.log("[substitute-xz] no prompt");
  await browser.close();
  stop();
  process.exit(1);
}

const sub = await page.evaluate(() => window.__substituted);
// storePath (declared above) is the same value the page resolved (sub.storePath).
console.log("[substitute-xz] substituted from xz:", sub.xzBytes, "B compressed →", storePath);
const run = async (cmd, ms = 4500) => {
  await send(cmd + "\n");
  await sleep(ms);
};
await run(
  "mkdir -p /nix; mount -t 9p -o trans=cb,version=9p2000.L,msize=65536,aname=nix cb /nix; echo M_NIX=$?",
  3500,
);
await run("ls -l " + storePath + "/bin/cbhello 2>&1");
await run(storePath + "/bin/cbhello from-xz-cache 2>&1; echo R_PROG=$?", 5000);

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
check(
  sub.compression === "xz" && sub.xzBytes > 0,
  "served as Compression: xz (real binary-cache wire format)",
);
check(sub.signed === true, "narinfo Sig verified under the pinned Ed25519 trusted key");
check(sub.count === 1, "substituter realized the closure from the xz cache");
check(exit(/\bM_NIX=(\d+)/) === "0", "xz-substituted /nix store mounts over 9P");
check(/-rwxr-xr-x\s.*cbhello/.test(b), "decompressed binary is present + executable over 9P");
check(outLine(/^hello from cbhello/m), "program runs from the xz-substituted /nix/store path");
check(outLine(/^argv\[1\]=from-xz-cache$/m), "argv passed through to the decompressed program");
check(exit(/\bR_PROG=(\d+)/) === "0", "decompressed program exits 0");

console.log("\n=== tail ===\n" + b.split("\n").slice(-16).join("\n"));
await browser.close();
stop();
console.log(
  "\n[substitute-xz] " +
    (pass ? "PASS" : "FAIL") +
    " — N2: a program runs from an xz-compressed /nix/store path substituted + decompressed in-browser",
);
process.exit(pass ? 0 : 1);
