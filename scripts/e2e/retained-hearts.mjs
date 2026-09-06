// Real-pointer and visual-parity proof for Hearts' retained card scene (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Hearts ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    let seed = 0x950;
    Math.random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const registry = await import("/js/app-registry.ts");
    await registry.openApp("hearts");
  });

  const win = page.locator('.yore-window[app="hearts"]');
  await win.waitFor();
  const cards = win.locator('yore-playing-card, [data-yore-recipe="playing-card"]');
  await cards.first().waitFor();
  await page.waitForTimeout(800);
  assert.equal(await cards.count(), 52);
  await win.screenshot({ path: `${out}/pc-950-retained-hearts.png` });

  const winBox = await win.boundingBox();
  assert.ok(winBox);
  const south = [];
  for (let index = 0; index < (await cards.count()); index++) {
    const card = cards.nth(index);
    const box = await card.boundingBox();
    if (box && box.y > winBox.y + 390) south.push(card);
  }
  assert.equal(south.length, 13);
  for (const card of south.slice(0, 3)) await card.click({ position: { x: 12, y: 20 } });
  const pass = win.getByRole("button", { name: "Pass", exact: true });
  await pass.waitFor();
  assert.equal(await pass.isEnabled(), true);
  await win.getByText(/Pass 3 to . \(3\/3\)/).waitFor();

  await win.getByRole("button", { name: "New", exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await cards.count(), 52);
  await win.getByText(/Pass 3 to . \(0\/3\)/).waitFor();

  await page.evaluate(async () => {
    const registry = await import("/js/app-registry.ts");
    registry.quitApp("hearts");
  });
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Hearts retained cards, press selection, new game, and quit lifecycle");
  console.log(`SHOT ${out}/pc-950-retained-hearts.png`);
} finally {
  await browser.close();
}
