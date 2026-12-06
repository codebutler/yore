import { expect, test } from "bun:test";

const root = new URL("../../../../", import.meta.url).pathname;

async function runIsolated(source: string) {
  const child = Bun.spawn([process.execPath, "--eval", source], { stdout: "pipe", stderr: "pipe" });
  const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
}

for (const coarse of [true, false]) {
  test(`skia desktop sizes canvas with 100% viewport and gates boot textarea focus when coarse=${String(coarse)}`, async () => {
    await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const coarse = ${JSON.stringify(coarse)};
const module = (path, exports) => mock.module(root + path, () => exports);

let postDrawHook = null;
let editingTargetValue = { caret: { left: 100, top: 200, height: 20 }, composing: false };
const focusCalls = [];

function makeEmitter() {
  const map = new Map();
  return {
    addEventListener(type, fn) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      map.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of map.get(type) ?? []) fn(event);
    },
  };
}

let activeElement = null;
function makeStyle(onSet) {
  const store = {};
  return new Proxy(store, {
    set(target, prop, value) {
      target[prop] = value;
      onSet?.(String(prop), String(value));
      return true;
    },
  });
}

let canvasEl = null;
let fieldEl = null;
const styleWrites = [];
const docEmitter = makeEmitter();
const viewEmitter = makeEmitter();

const view = {
  ...viewEmitter,
  navigator: {},
  requestAnimationFrame: () => 1,
  setTimeout,
  clearTimeout,
  devicePixelRatio: 2,
};

const document = {
  ...docEmitter,
  baseURI: "https://yore.computer/",
  defaultView: view,
  get activeElement() {
    return activeElement;
  },
  pointerLockElement: null,
  exitPointerLock() {},
  body: {
    append(el) {},
  },
  createElement(tag) {
    const emitter = makeEmitter();
    if (tag === "canvas") {
      canvasEl = {
        ...emitter,
        tagName: "CANVAS",
        id: "",
        tabIndex: 0,
        clientWidth: 1032,
        clientHeight: 1244,
        isConnected: true,
        style: makeStyle(),
        setAttribute() {},
        getAttribute: () => null,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1032, height: 1244 }),
        setPointerCapture() {},
        hasPointerCapture: () => false,
        releasePointerCapture() {},
        remove() {},
        focus() {
          activeElement = canvasEl;
          focusCalls.push("canvas");
        },
      };
      activeElement = canvasEl;
      return canvasEl;
    }
    if (tag === "textarea") {
      fieldEl = {
        ...emitter,
        tagName: "TEXTAREA",
        value: "",
        style: makeStyle((k, v) => {
          if (k === "left" || k === "top" || k === "height") styleWrites.push(k + "=" + v);
        }),
        setAttribute() {},
        select() {},
        remove() {},
        focus() {
          activeElement = fieldEl;
          focusCalls.push("field");
        },
      };
      return fieldEl;
    }
    throw new Error("Unexpected tag: " + tag);
  },
};

const stub = async (path, overrides) => {
  const real = await import(root + path);
  module(path, { ...real, ...overrides });
};
await stub("sdk/platform/renderer/dom/canvas-presentation.ts", {
  createBrowserCanvasKitLoader: () => async () => ({}),
  createCanvasPresentation: () => ({
    surface: {},
    gpu: false,
    present() {},
    bufferAge: () => 0,
    gpuTimer: () => null,
    dispose() {},
  }),
});
await stub("sdk/platform/renderer/dom/browser-worker-surfaces.ts", {
  createBrowserWorkerSurfaces: () => ({ dispose() {} }),
});
await stub("sdk/platform/font-assets.ts", {
  loadCoreFontAssets: async () => new Map(),
  requireNativeFontRoles: () => {},
});
await stub("sdk/platform/renderer/skia-text.ts", {
  SkiaText: class {
    fontAssets = new Map();
    fontRevision = 1;
    layoutsSettled() { return Promise.resolve(); }
    dispose() {}
  },
});
await stub("sdk/platform/renderer/skia-layout-thread.ts", {
  preloadLayoutThread: () => () => {},
});
await stub("sdk/platform/renderer/skia-desktop-queries.ts", {
  skiaDesktopBackgroundAt: () => true,
  skiaPointerCursorAt: () => null,
});
await stub("sdk/platform/renderer/dom/browser-ui-services.ts", {
  createBrowserUiServices: () => ({
    services: {
      geometry: {
        read: () => ({ width: canvasEl.clientWidth, height: canvasEl.clientHeight, scale: 2 }),
        subscribe: () => () => {},
      },
      pointer: { coarse: () => coarse },
      preferences: { read: () => ({}) },
      scheduler: { frame: () => () => {}, now: () => 0 },
      fonts: { ready: async () => {} },
      assets: {},
      keyboard: {},
      links: {},
    },
    dispose() {},
  }),
});
await stub("sdk/platform/renderer/skia-desktop-environment.ts", {
  createSkiaDesktopEnvironment: async (opts) => {
    postDrawHook = opts.postDraw;
    return {
      environment: { retirement: { settled: async () => {} } },
      renderer: {
        editingTarget: () => editingTargetValue,
        textInput() {},
        deferFocusedEditorClipboard: () => false,
        hasFocusedRichText: () => false,
      },
      inputRoots: {},
      updateGeometry() {},
      drawNow() {},
      dispose() {},
    };
  },
});

const { createBrowserSkiaDesktop } = await import(root + "sdk/platform/renderer/dom/browser-skia-desktop.ts");
const desktop = await createBrowserSkiaDesktop(document);

// 1. Canvas uses 100% rather than 100vh/100vw so iPad Safari URL bar does not clip the taskbar
assert.equal(canvasEl.style.cssText.includes("width:100%;height:100%"), true);
assert.equal(canvasEl.style.cssText.includes("100vh"), false);

// Attach input handlers (starts focused on canvas)
const detach = desktop.attach({
  pointer: () => true,
  wheel: () => true,
  key: () => null,
  cancelPointer() {},
  blur() {},
  resize(publish) { publish(); },
});
assert.equal(focusCalls.at(-1), "canvas");
focusCalls.length = 0;

// 2. Passive postDraw triggers field.focus only on fine pointers; caret style writes are deduplicated
styleWrites.length = 0;
postDrawHook();
assert.deepEqual(styleWrites, ["left=100px", "top=200px", "height=20px"]);
if (coarse) assert.deepEqual(focusCalls, []);
else assert.deepEqual(focusCalls, ["field"]);

styleWrites.length = 0;
postDrawHook();
assert.deepEqual(styleWrites, []);

// 3. User tap gesture on coarse pointer focuses the hidden textarea for virtual keyboard entry
if (coarse) {
  canvasEl.dispatch("pointerup", {
    type: "pointerup",
    pointerId: 1,
    button: 0,
    buttons: 0,
    isPrimary: true,
    pressure: 0,
    clientX: 110,
    clientY: 210,
    movementX: 0,
    movementY: 0,
    pointerType: "touch",
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
  });
  assert.deepEqual(focusCalls, ["field"]);
}

detach();
await desktop.dispose();
`);
  });
}
