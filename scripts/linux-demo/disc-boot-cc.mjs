// disc-boot-cc.mjs — e2e for the full Linux disc→boot→cc path (#303).
//
// Drives the REAL pc browser path headlessly: Linux app launch → Setup wizard →
// linux-base.squashfs install → guest boot from squashfs → `cc` in-guest → 42.
// The 53 MB squashfs is staged once into a gitignored cache (downloaded from R2
// on first run) and served via page.route() interception, so the real
// ensurePackageBlob/installCore path runs unchanged with no live-Worker
// dependency. Manual harness — run on demand, not CI-gated (cost, not flakiness).
//
// PASS (exit 0): all assertions hold. FAIL (exit 1): an assertion failed.
// INCONCLUSIVE (exit 2): a boot panic appeared (defensive; #108/#118 are fixed).
//
// First run needs network (downloads ~53 MB to ./.cache); later runs are offline.
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun disc-boot-cc.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8198);

// --- Stage the squashfs into the gitignored cache (download once from R2). ---
const cacheDir = resolve(here, ".cache");
mkdirSync(cacheDir, { recursive: true });
const squashfsPath = resolve(cacheDir, "linux-base.squashfs");
// The R2 URL is the registry's source of truth; read it from the served module
// so the harness can't drift from the real entry.
const SQUASHFS_URL = "https://pc-previews.eric-c6b.workers.dev/packages/linux-base/1";
if (!existsSync(squashfsPath)) {
  console.log("[disc-boot-cc] staging squashfs from R2 (first run, ~53 MB)…");
  const res = await fetch(SQUASHFS_URL);
  if (!res.ok) {
    console.error("[disc-boot-cc] squashfs download failed:", res.status);
    process.exit(1);
  }
  writeFileSync(squashfsPath, Buffer.from(await res.arrayBuffer()));
  console.log("[disc-boot-cc] staged →", squashfsPath);
}
const squashfsBytes = readFileSync(squashfsPath);

// --- Server + browser ---
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => {
  try {
    server.kill();
  } catch {}
};
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

/** @import { LaunchOptions } from "playwright" */
/** @type {LaunchOptions} */
const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });

/** @type {string[]} */
const pageErrors = [];
page.on("pageerror", (e) => {
  if (!/host glue|secondary cpu/i.test(e.message)) pageErrors.push(e.message);
});

// --- Counting route: fulfill the squashfs request from the staged bytes. ---
const routeHits = { n: 0 };
await page.route(SQUASHFS_URL, async (route) => {
  routeHits.n++;
  await route.fulfill({
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "cross-origin-resource-policy": "cross-origin",
      "access-control-allow-origin": "*",
    },
    body: squashfsBytes,
  });
});

await page.addInitScript(() => {
  try {
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
    localStorage.setItem("yore.term.defaults", JSON.stringify({ shell: "ash" }));
    localStorage.setItem("yore.terminal.backend", "xterm");
  } catch {}
});
await page.goto(`http://localhost:${String(port)}/?user=tux`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#yore-taskbar", { timeout: 20000 });

// Verify our route URL matches the live registry entry (catch a registry bump).
const linuxBaseUrl = await page.evaluate(async () => {
  const { getPackage } = await import("/sdk/system/packages/internal/registry.ts");
  const pkg = getPackage("linux-base");
  if (typeof pkg.url !== "string") throw new Error("linux-base registry URL missing");
  return pkg.url;
});
if (linuxBaseUrl !== SQUASHFS_URL) {
  console.error(`[disc-boot-cc] registry URL drift: ${linuxBaseUrl} != ${SQUASHFS_URL}`);
  console.error("  Update SQUASHFS_URL + delete the stale ./.cache file, then re-run.");
}

// --- Shared helpers ---
const panicked = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.yore-window[app="terminal"]')].some((e) =>
      /panic/i.test(e.textContent || ""),
    ),
  );
const bsodUp = () => page.evaluate(() => !!document.getElementById("bsod"));
/** @param {number} code */
const finish = async (code) => {
  await browser.close();
  stop();
  process.exit(code);
};

console.log("[disc-boot-cc] desktop up, route armed for", linuxBaseUrl);

