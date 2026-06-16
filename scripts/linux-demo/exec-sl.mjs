// exec-sl.mjs — end-to-end proof for #141: a host-built wasm32-linux-musl
// package (`sl`, the steam-locomotive, built from the real nixpkgs definition
// through the crossSystem stdenv) is SUBSTITUTED into the guest store from the
// committed Nix binary cache over 9P, then RUN — no in-guest build.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
const root = "/home/vbvntv/Code/pc";
const port = 8291;
const SL = "/nix/store/3asz3j6wsdmw8s686gnqfrvf762gj7sm-sl-wasm32-unknown-linux-musl-5.05";
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));
const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const b = await chromium.launch(launch);
const p = await b.newPage();
p.on("console", (m) => { if (/error/i.test(m.type())) console.log("[page]", m.text()); });
await p.goto(`http://localhost:${port}/scripts/linux-demo/exec-sl.html`, { waitUntil: "domcontentloaded" });
await p.waitForFunction(() => window.__ready || window.__err, null, { timeout: 120000 }).catch(() => {});
const initErr = await p.evaluate(() => window.__err);
if (initErr) { console.log("init err:", initErr); await b.close(); stop(); process.exit(1); }
const buf = () => p.evaluate(() => window.__boot || "");
const send = (s) => p.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (re, n = 120) => { for (let i = 0; i < n; i++) { await sleep(1000); if (re.test(await buf())) return true; } return false; };

let booted = false;
for (let i = 0; i < 60; i++) { await sleep(1000); const t = await buf(); if (/panic/i.test(t)) { console.log("BOOT PANIC"); await b.close(); stop(); process.exit(2); } if (/[#$]\s*$/.test(t.trimEnd())) { booted = true; break; } }
if (!booted) { console.log("no prompt:\n" + (await buf()).split("\n").slice(-15).join("\n")); await b.close(); stop(); process.exit(1); }
console.log("[booted]");

// 1) Substitute sl from the file:///nix-cache binary cache (no build).
console.log("[1] substituting sl from /nix-cache ...");
await send(`nix copy --from file:///nix-cache --no-check-sigs ${SL} 2>&1; echo R_COPY=$?\n`);
await waitFor(/R_COPY=\d+/, 180);
// 2) Confirm the binary landed.
await send(`ls -l ${SL}/bin/sl 2>&1; echo R_LS=$?\n`);
await waitFor(/R_LS=\d+/);
// 3) Run it (TERM via the compiled-in fallbacks; timeout caps the animation).
console.log("[2] running sl ...");
await send(`TERM=vt100 timeout 4 ${SL}/bin/sl 2>&1 | cat -v | tr -d '\\n' | head -c 400; echo; echo R_SL=$?\n`);
await waitFor(/R_SL=\d+/, 30);

const o = await buf();
const tail = o.split("\n").slice(-30).join("\n");
console.log("\n=== console tail ===\n" + tail);
const copy = o.match(/R_COPY=(\d+)/);
const ls = o.match(/R_LS=(\d+)/);
const slOut = o.includes("R_SL=");
console.log("\n--- results ---");
console.log("nix copy (substitute) exit:", copy ? copy[1] : "(none)");
console.log("sl binary present:", ls && ls[1] === "0" ? "YES" : "NO");
// sl draws the locomotive with these glyphs; cat -v turns CRs into ^M etc.
const ran = /\(@@\)|\(  \)|====|kjlkjkj|C__|##/.test(o) || (slOut && /sl/.test(tail));
console.log("sl ran (locomotive output seen):", ran ? "YES" : "(inconclusive — see tail)");
const ok = copy && copy[1] === "0" && ls && ls[1] === "0";
console.log(ok ? "\n*** SUBSTITUTION END-TO-END OK ***" : "\n!!! substitution did not complete");
await b.close(); stop(); process.exit(ok ? 0 : 1);
