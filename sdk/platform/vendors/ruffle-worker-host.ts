import {
  installWorkerGlobal,
  workerGlobal,
  workerText,
  workerTemplate,
  workerMessage,
  workerRecord,
  evaluateWorkerScript,
  isWorkerNativeWebGLSurface,
  workerDrawingCanvas,
  type WorkerDrawingCanvas,
} from "./worker-host-values.ts";
import { itemAt } from "../../std/array.ts";
import type { LegacyWorkerInputValues } from "./legacy-worker-input-event.ts";
import type { WorkerWebGL } from "../renderer/worker-surface-contract.ts";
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
  onPcm(this: void, sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void;
  log?(this: void, text: string): void;
}

export interface RuffleWorkerHost {
  canvas(value: unknown, onCommit: () => void): Promise<unknown>;
  /** Plays `swf` (a movie's bytes) called `name`. */
  load(swf: Uint8Array, name: string): Promise<void>;
  play(): void;
  pause(): void;
  setVolume(volume: number): void;
  dispatchInput(
    data: LegacyWorkerInputValues & {
      readonly ev: "mouse" | "key";
      readonly kind: string;
      readonly fx?: number;
      readonly fy?: number;
    },
  ): void;
  resize(width: number, height: number): void;
  stop(): void;
}

const noop = () => {};

