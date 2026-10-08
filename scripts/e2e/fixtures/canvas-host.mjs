import { radioFixture } from "/sdk/gui/internal/fixtures/radio.ts";
import { checkboxFixture } from "/sdk/gui/internal/fixtures/checkbox.ts";
import { sliderFixture, verticalSliderFixture } from "/sdk/gui/internal/fixtures/slider.ts";
import { progressFixture } from "/sdk/gui/internal/fixtures/progress.ts";
import { styledTextFixture } from "/sdk/gui/internal/fixtures/styled-text.ts";
import { floatFlowFixture } from "/sdk/gui/internal/fixtures/float-flow.ts";
import { createCanvasUiEnvironment } from "/sdk/platform/renderer/dom/canvas-ui-environment.ts";
import { CORE_FONT_ASSETS, CORE_FONT_FACES } from "/sdk/platform/font-assets.ts";
import { Glyph } from "/sdk/gui/internal/widgets/glyph.ts";
import { Window } from "/sdk/gui/internal/widgets/window.ts";
import { Box } from "/sdk/gui/internal/widgets/box.ts";
import { makeWindowFramePreview } from "/sdk/gui/internal/widgets/window-frame-preview.ts";
import { windowFrameNode } from "/sdk/gui/internal/window-frame/frame-node.ts";
import { signal } from "/sdk/std/signal.ts";
import { Engine } from "/apps/calc/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "/apps/calc/view.ts";
import { SingleWindowPolicy } from "/scripts/renderer/single-window-policy.ts";

const canvasAssets = new WeakMap();

function createFixtureCanvasEnvironment(owner, canvas, options) {
  if (!owner?.current() || owner.document !== canvas.ownerDocument)
    throw new Error("Canvas fixture requires its exact live keyboard owner");
  if (owner.source !== canvas.ownerDocument.defaultView)
    throw new Error("Canvas fixture keyboard owner does not own the canvas Window");
  return createCanvasUiEnvironment(canvas, { ...options, keyboard: owner.keyboard });
}

function loadCanvasAssets(owner) {
  const existing = canvasAssets.get(owner.source);
  if (existing) return existing;
  const pending = initializeCanvasAssets(owner).catch((error) => {
    canvasAssets.delete(owner.source);
    throw error;
  });
  canvasAssets.set(owner.source, pending);
  return pending;
}

async function initializeCanvasAssets(owner) {
  const { document, source } = owner;
  if (!source.CanvasKitInit) {
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL("../../../vendor/canvaskit/canvaskit.cjs", import.meta.url).href;
      script.onload = resolve;
      script.onerror = () => reject(new Error("CanvasKit script failed"));
      document.head.append(script);
    });
  }
  const kit = await source.CanvasKitInit({
    locateFile: (name) => new URL(`../../../vendor/canvaskit/${name}`, import.meta.url).href,
  });
  const faces = Object.fromEntries(
    await Promise.all(
      Object.values(CORE_FONT_FACES).map(async (asset) => {
        const response = await source.fetch(new URL(`../../../${asset.path}`, import.meta.url));
        if (!response.ok) throw new Error(`Font ${asset.id}: ${response.status}`);
        return [asset.id, await response.arrayBuffer()];
      }),
    ),
  );
  const fonts = {
    faces,
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
    ),
  };
  return { kit, fonts };
}

