#!/usr/bin/env node
// Runtime and visual proof for ClassiCube's retained EngineSurface migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const shot = process.env.YORE_E2E_SHOT || "/tmp/pc-950-retained-classicube.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained ClassiCube ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.getByText("Trash", { exact: true }).first().waitFor({ timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("classicube")),
  );

  const win = page.locator('.yore-window[app="classicube"]');
  const canvas = win.locator("canvas");
  await canvas.waitFor({ timeout: 30_000 });
  await win.getByText("Loading ClassiCube…", { exact: true }).waitFor({
    state: "hidden",
    timeout: 60_000,
  });
  await page.waitForTimeout(1_000);

  const snapshot = await canvas.evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement))
      throw new Error("ClassiCube surface is not a canvas");
    const box = element.getBoundingClientRect();
    return {
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      backing: { width: element.width, height: element.height },
      visibility: getComputedStyle(element).visibility,
    };
  });
  assert.equal(await canvas.count(), 1);
  assert.equal(snapshot.visibility, "visible");
  assert(snapshot.backing.width >= 800);
  assert(snapshot.backing.height >= 500);
  assert.deepEqual(errors, []);
  await win.screenshot({ path: shot });

  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => {
      registry.killApp("classicube");
    }),
  );
  await win.waitFor({ state: "hidden", timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("classicube")),
  );
  const relaunched = page.locator('.yore-window[app="classicube"]');
  await relaunched.getByText("Loading ClassiCube…", { exact: true }).waitFor({
    state: "hidden",
    timeout: 60_000,
  });
  assert.equal(await relaunched.locator("canvas").count(), 1);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(snapshot));
  console.log("PASS ClassiCube retained engine surface booted and relaunched without page errors");
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
