import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Real-input, responsive-layout, lifecycle, and visual proof for Machines' #950 gallery migration.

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
  const user = `Retained Machines Gallery ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("machines")),
  );

  const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
  const openGallery = () => manager.getByRole("button", { name: "New", exact: true }).click();
  await manager.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 30_000 });
  await openGallery();

  let gallery = page.locator('.yore-window[app="machines"][name="New Virtual Machine"]');
  let search = gallery.getByRole("textbox", { name: "Search systems…" });
  await search.waitFor({ timeout: 30_000 });
  await gallery.getByText(/\d+ systems?/).waitFor();

  const tileSelector = '[data-yore-recipe="ghost-button"][aria-selected]';
  let tiles = gallery.locator(tileSelector);
  const initialCount = await tiles.count();
  assert.ok(initialCount > 20, `expected a substantial OS catalog, got ${String(initialCount)}`);
  const grid = tiles.first().locator("..");
  const initialGrid = await grid.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      display: style.display,
      alignContent: style.alignContent,
      columns: style.gridTemplateColumns.split(" ").length,
    };
  });
  assert.equal(initialGrid.display, "grid");
  assert.equal(initialGrid.alignContent, "start");
  assert.ok(initialGrid.columns >= 2, JSON.stringify(initialGrid));

  // Resize through the real window grip; typed auto-fill tracks reflow without rebuilding tiles.
  const identityTile = gallery.getByRole("button", { name: "FreeDOS", exact: true });
  await identityTile.evaluate((tile) => (window.__retainedMachinesTile = tile));
  const grip = gallery.locator(".yore-resize");
  const gripBox = await grip.boundingBox();
  assert.ok(gripBox);
  await page.mouse.move(gripBox.x + gripBox.width - 2, gripBox.y + gripBox.height - 2);
  await page.mouse.down();
  await page.mouse.move(gripBox.x + gripBox.width + 178, gripBox.y + gripBox.height - 2, {
    steps: 8,
  });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const resizedColumns = await grid.evaluate(
    (element) => getComputedStyle(element).gridTemplateColumns.split(" ").length,
  );
  assert.ok(
    resizedColumns > initialGrid.columns,
    `${String(initialGrid.columns)} -> ${String(resizedColumns)}`,
  );
  assert.equal(await identityTile.evaluate((tile) => tile === window.__retainedMachinesTile), true);

  // Return to the launch geometry so the visual artifact catches default-size regressions too.
  const resizedGripBox = await grip.boundingBox();
  assert.ok(resizedGripBox);
  await page.mouse.move(
    resizedGripBox.x + resizedGripBox.width - 2,
    resizedGripBox.y + resizedGripBox.height - 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    resizedGripBox.x + resizedGripBox.width - 180,
    resizedGripBox.y + resizedGripBox.height - 2,
    { steps: 8 },
  );
  await page.mouse.up();
  await page.waitForTimeout(100);
  const restoredColumns = await grid.evaluate(
    (element) => getComputedStyle(element).gridTemplateColumns.split(" ").length,
  );
  assert.equal(restoredColumns, initialGrid.columns);

  // Search patches the keyed grid while the text control preserves identity and caret.
  await search.evaluate((input) => {
    if (!(input instanceof HTMLInputElement)) throw new Error("Gallery search is not an input");
    window.__retainedMachinesSearch = input;
  });
  await search.fill("FreeDOS");
  await identityTile.waitFor();
  const filteredCount = await tiles.count();
  assert.ok(filteredCount > 0 && filteredCount < initialCount);
  assert.equal(await identityTile.evaluate((tile) => tile === window.__retainedMachinesTile), true);
  assert.deepEqual(
    await search.evaluate((input) => {
      if (!(input instanceof HTMLInputElement)) throw new Error("Gallery search is not an input");
      const root = input.getRootNode();
      return {
        same: input === window.__retainedMachinesSearch,
        focused:
          (root instanceof Document || root instanceof ShadowRoot) && root.activeElement === input,
        value: input.value,
        start: input.selectionStart,
        end: input.selectionEnd,
      };
    }),
    { same: true, focused: true, value: "FreeDOS", start: 7, end: 7 },
  );
  await gallery.getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForFunction(
    ({ selector, count }) =>
      window.__pcE2E
        ?.root(document.querySelector(selector))
        ?.querySelectorAll('[data-yore-recipe="ghost-button"][aria-selected]').length === count,
    { selector: '.yore-window[app="machines"][name="New Virtual Machine"]', count: initialCount },
  );

  // Engine filtering invalidates hidden selection; a visible tile remains keyboard-accessible.
  const engine = gallery.getByRole("combobox");
  await engine.selectOption("qemu");
  await page.waitForFunction(
    ({ selector, count }) => {
      const root = window.__pcE2E?.root(document.querySelector(selector));
      const next =
        root?.querySelectorAll('[data-yore-recipe="ghost-button"][aria-selected]').length ?? count;
      return next > 0 && next < count;
    },
    { selector: '.yore-window[app="machines"][name="New Virtual Machine"]', count: initialCount },
  );
  tiles = gallery.locator(tileSelector);
  const qemuCount = await tiles.count();
  assert.ok(qemuCount > 0 && qemuCount < initialCount);
  const firstQemu = tiles.first();
  await firstQemu.focus();
  await page.keyboard.press("Space");
  assert.equal(await firstQemu.getAttribute("aria-selected"), "true");
  assert.equal(await gallery.getByRole("button", { name: "OK", exact: true }).isEnabled(), true);

  // Return to the normal launch inventory for the visual artifact.
  await engine.selectOption("");
  await gallery.getByRole("button", { name: "FreeDOS", exact: true }).click();
  await gallery.screenshot({ path: `${out}/pc-950-retained-machines-gallery.png` });

  await gallery.evaluate((windowElement) => {
    window.__retainedMachinesRoot = window.__pcE2E?.root(windowElement);
  });
  await gallery.getByRole("button", { name: "Cancel", exact: true }).click();
  await gallery.waitFor({ state: "hidden" });
  await gallery.waitFor({ state: "detached", timeout: 5_000 });
  assert.equal(await page.evaluate(() => window.__retainedMachinesRoot?.isConnected), false);

  // Closing and reopening builds a fresh retained owner/root with clean local state.
  await manager.locator(".yore-titlebar").click({ position: { x: 180, y: 10 } });
  await openGallery();
  gallery = page.locator('.yore-window[app="machines"][name="New Virtual Machine"]');
  search = gallery.getByRole("textbox", { name: "Search systems…" });
  await search.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  assert.equal(await search.inputValue(), "");
  assert.equal(await gallery.getByRole("combobox").inputValue(), "");
  assert.equal(
    await gallery.evaluate(
      (windowElement) => window.__pcE2E?.root(windowElement) === window.__retainedMachinesRoot,
    ),
    false,
  );
  const secondCancel = gallery.getByRole("button", { name: "Cancel", exact: true });
  await secondCancel.focus();
  await page.keyboard.press("Enter");
  await gallery.waitFor({ state: "hidden" });

  await manager.locator(".yore-close").click();
  await manager.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS Machines retained gallery grid, resize, search, engine filter, selection, and disposal",
  );
  console.log(`SHOT ${out}/pc-950-retained-machines-gallery.png`);
} finally {
  await browser.close();
}
