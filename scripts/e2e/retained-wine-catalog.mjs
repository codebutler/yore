import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Real-input, persistence, lifecycle, and visual proof for Wine's #950 catalog migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Wine ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  const open = () =>
    page.evaluate(() =>
      import("/sdk/system/apps.ts").then((registry) => registry.openApp("berrrywine")),
    );
  await open();

  let win = page.locator('.yore-window[app="berrrywine"]');
  let rail = win.getByRole("navigation");
  let search = win.getByRole("textbox", { name: "Search programs" });
  await win.getByText("PuTTY", { exact: true }).waitFor({ timeout: 30_000 });
  await win.getByText(/\d+ programs · \d+ installed/).waitFor();

  assert.equal(await win.getByRole("separator", { name: "Resize panes" }).count(), 1);
  assert.equal(await win.getByRole("columnheader").count(), 4);
  assert.equal(await win.getByRole("combobox").inputValue(), "assembly");

  // Filtering patches the table while the search control itself keeps focus,
  // identity, value, and selection.
  await search.evaluate((input) => {
    if (!(input instanceof HTMLInputElement)) throw new Error("Wine search is not an input");
    window.__retainedWineSearch = input;
  });
  await search.fill("PuTTY");
  await win.getByText("PuTTY", { exact: true }).waitFor();
  assert.equal(await win.getByText("Notepad", { exact: true }).count(), 0);
  assert.deepEqual(
    await search.evaluate((input) => {
      if (!(input instanceof HTMLInputElement)) throw new Error("Wine search is not an input");
      const root = input.getRootNode();
      return {
        same: input === window.__retainedWineSearch,
        focused:
          (root instanceof Document || root instanceof ShadowRoot) && root.activeElement === input,
        value: input.value,
        start: input.selectionStart,
        end: input.selectionEnd,
      };
    }),
    { same: true, focused: true, value: "PuTTY", start: 5, end: 5 },
  );
  await win.getByRole("button", { name: "Clear", exact: true }).click();
  assert.equal(await search.inputValue(), "");
  await win.getByText("Notepad", { exact: true }).waitFor();

  // The retained rail changes the live data set and can return to the full catalog.
  await rail.getByRole("button", { name: "Classics", exact: true }).click();
  await win.getByText("Calculator", { exact: true }).waitFor();
  assert.equal(await win.getByText("PuTTY", { exact: true }).count(), 0);
  await rail.getByRole("button", { name: "All Programs", exact: true }).click();
  const puttyRow = win.getByRole("row").filter({ hasText: "PuTTY" });
  await puttyRow.waitFor();
  await puttyRow.click();
  assert.equal(
    await win.getByRole("row").filter({ hasText: "PuTTY" }).getAttribute("aria-selected"),
    "true",
  );

  await win.screenshot({ path: `${out}/pc-950-retained-wine-catalog.png` });

  // Real drag routing updates both geometry and the legacy-compatible storage key.
  const divider = win.getByRole("separator", { name: "Resize panes" });
  const beforeRailWidth = await rail.evaluate((element) => element.getBoundingClientRect().width);
  const dividerBox = await divider.boundingBox();
  assert.ok(dividerBox);
  await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(dividerBox.x + dividerBox.width / 2 + 36, dividerBox.y + 80, {
    steps: 6,
  });
  await page.mouse.up();
  const afterRailWidth = await rail.evaluate((element) => element.getBoundingClientRect().width);
  assert.ok(
    afterRailWidth >= beforeRailWidth + 34,
    `${String(beforeRailWidth)} -> ${String(afterRailWidth)}`,
  );
  assert.equal(
    await page.evaluate(() => localStorage.getItem("yore-splitter.wine-demos.split")),
    String(Math.round(afterRailWidth)),
  );

  await win.evaluate((windowElement) => {
    window.__retainedWineRoot = window.__pcE2E?.root(windowElement);
  });
  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__retainedWineRoot?.isConnected), false);

  // A fresh retained tree restores semantic preferences and splitter geometry.
  await open();
  win = page.locator('.yore-window[app="berrrywine"]');
  rail = win.getByRole("navigation");
  search = win.getByRole("textbox", { name: "Search programs" });
  await search.waitFor();
  await page.waitForFunction(
    (selector) => getComputedStyle(document.querySelector(selector)).opacity === "1",
    '.yore-window[app="berrrywine"]',
  );
  const reopenedRailWidth = await rail.evaluate((element) => element.getBoundingClientRect().width);
  assert.ok(
    Math.abs(reopenedRailWidth - afterRailWidth) <= 1,
    `${String(afterRailWidth)} -> ${String(reopenedRailWidth)}`,
  );
  assert.equal(
    await win.evaluate(
      (windowElement) => window.__pcE2E?.root(windowElement) === window.__retainedWineRoot,
    ),
    false,
  );

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS Wine retained rail, search, table, splitter, preferences, identity, and disposal",
  );
  console.log(`SHOT ${out}/pc-950-retained-wine-catalog.png`);
} finally {
  await browser.close();
}
