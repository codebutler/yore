/** @import * as PlaywrightTypes from "playwright" */
/** @import * as BrowserGlobalsTypes from "./fixtures/browser-globals.d.ts" */
// Browser contract proof for #950's private retained DOM renderer.
// Run with `python3 dev-server.py 8000` in another terminal.

import initCanvasKit from "../../vendor/canvaskit/canvaskit.cjs";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  runCheckboxFormSuite,
  runDomCheckFailureSuite,
  runMigratedDomCheckSuite,
  runNativeCheckOverlapSuite,
  runShadowCheckScopeSuite,
} from "./check-control-contract.mjs";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
/** @type {string[]} */
const errors = [];
const suite = process.env.YORE_RETAINED_SUITE || "aggregate";
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));
page.on("console", (message) => {
  if (message.type() === "error") console.error(`BROWSER ${message.text()}`);
});

/** @param {PlaywrightTypes.Page} page */
async function createCanvasFixtureOwner(page) {
  await page.evaluate(async () => {
    if (window.__canvasFixtureHost?.current())
      throw new Error("Canvas fixture keyboard owner is already active");
    const frame = document.createElement("iframe");
    frame.title = "Isolated Canvas fixture host";
    frame.style.cssText =
      "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:transparent";
    frame.src = "/scripts/e2e/fixtures/canvas-host.html";
    document.body.append(frame);
    try {
      await new Promise((resolve, reject) => {
        frame.addEventListener("load", resolve, { once: true });
        frame.addEventListener(
          "error",
          () => {
            reject(new Error("Canvas fixture host failed"));
          },
          {
            once: true,
          },
        );
      });
      const deadline = performance.now() + 5000;
      while (!frame.contentWindow?.__canvasFixtureHost && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 0));
      const host = frame.contentWindow?.__canvasFixtureHost;
      if (!host?.current()) throw new Error("Canvas fixture host did not publish its owner");
      window.__canvasFixtureFrame = frame;
      window.__canvasFixtureHost = host;
    } catch (error) {
      frame.remove();
      throw error;
    }
  });
}

/** @param {PlaywrightTypes.Page} page */
async function disposeCanvasFixtureOwner(page) {
  await page.evaluate(() => {
    const failures = [];
    try {
      window.__canvasFixtureHost?.dispose();
    } catch (error) {
      failures.push(error);
    }
    try {
      window.__canvasFixtureFrame?.remove();
    } catch (error) {
      failures.push(error);
    }
    delete window.__canvasFixtureHost;
    delete window.__canvasFixtureFrame;
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Canvas fixture disposal failed");
  });
}

