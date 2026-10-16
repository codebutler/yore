// ClassiCube's worker-only browser compatibility host.
//
// The vendored web client is a MODULARIZE'd Emscripten factory whose interop
// library reaches for `window`, `document`, `navigator`, IndexedDB (its saved
// worlds and options) and a 2D canvas (launcher text). Running it in a worker
// means supplying exactly those, here: WebGL comes from the transferred
// canvas (an OffscreenCanvas in a browser, the ANGLE bridge on native),
// persistence from a snapshot IndexedDB the session seeds from the desktop's
// files, and text from the worker's own 2D canvas (or CanvasKit on native).
// The app side exchanges only plain values with it.

/* eslint-disable */
// @ts-nocheck — compatibility adapter for the vendored ClassiCube build.

import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { NativeWorkerWebGLCanvas } from "../native/webgl/worker-canvas.ts";
import { installSoftwareTextRaster, SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";
import { createSnapshotIndexedDB, type SnapshotRecord } from "./snapshot-indexeddb.ts";

const noop = () => {};

function eventSurface(extra) {
  const events = new EventTarget();
  return Object.assign(events, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    ...extra,
  });
}

function element() {
  return {
    style: {},
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    appendChild: noop,
    removeChild: noop,
    focus: noop,
    blur: noop,
    click: noop,
  };
}

declare const classicubeCanvasCapability: unique symbol;
export interface ClassicubeCanvasCapability {
  readonly [classicubeCanvasCapability]: true;
}
export interface ClassicubeCanvasTransfer {
  readonly width: number;
  readonly height: number;
}

/** What the worker asks the session to do on the desktop's side. */
export type ClassicubeRequest =
  | { readonly type: "pointer-lock"; readonly locked: boolean }
  | { readonly type: "dialog"; readonly title: string; readonly message: string }
  | { readonly type: "open-url"; readonly url: string }
  | { readonly type: "title"; readonly title: string };

export interface ClassicubeHostOptions {
  /** The site root: vendor files and fonts load from under it. */
  readonly root: string;
  /** Saved files, keyed by ClassiCube's own paths ("/classicube/maps/x.cw"). */
  readonly records: Map<string, SnapshotRecord>;
  /** A saved file changed (`null`: deleted). */
  onStore(key: string, record: SnapshotRecord | null): void;
  /** The client asked for something only the desktop can do. */
  onRequest(request: ClassicubeRequest): void;
}

export interface ClassicubeModuleConfig {
  canvas: ClassicubeCanvasCapability;
  print(text: string): void;
  printErr(text: string): void;
  setStatus(text: string): void;
  onAbort(what: unknown): void;
}

export interface ClassicubeWorkerHost {
  /** `onCommit` fires once per turn in which the client drew. */
  canvas(
    value: ClassicubeCanvasTransfer,
    onCommit?: () => void,
  ): Promise<ClassicubeCanvasCapability>;
  loadModule(config: ClassicubeModuleConfig): Promise<void>;
  dispatchInput(data: { readonly ev: "mouse" | "key"; readonly kind: string }): void;
  /** The surface's box changed: the drawing buffer follows and the client is told. */
  resize(width: number, height: number): void;
  /** The desktop granted or ended pointer lock. */
  pointerLock(locked: boolean): void;
  stop(): void;
}

