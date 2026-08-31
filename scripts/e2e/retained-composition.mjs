// Fluent mixed-tree composition, toolbar geometry, interaction, lifecycle,
// and visual proof for the #950 child() compatibility boundary.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1380, height: 920 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

async function toolbarMetrics(win, anchorIcon) {
  return win.evaluate((windowElement, icon) => {
    const root = windowElement.$root || windowElement.shadowRoot;
    const anchor = root?.querySelector(`button .px-${icon}`)?.closest("button");
    const toolbar = anchor?.parentElement;
    if (!toolbar) return null;
    const toolbarStyle = getComputedStyle(toolbar);
    const toolbarRect = toolbar.getBoundingClientRect();
    const buttonRects = [...toolbar.children]
      .filter((child) => child instanceof HTMLButtonElement)
      .map((button) => button.getBoundingClientRect().toJSON());
    const separators = [...toolbar.children]
      .map((child) => ({ child, style: getComputedStyle(child) }))
      .filter(({ style }) => style.width === "1px" && style.height === "20px")
      .map(({ child }) => child.getBoundingClientRect().toJSON());
    return {
      toolbar: toolbarRect.toJSON(),
      computedHeight: Number.parseFloat(toolbarStyle.height),
      buttons: buttonRects,
      separators,
    };
  }, anchorIcon);
}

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

async function activateWindow(name) {
  await page.evaluate((key) => window.__retainedComposition[key].win.activate(), name);
  await page.waitForTimeout(50);
}

try {
  const user = `Retained Composition ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });

  await page.evaluate(async () => {
    const { mountToolkitWindow } = await import("/js/gui-app.ts");
    const { showWindowGroup, closeWindow } = await import("/js/window-actions.ts");
    const { buildSheetView } = await import("/js/apps/sheet/view.ts");
    const { buildSlideView } = await import("/js/apps/slide/view.ts");
    const { buildViewerView } = await import("/js/apps/viewer/view.ts");

    const events = { sheet: [], slide: [], viewer: [] };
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
          onPaintSize: (value) => events.slide.push(`size:${value}`),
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
          onToggleSidebar: () => events.viewer.push("sidebar"),
          onPrev: () => events.viewer.push("prev"),
          onNext: () => events.viewer.push("next"),
          onZoomOut: () => events.viewer.push("zoom-out"),
          onZoomIn: () => events.viewer.push("zoom-in"),
          onFind: () => events.viewer.push("find"),
          onOpen: () => events.viewer.push("open"),
          onPageCommit: (value) => events.viewer.push(`page:${value}`),
          onZoomChange: (value) => events.viewer.push(`zoom:${value}`),
          onTabChange: (value) => events.viewer.push(`tab:${value}`),
          onOutlineSelect: (value) => events.viewer.push(`outline:${value}`),
          onSearchInput: (value) => events.viewer.push(`search:${value}`),
          onSearchEnter: (shift) => events.viewer.push(`enter:${shift}`),
          onMatchClick: (value) => events.viewer.push(`match:${value}`),
        }),
    );

    for (const mounted of [sheet, slide, viewer]) showWindowGroup(mounted.win);
    window.__retainedComposition = {
      events,
      sheet,
      slide,
      viewer,
      close: async () => {
        for (const mounted of [sheet, slide, viewer]) await closeWindow(mounted.win);
      },
    };
  });

  const sheet = page.locator('.yore-window[app="composition-sheet"]');
  const slide = page.locator('.yore-window[app="composition-slide"]');
  const viewer = page.locator('.yore-window[app="composition-viewer"]');
  await sheet.locator("button .px-bold-solid").waitFor({ timeout: 20_000 });
  await slide.locator("button .px-cursor").waitFor();
  await viewer.locator("button .px-list-box").waitFor();
  await page.waitForTimeout(400);

  const sheetToolbar = await toolbarMetrics(sheet, "bold-solid");
  const slideToolbar = await toolbarMetrics(slide, "cursor");
  const viewerToolbar = await toolbarMetrics(viewer, "list-box");
  assertToolbarGeometry(sheetToolbar, 5, 31);
  assertToolbarGeometry(slideToolbar, 3, 31);
  // The native zoom select is 24px tall, so this toolbar is 24 + 8 + 1.
  assertToolbarGeometry(viewerToolbar, 2, 33);

  await activateWindow("sheet");
  await sheet.locator("button:has(.px-bold-solid)").click();
  await sheet.locator("button:has(.px-sparkles)").click();
  await activateWindow("slide");
  await slide.locator("button:has(.px-text-box)").click();
  await slide.locator("button:has(.px-plus)").click();
  await activateWindow("viewer");
  await viewer.locator("button:has(.px-list-box)").click();
  await viewer.locator("button:has(.px-search)").click();

  await activateWindow("slide");
  await page.evaluate(() => window.__retainedComposition.slide.value.setPaintActive(true));
  const paintSize = slide.locator('input[type="range"]');
  await paintSize.waitFor();
  await paintSize.fill("7");

  assert.deepEqual(await page.evaluate(() => window.__retainedComposition.events.sheet), [
    "cmd:bold",
    "fancy",
  ]);
  assert.deepEqual(await page.evaluate(() => window.__retainedComposition.events.slide), [
    "tool:text",
    "new-card",
    "size:7",
  ]);
  assert.deepEqual(await page.evaluate(() => window.__retainedComposition.events.viewer), [
    "search:",
    "tab:thumbs",
    "sidebar",
    "find",
  ]);

  await activateWindow("sheet");
  await sheet.screenshot({ path: `${out}/pc-950-child-composition-sheet.png` });
  await activateWindow("slide");
  await slide.screenshot({ path: `${out}/pc-950-child-composition-slide.png` });
  await activateWindow("viewer");
  await viewer.screenshot({
    path: `${out}/pc-950-child-composition-viewer.png`,
  });

  await page.evaluate(() => window.__retainedComposition.close());
  await Promise.all(
    [sheet, slide, viewer].map((win) => win.waitFor({ state: "detached", timeout: 10_000 })),
  );
  assert.deepEqual(errors, []);
  console.log("PASS fluent child composition, toolbar geometry, interactions, and lifecycle");
} finally {
  await browser.close();
}
