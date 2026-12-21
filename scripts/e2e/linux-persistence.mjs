/** @import { NixWasmMode } from "../../sdk/lib/linux/internal/mode.ts" */
/** @import { Page } from "playwright" */
// Production-backed acceptance for nix-wasm#177.
//
// This deliberately drives the real Linux application and the live dual-mode
// channel. It is too expensive for the ordinary PR lane, so CI runs it headed
// under Xvfb from the dedicated workflow. A pass proves the whole persistence
// contract in one browser profile: install, direct page-reload cold boot, mode isolation,
// generations, host rollback, and reset/reseed with shared home retained.
//
// Usage:
//   node scripts/e2e/linux-persistence.mjs http://127.0.0.1:8977 artifacts

import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:8977";
const ARTIFACTS = resolve(process.argv[3] || "linux-persistence-artifacts");
const HEADED = process.env.HEADED === "1";
const BOOT_TIMEOUT = Number(process.env.LINUX_BOOT_TIMEOUT_MS || 3_600_000);
const COMMAND_TIMEOUT = Number(process.env.LINUX_COMMAND_TIMEOUT_MS || 900_000);
const PROMPT_TIMEOUT = Number(process.env.LINUX_PROMPT_TIMEOUT_MS || 600_000);
const DESKTOP_TIMEOUT = Number(process.env.LINUX_DESKTOP_TIMEOUT_MS || 120_000);
const SCOPE = process.env.LINUX_ACCEPTANCE_SCOPE || "full";
const USER = `linux-177-${String(Date.now())}`;
mkdirSync(ARTIFACTS, { recursive: true });

const extraBrowserArgs = (process.env.LINUX_PERSISTENCE_BROWSER_ARGS || "")
  .split(",")
  .map((arg) => arg.trim())
  .filter(Boolean);
const browser = await chromium.launch({
  headless: !HEADED,
  args: ["--no-sandbox", "--disable-dev-shm-usage", ...extraBrowserArgs],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
});
/** @type {string[]} */
const pageErrors = [];
/** @type {string[]} */
const consoleErrors = [];
/** @type {{mode:NixWasmMode,label:string,installer:boolean,durationMs:number}[]} */
const bootTimings = [];
let currentStep = "startup";

await context.addInitScript(() => {
  // reloadFreshPage() navigates through about:blank (opaque origin), where
  // accessing window.localStorage throws SecurityError.
  if (location.origin === "null") return;
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.term.defaults", JSON.stringify({ shell: "linux" }));
  localStorage.setItem("yore.terminal.backend", "xterm");
});

/** @param {Page} target */
function attachPageListeners(target) {
  target.on("pageerror", (error) => pageErrors.push(error.message));
  target.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(`${currentStep}: ${message.text()}`);
  });
}

let page = await context.newPage();
attachPageListeners(page);

let failures = 0;
/** @param {unknown} condition @param {string} label @param {string} [detail] */
const check = (condition, label, detail = "") => {
  const ok = Boolean(condition);
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
  return ok;
};
/** @param {string} label */
const step = (label) => {
  currentStep = label;
  console.log(`\n[linux-persistence] ${label}`);
};
/** @param {string} label */
async function logStorage(label) {
  const estimate = await page.evaluate(() => {
    /** @type {{storage?:Partial<StorageManager>}} */
    const capabilities = navigator;
    return capabilities.storage?.estimate?.();
  });
  /** @param {number|undefined} bytes */
  const mib = (bytes) => ((bytes ?? 0) / (1024 * 1024)).toFixed(1);
  console.log(
    `  info storage ${label}: usage=${mib(estimate?.usage)} MiB quota=${mib(estimate?.quota)} MiB`,
  );
}
/** @param {string} name */
const shot = async (name) => {
  await page.screenshot({ path: `${ARTIFACTS}/${name}.png`, fullPage: true });
};
async function waitForDesktop() {
  // Background requests can keep networkidle pending and cold SW transpilation on
  // GPU-less ARM64 runners can exceed 30s; match disc-install / linux-debian by
  // waiting for #yore-taskbar attachment with a 120s budget.
  await page.locator("#yore-taskbar").waitFor({ state: "attached", timeout: DESKTOP_TIMEOUT });
}

