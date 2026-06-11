// applet-sweep.mjs — runtime detector for issue #137: one kernel boot, run
// every BusyBox applet in a trivial/no-op form, and classify the outcome
// against the three guest-gap classes:
//   Class 3 (panic)        — "Aiee" + a `function signature mismatch` console
//                            error in __wasm_syscall_N => a syscall-arity trap.
//                            FATAL: it wedges the kernel, so the sweep stops and
//                            reports the culprit (re-run with SWEEP_SKIP=a,b,c
//                            to step past known panickers and find the rest).
//   Class 2 (ENOSYS)       — applet ran but a compiled-out kernel feature made
//                            it fail (logged, non-fatal).
//   Class 1 (silent no-op) — applet "succeeded" doing nothing (musl stub);
//                            only the known-stub applets are asserted here.
// Catches what the static arity audit can't model: BusyBox fallbacks, /dev
// expectations, applet wiring. See scripts/linux-audit/syscall-arity.mjs for
// the offline Class-3 audit (zero boots) this complements.
//
// Usage:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun scripts/linux-demo/applet-sweep.mjs
//   SWEEP_SKIP=awk,vi   extra applets to skip (comma-sep; added to the builtin
//                       interactive/destructive skip set below)
//   SWEEP_ONLY=awk,who  restrict the run to these applets (debugging)
//   CMD_WAIT_MS=2500    per-applet settle time
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8141);
const settle = Number(process.env.CMD_WAIT_MS || 2500);

// Interactive / long-running / destructive applets — never auto-run, or the
// harness deadline is the only thing that ends them (and some, like a service
// that dies instantly on a respawn line, can fork-storm BusyBox init and wedge
// the page — paid for in #136). `--help` is harmless for these; we use it.
const HELP_ONLY = new Set([
  "vi", "less", "more", "top", "watch", "microcom", "hexedit", "sh", "ash",
  "hush", "telnet", "nc", "ftpget", "ftpput", "init", "halt", "poweroff",
  "reboot", "shutdown", "fbsplash", "getty", "login", "su", "sulogin",
  "syslogd", "klogd", "crond", "inetd", "httpd", "udhcpc", "udhcpd", "ntpd",
  "fsck", "mkfs.vfat", "mkfs.ext2", "fdisk", "dd", "shred", "rm", "rmdir",
  "mkswap", "swapon", "swapoff", "umount", "mount", "pivot_root", "switch_root",
  "killall", "kill", "fuser", "start-stop-daemon", "runsv", "runsvdir", "svc",
  "readahead", "nsenter", "unshare", "chroot", "setsid", "reset", "clear",
]);
// Applets musl deliberately stubs / kernel can't back — expected to do nothing
// or ENOSYS (Class 1 / 2 inventory from the issue; informational, not failures).
const KNOWN_STUB = new Set(["ipcs", "ipcrm", "inotifyd"]);
const skip = new Set((process.env.SWEEP_SKIP || "").split(",").filter(Boolean));
const only = new Set((process.env.SWEEP_ONLY || "").split(",").filter(Boolean));