export async function mountCanvasCalculator(owner, presentation = "software", left = 30) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document, source } = owner;
  const canvas = document.createElement("canvas");
  canvas.style.cssText = `position:fixed;left:${left}px;top:30px;width:320px;height:480px;z-index:2147483647`;
  document.body.append(canvas);
  let gpuCanvas;
  let softwareCanvas;
  let attempts = 0,
    releasedContexts = 0;
  // Inherit native getters too (e.g. WHITE is non-enumerable).
  const hostKit = Object.create(kit);
  hostKit.GetWebGLContext = (backing, options) => {
    gpuCanvas = backing;
    attempts++;
    if (presentation === "context-fails") throw new Error("Injected GPU context failure");
    return kit.GetWebGLContext(backing, options);
  };
  hostKit.MakeSWCanvasSurface = (backing) => {
    softwareCanvas = backing;
    return kit.MakeSWCanvasSurface(backing);
  };
  hostKit.MakeOnScreenGLSurface = (...args) =>
    presentation === "surface-fails" ? null : kit.MakeOnScreenGLSurface(...args);
  hostKit.deleteContext = (handle) => {
    releasedContexts++;
    kit.deleteContext(handle);
  };
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit: hostKit,
    fonts,
    presentation: presentation === "software" ? "software" : "auto",
  });
  const root = new Window({ frame: CALC_FRAME_OPTIONS });
  environment.mount(root);
  const policy = new SingleWindowPolicy(root);
  policy.restore();
  const engine = new Engine();
  mountCalc(root, engine);
  const outside = document.createElement("input");
  outside.setAttribute("aria-label", "Canvas calculator outside focus");
  outside.style.cssText = "position:fixed;left:-1000px;top:0";
  document.body.append(outside);
  const nativeCanvasFocus = canvas.focus.bind(canvas);
  let blockCanvasFocus = false;
  canvas.focus = (options) => {
    if (!blockCanvasFocus) {
      source.focus();
      nativeCanvasFocus(options);
    }
  };
  let focusedButton = null;
  const pointerResponses = new Map();
  const findButton = (label) => {
    const find = (node) => {
      if (node.kind === "button" && node.state.content.text === label) return node;
      for (const child of node.childNodes) {
        const found = find(child);
        if (found) return found;
      }
    };
    return find(root);
  };
  const observeButtons = (node) => {
    if (node.kind === "button") {
      const label = node.state.content.text;
      node.onFocusEvent((event) => {
        if (event.focused) focusedButton = label;
        else if (focusedButton === label) focusedButton = null;
      });
      node.onPointer((event) => {
        const response = pointerResponses.get(label);
        if (response === event.phase) return { type: "prevent-default" };
        if (response === `stop-${event.phase}`) return { type: "stop-propagation" };
        if (response === `consume-${event.phase}`) return { type: "consume" };
      });
    }
    for (const child of node.childNodes) observeButtons(child);
  };
  observeButtons(root);
  const keyEvents = [];
  root.onKeyEvent((event) => {
    keyEvents.push(event);
  });
  root.flush();
  canvas.focus();
  return {
    display: () => engine.display.get(),
    titlebarStripes() {
      const rect = root.childNodes[0].rect();
      const context = canvas.getContext("2d");
      const x = Math.round((rect.left + 50) * source.devicePixelRatio);
      return [2, 3].map((offset) =>
        Array.from(
          context.getImageData(x, Math.round((rect.top + offset) * source.devicePixelRatio), 1, 1)
            .data,
        ),
      );
    },
    presentationState: () => ({ attempts, releasedContexts, connected: canvas.isConnected }),
    copyDifferences() {
      if (!softwareCanvas) return null;
      const before = softwareCanvas
        .getContext("2d")
        .getImageData(0, 0, canvas.width, canvas.height).data;
      const after = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let differences = 0;
      for (let index = 0; index < before.length; index++)
        if (before[index] !== after[index]) differences++;
      return differences;
    },
    focus: () => canvas.focus(),
    focusOutside: () => outside.focus(),
    blockNativeFocus: (value) => {
      blockCanvasFocus = value;
    },
    focusButton(label) {
      const button = findButton(label);
      if (!button) throw new Error(`Unknown calculator button ${label}`);
      button.focus();
    },
    activateButton(label) {
      const button = findButton(label);
      if (!button) throw new Error(`Unknown calculator button ${label}`);
      button.activate();
      root.flush();
    },
    detachCanvas: () => canvas.remove(),
    attachCanvas: () => document.body.append(canvas),
    setCanvasDisplay: (value) => {
      canvas.style.display = value;
    },
    focusedButton: () => focusedButton,
    canvasFocused: () => document.activeElement === canvas,
    frameActive: () => root.frameState().active,
    frameState: () => root.frameState(),
    setButtonPointerResponse(label, response) {
      if (response === null) pointerResponses.delete(label);
      else pointerResponses.set(label, response);
    },
    async recoverContext() {
      const backing = gpuCanvas;
      const gl = backing?.getContext("webgl2") || backing?.getContext("webgl");
      const extension = gl?.getExtension("WEBGL_lose_context");
      if (!extension) throw new Error("Canvas did not obtain a testable WebGL context");
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          cleanup();
          reject(new Error("WebGL restoration timed out"));
        }, 5000);
        const lost = () => setTimeout(() => extension.restoreContext(), 100);
        const restored = () => {
          cleanup();
          resolve();
        };
        const cleanup = () => {
          clearTimeout(timeout);
          backing.removeEventListener("webglcontextlost", lost);
          backing.removeEventListener("webglcontextrestored", restored);
        };
        backing.addEventListener("webglcontextlost", lost);
        backing.addEventListener("webglcontextrestored", restored);
        extension.loseContext();
      });
    },
    keys: () =>
      keyEvents.map(({ kind, key, code, location, repeat, composing }) => ({
        kind,
        key,
        code,
        location,
        repeat,
        composing,
      })),
    button(label) {
      const rect = findButton(label).rect();
      const host = canvas.getBoundingClientRect();
      return {
        x: host.left + (rect.left + rect.right) / 2,
        y: host.top + (rect.top + rect.bottom) / 2,
      };
    },
    buttonPixels(label) {
      const rect = findButton(label).rect();
      const left = Math.round(rect.left + 1);
      const top = Math.round(rect.top + 1);
      const width = Math.max(1, Math.round(rect.width - 2));
      const height = Math.max(1, Math.round(rect.height - 2));
      return Array.from(canvas.getContext("2d").getImageData(left, top, width, height).data);
    },
    canvasRect: () => canvas.getBoundingClientRect().toJSON(),
    hasPointerCapture: (pointerId = 1) => canvas.hasPointerCapture(pointerId),
    geometry: () => ({
      width: canvas.width,
      height: canvas.height,
      scale: source.devicePixelRatio,
    }),
    resize() {
      canvas.style.width = "360px";
    },
    dispose() {
      policy.dispose();
      environment.dispose();
      canvas.remove();
      outside.remove();
      return {
        disposed: environment.disposed,
        mountedRoots: environment.mountedRoots,
        tabIndex: canvas.getAttribute("tabindex"),
        touchAction: canvas.style.touchAction,
      };
    },
  };
}