async function loadDesktop() {
  await page.goto(`${BASE}/?user=${USER}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await waitForDesktop();
}

/**
 * Navigate away (firing `pagehide`, matching a raw reload) and replace the
 * Playwright page so Chromium tears down the outgoing renderer process and
 * releases its Wasm/SharedArrayBuffer memory before the next VM boots (see
 * `.claude/rules/ci-workflows.md`).
 */
async function reloadFreshPage() {
  await page.goto("about:blank", { waitUntil: "load" }).catch(() => {});
  await page.close().catch(() => {});
  page = await context.newPage();
  attachPageListeners(page);
  await loadDesktop();
}

/** @param {NixWasmMode} mode */
async function setMode(mode) {
  await page.evaluate((value) => {
    localStorage.setItem("yore.linux.mode", value);
  }, mode);
  await reloadFreshPage();
}

async function beginConsole() {
  await page.evaluate(() => {
    window.__linux177 = { ready: false, error: "", text: "", send: null };
    import("/scripts/e2e/lib/linux-app.ts")
      .then((module) => module.loadLinuxApp())
      .then((linux) => linux.openConsole())
      .then((session) => {
        const decoder = new TextDecoder();
        session.onData((bytes) => {
          window.__linux177.text +=
            typeof bytes === "string" ? bytes : decoder.decode(bytes, { stream: true });
        });
        window.__linux177.send = (text) => {
          session.write(text);
        };
        window.__linux177.ready = true;
      })
      .catch((/** @type {unknown} */ error) => {
        window.__linux177.error =
          error instanceof Error ? error.stack || error.message : String(error);
      });
  });
}

// A fresh image opens the real installer. An already-installed image skips it.
async function finishInstallerIfPresent() {
  const next = page.getByRole("button", { name: "Installer next", exact: true });
  const appeared = await next
    .waitFor({ state: "visible", timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  if (!appeared) return false;
  await next.click();
  await page
    .locator('[aria-label="Installer finish"]')
    .waitFor({ state: "visible", timeout: BOOT_TIMEOUT });
  await next.click();
  return true;
}

/** @returns {Promise<boolean>} */
async function isNinePRoot() {
  return page.evaluate(async () =>
    (await import("/sdk/lib/linux/internal/ninep-boot-plan.ts")).isNinePRootEnabled(),
  );
}

/** @param {NixWasmMode} mode @param {string} label @param {{expectInstaller?:boolean}} [options] */
async function boot(mode, label, { expectInstaller = false } = {}) {
  const startedAt = Date.now();
  const ninepRoot = await isNinePRoot();
  step(`${label}: boot ${mode.toUpperCase()}`);
  await beginConsole();
  const progressToast = page
    .locator("div:has(> progress)")
    .filter({ hasText: `Linux — ${mode.toUpperCase()}` });
  const progressVisible = await progressToast
    .first()
    .waitFor({ state: "visible", timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  check(progressVisible, `${label}: boot progress toast is visible`);
  if (expectInstaller && progressVisible) await shot(`${label}-${mode}-progress`);
  const installer = await finishInstallerIfPresent();
  check(
    installer === expectInstaller,
    `${label}: installer ${expectInstaller ? "ran" : "was skipped"}`,
  );
  if (expectInstaller && !ninepRoot) {
    // Legacy state-disk opt-out mode flushes a CBHD journal with advancing byte
    // progress. Default 9P2000.L root writes directly into YoreFS with no
    // separate disk-journal save step.
    await page.evaluate(() => {
      const state = {
        sawSaving: false,
        sawByteProgress: false,
        sawReady: false,
        maxValue: 0,
        maxTotal: 0,
      };
      const scan = () => {
        for (const progress of document.querySelectorAll("progress[value]")) {
          const toast = progress.parentElement;
          const text = toast?.textContent ?? "";
          if (text.includes("Saving the Linux system") && progress instanceof HTMLProgressElement) {
            state.sawSaving = true;
            if (progress.value > state.maxValue) state.maxValue = progress.value;
            if (progress.max > state.maxTotal) state.maxTotal = progress.max;
            if (progress.value > 0 && progress.max >= progress.value) {
              state.sawByteProgress = true;
            }
          }
        }
        if ((document.body.textContent || "").includes("Linux is ready.")) {
          state.sawReady = true;
        }
      };
      const observer = new MutationObserver(scan);
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      scan();
      window.__linux177SaveProgress = {
        state,
        stop: () => {
          observer.disconnect();
        },
      };
    });
    const durableProgressAdvanced = await page
      .waitForFunction(
        () =>
          Boolean(
            window.__linux177SaveProgress?.state.sawByteProgress ||
            window.__linux177SaveProgress?.state.sawReady ||
            window.__linux177?.error,
          ),
        undefined,
        { timeout: BOOT_TIMEOUT },
      )
      .then(async () => {
        const result = await page.evaluate(() => {
          const snapshot = window.__linux177SaveProgress?.state;
          window.__linux177SaveProgress?.stop();
          return snapshot;
        });
        return Boolean(result?.sawByteProgress);
      })
      .catch(() => false);
    check(durableProgressAdvanced, `${label}: durable save reports advancing byte progress`);
    if (durableProgressAdvanced) await shot(`${label}-${mode}-saving`);
  }
  await page.waitForFunction(
    () => window.__linux177?.ready || window.__linux177?.error,
    undefined,
    { timeout: BOOT_TIMEOUT },
  );
  const bootError = await page.evaluate(() => window.__linux177.error);
  if (bootError) throw new Error(`${label}: Linux boot failed: ${bootError}`);
  await page.evaluate(() => {
    window.__linux177.send("\n");
  });
  try {
    await page.waitForFunction(
      () =>
        window.__linux177.text.includes("# ") || window.__linux177.text.includes("Kernel panic"),
      undefined,
      {
        timeout: PROMPT_TIMEOUT,
      },
    );
    const panicked = await page.evaluate(() => window.__linux177.text.includes("Kernel panic"));
    if (panicked) throw new Error("guest kernel panic before shell prompt");
  } catch (error) {
    const output = await page.evaluate(() => window.__linux177.text);
    throw new Error(
      `${label}: shell prompt did not appear\nGuest output:\n${output.slice(-16_000)}`,
      { cause: error },
    );
  }
  if (ninepRoot) {
    await runGuest(
      "grep -q 'rootfstype=9p' /proc/cmdline && printf 'NINEP-ROOT=ok\\n'",
      "NINEP-ROOT=ok",
      60_000,
    );
  }
  await runGuest(
    `mode=$(sed -n 's/.*"mode"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' /run/current-system/boot/manifest.json | head -n1); printf 'MODE=%s\\n' "$mode"`,
    `MODE=${mode}`,
    60_000,
  );
  await shot(`${label}-${mode}-booted`);
  const durationMs = Date.now() - startedAt;
  bootTimings.push({ mode, label, installer, durationMs });
  console.log(`  info ${label}: boot ready in ${(durationMs / 1000).toFixed(1)}s`);
  return installer;
}

/** @param {string} command @param {string} marker @param {number} [timeout] */
async function runGuest(command, marker, timeout = COMMAND_TIMEOUT) {
  const start = await page.evaluate(() => window.__linux177.text.length);
  await page.evaluate((text) => {
    window.__linux177.send(`${text}\n`);
  }, command);
  try {
    await page.waitForFunction(
      ([offset, expected]) => {
        const output = window.__linux177.text.slice(offset);
        const firstNewline = output.indexOf("\n");
        return firstNewline >= 0 && output.slice(firstNewline + 1).includes(expected);
      },
      [start, marker],
      { timeout },
    );
  } catch (error) {
    const output = await page
      .evaluate((offset) => window.__linux177.text.slice(offset), start)
      .catch(() => "(page unavailable)");
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nGuest output:\n${output.slice(-16_000)}`,
      { cause: error },
    );
  }
  return page.evaluate((offset) => window.__linux177.text.slice(offset), start);
}

