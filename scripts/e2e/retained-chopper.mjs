#!/usr/bin/env node
// Browser proof for Chopper's retained-surface migration. The default menu
// pauses simulation before the first frame, so a seeded RNG gives us a stable
// window image for exact fresh-main comparison. The interaction checks then
// exercise both canvases, the HUD, order panel, pause menu, and mute control.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const shot = process.env.YORE_E2E_SHOT || "/tmp/pc-950-retained-chopper.png";
const orderShot = process.env.YORE_E2E_ORDER_SHOT;
const errors = [];

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
page.setDefaultTimeout(30_000);
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

await page.addInitScript(() => {
  let state = 0x950c0ffe;
  Math.random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
});

try {
  const user = `Retained Chopper ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar, yore-taskbar");
  await page.evaluate(async () => {
    await document.fonts.ready;
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("chopper");
  });

  const win = page.locator('.yore-window[app="chopper"]');
  await win.waitFor({ state: "visible" });
  const canvases = win.locator("canvas:visible");
  await expectCount(canvases, 2, "Chopper should expose radar and battlefield canvases");
  await win.getByText("CHOPPER", { exact: true }).waitFor({ state: "visible" });
  await win.getByRole("button", { name: "New Game — Tutorial" }).waitFor({ state: "visible" });
  await win.getByRole("button", { name: "New Game — Armor Alley" }).waitFor({ state: "visible" });
  await win.getByRole("button", { name: "New Game — Net Battle" }).waitFor({ state: "visible" });

  const menuButtonStyle = await win
    .getByRole("button", { name: "New Game — Tutorial" })
    .evaluate((button) => {
      const style = getComputedStyle(button);
      const box = button.getBoundingClientRect();
      return {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        letterSpacing: style.letterSpacing,
        lineHeight: style.lineHeight,
        padding: style.padding,
        border: style.border,
        boxSizing: style.boxSizing,
        color: style.color,
        width: box.width,
        height: box.height,
      };
    });
  const fundsStyle = await win.locator("#chopper-funds, .chopper-funds").evaluate((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const value = element.querySelector("#chopper-funds-value, .chopper-funds-val");
    const valueBox = value?.getBoundingClientRect();
    return {
      text: element.textContent,
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      letterSpacing: style.letterSpacing,
      lineHeight: style.lineHeight,
      display: style.display,
      gap: style.gap,
      box: { left: box.left, top: box.top, width: box.width, height: box.height },
      valueBox: valueBox
        ? { left: valueBox.left, top: valueBox.top, width: valueBox.width, height: valueBox.height }
        : null,
    };
  });

  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}",
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    for (const windowNode of document.querySelectorAll(".yore-window")) {
      const root = windowNode.shadowRoot;
      if (root) root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    }
  });

  // The default menu pauses the initial game. Two frames are enough for both
  // canvases to settle without advancing simulation state.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const geometry = await canvases.evaluateAll((nodes) =>
    nodes.map((node) => {
      const canvas = /** @type {HTMLCanvasElement} */ (node);
      const box = canvas.getBoundingClientRect();
      return {
        backing: { width: canvas.width, height: canvas.height },
        client: { width: box.width, height: box.height },
      };
    }),
  );
  assert.equal(geometry[0].client.height, 28, "radar height changed");
  assert.equal(Math.round(geometry[0].backing.width), Math.round(geometry[0].client.width));
  assert.equal(geometry[0].backing.height, 28);
  assert.equal(Math.round(geometry[1].backing.width), Math.round(geometry[1].client.width));
  assert.equal(Math.round(geometry[1].backing.height), Math.round(geometry[1].client.height));

  const buffer = await win.screenshot({ path: shot, animations: "disabled" });
  const hash = createHash("sha256").update(buffer).digest("hex");

  await win.getByRole("button", { name: "New Game — Armor Alley" }).click();
  await win.getByRole("button", { name: "Pause" }).waitFor({ state: "visible" });
  await page.keyboard.press("Tab");
  await win.getByText("ORDER UNITS", { exact: true }).waitFor({ state: "visible" });
  if (orderShot) {
    await canvases.evaluateAll((nodes) => {
      for (const node of nodes) /** @type {HTMLElement} */ (node).style.visibility = "hidden";
    });
    await win
      .locator("#chopper-order-panel, .chopper-order-panel")
      .screenshot({ path: orderShot, animations: "disabled" });
  }
  await page.keyboard.press("KeyP");
  await win.getByText("PAUSED", { exact: true }).waitFor({ state: "visible" });

  const mute = win.locator("#chopper-mute, .chopper-mute");
  await mute.click();
  assert.equal(await mute.locator(".px-volume-x").count(), 1, "mute icon did not update");
  assert.deepEqual(errors, []);

  console.log(JSON.stringify({ geometry, menuButtonStyle, fundsStyle, hash }));
  console.log("PASS Chopper canvases, HUD, order panel, pause menu, and mute control");
  console.log(`SHOT ${shot}`);
  if (orderShot) console.log(`ORDER_SHOT ${orderShot}`);
} finally {
  await browser.close();
}

async function expectCount(locator, count, message) {
  const deadline = Date.now() + 30_000;
  while ((await locator.count()) !== count && Date.now() < deadline) {
    await page.waitForTimeout(50);
  }
  assert.equal(await locator.count(), count, message);
}
