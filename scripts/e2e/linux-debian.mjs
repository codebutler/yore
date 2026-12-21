// Debian-on-unkernel acceptance (spec 2026-12-01, acceptance 1–3 and 6).
//
// Drives the real Linux app in one fresh agent-browser profile: a cold boot
// of the Debian image, the guest identity, an apt install over the uplink, a
// warm boot after a page reload, both Reset options, and a round trip through
// nix-wasm NOMMU with each engine's data kept apart. Every guest action goes
// through the Linux app's console, the same session the Terminal's "Linux"
// shell opens; nothing is typed into the guest to set it up.
//
// Usage:
//   node scripts/e2e/linux-debian.mjs <desktop URL> [image origin] [artifacts dir]
//
// The image origin is where `/packages/linux-debian/latest.json` and the
// image it names are served (env DEBIAN_IMAGE_ORIGIN; default: the desktop's
// own origin). It is written to localStorage["yore.linux.debianImageOrigin"]
// before the first boot. The nix-wasm leg uses the app's own channel.
//
// Chromium starts with only --no-sandbox, so a machine with a GPU draws with
// it. On a GPU-less runner, pass SwiftShader through LINUX_DEBIAN_BROWSER_ARGS
// ("--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader"); note
// that the desktop compositor then keeps the page's main thread busy enough
// to slow the guest's uplink to a few KB/s.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { startDebianImageMirror } from "./lib/debian-image-mirror.mjs";

const base = new URL(process.argv[2] || "http://127.0.0.1:8977");
const upstreamOrigin = new URL(process.argv[3] || process.env.DEBIAN_IMAGE_ORIGIN || base.origin)
  .origin;
const useLocalMirror = process.env.LINUX_DEBIAN_LOCAL_MIRROR === "1";
const artifacts = resolve(
  process.argv[4] || process.env.LINUX_DEBIAN_ARTIFACTS || join(tmpdir(), "linux-debian-artifacts"),
);
const session = "linux-debian-" + randomUUID().slice(0, 8);
const bootTimeout = Number(process.env.LINUX_BOOT_TIMEOUT_MS || 1_800_000);
const commandTimeout = Number(process.env.LINUX_COMMAND_TIMEOUT_MS || 1_800_000);
const browserArgs = process.env.LINUX_DEBIAN_BROWSER_ARGS || "--no-sandbox,--disable-dev-shm-usage";
mkdirSync(artifacts, { recursive: true });

/** @type {{label:string, seconds:number, console:number, output:number}[]} */
const timings = [];
/** The boot the page is expected to be running; a reload clears it. */
let bootId = "";

/** @param {...string} args */
function browser(...args) {
  return execFileSync("bunx", ["agent-browser", "--session", session, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    // Keep AGENT_BROWSER_ARGS identical on every command: when
    // AGENT_BROWSER_EXECUTABLE_PATH is set, passing --args only on `open`
    // changes the launch hash on subsequent commands and relaunches to about:blank.
    env: { ...process.env, AGENT_BROWSER_ARGS: browserArgs },
  });
}
/** @param {string} source */
function evaluate(source) {
  /** @type {unknown} */
  const reply = JSON.parse(browser("--json", "eval", source));
  assert.ok(reply && typeof reply === "object" && "data" in reply, "eval reply");
  const data = reply.data;
  assert.ok(data && typeof data === "object", "eval data");
  return "result" in data ? data.result : undefined;
}
/** @param {string} name */
function shot(name) {
  try {
    browser("screenshot", `${artifacts}/${name}.png`);
  } catch (error) {
    console.log(`  (screenshot ${name} failed: ${String(error)})`);
  }
}
/** @param {string} predicate @param {number} timeout @param {() => void} [poll] */
async function until(predicate, timeout, poll) {
  const start = Date.now();
  do {
    const error = evaluate(
      `(window.linuxBootId || "") !== ${JSON.stringify(bootId)} ? "The page reloaded during the test" : String(window.linuxFailure || "")`,
    );
    if (typeof error === "string" && error) throw new Error(error);
    if (evaluate(predicate)) return;
    poll?.();
    await sleep(1000);
  } while (Date.now() - start < timeout);
  throw new Error(
    "Timed out waiting for " +
      predicate +
      "\n" +
      String(evaluate("(window.transcript || '').slice(-1800)")),
  );
}

/** Act on a semantic locator, retrying while it is not there yet (dialogs
 * and menus live in shadow roots, which `wait --text` cannot see).
 * @param {...string} args */
async function find(...args) {
  const start = Date.now();
  for (;;) {
    try {
      return browser("find", ...args);
    } catch (error) {
      if (Date.now() - start > 60_000) throw error;
      await sleep(1000);
    }
  }
}