async function proveSecondTabLocked() {
  const contender = await context.newPage();
  try {
    await contender.goto(`${BASE}/?user=${USER}&saver=0&welcome=0&mocknet=1`, {
      waitUntil: "domcontentloaded",
    });
    await contender.getByRole("button", { name: "Use this tab instead" }).waitFor();
    check((await contender.locator("#yore-taskbar").count()) === 0, "second tab stops before boot");
  } finally {
    await contender.close();
  }
}

/** @param {string} expected */
async function guestGeneration(expected) {
  const output = await runGuest(
    `printf 'GEN=%s\\n' "$(yore-system generation)"; printf 'PROFILE=%s\\n' "$(readlink /nix/var/nix/profiles/system 2>/dev/null)"; printf 'EXPECTED-LINK=%s\\n' "$(readlink /nix/var/nix/profiles/system-${expected}-link 2>/dev/null)"; printf 'SELECTED='; cat /mnt/yore/Home/Library/Linux/boot/selected.json 2>/dev/null || true; printf '\\nGEN-PROBE-%s\\n' DONE`,
    "GEN-PROBE-DONE",
    60_000,
  );
  const actual = /GEN=([0-9]+)/.exec(output)?.[1];
  if (actual !== expected) console.error(`[linux-persistence] generation mismatch:\n${output}`);
  return actual;
}

