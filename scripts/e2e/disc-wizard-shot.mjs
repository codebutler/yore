// scripts/e2e/disc-wizard-shot.mjs — run after the dev server is up.
// Captures the installer wizard at 62% progress and saves as webp.
import { chromium } from "playwright";
import { execFileSync } from "child_process";
import { existsSync, unlinkSync } from "fs";
const BASE = process.argv[2] || "http://localhost:8099";
const OUT_DIR = ".screenshots/feat-disc-package-system";
const OUT_PNG = `${OUT_DIR}/setup-wizard-tmp.png`;
const OUT_WEBP = `${OUT_DIR}/setup-wizard.webp`;

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.goto(`${BASE}/?user=Tester`, { waitUntil: "networkidle" });
await page.evaluate(async () => {
  const { loadAppModule } = await import("/js/app-registry.js");
  const installer = await loadAppModule("installer");
  const ui = installer.installerUI();
  await ui.begin({ title: "Sample Disc", totalBytes: 1_000_000 });
  ui.progress(620_000);
});
await page.waitForSelector('cb-window[app="installer"]');
await page.locator('cb-window[app="installer"]').screenshot({ path: OUT_PNG });
await browser.close();

// Convert PNG to webp using ImageMagick (cwebp not available in env)
execFileSync("convert", [OUT_PNG, OUT_WEBP]);
// Clean up temp PNG
unlinkSync(OUT_PNG);

if (existsSync(OUT_WEBP)) {
  console.log(`Screenshot saved: ${OUT_WEBP}`);
} else {
  console.error("ERROR: screenshot not found");
  process.exit(1);
}