/** @param {PlaywrightTypes.Page} page */
async function runNativeRangeSuite(page) {
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "range";
    input.setAttribute("aria-label", "Native range contract");
    input.style.cssText =
      "position:fixed;left:300px;top:180px;width:300px;z-index:2147483647;background:white";
    document.body.append(input);
    let mode = "ordinary";
    /** @type {BrowserGlobalsTypes.NativeRangeTrace[]} */
    const trace = [];
    /** @type {NonNullable<Window["__nativeRange"]>["read"] extends () => infer Read ? Read extends {documentTrace:infer Trace} ? Trace : never : never} */
    const documentTrace = [];
    /** @param {Event} event */
    const record = (event) =>
      trace.push({
        type: event.type,
        value: input.value,
        min: input.min,
        max: input.max,
        step: input.step,
        cancelable: event.cancelable,
        defaultPrevented: event.defaultPrevented,
        isTrusted: event.isTrusted,
        key: "key" in event && typeof event.key === "string" ? event.key : null,
        repeat: "repeat" in event && typeof event.repeat === "boolean" ? event.repeat : null,
        shift: "shiftKey" in event && typeof event.shiftKey === "boolean" ? event.shiftKey : false,
        pointerId:
          "pointerId" in event && typeof event.pointerId === "number" ? event.pointerId : null,
        capture:
          "pointerId" in event && typeof event.pointerId === "number"
            ? input.hasPointerCapture(event.pointerId)
            : null,
        active: document.activeElement === input,
        connected: input.isConnected,
      });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      document.addEventListener(type, (event) => {
        documentTrace.push({
          type,
          targetIsInput: event.target === input,
          pointerId:
            "pointerId" in event && typeof event.pointerId === "number"
              ? event.pointerId
              : undefined,
          isTrusted: event.isTrusted,
          defaultPrevented: event.defaultPrevented,
          value: input.value,
          active: document.activeElement === input,
          connected: input.isConnected,
        });
      });
    }
    for (const type of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "keydown",
      "keyup",
      "input",
      "change",
      "focus",
      "blur",
    ]) {
      input.addEventListener(type, (event) => {
        record(event);
        if (mode === "prevent-pointer-up" && type === "pointerup") event.preventDefault();
        if (mode === "author-input" && type === "input") input.value = "37";
        if (mode === "author-input-initial" && type === "input") input.value = "50";
        if (mode === "remove-input" && type === "input") input.remove();
      });
    }
    window.__nativeRange = {
      reset(options = {}) {
        mode = options.mode ?? "ordinary";
        trace.length = 0;
        documentTrace.length = 0;
        input.min = String(options.min ?? 0);
        input.max = String(options.max ?? 100);
        input.step = String(options.step ?? 1);
        input.value = String(options.value ?? 50);
        if (!input.isConnected) document.body.append(input);
        input.focus();
      },
      read: () => ({
        mode,
        value: input.value,
        min: input.min,
        max: input.max,
        step: input.step,
        active: document.activeElement === input,
        connected: input.isConnected,
        trace: [...trace],
        documentTrace: [...documentTrace],
      }),
      bounds: () => {
        const r = input.getBoundingClientRect();
        return {
          x: r.x,
          y: r.y,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        };
      },
      removeReinsert() {
        input.remove();
        document.body.append(input);
      },
      setValue(value) {
        input.value = String(value);
      },
      dispose() {
        input.remove();
        delete window.__nativeRange;
      },
    };
  });
  /** @type {Record<string, ReturnType<NonNullable<Window["__nativeRange"]>["read"]>>} */
  const results = {};
  /** @param {Parameters<NonNullable<Window["__nativeRange"]>["reset"]>[0]} options */
  const reset = async (options) =>
    page.evaluate((value) => {
      window.__nativeRange.reset(value);
    }, options);
  /** @param {string} name */
  const read = async (name) => {
    results[name] = await page.evaluate(() => window.__nativeRange.read());
  };
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  await page.keyboard.press("PageUp");
  await read("pageUpWide");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  await page.keyboard.press("PageDown");
  await read("pageDownWide");
  await reset({ min: 0.1, max: 1, step: 0.2, value: 0.4 });
  await page.keyboard.press("ArrowRight");
  await read("decimalUnaligned");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  await page.keyboard.down("ArrowRight");
  await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  await read("repeatedKeydown");
  const getBounds = () => page.evaluate(() => window.__nativeRange.bounds());
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  let bounds = await getBounds();
  let y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, y, { steps: 3 });
  await page.mouse.move(bounds.x + bounds.width / 2, y, { steps: 3 });
  await page.mouse.up();
  await read("dragRoundtrip");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.up();
  await read("thumbNoMove");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.right + 100, y, { steps: 3 });
  await page.mouse.up();
  await read("outsideRelease");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, y, { steps: 2 });
  await page.evaluate(() => {
    window.__nativeRange.removeReinsert();
  });
  await page.mouse.up();
  await read("detachReinsertDuringDrag");
  await reset({ mode: "remove-input", min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, y, { steps: 2 });
  await page.mouse.up();
  await read("removeDuringInput");
  await reset({ mode: "author-input", min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, y, { steps: 3 });
  await page.mouse.up();
  await read("authoredDuringDrag");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.evaluate(() => {
    window.__nativeRange.setValue(75);
  });
  await page.mouse.up();
  await read("authoredWhileHeldNoMove");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.evaluate(() => {
    window.__nativeRange.setValue(75);
  });
  await page.mouse.move(bounds.x + bounds.width / 2, y, { steps: 2 });
  await page.mouse.up();
  await read("authoredBeforeFirstMoveThenMoveToInitial");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, y, { steps: 2 });
  await page.evaluate(() => {
    window.__nativeRange.setValue(75);
  });
  await page.mouse.up();
  await read("authoredAfterDragMove");
  await reset({ mode: "author-input-initial", min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, y, { steps: 2 });
  await page.mouse.up();
  await read("authoredBackToInitialDuringDrag");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.keyboard.press("ArrowRight");
  await page.mouse.up();
  await read("heldThumbThenKey");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, y, { steps: 2 });
  await page.keyboard.press("ArrowRight");
  await page.mouse.up();
  await read("dragMoveThenKeyThenRelease");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.right + 100, y, { steps: 2 });
  await page.keyboard.press("ArrowRight");
  await page.mouse.up();
  await read("dirtyPointerThenNoopKeyAtMax");
  await reset({ mode: "remove-input", min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.keyboard.press("ArrowRight");
  await page.mouse.up();
  await read("heldPointerKeyInputRemovesControl");
  await reset({ mode: "prevent-pointer-up", min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width * 0.8, y);
  await page.mouse.down();
  await page.mouse.up();
  await read("preventPointerUp");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.up();
  await page.evaluate(() => {
    window.__nativeRange.removeReinsert();
  });
  await read("removeReinsert");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  await page.evaluate(() => {
    window.__nativeRange.setValue(75);
  });
  await read("programmaticValue");
  await reset({ min: 0, max: 100, step: 1, value: 50 });
  bounds = await getBounds();
  y = bounds.y + bounds.height / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: bounds.x + bounds.width / 2, y }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: bounds.x + bounds.width * 0.8, y }],
  });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  await read("trustedTouchCancel");
  await cdp.detach();
  await writeFile(
    "/private/tmp/renderer-step4-native-range-automated.json",
    `${JSON.stringify(results, null, 2)}\n`,
  );
  await page.evaluate(() => {
    window.__nativeRange.dispose();
  });
  return results;
}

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
  await page.goto(`${base}/scripts/e2e/fixtures/dom-host.html?user=Retained&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => window.__fixtureDomReady === true);
  if (suite === "native-range") {
    const results = await runNativeRangeSuite(page);
    console.log("NATIVE_RANGE_TRACE", JSON.stringify(results));
    console.log("PASS native range browser reference suite");
    await browser.close();
    process.exit(0);
  }
  if (suite === "slider-projection") {
    const result = await page.evaluate(async () => {
      const { runDomSliderProjectionContract } = await import("/scripts/e2e/fixtures/slider.mjs");
      return runDomSliderProjectionContract();
    });
    assert.deepEqual(result, {
      first: "50",
      second: "20",
      failure: "injected Slider projection failure",
      staleRejected: true,
      malformedRejected: true,
      isolated: true,
      released: true,
      unrelatedIsolated: true,
      pendingUnavailable: true,
    });
    console.log("PASS DOM Slider mechanical projection suite");
    await browser.close();
    process.exit(0);
  }
  if (suite === "progress-motion") {
    await page.evaluate(async () => {
      const { fixtureDomEnvironment } = await import("/scripts/e2e/fixtures/dom-owner.ts");
      window.__fixtureMotionPreferences = fixtureDomEnvironment().services.preferences;
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => window.__fixtureMotionPreferences.read().reducedMotion);
    await page.evaluate(async () => {
      const [
        { createFixtureDomEnvironment: createDomUiEnvironment },
        { Progress, Surface, Window },
      ] = await Promise.all([
        import("/scripts/e2e/fixtures/dom-owner.ts"),
        import("/sdk/gui/toolkit.ts"),
      ]);
      window.__mountProgressMotion = () => {
        const host = document.createElement("div");
        host.style.cssText =
          "position:fixed;left:20px;top:20px;width:240px;height:180px;z-index:2147483647";
        document.body.append(host);
        const environment = createDomUiEnvironment(host);
        const windowProgress = new Progress(null).controlId("progress-motion-window");
        const appWindow = new Window({ frame: { name: "Progress motion" } }).child(windowProgress);
        environment.mount(appWindow);
        appWindow.reveal(false);
        const surfaceProgress = new Progress(null).controlId("progress-motion-surface");
        const surface = new Surface({ shadow: true }).child(surfaceProgress);
        environment.mount(surface);
        window.__progressMotion = {
          environment,
          dispose() {
            environment.dispose();
            host.remove();
          },
        };
      };
      window.__mountProgressMotion();
    });
    const facts = () =>
      page.evaluate(() => {
        /** @param {ParentNode} root */
        const visit = (root) => {
          for (const element of root.querySelectorAll("*")) {
            if (element.id === "progress-motion-window" || element.id === "progress-motion-surface")
              found[element.id] = element;
            if (element.shadowRoot) visit(element.shadowRoot);
          }
        };
        /** @type {Record<string, Element>} */
        const found = {};
        visit(document);
        return Object.fromEntries(
          Object.entries(found).map(([id, element]) => {
            const style = getComputedStyle(element);
            const track = getComputedStyle(element, "::-webkit-progress-bar");
            const animation = element
              .getAnimations()
              .find((candidate) => !("pseudoElement" in candidate && candidate.pseudoElement));
            return [
              id,
              {
                animation: style.animationName,
                trackAnimation: track.animationName,
                position: style.backgroundPosition,
                trackPosition: track.backgroundPosition,
                currentTime: animation ? Number(animation.currentTime) : null,
                injected: style.getPropertyValue("--yore-progress-animation"),
                ambient: matchMedia("(prefers-reduced-motion: reduce)").matches,
              },
            ];
          }),
        );
      });
    const reduced = await facts();
    assert.deepEqual(Object.keys(reduced).sort(), [
      "progress-motion-surface",
      "progress-motion-window",
    ]);
    for (const state of Object.values(reduced)) {
      assert.equal(state.animation, "none");
      assert.match(state.position, /^0(?:px|%)? 0(?:px|%)?$/);
      assert.match(state.trackPosition, /^0(?:px|%)? 0(?:px|%)?$/);
      assert.equal(state.currentTime, null);
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => !window.__fixtureMotionPreferences.read().reducedMotion);
    await page.evaluate(() => {
      window.__progressMotion.dispose();
      window.__mountProgressMotion();
    });
    await page.waitForTimeout(50);
    const animated = await facts();
    for (const state of Object.values(animated)) {
      assert.equal(state.animation, "yore-retained-progress-march");
      assert.equal(typeof state.currentTime, "number");
      assert.ok(state.currentTime >= 0);
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => window.__fixtureMotionPreferences.read().reducedMotion);
    await page.evaluate(() => {
      window.__progressMotion.dispose();
      window.__mountProgressMotion();
    });
    const reducedAgain = await facts();
    for (const state of Object.values(reducedAgain)) {
      assert.equal(state.animation, "none");
      assert.match(state.position, /^0(?:px|%)? 0(?:px|%)?$/);
      assert.match(state.trackPosition, /^0(?:px|%)? 0(?:px|%)?$/);
      assert.equal(state.currentTime, null);
    }
    const injected = await page.evaluate(async () => {
      const [{ UiEnvironment }, { DomWidgetRenderer }, { Progress }] = await Promise.all([
        import("/sdk/platform/ui-environment.ts"),
        import("/sdk/platform/renderer/dom/dom-renderer.ts"),
        import("/sdk/gui/toolkit.ts"),
      ]);
      const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
      /** @param {ParentNode} root @returns {Element|null} */
      const find = (root) => {
        for (const element of root.querySelectorAll("*")) {
          if (element.id === "progress-motion-window") return element;
          if (element.shadowRoot) {
            const nested = find(element.shadowRoot);
            if (nested) return nested;
          }
        }
        return null;
      };
      const windowProgress = find(document);
      if (!windowProgress) throw new Error("Window Progress was not realized");
      const windowShadow = windowProgress.getRootNode();
      if (!(windowShadow instanceof ShadowRoot))
        throw new Error("Window Progress has no shadow host");
      const outerRoot = windowShadow.host;
      const target = document.createElement("div");
      outerRoot.append(target);
      const source = window.__progressMotion.environment.services;
      /** @type {Set<()=>void>} */
      const listeners = new Set();
      let reducedMotion = false;
      const preferences = {
        read: () => ({ ...source.preferences.read(), reducedMotion }),
        /** @param {()=>void} listener */
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
      const renderer = new DomWidgetRenderer(undefined, "direct", preferences);
      const services = { ...source, preferences };
      const environment = new UiEnvironment(services, (root, owner) =>
        widgetKernel(root).mount(renderer, target, owner),
      );
      const progress = new Progress(null).controlId("progress-motion-opposite");
      environment.mount(progress);
      const element = target.querySelector("progress");
      const state = () => ({
        animation: getComputedStyle(element).animationName,
        injected: getComputedStyle(element).getPropertyValue("--yore-progress-animation"),
      });
      const falseInsideTrue = state();
      reducedMotion = true;
      for (const listener of listeners) listener();
      const trueState = state();
      reducedMotion = false;
      for (const listener of listeners) listener();
      const falseAgain = state();
      environment.dispose();
      target.remove();
      return { falseInsideTrue, trueState, falseAgain, listeners: listeners.size };
    });
    assert.equal(injected.falseInsideTrue.animation, "yore-retained-progress-march");
    assert.match(injected.falseInsideTrue.injected, /^yore-retained-progress-march /);
    assert.equal(injected.trueState.animation, "none");
    assert.equal(injected.trueState.injected, "none");
    assert.equal(injected.falseAgain.animation, "yore-retained-progress-march");
    assert.equal(injected.listeners, 0);
    await page.evaluate(() => {
      window.__progressMotion.dispose();
      delete window.__progressMotion;
      delete window.__mountProgressMotion;
    });
    console.log("PASS DOM Progress injected motion and shadow propagation suite");
    await browser.close();
    process.exit(0);
  }
  if (suite === "canvas-pointer-leave") {
    await createCanvasFixtureOwner(page);
    await page.evaluate(async () => {
      window.__canvasCalc = await window.__canvasFixtureHost.mountCanvasCalculator("software");
    });
    for (const label of ["1", "+", "2", "="]) {
      const point = await page.evaluate((value) => window.__canvasCalc.button(value), label);
      await page.mouse.click(point.x, point.y);
    }
    assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "3");
    const equals = await page.evaluate(() => window.__canvasCalc.button("="));
    await page.mouse.move(equals.x, equals.y);
    await page.waitForTimeout(20);
    const hovered = await page.evaluate(() => ({
      pixels: window.__canvasCalc.buttonPixels("="),
      display: window.__canvasCalc.display(),
      focusedButton: window.__canvasCalc.focusedButton(),
      canvasFocused: window.__canvasCalc.canvasFocused(),
    }));
    const canvas = await page.evaluate(() => window.__canvasCalc.canvasRect());
    await page.mouse.move(canvas.right + 10, canvas.top + canvas.height / 2);
    await page.waitForTimeout(20);
    const left = await page.evaluate(() => ({
      pixels: window.__canvasCalc.buttonPixels("="),
      display: window.__canvasCalc.display(),
      focusedButton: window.__canvasCalc.focusedButton(),
      canvasFocused: window.__canvasCalc.canvasFocused(),
    }));
    assert.notDeepEqual(left.pixels, hovered.pixels, "pointerleave retained Calculator hover fill");
    assert.deepEqual(
      { ...left, pixels: hovered.pixels },
      hovered,
      "pointerleave changed Calculator value or focus",
    );
    await page.mouse.move(equals.x, equals.y);
    await page.waitForTimeout(20);
    assert.deepEqual(
      await page.evaluate(() => window.__canvasCalc.buttonPixels("=")),
      hovered.pixels,
      "pointer re-entry did not restore Calculator hover fill",
    );
    const clear = await page.evaluate(() => window.__canvasCalc.button("C"));
    await page.mouse.click(clear.x, clear.y);
    const seven = await page.evaluate(() => window.__canvasCalc.button("7"));
    await page.mouse.move(seven.x, seven.y);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => window.__canvasCalc.hasPointerCapture()), true);
    const buttonBeforeLeave = await page.evaluate(() => ({
      display: window.__canvasCalc.display(),
      focusedButton: window.__canvasCalc.focusedButton(),
      canvasFocused: window.__canvasCalc.canvasFocused(),
      capture: window.__canvasCalc.hasPointerCapture(),
    }));
    await page.mouse.move(canvas.right + 10, seven.y);
    assert.deepEqual(
      await page.evaluate(() => ({
        display: window.__canvasCalc.display(),
        focusedButton: window.__canvasCalc.focusedButton(),
        canvasFocused: window.__canvasCalc.canvasFocused(),
        capture: window.__canvasCalc.hasPointerCapture(),
      })),
      buttonBeforeLeave,
      "pointerleave changed an active Button operation or focus",
    );
    await page.mouse.move(seven.x, seven.y);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "7");
    assert.equal(await page.evaluate(() => window.__canvasCalc.canvasFocused()), true);
    await page.mouse.click(clear.x, clear.y);
    await page.mouse.move(seven.x, seven.y);
    await page.mouse.down();
    await page.mouse.move(canvas.right + 10, seven.y);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "0");
    assert.equal(await page.evaluate(() => window.__canvasCalc.canvasFocused()), true);
    await page.evaluate(() => {
      window.__canvasCalc.dispose();
      delete window.__canvasCalc;
    });

    await page.evaluate(async () => {
      window.__canvasSliders = await window.__canvasFixtureHost.mountCanvasSliderFixture();
    });
    await page.mouse.move(25, 29);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => window.__canvasSliders.hasPointerCapture()), true);
    await page.mouse.move(220, 29);
    assert.equal(await page.evaluate(() => window.__canvasSliders.hasPointerCapture()), true);
    await page.mouse.move(100, 29);
    assert.equal(await page.evaluate(() => window.__canvasSliders.hasPointerCapture()), true);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__canvasSliders.hasPointerCapture()), false);
    const sliderResult = await page.evaluate(() => ({
      pointer: window.__canvasSliders.pointerEvents.filter((phase) => phase !== "move"),
      changes: window.__canvasSliders.sliderEvents.filter((event) => event.startsWith("change:")),
    }));
    assert.deepEqual(sliderResult.pointer, ["down", "up"]);
    assert.equal(sliderResult.changes.length, 1);
    await page.evaluate(() => {
      window.__canvasSliders.dispose();
      delete window.__canvasSliders;
    });
    await disposeCanvasFixtureOwner(page);
    assert.deepEqual(errors, []);
    console.log("PASS canvas pointerleave hover and capture continuity suite");
    await browser.close();
    process.exit(0);
  }
  if (suite === "canvas-cursor") {
    await createCanvasFixtureOwner(page);
    await page.evaluate(async () => {
      window.__canvasSliders = await window.__canvasFixtureHost.mountCanvasSliderFixture();
    });
    const cursor = () => page.evaluate(() => window.__canvasSliders.cursorState());
    assert.deepEqual(await cursor(), {
      inline: "crosshair",
      priority: "important",
      computed: "crosshair",
    });
    await page.mouse.move(140, 29);
    assert.equal((await cursor()).inline, "var(--cursor-pointer, pointer)");
    await page.evaluate(() => {
      window.__canvasSliders.sliders[0].control({ enabled: false }).flush();
    });
    assert.equal((await cursor()).inline, "var(--cursor-not-allowed, not-allowed)");
    await page.evaluate(() => {
      window.__canvasSliders.sliders[0].control({ enabled: true }).flush();
    });
    assert.equal((await cursor()).inline, "var(--cursor-pointer, pointer)");
    await page.mouse.move(29, 29);
    await page.mouse.down();
    assert.equal((await cursor()).inline, "var(--cursor-grabbing, grabbing)");
    assert.equal(await page.evaluate(() => window.__canvasSliders.hasPointerCapture()), true);
    await page.mouse.move(400, 29);
    await page.waitForTimeout(20);
    assert.deepEqual(await cursor(), {
      inline: "crosshair",
      priority: "important",
      computed: "crosshair",
    });
    assert.equal(await page.evaluate(() => window.__canvasSliders.hasPointerCapture()), true);
    await page.mouse.move(29, 29);
    assert.equal((await cursor()).inline, "var(--cursor-grabbing, grabbing)");
    await page.mouse.up();
    assert.equal((await cursor()).inline, "var(--cursor-pointer, pointer)");
    await page.mouse.move(400, 29);
    await page.waitForTimeout(20);
    assert.deepEqual(await cursor(), {
      inline: "crosshair",
      priority: "important",
      computed: "crosshair",
    });

    await page.mouse.move(140, 107);
    assert.equal((await cursor()).inline, "var(--cursor-not-allowed, not-allowed)");
    await page.mouse.move(89, 107);
    assert.equal((await cursor()).inline, "var(--cursor-pointer, pointer)");

    await page.mouse.move(140, 81);
    await page.evaluate(() => {
      window.__canvasSliders.sliders[2].cursor("copy").flush();
    });
    assert.equal((await cursor()).inline, "var(--cursor-copy, copy)");
    await page.evaluate(() => {
      window.__canvasSliders.sliders[2]
        .cursorImage("/img/cursors/pixelarticons/svg-cursor/pointer.svg", 8, 3, "pointer")
        .flush();
    });
    assert.match((await cursor()).inline, /^url\(.+pointer\.svg"?\) 8 3, pointer$/);
    await page.evaluate(() => {
      window.__canvasSliders.sliders[2].control({ enabled: false }).flush();
    });
    assert.match((await cursor()).inline, /^url\(.+pointer\.svg"?\) 8 3, pointer$/);
    await page.evaluate(() => {
      window.__canvasSliders.sliders[2]
        .cursorImage('folder/) weird "name\\\0\x1f\x7f\r\n\f.svg', -8, -3, "pointer")
        .flush();
    });
    assert.match((await cursor()).inline, /folder\/\) weird/);
    assert.match((await cursor()).inline, /-8 -3, pointer$/);
    await page.evaluate(() => {
      window.__canvasSliders.sliders[2].cursorImage("/missing-cursor.cur", 8, 3, "pointer").flush();
    });
    assert.match((await cursor()).inline, /^url\(.+missing-cursor\.cur"?\) 8 3, pointer$/);
    await page.evaluate(() => {
      window.__canvasSliders.sliders[2]
        .cursorImage("/missing-cursor.cur", Number.NaN, Number.POSITIVE_INFINITY, "pointer")
        .flush();
    });
    assert.equal((await cursor()).inline, "pointer");
    await page.mouse.move(400, 81);
    assert.deepEqual(await cursor(), {
      inline: "crosshair",
      priority: "important",
      computed: "crosshair",
    });
    await page.evaluate(() => {
      window.__canvasSliders.sliders[2].cursor("move").flush();
    });
    await page.mouse.move(140, 81);
    assert.equal((await cursor()).inline, "var(--cursor-move, move)");
    const disposedCursor = await page.evaluate(() => {
      const result = window.__canvasSliders.dispose();
      delete window.__canvasSliders;
      return result;
    });
    assert.deepEqual(disposedCursor, {
      inline: "crosshair",
      priority: "important",
      computed: "",
    });

    await page.evaluate(async () => {
      const { mountSliderFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      window.__sliders = mountSliderFixture();
    });
    /** @param {number} index */
    const domCursor = (index) =>
      page.evaluate((value) => {
        const input = document.querySelector(`#slider-fixture-${String(value)}`);
        if (!(input instanceof HTMLInputElement)) throw new Error("Slider cursor input missing");
        return { inline: input.style.cursor, computed: getComputedStyle(input).cursor };
      }, index);
    assert.match((await domCursor(0)).computed, /pointer/);
    await page.mouse.move(140, 107);
    assert.match((await domCursor(3)).computed, /not-allowed/);
    await page.evaluate(() => {
      window.__sliders.sliders[3].cursor("copy").flush();
    });
    assert.match((await domCursor(3)).computed, /copy/);
    await page.evaluate(() => {
      window.__sliders.sliders[3]
        .cursorImage("/img/cursors/pixelarticons/svg-cursor/pointer.svg", 8, 3, "pointer")
        .flush();
    });
    assert.match((await domCursor(3)).inline, /^url\(.+pointer\.svg"?\) 8 3, pointer$/);
    await page.evaluate(() => {
      window.__sliders.dispose();
      delete window.__sliders;
    });
    await disposeCanvasFixtureOwner(page);
    console.log("PASS canvas and DOM Slider cursor realization suite");
    await browser.close();
    process.exit(0);
  }
  if (suite === "window-projection") {
    await page.evaluate(async () => {
      const { mountDomWindowFocusContract } =
        await import("/scripts/e2e/fixtures/retained-dom-renderer.mjs");
      mountDomWindowFocusContract();
    });
    const focusInput = page.getByLabel("Window focus contract");
    await focusInput.fill("dirty native value");
    /** @type {Record<string,ReturnType<NonNullable<Window["__windowFocusContract"]>["read"]>>} */
    const focusStates = {};
    /** @type {[string, "hide"|"minimize"|"collapse"][]} */
    const focusActions = [
      ["hidden", "hide"],
      ["minimized", "minimize"],
      ["collapsed", "collapse"],
    ];
    for (const [name, action] of focusActions) {
      if (name === "minimized")
        await page.evaluate(() => {
          window.__windowFocusContract.show();
        });
      if (name === "collapsed")
        await page.evaluate(() => {
          window.__windowFocusContract.restore();
        });
      await focusInput.focus();
      await page.evaluate((method) => {
        window.__windowFocusContract[method]();
      }, action);
      await page.waitForTimeout(0);
      focusStates[name] = await page.evaluate(() => window.__windowFocusContract.read());
      if (name === "collapsed")
        await page.evaluate(() => {
          window.__windowFocusContract.expand();
        });
    }
    await focusInput.focus();
    await page.evaluate(() => {
      window.__windowFocusContract.hideAndReenter();
    });
    await page.waitForTimeout(0);
    focusStates.reentered = await page.evaluate(() => window.__windowFocusContract.read());
    await page.evaluate(() => {
      window.__windowFocusContract.dispose();
    });
    await page.evaluate(async () => {
      const { mountDomWindowLegacyReleaseContract } =
        await import("/scripts/e2e/fixtures/retained-dom-renderer.mjs");
      window.__legacyRelease = mountDomWindowLegacyReleaseContract();
    });
    const dragTarget = page.getByLabel("Legacy release drag target");
    const dragBounds = await dragTarget.boundingBox();
    assert.ok(dragBounds, "legacy release drag target has real bounds");
    const dragX = dragBounds.x + 20;
    const dragY = dragBounds.y + 20;
    await page.mouse.move(dragX, dragY);
    await page.mouse.down();
    try {
      const initialDrag = await page.evaluate(() => window.__legacyRelease.read());
      assert.equal(initialDrag.revision, 2);
      assert.equal(initialDrag.starts, 1);
      assert.equal(initialDrag.captured, true, "initial drag owns native capture");
      const reentrant = await page.evaluate(() => window.__legacyRelease.cancelAndReenter());
      assert.deepEqual(reentrant, { before: 2, after: 4, captured: true });
      await page.mouse.move(dragX + 10, dragY + 10);
      const continued = await page.evaluate(() => window.__legacyRelease.read());
      assert.equal(continued.revision, 4);
      assert.equal(continued.starts, 2, "cancel callback started a replacement drag");
      assert.equal(continued.cancels, 1);
      assert.ok(continued.moves > initialDrag.moves, "replacement semantic drag continues");
      assert.equal(continued.captured, true, "replacement native capture survives old cleanup");
      await page.mouse.up();
      await page.mouse.down();
      const throwing = await page.evaluate(() => window.__legacyRelease.cancelAndThrow());
      assert.deepEqual(throwing, {
        originalError: "injected legacy cancel failure",
        captured: false,
      });
      await page.evaluate(() => {
        window.__legacyRelease.show();
      });
      const cleared = await page.evaluate(() => window.__legacyRelease.read());
      await page.mouse.move(dragX + 20, dragY + 20);
      const afterThrowMove = await page.evaluate(() => window.__legacyRelease.read());
      assert.equal(
        afterThrowMove.moves,
        cleared.moves,
        "throwing cancellation cleared the old semantic drag",
      );
    } finally {
      await page.mouse.up();
      await page.evaluate(() => {
        window.__legacyRelease.dispose();
        delete window.__legacyRelease;
      });
    }
    const result = await page.evaluate(async () => {
      const {
        runDomWindowFrameProjectionContract,
        runDomWindowCommitFocusOrderContract,
        runIntegratedDomWindowFrameProjectionContract,
      } = await import("/scripts/e2e/fixtures/retained-dom-renderer.mjs");
      return {
        direct: await runDomWindowFrameProjectionContract(),
        commitFocusOrder: await runDomWindowCommitFocusOrderContract(),
        integrated: runIntegratedDomWindowFrameProjectionContract(),
      };
    });
    assert.deepEqual(result, {
      direct: {
        rollback: {
          collapsed: false,
          height: "300px",
          bodyHeight: "",
          bodyTransition: "",
          inert: false,
        },
        authoredWhileCollapsed: {
          physicalHeight: "21px",
          retainedPhysicalHeight: "21px",
          expandedHeight: "420px",
        },
        replacedBodyRejected: true,
        replacementBodyAvailable: true,
        staleCommitRejected: true,
        staleDidNotWrite: true,
      },
      commitFocusOrder: ["commit-enter", "commit-exit", "blur", "focusout"],
      integrated: {
        collapsedHeight: "21px",
        expandedHeight: "420px",
        replacement: {
          rejected: true,
          replaced: true,
          newBodyInert: true,
          newBodyHeight: "0px",
          oldBodyInert: false,
        },
      },
    });
    assert.deepEqual(focusStates, {
      hidden: {
        value: "dirty native value",
        focused: false,
        rootInert: true,
        bodyInert: false,
      },
      minimized: {
        value: "dirty native value",
        focused: false,
        rootInert: true,
        bodyInert: false,
      },
      collapsed: {
        value: "dirty native value",
        focused: false,
        rootInert: false,
        bodyInert: true,
      },
      reentered: {
        value: "dirty native value",
        focused: true,
        rootInert: false,
        bodyInert: false,
      },
    });
    console.log("PASS DOM Window mechanical projection suite");
    await browser.close();
    process.exit(0);
  }
  if (suite === "slider-migrated") {
    await page.evaluate(async () => {
      const { mountSliderFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      window.__sliders = mountSliderFixture();
      const slider = window.__sliders.sliders[1];
      window.__sliders.events = [];
      slider.onPointerEvent((event) => {
        window.__sliders.events.push(`pointer:${event.phase}`);
      });
      slider.onInput((value) =>
        window.__sliders.events.push(
          `input:${String(value)}:${String(slider.state.semantics.valueNow)}`,
        ),
      );
      slider.onChangeEvent((event) => window.__sliders.events.push(`change:${event.value}`));
      slider.focus();
    });
    await page.keyboard.press("ArrowRight");
    assert.deepEqual(await page.evaluate(() => window.__sliders.events), [
      "input:51:51",
      "change:51",
    ]);
    await page.evaluate(() => {
      window.__sliders.events = [];
      window.__sliders.sliders[1].onKeyEvent(() => ({ type: "prevent-default" }));
    });
    await page.keyboard.press("Home");
    assert.equal(await page.evaluate(() => window.__sliders.sliders[1].state.control.value), "51");
    assert.deepEqual(await page.evaluate(() => window.__sliders.events), []);
    await page.evaluate(() => {
      window.__sliders.events = [];
    });
    await page.mouse.click(140, 55);
    const pointerResult = await page.evaluate(() => ({
      events: [...window.__sliders.events],
      value: window.__sliders.sliders[1].state.control.value,
      semantic: window.__sliders.sliders[1].state.semantics.valueNow,
    }));
    const pointerSignificant = pointerResult.events.filter(
      (entry) => entry !== "pointer:enter" && entry !== "pointer:move",
    );
    assert.deepEqual(pointerSignificant, [
      "pointer:down",
      "input:95:95",
      "pointer:up",
      "change:95",
    ]);
    assert.equal(pointerResult.value, "95");
    assert.equal(pointerResult.semantic, 95);
    await page.evaluate(() => {
      const slider = window.__sliders.sliders[0];
      slider.value(50).flush();
      window.__sliders.overlap = [];
      slider.onInput((value) =>
        window.__sliders.overlap.push(
          `input:${String(value)}:${String(slider.state.semantics.valueNow)}`,
        ),
      );
      slider.onChangeEvent((event) => window.__sliders.overlap.push(`change:${event.value}`));
      slider.onPointerEvent((event) => window.__sliders.overlap.push(`pointer:${event.phase}`));
      window.__sliders.nativeTrace = [];
      const native = [...document.querySelectorAll("input")].filter(
        (input) => input.type === "range",
      )[0];
      for (const type of ["pointerdown", "mousedown"]) {
        native.addEventListener(type, (event) =>
          window.__sliders.nativeTrace.push({
            type,
            defaultPrevented: event.defaultPrevented,
            value: native.value,
          }),
        );
      }
    });
    await page.mouse.move(89, 29);
    await page.mouse.down();
    await page.mouse.move(320, 170);
    const dragSnapshot = await page.evaluate(() => ({
      value: [...document.querySelectorAll("input")].filter((input) => input.type === "range")[0]
        .value,
      active:
        document.activeElement ===
        [...document.querySelectorAll("input")].filter((input) => input.type === "range")[0],
      nativeTrace: window.__sliders.nativeTrace,
    }));
    await page.keyboard.press("ArrowRight");
    await page.mouse.up();
    assert.deepEqual(
      (await page.evaluate(() => window.__sliders.overlap)).filter(
        (entry) => !entry.startsWith("pointer:"),
      ),
      ["input:100:100", "change:100"],
      JSON.stringify(dragSnapshot),
    );
    await page.evaluate(() => {
      const slider = window.__sliders.sliders[0];
      slider.value(50).flush();
      slider.focus();
      window.__sliders.overlap = [];
    });
    await page.keyboard.down("ArrowRight");
    await page.keyboard.down("ArrowRight");
    await page.keyboard.up("ArrowRight");
    assert.deepEqual(await page.evaluate(() => window.__sliders.overlap), [
      "input:51:51",
      "change:51",
      "input:52:52",
      "change:52",
    ]);
    await page.evaluate(async () => {
      window.__sliders.dispose();
      const { mountSliderFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      window.__sliders = mountSliderFixture();
      const slider = window.__sliders.sliders[2];
      slider.value(50).flush();
      window.__sliders.authored = [];
      slider.onInputEvent((event) => {
        window.__sliders.authored.push(
          `input:${event.value}:${String(slider.state.semantics.valueNow)}`,
        );
        slider.value(75).flush();
        return { type: "prevent-default" };
      });
      slider.onChangeEvent((event) => window.__sliders.authored.push(`change:${event.value}`));
      slider.focus();
    });
    await page.keyboard.press("ArrowRight");
    assert.deepEqual(await page.evaluate(() => window.__sliders.authored), [
      "input:51:51",
      "change:75",
    ]);
    assert.deepEqual(
      await page.evaluate(() => {
        const input = [...document.querySelectorAll("input")].filter(
          (input) => input.type === "range",
        )[2];
        const slider = window.__sliders.sliders[2];
        return [input.value, slider.state.control.value, input.getAttribute("aria-valuenow")];
      }),
      ["75", "75", "75"],
    );
    await page.evaluate(async () => {
      window.__sliders.dispose();
      const { mountSliderFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      window.__sliders = mountSliderFixture();
      const slider = window.__sliders.sliders[0];
      slider.value(50).flush();
      window.__sliders.canceled = [];
      slider.onPointerEvent((event) => {
        window.__sliders.canceled.push(`pointer:${event.phase}`);
        return event.phase === "down" ? { type: "prevent-default" } : undefined;
      });
      slider.onInput((value) => window.__sliders.canceled.push(`input:${String(value)}`));
      slider.onChangeEvent((event) => window.__sliders.canceled.push(`change:${event.value}`));
    });
    await page.mouse.click(140, 29);
    assert.equal(await page.evaluate(() => window.__sliders.sliders[0].state.control.value), "50");
    assert.equal(
      (await page.evaluate(() => window.__sliders.canceled)).some((event) =>
        event.startsWith("input:"),
      ),
      false,
    );
    await page.evaluate(async () => {
      window.__sliders.dispose();
      const { mountSliderFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      window.__sliders = mountSliderFixture();
      const slider = window.__sliders.sliders[0];
      slider.value(50).flush();
      window.__sliders.stopped = [];
      slider.onPointerEvent((event) => {
        window.__sliders.stopped.push(`pointer:${event.phase}`);
        return event.phase === "down" ? { type: "stop-propagation" } : undefined;
      });
      slider.onInput((value) => window.__sliders.stopped.push(`input:${String(value)}`));
      slider.onChangeEvent((event) => window.__sliders.stopped.push(`change:${event.value}`));
    });
    await page.mouse.click(140, 29);
    assert.equal(await page.evaluate(() => window.__sliders.sliders[0].state.control.value), "95");
    assert.deepEqual(
      (await page.evaluate(() => window.__sliders.stopped)).filter(
        (event) => event.startsWith("input:") || event.startsWith("change:"),
      ),
      ["input:95", "change:95"],
    );
    await page.evaluate(async () => {
      window.__sliders.dispose();
      const { mountSliderFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      window.__sliders = mountSliderFixture();
      const { root, sliders } = window.__sliders;
      const slider = sliders[0];
      slider.value(50).flush();
      window.__sliders.lifecycle = [];
      let detach = true;
      slider.onInput((value) => {
        window.__sliders.lifecycle.push(`input:${String(value)}`);
        if (!detach) return;
        detach = false;
        root.remove(slider);
        root.append(slider);
        root.flush();
      });
      slider.onChangeEvent((event) => window.__sliders.lifecycle.push(`change:${event.value}`));
    });
    await page.mouse.click(140, 29);
    await page.waitForTimeout(20);
    assert.deepEqual(await page.evaluate(() => window.__sliders.lifecycle), ["input:95"]);
    await page.evaluate(() => window.__sliders.sliders[0].focus());
    await page.keyboard.press("ArrowRight");
    assert.deepEqual(await page.evaluate(() => window.__sliders.lifecycle), [
      "input:95",
      "input:96",
      "change:96",
    ]);
    await page.evaluate(() => {
      window.__sliders.sliders[0].control({ min: 50, max: 50, value: "50" }).flush();
      window.__sliders.lifecycle = [];
    });
    const reinsertedThumb = await page.evaluate(() => {
      const slider = window.__sliders.sliders[0];
      const bounds = slider.rect();
      const native = document.querySelector("#slider-fixture-0");
      if (!(native instanceof HTMLInputElement)) throw new Error("reinserted Slider peer missing");
      return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
    });
    await page.mouse.move(reinsertedThumb.x, reinsertedThumb.y);
    await page.mouse.down();
    await page.mouse.move(reinsertedThumb.x, 170);
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => window.__sliders.lifecycle), []);
    assert.equal(
      await page.evaluate(() => document.querySelector("#slider-fixture-0").matches(":active")),
      false,
    );
    await page.evaluate(async () => {
      const { mountDomSliderCorrelationFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      window.__sliderCorrelation = mountDomSliderCorrelationFixture();
    });
    const correlationThumb = await page.evaluate(() => {
      const bounds = window.__sliderCorrelation.input.getBoundingClientRect();
      return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
    });
    await page.mouse.move(correlationThumb.x, correlationThumb.y);
    await page.mouse.down();
    await page.mouse.move(correlationThumb.x, 180);
    await page.mouse.up();
    await page.waitForFunction(
      () => {
        const pending = window.__sliderCorrelation.pending();
        return pending.operations === 0 && pending.pointers === 0;
      },
      null,
      { timeout: 1_000 },
    );
    const correlationTrace = await page.evaluate(() => window.__sliderCorrelation.trace);
    assert.deepEqual(
      await page.evaluate(() => window.__sliderCorrelation.pending()),
      { operations: 0, pointers: 0 },
      JSON.stringify(correlationTrace),
    );
    assert.equal(
      correlationTrace.some((entry) => entry.type === "native-pointerup" && entry.target),
      true,
      JSON.stringify(correlationTrace),
    );
    await page.evaluate(() => {
      window.__sliderCorrelation.dispose();
      delete window.__sliderCorrelation;
    });
    const rapidCorrelation = await page.evaluate(async () => {
      const { mountDomSliderCorrelationFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      const fixture = mountDomSliderCorrelationFixture();
      try {
        return await fixture.rapidFailedPointer();
      } finally {
        fixture.dispose();
      }
    });
    const rapidDowns = rapidCorrelation.trace.filter(
      (entry) => entry.type === "slider-native-pointer" && entry.phase === "down",
    );
    const rapidInputs = rapidCorrelation.trace.filter(
      (entry) => entry.type === "slider-native-input",
    );
    assert.equal(rapidDowns.length, 2);
    assert.equal(rapidInputs.length, 2);
    assert.equal(rapidInputs[0].operation, rapidDowns[0].operation);
    assert.equal(rapidInputs[1].operation, rapidDowns[1].operation);
    assert.notEqual(rapidInputs[1].operation, rapidInputs[0].operation);
    assert.deepEqual(rapidCorrelation.pending, { operations: 0, pointers: 0 });
    const touchBounds = await page.evaluate(async () => {
      window.__sliders.dispose();
      const { mountSliderFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
      window.__sliders = mountSliderFixture();
      const slider = window.__sliders.sliders[0];
      slider.value(50).flush();
      window.__sliders.touch = [];
      slider.onInput((value) => window.__sliders.touch.push(`input:${String(value)}`));
      slider.onChangeEvent((event) => window.__sliders.touch.push(`change:${event.value}`));
      const input = document.querySelector("#slider-fixture-0");
      input.addEventListener("input", (event) =>
        window.__sliders.touch.push(`trusted:${String(event.isTrusted)}`),
      );
      const bounds = input.getBoundingClientRect();
      return { left: bounds.left, right: bounds.right, y: bounds.top + bounds.height / 2 };
    });
    const touchCdp = await page.context().newCDPSession(page);
    await touchCdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: touchBounds.left + 65, y: touchBounds.y }],
    });
    await touchCdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: touchBounds.right - 5, y: touchBounds.y }],
    });
    await touchCdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await page.waitForTimeout(20);
    const touchCanceled = await page.evaluate(() => {
      const touch = window.__sliders?.touch;
      if (!touch) throw new Error("Touch Slider trace not initialized");
      return {
        events: [...touch],
        native: [...document.querySelectorAll("input")].find(
          (input) => input.id === "slider-fixture-0",
        ).value,
        gui: window.__sliders.sliders[0].state.control.value,
        aria: document.querySelector("#slider-fixture-0").getAttribute("aria-valuenow"),
      };
    });
    assert.equal(
      touchCanceled.events.some((event) => event.startsWith("input:")),
      true,
    );
    assert.equal(touchCanceled.events.includes("trusted:true"), true);
    assert.equal(
      touchCanceled.events.some((event) => event.startsWith("change:")),
      false,
    );
    assert.equal(touchCanceled.native, touchCanceled.gui);
    assert.equal(touchCanceled.aria, touchCanceled.gui);
    await page.evaluate(() => {
      window.__sliders.touch = [];
      window.__sliders.sliders[0].focus();
    });
    await page.keyboard.press("ArrowLeft");
    assert.equal(
      (await page.evaluate(() => window.__sliders.touch)).some((event) =>
        event.startsWith("change:"),
      ),
      true,
    );
    await page.evaluate(() => {
      window.__sliders.dispose();
      delete window.__sliders;
    });
    await page.goto(`${base}/scripts/e2e/fixtures/slider-error-cleanup.html`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(() => window.__sliderFailure !== undefined);
    await page.mouse.click(140, 29);
    await page.waitForTimeout(20);
    const failedState = await page.evaluate(() => window.__sliderFailure.state());
    assert.equal(failedState.native, "50");
    assert.equal(failedState.gui, "50");
    assert.equal(failedState.aria, "50");
    assert.deepEqual(failedState.errors, ["injected Slider runtime projection failure"]);
    assert.deepEqual(
      failedState.events.filter(
        (event) => event.startsWith("input:") || event.startsWith("change:"),
      ),
      [],
    );
    await page.mouse.click(140, 29);
    const recovered = await page.evaluate(() => window.__sliderFailure.state());
    assert.notEqual(recovered.native, "50", JSON.stringify({ failedState, recovered }));
    assert.equal(recovered.gui, recovered.native);
    assert.equal(recovered.aria, recovered.native);
    assert.deepEqual(recovered.errors, ["injected Slider runtime projection failure"]);
    assert.deepEqual(
      recovered.events.filter((event) => event.startsWith("input:") || event.startsWith("change:")),
      [`input:${recovered.native}`, `change:${recovered.native}`],
    );
    await page.evaluate(() => {
      window.__sliderFailure.installKeyThrow();
    });
    await page.keyboard.press("ArrowRight");
    const afterKeyThrow = await page.evaluate(() => window.__sliderFailure.state());
    assert.deepEqual(afterKeyThrow.errors, [
      "injected Slider runtime projection failure",
      "injected Slider key callback failure",
    ]);
    await page.keyboard.press("ArrowRight");
    const afterKeyRecovery = await page.evaluate(() => window.__sliderFailure.state());
    assert.notEqual(afterKeyRecovery.native, afterKeyThrow.native);
    assert.equal(afterKeyRecovery.native, afterKeyRecovery.gui);
    assert.equal(afterKeyRecovery.native, afterKeyRecovery.aria);
    assert.deepEqual(errors, []);
    console.log("PASS migrated DOM Slider key/default suite");
    await browser.close();
    process.exit(0);
  }
  if (suite === "canvas-pointer-cleanup") {
    await page.goto(`${base}/scripts/e2e/fixtures/canvas-pointer-cleanup.html`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(() => window.__canvasPointerCleanupReady === true);
    try {
      await page.mouse.move(85, 29);
      await page.mouse.down();
      await page.mouse.up();
      await page.waitForTimeout(0);
      assert.deepEqual(
        await page.evaluate(() =>
          window.__canvasSliders.pointerEvents.filter((phase) => phase !== "move"),
        ),
        ["down", "up"],
      );
      assert.equal(await page.evaluate(() => window.__canvasSliders.hasPointerCapture()), false);

      await page.evaluate(() => {
        window.__canvasSliders.clearPointerEvents();
        window.__canvasSliders.throwOnNextUp();
      });
      const errorStart = errors.length;
      await page.mouse.move(85, 29);
      await page.mouse.down();
      await page.mouse.up();
      await page.waitForTimeout(50);
      assert.ok(errors.length > errorStart, "throwing pointer callback did not reach pageerror");
      const [expected] = errors.splice(errorStart);
      assert.match(expected, /injected canvas terminal pointer failure/);
      assert.deepEqual(
        await page.evaluate(() =>
          window.__canvasSliders.pointerEvents.filter((phase) => phase !== "move"),
        ),
        ["down", "up"],
      );
      assert.equal(await page.evaluate(() => window.__canvasSliders.hasPointerCapture()), false);
      await page.evaluate(() => {
        window.__canvasSliders.clearPointerEvents();
      });
      const beforeFresh = await page.evaluate(() => {
        const hit = document.elementFromPoint(85, 29);
        return {
          hit: hit?.tagName ?? null,
          hitId: hit?.id ?? null,
          hitText: hit?.textContent.slice(0, 80) ?? null,
          canvases: [...document.querySelectorAll("canvas")].map((canvas) => ({
            rect: (() => {
              const { x, y, width, height } = canvas.getBoundingClientRect();
              return { x, y, width, height };
            })(),
            connected: canvas.isConnected,
            visibility: getComputedStyle(canvas).visibility,
            display: getComputedStyle(canvas).display,
            pointerEvents: getComputedStyle(canvas).pointerEvents,
          })),
          active: document.activeElement?.tagName ?? null,
        };
      });
      console.log("CANVAS_POINTER_BEFORE_FRESH", JSON.stringify(beforeFresh));
      await page.mouse.move(85, 29);
      await page.mouse.down();
      await page.mouse.move(110, 29, { steps: 3 });
      await page.mouse.up();
      assert.deepEqual(
        await page.evaluate(() =>
          window.__canvasSliders.pointerEvents.filter((phase) => phase !== "move"),
        ),
        ["down", "up"],
      );
      const recovered = await page.evaluate(() => ({
        value: window.__canvasSliders.firstValue(),
        events: [...window.__canvasSliders.sliderEvents],
        captured: window.__canvasSliders.hasPointerCapture(),
      }));
      assert.notEqual(recovered.value, "0", JSON.stringify(recovered));
      assert.ok(recovered.events.some((event) => event.startsWith("input:")));
      assert.ok(recovered.events.some((event) => event.startsWith("change:")));
      assert.equal(recovered.captured, false);
      console.log("CANVAS_POINTER_RECOVERY", JSON.stringify(recovered));
      console.log("PASS canvas terminal pointer cleanup suite");
    } finally {
      await page.evaluate(() => {
        window.__canvasSliders.dispose();
        window.__canvasKeyboardOwner.dispose();
        delete window.__canvasSliders;
        delete window.__canvasKeyboardOwner;
      });
    }
    assert.deepEqual(errors, []);
    await browser.close();
    process.exit(0);
  }
  await runNativeCheckOverlapSuite(page);
  console.log("PASS retained check-control overlap suite");
  await runMigratedDomCheckSuite(page);
  console.log("PASS migrated DOM check-control transaction suite");
  await runShadowCheckScopeSuite(page);
  console.log("PASS cross-shadow check scope and Tab suite");
  await runCheckboxFormSuite(page);
  console.log("PASS Checkbox Enter native form default suite");
  if (suite === "checks") {
    await runDomCheckFailureSuite(page, errors);
    console.log("PASS DOM check projection rollback failure suite");
    assert.deepEqual(errors, []);
    await browser.close();
    process.exit(0);
  }
  await createCanvasFixtureOwner(page);
  for (const presentation of ["software", "auto", "context-fails", "surface-fails"]) {
    await page.evaluate(async (mode) => {
      window.__canvasCalc = await window.__canvasFixtureHost.mountCanvasCalculator(mode);
    }, presentation);
    try {
      await page.keyboard.press("7");
      await page.keyboard.press("+");
      await page.keyboard.press("2");
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "9");
      const clear = await page.evaluate(() => window.__canvasCalc.button("C"));
      await page.mouse.click(clear.x, clear.y);
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "0");

      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => window.__canvasCalc.focusedButton()), "±");
      await page.keyboard.press("Shift+Tab");
      assert.equal(await page.evaluate(() => window.__canvasCalc.focusedButton()), "C");

      const seven = await page.evaluate(() => window.__canvasCalc.button("7"));
      await page.evaluate(() => {
        window.__canvasCalc.focusOutside();
        window.__canvasCalc.setButtonPointerResponse("7", "down");
      });
      await page.mouse.click(seven.x, seven.y);
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "7");
      assert.equal(await page.evaluate(() => window.__canvasCalc.canvasFocused()), false);
      await page.mouse.click(clear.x, clear.y);
      await page.evaluate(() => {
        window.__canvasCalc.focusOutside();
        window.__canvasCalc.setButtonPointerResponse("7", "stop-down");
      });
      await page.mouse.click(seven.x, seven.y);
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "7");
      assert.equal(await page.evaluate(() => window.__canvasCalc.canvasFocused()), true);
      await page.mouse.click(clear.x, clear.y);
      await page.keyboard.press("5");
      const postPointerKey = await page.evaluate(() => ({
        display: window.__canvasCalc.display(),
        focusedButton: window.__canvasCalc.focusedButton(),
        canvasFocused: window.__canvasCalc.canvasFocused(),
        frameActive: window.__canvasCalc.frameActive(),
        keys: window.__canvasCalc.keys().slice(-4),
      }));
      assert.equal(postPointerKey.display, "5", JSON.stringify(postPointerKey));
      assert.equal(postPointerKey.focusedButton, "C", JSON.stringify(postPointerKey));
      assert.equal(postPointerKey.canvasFocused, true, JSON.stringify(postPointerKey));
      assert.equal(postPointerKey.frameActive, true, JSON.stringify(postPointerKey));
      assert.deepEqual(
        postPointerKey.keys.filter((event) => event.key === "5"),
        [
          {
            kind: "down",
            key: "5",
            code: "Digit5",
            location: 0,
            repeat: false,
            composing: false,
          },
          {
            kind: "up",
            key: "5",
            code: "Digit5",
            location: 0,
            repeat: false,
            composing: false,
          },
        ],
        JSON.stringify(postPointerKey),
      );
      console.log("CANVAS_KEY_ROUTE", presentation, JSON.stringify(postPointerKey));
      await page.evaluate(() => {
        window.__canvasCalc.focusOutside();
        window.__canvasCalc.blockNativeFocus(true);
        window.__canvasCalc.focusButton("C");
      });
      assert.equal(await page.evaluate(() => window.__canvasCalc.canvasFocused()), false);
      assert.equal(await page.evaluate(() => window.__canvasCalc.focusedButton()), null);
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "5");
      await page.keyboard.press("Space");
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "5");
      assert.equal(await page.evaluate(() => window.__canvasCalc.focusedButton()), null);
      await page.evaluate(() => {
        window.__canvasCalc.blockNativeFocus(false);
        window.__canvasCalc.setButtonPointerResponse("7", null);
      });
      await page.mouse.click(clear.x, clear.y);
      await page.keyboard.press("5");
      await page.keyboard.down("Space");
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "5");
      await page.keyboard.up("Space");
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "0");
      await page.evaluate(() => {
        window.__canvasCalc.detachCanvas();
        window.__canvasCalc.activateButton("7");
      });
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "0");
      await page.evaluate(() => {
        window.__canvasCalc.attachCanvas();
        window.__canvasCalc.activateButton("7");
      });
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "7");
      await page.evaluate(() => {
        window.__canvasCalc.activateButton("C");
        window.__canvasCalc.setCanvasDisplay("none");
        window.__canvasCalc.activateButton("7");
      });
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "0");
      await page.evaluate(() => {
        window.__canvasCalc.setCanvasDisplay("block");
        window.__canvasCalc.activateButton("7");
      });
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "7");
      await page.evaluate(() => {
        window.__canvasCalc.activateButton("C");
        window.__canvasCalc.focus();
      });
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "0");
      await page.evaluate(() => {
        window.__canvasCalc.resize();
      });
      await page.waitForFunction(
        () => window.__canvasCalc.geometry().width === Math.round(360 * devicePixelRatio),
      );
      await page.keyboard.press("3");
      assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "3");
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      if (presentation === "auto") {
        await page.evaluate(() => window.__canvasCalc.recoverContext());
        await page.keyboard.press("4");
        assert.equal(await page.evaluate(() => window.__canvasCalc.display()), "34");
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      }
      const presentationState = await page.evaluate(() => window.__canvasCalc.presentationState());
      assert.equal(presentationState.connected, true);
      const stripes = await page.evaluate(() => window.__canvasCalc.titlebarStripes());
      assert.notDeepEqual(stripes[0], stripes[1], "Canvas titlebar lost its stripe gradient");
      if (presentation !== "auto")
        assert.equal(await page.evaluate(() => window.__canvasCalc.copyDifferences()), 0);
      if (presentation.endsWith("-fails")) assert.ok(presentationState.attempts >= 2);
      if (presentation === "surface-fails") assert.ok(presentationState.releasedContexts >= 2);
      await page.screenshot({ path: `/tmp/yore-canvas-host-${presentation}.png` });
    } finally {
      await page.evaluate(() => {
        const result = window.__canvasCalc.dispose();
        if (
          !result.disposed ||
          result.mountedRoots ||
          result.tabIndex !== null ||
          result.touchAction
        )
          throw new Error("Canvas host did not release its roots and native state");
        delete window.__canvasCalc;
      });
    }
  }
  await page.evaluate(async () => {
    window.__canvasPair = [
      await window.__canvasFixtureHost.mountCanvasCalculator("software", 30),
      await window.__canvasFixtureHost.mountCanvasCalculator("software", 400),
    ];
    window.__canvasPair[0].focus();
  });
  try {
    const firstClear = await page.evaluate(() => window.__canvasPair[0].button("C"));
    await page.mouse.click(firstClear.x, firstClear.y);
    await page.keyboard.press("1");
    await page.evaluate(() => {
      window.__canvasPair[1].focus();
    });
    await page.keyboard.press("2");
    assert.deepEqual(await page.evaluate(() => window.__canvasPair.map((host) => host.display())), [
      "1",
      "2",
    ]);
    await page.evaluate(() => {
      window.__canvasPair[0].focus();
    });
    await page.keyboard.down("Space");
    await page.evaluate(() => {
      window.__canvasPair[1].focus();
      window.__canvasPair[0].focus();
    });
    await page.keyboard.up("Space");
    assert.equal(await page.evaluate(() => window.__canvasPair[0].display()), "1");
    await page.evaluate(() => {
      window.__canvasPair[1].focus();
    });
    await page.evaluate(() => window.__canvasPair[0].dispose());
    await page.keyboard.press("3");
    assert.equal(await page.evaluate(() => window.__canvasPair[1].display()), "23");
  } finally {
    await page.evaluate(() => {
      for (const host of window.__canvasPair) host.dispose();
      delete window.__canvasPair;
    });
  }
  await disposeCanvasFixtureOwner(page);
  await page.evaluate(async () => {
    const { compositeGlyphFixture, compositeGlyphGeometry } =
      await import("/sdk/gui/internal/fixtures/icon.ts");
    const { createFixtureDomEnvironment: createDomUiEnvironment } =
      await import("/scripts/e2e/fixtures/dom-owner.ts");
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:20px;top:20px;width:48px;height:48px";
    document.body.append(host);
    const environment = createDomUiEnvironment(host);
    const glyph = compositeGlyphFixture();
    environment.mount(glyph);
    try {
      const parent = host.querySelector(".yore-glyph");
      const bounds = parent.getBoundingClientRect();
      const children = [...parent.children];
      if (children.length !== 3) throw new Error("Composite glyph lost an icon layer");
      for (const [index, expected] of compositeGlyphGeometry.entries()) {
        const rect = children[index].getBoundingClientRect();
        const actual = {
          left: rect.left - bounds.left,
          top: rect.top - bounds.top,
          width: rect.width,
          height: rect.height,
        };
        for (const key of ["left", "top", "width", "height"])
          if (Math.abs(actual[key] - expected[key]) > 1 / 32)
            throw new Error(`Glyph ${expected.role} ${key}: ${String(actual[key])}`);
      }
      glyph.metrics({ box: 40, icon: 32, inside: 0, overlay: 8, overlayOffset: 1 });
      glyph.flush();
      const updated = parent.getBoundingClientRect();
      const overlay = parent.querySelector(".yore-glyph-overlay").getBoundingClientRect();
      const inside = parent.querySelector(".yore-glyph-inside").getBoundingClientRect();
      if (
        updated.width !== 40 ||
        inside.width !== 0 ||
        overlay.left - updated.left !== 31 ||
        overlay.width !== 8
      )
        throw new Error("Composite glyph metric update diverged");
    } finally {
      environment.dispose();
      host.remove();
    }
  });
  await createCanvasFixtureOwner(page);
  await page.evaluate(async () => {
    window.__canvasSync = await window.__canvasFixtureHost.mountCanvasSyncingGlyph();
  });
  try {
    await page.waitForFunction(() => window.__canvasSync.frames() >= 2);
    const initial = await page.evaluate(() => ({
      pixels: window.__canvasSync.pixels(),
      frames: window.__canvasSync.frames(),
    }));
    await page.waitForFunction(
      (frames) => window.__canvasSync.frames() >= frames + 5,
      initial.frames,
    );
    const animated = await page.evaluate(() => window.__canvasSync.pixels());
    assert.notDeepEqual(animated, initial.pixels, "Syncing glyph animates without external input");
    await page.evaluate(() => {
      window.__canvasSync.syncing(false);
    });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    const stopped = await page.evaluate(() => window.__canvasSync.frames());
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => window.__canvasSync.frames()),
      stopped,
      "Animation frames stop after syncing ends",
    );
  } finally {
    await page.evaluate(() => {
      window.__canvasSync.dispose();
      delete window.__canvasSync;
    });
  }
  await disposeCanvasFixtureOwner(page);
  assert.equal(
    (
      await page.evaluate(async () => {
        const { runTransformedScrollContract } =
          await import("/scripts/e2e/fixtures/scroll-view.mjs");
        return runTransformedScrollContract();
      })
    ).length,
    4,
  );
  await page.emulateMedia({ colorScheme: "light" });
  for (const backend of ["dom", "canvas"]) {
    if (backend === "canvas") await createCanvasFixtureOwner(page);
    await page.evaluate(async (backend) => {
      if (backend === "canvas") {
        window.__checkboxes = await window.__canvasFixtureHost.mountCanvasCheckboxFixture();
      } else {
        const { mountCheckboxFixture } = await import("/scripts/e2e/fixtures/checkbox.mjs");
        window.__checkboxes = await mountCheckboxFixture();
      }
    }, backend);
    try {
      const geometry = await page.evaluate(() => window.__checkboxes.geometry());
      for (const [index, expected] of [
        { left: 0, top: 0, width: 14, height: 14 },
        { left: 0, top: 20, width: 54, height: 18 },
      ].entries())
        for (const key of Object.keys(expected))
          assert.ok(
            Math.abs(geometry[index][key] - expected[key]) <= 1,
            `Checkbox ${String(index)} ${key}: ${String(geometry[index][key])}`,
          );
      await page.screenshot({
        path: `/private/tmp/yore-checkbox-${backend}-initial.png`,
        clip: { x: 20, y: 20, width: 120, height: 48 },
      });
      await page.mouse.click(55, 45);
      assert.deepEqual(await page.evaluate(() => window.__checkboxes.states()), [
        { checked: false, semantic: false },
        { checked: true, semantic: true },
      ]);
      await page.mouse.click(25, 25);
      assert.equal(await page.evaluate(() => window.__checkboxes.bare.isChecked()), true);
      await page.keyboard.down("Space");
      assert.equal(await page.evaluate(() => window.__checkboxes.bare.isChecked()), true);
      await page.keyboard.up("Space");
      assert.equal(await page.evaluate(() => window.__checkboxes.bare.isChecked()), false);
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => window.__checkboxes.bare.isChecked()), false);
      await page.evaluate(() => {
        window.__checkboxes.cancel(true);
      });
      await page.mouse.click(25, 25);
      assert.equal(await page.evaluate(() => window.__checkboxes.bare.isChecked()), false);
      await page.evaluate(() => {
        window.__checkboxes.bare.enabled(false).flush();
      });
      await page.mouse.click(25, 25);
      assert.equal(await page.evaluate(() => window.__checkboxes.bare.isChecked()), false);
      await page.evaluate(() => {
        window.__checkboxes.bare.enabled(true).checked(true).flush();
        window.__checkboxes.bare.blur();
      });
      await page.waitForTimeout(100);
      await page.screenshot({
        path: `/private/tmp/yore-checkbox-${backend}-checked.png`,
        clip: { x: 20, y: 20, width: 120, height: 48 },
      });
      await page.evaluate(() => {
        window.__checkboxes.cancel(false);
        window.__checkboxes.bare.checked(false).flush();
        window.__checkboxes.bare.onChangeEvent(() => {
          window.__checkboxes.captured =
            window.__checkboxes.bare.isChecked() &&
            window.__checkboxes.bare.state.semantics.checked === true;
          return { type: "stop-propagation" };
        }, "capture");
      });
      await page.mouse.click(25, 25);
      assert.equal(await page.evaluate(() => window.__checkboxes.captured), true);
    } finally {
      await page.evaluate(() => {
        window.__checkboxes.dispose();
        delete window.__checkboxes;
      });
      if (backend === "canvas") await disposeCanvasFixtureOwner(page);
    }
  }
  for (const backend of ["dom", "canvas"]) {
    if (backend === "canvas") await createCanvasFixtureOwner(page);
    await page.evaluate(async (backend) => {
      if (backend === "canvas") {
        window.__radios = await window.__canvasFixtureHost.mountCanvasRadioFixture();
      } else {
        const { mountRadioFixture } = await import("/scripts/e2e/fixtures/radio.mjs");
        window.__radios = mountRadioFixture();
      }
    }, backend);
    try {
      await page.mouse.click(25, 45);
      assert.deepEqual(
        await page.evaluate(() => window.__radios.states()),
        [false, true, false, true].map((checked) => ({ checked, semantic: checked })),
      );
      assert.deepEqual(await page.evaluate(() => window.__radios.changes), [
        { index: 1, checked: true },
      ]);
      await page.evaluate(() => {
        window.__radios.radios[2].checked(true).flush();
      });
      assert.deepEqual(
        await page.evaluate(() => window.__radios.states()),
        [false, false, true, true].map((checked) => ({ checked, semantic: checked })),
      );
      assert.deepEqual(await page.evaluate(() => window.__radios.changes), [
        { index: 1, checked: true },
      ]);
      await page.evaluate(() => {
        window.__radios.radios[1].enabled(false);
        window.__radios.radios[0].checked(true).focus();
      });
      await page.keyboard.press("ArrowRight");
      const radioNavigation = await page.evaluate(() => ({
        focus: window.__radios.focus(),
        keyTrace: window.__radios.keyTrace,
        states: window.__radios.states(),
        active: document.activeElement?.id,
        native: [0, 1, 2, 3].map((index) => {
          const element = document.getElementById(`radio-fixture-${String(index)}`);
          return element instanceof HTMLInputElement
            ? { checked: element.checked, disabled: element.disabled, name: element.name }
            : null;
        }),
      }));
      assert.equal(radioNavigation.focus, 2, `${backend}: ${JSON.stringify(radioNavigation)}`);
      assert.deepEqual(
        await page.evaluate(() => window.__radios.states()),
        [false, false, true, true].map((checked) => ({ checked, semantic: checked })),
      );
      await page.keyboard.press("ArrowRight");
      assert.equal(await page.evaluate(() => window.__radios.focus()), 0);
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => window.__radios.focus()), 3);
      await page.evaluate(() =>
        window.__radios.radios[2].onClick(() => ({ type: "prevent-default" })),
      );
      await page.mouse.click(25, 65);
      assert.deepEqual(
        await page.evaluate(() => window.__radios.states()),
        [true, false, false, true].map((checked) => ({ checked, semantic: checked })),
      );
      await page.evaluate(() => window.__radios.radios[2].blur());
      await page.waitForTimeout(100);
      await page.screenshot({
        path: `/private/tmp/yore-radio-${backend}.png`,
        clip: { x: 20, y: 20, width: 80, height: 80 },
      });
    } finally {
      await page.evaluate(() => {
        window.__radios.dispose();
        delete window.__radios;
      });
      if (backend === "canvas") await disposeCanvasFixtureOwner(page);
    }
  }
  for (const backend of ["dom", "canvas"]) {
    if (backend === "canvas") await createCanvasFixtureOwner(page);
    await page.evaluate(async (backend) => {
      if (backend === "canvas") {
        window.__initialRadios = await window.__canvasFixtureHost.mountCanvasRadioFixture(true);
      } else {
        const { mountRadioFixture } = await import("/scripts/e2e/fixtures/radio.mjs");
        window.__initialRadios = mountRadioFixture(true);
      }
    }, backend);
    try {
      assert.deepEqual(
        await page.evaluate(() => window.__initialRadios.states()),
        [false, true, false, true].map((checked) => ({ checked, semantic: checked })),
      );
      assert.deepEqual(await page.evaluate(() => window.__initialRadios.changes), []);
    } finally {
      await page.evaluate(() => {
        window.__initialRadios.dispose();
        delete window.__initialRadios;
      });
      if (backend === "canvas") await disposeCanvasFixtureOwner(page);
    }
  }
  assert.equal(
    await page.evaluate(async () => {
      const { runKeyboardOwnershipContract } =
        await import("/scripts/e2e/fixtures/dom-ui-environment.mjs");
      return runKeyboardOwnershipContract();
    }),
    3,
  );
  assert.equal(
    await page.evaluate(async () => {
      const { runSliderStateContract } = await import("/scripts/e2e/fixtures/slider.mjs");
      return runSliderStateContract();
    }),
    13,
  );
  for (const backend of ["dom", "canvas"]) {
    if (backend === "canvas") await createCanvasFixtureOwner(page);
    await page.evaluate(async (backend) => {
      if (backend === "canvas") {
        window.__sliders = await window.__canvasFixtureHost.mountCanvasSliderFixture();
      } else {
        const { mountSliderFixture } = await import("/scripts/e2e/fixtures/slider.mjs");
        window.__sliders = mountSliderFixture();
      }
    }, backend);
    try {
      const geometry = await page.evaluate(() =>
        window.__sliders.sliders.map((slider) => {
          const { left, top, width, height } = slider.rect();
          const root = window.__sliders.root.rect();
          return { left: left - root.left, top: top - root.top, width, height };
        }),
      );
      assert.deepEqual(
        geometry,
        [0, 26, 52, 78].map((top) => ({ left: 4, top, width: 129, height: 18 })),
      );
      await page.screenshot({
        path: `/private/tmp/yore-slider-${backend}.png`,
        clip: { x: 20, y: 20, width: 160, height: 104 },
      });
      await page.evaluate(() => {
        const slider = window.__sliders.sliders[0];
        window.__sliders.dragEvents = [];
        slider.onInput((value) => window.__sliders.dragEvents.push(`input:${String(value)}`));
        slider.onChangeEvent((event) => {
          window.__sliders.dragEvents.push(`change:${event.value}`);
        });
      });
      await page.mouse.move(89, 29);
      await page.mouse.down();
      assert.equal(
        await page.evaluate(() => window.__sliders.sliders[0].state.control.value),
        "51",
      );
      assert.deepEqual(await page.evaluate(() => window.__sliders.dragEvents), ["input:51"]);
      await page.mouse.move(320, 170);
      await page.mouse.up();
      assert.deepEqual(
        await page.evaluate(() => window.__sliders.dragEvents),
        ["input:51", "input:100", "change:100"],
        `${backend} slider drag sequence`,
      );
      await page.mouse.click(140, 107);
      assert.equal(
        await page.evaluate(() => window.__sliders.sliders[3].state.control.value),
        "50",
      );
      await page.evaluate(() => {
        window.__sliders.sliders[0].value(50).flush();
        window.__sliders.dragEvents = [];
      });
      await page.mouse.move(85, 29);
      await page.mouse.down();
      assert.deepEqual(await page.evaluate(() => window.__sliders.dragEvents), []);
      await page.mouse.move(97, 29);
      await page.mouse.up();
      assert.deepEqual(
        await page.evaluate(() => window.__sliders.dragEvents),
        ["input:58", "change:58"],
        `${backend} thumb-grab sequence`,
      );
      await page.evaluate(() => {
        const slider = window.__sliders.sliders[1];
        window.__sliders.events = [];
        slider.onInput((value) =>
          window.__sliders.events.push(
            `input:${String(value)}:${String(slider.state.semantics.valueNow)}`,
          ),
        );
        slider.onChangeEvent((event) => {
          window.__sliders.events.push(`change:${event.value}`);
        });
        slider.focus();
      });
      for (const key of [
        "ArrowRight",
        "ArrowDown",
        "PageUp",
        "Home",
        "ArrowLeft",
        "End",
        "ArrowRight",
      ])
        await page.keyboard.press(key);
      assert.deepEqual(
        await page.evaluate(() => window.__sliders.events),
        [
          "input:51:51",
          "change:51",
          "input:50:50",
          "change:50",
          "input:60:60",
          "change:60",
          "input:0:0",
          "change:0",
          "input:100:100",
          "change:100",
        ],
        `${backend} slider keyboard sequence`,
      );
      await page.evaluate(() =>
        window.__sliders.sliders[1].onKeyEvent(() => ({ type: "prevent-default" })),
      );
      await page.keyboard.press("Home");
      assert.equal(
        await page.evaluate(() => window.__sliders.sliders[1].state.control.value),
        "100",
      );
    } finally {
      await page.evaluate(() => {
        window.__sliders.dispose();
        delete window.__sliders;
      });
      if (backend === "canvas") await disposeCanvasFixtureOwner(page);
    }
  }
  await createCanvasFixtureOwner(page);
  assert.equal(
    await page.evaluate(async () => {
      return window.__canvasFixtureHost.runCanvasFocusContract();
    }),
    true,
  );
  await disposeCanvasFixtureOwner(page);
  for (const backend of ["dom", "canvas"]) {
    if (backend === "canvas") await createCanvasFixtureOwner(page);
    await page.evaluate(async (backend) => {
      if (backend === "canvas") {
        window.__progress = await window.__canvasFixtureHost.mountCanvasProgressFixture();
      } else {
        const { mountProgressFixture } = await import("/scripts/e2e/fixtures/progress.mjs");
        window.__progress = mountProgressFixture();
      }
    }, backend);
    try {
      const geometry = await page.evaluate(() =>
        window.__progress.bars.map((bar) => {
          const rect = bar.rect(),
            root = window.__progress.root.rect();
          return { top: rect.top - root.top, width: rect.width, height: rect.height };
        }),
      );
      assert.deepEqual(
        geometry,
        [0, 14, 28, 42].map((top, index) => ({ top, width: 160, height: index === 3 ? 18 : 8 })),
      );
      await page.waitForTimeout(250);
      await page.screenshot({
        path: `/private/tmp/yore-progress-${backend}.png`,
        clip: { x: 20, y: 20, width: 160, height: 80 },
      });
      await page.evaluate(() => {
        window.__progress.bars[1].control({ max: 25 }).flush();
      });
      assert.equal(await page.evaluate(() => window.__progress.bars[1].getValue()), 25);
      if (backend === "dom")
        assert.deepEqual(
          await page.evaluate(() => {
            const bar = document.querySelector("#progress-fixture-1");
            if (!(bar instanceof HTMLProgressElement)) throw new Error("Native Progress missing");
            return [
              bar.value,
              bar.max,
              bar.getAttribute("aria-valuenow"),
              bar.getAttribute("aria-valuemax"),
            ];
          }),
          [25, 25, "25", "25"],
        );
      await page.evaluate(() => {
        window.__progress.bars[1].value(null).flush();
      });
      await page.screenshot({
        path: `/private/tmp/renderer-step4-progress-${backend}-indeterminate.png`,
        clip: { x: 20, y: 20, width: 160, height: 80 },
      });
      assert.equal(await page.evaluate(() => window.__progress.bars[1].isIndeterminate()), true);
      if (backend === "dom")
        assert.deepEqual(
          await page.evaluate(() => {
            const bar = document.querySelector("#progress-fixture-1");
            if (!(bar instanceof HTMLProgressElement)) throw new Error("Native Progress missing");
            return [
              bar.hasAttribute("value"),
              bar.position,
              bar.max,
              bar.getAttribute("aria-valuenow"),
              bar.getAttribute("aria-valuemax"),
            ];
          }),
          [false, -1, 25, null, "25"],
        );
      await page.evaluate(() => {
        window.__progress.bars[1].value(12.5).flush();
      });
      if (backend === "dom")
        assert.deepEqual(
          await page.evaluate(() => {
            const bar = document.querySelector("#progress-fixture-1");
            if (!(bar instanceof HTMLProgressElement)) throw new Error("Native Progress missing");
            return [bar.value, bar.max, bar.getAttribute("aria-valuenow")];
          }),
          [12.5, 25, "12.5"],
        );
    } finally {
      await page.evaluate(() => {
        window.__progress.dispose();
        delete window.__progress;
      });
      if (backend === "canvas") await disposeCanvasFixtureOwner(page);
    }
  }
  const pixelKit = await initCanvasKit({
    locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const radialCases = await page.evaluate(async () => {
    const { radialGradientCases } = await import("/sdk/gui/internal/fixtures/radial-gradient.ts");
    return radialGradientCases;
  });
  for (const entry of radialCases) {
    await page.evaluate(async (name) => {
      const { radialGradientCases, radialGradientFixture } =
        await import("/sdk/gui/internal/fixtures/radial-gradient.ts");
      const { createFixtureDomEnvironment: createDomUiEnvironment } =
        await import("/scripts/e2e/fixtures/dom-owner.ts");
      const host = document.createElement("div");
      host.style.cssText =
        "position:fixed;left:20px;top:20px;width:80px;height:40px;z-index:2147483647";
      document.body.append(host);
      const environment = createDomUiEnvironment(host);
      environment.mount(
        radialGradientFixture(radialGradientCases.find((entry) => entry.name === name)),
      );
      window.__radialFixture = {
        dispose() {
          environment.dispose();
          host.remove();
        },
      };
    }, entry.name);
    try {
      const bytes = await page.screenshot({
        path: `/private/tmp/yore-radial-${entry.name}.png`,
        clip: { x: 20, y: 20, width: 80, height: 40 },
      });
      const image = pixelKit.MakeImageFromEncoded(bytes);
      try {
        for (const sample of entry.samples) {
          const actual = image.readPixels(sample.x, sample.y, {
            width: 1,
            height: 1,
            colorType: pixelKit.ColorType.RGBA_8888,
            alphaType: pixelKit.AlphaType.Unpremul,
            colorSpace: pixelKit.ColorSpace.SRGB,
          });
          [...sample.color, 255].forEach((value, channel) => {
            assert.ok(
              Math.abs(actual[channel] - value) <= 1,
              `${entry.name} (${String(sample.x)},${String(sample.y)}): ${String(actual)}`,
            );
          });
        }
      } finally {
        image.delete();
      }
    } finally {
      await page.evaluate(() => {
        window.__radialFixture.dispose();
        delete window.__radialFixture;
      });
    }
  }
  const insetCases = await page.evaluate(async () => {
    const { insetShadowCases } = await import("/sdk/gui/internal/fixtures/inset-shadow.ts");
    return insetShadowCases;
  });
  for (const entry of insetCases) {
    await page.evaluate(async (name) => {
      const { insetShadowCases, insetShadowFixture } =
        await import("/sdk/gui/internal/fixtures/inset-shadow.ts");
      const { createFixtureDomEnvironment: createDomUiEnvironment } =
        await import("/scripts/e2e/fixtures/dom-owner.ts");
      const host = document.createElement("div");
      host.style.cssText =
        "position:fixed;left:20px;top:20px;width:40px;height:24px;z-index:2147483647";
      document.body.append(host);
      const environment = createDomUiEnvironment(host);
      environment.mount(insetShadowFixture(insetShadowCases.find((entry) => entry.name === name)));
      window.__insetFixture = {
        dispose() {
          environment.dispose();
          host.remove();
        },
      };
    }, entry.name);
    try {
      const bytes = await page.screenshot({
        path: `/private/tmp/yore-inset-${entry.name}.png`,
        clip: { x: 20, y: 20, width: 40, height: 24 },
      });
      const image = pixelKit.MakeImageFromEncoded(bytes);
      try {
        for (const sample of entry.samples) {
          const actual = image.readPixels(sample.x, sample.y, {
            width: 1,
            height: 1,
            colorType: pixelKit.ColorType.RGBA_8888,
            alphaType: pixelKit.AlphaType.Unpremul,
            colorSpace: pixelKit.ColorSpace.SRGB,
          });
          [...sample.color, 255].forEach((value, channel) => {
            assert.ok(
              Math.abs(actual[channel] - value) <= 1,
              `${entry.name} (${String(sample.x)},${String(sample.y)}): ${String(actual)}`,
            );
          });
        }
      } finally {
        image.delete();
      }
    } finally {
      await page.evaluate(() => {
        window.__insetFixture.dispose();
        delete window.__insetFixture;
      });
    }
  }
  const transformPoints = await page.evaluate(async () => {
    const { transformFixture, transformPoints } =
      await import("/sdk/gui/internal/fixtures/transforms.ts");
    const { createFixtureDomEnvironment: createDomUiEnvironment } =
      await import("/scripts/e2e/fixtures/dom-owner.ts");
    const host = document.createElement("div");
    host.style.cssText =
      "position:fixed;left:20px;top:20px;width:80px;height:80px;z-index:2147483647";
    document.body.append(host);
    const environment = createDomUiEnvironment(host);
    const fixture = transformFixture();
    environment.mount(fixture.root);
    let clicked = false;
    fixture.child.onClick(() => {
      clicked = true;
    });
    fixture.root.flush();
    window.__transforms = {
      ...fixture,
      reset() {
        clicked = false;
      },
      clicked: () => clicked,
      dispose() {
        environment.dispose();
        host.remove();
      },
    };
    const rect = fixture.child.measureLayout();
    if (rect.width !== 10 || rect.height !== 5)
      throw new Error("Transform changed layout measurements");
    const visual = fixture.child.rect();
    if (visual.left !== 50 || visual.top !== 30 || visual.width !== 10 || visual.height !== 20)
      throw new Error(`Unexpected transformed bounds: ${JSON.stringify(visual)}`);
    return transformPoints;
  });
  try {
    const bytes = await page.screenshot({
      path: "/private/tmp/yore-transforms-browser.png",
      clip: { x: 20, y: 20, width: 80, height: 80 },
    });
    const image = pixelKit.MakeImageFromEncoded(bytes);
    try {
      for (const point of transformPoints) {
        const pixel = image.readPixels(point.x, point.y, {
          width: 1,
          height: 1,
          colorType: pixelKit.ColorType.RGBA_8888,
          alphaType: pixelKit.AlphaType.Unpremul,
          colorSpace: pixelKit.ColorSpace.SRGB,
        });
        assert.deepEqual([...pixel], [...point.rgb, 255]);
        await page.evaluate(() => {
          window.__transforms.reset();
        });
        await page.mouse.click(point.x + 20, point.y + 20);
        assert.equal(await page.evaluate(() => window.__transforms.clicked()), point.child);
      }
    } finally {
      image.delete();
    }
    await page.evaluate(() => {
      window.__transforms.child.translate(25, 0).rotate(0).flush();
      window.__transforms.reset();
    });
    await page.mouse.click(95, 35);
    assert.equal(await page.evaluate(() => window.__transforms.clicked()), true);
    await page.evaluate(() => {
      window.__transforms.parent.overflow("hidden").flush();
      window.__transforms.reset();
    });
    await page.mouse.click(95, 35);
    assert.equal(await page.evaluate(() => window.__transforms.clicked()), false);
    await page.evaluate(() => {
      window.__transforms.parent.overflow("visible");
      window.__transforms.child.scale(0);
      window.__transforms.root.flush();
      window.__transforms.reset();
    });
    await page.mouse.click(95, 35);
    assert.equal(await page.evaluate(() => window.__transforms.clicked()), false);
  } finally {
    await page.evaluate(() => {
      window.__transforms.dispose();
      delete window.__transforms;
    });
  }
  /** @type {["light"|"dark", string, number[]][]} */
  const rasterCases = [
    ["light", "avatarImg", [255, 0, 0, 255]],
    ["light", "fileImg", [255, 0, 0, 255]],
    ["light", "img", [103, 117, 159, 255]],
    ["dark", "img", [208, 230, 255, 255]],
  ];
  for (const [scheme, kind, expected] of rasterCases) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(async (kind) => {
      const { mountRasterGlyph } = await import("/scripts/e2e/fixtures/raster-glyph.mjs");
      window.__rasterGlyph = await mountRasterGlyph(kind);
    }, kind);
    try {
      const bytes = await page.screenshot({ clip: { x: 20, y: 20, width: 8, height: 8 } });
      const image = pixelKit.MakeImageFromEncoded(bytes);
      try {
        const actual = image.readPixels(0, 2, {
          width: 1,
          height: 1,
          colorType: pixelKit.ColorType.RGBA_8888,
          alphaType: pixelKit.AlphaType.Unpremul,
          colorSpace: pixelKit.ColorSpace.SRGB,
        });
        expected.forEach((value, channel) => {
          assert.ok(Math.abs(actual[channel] - value) <= 1, `${scheme} ${kind}: ${String(actual)}`);
        });
      } finally {
        image.delete();
      }
    } finally {
      await page.evaluate(() => {
        window.__rasterGlyph.dispose();
        delete window.__rasterGlyph;
      });
    }
  }
  for (const [scheme, expected] of [
    ["light", [40, 72, 112, 255]],
    ["dark", [160, 200, 255, 255]],
  ]) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(async () => {
      const { mountBadgeGlyph } = await import("/scripts/e2e/fixtures/raster-glyph.mjs");
      window.__aliasBadge = await mountBadgeGlyph();
    });
    try {
      const bytes = await page.screenshot({ clip: { x: 16, y: 16, width: 48, height: 48 } });
      const image = pixelKit.MakeImageFromEncoded(bytes);
      try {
        const actual = image.readPixels(5, 26, {
          width: 1,
          height: 1,
          colorType: pixelKit.ColorType.RGBA_8888,
          alphaType: pixelKit.AlphaType.Unpremul,
          colorSpace: pixelKit.ColorSpace.SRGB,
        });
        assert.deepEqual([...actual], expected, `${String(scheme)} alias badge`);
      } finally {
        image.delete();
      }
    } finally {
      await page.evaluate(() => {
        window.__aliasBadge.dispose();
        delete window.__aliasBadge;
      });
    }
  }
  await page.evaluate(async () => {
    const { mountBadgeGlyph } = await import("/scripts/e2e/fixtures/raster-glyph.mjs");
    window.__sharedBadge = await mountBadgeGlyph(true);
  });
  try {
    const bytes = await page.screenshot({ clip: { x: 16, y: 16, width: 48, height: 48 } });
    const image = pixelKit.MakeImageFromEncoded(bytes);
    try {
      const pixel = image.readPixels(4, 24, {
        width: 1,
        height: 1,
        colorType: pixelKit.ColorType.RGBA_8888,
        alphaType: pixelKit.AlphaType.Unpremul,
        colorSpace: pixelKit.ColorSpace.SRGB,
      });
      assert.deepEqual([...pixel], [21, 30, 44, 255], "Shared badge chrome covers raster content");
    } finally {
      image.delete();
    }
  } finally {
    await page.evaluate(() => {
      window.__sharedBadge.dispose();
      delete window.__sharedBadge;
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
  const iconRules = await page.evaluate(async () => {
    const { ICON_ASSETS, LUMINANCE_ICONS } = await import("/sdk/platform/renderer/icon-assets.ts");
    const { paintIconMask } = await import("/sdk/platform/renderer/dom/icon-mask.ts");
    let painted = 0;
    for (const [name, path] of Object.entries(ICON_ASSETS)) {
      if (path.endsWith(".picon")) continue;
      const element = document.createElement("span");
      paintIconMask(element, name);
      const value = element.style.getPropertyValue("mask");
      if (!value || !value.includes(new URL(path, document.baseURI).href))
        throw new Error(`Icon ${name} does not resolve to its shared asset: ${value}`);
      if (LUMINANCE_ICONS.has(name) && element.style.getPropertyValue("mask-mode") !== "luminance")
        throw new Error(`Icon ${name} lost luminance masking`);
      painted++;
    }
    return painted;
  });
  assert.ok(iconRules > 200, `painted ${String(iconRules)} icons`);
  const environmentContract = await page.evaluate(async () => {
    const { runDomUiEnvironmentContract } =
      await import("/scripts/e2e/fixtures/dom-ui-environment.mjs");
    return runDomUiEnvironmentContract();
  });
  assert.equal(environmentContract.checks.length, 22);
  assert.ok(environmentContract.checks.includes("stray key-up has no acquired route"));
  const ownedWindowBase = await page.evaluate(async () => {
    const { runDomOwnedWindowBaseContract } =
      await import("/scripts/e2e/fixtures/dom-ui-environment.mjs");
    return runDomOwnedWindowBaseContract();
  });
  assert.deepEqual(ownedWindowBase, {
    sheets: 4,
    liveRules: true,
    recipeLessHidden: true,
  });
  const outsideContract = await page.evaluate(async () => {
    const { runSemanticOutsidePressContract } =
      await import("/scripts/e2e/fixtures/dom-ui-environment.mjs");
    return runSemanticOutsidePressContract();
  });
  assert.equal(outsideContract.checks.length, 9);
  const imageSizing = await page.evaluate(async () => {
    const { runImageSizingContract } = await import("/scripts/e2e/fixtures/image-sizing.mjs");
    return runImageSizingContract();
  });
  assert.equal(imageSizing.length, 16);
  const scrollContract = await page.evaluate(async () => {
    const { runScrollViewContract } = await import("/scripts/e2e/fixtures/scroll-view.mjs");
    return runScrollViewContract();
  });
  assert.equal(scrollContract.length, 5);
  const windowBodyScroll = await page.evaluate(async () => {
    const { runWindowBodyScrollContract } = await import("/scripts/e2e/fixtures/scroll-view.mjs");
    return runWindowBodyScrollContract();
  });
  assert.equal(windowBodyScroll.initialMeasure.width, windowBodyScroll.independentMeasure.width);
  assert.equal(windowBodyScroll.initialMeasure.height, windowBodyScroll.independentMeasure.height);
  assert.ok(windowBodyScroll.scrollEnd > 30);
  assert.equal(windowBodyScroll.bodyPresses, 1);
  assert.equal(windowBodyScroll.observed.top, 30);
  assert.ok(windowBodyScroll.observed.height > windowBodyScroll.initialMeasure.height);
  const mixedOverflow = await page.evaluate(async () => {
    const { runMixedOverflowContract } = await import("/scripts/e2e/fixtures/scroll-view.mjs");
    return runMixedOverflowContract();
  });
  assert.equal(mixedOverflow.length, 6);
  const roundedOverflow = await page.evaluate(async () => {
    const { runRoundedOverflowContract } = await import("/scripts/e2e/fixtures/scroll-view.mjs");
    return runRoundedOverflowContract();
  });
  assert.equal(roundedOverflow, 5);

  await page.evaluate(async () => {
    const { mountWheelScrollContract } = await import("/scripts/e2e/fixtures/scroll-view.mjs");
    window.__wheelScrollContract = mountWheelScrollContract();
  });
  try {
    await page.mouse.move(25, 25);
    await page.mouse.wheel(0, 10);
    await page.waitForFunction(() => window.__wheelScrollContract.read().inner === 10);
    assert.deepEqual(await page.evaluate(() => window.__wheelScrollContract.read()), {
      outer: 20,
      inner: 10,
    });
    await page.evaluate(() => {
      window.__wheelScrollContract.prevent(true);
    });
    await page.mouse.wheel(0, 10);
    await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => window.__wheelScrollContract.read()), {
      outer: 20,
      inner: 10,
    });
  } finally {
    await page.evaluate(() => {
      window.__wheelScrollContract.dispose();
      delete window.__wheelScrollContract;
    });
  }
  await page.evaluate(async () => {
    const [{ TestWidgetNode: WidgetNode }, { DomWidgetRenderer }, toolkit, reactive] =
      await Promise.all([
        import("/sdk/gui/internal/test-widget-node.ts"),
        import("/sdk/platform/renderer/dom/dom-renderer.ts"),
        import("/sdk/gui/toolkit.ts"),
        import("/sdk/std/signal.ts"),
      ]);
    const widgets = {
      ...toolkit,
      accent: toolkit.accentColor,
    };
    window.__retainedDomModules = {
      WidgetNode,
      DomWidgetRenderer,
      retainedWidgets: widgets,
      reactive,
    };
  });

  const fixtureLoad = await page.evaluate(async () => {
    try {
      const fixture = await import("/scripts/e2e/fixtures/retained-dom-renderer.mjs");
      window.__retainedDomContract = fixture.runRetainedDomContract;
      window.__retainedTreeContract = fixture.mountRetainedTreeContract;
      window.__retainedSplitContract = fixture.mountRetainedSplitViewContract;
      window.__retainedRailContract = fixture.mountRetainedRailFilterContract;
      window.__retainedReorderContract = fixture.mountRetainedReorderContract;
      window.__retainedIconGridContract = fixture.mountRetainedIconGridContract;
      window.__retainedVirtualListContract = fixture.mountRetainedVirtualListContract;
      window.__retainedButtonContract = fixture.mountRetainedButtonContract;
      window.__retainedWindowButtonLifecycle = fixture.mountRetainedWindowButtonLifecycle;
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error?.stack || error?.message || error) };
    }
  });
  assert.deepEqual(fixtureLoad, { ok: true });

  await page.evaluate(() => {
    window.__buttonContract = window.__retainedButtonContract();
  });
  const submitButton = page.getByRole("button", { name: "Contract submit" });
  const readButtonContract = () => page.evaluate(() => window.__buttonContract.read());
  const resetButtonContract = () =>
    page.evaluate(() => {
      window.__buttonContract.resetState();
    });
  try {
    await resetButtonContract();
    await submitButton.click();
    let buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1);
    assert.equal(buttonState.nativeClicks, 1);
    assert.equal(buttonState.formClicks, 1);
    assert.equal(buttonState.submits, 1);
    assert.ok(buttonState.trace.indexOf("press") < buttonState.trace.indexOf("submit"));

    for (const response of ["down", "up", "consume-down", "consume-up"]) {
      await resetButtonContract();
      await page.evaluate((value) => {
        window.__buttonContract.setPointerResponse(value);
      }, response);
      await submitButton.click();
      buttonState = await readButtonContract();
      assert.equal(buttonState.presses, 1, response);
      assert.equal(buttonState.nativeClicks, 1, response);
      assert.equal(buttonState.formClicks, 1, response);
      assert.equal(buttonState.submits, 1, response);
      assert.equal(buttonState.focused, response === "up" || response === "consume-up", response);
    }

    await resetButtonContract();
    await page.evaluate(() => {
      window.__buttonContract.setPressResponse("prevent-default");
    });
    await submitButton.click();
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1);
    assert.equal(buttonState.nativeClicks, 1);
    assert.equal(buttonState.formClicks, 1);
    assert.equal(buttonState.submits, 0);

    await resetButtonContract();
    await page.evaluate(() => {
      window.__buttonContract.setPressResponse("stop-propagation");
    });
    await submitButton.click();
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1);
    assert.equal(buttonState.nativeClicks, 1);
    assert.equal(buttonState.formClicks, 0);
    assert.equal(buttonState.submits, 1);

    await resetButtonContract();
    await page.evaluate(() => window.__buttonContract.activateSubmit());
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1);
    assert.equal(buttonState.nativeClicks, 1);
    assert.equal(buttonState.submits, 1);

    await resetButtonContract();
    await page.evaluate(() => window.__buttonContract.disableSubmit(true));
    await page.evaluate(() => window.__buttonContract.activateSubmit());
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 0);
    assert.equal(buttonState.nativeClicks, 0);
    assert.equal(buttonState.submits, 0);
    await page.evaluate(() => window.__buttonContract.disableSubmit(false));

    await resetButtonContract();
    await page.evaluate(() => window.__buttonContract.activateReset());
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1);
    assert.equal(buttonState.resets, 1);
    assert.equal(buttonState.value, "initial");

    await resetButtonContract();
    await submitButton.focus();
    await page.keyboard.press("Space");
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1, JSON.stringify(buttonState));
    assert.deepEqual(
      buttonState.trace.filter((event) => event.startsWith("native-click:")),
      ["native-click:trusted"],
    );

    await resetButtonContract();
    await page.evaluate(() => {
      window.__buttonContract.setKeyResponse("stop-propagation");
    });
    await submitButton.focus();
    await page.keyboard.press("Space");
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.submits, 1, JSON.stringify(buttonState));

    await submitButton.focus();
    await page.keyboard.press("Tab");
    buttonState = await readButtonContract();
    assert.equal(buttonState.focusedLabel, "Contract reset");
    await page.keyboard.press("Shift+Tab");
    buttonState = await readButtonContract();
    assert.equal(buttonState.focusedLabel, "Contract submit");

    await resetButtonContract();
    await submitButton.focus();
    await page.keyboard.down("Space");
    await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1, JSON.stringify(buttonState));

    // Chromium treats a programmatic native click during held Space as the
    // sole activation: keyup remains trusted but emits no second click.
    await resetButtonContract();
    await submitButton.focus();
    await page.keyboard.down("Space");
    await page.evaluate(() => window.__buttonContract.activateSubmit());
    await page.keyboard.up("Space");
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.nativeClicks, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.submits, 1, JSON.stringify(buttonState));
    assert.deepEqual(
      buttonState.trace.filter((event) => event.startsWith("native-click:")),
      ["native-click:programmatic"],
    );

    // The same independent-operation rule applies to an older trusted pointer
    // press that completes after programmatic activation.
    await resetButtonContract();
    const submitBounds = await submitButton.boundingBox();
    assert.ok(submitBounds);
    await page.mouse.move(
      submitBounds.x + submitBounds.width / 2,
      submitBounds.y + submitBounds.height / 2,
    );
    await page.mouse.down();
    await page.evaluate(() => window.__buttonContract.activateSubmit());
    await page.mouse.up();
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 2);
    assert.equal(buttonState.nativeClicks, 2);
    assert.equal(buttonState.submits, 2);
    assert.deepEqual(
      buttonState.trace.filter((event) => event.startsWith("native-click:")),
      ["native-click:programmatic", "native-click:trusted"],
    );

    await resetButtonContract();
    await page.evaluate(() => {
      window.__buttonContract.removeAndReinsertFocusedSubmit();
    });
    buttonState = await readButtonContract();
    assert.equal(buttonState.focused, false, JSON.stringify(buttonState));
    assert.equal(buttonState.semanticFocused, false, JSON.stringify(buttonState));
    await page.keyboard.press("Enter");
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 0, JSON.stringify(buttonState));
    assert.equal(buttonState.nativeClicks, 0, JSON.stringify(buttonState));
    assert.equal(buttonState.submits, 0, JSON.stringify(buttonState));
    await submitButton.focus();
    await page.keyboard.press("Enter");
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.nativeClicks, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.submits, 1, JSON.stringify(buttonState));

    await resetButtonContract();
    await page.evaluate(() => {
      window.__buttonContract.appendStatusOnPress();
    });
    await submitButton.click();
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.nativeClicks, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.submits, 1, JSON.stringify(buttonState));

    await resetButtonContract();
    await page.evaluate(() => {
      window.__buttonContract.reparentSubmitOnPress();
    });
    await submitButton.click();
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.nativeClicks, 1, JSON.stringify(buttonState));
    assert.equal(buttonState.submits, 0, JSON.stringify(buttonState));
    await submitButton.click();
    buttonState = await readButtonContract();
    assert.equal(buttonState.presses, 2, JSON.stringify(buttonState));
    assert.equal(buttonState.nativeClicks, 2, JSON.stringify(buttonState));
    assert.equal(buttonState.submits, 1, JSON.stringify(buttonState));
    assert.ok(buttonState.trace.includes("submit-second"), JSON.stringify(buttonState));
  } finally {
    await page.evaluate(() => {
      window.__buttonContract.dispose();
      delete window.__buttonContract;
    });
  }

  await page.evaluate(() => {
    window.__windowButtonLifecycle = window.__retainedWindowButtonLifecycle();
  });
  try {
    const lifecycleButton = page.getByRole("button", { name: "Window lifecycle button" });
    await page.evaluate(() => {
      window.__windowButtonLifecycle.removeAndReinsert();
    });
    assert.deepEqual(await page.evaluate(() => window.__windowButtonLifecycle.read()), {
      presses: 0,
      semanticFocused: false,
      physicallyFocused: false,
    });
    await page.keyboard.press("Enter");
    assert.equal((await page.evaluate(() => window.__windowButtonLifecycle.read())).presses, 0);
    await lifecycleButton.focus();
    await page.keyboard.press("Enter");
    assert.equal((await page.evaluate(() => window.__windowButtonLifecycle.read())).presses, 1);
  } finally {
    await page.evaluate(() => {
      window.__windowButtonLifecycle.dispose();
      delete window.__windowButtonLifecycle;
    });
  }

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
    clickSelection: ["item-199", "item-197"],
    ariaSelected: 1,
    focused: true,
  });
  assert.deepEqual(result.tooltip, {
    title: "Contract tooltip",
    text: "Contract tooltip",
    open: true,
    closedAfterLeave: true,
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

  await page.evaluate(() => {
    window.__retainedSplitShowPixelB.set(false);
  });
  splitState = await page.evaluate(() => window.__retainedSplitState());
  assert.equal(splitState.pixelBDisplay, "none");
  assert.equal(splitState.pixelDividerDisplay, "none");
  await page.evaluate(() => {
    window.__retainedSplitShowPixelB.set(true);
  });
  splitState = await page.evaluate(() => window.__retainedSplitState());
  assert.notEqual(splitState.pixelBDisplay, "none");
  assert.notEqual(splitState.pixelDividerDisplay, "none");
  assert.equal(await page.evaluate(() => window.__retainedSplitIdentity()), true);

  const splitScreenshot = process.env.YORE_SPLIT_SCREENSHOT || "/tmp/pc950-retained-split-view.png";
  await splitHost.screenshot({ path: splitScreenshot });
  console.log(`SCREENSHOT ${splitScreenshot}`);
  await page.evaluate(() => {
    window.__retainedSplitDispose();
  });
  const splitRemount = await page.evaluate(() => window.__retainedSplitContract(false));
  assert.ok(Math.abs(splitRemount.pixelWidth - 192) <= 0.5, JSON.stringify(splitRemount));
  assert.equal(splitRemount.pixelValue, "192");
  assert.equal(splitRemount.ratioValue, "42");
  assert.equal(splitRemount.pixelStorage, "192");
  assert.equal(splitRemount.ratioStorage, "0.4200");
  await page.evaluate(() => {
    window.__retainedSplitDispose();
  });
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
  await page.evaluate(() => {
    window.__retainedRailQuery.set("external");
  });
  railState = await page.evaluate(() => window.__retainedRailState());
  assert.equal(railState.inputValue, "external");
  assert.equal(await page.evaluate(() => window.__retainedRailIdentity()), true);

  const railScreenshot = process.env.YORE_RAIL_SCREENSHOT || "/tmp/pc950-retained-rail-filter.png";
  await railHost.screenshot({ path: railScreenshot });
  console.log(`SCREENSHOT ${railScreenshot}`);
  await page.evaluate(() => {
    window.__retainedRailDispose();
  });
  assert.equal(await railHost.count(), 0);

  const treeInitial = await page.evaluate(() => window.__retainedTreeContract());
  assert.deepEqual(treeInitial.labels, ["Projects", "Alpha.txt", "Archive", "Shared"]);
  assert.equal(treeInitial.alphaPaddingLeft, "16px");
  assert.equal(treeInitial.scrollbar, "auto");
  assert.equal(treeInitial.scrollbarSkin, "thin");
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
  await collapse.evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error("Tree collapse control missing");
    element.click();
  });
  assert.equal(await projects.getAttribute("aria-expanded"), "false");
  const projectsTwisty = projects.locator("span").first();
  assert.equal(await projectsTwisty.getAttribute("aria-label"), "Expand");
  await projectsTwisty.evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error("Tree twisty control missing");
    element.click();
  });
  assert.equal(await page.evaluate(() => window.__retainedTreeIdentity()), true);
  await alpha.click({ button: "right" });
  await tree.focus();
  await page.keyboard.press("Delete");

  /** @param {Pick<PlaywrightTypes.Locator,"boundingBox">} source @param {Pick<PlaywrightTypes.Locator,"boundingBox">} target */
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
    boundingBox: () =>
      Promise.resolve({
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
  await page.evaluate(() => {
    window.__retainedReorderDispose();
  });
  assert.equal(await reorderHost.count(), 0);

  const iconGridInitial = await page.evaluate(() => window.__retainedIconGridContract());
  assert.deepEqual(iconGridInitial.labels, ["▣Documents", "♫Music", "▧Pictures", "◇Read only"]);
  assert.equal(iconGridInitial.columnTemplate.split(" ").length, 4);
  assert.deepEqual(iconGridInitial.selected, ["documents"]);
  const iconGridHost = page.locator("#retained-icon-grid-contract-host");
  const iconGrid = iconGridHost.getByRole("grid");
  await page.evaluate(() => {
    window.__retainedIconGrid.gridCols(2).flush();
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
  await page.evaluate(() => {
    window.__retainedIconGridDispose();
  });
  assert.equal(await iconGridHost.count(), 0);

  const virtualInitial = await page.evaluate(() => window.__retainedVirtualListContract());
  assert.equal(virtualInitial.spacerHeight, 24_000);
  const virtualHost = page.locator("#retained-virtual-list-contract-host");
  const virtualList = virtualHost.getByRole("listbox");
  await page.waitForFunction(() => {
    const list = window.__retainedVirtualList;
    const range = list?.visibleRange();
    return range && range.start === 0 && range.end <= 12;
  });
  const initialVirtualCount = await virtualHost.getByRole("option").count();
  assert.ok(initialVirtualCount >= 9 && initialVirtualCount <= 12);
  await page.evaluate(() => {
    window.__retainedVirtualCapture("Library row 2");
  });
  await virtualList.hover();
  await page.mouse.wheel(0, 72);
  await page.waitForFunction(
    () =>
      document.querySelector('#retained-virtual-list-contract-host [role="listbox"]')?.scrollTop >
      0,
  );
  assert.equal(await page.evaluate(() => window.__retainedVirtualIdentity("Library row 2")), true);
  await page.evaluate(() => window.__retainedVirtualPress("Library row 4"));
  await page.evaluate(() => window.__retainedVirtualList.scrollToIndex(500));
  await virtualHost.getByText("501. Library row 500", { exact: true }).waitFor();
  const jumpedCount = await virtualHost.getByRole("option").count();
  assert.ok(jumpedCount >= 9 && jumpedCount <= 14);
  assert.ok((await virtualList.evaluate((element) => element.scrollTop)) >= 11_900);
  // A changed item is a new row; its neighbour keeps its row.
  await page.evaluate(() => {
    window.__retainedVirtualCapture("Library row 501");
  });
  await page.evaluate(() => {
    const next = window.__retainedVirtualItems.get().slice();
    next[500] = { ...next[500], label: "Updated library row 500" };
    window.__retainedVirtualItems.set(next);
  });
  await virtualHost.getByText("501. Updated library row 500", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => window.__retainedVirtualIdentity("Library row 501")),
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
  await page.evaluate(() => {
    window.__retainedVirtualDispose();
  });
  assert.equal(await virtualHost.count(), 0);

  const screenshotPath = process.env.YORE_TREE_SCREENSHOT || "/tmp/pc950-retained-tree.png";
  await treeHost.screenshot({ path: screenshotPath });
  console.log(`SCREENSHOT ${screenshotPath}`);
  await page.evaluate(() => {
    window.__retainedTreeDispose();
  });
  assert.equal(await treeHost.count(), 0);
  assert.deepEqual(errors, []);
  await runDomCheckFailureSuite(page, errors);
  console.log("PASS DOM check projection rollback failure suite");
  assert.deepEqual(errors, []);
  console.log(
    "PASS retained DOM identity, SplitView, Sidebar, SearchField, Tree, IconGrid, VirtualList, and reorder input, geometry, drag routing, persistence, and disposal",
  );
} finally {
  await browser.close();
}
