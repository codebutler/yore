// Real-input and visual-parity proof for the Speech migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const voiceShot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-speech.png";
const alertsShot = process.env.YORE_E2E_ALERTS_SHOT_NAME || "pc-950-retained-speech-alerts.png";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Speech ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("settings-speech");
  });

  const win = page.locator('.yore-window[app="settings-speech"]');
  await win.getByText("Slower", { exact: true }).waitFor();
  await page.waitForFunction(
    (selector) => getComputedStyle(document.querySelector(selector)).opacity === "1",
    '.yore-window[app="settings-speech"]',
  );
  await win.screenshot({ path: `${out}/${voiceShot}` });

  const nativeOptions = win.locator('select:has(option[value="alerts"])');
  if (await nativeOptions.count()) {
    await nativeOptions.selectOption("alerts");
  } else {
    await win.getByRole("button", { name: "Voice", exact: true }).click();
    await page.getByRole("menu").getByText("Talking Alerts", { exact: true }).click();
  }
  await win.getByText("Speak the alert text", { exact: true }).waitFor();
  await win.screenshot({ path: `${out}/${alertsShot}` });

  await win.getByRole("checkbox", { name: "Speak the phrase:", exact: true }).click();
  const nativePhrase = win.locator('select:has(option[value="random"])');
  if (await nativePhrase.count()) {
    await nativePhrase.selectOption("Pardon me!");
  } else {
    await win.getByRole("button", { name: "Random from the list", exact: true }).click();
    await page.getByRole("menu").getByText("Pardon me!", { exact: true }).click();
  }
  const delay = win.locator('input[type="range"]:visible');
  await delay.focus();
  await delay.press("End");
  await page.waitForFunction(() =>
    import("/sdk/system/speech/internal/alerts.ts").then(
      (alerts) =>
        alerts.alertPrefs().phraseOn &&
        alerts.alertPrefs().phrase === "Pardon me!" &&
        alerts.alertPrefs().delaySeconds === 60,
    ),
  );

  if (await nativeOptions.count()) {
    await nativeOptions.selectOption("voice");
  } else {
    await win.getByRole("button", { name: "Talking Alerts", exact: true }).click();
    await page.getByRole("menu").getByText("Voice", { exact: true }).click();
  }
  const nativeVoice = win.locator('select:has(option[value="sam"])');
  if (await nativeVoice.count()) {
    await nativeVoice.selectOption("sam");
  } else {
    await win.getByRole("button", { name: "classic synth", exact: true }).click();
    await page.getByRole("menu").getByText("1982 robot", { exact: true }).click();
  }
  await page.waitForFunction(() =>
    import("/sdk/system/speech.ts").then((tts) => tts.preferredVoice() === "sam"),
  );

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS Speech grouped select, page switch, checkboxes, slider, prefs, close lifecycle",
  );
  console.log(`SHOT ${out}/${voiceShot}`);
  console.log(`SHOT ${out}/${alertsShot}`);
} finally {
  await browser.close();
}
