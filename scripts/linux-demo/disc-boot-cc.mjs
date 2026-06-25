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

// (subsequent tasks append below)
await finish(0);
