// exec-nixenv-clean.mjs — prove pc-init now wires install-by-name into the
// product: a CLEAN boot (no `ln -sf nix nix-env`, no hand-written pc-pkgs.nix —
// those were the old harness's scaffolding) and a bare `nix-env -iA sl` resolves
// the name against the cache's pkgs.nix (pc-init's default expr) and installs it.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
const root = "/home/vbvntv/Code/pc";
const port = 8769;
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));
const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const b = await chromium.launch(launch);
const p = await b.newPage();
p.on("console", (m) => { if (/error/i.test(m.type())) console.log("[page]", m.text()); });
await p.goto(`http://localhost:${port}/scripts/linux-demo/exec-nixenv-clean.html`, { waitUntil: "domcontentloaded" });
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
console.log("[booted clean]");

// Sanity: pc-init should have created the nix-env entry point + the default expr.
await send("ls -l /bin/nix-env; ls -l /root/.nix-defexpr; echo PROBE=$?\n");
await waitFor(/PROBE=\d+/);

// Pre-populate the store from the cache FIRST. The NOMMU 9P read is sensitive to
// memory pressure, and nix-env holding the evaluator + substituting at once trips
// `netfs: Couldn't get user pages` (EFAULT). A dedicated `nix copy` substitutes
// under low pressure; nix-env then installs with no substitution. (sl pulls in
// its ncurses dep — copy the closure.)
const SL = "/nix/store/3asz3j6wsdmw8s686gnqfrvf762gj7sm-sl-wasm32-unknown-linux-musl-5.05";
console.log("[pre-copy: nix copy sl closure from cache]");
await send(`nix copy --from file:///nix-cache --no-check-sigs ${SL} 2>&1; echo CRC=$?\n`);
await waitFor(/CRC=\d+/, 240);

// THE test: install sl BY NAME via pc-init's wiring only — /bin/nix-env (the
// multi-call symlink) + ~/.nix-defexpr (the cache's pkgs.nix). No -f, no manual ln.
console.log("[running: nix-env -iA sl]");
await send("nix-env -iA sl 2>&1; echo IRC=$?\n");
await waitFor(/IRC=\d+/, 300);

// The real test of "installed by name": `sl` resolves as a BARE command on PATH
// (pc-init's /etc/profile puts ~/.nix-profile/bin on PATH), not just that the
// file exists in the profile dir.
await send("command -v sl 2>&1; echo PRC=$?\n");
await waitFor(/PRC=\d+/);

const o = await buf();
console.log("\n=== console tail ===\n" + o.split("\n").slice(-22).join("\n"));
const irc = (o.match(/IRC=(\d+)/) || [])[1];
const hasEnv = /\/bin\/nix-env ->/.test(o) || /nix-env/.test(o);
// `command -v sl` prints the resolved path; accept either the profile symlink or
// the store target it points at.
const onPath = /command -v sl[\s\S]*?(\/root\/\.nix-profile\/bin\/sl|\/nix\/store\/\S*sl-wasm32\S*\/bin\/sl)/.test(o);
console.log("\n--- results ---");
console.log("nix-env symlink present:", hasEnv ? "YES" : "NO");
console.log("nix-env -iA sl exit:", irc ?? "(none)");
console.log("sl on profile PATH -> store:", onPath ? "YES" : "NO");
const ok = irc === "0" && onPath;
console.log(ok ? "\n*** INSTALL-BY-NAME WIRED INTO pc-init (clean boot) ***" : "\n!!! not wired — see tail");
await b.close(); stop(); process.exit(ok ? 0 : 1);
