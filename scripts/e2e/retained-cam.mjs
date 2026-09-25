#!/usr/bin/env node
// Focused runtime and visual proof for Cam's retained camera-source migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const shot = process.env.YORE_E2E_SHOT || "/tmp/pc-950-retained-cam.png";
const fakeCamera = process.env.YORE_E2E_FAKE_CAMERA === "1";
const errors = [];
const consoleErrors = [];
const args = ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
if (fakeCamera) {
  args.push("--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream");
}
const browser = await chromium.launch({ args });
const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
if (fakeCamera) await context.grantPermissions(["camera"], { origin: base });
const page = await context.newPage();
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});

try {
  const user = `Retained Cam ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  try {
    await page.getByText("Trash", { exact: true }).first().waitFor({ timeout: 20_000 });
  } catch (error) {
    console.error(
      JSON.stringify({
        url: page.url(),
        text: (await page.locator("body").innerText()).slice(0, 500),
        errors,
        consoleErrors,
      }),
    );
    throw error;
  }
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("cam")),
  );

  const win = page.locator('.yore-window[app="cam"]');
  await win.waitFor();
  await win.getByText("SNAP", { exact: true }).waitFor();
  if (fakeCamera) {
    await win.getByText(/\d+×\d+ · \d+fps/).waitFor({ timeout: 20_000 });
    await win.getByRole("button", { name: "SNAP", exact: true }).click();
    try {
      await page.waitForFunction(
        async () => {
          const entries = await (await import("/sdk/system/files.ts")).list("/Home/Desktop");
          return entries.some((entry) => entry.name.startsWith("Snap-"));
        },
        { timeout: 20_000 },
      );
    } catch (error) {
      console.error(JSON.stringify({ errors, consoleErrors }));
      throw error;
    }
  } else {
    await win
      .getByText(/NO CAMERA|NO SIGNAL|PERMISSION DENIED/)
      .first()
      .waitFor({ timeout: 20_000 });
  }
  await page.waitForTimeout(1_000);

  const snapButton = win.getByText("SNAP", { exact: true });
  const canvases = win.locator("canvas");
  const video = win.locator("video").first();
  const noSignal = win.getByText("NO SIGNAL", { exact: true });
  const snapshot = {
    window: await win.boundingBox(),
    snapButton: await snapButton.boundingBox(),
    canvases: await canvases.evaluateAll((elements) =>
      elements.map((element) => {
        const canvas = element;
        const box = canvas.getBoundingClientRect();
        return {
          box: { x: box.x, y: box.y, width: box.width, height: box.height },
          backing: { width: canvas.width, height: canvas.height },
          opacity: getComputedStyle(canvas).opacity,
        };
      }),
    ),
    video: await video.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        box: { x: box.x, y: box.y, width: box.width, height: box.height },
        opacity: getComputedStyle(element).opacity,
        controls: element.controls,
      };
    }),
    noSignal: await noSignal.evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          box: { x: box.x, y: box.y, width: box.width, height: box.height },
          font: style.font,
          letterSpacing: style.letterSpacing,
          lineHeight: style.lineHeight,
          color: style.color,
        };
      }),
    ),
    text: (await win.innerText()).replace(/\s+/g, " ").trim(),
  };

  assert(snapshot.snapButton, "Cam toolbar did not render");
  assert(snapshot.canvases.length >= 1, "Cam output canvas did not render");
  assert(snapshot.video, "Cam camera source did not render");
  assert.deepEqual(errors, []);
  await win.screenshot({ path: shot });
  console.log(JSON.stringify(snapshot));
  console.log(`PASS Cam ${fakeCamera ? "fake-camera frame pipeline" : "no-camera state"}`);
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
