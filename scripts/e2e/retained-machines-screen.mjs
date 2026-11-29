#!/usr/bin/env node
// Deterministic geometry, raster, and lifecycle proof for Machines' retained
// guest-screen path. The mock backend paints the same fixed framebuffer as the
// real backends without boot timing or animated guest pixels.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const shot = process.env.YORE_E2E_SHOT || "/tmp/pc-950-retained-machines-screen.png";
const windowShot =
  process.env.YORE_E2E_WINDOW_SHOT || "/tmp/pc-950-retained-machines-screen-window.png";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

async function launchMock() {
  await page.evaluate(async () => {
    const store = await import("/apps/machines/store.ts");
    await store.createVm({
      name: "Retained Screen Proof",
      backendId: "mock",
      profileId: "mock-os",
    });
    await (await import("/sdk/system/apps.ts")).openApp("machines");
  });
  const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
  await manager.getByText("Retained Screen Proof", { exact: true }).first().click();
  await manager.getByText("Start", { exact: true }).click();
  const vm = page.locator('.yore-window[app="machines"]:not([name="Machines"])').last();
  await vm.getByText("Retained Screen Proof — running", { exact: true }).waitFor();
  return vm;
}

try {
  const user = `Retained Machines Screen ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar, yore-taskbar", { timeout: 30_000 });
  await page.addStyleTag({
    content:
      "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}",
  });
  let vm = await launchMock();
  const canvas = vm.locator("canvas");
  await canvas.waitFor();
  const snapshot = await canvas.evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement))
      throw new Error("VM canvas is not a canvas element");
    const canvasBox = element.getBoundingClientRect();
    const root = element.getRootNode();
    const windowElement =
      element.closest(".yore-window") || (root instanceof ShadowRoot ? root.host : null);
    if (!windowElement) throw new Error("VM window is missing");
    const windowBox = windowElement.getBoundingClientRect();
    return {
      backing: { width: element.width, height: element.height },
      canvas: {
        x: canvasBox.x,
        y: canvasBox.y,
        width: canvasBox.width,
        height: canvasBox.height,
      },
      window: { width: windowBox.width, height: windowBox.height },
    };
  });
  assert.deepEqual(snapshot.backing, { width: 320, height: 200 });
  assert(snapshot.window.width > 300 && snapshot.window.height > 220);
  assert(snapshot.canvas.width <= 320 && snapshot.canvas.height <= 200);
  await canvas.screenshot({ path: shot, animations: "disabled" });
  await vm.screenshot({ path: windowShot, animations: "disabled" });
  assert.deepEqual(errors, []);

  if (!referenceOnly) {
    await page.evaluate(() =>
      import("/sdk/system/apps.ts").then((registry) => {
        registry.killApp("machines");
      }),
    );
    await vm.waitFor({ state: "hidden", timeout: 20_000 });
    vm = await launchMock();
    await vm.locator("canvas").waitFor();
    assert.equal(await vm.locator("canvas").count(), 1);
    assert.deepEqual(errors, []);
  }

  console.log(JSON.stringify(snapshot));
  console.log("PASS Machines retained guest-screen geometry, raster, and lifecycle");
  console.log(`SHOT ${shot}`);
  console.log(`WINDOW_SHOT ${windowShot}`);
} finally {
  await browser.close();
}