const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
const sigErrors = []; // signature-mismatch console traces (the Class-3 smoking gun)
page.on("console", (m) => {
  const t = m.text();
  if (/function signature mismatch|__wasm_syscall_/.test(t)) sigErrors.push(t);
});
await page.goto(`http://localhost:${port}/scripts/linux-demo/multitty.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});

const c0 = () => page.evaluate(() => window.__c[0] || "");
const send = (s) => page.evaluate((x) => window.__send0(x + "\n"), s);
const panicked = (t) => /panic|Aiee/i.test(t);

// Wait for the boot prompt.
{
  const deadline = Date.now() + 60000;
  let ok = false;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    const t = (await c0()).trimEnd();
    if (panicked(t)) { console.log("PANIC DURING BOOT\n" + t.slice(-800)); process.exit(2); }
    if (/~ #\s*$/.test(t)) { ok = true; break; }
  }
  if (!ok) { console.log("NO PROMPT\n" + (await c0()).slice(-800)); process.exit(1); }
}

// Enumerate applets from the guest itself (never hardcode — #136).
await send("busybox --list > /tmp/applets 2>/dev/null; echo LIST-$?");
await new Promise((r) => setTimeout(r, 1500));
await send("cat /tmp/applets");
await new Promise((r) => setTimeout(r, 1500));
let applets = [...new Set((await c0()).split("\n").map((s) => s.trim())
  .filter((s) => /^[a-z][a-z0-9._-]*$/.test(s) && s !== "busybox"))];
if (only.size) applets = applets.filter((a) => only.has(a));
console.log(`Enumerated ${applets.length} applets; sweeping…\n`);

// A trivial, side-effect-light invocation per applet. Default `--help` (most
// applets print usage and exit 0); a few get a real no-op that exercises the
// syscall path the audit cares about.
const probeFor = (a) => {
  if (HELP_ONLY.has(a)) return `${a} --help`;
  switch (a) {
    case "who": case "w": case "users": case "uptime": case "last": return a;
    case "wall": return `echo sweep > /tmp/wallmsg; ${a} /tmp/wallmsg`;
    case "true": case "false": case "sync": case "logname": case "tty":
    case "id": case "whoami": case "pwd": case "hostname": case "arch":
    case "nproc": case "date": case "uname": case "free": case "df":
    case "mount": case "dmesg": case "printenv": case "env": return a;
    // append-mode stdio -> musl fdopen's 2-arg fcntl (the confirmed Class-3
    // panic); awk's `>>` is the canonical repro.
    case "awk": return `awk 'BEGIN{print "x" >> "/tmp/sweep.awk"}'`;
    default: return `${a} --help`;
  }
};

const results = { panic: null, ran: [], enosys: [], hung: [], stub: [], untested: [] };
let i = 0;
for (; i < applets.length; i++) {
  const a = applets[i];
  if (skip.has(a)) { results.untested.push(a + "(skip)"); continue; }
  const before = (await c0()).length;
  await send(probeFor(a));
  // Bounded wait: settle, then poll for prompt return or panic.
  let done = false, hung = true;
  const deadline = Date.now() + Math.max(settle, 4000);
  await new Promise((r) => setTimeout(r, settle));
  while (Date.now() < deadline) {
    const t = await c0();
    if (panicked(t)) { results.panic = { applet: a, tail: t.slice(-900) }; done = true; hung = false; break; }
    if (/~ #\s*$/.test(t.trimEnd())) { hung = false; break; }
    await new Promise((r) => setTimeout(r, 400));
  }
  if (results.panic) break;
  const out = (await c0()).slice(before);
  if (hung) { results.hung.push(a); continue; }
  if (/not implemented|Function not implemented|ENOSYS/i.test(out)) results.enosys.push(a);
  else if (KNOWN_STUB.has(a)) results.stub.push(a);
  else results.ran.push(a);
}
results.untested.push(...applets.slice(i + (results.panic ? 1 : 0)).map((a) => a));

console.log(`\n──────── applet sweep ────────`);
console.log(`ran cleanly:   ${results.ran.length}`);
console.log(`ENOSYS (Class 2): ${results.enosys.length}${results.enosys.length ? "  " + results.enosys.join(", ") : ""}`);
console.log(`known stubs:   ${results.stub.length}${results.stub.length ? "  " + results.stub.join(", ") : ""}`);
console.log(`hung (deadline): ${results.hung.length}${results.hung.length ? "  " + results.hung.join(", ") : ""}`);
if (results.panic) {
  console.log(`\n!! KERNEL PANIC (Class 3) on applet: ${results.panic.applet}`);
  console.log(results.panic.tail);
  if (sigErrors.length) console.log("\nsignature-mismatch trace:\n" + sigErrors.slice(-1)[0]);
  console.log(`\n${results.untested.length} applets untested (kernel wedged). Re-run with`);
  console.log(`  SWEEP_SKIP=${[...skip, results.panic.applet].join(",")}`);
  console.log(`to step past it and surface any further panickers.`);
}
await browser.close();
stop();
process.exit(results.panic ? 2 : 0);
