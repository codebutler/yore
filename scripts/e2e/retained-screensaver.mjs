// Real-input and visual-parity proof for the Screen Saver migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const shot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-screensaver.png";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Screen Saver ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    const saverIds = registry.eligibleSaverIds();
    const orchestrator = await import("/sdk/system/screensaver.ts");
    orchestrator.setIdleTimeout(60);
    for (const id of saverIds) orchestrator.setSaverEnabled(id, true);
    await registry.openApp("settings-screensaver");
  });

  const win = page.locator('.yore-window[app="settings-screensaver"]');
  const saverNames = ["Bouncing Logo", "Flying Toasters", "Pipes", "Starfield"];
  for (const name of saverNames) await win.getByText(name, { exact: true }).waitFor();
  await page.waitForFunction((selector) => {
    const element = document.querySelector(selector);
    return element && getComputedStyle(element).opacity === "1";
  }, '.yore-window[app="settings-screensaver"]');
  await win.screenshot({ path: `${out}/${shot}` });

  /** @param {string} name */
  const checkboxFor = (name) =>
    win.getByText(name, { exact: true }).locator("..").locator('input[type="checkbox"]');
  await checkboxFor("Starfield").click();
  await page.waitForFunction(() =>
    import("/sdk/system/screensaver.ts").then(
      (orchestrator) => !orchestrator.getConfig().enabled.starfield,
    ),
  );

  const starfield = win.getByText("Starfield", { exact: true });
  const starfieldRow = starfield.locator("..");
  await page.mouse.move(0, 0);
  const beforeSelect = await starfield.evaluate((label) => {
    if (!label.parentElement) throw new Error("Saver row is missing");
    return getComputedStyle(label.parentElement).backgroundColor;
  });
  await starfield.click();
  await page.mouse.move(0, 0);
  await starfieldRow.evaluate(
    (row, before) =>
      new Promise((resolve) => {
        const poll = () => {
          if (getComputedStyle(row).backgroundColor !== before) resolve();
          else requestAnimationFrame(poll);
        };
        poll();
      }),
    beforeSelect,
  );
  const afterSelect = await starfield.evaluate((label) => {
    if (!label.parentElement) throw new Error("Saver row is missing");
    return getComputedStyle(label.parentElement).backgroundColor;
  });
  assert.notEqual(afterSelect, beforeSelect);
  await starfield.dblclick();
  await win.waitFor({ state: "visible" });

  const nativeTimeout = win.locator("select");
  if (await nativeTimeout.count()) {
    await nativeTimeout.selectOption("30");
  } else {
    await win.getByRole("button", { name: "1 minute", exact: true }).click();
    await page.getByRole("menu").getByText("30 seconds", { exact: true }).click();
  }
  await page.waitForFunction(() =>
    import("/sdk/system/screensaver.ts").then(
      (orchestrator) => orchestrator.getConfig().timeoutSec === 30,
    ),
  );

  for (const name of saverNames.slice(0, 3)) {
    await checkboxFor(name).click();
  }
  await win.getByText("Enable at least one saver to run when idle.", { exact: true }).waitFor();

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Screen Saver selection, checkbox isolation, timeout, opt-out, close lifecycle");
  console.log(`SHOT ${out}/${shot}`);
} finally {
  await browser.close();
}