export async function mountCanvasSyncingGlyph(owner) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document } = owner;
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "position:fixed;left:16px;top:16px;width:48px;height:48px;z-index:2147483647";
  document.body.append(canvas);
  const context = canvas.getContext("2d");
  const draw = context.drawImage.bind(context);
  let frames = 0;
  context.drawImage = (...args) => {
    frames++;
    draw(...args);
  };
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit,
    fonts,
    presentation: "software",
  });
  const glyph = new Glyph(null, { box: 28, icon: 24, badge: 18, isSyncing: true });
  environment.mount(glyph);
  return {
    frames: () => frames,
    pixels: () => Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data),
    syncing(value) {
      glyph.syncing(value);
      glyph.flush();
    },
    dispose() {
      environment.dispose();
      canvas.remove();
    },
  };
}

export async function mountCanvasSliderFixture(owner, vertical = false) {
  const { kit, fonts } = await loadCanvasAssets(owner, (vertical = false));
  const { document, source } = owner;
  const canvas = document.createElement("canvas");
  const [width, height] = vertical ? [104, 140] : [160, 104];
  canvas.style.cssText = `position:fixed;left:20px;top:20px;width:${width}px;height:${height}px;z-index:2147483647`;
  canvas.style.setProperty("cursor", "crosshair", "important");
  document.body.append(canvas);
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit,
    fonts,
    presentation: "software",
  });
  const fixture = vertical ? verticalSliderFixture() : sliderFixture();
  const pointerEvents = [];
  const sliderEvents = [];
  let throwOnUp = false;
  fixture.sliders[0].onPointerEvent((event) => {
    pointerEvents.push(event.phase);
    if (throwOnUp && event.phase === "up") {
      throwOnUp = false;
      throw new Error("injected canvas terminal pointer failure");
    }
  });
  fixture.sliders[0].onInput((value) => sliderEvents.push(`input:${value}`));
  fixture.sliders[0].onChangeEvent((event) => sliderEvents.push(`change:${event.value}`));
  environment.mount(fixture.root);
  return {
    ...fixture,
    pointerEvents,
    sliderEvents,
    clearPointerEvents() {
      pointerEvents.length = 0;
      sliderEvents.length = 0;
    },
    throwOnNextUp() {
      throwOnUp = true;
    },
    hasPointerCapture(pointerId = 1) {
      return canvas.hasPointerCapture(pointerId);
    },
    cursorState() {
      return {
        inline: canvas.style.getPropertyValue("cursor"),
        priority: canvas.style.getPropertyPriority("cursor"),
        computed: source.getComputedStyle(canvas).cursor,
      };
    },
    firstValue() {
      return fixture.sliders[0].state.control.value;
    },
    dispose() {
      environment.dispose();
      canvas.remove();
      return this.cursorState();
    },
  };
}

