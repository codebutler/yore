// Browser contract proof for #950's private retained DOM renderer.
// Run with `python3 dev-server.py 8000` in another terminal.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));
page.on("console", (message) => {
  if (message.type() === "error") console.error(`BROWSER ${message.text()}`);
});

try {
  await page.goto(`${base}/?user=Retained%20DOM%20E2E&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(
    async () => {
      await navigator.serviceWorker.ready;
      return navigator.serviceWorker.controller !== null;
    },
    null,
    { timeout: 20_000 },
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.evaluate(async () => {
    const [{ RetainedNode }, { DomRetainedRenderer }, toolkit, reactive, keyboard] =
      await Promise.all([
        import("/sdk/gui/retained.ts"),
        import("/sdk/platform/renderer/dom-renderer.ts"),
        import("/sdk/gui/toolkit.ts"),
        import("/sdk/gui/reactive.ts"),
        import("/js/keyboard.ts"),
      ]);
    const retainedWidgets = {
      ...toolkit,
      Widget: toolkit.RWidget,
      Box: toolkit.RBox,
      Window: toolkit.RWindow,
      SplitView: toolkit.RSplitView,
      accent: toolkit.accentColor,
    };
    window.__retainedDomModules = {
      RetainedNode,
      DomRetainedRenderer,
      retainedWidgets,
      reactive,
      keyboard,
    };
  });

  const fixtureLoad = await page.evaluate(async () => {
    try {
      const fixture =
        await import("/scripts/e2e/fixtures/retained-dom-renderer.mjs?retained-contract=1");
      window.__retainedDomContract = fixture.runRetainedDomContract;
      window.__retainedTreeContract = fixture.mountRetainedTreeContract;
      window.__retainedSplitContract = fixture.mountRetainedSplitViewContract;
      window.__retainedRailContract = fixture.mountRetainedRailFilterContract;
      window.__retainedReorderContract = fixture.mountRetainedReorderContract;
      window.__retainedIconGridContract = fixture.mountRetainedIconGridContract;
      window.__retainedVirtualListContract = fixture.mountRetainedVirtualListContract;
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error?.stack || error?.message || error) };
    }
  });
  assert.deepEqual(fixtureLoad, { ok: true });
  const result = await page.evaluate(() => window.__retainedDomContract());

  assert.deepEqual(result.movedState, { sameNode: true, focused: true, start: 2, end: 4 });
  assert.deepEqual(result.reorderState, {
    order: ["third", "first", "second"],
    identities: true,
  });
  assert.deepEqual(result.afterPatch, { focused: true, start: 2, end: 4, scrollTop: 31 });
  assert.deepEqual(result.afterReinsert, { sameNode: true });
  assert.deepEqual(result.eventState, {
    events: ["focus:true", "input:typed", "key:down:Enter", "press:save"],
    value: "typed",
    inputPrevented: true,
    keyPrevented: true,
    pressPrevented: true,
  });
  assert.deepEqual(result.compoundPress, {
    fired: true,
    matchesButton: true,
    childInset: 13,
  });
  assert.deepEqual(result.selection, { start: 2, end: 4, direction: "forward" });
  assert.equal(result.measured, true);
  assert.deepEqual(result.basePrimitives, {
    gridDisplay: "grid",
    gridColumnCount: 3,
    gridAlignContent: "start",
    stackPosition: "relative",
    overlayPosition: "absolute",
    overlayInset: "0px",
    headingLevel: "2",
    separatorRole: "separator",
  });
  assert.deepEqual(result.controls, {
    events: ["checked:true", "slider:40", "select:all"],
    checked: true,
    sliderValue: "40",
    selectValue: "all",
    selectedLabel: "All",
    nativeSelect: false,
    popupOpened: true,
    popupClosed: true,
    progressValue: 0.4,
    progressMax: 1,
    labeledText: "Labeled choice",
    labeledPresses: 1,
  });
  assert.deepEqual(result.gestures.events, [
    "pointer:down",
    "drag:start:0:0",
    "pointer:move",
    "drag:move:7:9",
    "pointer:up",
    "drag:end:10:11",
    "wheel:8:pixel",
  ]);
  assert.equal(result.gestures.transform, "matrix(1, 0, 0, 1, 2, 3)");
  assert.equal(result.gestures.transition, "transform 0.12s ease-out, opacity 0.12s ease-out");
  assert.deepEqual(result.collection, {
    count: 200,
    identities: true,
    updatedLabel: "Item 0 updated",
    scrollPreserved: true,
    clickSelection: ["item-199", "item-198", "item-197"],
    ariaSelected: 3,
    keyboardSelection: ["item-199"],
    focused: true,
  });
  assert.deepEqual(result.tooltip, {
    title: "Contract tooltip",
    text: "Contract tooltip",
    open: true,
    wired: true,
  });
  assert.equal(result.unmounted, true);

  const splitInitial = await page.evaluate(() => window.__retainedSplitContract(true));
  assert.ok(Math.abs(splitInitial.pixelWidth - 160) <= 0.5, JSON.stringify(splitInitial));
  assert.equal(splitInitial.pixelHitWidth, 9);
  assert.equal(splitInitial.ratioHitHeight, 9);
  assert.equal(splitInitial.pixelLineWidth, 1);
  assert.equal(splitInitial.ratioLineHeight, 1);
  assert.equal(splitInitial.pixelOrientation, "vertical");
  assert.equal(splitInitial.ratioOrientation, "horizontal");
  assert.equal(splitInitial.pixelValue, "160");
  assert.equal(splitInitial.ratioValue, "40");
  assert.equal(splitInitial.pixelStorage, "160");
  assert.equal(splitInitial.ratioStorage, "0.4000");

  const splitHost = page.locator("#retained-split-contract-host");
  const pixelDivider = splitHost.getByRole("separator").nth(0);
  const ratioDivider = splitHost.getByRole("separator").nth(1);
  const pixelBounds = await pixelDivider.boundingBox();
  assert.ok(pixelBounds);
  await page.mouse.move(pixelBounds.x + pixelBounds.width / 2, pixelBounds.y + 40);
  await page.mouse.down();
  await page.mouse.move(pixelBounds.x + pixelBounds.width / 2 + 40, pixelBounds.y + 40, {
    steps: 6,
  });
  await page.mouse.up();
  let splitState = await page.evaluate(() => window.__retainedSplitState());
  assert.ok(Math.abs(splitState.pixelWidth - 200) <= 0.5, JSON.stringify(splitState));
  assert.equal(splitState.pixelStorage, "200");
  assert.equal(await page.evaluate(() => window.__retainedSplitIdentity()), true);

  await pixelDivider.focus();
  assert.equal(await pixelDivider.evaluate((element) => document.activeElement === element), true);
  // This fixture is body-mounted, so the bare-desktop icon navigator owns
  // unmodified arrows. Ctrl makes that global broker yield while exercising
  // the splitter's identical one-step retained keyboard path.
  await page.keyboard.press("Control+ArrowLeft");
  splitState = await page.evaluate(() => window.__retainedSplitState());
  assert.ok(Math.abs(splitState.pixelWidth - 192) <= 0.5, JSON.stringify(splitState));
  assert.equal(splitState.pixelValue, "192");
  assert.equal(splitState.pixelStorage, "192");

  await ratioDivider.focus();
  await page.keyboard.press("Control+ArrowDown");
  splitState = await page.evaluate(() => window.__retainedSplitState());
  assert.equal(splitState.ratioValue, "42");
  assert.equal(splitState.ratioStorage, "0.4200");

  await page.evaluate(() => window.__retainedSplitShowPixelB.set(false));
  splitState = await page.evaluate(() => window.__retainedSplitState());
  assert.equal(splitState.pixelBDisplay, "none");
  assert.equal(splitState.pixelDividerDisplay, "none");
  await page.evaluate(() => window.__retainedSplitShowPixelB.set(true));
  splitState = await page.evaluate(() => window.__retainedSplitState());
  assert.notEqual(splitState.pixelBDisplay, "none");
  assert.notEqual(splitState.pixelDividerDisplay, "none");
  assert.equal(await page.evaluate(() => window.__retainedSplitIdentity()), true);

  const splitScreenshot = process.env.YORE_SPLIT_SCREENSHOT || "/tmp/pc950-retained-split-view.png";
  await splitHost.screenshot({ path: splitScreenshot });
  console.log(`SCREENSHOT ${splitScreenshot}`);
  await page.evaluate(() => window.__retainedSplitDispose());
  const splitRemount = await page.evaluate(() => window.__retainedSplitContract(false));
  assert.ok(Math.abs(splitRemount.pixelWidth - 192) <= 0.5, JSON.stringify(splitRemount));
  assert.equal(splitRemount.pixelValue, "192");
  assert.equal(splitRemount.ratioValue, "42");
  assert.equal(splitRemount.pixelStorage, "192");
  assert.equal(splitRemount.ratioStorage, "0.4200");
  await page.evaluate(() => window.__retainedSplitDispose());
  assert.equal(await splitHost.count(), 0);

  const railInitial = await page.evaluate(() => window.__retainedRailContract());
  assert.equal(railInitial.navRole, "navigation");
  assert.deepEqual(railInitial.rowLabels, ["All Programs12", "Gamesnew", "No programs"]);
  assert.equal(railInitial.selected, "All Programs12");
  assert.equal(railInitial.disabled, "true");
  assert.equal(railInitial.disabledTabIndex, "-1");
  assert.equal(railInitial.query, "");
  assert.equal(railInitial.inputValue, "");
  assert.equal(railInitial.clearDisplay, "none");
  assert.equal(railInitial.headerTransform, "uppercase");

  const railHost = page.locator("#retained-rail-filter-contract-host");
  const gamesRow = railHost.getByRole("button", { name: /Games\s*new/ });
  await gamesRow.click();
  let railState = await page.evaluate(() => window.__retainedRailState());
  assert.equal(railState.selected, "Gamesnew");
  assert.deepEqual(railState.changes, ["games"]);
  assert.equal(await page.evaluate(() => window.__retainedRailIdentity()), true);
  await gamesRow.click();
  railState = await page.evaluate(() => window.__retainedRailState());
  assert.deepEqual(railState.changes, ["games", "games"]);
  await gamesRow.click({ button: "right" });
  railState = await page.evaluate(() => window.__retainedRailState());
  assert.equal(railState.contexts.length, 1);
  await railHost.getByRole("button", { name: /All Programs\s*12/ }).focus();
  await page.keyboard.press("Control+Enter");
  railState = await page.evaluate(() => window.__retainedRailState());
  assert.equal(railState.selected, "All Programs12");
  assert.deepEqual(railState.changes, ["games", "games", "all"]);

  const searchInput = railHost.getByRole("textbox", { name: "Search programs" });
  await searchInput.fill("alpha");
  railState = await page.evaluate(() => window.__retainedRailState());
  assert.equal(railState.query, "alpha");
  assert.equal(railState.inputValue, "alpha");
  assert.notEqual(railState.clearDisplay, "none");
  assert.equal(await page.evaluate(() => window.__retainedRailIdentity()), true);
  await railHost.getByRole("button", { name: "Clear" }).click();
  railState = await page.evaluate(() => window.__retainedRailState());
  assert.equal(railState.query, "");
  assert.equal(railState.inputValue, "");
  assert.equal(railState.clearDisplay, "none");
  assert.equal(railState.inputFocused, true);
  await page.evaluate(() => window.__retainedRailQuery.set("external"));
  railState = await page.evaluate(() => window.__retainedRailState());
  assert.equal(railState.inputValue, "external");
  assert.equal(await page.evaluate(() => window.__retainedRailIdentity()), true);

  const railScreenshot = process.env.YORE_RAIL_SCREENSHOT || "/tmp/pc950-retained-rail-filter.png";
  await railHost.screenshot({ path: railScreenshot });
  console.log(`SCREENSHOT ${railScreenshot}`);
  await page.evaluate(() => window.__retainedRailDispose());
  assert.equal(await railHost.count(), 0);

  const treeInitial = await page.evaluate(() => window.__retainedTreeContract());
  assert.deepEqual(treeInitial.labels, ["Projects", "Alpha.txt", "Archive", "Shared"]);
  assert.equal(treeInitial.alphaPaddingLeft, "16px");
  assert.equal(treeInitial.scrollbar, "thin");
  assert.ok(treeInitial.rowHeight >= 16 && treeInitial.rowHeight <= 20);

  const treeHost = page.locator("#retained-tree-contract-host");
  const tree = treeHost.locator('[role="tree"]');
  const alpha = treeHost.locator('[role="treeitem"][aria-label="Alpha.txt"]');
  await alpha.click();
  const projects = treeHost.locator('[role="treeitem"][aria-label="Projects"]');
  const collapse = projects.locator('[aria-label="Collapse"]');
  assert.equal(
    await collapse.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return (
        document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) ===
        element
      );
    }),
    true,
  );
  await collapse.evaluate((element) => element.click());
  assert.equal(await projects.getAttribute("aria-expanded"), "false");
  const projectsTwisty = projects.locator("span").first();
  assert.equal(await projectsTwisty.getAttribute("aria-label"), "Expand");
  await projectsTwisty.evaluate((element) => element.click());
  assert.equal(await page.evaluate(() => window.__retainedTreeIdentity()), true);
  await alpha.click({ button: "right" });
  await tree.focus();
  await page.keyboard.press("Delete");

  const drag = async (source, target) => {
    const from = await source.boundingBox();
    const to = await target.boundingBox();
    assert.ok(from && to);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
    await page.mouse.up();
  };
  await drag(alpha, treeHost.locator('[role="treeitem"][aria-label="Shared"]'));
  const treeBounds = await tree.boundingBox();
  assert.ok(treeBounds);
  await drag(alpha, {
    boundingBox: async () => ({
      x: treeBounds.x + 16,
      y: treeBounds.y + treeBounds.height - 18,
      width: 1,
      height: 1,
    }),
  });

  assert.deepEqual(await page.evaluate(() => window.__retainedTreeState), {
    selections: ["alpha:leaf"],
    toggles: ["projects:false", "projects:true"],
    contexts: ["leaf:alpha"],
    keys: ["Delete"],
    moves: ["alpha->shared", "alpha->root"],
  });

  const reorderInitial = await page.evaluate(() => window.__retainedReorderContract());
  assert.deepEqual(reorderInitial.labels, ["Reorder Alpha", "Reorder Beta", "Reorder Gamma"]);
  const reorderHost = page.locator("#retained-reorder-contract-host");
  const alphaItem = reorderHost.locator('[aria-label="Reorder Alpha"]');
  const betaItem = reorderHost.locator('[aria-label="Reorder Beta"]');
  const protectedAction = reorderHost.getByRole("button", { name: "Protected Alpha action" });
  await protectedAction.click();
  assert.equal(await page.evaluate(() => window.__retainedReorderState.protectedPresses), 1);
  assert.deepEqual(await page.evaluate(() => window.__retainedReorderState.reorders), []);
  const alphaBounds = await alphaItem.boundingBox();
  const betaBounds = await betaItem.boundingBox();
  const protectedBounds = await protectedAction.boundingBox();
  assert.ok(alphaBounds && betaBounds && protectedBounds);
  await page.mouse.move(
    protectedBounds.x + protectedBounds.width / 2,
    protectedBounds.y + protectedBounds.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(betaBounds.x + betaBounds.width / 2, betaBounds.y + betaBounds.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.__retainedReorderState.reorders), []);
  assert.deepEqual(await page.evaluate(() => window.__retainedReorderState.drags), []);

  await page.mouse.move(alphaBounds.x + 10, alphaBounds.y + alphaBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    betaBounds.x + betaBounds.width * 0.75,
    betaBounds.y + betaBounds.height / 2,
    { steps: 6 },
  );
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.__retainedReorderState.reorders), [
    "alpha:beta:true",
  ]);
  const reorderDrags = await page.evaluate(() => window.__retainedReorderState.drags);
  assert.equal(reorderDrags[0], "alpha:start:0");
  assert.ok(reorderDrags.some((event) => event.startsWith("alpha:move:")));
  assert.deepEqual(
    await reorderHost
      .locator('[aria-label^="Reorder "]')
      .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))),
    ["Reorder Beta", "Reorder Alpha", "Reorder Gamma"],
  );
  assert.equal(await page.evaluate(() => window.__retainedReorderIdentity()), true);
  const reorderScreenshot =
    process.env.YORE_REORDER_SCREENSHOT || "/tmp/pc950-retained-reorder.png";
  await reorderHost.screenshot({ path: reorderScreenshot });
  console.log(`SCREENSHOT ${reorderScreenshot}`);
  await page.evaluate(() => window.__retainedReorderDispose());
  assert.equal(await reorderHost.count(), 0);

  const iconGridInitial = await page.evaluate(() => window.__retainedIconGridContract());
  assert.deepEqual(iconGridInitial.labels, ["▣Documents", "♫Music", "▧Pictures", "◇Read only"]);
  assert.equal(iconGridInitial.columnTemplate.split(" ").length, 4);
  assert.deepEqual(iconGridInitial.selected, ["documents"]);
  const iconGridHost = page.locator("#retained-icon-grid-contract-host");
  const iconGrid = iconGridHost.getByRole("grid");
  await page.evaluate(() => {
    window.__retainedIconGrid.cols(2).flush();
  });
  assert.equal(
    (await iconGrid.evaluate((element) => getComputedStyle(element).gridTemplateColumns)).split(" ")
      .length,
    2,
  );
  await page.evaluate(() => {
    window.__retainedIconGrid.gridAutoColumns(80).flush();
  });
  assert.equal(
    (await iconGrid.evaluate((element) => getComputedStyle(element).gridTemplateColumns)).split(" ")
      .length,
    4,
  );
  const musicTile = iconGridHost.getByRole("gridcell").filter({ hasText: "Music" });
  const picturesTile = iconGridHost.getByRole("gridcell").filter({ hasText: "Pictures" });
  const iconCenters = await iconGridHost.getByRole("gridcell").evaluateAll((tiles) =>
    tiles.map((tile) => {
      const bounds = tile.getBoundingClientRect();
      return { label: tile.textContent.trim(), x: bounds.x + bounds.width / 2 };
    }),
  );
  assert.ok(
    iconCenters[0].x < iconCenters[1].x && iconCenters[1].x < iconCenters[2].x,
    JSON.stringify(iconCenters),
  );
  await musicTile.click();
  await musicTile.dblclick();
  assert.equal(await page.evaluate(() => window.__retainedIconGridIdentity()), true);
  await picturesTile.click({ button: "right" });
  await iconGrid.focus();
  await page.keyboard.press("ArrowLeft");
  const iconKeyboardState = await page.evaluate(() => ({
    selected: [...window.__retainedIconGrid.selectedIds()],
    keys: window.__retainedIconGridState.keys,
  }));
  assert.deepEqual(iconKeyboardState, { selected: ["music"], keys: ["ArrowLeft:true"] });
  const iconGridBounds = await iconGrid.boundingBox();
  assert.ok(iconGridBounds);
  await page.mouse.click(iconGridBounds.x + 20, iconGridBounds.y + iconGridBounds.height - 18, {
    button: "right",
  });
  await page.mouse.click(iconGridBounds.x + 20, iconGridBounds.y + iconGridBounds.height - 18);
  await page.mouse.move(
    iconGridBounds.x + iconGridBounds.width - 18,
    iconGridBounds.y + iconGridBounds.height - 18,
  );
  await page.mouse.down();
  await page.mouse.move(iconGridBounds.x + 4, iconGridBounds.y + 4, { steps: 8 });
  await page.mouse.up();
  const iconGridState = await page.evaluate(() => ({
    ...window.__retainedIconGridState,
    selected: [...window.__retainedIconGrid.selectedIds()].sort(),
  }));
  assert.deepEqual(iconGridState.selections, [
    "music",
    "pictures",
    "music",
    "",
    "documents,music,pictures",
  ]);
  assert.deepEqual(iconGridState.opens, ["music"]);
  assert.equal(iconGridState.contexts.length, 1);
  assert.ok(iconGridState.contexts[0].startsWith("pictures:"));
  assert.equal(iconGridState.emptyContexts.length, 1);
  assert.deepEqual(iconGridState.selected, ["documents", "music", "pictures"]);
  const iconGridScreenshot =
    process.env.YORE_ICON_GRID_SCREENSHOT || "/tmp/pc950-retained-icon-grid.png";
  await iconGridHost.screenshot({ path: iconGridScreenshot });
  console.log(`SCREENSHOT ${iconGridScreenshot}`);
  await page.evaluate(() => window.__retainedIconGridDispose());
  assert.equal(await iconGridHost.count(), 0);

  const virtualInitial = await page.evaluate(() => window.__retainedVirtualListContract());
  assert.equal(virtualInitial.spacerHeight, 24_000);
  const virtualHost = page.locator("#retained-virtual-list-contract-host");
  const virtualList = virtualHost.getByRole("list");
  await page.waitForFunction(() => {
    const list = window.__retainedVirtualList;
    const range = list?.visibleRange();
    return range && range.start === 0 && range.end <= 12;
  });
  const initialVirtualCount = await virtualHost.getByRole("listitem").count();
  assert.ok(initialVirtualCount >= 9 && initialVirtualCount <= 12);
  await page.evaluate(() => window.__retainedVirtualCapture("Library row 2"));
  await virtualList.hover();
  await page.mouse.wheel(0, 72);
  await page.waitForFunction(
    () =>
      document.querySelector('#retained-virtual-list-contract-host [role="list"]')?.scrollTop > 0,
  );
  assert.equal(await page.evaluate(() => window.__retainedVirtualIdentity("Library row 2")), true);
  await virtualHost.getByRole("listitem").filter({ hasText: "Library row 4" }).click();
  await page.evaluate(() => window.__retainedVirtualList.scrollToIndex(500));
  await virtualHost.getByText("501. Library row 500", { exact: true }).waitFor();
  const jumpedCount = await virtualHost.getByRole("listitem").count();
  assert.ok(jumpedCount >= 9 && jumpedCount <= 14);
  assert.ok((await virtualList.evaluate((element) => element.scrollTop)) >= 11_900);
  await page.evaluate(() => window.__retainedVirtualCapture("Library row 500"));
  await page.evaluate(() => {
    const next = window.__retainedVirtualItems.get().slice();
    next[500] = { ...next[500], label: "Updated library row 500" };
    window.__retainedVirtualItems.set(next);
  });
  await virtualHost.getByText("501. Updated library row 500", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => window.__retainedVirtualIdentity("Updated library row 500")),
    true,
  );
  const virtualState = await page.evaluate(() => ({
    ...window.__retainedVirtualState,
    range: window.__retainedVirtualList.visibleRange(),
  }));
  assert.deepEqual(virtualState.presses, ["row-4"]);
  assert.ok(virtualState.renders < 40);
  assert.ok(virtualState.disposals > 0);
  assert.ok(virtualState.range.start <= 500 && virtualState.range.end > 500);
  const virtualScreenshot =
    process.env.YORE_VIRTUAL_LIST_SCREENSHOT || "/tmp/pc950-retained-virtual-list.png";
  await virtualHost.screenshot({ path: virtualScreenshot });
  console.log(`SCREENSHOT ${virtualScreenshot}`);
  await page.evaluate(() => window.__retainedVirtualDispose());
  assert.equal(await virtualHost.count(), 0);

  const screenshotPath = process.env.YORE_TREE_SCREENSHOT || "/tmp/pc950-retained-tree.png";
  await treeHost.screenshot({ path: screenshotPath });
  console.log(`SCREENSHOT ${screenshotPath}`);
  await page.evaluate(() => window.__retainedTreeDispose());
  assert.equal(await treeHost.count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS retained DOM identity, SplitView, Sidebar, SearchField, Tree, IconGrid, VirtualList, and reorder input, geometry, drag routing, persistence, and disposal",
  );
} finally {
  await browser.close();
}