// The nix-wasm image arrives through the Setup wizard. Press its Next
// (labelled Next, Install or Finish) only when it is actually enabled.
function pressInstallerNext() {
  const ready = evaluate(
    `(async () => {
      if ((await import("/sdk/system/apps.ts")).appWindows("installer").length === 0) return false;
      const findDeep = (root) => {
        const hit = root.querySelector('[aria-label="Installer next"]');
        if (hit) return hit;
        for (const el of root.querySelectorAll("*")) {
          if (el.shadowRoot) {
            const inner = findDeep(el.shadowRoot);
            if (inner) return inner;
          }
        }
        return null;
      };
      const btn = findDeep(document);
      if (!btn) return false;
      if ("disabled" in btn && btn.disabled) return false;
      return btn.getAttribute("aria-disabled") !== "true";
    })()`,
  );
  if (!ready) return;
  try {
    browser("find", "role", "button", "click", "--name", "Installer next", "--exact");
    console.log("  pressed the installer's Next");
  } catch {
    // Transitioned between check and click.
  }
}

/** @param {string} label @param {{installer?: boolean}} [options] */
async function boot(label, { installer = false } = {}) {
  const started = Date.now();
  bootId = randomUUID();
  // The page stamps its own clock: harness polling adds seconds of its own.
  evaluate(`window.linuxBootId = ${JSON.stringify(bootId)};
    window.transcript = ""; window.pty = null; window.linuxFailure = "";
    window.bootClock = { start: performance.now(), console: 0, output: 0 };
    (async () => {
      window.linux = await (await import("/scripts/e2e/lib/linux-app.ts")).loadLinuxApp();
      await linux.show();
      const session = await linux.openConsole();
      bootClock.console = performance.now();
      const decoder = new TextDecoder();
      session.onData(bytes => {
        if (!bootClock.output) bootClock.output = performance.now();
        window.transcript += typeof bytes === "string" ? bytes : decoder.decode(bytes, {stream:true});
      });
      window.pty = session;
    })().catch(e => window.linuxFailure = String(e && e.stack || e)); true`);
  await until("!!window.pty", bootTimeout, installer ? pressInstallerNext : undefined);
  let nudged = false;
  const attached = Date.now();
  // Input typed before the shell prints its prompt is lost (nix-wasm's
  // console), so wait for a prompt: Debian's ends in "⇒ ", BusyBox's "# ".
  // Fail fast if the shell reports it could not open or shut down instead of
  // burning the full bootTimeout waiting for a prompt that will never arrive.
  await until(
    String.raw`(() => {
      const clean = window.transcript.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, "");
      if (clean.includes("[Linux could not open or continue this shell]") || clean.includes("[Linux has shut down]")) {
        window.linuxFailure = "Guest shell failed to start:\n" + clean.slice(-1800);
        return false;
      }
      return /(?:⇒|#|\$) $/.test(clean);
    })()`,
    bootTimeout,
    () => {
      // A prompt printed before the listener attached: ask for another.
      if (Date.now() - attached > 15_000 && !nudged) {
        nudged = true;
        evaluate("pty.write('\\n'); true");
      }
    },
  );
  await guest("true", { quiet: true });
  const seconds = (Date.now() - started) / 1000;
  const clock = evaluate(
    "JSON.stringify([bootClock.console - bootClock.start, bootClock.output - bootClock.start])",
  );
  const [consoleMs, outputMs] = /** @type {number[]} */ (JSON.parse(String(clock)));
  timings.push({ label, seconds, console: consoleMs / 1000, output: outputMs / 1000 });
  console.log(
    `[linux-debian] ${label}: console in ${(consoleMs / 1000).toFixed(1)}s, ` +
      `first output ${(outputMs / 1000).toFixed(1)}s (page clock); shell answered ${seconds.toFixed(1)}s`,
  );
}

/** Run a command at the guest prompt; resolve with its exit status.
 * @param {string} command @param {{quiet?: boolean}} [options] */
async function run(command, { quiet = false } = {}) {
  // The marker's colon is only in printf's output, never in the echoed line.
  const token = randomUUID();
  const line = command + "; printf '\\n%s:%s\\n' " + token + ' "$?"\n';
  evaluate("window.transcript = ''; pty.write(" + JSON.stringify(line) + "); true");
  const pattern = JSON.stringify(token + ":(\\d+)");
  await until("new RegExp(" + pattern + ").test(window.transcript)", commandTimeout);
  const output = String(evaluate("window.transcript"));
  if (!quiet) console.log(`$ ${command}\n${output.slice(-2000)}`);
  const status = Number(new RegExp(token + ":(\\d+)").exec(output)?.[1]);
  return { status, output };
}
/** Run a command that must succeed. @param {string} command @param {{quiet?: boolean}} [options] */
async function guest(command, options) {
  const { status, output } = await run(command, options);
  assert.equal(status, 0, "guest command failed: " + command);
  return output;
}

