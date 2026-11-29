// Sheet formula-field retained migration proof. Run against both the branch
// and a fresh main worktree; their pre-edit screenshots must compare exactly.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Sheet Formula ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar, yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const { loadAppModule } = await import("/sdk/system/apps.ts");
    const sheet = await loadAppModule("sheet");
    await sheet.show("/Home/Documents/Sheet/Formula Visual.sheet");
  });

  const sheet = page.locator('.yore-window[app="sheet"]');
  await sheet.waitFor({ timeout: 20_000 });
  const formula = sheet.locator('input[type="text"]').first();
  await formula.waitFor({ timeout: 20_000 });
  const grid = sheet.locator('[role="grid"]');
  await grid.waitFor();
  await page.waitForTimeout(600);

  const metrics = await formula.evaluate((input) => {
    const style = getComputedStyle(input);
    const rect = input.getBoundingClientRect();
    return {
      rect: { width: rect.width, height: rect.height },
      border: style.border,
      padding: style.padding,
      background: style.backgroundColor,
      color: style.color,
      fontSize: style.fontSize,
    };
  });
  assert.ok(metrics.rect.width > 100);
  assert.ok(Math.abs(metrics.rect.height - 22) < 1);

  await sheet.screenshot({ path: `${out}/pc-950-retained-sheet-formula.png` });

  await formula.fill("42");
  await formula.press("Enter");
  await page.waitForTimeout(100);
  // The grid's cells are retained Text widgets: A1's shows the committed value.
  await grid.getByText("42", { exact: true }).waitFor({ timeout: 5_000 });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(metrics));
  console.log("PASS retained Sheet formula value, key commit, and visual geometry");
} finally {
  await browser.close();
}
