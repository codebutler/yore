#!/usr/bin/env node
// Runtime and visual proof for WASM-4's retained console migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const shot = process.env.YORE_E2E_SHOT || "/tmp/pc-950-retained-wasm4.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));
await page.route("https://wasm4.org/carts/*.png", (route) => route.abort());

try {
  const user = `Retained WASM4 ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.getByText("Trash", { exact: true }).first().waitFor({ timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("wasm4")),
  );

  const win = page.locator('.yore-window[app="wasm4"]');
  const search = win.getByLabel("Search games");
  const tiles = win.locator(".w4-catalog-tile");
  await search.waitFor({ timeout: 20_000 });
  await tiles.first().waitFor({ timeout: 20_000 });
  await win.locator(".w4-tile-thumb img").evaluateAll((images) => {
    for (const image of images) image.remove();
  });
  await page.waitForFunction(() => {
    const win = document.querySelector('.yore-window[app="wasm4"]');
    if (!win) return false;
    const style = getComputedStyle(win);
    return style.opacity === "1" && style.transform === "matrix(1, 0, 0, 1, 0, 0)";
  });
  assert.equal(await tiles.count(), 143);
  assert.equal(await win.locator("wasm4-app").count(), 0);
  assert.deepEqual(errors, []);

  const snapshot = {
    window: await win.boundingBox(),
    windowStyle: await win.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        transform: style.transform,
        transition: style.transition,
        animation: style.animation,
        opacity: style.opacity,
        inlineStyle: element.getAttribute("style"),
        className: element.getAttribute("class") ?? "",
      };
    }),
    stage: await win.locator(".w4-stage").boundingBox(),
    // The window's toolbar slot (frame chrome, first in the frame); the
    // catalog's search row is a second toolbar inside the body.
    toolbar: await win.getByRole("toolbar").first().boundingBox(),
    search: await search.boundingBox(),
    openButton: await win.getByRole("button", { name: "Open Cartridge…" }).boundingBox(),
    firstTile: await tiles.first().boundingBox(),
  };
  await win.screenshot({ path: shot });

  await win.getByRole("button", { name: "Open Cartridge…" }).click();
  const picker = page.locator(".yore-dialog-resizable");
  await picker.waitFor({ timeout: 20_000 });
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  await picker.waitFor({ state: "hidden", timeout: 20_000 });

  await search.fill("2048");
  assert.equal(
    await tiles.evaluateAll((elements) => elements.filter((element) => !element.hidden).length),
    1,
  );
  assert.equal(await tiles.filter({ hasText: "2048" }).first().isVisible(), true);

  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => {
      registry.killApp("wasm4");
    }),
  );
  await win.waitFor({ state: "hidden", timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("wasm4")),
  );
  const relaunched = page.locator('.yore-window[app="wasm4"]');
  await relaunched.getByLabel("Search games").waitFor({ timeout: 20_000 });
  await relaunched.locator(".w4-catalog-tile").first().waitFor({ timeout: 20_000 });
  assert.equal(await relaunched.locator(".w4-catalog-tile").count(), 143);
  assert.deepEqual(errors, []);

  console.log(JSON.stringify(snapshot));
  console.log("PASS WASM-4 retained console rendered, filtered, and relaunched");
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
