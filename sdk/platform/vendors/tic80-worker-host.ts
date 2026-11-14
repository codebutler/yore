// TIC-80's worker-only browser compatibility host.
//
// The official TIC-80 Emscripten bundle is a classic script and expects a
// browser-shaped global surface even when it runs in a dedicated Worker. Keep
// that native compatibility layer here; the app worker below exchanges only
// typed values and capability handles with it.

import type { WorkerWebGL, WorkerSurfaceValue } from "../renderer/worker-surface-contract.ts";
import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { NativeWorkerWebGLCanvas } from "../native/webgl/worker-canvas.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";
import { createLegacyScriptProcessor } from "./legacy-worker-script-processor.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";

const noop = () => {};
const AUDIO_SAMPLE_RATE = 44100;
let audioDriver: ReturnType<typeof createLegacyScriptProcessor> | null = null;
interface GuestFileSystem extends Tic80FileSystem {
  mount(type: unknown, options: unknown, path: string): unknown;
}
interface GuestScope {
  Module?: { pauseMainLoop?: () => void };
  FS?: GuestFileSystem;
  specialHTMLTargets?: Record<string, unknown>;
  importScripts?: (...urls: string[]) => void;
  window?: unknown;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
}
const guest = globalThis as unknown as GuestScope;
function audioError(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  // Retain the guest error protocol's historical concatenation of arbitrary thrown values.
  // oxlint-disable-next-line typescript/restrict-plus-operands
  return "audio: " + (message || error);
}

function eventSurface<T extends object>(extra: T) {
  const events = new EventTarget();
  return Object.assign(events, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    ...extra,
  });
}

