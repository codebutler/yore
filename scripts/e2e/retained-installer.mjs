// Real-input and visual-parity proof for the Installer migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

const win = page.locator('.yore-window[app="installer"]');
/** @param {string} name */
const pageFor = (name) =>
  win.locator(`[aria-label="Installer ${name}"], yore-installer-${name}`).filter({ visible: true });

try {
  const user = `Retained Installer ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const { loadInstallerApp } = await import("/scripts/e2e/lib/installer-app.ts");
    const installer = await loadInstallerApp();
    window.__installerUi = installer.installerUI();
    window.__installerBegin = window.__installerUi.begin({
      title: "Sample Disc",
      totalBytes: 1_000_000,
    });
  });

  await pageFor("welcome").waitFor();
  await page.waitForFunction((selector) => {
    const element = document.querySelector(selector);
    return element && getComputedStyle(element).opacity === "1";
  }, '.yore-window[app="installer"]');
  await win.screenshot({ path: `${out}/pc-950-installer-welcome.png` });

  await win.getByRole("button", { name: "Installer next" }).click();
  await pageFor("progress").waitFor();
  await page.evaluate(() => window.__installerUi?.progress(620_000));
  await win.getByText("62%", { exact: true }).waitFor();
  await page.waitForTimeout(250);
  await win.screenshot({ path: `${out}/pc-950-installer-progress.png` });

  await page.evaluate(() => {
    window.__installerComponents = window.__installerUi?.chooseComponents({
      appTitle: "Sample Suite",
      components: [
        { pkgId: "core", title: "Core files", totalBytes: 4_700_000 },
        {
          pkgId: "docs",
          title: "Documentation",
          optional: true,
          state: "missing",
          totalBytes: 512_000,
        },
        {
          pkgId: "extras",
          title: "Extras",
          optional: true,
          state: "missing",
          totalBytes: 1_200_000,
        },
      ],
    });
  });
  await pageFor("components").waitFor();
  const docs = win.getByText("Documentation", { exact: true });
  await docs.click();
  await win.screenshot({ path: `${out}/pc-950-installer-components.png` });
  await win.getByRole("button", { name: "Installer next" }).click();
  assert.deepEqual(await page.evaluate(() => window.__installerComponents), ["core", "docs"]);

  await page.evaluate(() => {
    window.__installerFinish = window.__installerUi?.finish();
  });
  await pageFor("finish").waitFor();
  await win.screenshot({ path: `${out}/pc-950-installer-finish.png` });
  await win.getByRole("button", { name: "Installer next" }).click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Installer pages, progress, components, controls, and close lifecycle");
} finally {
  await browser.close();
}
