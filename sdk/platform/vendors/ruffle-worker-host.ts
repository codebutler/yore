// Ruffle's worker-only host: runs the vendored Ruffle core (its wasm-bindgen
// web build, without ruffle.js's custom element and page UI) in a worker.
// The core expects a page: a container element it appends its own <canvas>
// to, DOM listeners on that canvas and on the window, an AudioContext,
// localStorage for SharedObjects, and a 2D canvas for device fonts. Here the
// container and the few elements it makes are small stand-ins, its <canvas>
// IS the transferred canvas (an OffscreenCanvas in a browser, the ANGLE
// bridge on native), sound leaves as PCM (scheduled-audio-context.ts),
// SharedObjects are a Storage the session seeds from and saves to the
// desktop's files, and the session's input arrives as DOM-shaped events.

/* eslint-disable */
// @ts-nocheck — compatibility adapter for the vendored Ruffle core.

import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { NativeWorkerWebGLCanvas } from "../native/webgl/worker-canvas.ts";
import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";
import { createScheduledAudioContextClass } from "./scheduled-audio-context.ts";

/** The core chunk and its wasm: the vanilla build (no wasm extensions), which
 *  every host's engine runs. */
const CORE_CHUNK = "vendor/ruffle/core.ruffle.99037c3e46986c91597b.js";
const CORE_WASM = "vendor/ruffle/2ff4ebe4b64161970b9a.wasm";

/** What the player reports to the session. */
export type RuffleEvent =
  | { readonly type: "loaded" }
  | { readonly type: "panic"; readonly message: string }
  | { readonly type: "storage"; readonly key: string; readonly value: string | null };

export interface RuffleHostOptions {
  readonly root: string;
  /** Device pixels per CSS pixel, and the canvas's size in CSS pixels. */
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  /** SharedObjects, as Ruffle keys them in localStorage. */
  readonly storage: ReadonlyMap<string, string>;
  onEvent(event: RuffleEvent): void;
  onPcm(sampleRate: number, channels: Float32Array[]): void;
  log?(text: string): void;
}

export interface RuffleWorkerHost {
  canvas(value: unknown, onCommit: () => void): Promise<unknown>;
  /** Plays `swf` (a movie's bytes) called `name`. */
  load(swf: Uint8Array, name: string): Promise<void>;
  play(): void;
  pause(): void;
  setVolume(volume: number): void;
  dispatchInput(data: { readonly ev: "mouse" | "key"; readonly kind: string }): void;
  resize(width: number, height: number): void;
  stop(): void;
}

const noop = () => {};

function styleObject() {
  const style = {
    setProperty(name, value) {
      style[name] = value;
    },
    removeProperty(name) {
      delete style[name];
    },
    getPropertyValue: (name) => style[name] ?? "",
  };
  return style;
}

/** The DOM surface the core uses on the elements it holds. */
function nodeLike(target, document) {
  return Object.assign(target, {
    style: target.style ?? styleObject(),
    parentElement: null,
    children: [],
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    append(...children) {
      for (const child of children) this.appendChild(child);
    },
    removeChild(child) {
      this.children = this.children.filter((node) => node !== child);
      child.parentElement = null;
      return child;
    },
    remove() {
      this.parentElement?.removeChild(this);
    },
    contains(node) {
      for (let at = node; at; at = at.parentElement) if (at === this) return true;
      return false;
    },
    getRootNode: () => document,
    setAttribute: noop,
    setAttributeNS: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    focus: noop,
    blur: noop,
    click: noop,
    select: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    setPointerCapture: noop,
    releasePointerCapture: noop,
  });
}

