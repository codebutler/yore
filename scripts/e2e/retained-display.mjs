// Real-input and visual-parity proof for the Appearance migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const shot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-display.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Display ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("settings-display");
  });

  const win = page.locator('.yore-window[app="settings-display"]');
  await win.getByText("Window effects", { exact: true }).waitFor();
  await page.waitForFunction(
    (selector) => getComputedStyle(document.querySelector(selector)).opacity === "1",
    '.yore-window[app="settings-display"]',
  );
  await win.screenshot({ path: `${out}/${shot}` });

  await win.getByRole("radio", { name: "Purple", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.accent === "purple");
  assert.equal(
    await win.getByRole("radio", { name: "Purple", exact: true }).getAttribute("aria-checked"),
    "true",
  );

  const snap = win.getByRole("checkbox", { name: "Snap windows to grid", exact: true });
  await snap.click();
  await page.waitForFunction(() =>
    import("/sdk/system/windows/internal/window-snap-prefs.ts").then(
      (prefs) => prefs.snapEnabled() === false,
    ),
  );

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("settings-display");
  });
  await win.waitFor({ state: "visible" });
  assert.equal(
    await win.getByRole("radio", { name: "Purple", exact: true }).getAttribute("aria-checked"),
    "true",
  );
  assert.equal(await snap.isChecked(), false);

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Appearance swatch, checkbox persistence, refresh, close lifecycle");
  console.log(`SHOT ${out}/${shot}`);
} finally {
  await browser.close();
}