/** A resizable window whose body holds a `WindowFramePreview` (a designer's
 *  picture of a sizable window), so both frames' resize grips paint on the
 *  canvas renderer. */
/** Resize grips on the canvas renderer: a live window's frame (left canvas)
 *  and a `WindowFramePreview`, a designer's picture of a sizable window
 *  (right canvas). The frame node is mounted directly: a canvas host takes
 *  one root. */
export async function mountCanvasWindowFrameFixture(owner) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document } = owner;
  const host = (left, width, height) => {
    const canvas = document.createElement("canvas");
    canvas.style.cssText = `position:fixed;left:${left}px;top:20px;width:${width}px;height:${height}px;z-index:2147483647;background:#fff`;
    document.body.append(canvas);
    return {
      canvas,
      environment: createFixtureCanvasEnvironment(owner, canvas, {
        kit,
        fonts,
        presentation: "software",
      }),
    };
  };
  const live = host(20, 220, 160);
  const window = new Window({ frame: { name: "Grip", width: 200, height: 140 } });
  window.child(new Box().h(100));
  const frame = windowFrameNode(window).w(200);
  live.environment.mount(frame);
  new SingleWindowPolicy(window).restore();
  const designer = host(260, 220, 160);
  const preview = makeWindowFramePreview(new Box())
    .bindLook(signal({ title: "Form1" }))
    .bindClientSize(signal({ width: 160, height: 90 }));
  designer.environment.mount(new Box().p(12).child(preview));
  return {
    dispose() {
      disposeFixtureHost(owner, live.environment, live.canvas);
      disposeFixtureHost(owner, designer.environment, designer.canvas);
    },
    hide() {
      live.canvas.style.display = "none";
      designer.canvas.style.display = "none";
    },
  };
}

export async function mountCanvasProgressFixture(owner) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document } = owner;
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "position:fixed;left:20px;top:20px;width:160px;height:80px;z-index:2147483647";
  document.body.append(canvas);
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit,
    fonts,
    presentation: "software",
  });
  const fixture = progressFixture();
  environment.mount(fixture.root);
  return {
    ...fixture,
    dispose() {
      environment.dispose();
      canvas.remove();
    },
  };
}

/** Styled text (runs, icons, links, mixed sizes) on the canvas renderer, at
 *  (left, top). `styled-text.html` mounts the same fixture on the DOM beside it. */
export async function mountCanvasStyledTextFixture(owner, left = 340, top = 20) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document } = owner;
  const canvas = document.createElement("canvas");
  canvas.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:300px;height:420px;z-index:2147483647`;
  document.body.append(canvas);
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit,
    fonts,
    presentation: "software",
  });
  const fixture = styledTextFixture();
  environment.mount(fixture.root);
  return {
    ...fixture,
    dispose() {
      disposeFixtureHost(owner, environment, canvas);
    },
  };
}

/** The float-flow fixture (sdk/gui/internal/fixtures/float-flow.ts) on a
 *  canvas host at (left, top). `float-flow.html` mounts it on the DOM too. */
export async function mountCanvasFloatFlowFixture(owner, left = 340, top = 20) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document } = owner;
  const canvas = document.createElement("canvas");
  canvas.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:300px;height:640px;z-index:2147483647`;
  document.body.append(canvas);
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit,
    fonts,
    presentation: "software",
  });
  const fixture = floatFlowFixture();
  environment.mount(fixture.root);
  return {
    ...fixture,
    dispose() {
      disposeFixtureHost(owner, environment, canvas);
    },
  };
}