interface NodeParts {
  style: unknown;
  parentElement: NodeParts | null;
  children: NodeParts[];
  tagName?: string;
  appendChild(child: NodeParts): NodeParts;
  append(...children: NodeParts[]): void;
  removeChild(child: NodeParts): NodeParts;
  remove(): void;
  contains(node: NodeParts | null): boolean;
}
function styleObject() {
  const style: Record<string, unknown> & {
    setProperty(name: string, value: unknown): void;
    removeProperty(name: string): void;
    getPropertyValue(name: string): unknown;
  } = {
    setProperty(name, value) {
      style[name] = value;
    },
    removeProperty(name) {
      if (!Reflect.deleteProperty(style, name)) throw new TypeError(`Cannot remove style ${name}`);
    },
    getPropertyValue: (name) => style[name] ?? "",
  };
  return style;
}
function nodeLike<T extends object>(target: T, document: EventTarget) {
  const currentStyle: unknown = Reflect.get(target, "style");
  const parts: NodeParts = {
    style: currentStyle ?? styleObject(),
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
  };
  return Object.assign(target, parts, {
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
interface RuffleBuilder {
  setPreferredRenderer(value: string): void;
  setAllowNetworking(value: string): void;
  setOpenUrlMode(value: string): void;
  setShowMenu(value: boolean): void;
  setLetterbox(value: string): void;
  setBackgroundColor(value: number): void;
  setVolume(value: number): void;
  build(container: object, player: object): unknown;
}
interface RuffleHandle {
  destroy(): void;
  renderer_name(): unknown;
  load_data(bytes: Uint8Array, parameters: object, name: string): void;
  play(): void;
  pause(): void;
  set_volume(value: number): void;
  is_playing(): boolean;
}
function isRuffleBuilder(value: unknown): value is RuffleBuilder {
  return (
    workerRecord(value) &&
    [
      "setPreferredRenderer",
      "setAllowNetworking",
      "setOpenUrlMode",
      "setShowMenu",
      "setLetterbox",
      "setBackgroundColor",
      "setVolume",
      "build",
    ].every((key) => typeof value[key] === "function")
  );
}
function isRuffleHandle(value: unknown): value is RuffleHandle {
  return (
    workerRecord(value) &&
    ["destroy", "renderer_name", "load_data", "play", "pause", "set_volume", "is_playing"].every(
      (key) => typeof value[key] === "function",
    )
  );
}

export async function installRuffleWorkerHost(
  options: RuffleHostOptions,
): Promise<RuffleWorkerHost> {
  const log = options.log ?? noop;
  // The core reports through the console; under the debug trace those
  // reports reach the session too.
  if (options.log)
    for (const level of ["log", "info", "warn", "error"] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        original(...args);
        log(`${level}: ${args.map(String).join(" ")}`);
      };
    }
  let surface: WorkerDrawingCanvas | null = null;
  const activeSurface = (): WorkerDrawingCanvas => {
    if (!surface) throw new Error("Flash has no canvas");
    return surface;
  };
  let canvasNode: (WorkerDrawingCanvas & ReturnType<typeof nodeLike<object>>) | null = null;
  let webglView: WorkerWebGL | null = null;
  let handle: RuffleHandle | null = null;
  let builderClass: object | null = null;
  let cssWidth = options.width;
  let cssHeight = options.height;
  const elements = new WeakSet();

  if (!workerGlobal("location"))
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
    const add: unknown = Reflect.get(EventTarget.prototype, "addEventListener");
    if (typeof add !== "function") throw new TypeError("EventTarget has no listener installer");
    EventTarget.prototype.addEventListener = function (
      this: EventTarget,
      type: string,
      ...rest: [EventListenerOrEventListenerObject | null, (AddEventListenerOptions | boolean)?]
    ): void {
      const tag: unknown = Reflect.get(this, "tagName");
      const name =
        this === self
          ? "window"
          : this === document
            ? "document"
            : this === surface
              ? "canvas"
              : (tag ?? "?");
      log(`listen ${workerTemplate(name)} ${type}`);
      Reflect.apply(add, this, [type, ...rest]);
    };
  }
  const eventElement = (tag: unknown) => {
    const made = nodeLike(new EventTarget(), document);
    made.tagName = workerText(tag).toUpperCase();
    elements.add(made);
    return made;
  };
  const element = (tag: unknown): ReturnType<typeof nodeLike<object>> => {
    if (workerText(tag).toLowerCase() !== "canvas") return eventElement(tag);
    const made = nodeLike(new Offscreen(1, 1), document);
    made.tagName = workerText(tag).toUpperCase();
    elements.add(made);
    return made;
  };
  const container = eventElement("div");
  const body = eventElement("body");
  body.appendChild(container);
  const domDocument = Object.assign(document, {
    body,
    documentElement: element("html"),
    baseURI: options.root,
    hidden: false,
    visibilityState: "visible",
    activeElement: null,
    fullscreenElement: null,
    pointerLockElement: null,
    createElement: element,
    createElementNS: (_ns: unknown, tag: unknown) => element(tag),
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
    key: (index: number) => itemAt([...stored.keys()], index) ?? null,
    getItem: (key: unknown) => stored.get(workerText(key)) ?? null,
    setItem(key: unknown, value: unknown) {
      stored.set(workerText(key), workerText(value));
      options.onEvent({ type: "storage", key: workerText(key), value: workerText(value) });
    },
    removeItem(key: unknown) {
      if (stored.delete(workerText(key)))
        options.onEvent({ type: "storage", key: workerText(key), value: null });
    },
    clear() {
      const keys = [...stored.keys()];
      for (const key of keys) this.removeItem(key);
    },
  };

  // What the core tests with instanceof: the stand-ins must pass.
  const is = (test: (value: unknown) => boolean) => ({ [Symbol.hasInstance]: test });
  const isElement = (value: unknown) =>
    (workerRecord(value) && elements.has(value)) || value === surface;
  installWorkerGlobal("window", self);
  for (const [name, value] of Object.entries({
    document: domDocument,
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
      (value) =>
        value === surface ||
        (workerRecord(value) && elements.has(value) && value.tagName === "CANVAS"),
    ),
    HTMLDocument: is((value) => value === document),
    Document: is((value) => value === document),
    ShadowRoot: is(() => false),
    HTMLInputElement: is(() => false),
    HTMLTextAreaElement: is(() => false),
    HTMLAnchorElement: is(() => false),
    HTMLButtonElement: is(() => false),
    HTMLFormElement: is(() => false),
    WorkerGlobalScope: workerGlobal("WorkerGlobalScope") ?? is(() => false),
    confirm: () => false,
    alert: (text: unknown) => {
      log(`alert: ${workerTemplate(text)}`);
    },
    open: () => null,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => styleObject(),
  }))
    Object.defineProperty(self, name, { value, configurable: true, writable: true });
  // The core asks WebGPU first when the worker offers it; the desktop draws
  // through WebGL (setPreferredRenderer), so offer none.
  const navigator = workerGlobal("navigator");
  if (!workerRecord(navigator)) throw new TypeError("Flash worker has no navigator");
  if ("gpu" in navigator)
    Object.defineProperty(navigator, "gpu", { value: undefined, configurable: true });
  if (!navigator.getGamepads)
    Object.defineProperty(navigator, "getGamepads", { value: () => [], configurable: true });
  if (typeof self.requestAnimationFrame !== "function") {
    installWorkerGlobal("requestAnimationFrame", (callback: (time: number) => void) =>
      setTimeout(() => {
        callback(performance.now());
      }, 16),
    );
    installWorkerGlobal("cancelAnimationFrame", clearTimeout);
  }
  let frameRequests = 0;
  const requestFrame = workerGlobal("requestAnimationFrame");
  if (typeof requestFrame !== "function")
    throw new TypeError("Flash worker has no frame scheduler");
  installWorkerGlobal("requestAnimationFrame", (callback: (time: number) => void): unknown => {
    frameRequests++;
    const result: unknown = Reflect.apply(requestFrame, self, [callback]);
    return result;
  });

  async function loadCore() {
    // The chunk is a webpack chunk: give it the four runtime helpers it uses.
    const source = await (await fetch(new URL(CORE_CHUNK, options.root))).text();
    const chunks: unknown[] = [];
    installWorkerGlobal("webpackChunkruffle_selfhosted", chunks);
    evaluateWorkerScript(source, ["module", "process"], [undefined, undefined], self);
    const modules: Record<string, unknown> = {};
    for (const chunk of chunks) {
      if (!Array.isArray(chunk)) throw new TypeError("Ruffle core chunk is not a tuple");
      const entries: unknown = chunk[1];
      if (!workerRecord(entries)) throw new TypeError("Ruffle core chunk has no module table");
      Object.assign(modules, entries);
    }
    const cache = new Map<string, { exports: unknown }>();
    const require = (id: string | number): unknown => {
      const key = String(id),
        existing = cache.get(key);
      if (existing) return existing.exports;
      const module: { exports: unknown } = { exports: {} };
      cache.set(key, module);
      const factory = modules[key];
      if (typeof factory !== "function") throw new TypeError(`Ruffle core has no module ${key}`);
      Reflect.apply(factory, modules, [module, module.exports, require]);
      return module.exports;
    };
    Object.assign(require, {
      d: (exports: object, getters: Record<string, () => unknown>) => {
        for (const key in getters)
          if (!Object.prototype.hasOwnProperty.call(exports, key))
            Object.defineProperty(exports, key, { enumerable: true, get: getters[key] });
      },
      r: (exports: object) => Object.defineProperty(exports, "__esModule", { value: true }),
      g: globalThis,
      b: options.root,
    });
    const entry = Object.keys(modules).find((id) => {
      const factory = modules[id];
      return typeof factory === "function" && factory.toString().includes("RuffleHandle");
    });
    if (entry === undefined) throw new Error("Ruffle core has no RuffleHandle module");
    const core = require(entry);
    if (!workerRecord(core)) throw new TypeError("Ruffle core has no exports");
    const initialize = core.default;
    if (typeof initialize !== "function") throw new TypeError("Ruffle core has no initializer");
    const wasm = await (await fetch(new URL(CORE_WASM, options.root))).arrayBuffer();
    await Reflect.apply(initialize, core, [{ module_or_path: wasm }]);
    const constructor = core.RuffleInstanceBuilder;
    if (typeof constructor !== "function")
      throw new TypeError("Ruffle core has no instance builder");
    return constructor;
  }

  // The JavaScript player the core calls back.
  const player = {
    onCallbackAvailable: noop,
    getObjectId: () => "yore-flash",
    setMetadata: () => {
      options.onEvent({ type: "loaded" });
    },
    panic: (error: unknown) => {
      options.onEvent({ type: "panic", message: workerText(workerMessage(error) ?? error) });
    },
    displayMessage: (message: unknown) => {
      log(`message: ${workerTemplate(message)}`);
    },
    displayUnsupportedVideo: () => {
      log("unsupported video");
    },
    displayRootMovieDownloadFailedMessage: () => {
      options.onEvent({ type: "panic", message: "The movie could not be read." });
    },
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
    Object.assign(surface, { getBoundingClientRect: rect });
    Object.assign(container, { getBoundingClientRect: rect });
  }

  return {
    async canvas(value, onCommit) {
      if (isWorkerNativeWebGLSurface(value)) {
        const { openPlatformWorkerWebGL } = await import("../webgl-worker.ts");
        webglView = await openPlatformWorkerWebGL(value, { alpha: false, antialias: true });
        if (!webglView) throw new Error("Flash requires a WebGL worker surface");
        installWorkerGlobal("WebGLRenderingContext", webglView.gl.constructor);
        surface = new NativeWorkerWebGLCanvas(webglView);
        watchCanvasCommits(surface, () => {
          if (webglView?.commit()) onCommit();
        });
      } else {
        surface = workerDrawingCanvas(value);
        watchCanvasCommits(surface, onCommit);
      }
      canvasNode = nodeLike(surface, document);
      canvasNode.tagName = "CANVAS";
      sizeSurface();
      // The core makes its own <canvas>; it is given this one.
      const make = domDocument.createElement;
      domDocument.createElement = (tag: unknown) =>
        workerText(tag).toLowerCase() === "canvas" && canvasNode && !canvasNode.parentElement
          ? canvasNode
          : make(tag);
      builderClass = await loadCore();
      return surface;
    },
    async load(swf, name) {
      handle?.destroy();
      handle = null;
      if (typeof builderClass !== "function") throw new Error("Flash core is not loaded");
      const built: unknown = Reflect.construct(builderClass, []);
      if (!isRuffleBuilder(built))
        throw new TypeError("Ruffle constructor did not create its builder interface");
      const builder = built;
      builder.setPreferredRenderer("webgl");
      builder.setAllowNetworking("none");
      builder.setOpenUrlMode("deny");
      builder.setShowMenu(false);
      builder.setLetterbox("on");
      builder.setBackgroundColor(0x000000);
      builder.setVolume(1);
      const created: unknown = await builder.build(container, player);
      if (!isRuffleHandle(created))
        throw new TypeError("Ruffle builder did not create its handle interface");
      handle = created;
      log(`renderer: ${workerTemplate(handle.renderer_name())}`);
      setTimeout(() => {
        log(
          `canvas ${String(activeSurface().width)}x${String(activeSurface().height)} for ${String(cssWidth)}x${String(cssHeight)} css`,
        );
      }, 5000);
      handle.load_data(swf, {}, name);
      // ruffle.js's autoplay: the core waits for play().
      handle.play();
      setTimeout(() => {
        log(`playing: ${String(handle?.is_playing())}, frames asked: ${String(frameRequests)}`);
      }, 2000);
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
        log(`key ${kind} ${workerTemplate(data.key)} ${workerTemplate(data.code)}`);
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
      log(`resize ${String(width)}x${String(height)}`);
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
