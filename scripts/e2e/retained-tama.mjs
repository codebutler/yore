// Real-paint, captured-hold, keyboard, toggle, identity, and lifecycle proof
// for Tama's #950 retained migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const consoleErrors = [];
const requestFailures = [];
const badResponses = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("requestfailed", (request) =>
  requestFailures.push(`${request.url()}: ${request.failure()?.errorText ?? "failed"}`),
);
page.on("response", (response) => {
  if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`);
});

try {
  await page.addInitScript(() => {
    window.__retainedTamaMessages = [];
  });

  const user = `Retained Tama ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    await vfs.mkdir("/Home/Library/Tama").catch(() => {});
    const blob = new Blob([new Uint8Array(12_288)], { type: "application/octet-stream" });
    await vfs.write("/Home/Library/Tama/tama.b", {
      type: "file",
      blob,
      mime: "application/octet-stream",
      size: blob.size,
      origName: "tama.b",
      versioning: false,
    });
  });
  await page.evaluate(async () => {
    const { TamaStore } = await import("/js/apps/tama/store.ts");
    const button = TamaStore.prototype.button;
    const tap = TamaStore.prototype.tap;
    const dispose = TamaStore.prototype.dispose;
    TamaStore.prototype.button = function (btn, down) {
      window.__retainedTamaMessages.push({ t: "button", btn, down });
      return button.call(this, btn, down);
    };
    TamaStore.prototype.tap = function (btn) {
      window.__retainedTamaMessages.push({ t: "tap", btn });
      return tap.call(this, btn);
    };
    TamaStore.prototype.dispose = function () {
      window.__retainedTamaMessages.push({ t: "dispose" });
      return dispose.call(this);
    };
  });
  const moduleError = await page.evaluate(() =>
    import("/js/apps/tama/view.ts").then(
      () => null,
      (error) => String(error?.stack || error?.message || error),
    ),
  );
  assert.equal(moduleError, null, moduleError ?? undefined);
  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    const app = await registry.loadAppModule("tama");
    await app.show();
    window.__retainedTamaApp = app;
  });

  const win = page.locator('.yore-window[app="tama"]');
  try {
    await win.getByText("Running", { exact: true }).waitFor({ timeout: 20_000 });
  } catch (error) {
    const viewState = await page.evaluate(() => {
      const view = window.__retainedTamaApp?.active?.();
      return view
        ? {
            lifecycle: view.root?.lifecycle,
            childCount: view.root?.childNodes?.length,
            status: view.store?.status?.get?.(),
            error: view.store?.error?.get?.(),
          }
        : null;
    });
    const shadowHTML = await win.evaluate((element) => element.shadowRoot?.innerHTML ?? null);
    throw new Error(
      `Tama did not reach Running. View: ${JSON.stringify(viewState)}; window text: ${JSON.stringify(await win.innerText())}; shadow: ${JSON.stringify(shadowHTML)}; page text: ${JSON.stringify(await page.locator("body").innerText())}; page errors: ${JSON.stringify(errors)}; console errors: ${JSON.stringify(consoleErrors)}; request failures: ${JSON.stringify(requestFailures)}; bad responses: ${JSON.stringify(badResponses)}`,
      { cause: error },
    );
  }
  const canvas = win.locator('canvas[aria-label="Tama LCD"]');
  await canvas.waitFor();
  const lcd = await canvas.evaluate((element) => {
    const context = element.getContext("2d");
    const pixels = context.getImageData(0, 0, element.width, element.height).data;
    const colors = new Set();
    let painted = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3]) painted++;
      colors.add(`${pixels[index]},${pixels[index + 1]},${pixels[index + 2]},${pixels[index + 3]}`);
    }
    return {
      backingWidth: element.width,
      backingHeight: element.height,
      cssWidth: element.offsetWidth,
      cssHeight: element.offsetHeight,
      imageRendering: getComputedStyle(element).imageRendering,
      painted,
      colorCount: colors.size,
      corner: Array.from(pixels.slice(0, 4)),
    };
  });
  assert.deepEqual(
    { width: lcd.backingWidth, height: lcd.backingHeight },
    { width: 171, height: 147 },
  );
  assert.equal(lcd.cssWidth, 342);
  assert.equal(lcd.cssHeight, 294);
  assert.equal(lcd.imageRendering, "pixelated");
  assert.equal(lcd.painted, 171 * 147);
  assert.ok(lcd.colorCount >= 3, JSON.stringify(lcd));
  assert.deepEqual(lcd.corner, [170, 184, 148, 255]);

  await canvas.evaluate((element) => (window.__retainedTamaCanvas = element));
  const a = win.getByRole("button", { name: "A", exact: true });
  const aBox = await a.boundingBox();
  assert.ok(aBox);
  await page.mouse.move(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(aBox.x + aBox.width + 80, aBox.y + aBox.height + 40);
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.deepEqual(
    await page.evaluate(() =>
      window.__retainedTamaMessages.filter(
        (message) => message.t === "button" && message.btn === 0,
      ),
    ),
    [
      { t: "button", btn: 0, down: true },
      { t: "button", btn: 0, down: false },
    ],
  );

  await win.locator(".yore-titlebar").click({ position: { x: 120, y: 10 } });
  await page.keyboard.press("s");
  await page.waitForTimeout(100);
  const afterKeyboard = await page.evaluate(() => window.__retainedTamaMessages);
  assert.ok(
    afterKeyboard.some((message) => message.t === "tap" && message.btn === 1),
    JSON.stringify(afterKeyboard),
  );

  const mute = win.getByRole("button", { name: "Mute" });
  await mute.click();
  const unmute = win.getByRole("button", { name: "Unmute" });
  await unmute.waitFor();
  assert.equal(await unmute.getAttribute("aria-pressed"), "true");
  assert.equal(await canvas.evaluate((element) => element === window.__retainedTamaCanvas), true);

  await win.screenshot({ path: `${out}/pc-950-retained-tama.png` });
  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  await page.waitForTimeout(1_000);
  const afterClose = await page.evaluate(() => window.__retainedTamaMessages);
  assert.ok(
    afterClose.some((message) => message.t === "dispose"),
    JSON.stringify(afterClose),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(requestFailures, []);
  assert.deepEqual(badResponses, []);
  console.log(
    "PASS Tama retained LCD paint, captured hold, keyboard, toggle, identity, and disposal",
  );
  console.log(`SHOT ${out}/pc-950-retained-tama.png`);
} finally {
  await browser.close();
}