/** @param {NixWasmMode} mode */
async function state(mode) {
  return page.evaluate(async (selectedMode) => {
    const plan = await import("/sdk/lib/linux/internal/ninep-boot-plan.ts");
    const ninepRoot = plan.isNinePRootEnabled();
    if (ninepRoot) {
      const profileMod = await import("/sdk/lib/linux/internal/ninep-root-profile.ts");
      const profile = await profileMod.readNinePRootProfile(selectedMode);
      const homeText = await profileMod.readNinePRootFileText(
        selectedMode,
        `/root/persist-${selectedMode}`,
      );
      const otherMode = selectedMode === "nommu" ? "mmu" : "nommu";
      const otherHomeText = await profileMod.readNinePRootFileText(
        selectedMode,
        `/root/persist-${otherMode}`,
      );
      const sysText = await profileMod.readNinePRootFileText(
        selectedMode,
        `/etc/persist-${selectedMode}-sys`,
      );
      return {
        ninepRoot: true,
        metadata: null,
        manifest:
          profile.generation !== null
            ? { generation: profile.generation, mode: selectedMode, system: profile.system }
            : null,
        diskBytes: 0,
        seeded: profile.seeded,
        nixStoreEntries: profile.nixStoreEntries,
        homePresent: homeText?.trim() === `${selectedMode}-home-survives`,
        otherHomePresent: otherHomeText !== null,
        sysPresent: sysText?.trim() === `${selectedMode}-sys-survives`,
      };
    }
    const store = await import("/sdk/lib/linux/internal/linux-store.ts");
    const current = await store.loadBootMirror(undefined, selectedMode);
    const metadata = await store.loadLinuxState(undefined, selectedMode);
    const diskBytes = await store.stateDiskOverlayByteLength(undefined, selectedMode);
    const vfs = await import("/sdk/system/files.ts");
    const home = await vfs.stat(`${store.linuxHomeDir()}/persist-${selectedMode}`);
    return {
      ninepRoot: false,
      metadata,
      manifest: current?.manifest ?? null,
      diskBytes,
      seeded: Boolean(metadata?.installed),
      nixStoreEntries: 0,
      homePresent: Boolean(home),
      otherHomePresent: false,
      sysPresent: false,
    };
  }, mode);
}

async function shutdown() {
  await page.evaluate(async () => {
    const { loadLinuxApp } = await import("/scripts/e2e/lib/linux-app.ts");
    const linux = await loadLinuxApp();
    await linux.shutDownLinux();
  });
}

/** @param {"resetLinux"|"rollbackLinux"} method @param {string} buttonName */
async function confirmAction(method, buttonName) {
  await page.evaluate((name) => {
    window.__linux177Action = { done: false, error: "" };
    import("/scripts/e2e/lib/linux-app.ts")
      .then((module) => module.loadLinuxApp())
      .then((linux) => linux[name]())
      .then(() => {
        window.__linux177Action.done = true;
      })
      .catch((/** @type {unknown} */ error) => {
        window.__linux177Action.error =
          error instanceof Error ? error.stack || error.message : String(error);
      });
  }, method);
  await page.getByRole("button", { name: buttonName, exact: true }).click({ timeout: 30_000 });
  await page.waitForFunction(
    () => window.__linux177Action.done || window.__linux177Action.error,
    undefined,
    { timeout: BOOT_TIMEOUT },
  );
  const error = await page.evaluate(() => window.__linux177Action.error);
  if (error) throw new Error(`${method} failed: ${error}`);
}

