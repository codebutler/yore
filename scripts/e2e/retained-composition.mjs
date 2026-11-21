// Fluent mixed-tree composition, toolbar geometry, interaction, lifecycle,
// and visual proof for the #950 child() compatibility boundary.

/** @import { Locator } from "playwright" */
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
/** @type {string[]} */
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1380, height: 920 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => {
  errors.push(String(error.stack || error.message || error));
});

/** @param {Locator} win @param {string} anchorIcon */
async function toolbarMetrics(win, anchorIcon) {
  return win.evaluate((windowElement, icon) => {
    const inspection = window.__pcE2E;
    if (!inspection) throw new Error("Browser inspection was not initialized");
    const root = inspection.root(windowElement);
    const anchor = root?.querySelector(`button .px-${icon}`)?.closest("button");
    const toolbar = anchor?.parentElement;
    if (!toolbar) return null;
    const toolbarStyle = getComputedStyle(toolbar);
    const toolbarRect = toolbar.getBoundingClientRect();
    const buttonRects = [...toolbar.children]
      .filter((child) => child instanceof HTMLButtonElement)
      .map((button) => inspection.box(button.getBoundingClientRect()));
    const separators = [...toolbar.children]
      .map((child) => ({ child, style: getComputedStyle(child) }))
      .filter(({ style }) => style.width === "1px" && style.height === "20px")
      .map(({ child }) => inspection.box(child.getBoundingClientRect()));
    const icons = [...toolbar.querySelectorAll(".px-icon")].map((icon) => {
      const style = getComputedStyle(icon);
      return {
        rect: inspection.box(icon.getBoundingClientRect()),
        computedWidth: Number.parseFloat(style.width),
        computedHeight: Number.parseFloat(style.height),
      };
    });
    return {
      toolbar: inspection.box(toolbarRect),
      computedHeight: Number.parseFloat(toolbarStyle.height),
      buttons: buttonRects,
      separators,
      icons,
    };
  }, anchorIcon);
}

/** @param {Awaited<ReturnType<typeof toolbarMetrics>>} metrics @param {number} expectedSize */
function assertToolbarIconGeometry(metrics, expectedSize) {
  assert.ok(metrics, "toolbar should be discoverable from its icon button");
  assert.ok(metrics.icons.length > 0, "toolbar should contain painted icons");
  for (const icon of metrics.icons) {
    assert.equal(icon.computedWidth, expectedSize);
    assert.equal(icon.computedHeight, expectedSize);
    assert.ok(icon.rect.width <= expectedSize + 0.1);
    assert.ok(icon.rect.height <= expectedSize + 0.1);
    assert.ok(icon.rect.width >= expectedSize * 0.95);
    assert.ok(icon.rect.height >= expectedSize * 0.95);
  }
}

/** @param {Awaited<ReturnType<typeof toolbarMetrics>>} metrics @param {number} separatorCount @param {number} expectedHeight */
function assertToolbarGeometry(metrics, separatorCount, expectedHeight) {
  assert.ok(metrics, "toolbar should be discoverable from its icon button");
  assert.equal(metrics.computedHeight, expectedHeight);
  assert.equal(metrics.separators.length, separatorCount);
  const center = metrics.toolbar.top + metrics.toolbar.height / 2;
  for (const button of metrics.buttons) {
    assert.ok(Math.abs(button.top + button.height / 2 - center) <= 1);
  }
  for (const separator of metrics.separators) {
    assert.ok(Math.abs(separator.top + separator.height / 2 - center) <= 1);
  }
}

/** @param {"sheet"|"slide"|"viewer"|"menu"} name */
async function activateWindow(name) {
  await page.evaluate((key) => {
    const fixture = window.__retainedComposition;
    if (!fixture) throw new Error("Composition fixture was not initialized");
    fixture[key].win.activate();
  }, name);
  await page.waitForTimeout(50);
}

