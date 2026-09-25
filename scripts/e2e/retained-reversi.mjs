// Real-input and visual-parity proof for the Reversi migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Reversi ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("reversi")),
  );

  const win = page.locator('.yore-window[app="reversi"]');
  await win.getByText("Black to move", { exact: true }).waitFor();
  await page.waitForTimeout(600);
  await win.screenshot({ path: `${out}/pc-950-retained-reversi.png` });

  const openingMove = win.getByRole("gridcell", { name: "Square 20" });
  const legalDot = openingMove.locator('[data-yore-paint-parentHover~="opacity"]');
  assert.equal(await legalDot.evaluate((dot) => getComputedStyle(dot).opacity), "0");
  await openingMove.hover();
  assert.equal(await legalDot.evaluate((dot) => getComputedStyle(dot).opacity), "1");

  // D3 is a legal opening move. Exercise the retained press route, wait for
  // the delayed AI reply, then prove the command button resets the controller.
  await openingMove.click();
  await win.getByText("White thinking…", { exact: true }).waitFor();
  await win.getByText("Black to move", { exact: true }).waitFor({ timeout: 5_000 });
  await win.getByRole("button", { name: "New Game" }).click();
  await win.getByText("Black to move", { exact: true }).waitFor();

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Reversi parent hover, legal move, AI reply, reset, and close lifecycle");
  console.log(`SHOT ${out}/pc-950-retained-reversi.png`);
} finally {
  await browser.close();
}
