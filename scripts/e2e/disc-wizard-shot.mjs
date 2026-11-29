// scripts/e2e/disc-wizard-shot.mjs — run after the dev server is up.
// Drives the real installer UI through its three pages (Welcome → install →
// Finish) and saves a webp of each.
import { chromium } from "playwright";
import { execFileSync } from "child_process";
import { existsSync, unlinkSync } from "fs";

const BASE = process.argv[2] || "http://localhost:8099";
const OUT_DIR = ".screenshots/feat-disc-package-system";
const WIN = '.yore-window[app="installer"]';

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.goto(`${BASE}/?user=Tester`, { waitUntil: "networkidle" });

/** @param {string} name */
async function snap(name) {
  const png = `${OUT_DIR}/${name}-tmp.png`;
  const webp = `${OUT_DIR}/${name}.webp`;
  await page.locator(WIN).screenshot({ path: png });
  execFileSync("convert", [png, webp]); // cwebp not in env; ImageMagick is
  unlinkSync(png);
  if (!existsSync(webp)) {
    console.error(`ERROR: ${webp} not written`);
    process.exit(1);
  }
  console.log(`Screenshot saved: ${webp}`);
}

// Start begin() (shows Welcome, waits for Next) — don't await; stash on window.
await page.evaluate(async () => {
  const { loadInstallerApp } = await import("/scripts/e2e/lib/installer-app.ts");
  const installer = await loadInstallerApp();
  window.__ui = installer.installerUI();
  window.__begin = window.__ui.begin({ title: "Sample Disc", totalBytes: 1_000_000 });
});

// 1. Welcome page.
await page.waitForSelector(`${WIN} [aria-label="Installer welcome"]:not([hidden])`, {
  timeout: 10_000,
});
await snap("setup-welcome");

// 2. Install page — click Next, then drive the progress bar to 62%.
await page.locator(`${WIN} [aria-label="Installer next"]`).click({ timeout: 10_000 });
await page.waitForSelector(`${WIN} [aria-label="Installer progress"]:not([hidden])`, {
  timeout: 10_000,
});
await page.evaluate(() => window.__ui?.progress(620_000));
await snap("setup-wizard");

// 3. Finish page.
await page.evaluate(() => {
  window.__finish = window.__ui?.finish();
});
await page.waitForSelector(`${WIN} [aria-label="Installer finish"]:not([hidden])`, {
  timeout: 10_000,
});
await snap("setup-finish");

await browser.close();
