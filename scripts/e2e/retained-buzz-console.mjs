import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Live output, lifecycle, and visual proof for Buzz's script console.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 900, height: 620 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Buzz Console ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const consoleView = await import("/apps/buzz/scripts/console.ts");
    consoleView.noteLoaded();
    consoleView.noteLoaded();
    consoleView.append("greeter", "hello from the retained proof");
    consoleView.append("weather", "network unavailable", true);
    await consoleView.showConsole();
    window.__buzzConsoleProof = consoleView;
  });

  const win = page.locator('.yore-window[app="buzz"][name="Buzz Console"]');
  await win.getByText(/hello from the retained proof/).waitFor({ timeout: 30_000 });
  await win.getByText(/2 scripts loaded · 1 error/).waitFor();
  await page.waitForTimeout(300);

  const phase = referenceOnly ? "before" : "after";
  const shot = `${out}/pc-950-buzz-console-${phase}.png`;
  await win.screenshot({ path: shot });
  const png = readFileSync(shot);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [640, 360]);

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Buzz Console reference render");
  } else {
    assert.equal(await win.evaluate((node) => Boolean(window.__pcE2E?.root(node))), true);
    await page.evaluate(() => window.__buzzConsoleProof?.append("greeter", "live append"));
    await win.getByText(/live append/).waitFor();
    await win.locator(".yore-close").click();
    await win.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual(errors, []);
    console.log("PASS retained Buzz Console live output and close");
  }
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
