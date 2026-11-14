import type { createVfsFs } from "../../lib/emscripten-vfs-fs.ts";
import { workerStack, workerConcat } from "./worker-host-values.ts";
// DOSBox's worker-only Emscripten/js-dos host. The DOM-shaped compatibility
// surface is intentionally confined below the platform boundary; the app
// worker exchanges only a canvas capability, input values, and engine events.

import type { LegacyWorkerInputValues } from "./legacy-worker-input-event.ts";
import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";

const noop = () => {};
function installGlobal(name: string, value: unknown): void {
  if (!Reflect.set(globalThis, name, value)) throw new TypeError(`Cannot install DOSBox ${name}`);
}
function sendGuest(message: unknown, transfer?: readonly Transferable[]): void {
  const send: unknown = Reflect.get(globalThis, "postMessage");
  if (typeof send !== "function") throw new TypeError("DOSBox worker has no postMessage");
  Reflect.apply(send, globalThis, [message, transfer]);
}
function stackText(error: unknown): string {
  return workerConcat("", workerStack(error) || "");
}
function canvasSurface(value: unknown): OffscreenCanvas | SoftwareCanvas {
  if (
    value instanceof SoftwareCanvas ||
    (typeof OffscreenCanvas !== "undefined" && value instanceof OffscreenCanvas)
  )
    return value;
  if (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "native-pixel-surface" &&
    "width" in value &&
    typeof value.width === "number" &&
    "height" in value &&
    typeof value.height === "number"
  )
    return new SoftwareCanvas(value.width, value.height);
  throw new TypeError("DOSBox requires a transferred canvas or native pixel surface");
}
function isDosboxCommand(value: unknown): value is DosboxCommandInterface {
  return (
    typeof value === "object" &&
    value !== null &&
    "ready" in value &&
    typeof value.ready === "function" &&
    "on" in value &&
    typeof value.on === "function" &&
    "shell" in value &&
    typeof value.shell === "function" &&
    "exit" in value &&
    typeof value.exit === "function"
  );
}

function styleStub() {
  return {
    setProperty: noop,
    removeProperty: noop,
    getPropertyValue: () => "",
    cursor: "",
    width: "",
    height: "",
    cssText: "",
  };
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

function stubCanvas(surface: OffscreenCanvas | SoftwareCanvas) {
  const previousStyle: unknown = Reflect.get(surface, "style");
  const style =
    typeof previousStyle === "object" &&
    previousStyle !== null &&
    "setProperty" in previousStyle &&
    typeof previousStyle.setProperty === "function"
      ? previousStyle
      : styleStub();
  Object.assign(surface, {
    style,
    getBoundingClientRect: () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: surface.width,
      height: surface.height,
      right: surface.width,
      bottom: surface.height,
    }),
  });
  for (const property of ["clientWidth", "clientHeight"])
    Object.defineProperty(surface, property, {
      get: () => (property === "clientWidth" ? surface.width : surface.height),
      configurable: true,
    });
  const canvas = Object.assign(surface, {
    requestPointerLock: noop,
    exitPointerLock: noop,
    requestFullscreen: noop,
    setAttribute: noop,
    getAttribute: () => null,
    addEventListener: surface.addEventListener.bind(surface),
    focus: noop,
    parentElement: null,
    toDataURL: () => "data:,",
  });
  return canvas;
}

const audioT0 = performance.now();

function stubNode<T extends object>(extra: T) {
  return Object.assign(
    { connect: noop, disconnect: noop, gain: { value: 1 }, onended: null },
    extra,
  );
}