/** @param {NixWasmMode} mode */
async function proveMode(mode) {
  const upper = mode.toUpperCase();
  await setMode(mode);
  const ninepRoot = await isNinePRoot();
  await boot(mode, `${mode}-install`, { expectInstaller: true });
  await runGuest(
    `printf '%s\\n' '${mode}-home-survives' > /root/persist-${mode} && printf '%s\\n' '${mode}-sys-survives' > /etc/persist-${mode}-sys && sync; printf 'HOME-WRITTEN-${upper}\\n'`,
    `HOME-WRITTEN-${upper}`,
  );
  check((await guestGeneration("1")) === "1", `${upper}: fresh install is generation 1`);

  // This is intentionally a raw browser navigation/reload, not an awaited Linux
  // shutdown. `pagehide` is the only lifecycle hook available in the user
  // sequence, and the next page must never observe installed metadata without
  // its disk (or lose direct 9P writes). Replacing the page after navigating
  // away lets Chromium free the old renderer's Wasm/SAB memory before the next
  // cold boot.
  await reloadFreshPage();

  let durable = await state(mode);
  if (ninepRoot) {
    check(durable.seeded, `${upper}: 9P root seed marker is durable in YoreFS`);
    check(durable.manifest?.generation === 1, `${upper}: 9P profile retained generation 1`);
    check(durable.nixStoreEntries > 0, `${upper}: lazy /nix/store cache persisted in YoreFS`);
    check(durable.homePresent, `${upper}: /root sentinel persisted directly in YoreFS`);
    check(durable.sysPresent, `${upper}: /etc sentinel persisted directly in YoreFS`);
  } else {
    check(durable.metadata?.installed, `${upper}: installed state is durable`);
    check(durable.metadata?.bootMode === mode, `${upper}: state records the correct mode`);
    check(durable.manifest?.generation === 1, `${upper}: host mirror retained generation 1`);
    check(durable.manifest?.mode === mode, `${upper}: host mirror is mode-coherent`);
    check(durable.diskBytes > 0, `${upper}: state-disk journal exists`);
    check(durable.homePresent, `${upper}: offline home mirror contains sentinel`);
  }
  await logStorage(`${mode}-after-raw-reload`);

  await boot(mode, `${mode}-cold`, { expectInstaller: false });
  check((await guestGeneration("1")) === "1", `${upper}: cold boot restored generation 1`);
  await runGuest(
    `test "$(cat /root/persist-${mode})" = '${mode}-home-survives' && test "$(cat /etc/persist-${mode}-sys)" = '${mode}-sys-survives'; printf 'HOME-RC=%s\\n' "$?"`,
    "HOME-RC=0",
  );

  if (mode === "nommu") await proveSecondTabLocked();

  // The reset scope isolates the expensive release gate that installs and
  // cold-boots both modes, deletes both disk stores, and immediately reseeds.
  // The default full scope additionally exercises generation 2 + rollback.
  if (SCOPE === "reset") {
    await shutdown();
    await logStorage(`${mode}-complete`);
    return;
  }

  // Nix intentionally deduplicates `nix-env --set` when the candidate is the
  // exact active store path. The live channel contains one system closure per
  // mode, so stage a second numbered profile link to that closure and run the
  // real activation hook. nix-wasm's generation-profile test covers a genuine
  // yore-system switch between distinct store paths; this headed leg proves the
  // guest bootloader export and host cold-boot/rollback handshake end to end.
  const switched = await runGuest(
    `profile=/nix/var/nix/profiles; system=$(readlink -f /run/current-system); rm -f "$profile/system-2-link" && ln -s "$system" "$profile/system-2-link" && ln -sfn system-2-link "$profile/system" && sh "$system/activate" "$system" && printf 'GEN-AFTER=%s\\n' "$(yore-system generation)"`,
    "GEN-AFTER=2",
    COMMAND_TIMEOUT,
  );
  check(/GEN-AFTER=2\b/.test(switched), `${upper}: activated staged generation 2`);
  await shutdown();
  durable = await state(mode);
  check(durable.manifest?.generation === 2, `${upper}: host archived generation 2`);

  await reloadFreshPage();
  await boot(mode, `${mode}-generation-2`, { expectInstaller: false });
  check((await guestGeneration("2")) === "2", `${upper}: cold boot selected generation 2`);

  await confirmAction("rollbackLinux", "Shut Down & Roll Back");
  durable = await state(mode);
  check(durable.manifest?.generation === 1, `${upper}: host rollback selected generation 1`);
  await reloadFreshPage();
  await boot(mode, `${mode}-rolled-back`, { expectInstaller: false });
  check((await guestGeneration("1")) === "1", `${upper}: guest profile followed host rollback`);
  await shutdown();
  await logStorage(`${mode}-complete`);
}

