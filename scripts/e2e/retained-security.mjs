// Real-input and visual-parity proof for the Security migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const shot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-security.png";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Security ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const store = await import("/apps/settings-security/store.ts");
    await store.setPermission("calc", "always");
    await store.setPermission("tasks", "never");
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("settings-security");
  });

  const win = page.locator('.yore-window[app="settings-security"]');
  await win.getByText("2 apps under saved script decisions", { exact: true }).waitFor();
  await page.waitForFunction((selector) => {
    const element = document.querySelector(selector);
    return element && getComputedStyle(element).opacity === "1";
  }, '.yore-window[app="settings-security"]');
  await win.screenshot({ path: `${out}/${shot}` });

  /** @param {number} index @param {string} currentLabel @param {string} value @param {string} label */
  async function choose(index, currentLabel, value, label) {
    const native = win.locator("select").nth(index);
    if (await native.count()) {
      await native.selectOption(value);
      return;
    }
    await win.getByRole("button", { name: currentLabel, exact: true }).nth(index).click();
    await page.getByRole("menu").getByText(label, { exact: true }).click();
  }

  await choose(0, "Always", "never", "Never");
  // Await the actual permission read in Node: Playwright predicates do not await Promises.
  const permissionsDeadline = Date.now() + 30000;
  for (;;) {
    const saved = await page.evaluate(async () => {
      const { loadPermissions } = await import("/sdk/system/scripting.ts");
      return (await loadPermissions()).some((row) => row.appId === "calc" && row.value === "never");
    });
    if (saved) break;
    if (Date.now() > permissionsDeadline)
      throw new Error("Saved calc permission did not become never");
    await page.waitForTimeout(50);
  }
  await choose(0, "Never", "ask", "Ask");
  await win.getByText("1 app under a saved script decision", { exact: true }).waitFor();
  await choose(0, "Never", "ask", "Ask");
  await win.getByText("No scripts have asked for permission.", { exact: true }).waitFor();

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Security keyed rows, select persistence, empty state, close lifecycle");
  console.log(`SHOT ${out}/${shot}`);
} finally {
  await browser.close();
}
