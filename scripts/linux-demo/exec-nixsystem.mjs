// exec-nixsystem.mjs — end-to-end acceptance for the Nix-built userspace:
// boot the served wasm-system closure (overlay /nix) -> activate -> getty ->
// autologin root -> shell, verify the generated /etc/PATH/TERM/overlay, then
// install + run `sl` from the binary cache. Two phases:
//   (A) the Nix userspace boots correctly (this plan's core deliverable)
//   (B) nix-env -iA sl renders (the full #141 loop; needs guest nix + cache)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
const root = "/home/vbvntv/Code/pc";
const port = 8293;
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));
const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const b = await chromium.launch(launch);
const p = await b.newPage();
p.on("console", (m) => { if (/error/i.test(m.type())) console.log("[page]", m.text()); });
await p.goto(`http://localhost:${port}/scripts/linux-demo/exec-nixsystem.html`, { waitUntil: "domcontentloaded" });
await p.waitForFunction(() => window.__ready || window.__err, null, { timeout: 120000 }).catch(() => {});
const initErr = await p.evaluate(() => window.__err);
if (initErr) { console.log("init err:", initErr); await b.close(); stop(); process.exit(1); }
console.log("[store loaded:", await p.evaluate(() => window.__hasStore), "]");

const buf = () => p.evaluate(() => window.__boot || "");
const send = (s) => p.evaluate((c) => window.__sendInput(c), s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (re, n = 120) => { for (let i = 0; i < n; i++) { await sleep(1000); if (re.test(await buf())) return true; } return false; };

// ---- Phase A: boot the Nix userspace -------------------------------------
// /init prints "booting Nix userspace from <sys>" once the served store mounts
// and $sys resolves; then busybox init -> getty -> autologin -> shell.
let booted = false;
for (let i = 0; i < 90; i++) {
  await sleep(1000);
  const t = await buf();
  if (/panic|Kernel panic|Aiee/i.test(t)) { console.log("BOOT PANIC:\n" + t.split("\n").slice(-20).join("\n")); await b.close(); stop(); process.exit(2); }
  if (/[#$]\s*$/.test(t.trimEnd())) { booted = true; break; }
}
const bootLog = await buf();
const sawNixUserspace = /booting Nix userspace from \/nix\/store\/\S+-wasm-system/.test(bootLog);
const sawFallback = /no Nix system found/.test(bootLog);
if (!booted) { console.log("NO PROMPT. tail:\n" + bootLog.split("\n").slice(-25).join("\n")); await b.close(); stop(); process.exit(1); }
console.log("[booted]  nix-userspace marker:", sawNixUserspace ? "YES" : "NO", " fallback:", sawFallback ? "YES" : "no");

// Probe the environment the Nix userspace should have set up.
await send(`echo MNT_START; grep -E ' /nix ' /proc/mounts; echo MNT_END\n`);
await waitFor(/MNT_END/, 20);
await send(`echo "T=[$TERM]"; echo "P=[$PATH]"; echo "LS="; ls -l /etc/passwd; echo "SW="; readlink /run/current-system/sw; echo PROBE_DONE\n`);
await waitFor(/PROBE_DONE/, 20);
// busybox `ls` colorizes on a tty, wrapping names in ANSI SGR codes
// (…/etc/passwd\x1b[m -> …); strip them so the structural checks below match.
const env = (await buf()).replace(/\x1b\[[0-9;]*m/g, "");
const overlayOnNix = /overlay .* \/nix |[^ ]*overlay[^ ]* \/nix/.test(env) || / \/nix .*overlay/.test(env);
const termOk = /T=\[xterm-256color\]/.test(env);
const pathOk = /P=\[[^\]]*\/run\/current-system\/sw\/bin/.test(env);
const etcSymlink = /\/etc\/passwd -> /.test(env);

// ---- Phase B: install + run sl in the Nix userspace ----------------------
// sl is an ncurses program: it draws the locomotive with cursor-addressed writes
// straight to the tty, so we run it directly (NOT piped — a pipe makes sl hang on
// the non-tty) and scan the console buffer for the engine's distinctive art. It
// animates the train across the screen and exits on its own.
const SL_SIG = /=\| *o *\|=|\(_\)---|_D _\||\|\/-=\|___\|/;
console.log("[B] nix-env -iA sl ...");
await send(`nix-env -iA sl 2>&1 | tail -3; echo R_ENV=$?\n`);
const gotEnv = await waitFor(/R_ENV=\d+/, 240);
let ranSl = false, slMethod = "none";
if (gotEnv && /R_ENV=0/.test(await buf())) {
  slMethod = "nix-env";
  await send(`TERM=xterm-256color sl; echo R_SL=$?\n`);
  await waitFor(new RegExp(SL_SIG.source + "|R_SL="), 30);
  await sleep(2000);
  ranSl = SL_SIG.test(await buf());
}
if (!ranSl) {
  // fallback: substitute directly + run by store path (the proven exec-sl path)
  console.log("[B-fallback] nix copy + run by store path ...");
  const SL = "/nix/store/3asz3j6wsdmw8s686gnqfrvf762gj7sm-sl-wasm32-unknown-linux-musl-5.05";
  await send(`nix copy --from file:///nix-cache --no-check-sigs ${SL} 2>&1 | tail -2; echo R_COPY=$?\n`);
  await waitFor(/R_COPY=\d+/, 240);
  await send(`TERM=xterm-256color ${SL}/bin/sl; echo R_SL2=$?\n`);
  await waitFor(new RegExp(SL_SIG.source + "|R_SL2="), 30);
  await sleep(2000);
  if (SL_SIG.test(await buf())) { ranSl = true; slMethod = "nix copy"; }
}

const o = await buf();
console.log("\n=== console tail ===\n" + o.split("\n").slice(-30).join("\n"));
console.log("\n--- Phase A (Nix userspace boot) ---");
console.log("  served-closure mounted + $sys resolved:", sawNixUserspace ? "PASS" : "FAIL");
console.log("  overlay on /nix:", overlayOnNix ? "PASS" : "FAIL");
console.log("  TERM=xterm-256color:", termOk ? "PASS" : "FAIL");
console.log("  PATH has /run/current-system/sw/bin:", pathOk ? "PASS" : "FAIL");
console.log("  /etc/passwd is a symlink (setup-etc tree):", etcSymlink ? "PASS" : "FAIL");
console.log("--- Phase B (sl) ---");
console.log("  sl ran (locomotive seen):", ranSl ? "PASS via " + slMethod : "FAIL/inconclusive");
const phaseA = sawNixUserspace && overlayOnNix && termOk && pathOk && etcSymlink;
console.log(phaseA ? "\n*** PHASE A (Nix userspace boot) OK ***" : "\n!!! PHASE A incomplete");
await b.close(); stop();
process.exit(phaseA ? 0 : 1);
