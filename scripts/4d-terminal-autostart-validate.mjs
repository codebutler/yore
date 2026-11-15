// scripts/4d-terminal-autostart-validate.mjs — Phase 4d validation.
//
// Boots Linux via the Terminal app's Linux shell (NOT the tray Wayland launcher),
// sends ONLY `wl-eyes` to the shell without any manual exports, and confirms
// the wl-eyes yore-window appears. Screenshots the result.
import { chromium } from "playwright";

const PORT = process.argv[2] || "8099";
// Default to a temp path, not the repo: screenshots are never committed (see
// CLAUDE.md), and the previous default was an absolute path into one
// developer's worktree, so it was dead everywhere else. Override with argv[3].
const OUT = process.argv[3] || "/tmp/4d-terminal-autostart.png";
const URL = `http://localhost:${PORT}/index.html?user=eyes&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on("console", (m) => {
  const t = m.text();
  if (/linux|wayland|greenfield|wl-eyes|proxy|ensureWayland|virtio-wl/i.test(t)) {
    console.log("PAGE>", t.slice(0, 300));
  }
});
page.on("pageerror", (e) => {
  console.log("PAGEERR>", e.message);
});

await page.addInitScript(() => {
  window.__linuxWlDebug = true;
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
});

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);

console.log("Step 1: Open Linux console via Terminal's Linux shell provider (openConsole)");
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const linux = await reg.loadAppModule("linux");
  console.log("[4d-validate] linux module keys:", Object.keys(linux).join(","));
  // This is EXACTLY what Terminal's "Linux" shell provider does:
  //   open: async () => (await loadAppModule("linux")).openConsole()
  // Phase 4d: openConsole() now also fires ensureWaylandProxy() automatically.
  const { admitLinuxProbeConsole } = await import("/scripts/linux-demo/probe-console.ts");
  if (!linux.openConsole) throw new Error("Linux app has no openConsole intent");
  const sess = admitLinuxProbeConsole(await linux.openConsole());
  let buf = "";
  sess.onData((b) => {
    buf += typeof b === "string" ? b : new TextDecoder().decode(b);
    window.__wlOut = buf;
  });
  window.__wlSess = sess;
  window.__wlOut = "";
  console.log("[4d-validate] openConsole() returned; waylandproxyd starting in background...");
});

// Wait for:
// 1. Linux kernel to fully boot (inittab spawns shell) ~8s
// 2. Greenfield compositor to load (~6MB) ~15s
// 3. waylandproxyd to bind wayland-0 ~1s after proxy starts
// The proxy starts concurrently with kernel boot; Greenfield is the bottleneck.
console.log("Step 2: Waiting for Greenfield + waylandproxyd to be ready (up to 30s)...");
let proxReady = false;
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(1500);
  // Check if compositor is loaded yet (sessionPromise resolved)
  const compLoaded = await page.evaluate(async () => {
    try {
      // The import IS the probe — resolving the module is what we're testing.
      await import("/sdk/platform/vendors/wayland/compositor.ts");
      // If sessionPromise is null, compositor hasn't started loading
      // (it gets loaded lazily by ensureWaylandProxy)
      // We check by attempting to get the compositor; if it returns quickly
      // it means it was already loaded or loaded on first call
      return "loaded";
    } catch (e) {
      return "error:" + String(e).slice(0, 50);
    }
  });
  const out = await page.evaluate(() => window.__wlOut || "");
  const hasShellPrompt = out.includes("# ");
  console.log(
    `  [iter ${String(i)}] comp module: ${compLoaded}, shell prompt: ${String(hasShellPrompt)}`,
  );
  if (hasShellPrompt) {
    // Shell is up; now wait a few more cycles for Greenfield + proxy to load
    if (i >= 6) {
      // Give at least ~9s total for Greenfield to load
      proxReady = true;
      break;
    }
  }
}

// The loop can also fall out having never seen a shell prompt, in which case
// everything below runs against a guest that never came up. Report which it
// was — the flag was being computed and then dropped on the floor.
console.log(`Step 2 result: proxy/compositor ready = ${String(proxReady)}`);
if (!proxReady) console.log("  (never saw a shell prompt — later steps are expected to fail)");

// Check shell output before sending wl-eyes
const shellOut = await page.evaluate(() => window.__wlOut || "");
console.log("Shell output excerpt:", shellOut.slice(-300));

// Verify env vars were auto-injected (look for the shell having processed the exports)
// Note: exports don't produce visible output, so we check by having shell echo them
console.log("Step 3: Verifying env vars were injected...");
await page.evaluate(() => {
  const sess = window.__wlSess;
  if (!sess) throw new Error("Linux console session is absent");
  sess.write("echo WLDISPLAY=$WAYLAND_DISPLAY XDG=$XDG_RUNTIME_DIR\n");
});
await page.waitForTimeout(2000);
const envCheck = await page.evaluate(() => window.__wlOut || "");
console.log("Env check output (last 200):", envCheck.slice(-200));
const hasWaylandEnv = envCheck.includes("WLDISPLAY=wayland-0") && envCheck.includes("XDG=/tmp");
console.log("Env vars auto-injected:", hasWaylandEnv);

// NOW send ONLY `wl-eyes` — no manual exports, no manual waylandproxyd start
console.log("Step 4: Sending ONLY `wl-eyes &` (no manual env exports or proxy start)");
await page.evaluate(() => {
  const sess = window.__wlSess;
  if (!sess) throw new Error("Linux console session is absent");
  sess.write("wl-eyes &\n");
});

// Wait for wl-eyes window to appear; nudge the scheduler repeatedly
console.log("Step 5: Waiting for wl-eyes yore-window to appear...");
let winAppeared = false;
for (let i = 0; i < 30; i++) {
  await page.waitForTimeout(1500);
  // Pump guest scheduler
  await page.evaluate(() => window.__wlSess?.write("true\n"));

  // Try to nudge compositor if loaded
  await page.evaluate(async () => {
    try {
      const wc = await import("/sdk/platform/vendors/wayland/compositor.ts");
      const host = await import("/sdk/lib/linux/internal/wayland-window-host.ts");
      const comp = await wc.getWaylandCompositor(host.waylandWindowHost);
      comp.pointerMove(120 + ((Math.random() * 50) | 0), 90 + ((Math.random() * 30) | 0));
    } catch {}
  });

  const winCount = await page.evaluate(
    () => document.querySelectorAll('.yore-window[app="linux"]').length,
  );
  if (winCount > 0) {
    console.log(
      `  [iter ${String(i)}] yore-window[app=linux] count: ${String(winCount)} — APPEARED!`,
    );
    winAppeared = true;
    break;
  }
  if (i % 5 === 0) {
    console.log(`  [iter ${String(i)}] yore-window[app=linux] count: 0 (still waiting...)`);
  }
}

// Final canvas pixel check
const canvasInfo = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
  for (const w of wins) {
    /** @type {unknown} */
    const legacyRoot_root = Reflect.get(w, "$root");
    if (
      legacyRoot_root &&
      !(legacyRoot_root instanceof Element) &&
      !(legacyRoot_root instanceof DocumentFragment)
    )
      throw new TypeError("Diagnostic requires a DOM window root");
    const root =
      legacyRoot_root instanceof Element || legacyRoot_root instanceof DocumentFragment
        ? legacyRoot_root
        : w instanceof Element
          ? w.shadowRoot
          : null;
    const canvas = root && root.querySelector("canvas");
    if (!canvas || canvas.width <= 1) continue;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Guest probe has no 2D canvas readback context");
    try {
      const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let sum = 0,
        nz = 0;
      for (let j = 0; j < d.length; j += 4) {
        const red = d[j],
          green = d[j + 1],
          blue = d[j + 2];
        if (red === undefined || green === undefined || blue === undefined)
          throw new Error("Incomplete pixel sample");
        sum += red + green + blue;
        if (d[j] || d[j + 1] || d[j + 2]) nz++;
      }
      return { w: canvas.width, h: canvas.height, sum, nonzero: nz };
    } catch (e) {
      return { error: String(e) };
    }
  }
  return { none: true };
});
console.log("CANVAS-RESULT>", JSON.stringify(canvasInfo));

const finalWinCount = await page.evaluate(
  () => document.querySelectorAll('.yore-window[app="linux"]').length,
);

const finalOut = await page.evaluate(() => window.__wlOut || "");
console.log("===== FINAL GUEST SHELL OUTPUT (last 600 chars) =====");
console.log(finalOut.slice(-600));
console.log("===== END =====");

console.log("---");
console.log("RESULT:", winAppeared ? "PASS — wl-eyes window appeared" : "FAIL — no wl-eyes window");
console.log("Env vars injected:", hasWaylandEnv);
console.log("yore-window[app=linux] count:", finalWinCount);

// Take screenshot
await page.screenshot({ path: OUT, fullPage: false });
console.log("screenshot:", OUT);

// Also screenshot the wl-eyes window if present
if (finalWinCount > 0) {
  try {
    const wlWin = page.locator('.yore-window[app="linux"]').last();
    const winOut = OUT.replace(/\.png$/, "-win.png");
    await wlWin.screenshot({ path: winOut });
    console.log("window screenshot:", winOut);
  } catch (e) {
    console.log("window screenshot failed:", String(e instanceof Error ? e.message : e));
  }
}

await browser.close();

process.exit(winAppeared ? 0 : 1);
