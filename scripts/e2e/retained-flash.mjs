#!/usr/bin/env node
// Deterministic runtime and visual proof for Flash's retained console.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const shot = process.env.YORE_E2E_SHOT || "/tmp/pc-950-retained-flash.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

const catalog = [
  { identifier: "retained-one", title: "Retained One", year: 2001 },
  { identifier: "retained-two", title: "Retained Two", year: 2002 },
  { identifier: "retained-three", title: "Retained Three", year: 2003 },
  { identifier: "retained-four", title: "Retained Four", year: 2004 },
];
await page.route("https://archive.org/advancedsearch.php?*", async (route) => {
  const query = new URL(route.request().url()).searchParams.get("q") ?? "";
  const docs = query.includes("(two)") ? [catalog[1]] : catalog;
  await route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ response: { numFound: docs.length, docs } }),
  });
});
await page.route("https://pc-previews.eric-c6b.workers.dev/archive/img/*", (route) =>
  route.abort(),
);

async function openFlash() {
  await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("flash"));
  const window = page.locator('.yore-window[app="flash"]');
  await window.waitFor({ state: "visible" });
  await window.getByLabel("Search Flash games").waitFor({ state: "visible" });
  await window.locator(".fl-tile").first().waitFor({ state: "visible" });
  await window.locator(".fl-tile-thumb img").evaluateAll((images) => {
    for (const image of images) image.remove();
  });
  await page.waitForFunction(() => {
    const window = document.querySelector('.yore-window[app="flash"]');
    if (!window) return false;
    const style = getComputedStyle(window);
    return style.opacity === "1" && style.transform === "matrix(1, 0, 0, 1, 0, 0)";
  });
  return window;
}

try {
  await page.goto(`${base}/?user=Retained%20Flash&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload({ waitUntil: "domcontentloaded" });
  }
  await page.waitForSelector("#yore-taskbar, yore-taskbar", { timeout: 20_000 });

  const window = await openFlash();
  const search = window.getByLabel("Search Flash games");
  const tiles = window.locator(".fl-tile");
  assert.equal(await tiles.count(), 4);
  assert.deepEqual(errors, []);

  const snapshot = {
    window: await window.boundingBox(),
    stage: await window.locator(".fl-stage").boundingBox(),
    // The window's toolbar slot (frame chrome, first in the frame); the
    // catalog's search row is a second toolbar inside the body.
    toolbar: await window.getByRole("toolbar").first().boundingBox(),
    search: await search.boundingBox(),
    openButton: await window.getByRole("button", { name: /^Open Movie…/ }).boundingBox(),
    firstTile: await tiles.first().boundingBox(),
  };
  await window.screenshot({ path: shot, animations: "disabled" });

  await window.getByRole("button", { name: /^Open Movie…/ }).click();
  const picker = page.locator(".yore-dialog-resizable");
  await picker.waitFor({ timeout: 20_000 });
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  await picker.waitFor({ state: "hidden", timeout: 20_000 });

  await search.fill("two");
  for (let attempt = 0; attempt < 40 && (await tiles.count()) !== 1; attempt++) {
    await page.waitForTimeout(100);
  }
  assert.equal(await tiles.count(), 1);
  assert.match((await tiles.first().textContent()) ?? "", /Retained Two/);

  await page.evaluate(async () => {
    (await import("/sdk/system/apps.ts")).killApp("flash");
  });
  await window.waitFor({ state: "detached", timeout: 20_000 });
  const relaunched = await openFlash();
  assert.equal(await relaunched.locator(".fl-tile").count(), 4);
  assert.deepEqual(errors, []);

  console.log(JSON.stringify(snapshot));
  console.log("PASS Flash retained console rendered, searched, opened its picker, and relaunched");
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