try {
  const user = `Retained Composition ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content: "#grid { visibility: hidden !important; } body { background: #dce8ef !important; }",
  });

  await page.evaluate(async () => {
    const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
    const { showWindowGroup, closeWindow } = await import("/sdk/system/windows.ts");
    const { buildSheetView } = await import("/apps/sheet/view.ts");
    const { buildSlideView } = await import("/apps/slide/view.ts");
    const { buildViewerView } = await import("/apps/viewer/view.ts");
    const toolkit = await import("/sdk/gui/toolkit.ts");
    const { Window, Toolbar, Button } = toolkit;

    /** @type {Record<"sheet"|"slide"|"viewer"|"menu",string[]>} */
    const events = { sheet: [], slide: [], viewer: [], menu: [] };
    const sheet = await mountToolkitWindow(
      {
        app: "composition-sheet",
        title: "Sheet Composition",
        width: 720,
        height: 420,
      },
      (chrome) =>
        buildSheetView(chrome, {
          onCmd: (value) => events.sheet.push(`cmd:${value}`),
          onFmt: (value) => events.sheet.push(`fmt:${value}`),
          onClipart: () => events.sheet.push("clipart"),
          onFancyText: () => events.sheet.push("fancy"),
          onShareStatusClick: () => events.sheet.push("share"),
        }),
    );
    const slide = await mountToolkitWindow(
      {
        app: "composition-slide",
        title: "Slide Composition",
        width: 760,
        height: 500,
      },
      (chrome) =>
        buildSlideView(chrome, {
          onToolPick: (value) => events.slide.push(`tool:${value}`),
          onClipart: () => events.slide.push("clipart"),
          onBgToggle: () => events.slide.push("background"),
          onNewCard: () => events.slide.push("new-card"),
          onNewBg: () => events.slide.push("new-background"),
          onDupCard: () => events.slide.push("duplicate"),
          onDeleteCard: () => events.slide.push("delete"),
          onPlay: () => events.slide.push("play"),
          onPresent: () => events.slide.push("present"),
          onPlayStop: () => events.slide.push("stop"),
          onPrev: () => events.slide.push("prev"),
          onNext: () => events.slide.push("next"),
          onCardLabelClick: () => events.slide.push("card-label"),
          onPaintToolPick: (value) => events.slide.push(`paint:${value}`),
          onPaintSize: (value) => events.slide.push(`size:${String(value)}`),
          onShareStatusClick: () => events.slide.push("share"),
        }),
    );
    const viewer = await mountToolkitWindow(
      {
        app: "composition-viewer",
        title: "Viewer Composition",
        width: 880,
        height: 620,
      },
      (chrome) =>
        buildViewerView(chrome, {
          onPrev: () => events.viewer.push("prev"),
          onNext: () => events.viewer.push("next"),
          onZoomOut: () => events.viewer.push("zoom-out"),
          onZoomIn: () => events.viewer.push("zoom-in"),
          onFind: () => events.viewer.push("find"),
          onOpen: () => events.viewer.push("open"),
          onPageCommit: (value) => events.viewer.push(`page:${value}`),
          onZoomChange: (value) => events.viewer.push(`zoom:${value}`),
          onOutlineSelect: (value) => events.viewer.push(`outline:${value}`),
          onSearchInput: (value) => events.viewer.push(`search:${value}`),
          onSearchEnter: (shift) => events.viewer.push(`enter:${String(shift)}`),
          onMatchClick: (value) => events.viewer.push(`match:${String(value)}`),
        }),
    );
    const menu = await mountToolkitWindow(
      {
        app: "composition-menu",
        title: "Menu Composition",
        width: 300,
        height: 180,
      },
      (chrome) => ({
        root: new Window(chrome)
          .fill()
          .child(
            new Toolbar().child(
              new Button("File")
                .look("tool")
                .menu(() => [{ label: "Open test item", action: () => events.menu.push("open") }]),
            ),
          ),
      }),
    );

    for (const mounted of [sheet, slide, viewer, menu]) showWindowGroup(mounted.win);
    window.__retainedComposition = {
      events,
      sheet,
      slide,
      viewer,
      menu,
      apiIdentity: {
        sidebar: typeof toolkit.Sidebar === "function" && !("RSidebar" in toolkit),
        searchField: typeof toolkit.SearchField === "function" && !("RSearchField" in toolkit),
        tabs: typeof toolkit.Tabs === "function" && !("RTabs" in toolkit),
        toolbar: typeof toolkit.Toolbar === "function" && !("RToolbar" in toolkit),
        toolButton:
          new toolkit.Button().look("tool").getLook() === "tool" && !("ToolButton" in toolkit),
        iconButton:
          new toolkit.Button().look("icon").getLook() === "icon" && !("IconButton" in toolkit),
        menuButton: !("MenuButton" in toolkit),
      },
      close: async () => {
        for (const mounted of [sheet, slide, viewer, menu]) await closeWindow(mounted.win);
      },
    };
  });

  const sheet = page.locator('.yore-window[app="composition-sheet"]');
  const slide = page.locator('.yore-window[app="composition-slide"]');
  const viewer = page.locator('.yore-window[app="composition-viewer"]');
  const menuWindow = page.locator('.yore-window[app="composition-menu"]');
  await sheet.locator("button .px-bold-solid").waitFor({ timeout: 20_000 });
  await slide.locator("button .px-cursor").waitFor();
  await viewer.locator("button .px-search").waitFor();
  await menuWindow.getByRole("button", { name: "File" }).waitFor();
  await page.waitForTimeout(400);

  if (!referenceOnly) {
    assert.deepEqual(await page.evaluate(() => window.__retainedComposition?.apiIdentity), {
      sidebar: true,
      searchField: true,
      tabs: true,
      toolbar: true,
      toolButton: true,
      iconButton: true,
      menuButton: true,
    });
  }

  const sheetToolbar = await toolbarMetrics(sheet, "bold-solid");
  const slideToolbar = await toolbarMetrics(slide, "cursor");
  const viewerToolbar = await toolbarMetrics(viewer, "list-box");
  assertToolbarGeometry(sheetToolbar, 5, 31);
  assertToolbarGeometry(slideToolbar, 3, 31);
  // The native zoom select is 24px tall, so this toolbar is 24 + 8 + 1.
  assertToolbarGeometry(viewerToolbar, 2, 33);
  assertToolbarIconGeometry(sheetToolbar, 14);
  assertToolbarIconGeometry(slideToolbar, 14);
  assertToolbarIconGeometry(viewerToolbar, 16);

  if (referenceOnly) {
    await activateWindow("sheet");
    await page.waitForTimeout(800);
    await sheet.screenshot({ path: `${out}/pc-950-child-composition-sheet.png` });
  } else {
    await activateWindow("menu");
    await menuWindow.getByRole("button", { name: "File" }).click();
    const popup = page.locator('.yore-surface[role="menu"]:visible');
    await popup.waitFor();
    await menuWindow.screenshot({ path: `${out}/pc-950-retained-menu-button.png` });
    await popup.getByText("Open test item", { exact: true }).click();

    await activateWindow("sheet");
    await sheet.locator("button:has(.px-bold-solid)").click();
    await sheet.locator("button:has(.px-sparkles)").click();
    await activateWindow("slide");
    await slide.locator("button:has(.px-text-box)").click();
    await slide.locator("button:has(.px-plus)").click();
    await activateWindow("viewer");
    await viewer.locator("button:has(.px-search)").click();

    await activateWindow("slide");
    await page.evaluate(() => {
      const slide = window.__retainedComposition?.slide.value?.handle;
      if (!slide) throw new Error("Slide fixture was not initialized");
      slide.setPaintActive(true);
    });
    const paintSize = slide.locator('input[type="range"]');
    await paintSize.waitFor();
    await paintSize.fill("7");

    assert.deepEqual(await page.evaluate(() => window.__retainedComposition?.events.sheet), [
      "cmd:bold",
      "fancy",
    ]);
    assert.deepEqual(await page.evaluate(() => window.__retainedComposition?.events.slide), [
      "tool:text",
      "new-card",
      "size:7",
    ]);
    assert.deepEqual(await page.evaluate(() => window.__retainedComposition?.events.viewer), [
      "search:",
      "find",
    ]);
    assert.deepEqual(await page.evaluate(() => window.__retainedComposition?.events.menu), [
      "open",
    ]);

    await activateWindow("sheet");
    await page.waitForTimeout(800);
    await sheet.screenshot({ path: `${out}/pc-950-child-composition-sheet.png` });
    await activateWindow("slide");
    await page.waitForTimeout(800);
    await slide.screenshot({ path: `${out}/pc-950-child-composition-slide.png` });
    await activateWindow("viewer");
    await page.waitForTimeout(800);
    await viewer.screenshot({
      path: `${out}/pc-950-child-composition-viewer.png`,
    });
  }

  await page.evaluate(() => {
    const fixture = window.__retainedComposition;
    if (!fixture) throw new Error("Composition fixture was not initialized");
    return fixture.close();
  });
  await Promise.all(
    [sheet, slide, viewer, menuWindow].map((win) =>
      win.waitFor({ state: "detached", timeout: 10_000 }),
    ),
  );
  assert.deepEqual(errors, []);
  console.log("PASS fluent child composition, toolbar geometry, interactions, and lifecycle");
} finally {
  await browser.close();
}
