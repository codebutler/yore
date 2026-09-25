// Real-input and visual-parity proof for the Add/Remove Programs migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const shot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-packages.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));
await page.route("https://pc-previews.eric-c6b.workers.dev/packages/**/latest.json", (route) =>
  route.fulfill({ status: 404, body: "" }),
);

try {
  const user = `Retained Packages ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("settings-packages");
  });

  const win = page.locator('.yore-window[app="settings-packages"]');
  await win.getByText("Linux System", { exact: true }).waitFor({ timeout: 30_000 });
  await win.getByText(/packages · \d+ installed/).waitFor();
  await page.waitForFunction(
    (selector) => getComputedStyle(document.querySelector(selector)).opacity === "1",
    '.yore-window[app="settings-packages"]',
  );
  await win.screenshot({ path: `${out}/${shot}` });

  const sampleInstall = win
    .getByText("Sample Disc", { exact: true })
    .locator("../..")
    .getByRole("button", { name: "Install", exact: true });
  await sampleInstall.scrollIntoViewIfNeeded();
  await sampleInstall.click();
  const installer = page.locator('.yore-window[app="installer"]');
  await installer.waitFor({ state: "visible" });
  await installer.locator(".yore-close").click();
  await installer.waitFor({ state: "hidden" });
  await win.waitFor({ state: "visible" });

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Packages keyed rows, scrolling, install launch, close lifecycle");
  console.log(`SHOT ${out}/${shot}`);
} finally {
  await browser.close();
}