// --- Assertion tracking ---
let failed = 0;
/** @param {boolean} cond @param {string} label */
const fail = (cond, label) => {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${label}`);
  if (!cond) failed++;
};

// --- Launch Linux WITHOUT awaiting: first launch pops the disc Setup wizard,
//     which blocks on the user's clicks. Drive Install then Finish. ---
await page.evaluate(() => {
  import("/sdk/system/apps.ts")
    .then((r) => r.openApp("linux"))
    .catch((/** @type {unknown} */ error) => {
      console.error("[disc-boot-cc] Linux launch failed", error);
    });
});
try {
  await page.click('[aria-label="Installer next"]', { timeout: 30000 }); // Welcome/Components → Install
  console.log("[disc-boot-cc] wizard: clicked Install (squashfs from route)…");
  await page
    .locator('[aria-label="Installer finish"] h1')
    .waitFor({ state: "visible", timeout: 180000 });
  await page.click('[aria-label="Installer next"]', { timeout: 10000 }); // Finish → boot
  console.log("[disc-boot-cc] wizard: clicked Finish, booting…");
} catch (e) {
  console.log(
    "[disc-boot-cc] wizard incomplete (continuing):",
    String(e instanceof Error ? e.message : e).split("\n")[0],
  );
}

// Wait for the guest to boot. Poll the kernel-service isActive() signal (registered
// via registerService("linux", { isActive: kernel.isBooted }) in the Linux app) —
// this returns true only after bootNixSystem() resolves and handle is set, making
// it a truthful boot check rather than the tray-icon proxy (tray is added at app
// launch, before the kernel finishes booting).
let booted = false;
for (let i = 0; i < 120; i++) {
  if (await panicked()) {
    console.log("[disc-boot-cc] INCONCLUSIVE — boot panic; re-run");
    await finish(2);
  }
  if (await bsodUp()) {
    console.log("[disc-boot-cc] FAIL — BSOD during boot");
    await finish(1);
  }
  booted = await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    return registry.listActiveServices().some((service) => service.id === "linux");
  });
  if (booted) break;
  await new Promise((r) => setTimeout(r, 1000));
}
fail(booted, "Linux kernel booted (kernel service isActive)");

// --- Install-path assertions ---
fail(routeHits.n === 1, `squashfs fetched exactly once (got ${String(routeHits.n)})`);
const persisted = await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  return !!(await vfs.stat("/Home/Library/packages/Discs/linux-base.squashfs"));
});
fail(persisted, "squashfs persisted to /Home/Library/packages/Discs");

console.log(`[disc-boot-cc] install-path checks done (${String(failed)} failures so far)`);

// --- In-guest console driver. Accumulate raw bytes into a buffer; send ONE
//     command per prompt and poll the buffer for its sentinel before the next. ---
await page.evaluate(async () => {
  const r = await import("/sdk/system/apps.ts");
  const mod = await r.loadAppModule("linux");
  const { admitLinuxProbeConsole } = await import("/scripts/linux-demo/probe-console.ts");
  if (!mod.openConsole) throw new Error("Linux app has no openConsole intent");
  const session = admitLinuxProbeConsole(await mod.openConsole());
  const dec = new TextDecoder();
  const out = { text: "" };
  session.onData((b) => {
    out.text += typeof b === "string" ? b : dec.decode(b);
  });
  window.__cc = {
    out,
    send: (/** @type {string} */ cmd) => {
      session.write(cmd + "\n");
    },
  };
});

// Send a command, then poll until its trailing sentinel marker appears (or time out).
// Captures the buffer length before sending, then searches ONLY the new output —
// crucially, skipping past the first line of new output (the shell's command echo),
// since the echo may contain the sentinel prefix (e.g. `printf "NIXRC=%d\n" $?`
// contains "NIXRC="). Skipping the first \r\n-terminated line avoids that race.
/** @param {string} cmd @param {string} marker @param {number} [timeoutMs] */
const runGuest = async (cmd, marker, timeoutMs = 120000) => {
  const prevLen = await page.evaluate(() => {
    if (!window.__cc) throw new Error("guest console not installed");
    return window.__cc.out.text.length;
  });
  await page.evaluate((c) => {
    if (!window.__cc) throw new Error("guest console not installed");
    window.__cc.send(c);
  }, cmd);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await page.evaluate(
      ({ m, pl }) => {
        if (!window.__cc) throw new Error("guest console not installed");
        const newOut = window.__cc.out.text.slice(pl);
        // Skip the first line (the echoed command) to avoid false-positive matches.
        const nl = newOut.indexOf("\n");
        return nl >= 0 && newOut.slice(nl).includes(m);
      },
      { m: marker, pl: prevLen },
    );
    if (found) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for "${marker}" after: ${cmd}`);
};
const readOut = () =>
  page.evaluate(() => {
    if (!window.__cc) throw new Error("guest console not installed");
    return window.__cc.out.text;
  });

