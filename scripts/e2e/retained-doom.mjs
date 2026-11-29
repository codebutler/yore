#!/usr/bin/env node
// Runtime and visual proof for DOOM's retained EngineSurface migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const shot = process.env.YORE_E2E_SHOT || "/tmp/pc-950-retained-doom.png";
const bootEngine = process.env.YORE_E2E_BOOT === "1";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained DOOM ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.getByText("Trash", { exact: true }).first().waitFor({ timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("doom")),
  );

  const win = page.locator('.yore-window[app="doom"]');
  const single = win.getByRole("button", { name: "Single Player", exact: true });
  const multi = win.getByRole("button", { name: "Multi Player", exact: true });
  await single.waitFor({ timeout: 20_000 });
  await multi.waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => {
    const win = document.querySelector('.yore-window[app="doom"]');
    if (!win) return false;
    const style = getComputedStyle(win);
    return style.opacity === "1" && style.transform === "matrix(1, 0, 0, 1, 0, 0)";
  });

  const snapshot = {
    window: await win.boundingBox(),
    canvas: await win.locator("canvas").boundingBox(),
    title: await win.getByText("DOOM", { exact: true }).last().boundingBox(),
    single: await single.boundingBox(),
    multi: await multi.boundingBox(),
  };
  assert.equal(await win.locator("canvas").count(), 1);
  assert.deepEqual(errors, []);
  await win.screenshot({ path: shot });

  if (bootEngine) {
    await single.click();
    const canvas = win.locator("canvas");
    await canvas.waitFor({ state: "visible", timeout: 60_000 });
    const canvasBox = await canvas.boundingBox();
    assert.deepEqual(canvasBox && { width: canvasBox.width, height: canvasBox.height }, {
      width: 640,
      height: 480,
    });
    assert.deepEqual(errors, []);
  }

  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => {
      registry.killApp("doom");
    }),
  );
  await win.waitFor({ state: "hidden", timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("doom")),
  );
  const relaunched = page.locator('.yore-window[app="doom"]');
  await relaunched.getByRole("button", { name: "Single Player", exact: true }).waitFor({
    timeout: 20_000,
  });
  assert.equal(await relaunched.locator("canvas").count(), 1);
  assert.deepEqual(errors, []);

  console.log(JSON.stringify(snapshot));
  console.log("PASS DOOM retained picker rendered and relaunched without page errors");
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