export async function installRuffleWorkerHost(
  options: RuffleHostOptions,
): Promise<RuffleWorkerHost> {
  const log = options.log ?? noop;
  // The core reports through the console; under the debug trace those
  // reports reach the session too.
  if (options.log)
    for (const level of ["log", "info", "warn", "error"]) {
      const original = console[level].bind(console);
      console[level] = (...args) => {
        original(...args);
        log(`${level}: ${args.map(String).join(" ")}`);
      };
    }
  let surface = null;
  let webglView = null;
  let handle = null;
  let builderClass = null;
  let cssWidth = options.width;
  let cssHeight = options.height;
  const elements = new WeakSet();

  if (!self.location)
    Object.defineProperty(self, "location", {
      configurable: true,
      value: {
        href: options.root,
        origin: new URL(options.root).origin,
        protocol: new URL(options.root).protocol,
        host: "",
        hostname: "",
        hash: "",
        search: "",
        pathname: "/",
      },
    });

  // Device fonts are measured and drawn on 2D canvases the core makes.
  const kit =
    typeof OffscreenCanvas === "undefined"
      ? await (await import("./kit-offscreen-canvas.ts")).loadKitCanvasRuntime(options.root)
      : null;
  const Offscreen = kit ? kit.OffscreenCanvas : OffscreenCanvas;

  const document = new EventTarget();
  if (options.log) {
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, ...rest) {
      const name =
        this === self
          ? "window"
          : this === document
            ? "document"
            : this === surface
              ? "canvas"
              : (this.tagName ?? "?");
      log(`listen ${name} ${type}`);
      return add.call(this, type, ...rest);
    };
  }
  const element = (tag) => {
    const made =
      String(tag).toLowerCase() === "canvas"
        ? nodeLike(new Offscreen(1, 1), document)
        : nodeLike(new EventTarget(), document);
    made.tagName = String(tag).toUpperCase();
    elements.add(made);
    return made;
  };
  const container = element("div");
  const body = element("body");
  body.appendChild(container);
  Object.assign(document, {
    body,
    documentElement: element("html"),
    baseURI: options.root,
    hidden: false,
    visibilityState: "visible",
    activeElement: null,
    fullscreenElement: null,
    pointerLockElement: null,
    createElement: element,
    createElementNS: (_ns, tag) => element(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    hasFocus: () => true,
    execCommand: () => false,
    exitFullscreen: noop,
    getElementById: () => null,
  });

  // SharedObjects: a Storage over the session's snapshot.
  const stored = new Map(options.storage);
  const localStorage = {
    get length() {
      return stored.size;
    },
    key: (index) => [...stored.keys()][index] ?? null,
    getItem: (key) => stored.get(String(key)) ?? null,
    setItem(key, value) {
      stored.set(String(key), String(value));
      options.onEvent({ type: "storage", key: String(key), value: String(value) });
    },
    removeItem(key) {
      if (stored.delete(String(key)))
        options.onEvent({ type: "storage", key: String(key), value: null });
    },
    clear() {
      for (const key of [...stored.keys()]) this.removeItem(key);
    },
  };

  // What the core tests with instanceof: the stand-ins must pass.
  const is = (test) => ({ [Symbol.hasInstance]: test });
  const isElement = (value) => elements.has(value) || value === surface;
  self.window = self;
  for (const [name, value] of Object.entries({
    document,
    localStorage,
    devicePixelRatio: options.scale,
    innerWidth: 1920,
    innerHeight: 1080,
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 },
    AudioContext: createScheduledAudioContextClass({ onPcm: options.onPcm }),
    webkitAudioContext: undefined,
    Window: is((value) => value === self),
    Node: is(isElement),
    Element: is(isElement),
    HTMLElement: is(isElement),
    HTMLCanvasElement: is(
      (value) => value === surface || (elements.has(value) && value.tagName === "CANVAS"),
    ),
    HTMLDocument: is((value) => value === document),
    Document: is((value) => value === document),
    ShadowRoot: is(() => false),
    HTMLInputElement: is(() => false),
    HTMLTextAreaElement: is(() => false),
    HTMLAnchorElement: is(() => false),
    HTMLButtonElement: is(() => false),
    HTMLFormElement: is(() => false),
    WorkerGlobalScope: self.WorkerGlobalScope ?? is(() => false),
    confirm: () => false,
    alert: (text) => log(`alert: ${text}`),
    open: () => null,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => styleObject(),
  }))
    Object.defineProperty(self, name, { value, configurable: true, writable: true });
  // The core asks WebGPU first when the worker offers it; the desktop draws
  // through WebGL (setPreferredRenderer), so offer none.
  if (self.navigator && "gpu" in self.navigator)
    Object.defineProperty(self.navigator, "gpu", { value: undefined, configurable: true });
  if (!self.navigator.getGamepads)
    Object.defineProperty(self.navigator, "getGamepads", { value: () => [], configurable: true });
  if (typeof self.requestAnimationFrame !== "function") {
    self.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);
    self.cancelAnimationFrame = clearTimeout;
  }
  let frameRequests = 0;
  const requestFrame = self.requestAnimationFrame.bind(self);
  self.requestAnimationFrame = (callback) => {
    frameRequests++;
    return requestFrame(callback);
  };

  async function loadCore() {
    // The chunk is a webpack chunk: give it the four runtime helpers it uses.
    const source = await (await fetch(new URL(CORE_CHUNK, options.root))).text();
    const chunks = [];
    self.webpackChunkruffle_selfhosted = chunks;
    new Function("module", "process", source).call(self, undefined, undefined);
    const modules = Object.assign({}, ...chunks.map((chunk) => chunk[1]));
    const cache = {};
    const require = (id) => {
      if (cache[id]) return cache[id].exports;
      const module = (cache[id] = { exports: {} });
      modules[id](module, module.exports, require);
      return module.exports;
    };
    require.d = (exports, getters) => {
      for (const key in getters)
        if (!Object.prototype.hasOwnProperty.call(exports, key))
          Object.defineProperty(exports, key, { enumerable: true, get: getters[key] });
    };
    require.r = (exports) => Object.defineProperty(exports, "__esModule", { value: true });
    require.g = globalThis;
    require.b = options.root;
    const entry = Object.keys(modules).find((id) =>
      modules[id].toString().includes("RuffleHandle"),
    );
    const core = require(entry);
    const wasm = await (await fetch(new URL(CORE_WASM, options.root))).arrayBuffer();
    await core.default({ module_or_path: wasm });
    return core.RuffleInstanceBuilder;
  }

  // The JavaScript player the core calls back.
  const player = {
    onCallbackAvailable: noop,
    getObjectId: () => "yore-flash",
    setMetadata: () => options.onEvent({ type: "loaded" }),
    panic: (error) => options.onEvent({ type: "panic", message: String(error?.message ?? error) }),
    displayMessage: (message) => log(`message: ${message}`),
    displayUnsupportedVideo: () => log("unsupported video"),
    displayRootMovieDownloadFailedMessage: () =>
      options.onEvent({ type: "panic", message: "The movie could not be read." }),
    displayRestoredFromBfcacheMessage: noop,
    displayClipboardModal: noop,
    openVirtualKeyboard: noop,
    closeVirtualKeyboard: noop,
    isVirtualKeyboardFocused: () => false,
    setFullscreen: noop,
    suppressContextMenu: () => true,
    callExternalInterface: () => undefined,
    callFSCommand: () => false,
  };

  function sizeSurface() {
    if (!surface) return;
    for (const [name, value] of [
      ["clientWidth", cssWidth],
      ["clientHeight", cssHeight],
      ["offsetWidth", cssWidth],
      ["offsetHeight", cssHeight],
    ]) {
      Object.defineProperty(surface, name, { value, configurable: true });
      Object.defineProperty(container, name, { value, configurable: true });
    }
    const rect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: cssWidth,
      height: cssHeight,
      right: cssWidth,
      bottom: cssHeight,
    });
    surface.getBoundingClientRect = rect;
    container.getBoundingClientRect = rect;
  }

  return {
    async canvas(value, onCommit) {
      if (value.type === "native-webgl-surface") {
        const { openPlatformWorkerWebGL } = await import("../webgl-worker.ts");
        webglView = await openPlatformWorkerWebGL(value, { alpha: false, antialias: true });
        if (!webglView) throw new Error("Flash requires a WebGL worker surface");
        self.WebGLRenderingContext = webglView.gl.constructor;
        surface = new NativeWorkerWebGLCanvas(webglView);
        watchCanvasCommits(surface, () => {
          if (webglView?.commit()) onCommit();
        });
      } else {
        surface = value;
        watchCanvasCommits(surface, onCommit);
      }
      nodeLike(surface, document);
      surface.tagName = "CANVAS";
      sizeSurface();
      // The core makes its own <canvas>; it is given this one.
      const make = document.createElement;
      document.createElement = (tag) =>
        String(tag).toLowerCase() === "canvas" && !surface.parentElement ? surface : make(tag);
      builderClass = await loadCore();
      return surface;
    },
    async load(swf, name) {
      handle?.destroy();
      handle = null;
      const builder = new builderClass();
      builder.setPreferredRenderer("webgl");
      builder.setAllowNetworking("none");
      builder.setOpenUrlMode("deny");
      builder.setShowMenu(false);
      builder.setLetterbox("on");
      builder.setBackgroundColor(0x000000);
      builder.setVolume(1);
      handle = await builder.build(container, player);
      log(`renderer: ${handle.renderer_name()}`);
      setTimeout(
        () => log(`canvas ${surface.width}x${surface.height} for ${cssWidth}x${cssHeight} css`),
        5000,
      );
      handle.load_data(swf, {}, name);
      // ruffle.js's autoplay: the core waits for play().
      handle.play();
      setTimeout(
        () => log(`playing: ${handle?.is_playing()}, frames asked: ${frameRequests}`),
        2000,
      );
    },
    play() {
      handle?.play();
    },
    pause() {
      handle?.pause();
    },
    setVolume(volume) {
      handle?.set_volume(volume);
    },
    dispatchInput(data) {
      if (!surface) return;
      const x = data.fx != null ? data.fx * cssWidth : 0;
      const y = data.fy != null ? data.fy * cssHeight : 0;
      const kind = data.kind.startsWith("mouse")
        ? data.kind.replace("mouse", "pointer")
        : data.kind;
      const event = createLegacyWorkerInputEvent(
        kind,
        { ...data, x, y },
        { view: self, detail: "reported", offsets: true, wheel: "delta-mode" },
      );
      Object.assign(event, {
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        isComposing: false,
      });
      if (data.ev === "key") {
        log(`key ${kind} ${data.key} ${data.code}`);
        self.dispatchEvent(event);
        document.dispatchEvent(event);
      } else {
        // The stand-ins do not bubble: what a press on the canvas reaches on
        // a page (focus, then the container's own pointerdown) is sent here.
        if (kind === "pointerdown") {
          surface.dispatchEvent(new Event("focus"));
          container.dispatchEvent(Object.assign(new Event("focusin"), { relatedTarget: null }));
        }
        surface.dispatchEvent(event);
        if (kind === "pointerdown")
          container.dispatchEvent(
            createLegacyWorkerInputEvent(
              kind,
              { ...data, x, y },
              { view: self, detail: "reported", offsets: true },
            ),
          );
      }
    },
    resize(width, height) {
      log(`resize ${width}x${height}`);
      if (width < 1 || height < 1) return;
      cssWidth = width;
      cssHeight = height;
      sizeSurface();
      self.dispatchEvent(new Event("resize"));
    },
    stop() {
      try {
        handle?.destroy();
      } catch {}
      handle = null;
      webglView?.dispose();
      webglView = null;
    },
  };
}