export async function runCanvasFocusContract(owner) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document, source } = owner;
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:160px;height:104px;outline:2px solid red !important";
  canvas.tabIndex = -1;
  const outside = document.createElement("button");
  outside.textContent = "Outside canvas";
  document.body.append(canvas, outside);
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit,
    fonts,
    presentation: "software",
  });
  const { root, sliders } = sliderFixture();
  environment.mount(root);
  const changes = [];
  sliders[0].onFocusEvent((event) => {
    changes.push(event.focused);
  });
  const check = (condition, message) => {
    if (!condition) throw new Error(`Canvas focus: ${message}`);
  };
  try {
    canvas.focus();
    check(
      source.getComputedStyle(canvas).outlineStyle === "solid",
      "host indicator without a widget",
    );
    sliders[0].focus();
    check(document.activeElement === canvas, "semantic focus targets canvas");
    check(
      source.getComputedStyle(canvas).outlineStyle === "none",
      "widget indicator replaces host outline",
    );
    outside.focus();
    check(changes.join(",") === "true,false", "native blur reaches semantic widget");
    check(
      source.getComputedStyle(canvas).outlineStyle === "solid",
      "native blur restores host outline",
    );
    sliders[0].focus();
    check(changes.join(",") === "true,false,true", "semantic refocus after native blur");
    canvas.style.setProperty("--host-value", "preserved");
    environment.dispose();
    check(canvas.style.outlineStyle === "solid", "dispose restores outline style");
    check(
      canvas.style.getPropertyPriority("outline-style") === "important",
      "dispose restores outline priority",
    );
    check(
      canvas.style.outlineWidth === "2px" && canvas.style.outlineColor === "red",
      "preserves outline width and color",
    );
    check(
      canvas.style.getPropertyValue("--host-value") === "preserved",
      "preserves unrelated style changes",
    );
    check(canvas.tabIndex === -1, "restores host tabindex");
    return true;
  } finally {
    environment.dispose();
    canvas.remove();
    outside.remove();
  }
}

export async function mountCanvasCheckboxFixture(owner) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document } = owner;
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "position:fixed;left:20px;top:20px;width:120px;height:48px;z-index:2147483647";
  document.body.append(canvas);
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit,
    fonts,
    presentation: "software",
  });
  const fixture = checkboxFixture();
  environment.mount(fixture.root);
  let cancel = false;
  fixture.bare.onClick(() => (cancel ? { type: "prevent-default" } : { type: "ignored" }));
  return {
    ...fixture,
    states: () =>
      [fixture.bare, fixture.label].map((widget) => ({
        checked: widget.isChecked(),
        semantic: widget.state.semantics.checked,
      })),
    cancel(value) {
      cancel = value;
    },
    geometry: () =>
      [fixture.bare, fixture.label].map((widget) => {
        const rect = widget.rect(),
          parent = fixture.root.rect();
        return {
          left: rect.left - parent.left,
          top: rect.top - parent.top,
          width: rect.width,
          height: rect.height,
        };
      }),
    dispose() {
      environment.dispose();
      canvas.remove();
    },
  };
}

export async function mountCanvasRadioFixture(owner, multipleChecked = false) {
  const { kit, fonts } = await loadCanvasAssets(owner);
  const { document, source } = owner;
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "position:fixed;left:20px;top:20px;width:80px;height:80px;z-index:2147483647";
  document.body.append(canvas);
  const environment = createFixtureCanvasEnvironment(owner, canvas, {
    kit,
    fonts,
    presentation: "software",
  });
  const fixture = radioFixture(multipleChecked);
  const changes = [];
  let focused = -1;
  const keyTrace = [];
  const traceKey = (event) =>
    keyTrace.push({
      key: event.key,
      target: event.target.tagName,
      prevented: event.defaultPrevented,
    });
  source.addEventListener("keydown", traceKey, true);
  fixture.radios.forEach((radio, index) => {
    radio.onChange((checked) => changes.push({ index, checked }));
    radio.onFocusEvent((event) => {
      if (event.focused) focused = index;
      else if (focused === index) focused = -1;
    });
  });
  environment.mount(fixture.root);
  return {
    ...fixture,
    changes,
    keyTrace,
    focus: () => focused,
    states: () =>
      fixture.radios.map((radio) => ({
        checked: radio.isChecked(),
        semantic: radio.state.semantics.checked,
      })),
    dispose() {
      source.removeEventListener("keydown", traceKey, true);
      environment.dispose();
      canvas.remove();
    },
  };
}