export async function installClassicubeWorkerHost(
  options: ClassicubeHostOptions,
): Promise<ClassicubeWorkerHost> {
  let surface = null;
  let webglView = null;
  let module = null;
  if (typeof XMLHttpRequest === "undefined") self.XMLHttpRequest = FetchXmlHttpRequest;
  // A Bun worker has no location; the interop reads its protocol.
  if (!self.location)
    Object.defineProperty(self, "location", {
      configurable: true,
      value: { href: options.root, protocol: new URL(options.root).protocol, hash: "", search: "" },
    });
  // A browser worker draws launcher text on its own OffscreenCanvas. A native
  // worker has none: software canvases with CanvasKit text instead.
  const textCanvas =
    typeof OffscreenCanvas === "undefined"
      ? await (async () => {
          const { loadKitTextRaster } = await import("./kit-text-raster.ts");
          installSoftwareTextRaster(await loadKitTextRaster(options.root));
          return () => new SoftwareCanvas(1, 1);
        })()
      : () => new OffscreenCanvas(1, 1);

  const screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
  self.screen = screen;
  self.document = eventSurface({
    getElementById: (id) => (id === "canvas" ? surface : null),
    querySelector: (selector) => (selector === "#canvas" || selector === "canvas" ? surface : null),
    querySelectorAll: () => [],
    createElement: (tag) =>
      String(tag).toLowerCase() === "canvas"
        ? Object.assign(textCanvas(), { style: {} })
        : element(),
    documentElement: { style: {} },
    body: element(),
    hidden: false,
    visibilityState: "visible",
    hasFocus: () => true,
    get title() {
      return "";
    },
    set title(title) {
      options.onRequest({ type: "title", title: String(title) });
    },
    pointerLockElement: null,
    exitPointerLock: () => options.onRequest({ type: "pointer-lock", locked: false }),
    fullscreenElement: null,
    exitFullscreen: noop,
  });
  // The interop reads both `window.X` and bare `X`, so the worker global is
  // the window (keyboard and resize listeners land on it as on a page).
  self.window = self;
  const indexedDB = createSnapshotIndexedDB({
    records: options.records,
    onChange: options.onStore,
  });
  for (const [name, value] of Object.entries({
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    indexedDB,
    alert: (text) => {
      const [title, ...rest] = String(text).split("\n\n");
      options.onRequest({ type: "dialog", title, message: rest.join("\n\n") });
    },
    open: (url) => options.onRequest({ type: "open-url", url: String(url) }),
    getSelection: () => ({ toString: () => "" }),
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  }))
    Object.defineProperty(self, name, { value, configurable: true, writable: true });
  if (typeof self.requestAnimationFrame !== "function") {
    self.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);
    self.cancelAnimationFrame = clearTimeout;
  }
  // No AudioContext: the client's sounds are downloaded from its own site,
  // which the desktop does not reach, so audio initialisation reports an
  // error and the client plays silently (as it does on the page).
  delete self.AudioContext;

  return {
    async canvas(value, onCommit) {
      if (value.type === "native-webgl-surface") {
        const { openPlatformWorkerWebGL } = await import("../webgl-worker.ts");
        webglView = await openPlatformWorkerWebGL(value, { alpha: false, antialias: false });
        if (!webglView) throw new Error("ClassiCube requires a WebGL worker surface");
        self.WebGLRenderingContext = webglView.gl.constructor;
        surface = new NativeWorkerWebGLCanvas(webglView);
        if (onCommit)
          watchCanvasCommits(surface, () => {
            if (webglView?.commit()) onCommit();
          });
      } else {
        surface = value;
        if (onCommit) watchCanvasCommits(surface, onCommit);
      }
      surface.id = "canvas";
      if (!surface.style) surface.style = {};
      surface.getBoundingClientRect = () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: surface.width,
        height: surface.height,
        right: surface.width,
        bottom: surface.height,
      });
      for (const [name, dimension] of [
        ["clientWidth", "width"],
        ["clientHeight", "height"],
      ])
        Object.defineProperty(surface, name, {
          get: () => surface[dimension],
          configurable: true,
        });
      surface.requestPointerLock = () => options.onRequest({ type: "pointer-lock", locked: true });
      surface.focus = noop;
      return surface;
    },
    async loadModule(config) {
      const url = new URL("vendor/classicube/ClassiCube.js", options.root).href;
      let factory;
      if (typeof importScripts === "function") {
        importScripts(url);
        factory = self.createClassiCube;
      } else {
        // Bun's worker looks like Node to the glue; without `process` it
        // takes its worker branch and fetches the wasm like a browser.
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Failed to load ClassiCube: ${response.status}`);
        factory = new Function(
          "module",
          "process",
          (await response.text()) + "\nreturn createClassiCube;",
        ).call(self, undefined, undefined);
      }
      module = await factory({
        ...config,
        ccTexturePackUrl: new URL("vendor/classicube/default.zip", options.root).href,
        locateFile: (path) => new URL(`vendor/classicube/${path}`, options.root).href,
      });
    },
    dispatchInput(data) {
      if (!surface) return;
      const x = data.fx != null ? Math.round(data.fx * surface.width) : 0;
      const y = data.fy != null ? Math.round(data.fy * surface.height) : 0;
      const event = createLegacyWorkerInputEvent(
        data.kind,
        { ...data, x, y },
        { view: self.window, detail: "reported", offsets: true, wheel: "delta-mode" },
      );
      const target = data.ev === "key" || data.kind === "wheel" ? self.window : surface;
      target.dispatchEvent(event);
      if (
        data.ev === "key" &&
        data.kind === "keydown" &&
        data.key?.length === 1 &&
        !data.ctrl &&
        !data.meta
      )
        self.window.dispatchEvent(
          createLegacyWorkerInputEvent(
            "keypress",
            data,
            { view: self.window, detail: "reported" },
            data.key.charCodeAt(0),
          ),
        );
    },
    resize(width, height) {
      if (!surface || width < 1 || height < 1) return;
      if (surface.width === width && surface.height === height) return;
      surface.width = width;
      surface.height = height;
      self.window.dispatchEvent(new Event("resize"));
    },
    pointerLock(locked) {
      self.document.pointerLockElement = locked ? surface : null;
      self.document.dispatchEvent(new Event("pointerlockchange"));
    },
    stop() {
      module?.pauseMainLoop?.();
      webglView?.dispose();
      webglView = null;
    },
  };
}
