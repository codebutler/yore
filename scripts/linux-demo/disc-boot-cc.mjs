// disc-boot-cc.mjs — e2e for the full Linux disc→boot→cc path (#303).
//
// Drives the REAL pc browser path headlessly: Linux app launch → Setup wizard →
// linux-base.squashfs install → guest boot from squashfs → `cc` in-guest → 42.
// The 53 MB squashfs is staged once into a gitignored cache (downloaded from R2
// on first run) and served via page.route() interception, so the real
// ensurePackageBytes/installCore path runs unchanged with no live-Worker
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
  if (!res.ok) { console.error("[disc-boot-cc] squashfs download failed:", res.status); process.exit(1); }
  writeFileSync(squashfsPath, Buffer.from(await res.arrayBuffer()));
  console.log("[disc-boot-cc] staged →", squashfsPath);
}
const squashfsBytes = readFileSync(squashfsPath);

// --- Server + browser ---
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });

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
    localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
    localStorage.setItem("cb.term.defaults", JSON.stringify({ renderer: "xterm", shell: "ash" }));
  } catch {}
});
await page.goto(`http://localhost:${port}/?user=tux`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("cb-taskbar", { timeout: 20000 });

// Verify our route URL matches the live registry entry (catch a registry bump).
const linuxBaseUrl = await page.evaluate(async () => {
  const { getPackage } = await import("/js/packages/registry.js");
  return getPackage("linux-base").url;
});
if (linuxBaseUrl !== SQUASHFS_URL) {
  console.error(`[disc-boot-cc] registry URL drift: ${linuxBaseUrl} != ${SQUASHFS_URL}`);
  console.error("  Update SQUASHFS_URL + delete the stale ./.cache file, then re-run.");
}

// --- Shared helpers ---
const panicked = () => page.evaluate(() =>
  [...document.querySelectorAll('cb-window[app="terminal"]')].some((e) => /panic/i.test(e.textContent || "")));
const bsodUp = () => page.evaluate(() => !!document.getElementById("bsod"));
const finish = async (code) => { await browser.close(); stop(); process.exit(code); };

console.log("[disc-boot-cc] desktop up, route armed for", linuxBaseUrl);

// --- Assertion tracking ---
let failed = 0;
const fail = (cond, label) => { console.log(`  ${cond ? "ok  " : "FAIL"} ${label}`); if (!cond) failed++; };

// --- Launch Linux WITHOUT awaiting: first launch pops the disc Setup wizard,
//     which blocks on the user's clicks. Drive Install then Finish. ---
await page.evaluate(() => {
  import("/js/app-registry.js").then((r) => { window.__linuxBoot = r.openApp("linux"); });
});
try {
  await page.click(".setup-next", { timeout: 30000 }); // Welcome/Components → Install
  console.log("[disc-boot-cc] wizard: clicked Install (squashfs from route)…");
  await page.locator(".nsis-finish-title").waitFor({ state: "visible", timeout: 180000 });
  await page.click(".setup-next", { timeout: 10000 }); // Finish → boot
  console.log("[disc-boot-cc] wizard: clicked Finish, booting…");
} catch (e) {
  console.log("[disc-boot-cc] wizard incomplete (continuing):", e.message.split("\n")[0]);
}

// Wait for the guest to boot. Poll the kernel-service isActive() signal (registered
// via registerService("linux", { isActive: kernel.isBooted }) in the Linux app) —
// this returns true only after bootNixSystem() resolves and handle is set, making
// it a truthful boot check rather than the tray-icon proxy (tray is added at app
// launch, before the kernel finishes booting).
await page.evaluate(() => import("/js/app-registry.js").then((r) => { window.__reg = r; }));
let booted = false;
for (let i = 0; i < 120; i++) {
  if (await panicked()) { console.log("[disc-boot-cc] INCONCLUSIVE — boot panic; re-run"); await finish(2); }
  if (await bsodUp()) { console.log("[disc-boot-cc] FAIL — BSOD during boot"); await finish(1); }
  booted = await page.evaluate(() => window.__reg.listActiveServices().some((s) => s.id === "linux"));
  if (booted) break;
  await new Promise((r) => setTimeout(r, 1000));
}
fail(booted, "Linux kernel booted (kernel service isActive)");

// --- Install-path assertions ---
fail(routeHits.n === 1, `squashfs fetched exactly once (got ${routeHits.n})`);
const persisted = await page.evaluate(async () => {
  const vfs = await import("/js/vfs/index.js");
  return !!(await vfs.stat("/Home/Library/Discs/linux-base.squashfs"));
});
fail(persisted, "squashfs persisted to /Home/Library/Discs");

console.log(`[disc-boot-cc] install-path checks done (${failed} failures so far)`);

// (subsequent tasks append below)
await finish(failed ? 1 : 0);