function fakeAudioContext() {
  return {
    sampleRate: 44100,
    get state() {
      return "running";
    },
    get currentTime() {
      return (performance.now() - audioT0) / 1000;
    },
    destination: {},
    listener: { setPosition: noop, setOrientation: noop },
    createBuffer(channels: number, length: number, rate: number) {
      const planar = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: (channel: number) => planar[channel],
        _planar: planar,
      };
    },
    createBufferSource() {
      const node = {
        buffer: null as { _planar?: Float32Array[]; sampleRate: number; length: number } | null,
        loop: false,
        onended: null,
        playbackRate: { value: 1 },
        connect: noop,
        disconnect: noop,
        stop: noop,
        start() {
          const buffer = node.buffer;
          if (!buffer?._planar?.length) return;
          const channels = buffer._planar;
          sendGuest(
            { type: "audio", sampleRate: buffer.sampleRate, length: buffer.length, channels },
            channels.map((channel) => channel.buffer),
          );
        },
      };
      return node;
    },
    createGain: () => stubNode({}),
    createPanner: () => stubNode({ setPosition: noop, panningModel: "equalpower" }),
    decodeAudioData(
      _buffer: ArrayBuffer,
      done?: (buffer: {
        numberOfChannels: number;
        length: number;
        sampleRate: number;
        getChannelData(): Float32Array;
      }) => void,
    ) {
      const empty = {
        numberOfChannels: 1,
        length: 0,
        sampleRate: 44100,
        getChannelData: () => new Float32Array(0),
      };
      done?.(empty);
      return Promise.resolve(empty);
    },
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function inputEvent(kind: string, data: LegacyWorkerInputValues, charCode?: number) {
  return createLegacyWorkerInputEvent(
    kind,
    data,
    { view: globalThis, detail: "reported", offsets: true, wheel: "delta-mode" },
    charCode,
  );
}
declare const dosboxCanvasCapability: unique symbol;
export interface DosboxCanvasCapability {
  readonly [dosboxCanvasCapability]: true;
}

/** Value shape received when the page transfers the retained canvas to DOSBox. */
export interface DosboxCanvasTransfer {
  readonly width: number;
  readonly height: number;
}

export interface DosboxMountNode {
  readonly name: string;
  readonly mode: number;
}
export type DosboxMountPoint = object;
export interface DosboxMountDriver {
  mount(point: DosboxMountPoint): DosboxMountNode;
}
export type DosboxMountOptions = Readonly<Record<string, string | number | boolean | null>>;

export interface DosboxFileSystem {
  readonly fs: Parameters<typeof createVfsFs>[0] & {
    mkdir(path: string): void;
    mount(driver: DosboxMountDriver, options: DosboxMountOptions, path: string): void;
  };
  extract(url: string): Promise<void>;
  createFile(path: string, bytes: Uint8Array): void;
}

export interface DosboxCommandInterface {
  ready(
    callback: (
      fs: DosboxFileSystem,
      main: (args: string[]) => DosboxCommandInterface | PromiseLike<DosboxCommandInterface>,
    ) => unknown,
  ): Promise<unknown>;
  on(event: "title", handler: (title: string) => void): void;
  shell(command: string): void;
  exit(): void;
}

export interface DosboxLoaderOptions {
  readonly wdosboxUrl: string;
  readonly onprogress: () => void;
  readonly log: () => void;
  readonly onerror: (message: string) => void;
}

export type DosboxLoader = (
  canvas: DosboxCanvasCapability,
  options: DosboxLoaderOptions,
) => DosboxCommandInterface;

export interface DosboxWorkerHost {
  /** `onCommit` fires once per turn in which the engine drew — the surface
   *  commit a display-paced host needs (the engine cannot be asked to post it). */
  canvas(value: DosboxCanvasTransfer, onCommit?: () => void): DosboxCanvasCapability;
  loadDos(base: string): Promise<DosboxLoader>;
  dispatchInput(
    data: LegacyWorkerInputValues & {
      readonly ev: "mouse" | "key";
      readonly kind: string;
      readonly fx?: number;
      readonly fy?: number;
    },
  ): void;
}

export function installDosboxWorkerHost(): DosboxWorkerHost {
  const surfaces = new Set<ReturnType<typeof stubCanvas>>();
  const originalPost: unknown = Reflect.get(globalThis, "postMessage");
  if (typeof originalPost !== "function") throw new TypeError("DOSBox worker has no postMessage");
  const postMessage = (message: unknown, options?: unknown): void => {
    Reflect.apply(originalPost, globalThis, [message, options]);
  };
  self.addEventListener("error", (event) => {
    sendGuest({
      type: "err",
      text:
        "UNCAUGHT: " +
        (event.message || "") +
        " @ " +
        (event.filename || "") +
        ":" +
        String(event.lineno || "") +
        "\n" +
        stackText(event.error),
    });
  });
  installGlobal("window", globalThis);
  if (typeof XMLHttpRequest === "undefined") installGlobal("XMLHttpRequest", FetchXmlHttpRequest);
  if (typeof OffscreenCanvas === "undefined") installGlobal("OffscreenCanvas", SoftwareCanvas);
  const Canvas = typeof OffscreenCanvas === "undefined" ? SoftwareCanvas : OffscreenCanvas;
  const navigator: unknown = Reflect.get(globalThis, "navigator");
  if (typeof navigator !== "object" || navigator === null)
    throw new TypeError("DOSBox worker has no navigator");
  if (!("appVersion" in navigator) || typeof navigator.appVersion !== "string")
    Object.defineProperty(navigator, "appVersion", {
      configurable: true,
      value: "Yore native worker",
    });
  installGlobal("screen", { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 });
  if (typeof KeyboardEvent === "undefined")
    installGlobal("KeyboardEvent", {
      DOM_KEY_LOCATION_STANDARD: 0,
      DOM_KEY_LOCATION_LEFT: 1,
      DOM_KEY_LOCATION_RIGHT: 2,
      DOM_KEY_LOCATION_NUMPAD: 3,
    });
  const document = eventSurface({
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: unknown) => {
      if (String(tag).toLowerCase() === "canvas") return stubCanvas(new Canvas(1, 1));
      return { style: styleStub(), addEventListener: noop, getContext: () => null };
    },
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
  installGlobal("document", document);
  Object.assign(globalThis, {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    requestAnimationFrame: (callback: (time: number) => void) =>
      setTimeout(() => {
        callback(performance.now());
      }, 16),
    cancelAnimationFrame: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  });
  installGlobal("AudioContext", fakeAudioContext);
  installGlobal("webkitAudioContext", fakeAudioContext);
  installGlobal("Audio", function () {
    return {
      play: () => Promise.resolve(),
      pause: noop,
      load: noop,
      addEventListener: noop,
      removeEventListener: noop,
      canPlayType: () => "",
      style: styleStub(),
    };
  });

  installGlobal("postMessage", function (message: unknown, options?: unknown) {
    if (typeof options === "string") {
      const event = new MessageEvent("message", { data: message });
      try {
        Object.defineProperty(event, "source", { value: self, configurable: true });
      } catch {}
      setTimeout(() => {
        self.dispatchEvent(event);
      }, 0);
      return;
    }
    postMessage(message, options);
  });

  return {
    canvas(value, onCommit) {
      const surface = stubCanvas(canvasSurface(value));
      if (onCommit) watchCanvasCommits(surface, onCommit);
      surfaces.add(surface);
      // Opaque producer capability: retain the actual admitted canvas identity.
      return surface as unknown as DosboxCanvasCapability;
    },
    async loadDos(base) {
      const url = base + "vendor/dosbox/js-dos.js";
      const importScripts: unknown = Reflect.get(globalThis, "importScripts");
      if (typeof importScripts === "function") Reflect.apply(importScripts, undefined, [url]);
      else {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Failed to load js-dos: ${String(response.status)}`);
        // oxlint-disable-next-line typescript/no-implied-eval -- Execute the pinned same-origin js-dos classic bundle with its original worker receiver and hidden Node markers.
        const load = new Function("module", "process", await response.text());
        Reflect.apply(load, globalThis, [undefined, undefined]);
      }
      const candidate: unknown = Reflect.get(globalThis, "Dos");
      if (typeof candidate !== "function") throw new TypeError("DOSBox bundle did not publish Dos");
      return (canvas, options) => {
        const command: unknown = Reflect.apply(candidate, undefined, [canvas, options]);
        if (!isDosboxCommand(command))
          throw new TypeError("DOSBox loader did not return its command interface");
        return command;
      };
    },
    dispatchInput(data) {
      const surface = surfaces.values().next().value;
      if (!surface) return;
      const x = data.fx != null ? Math.round(data.fx * surface.width) : data.x || 0;
      const y = data.fy != null ? Math.round(data.fy * surface.height) : data.y || 0;
      const event = inputEvent(data.kind, { ...data, x, y });
      if (data.ev === "key") {
        document.dispatchEvent(event);
        if (
          data.kind === "keydown" &&
          typeof data.key === "string" &&
          data.key.length === 1 &&
          !data.ctrl &&
          !data.alt &&
          !data.meta
        ) {
          document.dispatchEvent(inputEvent("keypress", data, data.key.charCodeAt(0)));
        }
      } else {
        surface.dispatchEvent(event);
      }
    },
  };
}
