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
    const [{ RetainedNode }, { DomRetainedRenderer }, retainedWidgets, reactive] =
      await Promise.all([
        import("/sdk/gui/retained.ts"),
        import("/sdk/platform/renderer/dom-renderer.ts"),
        import("/sdk/gui/retained-widgets.ts"),
        import("/sdk/gui/reactive.ts"),
      ]);
    window.__retainedDomModules = { RetainedNode, DomRetainedRenderer, retainedWidgets, reactive };
  });

  const fixtureLoad = await page.evaluate(async () => {
    try {
      const fixture =
        await import("/scripts/e2e/fixtures/retained-dom-renderer.mjs?retained-contract=1");
      window.__retainedDomContract = fixture.runRetainedDomContract;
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
  assert.deepEqual(result.selection, { start: 2, end: 4, direction: "forward" });
  assert.equal(result.measured, true);
  assert.deepEqual(result.basePrimitives, {
    gridDisplay: "grid",
    gridColumnCount: 3,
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
    selectedOption: "all",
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
  assert.equal(result.unmounted, true);
  assert.deepEqual(errors, []);
  console.log("PASS retained DOM identity, focus, caret, scroll, commands, and disposal");
} finally {
  await browser.close();
}