/** @type {{label:string, ok:boolean, detail:string}[]} */
const checks = [];
/** Record an acceptance check without stopping the run.
 * @param {string} label @param {boolean} ok @param {string} [detail] */
function check(label, ok, detail = "") {
  checks.push({ label, ok, detail });
  console.log(`[linux-debian] ${ok ? "ok  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
}

/** @param {boolean} deleteHome */
async function reset(deleteHome) {
  console.log(`[linux-debian] Reset, ${deleteHome ? "deleting" : "keeping"} home`);
  evaluate(
    "window.resetDone = false; linux.resetLinux().then(() => window.resetDone = true, e => window.linuxFailure = String(e)); true",
  );
  if (deleteHome) await find("role", "checkbox", "click", "--name", "Also delete my home folder");
  else await find("role", "checkbox", "text", "--name", "Also delete my home folder");
  shot(deleteHome ? "reset-delete-home-dialog" : "reset-keep-home-dialog");
  await find("role", "button", "click", "--name", "Reset", "--exact");
  await until("window.resetDone", bootTimeout);
  await boot(deleteHome ? "Debian after Reset (home deleted)" : "Debian after Reset (home kept)");
}

/** Pick an engine from the tray's Engine submenu, by keyboard: the menu's
 * rows have no menuitem role for a locator to find.
 * @param {string} label @param {"debian"|"nommu"} mode */
async function switchEngine(label, mode) {
  console.log(`[linux-debian] switch to ${label}`);
  await find("role", "button", "click", "--name", "Linux", "--exact");
  browser("press", "e"); // typeahead: Engine
  browser("press", "ArrowRight");
  browser("press", "Home"); // the highlight may start on the checked row
  const row = ["Debian (aarch64)", "nix-wasm (MMU)", "nix-wasm (NOMMU)"].indexOf(label);
  for (let i = 0; i < row; i++) browser("press", "ArrowDown");
  browser("press", "Enter");
  await find("role", "button", "click", "--name", "Shut Down & Switch");
  await until("localStorage.getItem('yore.linux.mode') === " + JSON.stringify(mode), 120_000);
  // Reload after shutting down the previous engine so Chromium releases its
  // multi-GiB Wasm/SharedArrayBuffer memory before allocating the next engine
  // (see .claude/rules/ci-workflows.md: destroyed emulator teardown tail).
  bootId = "";
  browser("reload");
  await until("!!document.getElementById('yore-taskbar')", 120_000);
  evaluate("localStorage.setItem('yore.linux.debianImageOrigin'," + JSON.stringify(origin) + ")");
  await boot(label, { installer: mode === "nommu" });
}

let passed = false;
let failureMessage = "";
let failureConsole = "";
let failureErrors = "";
let failureTranscript = "";
let origin = upstreamOrigin;
/** @type {Awaited<ReturnType<typeof startDebianImageMirror>> | null} */
let mirror = null;
let browserClosed = false;

function closeBrowser() {
  if (browserClosed) return;
  browserClosed = true;
  try {
    browser("close");
  } catch {
    // Already gone.
  }
}

for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) {
  process.on(signal, () => {
    closeBrowser();
    process.exit(128 + (signal === "SIGINT" ? 2 : 15));
  });
}

try {
  if (useLocalMirror) {
    console.log(`[linux-debian] prefetching Debian image from ${upstreamOrigin} to local mirror`);
    mirror = await startDebianImageMirror(upstreamOrigin);
    origin = mirror.origin;
    console.log(
      `[linux-debian] local mirror ready at ${origin} (version ${mirror.version}, ${String(mirror.bytes)} bytes)`,
    );
  }
  browser("open", new URL("/?user=E2E&saver=0&welcome=0&mocknet=1", base).href);
  browser("set", "viewport", "1280", "800");
  await until("!!document.getElementById('yore-taskbar')", 120_000);
  evaluate("localStorage.setItem('yore.linux.debianImageOrigin'," + JSON.stringify(origin) + ")");
  const host = String(
    evaluate(
      '(async () => (await import("/sdk/lib/linux/internal/guest-identity.ts")).unixHostName(await (await import("/sdk/system/sharing.ts")).computerName()))()',
    ),
  );

  // 1. Boot, identity.
  await boot("Debian cold boot");
  shot("debian-cold-boot");
  const identity = await guest("id -un; hostname; grep PRETTY_NAME /etc/os-release");
  assert.match(identity, new RegExp("\\be2e\\r?\\n" + host + "\\r?\\n"), "user and host");
  assert.match(identity, /Debian/, "Debian userland");
  check(`Debian prompt as e2e@${host}`, true);

  // 2. apt over the uplink.
  // Spec acceptance 2, literally: the first thing after a cold boot, one
  // attempt. (A boot-time apt list refresh once deleted this install's
  // downloads; the guest layer now keeps the archive cache and waits.)
  const install = await run("apt-get install -y cowsay && /usr/games/cowsay hi");
  const firstError = /^E: .*$/m.exec(install.output)?.[0] ?? "";
  check(
    "apt-get install -y cowsay right after a cold boot",
    install.status === 0 && /< hi >/.test(install.output),
    install.status === 0 ? "" : `exit ${String(install.status)}: ${firstError}`,
  );
  assert.equal(install.status, 0, "apt-get install failed");
  await guest("echo retained > ~/keep && sync");
  shot("debian-cowsay");

  // 3. Persistence across a reload.
  bootId = "";
  browser("reload");
  await until("!!document.getElementById('yore-taskbar')", 120_000);
  await boot("Debian warm boot (after reload)");
  assert.match(await guest("grep -qx retained ~/keep && /usr/games/cowsay hi"), /< hi >/);
  check("after a reload, cowsay and ~/keep are still there", true);

  // Reset keeping home, then deleting it.
  await reset(false);
  await guest("grep -qx retained ~/keep && test ! -e /usr/games/cowsay");
  check("Reset keeping home: ~/keep survives, cowsay is gone", true);
  await reset(true);
  await guest("test ! -e ~/keep && echo debian > ~/debian-only && sync");
  check("Reset deleting home: ~/keep is gone", true);

  // 6. Engine switching keeps each engine's data apart.
  await switchEngine("nix-wasm (NOMMU)", "nommu");
  shot("nommu-boot");
  await guest(
    '(grep -Eq \'"mode"[[:space:]]*:[[:space:]]*"nommu"\' /run/current-system/boot/manifest.json 2>/dev/null || (test "$(uname -m)" = wasm && grep -q "rootfstype=9p" /proc/cmdline)) && test ! -e "$HOME/debian-only" && echo nix > "$HOME/nix-only" && sync',
  );
  check("nix-wasm NOMMU boots and does not see Debian's home", true);
  await switchEngine("Debian (aarch64)", "debian");
  await guest(
    'grep -q Debian /etc/os-release && grep -qx debian "$HOME/debian-only" && test ! -e "$HOME/nix-only"',
  );
  check("back on Debian, its home is intact and nix-wasm's file is absent", true);
  shot("debian-after-switch-back");
  passed = checks.every((c) => c.ok);
} catch (error) {
  failureMessage = error instanceof Error ? error.stack || error.message : String(error);
  shot("failure");
  try {
    failureConsole = browser("console").slice(-16_000);
    if (failureConsole.trim()) console.log("\n[linux-debian] browser console:\n" + failureConsole);
  } catch {
    // Browser unavailable.
  }
  try {
    failureErrors = browser("errors").slice(-8_000);
    if (failureErrors.trim()) console.log("\n[linux-debian] browser errors:\n" + failureErrors);
  } catch {
    // Browser unavailable.
  }
  try {
    const rawTranscript = evaluate("(window.transcript || '').slice(-8000)");
    failureTranscript = typeof rawTranscript === "string" ? rawTranscript : "";
    if (failureTranscript.trim()) {
      console.log("\n[linux-debian] guest transcript:\n" + failureTranscript);
    }
  } catch {
    // Browser unavailable.
  }
  throw error;
} finally {
  console.log("\n[linux-debian] checks");
  for (const c of checks)
    console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.label}${c.detail ? ` — ${c.detail}` : ""}`);
  console.log("[linux-debian] boot timings");
  for (const t of timings)
    console.log(
      `  ${t.label}: console ${t.console.toFixed(1)}s, first output ${t.output.toFixed(1)}s, shell answered ${t.seconds.toFixed(1)}s`,
    );
  try {
    writeFileSync(
      join(artifacts, "report.json"),
      JSON.stringify(
        {
          passed,
          origin: upstreamOrigin,
          mirrored: useLocalMirror,
          checks,
          timings,
          ...(failureMessage ? { error: failureMessage } : {}),
          ...(failureConsole.trim() ? { console: failureConsole } : {}),
          ...(failureErrors.trim() ? { pageErrors: failureErrors } : {}),
          ...(failureTranscript.trim() ? { transcript: failureTranscript } : {}),
        },
        null,
        2,
      ) + "\n",
    );
  } catch (error) {
    console.log(`  (writing report.json failed: ${String(error)})`);
  }
  console.log(`[linux-debian] ${passed ? "PASS" : "FAIL"} (screenshots in ${artifacts})`);
  if (!passed) process.exitCode = 1;
  closeBrowser();
  if (mirror) {
    try {
      await mirror.close();
    } catch {
      // Already closed.
    }
  }
}
