// Real-input and visual-parity proof for the Stickies body migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Stickies ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  const sticky = await page.evaluate(async () => {
    const [{ createStickyRecord }, registry, vfs] = await Promise.all([
      import("/apps/stickies/index.ts"),
      import("/sdk/system/apps.ts"),
      import("/sdk/system/files.ts"),
    ]);
    const stickyPath = await createStickyRecord({ x: 400, y: 320 });
    const entry = await vfs.stat(stickyPath);
    const app = await registry.loadAppModule("stickies");
    await app.show(stickyPath);
    return { path: stickyPath, id: entry.id };
  });

  const win = page.locator(
    `.yore-window[app="stickies"][data-instance-key="${String(sticky.id)}"]`,
  );
  const area = win.getByRole("textbox");
  await area.waitFor();
  await area.click();
  await page.waitForFunction(
    (element) => getComputedStyle(element).opacity === "1",
    await win.elementHandle(),
  );
  await area.fill("Remember the milk\nCall Alice at 3");
  await area.press("Tab");
  await page.waitForFunction(async (stickyPath) => {
    const vfs = await import("/sdk/system/files.ts");
    const entry = await vfs.stat(stickyPath);
    const record = await vfs.readById(entry.id);
    return record.body === "Remember the milk\nCall Alice at 3";
  }, sticky.path);
  await win.screenshot({ path: `${out}/pc-950-retained-stickies.png` });

  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    void registry.quitApp("stickies");
  });
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Stickies text input, persistence, focus, and quit lifecycle");
  console.log(`SHOT ${out}/pc-950-retained-stickies.png`);
} finally {
  await browser.close();
}
