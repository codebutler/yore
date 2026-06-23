// scripts/e2e/sample-demo.mjs
// E2E test: launch sampledisc app, verify disc mounts, verify auto-unmount on quit.
// Usage: node scripts/e2e/sample-demo.mjs [base-url]
import { chromium } from "playwright";
import { readFileSync, existsSync } from "fs";
import { execFileSync } from "child_process";

const BASE = process.argv[2] || "http://localhost:8096";
const OUT_DIR = ".screenshots/feat-disc-package-system";
const OUT_PNG = `${OUT_DIR}/sample-demo-tmp.png`;
const OUT_WEBP = `${OUT_DIR}/sample-demo.webp`;
const ISO_PATH = "test-fixtures/sample-disc.iso";

let passed = 0;
let failed = 0;

function assert(label, value) {
  if (value) {
    console.log(`PASS: ${label}`);
    passed++;
  } else {
    console.error(`FAIL: ${label}`);
    failed++;
  }
}

async function poll(fn, timeoutMs, intervalMs = 300) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();

// Intercept the sample package download and serve the local fixture instead.
const isoBytes = readFileSync(ISO_PATH);
const pkgUrl = "https://pc-previews.eric-c6b.workers.dev/packages/sample/1.iso";
await page.route(pkgUrl, (route) => {
  route.fulfill({
    status: 200,
    headers: {
      "content-type": "application/x-iso9660-image",
      "content-length": String(isoBytes.length),
      // The real Worker must send both of these for a cross-origin fetch to
      // read the bytes under COEP require-corp (see infra/preview-worker).
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
    },
    body: isoBytes,
  });
});

await page.goto(`${BASE}/?user=Tester`, { waitUntil: "networkidle" });
await page.evaluate(() => {
  localStorage["cb.boot.mobileWarningDismissed"] = "1";
});

// Launch sampledisc via the registry openApp.
await page.evaluate(async () => {
  const { openApp } = await import("/js/app-registry.js");
  await openApp("sampledisc");
});

// Wait for the window to appear.
await page.waitForSelector('cb-window[app="sampledisc"]', { timeout: 10_000 });
assert("sampledisc window mounted", true);

// Walk the wizard: the demo's ensureDisc("sample") opens the Setup window on
// its Welcome page and blocks until Next, then on its Finish page until Finish.
const installerWin = 'cb-window[app="installer"]';
await page.waitForSelector(`${installerWin} [data-page="welcome"]:not([hidden])`, { timeout: 10_000 });
await page.locator(`${installerWin} .setup-next`).click({ timeout: 10_000 }); // Welcome → Next
await page.waitForSelector(`${installerWin} [data-page="finish"]:not([hidden])`, { timeout: 15_000 });
assert("wizard reached Finish page", true);
await page.locator(`${installerWin} .setup-next`).click({ timeout: 10_000 }); // Finish → close

// Poll until disc is mounted (status text updated, up to 15s).
const mounted = await poll(async () => {
  return page.evaluate(async () => {
    const { stat } = await import("/js/vfs/index.js");
    return !!(await stat("/Discs/Sample Disc"));
  });
}, 15_000);
assert("disc mounted at /Discs/Sample Disc", !!mounted);

// Assert window shows "Mounted at" in status (after the wizard resolves).
// Playwright locators pierce shadow roots.
const statusText = await poll(async () => {
  const t = await page
    .locator('cb-window[app="sampledisc"] .sd-status')
    .textContent({ timeout: 2_000 })
    .catch(() => "");
  return t.includes("Mounted at") ? t : null;
}, 8_000);
assert("status shows mount path", !!statusText);

// Screenshot the window.
const winEl = page.locator('cb-window[app="sampledisc"]');
await winEl.screenshot({ path: OUT_PNG });
execFileSync("convert", [OUT_PNG, OUT_WEBP]);
try {
  execFileSync("rm", [OUT_PNG]);
} catch {}
assert("screenshot saved", existsSync(OUT_WEBP));

// Quit via quitApp and check disc is ejected.
await page.evaluate(async () => {
  const { quitApp } = await import("/js/app-registry.js");
  await quitApp("sampledisc");
});

const ejected = await poll(async () => {
  return page.evaluate(async () => {
    const { stat } = await import("/js/vfs/index.js");
    const entry = await stat("/Discs/Sample Disc");
    return entry === null || entry === undefined;
  });
}, 5_000);
assert("disc ejected after quit", !!ejected);

await browser.close();

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
