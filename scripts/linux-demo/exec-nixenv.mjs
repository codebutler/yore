// exec-nixenv.mjs — install-by-name (#141): real `nix-env -iA sl` against a
// host-built Nix package index, substituting sl from the binary cache, then run
// it from the profile. (Reuses exec-sl.html, which boots with guestTools=nix +
// nixCache=the sl binary cache.)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { installDebugCapture } from "./debug.mjs";
const root = "/home/vbvntv/Code/pc";
const port = 8304;
const SL = "/nix/store/3asz3j6wsdmw8s686gnqfrvf762gj7sm-sl-wasm32-unknown-linux-musl-5.05";
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));
const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const b = await chromium.launch(launch);
const p = await b.newPage();
installDebugCapture(p, "exec-nixenv");
await p.goto(`http://localhost:${port}/scripts/linux-demo/exec-sl.html`, { waitUntil: "domcontentloaded" });
await p.waitForFunction(() => window.__ready || window.__err, null, { timeout: 120000 }).catch(() => {});
if (await p.evaluate(() => window.__err)) { console.log("init:", await p.evaluate(() => window.__err)); await b.close(); stop(); process.exit(1); }
const buf = () => p.evaluate(() => window.__boot || "");
const send = (s) => p.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = async (cmd, marker, n = 200) => {
  const mark = (await buf()).length;
  await send(cmd + "\n");
  for (let i = 0; i < n; i++) { await sleep(1000); if (new RegExp(marker).test((await buf()).slice(mark))) break; }
  return (await buf()).slice(mark).replace(/\r/g, "");
};

let booted = false;
for (let i = 0; i < 60; i++) { await sleep(1000); const t = await buf(); if (/panic/i.test(t)) { console.log("PANIC"); await b.close(); stop(); process.exit(2); } if (/[#$]\s*$/.test(t.trimEnd())) { booted = true; break; } }
if (!booted) { console.log("no prompt"); await b.close(); stop(); process.exit(1); }
console.log("[booted]");

// Pre-populate the store from the cache FIRST (least memory pressure — the
// substitution's NOMMU 9P read is sensitive to it), so nix-env's install is a
// profile build over an already-present closure.
const cp = await run(`nix copy --from file:///nix-cache --no-check-sigs ${SL} 2>&1; echo CRC=$?`, "CRC=\\d+", 240);
console.log("[pre-copy]", (cp.match(/CRC=(\d+)/) || [])[1] === "0" ? "store populated OK" : "copy issue:\n" + cp.split("\n").slice(-6).join("\n"));
// nix is a multi-call binary; expose the nix-env entry point.
await run("ln -sf /opt/bin/nix /bin/nix-env; echo OK_LN", "OK_LN");
// The real-Nix name→package index: `sl` → a derivation-shaped attrset whose
// outPath is the host-built store path. nix-env -iA identifies installables by
// `type = "derivation"` + outPath, so this is what makes the name installable
// without re-evaluating nixpkgs in the guest.
await run(`printf '%s' '{ sl = { type = "derivation"; name = "sl-5.05"; system = "wasm32-linux"; outputName = "out"; outPath = builtins.storePath ${SL}; }; }' > /root/pc-pkgs.nix; cat /root/pc-pkgs.nix; echo OK_IDX`, "OK_IDX");
console.log("[index written]");
// Install BY NAME — evaluates the index, resolves sl (now present), builds the profile.
const inst = await run(`nix-env -iA sl -f /root/pc-pkgs.nix 2>&1; echo IRC=$?`, "IRC=\\d+", 300);
console.log("\n=== nix-env -iA sl ===\n" + inst.split("\n").slice(-14).join("\n"));
const irc = (inst.match(/IRC=(\d+)/) || [])[1];
// Where did the name resolve to on PATH?
const prof = await run(`ls -l /root/.nix-profile/bin/ 2>&1; readlink -f /root/.nix-profile/bin/sl 2>&1; echo PRC=$?`, "PRC=\\d+");
console.log("\n=== profile ===\n" + prof.split("\n").slice(-8).join("\n"));

console.log("\n--- results ---");
console.log("nix-env -iA sl exit:", irc ?? "(none)");
const onPath = /\.nix-profile\/bin\/sl/.test(prof) && /\/nix\/store\/\S*sl-wasm32/.test(prof);
console.log("sl on profile PATH → store:", onPath ? "YES" : "NO");
const ok = irc === "0" && onPath;
console.log(ok ? "\n*** sl INSTALLED BY NAME (nix-env -iA sl) ***" : "\n(see output above)");
await b.close(); stop(); process.exit(ok ? 0 : 1);
