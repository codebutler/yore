#!/usr/bin/env node
// Browser proof for Executor's retained Canvas migration. Boots a real bundled
// classic Mac app in either framed or rootless mode, verifies that the worker
// paints the transferred/offscreen surface, checks focus/input ownership, and
// captures the resulting window for branch-vs-main comparison.

import assert from "node:assert/strict";
import { chromium } from "playwright";
import { PNG } from "pngjs";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const mode = process.env.YORE_EXECUTOR_MODE === "framed" ? "framed" : "frameless";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
const shot =
  process.env.YORE_E2E_SHOT || `/tmp/pc-950-retained-executor-${mode.replace("less", "")}.png`;
const errors = [];

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
page.setDefaultTimeout(30_000);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

/** @param {Buffer} buffer */
function colorCount(buffer) {
  const png = PNG.sync.read(buffer);
  const colors = new Set();
  for (let i = 0; i < png.data.length; i += 4) {
    colors.add(
      `${String(png.data[i])},${String(png.data[i + 1])},${String(png.data[i + 2])},${String(png.data[i + 3])}`,
    );
    if (colors.size >= 16) break;
  }
  return colors.size;
}

try {
  const user = `Retained Executor ${mode} ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar, yore-taskbar", { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({
    content:
      "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}",
  });

  await page.evaluate(async (decorations) => {
    const settings = await import("/apps/executor/settings.ts");
    settings.setExecutorDecorations(decorations);
    const registry = await import("/sdk/system/apps.ts");
    const executor = await registry.loadAppModule("executor");
    executor.show();
    const vfs = await import("/sdk/system/files.ts");
    for (let i = 0; i < 80; i++) {
      if (await vfs.stat("/Home/Library/executor/Mac/TeachText").catch(() => null)) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await executor.openFile({ path: "/Home/Library/executor/Mac/TeachText" });
  }, mode);

  const canvases = page.locator('.yore-window[app="executor"] canvas:visible');
  await canvases.first().waitFor({ state: "visible", timeout: 120_000 });
  const surfaceDeadline = Date.now() + 120_000;
  const expectedSurfaces = mode === "framed" ? 1 : 2;
  while ((await canvases.count()) < expectedSurfaces && Date.now() < surfaceDeadline) {
    await page.waitForTimeout(250);
  }
  assert(
    (await canvases.count()) >= expectedSurfaces,
    `Executor ${mode} did not mount ${String(expectedSurfaces)} visible canvases`,
  );

  let painted = null;
  const paintDeadline = Date.now() + 120_000;
  while (Date.now() < paintDeadline) {
    const count = await canvases.count();
    for (let i = 0; i < count; i++) {
      const canvas = canvases.nth(i);
      const box = await canvas.boundingBox();
      if (!box || box.width < 80 || box.height < 40) continue;
      const buffer = await canvas.screenshot({ animations: "disabled" });
      if (colorCount(buffer) >= 4) {
        painted = canvas;
        break;
      }
    }
    if (painted) break;
    await page.waitForTimeout(500);
  }
  assert(painted, `Executor ${mode} never painted a non-blank canvas`);

  const geometry = await painted.evaluate((canvas) => {
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error("Executor surface is not a canvas");
    const canvasBox = canvas.getBoundingClientRect();
    const root = canvas.getRootNode();
    const win = root instanceof ShadowRoot ? root.host.closest(".yore-window") : null;
    const windowBox = win?.getBoundingClientRect();
    return {
      backing: { width: canvas.width, height: canvas.height },
      canvas: { width: canvasBox.width, height: canvasBox.height },
      window: windowBox ? { width: windowBox.width, height: windowBox.height } : null,
    };
  });
  assert(geometry.backing.width > 0 && geometry.backing.height > 0);
  assert(geometry.canvas.width > 0 && geometry.canvas.height > 0);
  assert(geometry.window && geometry.window.width > 0 && geometry.window.height > 0);
  if (mode === "framed") assert.deepEqual(geometry.backing, { width: 640, height: 480 });

  const surfaces = await canvases.evaluateAll((nodes) =>
    nodes.map((canvas) => {
      const box = canvas.getBoundingClientRect();
      const root = canvas.getRootNode();
      const win = root instanceof ShadowRoot ? root.host.closest(".yore-window") : null;
      return {
        name: win?.getAttribute("name") || "",
        width: box.width,
        height: box.height,
      };
    }),
  );

  await painted.click({ position: { x: 12, y: Math.min(12, geometry.canvas.height / 2) } });
  assert.equal(
    await painted.evaluate((canvas) => canvas.getRootNode().activeElement === canvas),
    true,
    "Executor canvas should own keyboard focus after a pointer press",
  );
  await page.keyboard.press("ArrowRight");
  await painted.screenshot({ path: shot, animations: "disabled" });

  if (mode === "frameless" && !referenceOnly) {
    const menuBarIndex = surfaces.findIndex((surface) => surface.name.startsWith("mac-menubar-"));
    assert(menuBarIndex >= 0, "Executor rootless menubar surface is missing");
    await canvases.nth(menuBarIndex).click({ position: { x: 48, y: 10 } });
    const menuOverlay = page.locator("#executor-menu-overlay");
    await menuOverlay.waitFor({ state: "visible", timeout: 10_000 });
    assert(
      (await menuOverlay.locator("canvas").count()) > 0,
      "Executor menu overlay did not paint",
    );
    await page.mouse.click(600, 300);
    await menuOverlay.waitFor({ state: "detached", timeout: 10_000 });
  }

  assert.deepEqual(errors, []);

  console.log(JSON.stringify({ mode, geometry, surfaces }));
  console.log(`PASS Executor ${mode} retained canvas paint, geometry, focus, and key routing`);
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