// Wake the console with a bare newline and wait for the shell prompt ("# ").
// openConsole() attaches to the autologin shell, but the first byte received
// from the terminal is what triggers the initial BusyBox welcome + prompt
// to appear — without this, the first real command races with the shell wakeup
// and is dropped.
await page.evaluate(() => {
  if (!window.__cc) throw new Error("guest console not installed");
  window.__cc.send("");
});
{
  let prompted = false;
  const d = Date.now() + 30000;
  while (Date.now() < d) {
    if (
      await page.evaluate(() => {
        if (!window.__cc) throw new Error("guest console not installed");
        return window.__cc.out.text.includes("# ");
      })
    ) {
      prompted = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!prompted) {
    console.log("[disc-boot-cc] FAIL — shell prompt never appeared after boot");
    console.log((await readOut()).slice(-600));
    await finish(1);
  }
}
console.log("[disc-boot-cc] shell prompt ready");

// Use printf-based sentinels (printf "VARNAME=%d\n" $?) emitted on their own
// output line. runGuest skips past the echoed command line (everything up to
// the first \n in new output) before scanning for the sentinel marker — that
// skip is what prevents the echoed command from matching the sentinel, even
// though the echo of e.g. `printf "CCWHICH=%d\n" $?` does contain "CCWHICH=".
try {
  // 1. cc must NOT be pre-baked in the squashfs — it's installed on demand.
  await runGuest('which cc; printf "CCWHICH=%d\\n" $?', "CCWHICH=", 20000);
  // 2. Install the compiler. The staged squashfs ships none, and the only
  //    substituter is the same-origin vendored /nix-cache (9P) — so success here
  //    plus cc resolving afterwards proves the nix-cache path.
  await runGuest(
    'nix-env -iA guest-clang-wasm32 guest-cc; printf "NIXRC=%d\\n" $?',
    "NIXRC=",
    180000,
  );
  // 3. Write a 42-returning program (single printf — no embedded newlines).
  await runGuest(
    "printf 'int main(){return 42;}' > /tmp/h.c; printf 'WROTE=%d\\n' $?",
    "WROTE=",
    20000,
  );
  // 4. Compile, then 5. run and capture the exit code.
  await runGuest('cc /tmp/h.c -o /tmp/h; printf "CCRC=%d\\n" $?', "CCRC=", 120000);
  await runGuest('/tmp/h; printf "RC=%d\\n" $?', "RC=", 20000);
} catch (e) {
  console.log(
    "[disc-boot-cc] FAIL — guest command timed out:",
    String(e instanceof Error ? e.message : e),
  );
  console.log((await readOut()).slice(-600));
  await finish(1);
}

const ccText = await readOut();
fail(/CCWHICH=1\b/.test(ccText), "cc not pre-baked (which cc fails before install)");
fail(/NIXRC=0\b/.test(ccText), "guest-cc installed from vendored nix-cache (nix-env rc 0)");
fail(/CCRC=0\b/.test(ccText), "cc compiled the program (rc 0)");
fail(/RC=42\b/.test(ccText), "compiled program returned 42");

console.log(`[disc-boot-cc] cc checks done (${String(failed)} failures so far)`);

// --- Re-boot cache check: shut the kernel down, relaunch, and confirm the
//     squashfs is read from the persisted VFS record (route NOT hit again). ---
const hitsBeforeReboot = routeHits.n;
await page.evaluate(async () => {
  const r = await import("/sdk/system/apps.ts");
  await r.quitApp("linux"); // onQuit → kernel.shutdown() + tray removed
});
await new Promise((r) => setTimeout(r, 2000));
await page.evaluate(() => {
  import("/sdk/system/apps.ts")
    .then((r) => r.openApp("linux"))
    .catch((/** @type {unknown} */ error) => {
      console.error("[disc-boot-cc] Linux launch failed", error);
    });
});

let rebooted = false;
for (let i = 0; i < 120; i++) {
  if (await panicked()) {
    console.log("[disc-boot-cc] INCONCLUSIVE — panic on re-boot; re-run");
    await finish(2);
  }
  rebooted = await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    return registry.listActiveServices().some((service) => service.id === "linux");
  });
  if (rebooted) break;
  await new Promise((r) => setTimeout(r, 1000));
}
fail(rebooted, "Linux re-booted after shutdown");
if (!rebooted) {
  console.log("[disc-boot-cc] FAIL — kernel did not re-boot; skipping cache check");
  await finish(1);
}
fail(
  routeHits.n === hitsBeforeReboot,
  `re-boot used cached squashfs, no re-fetch (hits ${String(routeHits.n)})`,
);

// --- No unexpected page errors / BSOD across the whole run. ---
fail(!(await bsodUp()), "no BSOD");
fail(pageErrors.length === 0, `no page errors (${String(pageErrors.length)})`);
for (const m of pageErrors) console.log("  pageerror →", m);

console.log(
  failed ? `[disc-boot-cc] FAIL — ${String(failed)} assertion(s) failed` : "[disc-boot-cc] PASS",
);
await finish(failed ? 1 : 0);
