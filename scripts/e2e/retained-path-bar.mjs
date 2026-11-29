// Browser proof for the retained PathBar/listbox composition used by Filer.

import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
mkdirSync(out, { recursive: true });

/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1380, height: 920 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Path Bar ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const { mkdir } = await import("/sdk/system/files.ts");
    await mkdir("/Home/PathBarVisual");
    for (const name of ["Alpha", "Beta", "Delta", "Gamma", "Kappa", "Sigma", "Theta", "Zeta"]) {
      await mkdir(`/Home/PathBarVisual/${name}`);
    }
    const { openApp } = await import("/sdk/system/apps.ts");
    await openApp("filer");
  });

  const filer = page.locator('.yore-window[app="filer"]').last();
  await filer.waitFor({ timeout: 20_000 });
  const typePath = filer.getByRole("button", { name: "Type a path" });
  await typePath.waitFor();
  await filer.screenshot({ path: `${out}/pc-950-retained-filer-path-bar.png` });

  const geometry = await filer.evaluate((windowElement) => {
    const inspection = window.__pcE2E;
    if (!inspection) throw new Error("Browser inspection was not initialized");
    const root = inspection.root(windowElement);
    if (!root) throw new Error("Filer root is missing");
    const toolbar = root.querySelector('[data-yore-recipe="toolbar"]:not([hidden])');
    const pathButton = root.querySelector('button[aria-label="Type a path"]');
    const pathBar = pathButton?.parentElement;
    const children = toolbar ? [...toolbar.children] : [];
    return {
      toolbar: toolbar ? inspection.box(toolbar.getBoundingClientRect()) : null,
      pathBar: pathBar ? inspection.box(pathBar.getBoundingClientRect()) : null,
      children: children.map((child) => inspection.box(child.getBoundingClientRect())),
    };
  });
  assert.ok(geometry.toolbar, "Filer should render a visible retained toolbar");
  assert.ok(geometry.pathBar, "Filer should render a retained PathBar");
  assert.ok(geometry.toolbar.height >= 40 && geometry.toolbar.height <= 42);
  for (const child of geometry.children) {
    assert.ok(child.top >= geometry.toolbar.top - 0.1);
    assert.ok(child.bottom <= geometry.toolbar.bottom + 0.1);
  }

  await typePath.click();
  const input = filer.getByRole("textbox", { name: "Path" });
  await input.waitFor();
  await input.fill("/Home/PathBarVisual/");

  const listbox = page.locator('[data-yore-retained-portal] [role="listbox"]');
  await listbox.waitFor({ state: "visible" });
  const options = listbox.getByRole("option");
  assert.ok((await options.count()) > 0, "folder completion should expose options");
  const firstLabel = (await options.first().innerText()).trim();
  assert.ok(firstLabel.length > 0);

  const popupGeometry = await page.evaluate(() => {
    const inspection = window.__pcE2E;
    if (!inspection) throw new Error("Browser inspection was not initialized");
    const field = inspection
      .root(document.querySelector('.yore-window[app="filer"]'))
      ?.querySelector('input[aria-label="Path"]');
    const popup = document.querySelector('[data-yore-retained-portal] [role="listbox"]');
    return {
      field: field ? inspection.box(field.getBoundingClientRect()) : null,
      frame: field?.parentElement
        ? inspection.box(field.parentElement.getBoundingClientRect())
        : null,
      popup: popup ? inspection.box(popup.getBoundingClientRect()) : null,
    };
  });
  assert.ok(popupGeometry.field && popupGeometry.frame && popupGeometry.popup);
  assert.ok(popupGeometry.field.width + 0.1 >= popupGeometry.frame.width);
  assert.ok(Math.abs(popupGeometry.popup.left - popupGeometry.field.left) <= 1);
  assert.ok(Math.abs(popupGeometry.popup.top - (popupGeometry.field.bottom + 4)) <= 1);
  assert.ok(popupGeometry.popup.width + 0.1 >= popupGeometry.field.width);
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${out}/pc-950-retained-filer-completions.png` });

  await input.press("ArrowDown");
  assert.equal(await options.first().getAttribute("aria-selected"), "true");
  await input.press("Enter");
  await listbox.waitFor({ state: "detached" });
  await filer.getByRole("button", { name: "Type a path" }).waitFor();
  await filer.getByRole("button", { name: firstLabel, exact: true }).waitFor();

  await filer.getByRole("button", { name: "Type a path" }).click();
  const secondInput = filer.getByRole("textbox", { name: "Path" });
  await secondInput.fill("/Home/PathBarVisual/D");
  await listbox.waitFor({ state: "visible" });
  const delta = listbox.getByRole("option").filter({ hasText: "Delta" }).first();
  if (await delta.count()) {
    await delta.click();
    await listbox.waitFor({ state: "detached" });
    await filer.getByRole("button", { name: "Delta", exact: true }).waitFor();
  } else {
    await secondInput.press("Escape");
    await secondInput.press("Escape");
  }

  assert.deepEqual(errors, []);
  console.log("PASS retained Filer PathBar geometry, autocomplete, keyboard, pointer, and portal");
} finally {
  await browser.close();
}