function fakeAudioContext() {
  const sampleRate = AUDIO_SAMPLE_RATE;
  return {
    sampleRate,
    state: "running",
    currentTime: 0,
    destination: {},
    listener: {},
    createScriptProcessor(bufferSize: number, _inputChannels: number, outputChannels: number) {
      const driver = createLegacyScriptProcessor({
        sampleRate,
        bufferSize,
        outputChannels,
        onError: (error) => {
          guest.postMessage({
            type: "err",
            text: audioError(error),
          });
        },
        onFrame: (planar) => {
          guest.postMessage(
            { type: "audio", sampleRate, bufferSize, channels: planar },
            planar.map((samples) => samples.buffer),
          );
        },
      });
      audioDriver = driver;
      return driver.node;
    },
    createBuffer: (channels: number, length: number, rate: number) => ({
      numberOfChannels: channels,
      length,
      sampleRate: rate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource: () => ({ connect: noop, start: noop, stop: noop, buffer: null }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function inputEvent(kind: string, data: Tic80Input) {
  return createLegacyWorkerInputEvent(kind, data, { view: guest.window, detail: "one" });
}
declare const tic80CanvasCapability: unique symbol;
export interface Tic80CanvasCapability {
  readonly [tic80CanvasCapability]: true;
}
export interface Tic80CanvasTransfer {
  readonly width: number;
  readonly height: number;
}

export interface Tic80Input {
  readonly ev: "mouse" | "key";
  readonly kind: string;
  readonly x?: number;
  readonly y?: number;
  readonly fx?: number;
  readonly fy?: number;
  readonly dx?: number;
  readonly dy?: number;
  readonly button?: number;
  readonly buttons?: number;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly key?: string;
  readonly code?: string;
  readonly keyCode?: number;
  readonly charCode?: number;
  readonly location?: number;
  readonly repeat?: boolean;
}

/** Convert normalized canvas coordinates the host sends into TIC-80 pixels. */
export function tic80InputPoint(
  data: Pick<Tic80Input, "fx" | "fy" | "x" | "y">,
  width: number,
  height: number,
): { readonly x: number; readonly y: number } {
  return {
    x: data.fx != null ? Math.round(data.fx * width) : data.x || 0,
    y: data.fy != null ? Math.round(data.fy * height) : data.y || 0,
  };
}

export interface Tic80ModuleConfig {
  readonly canvas: Tic80CanvasCapability;
  readonly arguments: readonly string[];
  readonly locateFile: (path: string) => string;
  readonly showAddPopup: (callback: (value: null, error: null) => void) => void;
  readonly print: (text: string) => void;
  readonly printErr: (text: string) => void;
  readonly setStatus: () => void;
  readonly monitorRunDependencies: () => void;
  readonly onRuntimeInitialized: () => void;
}

/** The VFS driver is opaque to the vendor adapter; only its identity crosses. */
export type Tic80MountDriver = object;

/** The small Emscripten FS surface needed to build TIC-80's live mount. */
export interface Tic80FsNode {
  [key: string]: unknown;
  readonly id?: number;
  name: string;
  mode: number;
  parent: Tic80FsNode | null;
  vfsRel?: string;
}
export interface Tic80FileSystem {
  createNode(parent: Tic80FsNode | null, name: string, mode: number, dev: number): Tic80FsNode;
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
  ErrnoError: new (errno: number) => Error;
}

export interface Tic80WorkerHost {
  /** `onCommit` fires once per turn in which the engine drew — the surface
   *  commit a display-paced host needs (the engine cannot be asked to post it). */
  canvas(value: Tic80CanvasTransfer, onCommit?: () => void): Promise<Tic80CanvasCapability>;
  loadModule(base: string, config: Tic80ModuleConfig): Promise<void>;
  mountLiveFileSystem(factory: (fileSystem: Tic80FileSystem) => Tic80MountDriver): void;
  dispatchInput(data: Tic80Input): void;
  stopAudio(): void;
}

export function installTic80WorkerHost(): Tic80WorkerHost {
  let surface: OffscreenCanvas | SoftwareCanvas | NativeWorkerWebGLCanvas | null = null;
  const currentSurface = () => {
    if (!surface) throw new Error("TIC-80 canvas is not installed");
    return surface;
  };
  let persistDir: string | null = null;
  let webglView: WorkerWebGL | null = null;
  if (typeof XMLHttpRequest === "undefined")
    Object.assign(self, { XMLHttpRequest: FetchXmlHttpRequest });
  if (typeof OffscreenCanvas === "undefined")
    Object.assign(self, { OffscreenCanvas: SoftwareCanvas });

  const screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
  Object.assign(self, { screen });
  const document = eventSurface({
    getElementById: (id: string) => (id === "canvas" || id === "tic80-canvas" ? surface : null),
    querySelector: (selector: string) =>
      selector === "canvas" || selector === "#canvas" || selector === "#tic80-canvas"
        ? surface
        : null,
    querySelectorAll: () => [],
    getElementsByClassName: () => [mkElement()],
    getElementsByTagName: () => [mkElement()],
    createElement: () => mkElement(),
    createElementNS: () => mkElement(),
    documentElement: { style: {} },
    body: { style: {} },
    hidden: false,
    visibilityState: "visible",
    hasFocus: () => true,
    cookie: "",
    exitPointerLock: noop,
    exitFullscreen: noop,
    fullscreenElement: null,
    pointerLockElement: null,
  });
  Object.assign(self, { document });
  const window = eventSurface({
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    screen,
    document,
    location: { href: "", hash: "", search: "" },
    requestAnimationFrame: (callback: (timestamp: number) => void) =>
      setTimeout(() => {
        callback(performance.now());
      }, 16),
    cancelAnimationFrame: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  });
  Object.assign(self, {
    window,
    AudioContext: fakeAudioContext,
    webkitAudioContext: fakeAudioContext,
  });

  self.addEventListener("error", (event) => {
    const message = event.message || "";
    if (
      message.includes("unwind") ||
      event.error === "unwind" ||
      message.includes("XMLHttpRequest")
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  });
  // Capture the original prototype method; the wrapper below supplies the actual XHR receiver.
  // oxlint-disable-next-line typescript/unbound-method
  const xhrOpen = XMLHttpRequest.prototype.open as (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) => unknown;
  Object.assign(XMLHttpRequest.prototype, {
    open: function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      if (typeof url === "string" && url.includes("/api?fn="))
        return xhrOpen.call(this, method, "data:text/plain,", ...rest);
      return xhrOpen.call(this, method, url, ...rest);
    },
  });

  return {
    async canvas(value, onCommit) {
      // The Canvas transfer bridge owns this descriptor or transferred browser canvas.
      const transferred = value as WorkerSurfaceValue;
      if ("type" in transferred && transferred.type === "native-webgl-surface") {
        const { openPlatformWorkerWebGL } = await import("../webgl-worker.ts");
        webglView = await openPlatformWorkerWebGL(transferred, { alpha: false, antialias: false });
        if (!webglView) throw new Error("TIC-80 requires a WebGL worker surface");
        Object.assign(self, { WebGLRenderingContext: webglView.gl.constructor });
        Object.assign(window, { WebGLRenderingContext: webglView.gl.constructor });
        surface = new NativeWorkerWebGLCanvas(webglView);
        if (onCommit)
          watchCanvasCommits(surface, () => {
            if (webglView?.commit()) {
              onCommit();
            }
          });
      } else {
        surface =
          "type" in transferred ? new SoftwareCanvas(value.width, value.height) : transferred;
        if (onCommit) watchCanvasCommits(surface, onCommit);
      }
      Object.assign(surface, { id: "canvas" });
      const style: unknown = Reflect.get(surface, "style");
      if (!style) Object.assign(surface, { style: {} });
      Object.assign(surface, {
        getBoundingClientRect: () => ({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          width: currentSurface().width,
          height: currentSurface().height,
          right: currentSurface().width,
          bottom: currentSurface().height,
        }),
      });
      Object.defineProperty(surface, "clientWidth", {
        get: () => currentSurface().width,
        configurable: true,
      });
      Object.defineProperty(surface, "clientHeight", {
        get: () => currentSurface().height,
        configurable: true,
      });
      return surface as unknown as Tic80CanvasCapability;
    },
    async loadModule(base, config) {
      Object.assign(self, { Module: config });
      const url = base + "vendor/tic80/tic80.js";
      if (typeof guest.importScripts === "function") guest.importScripts(url);
      else {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Failed to load TIC-80: ${String(response.status)}`);
        // Execute only the fixed vendored classic bundle with its expected worker environment.
        // oxlint-disable-next-line typescript/no-implied-eval
        const initialize = new Function(
          "module",
          "process",
          "var Module=self.Module;\n" +
            (await response.text()) +
            "\nself.Module=Module;self.FS=FS;",
        ) as (this: typeof globalThis, module: undefined, process: undefined) => unknown;
        initialize.call(self, undefined, undefined);
      }
      if (guest.specialHTMLTargets)
        for (const key of ["#canvas", "canvas", "#tic80-canvas", "tic80-canvas"])
          guest.specialHTMLTargets[key] = surface;
    },
    mountLiveFileSystem(factory) {
      const vmFS = guest.FS;
      if (!vmFS) throw new Error("TIC-80 filesystem is not initialized");
      const origMount = vmFS.mount.bind(vmFS);
      const driver = factory(vmFS);
      vmFS.mount = (type, options, path) => {
        if (path && path !== "/" && !persistDir) {
          persistDir = path.replace(/\/+$/, "");
          return origMount(driver, {}, path);
        }
        return origMount(type, options, path);
      };
    },
    dispatchInput(data) {
      if (!surface) return;
      const { x, y } = tic80InputPoint(data, surface.width, surface.height);
      const event = inputEvent(data.kind, { ...data, x, y });
      const target = data.ev === "key" ? window : data.kind === "mouseup" ? document : surface;
      target.dispatchEvent(event);
      // SDL2 derives SDL_TEXTINPUT from `keypress`, not `keydown`. Keep the
      // second event for printable keys so console typing and cart text input
      // retain the classic worker behavior.
      if (data.ev === "key" && data.kind === "keydown" && data.key?.length === 1) {
        const charCode = data.charCode || data.key.charCodeAt(0);
        const keypress = inputEvent("keypress", { ...data, charCode });
        window.dispatchEvent(keypress);
      }
    },
    stopAudio() {
      audioDriver?.stop();
      audioDriver = null;
      guest.Module?.pauseMainLoop?.();
      webglView?.dispose();
      webglView = null;
    },
  };
}

function mkElement() {
  return {
    style: {},
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: noop,
    getContext: () => null,
    setAttribute: noop,
    appendChild: noop,
    click: noop,
  };
}