try {
  await loadDesktop();
  const defaultMode = await page.evaluate(async () => {
    localStorage.removeItem("yore.linux.mode");
    return (await import("/sdk/lib/linux/internal/mode.ts")).loadLinuxMode();
  });
  check(defaultMode === "debian", "Debian is the default engine preference");

  await proveMode("nommu");
  await proveMode("mmu");

  step("cross-mode isolation");
  const ninepRoot = await isNinePRoot();
  const [nommu, mmu] = await Promise.all([state("nommu"), state("mmu")]);
  if (ninepRoot) {
    check(nommu.seeded && mmu.seeded, "both mode-specific 9P roots remain seeded");
    check(
      nommu.homePresent && mmu.homePresent && !nommu.otherHomePresent && !mmu.otherHomePresent,
      "each mode's 9P root keeps its own isolated home sentinel",
    );
  } else {
    check(nommu.metadata?.bootMode === "nommu", "NOMMU state remains namespaced");
    check(mmu.metadata?.bootMode === "mmu", "MMU state remains namespaced");
    check(
      nommu.diskBytes > 0 && mmu.diskBytes > 0,
      "both mode-specific disk journals remain installed",
    );
    check(nommu.homePresent && mmu.homePresent, "both modes see their shared-home sentinels");
  }
  await logStorage("both-modes-installed");

  step("reset and reseed");
  await setMode("nommu");
  await confirmAction("resetLinux", "Reset");
  const [nommuReset, mmuReset] = await Promise.all([state("nommu"), state("mmu")]);
  if (ninepRoot) {
    check(
      !nommuReset.seeded && !mmuReset.seeded && !nommuReset.sysPresent && !mmuReset.sysPresent,
      "reset removed both 9P system roots",
    );
    check(
      nommuReset.nixStoreEntries === 0 && mmuReset.nixStoreEntries === 0,
      "reset cleared the wasm32-linux /nix/store cache",
    );
    check(
      nommuReset.homePresent && mmuReset.homePresent,
      "reset retained home sentinels in both 9P roots",
    );
  } else {
    check(!nommuReset.metadata && !mmuReset.metadata, "reset removed both installed systems");
    check(!nommuReset.diskBytes && !mmuReset.diskBytes, "reset removed both disk journals");
    check(nommuReset.homePresent && mmuReset.homePresent, "reset retained shared home");
  }
  await logStorage("after-reset");
  await boot("nommu", "nommu-reseed", { expectInstaller: false });
  check((await guestGeneration("1")) === "1", "reseeded NOMMU starts at generation 1");
  await runGuest(
    ninepRoot
      ? "test -f /root/persist-nommu && test ! -e /etc/persist-nommu-sys && test ! -e /root/persist-mmu; printf 'RESET-HOME-RC=%s\\n' \"$?\""
      : "test -f /root/persist-nommu -a -f /root/persist-mmu; printf 'RESET-HOME-RC=%s\\n' \"$?\"",
    "RESET-HOME-RC=0",
  );
  await shutdown();
  await shot("final-pass");
} catch (error) {
  failures++;
  console.error("[linux-persistence] fatal:", error?.stack || error);
  await shot("fatal").catch(() => {});
} finally {
  check(pageErrors.length === 0, "no uncaught page errors", pageErrors.join(" | "));
  check(
    !consoleErrors.some((line) =>
      /state disk flush failed|seed copy failed|No space left on device|Kernel panic/i.test(line),
    ),
    "no persistence, ENOSPC, or kernel-panic console errors",
    consoleErrors.join(" | "),
  );
  const report = {
    base: BASE,
    headed: HEADED,
    user: USER,
    failures,
    pageErrors,
    consoleErrors,
    bootTimings,
    finishedAt: new Date().toISOString(),
  };
  writeFileSync(`${ARTIFACTS}/report.json`, JSON.stringify(report, null, 2));
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
}

console.log(`\n[linux-persistence] ${failures ? "FAIL" : "PASS"} (${String(failures)} failure(s))`);
process.exit(failures ? 1 : 0);
