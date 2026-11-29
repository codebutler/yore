// Software-rendered SDL2 Emscripten worker host. This is the renderer/platform boundary
// for the worker-only SDL compatibility surface; the app worker deals in an
// opaque canvas capability and input values rather than manufacturing host
// objects itself.

import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import {
  createLegacyWorkerInputEvent,
  type LegacyWorkerInputValues,
} from "./legacy-worker-input-event.ts";
import { createLegacyScriptProcessor } from "./legacy-worker-script-processor.ts";

// Worker-only transport, independent of the DOM Window.postMessage overloads.
const worker = globalThis as unknown as {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
};

const noop = () => {};

function styleStub() {
  return {
    setProperty: noop,
    removeProperty: noop,
    getPropertyValue: () => "",
    cursor: "",
    width: "",
    height: "",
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

function wrapCanvas(surface: OffscreenCanvas | SoftwareCanvas) {
  const oldId: unknown = Reflect.get(surface, "id");
  const wrapped = Object.assign(surface, {
    id: oldId || "canvas",
    style: styleStub(),
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      x: 0,
      y: 0,
      width: surface.width,
      height: surface.height,
      right: surface.width,
      bottom: surface.height,
    }),
  });
  Object.defineProperty(surface, "clientWidth", {
    get: () => surface.width,
    configurable: true,
  });
  Object.defineProperty(surface, "clientHeight", {
    get: () => surface.height,
    configurable: true,
  });
  const ownerDocument: unknown = Reflect.get(globalThis, "document");
  return Object.assign(wrapped, {
    setAttribute: noop,
    getAttribute: () => null,
    focus: noop,
    blur: noop,
    parentNode: null,
    ownerDocument,
    requestPointerLock: noop,
    requestFullscreen: () => Promise.resolve(),
    toDataURL: () => "data:,",
  });
}

let audioDriver: ReturnType<typeof createLegacyScriptProcessor> | null = null;

function audioError(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  // The legacy worker error protocol uses JavaScript string coercion, including guest objects.
  // oxlint-disable-next-line typescript/restrict-plus-operands
  return "audio onaudioprocess: " + (message || error);
}

function legacyFaultSuffix(value: unknown): string {
  // Match the guest error envelope's legacy concatenation (including a throwing Symbol).
  // oxlint-disable-next-line typescript/restrict-plus-operands
  return "" + value;
}

function fakeAudioContext(dropSilent = true) {
  const sampleRate = 44100;
  const started = performance.now();
  return {
    sampleRate,
    state: "running",
    get currentTime() {
      return (performance.now() - started) / 1000;
    },
    destination: {},
    listener: {},
    createScriptProcessor(bufferSize: number, _inputChannels: number, outputChannels: number) {
      const driver = createLegacyScriptProcessor({
        sampleRate,
        bufferSize,
        outputChannels,
        dropSilent,
        onError: (error) => {
          worker.postMessage({
            type: "err",
            text: audioError(error),
          });
        },
        onFrame: (planar) => {
          worker.postMessage(
            { type: "audio", sampleRate, bufferSize, channels: planar },
            planar.map((samples) => samples.buffer),
          );
        },
      });
      audioDriver = driver;
      return driver.node;
    },
    createBuffer(channels: number, length: number, rate: number) {
      const planar = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        getChannelData: (channel: number) => planar[channel],
      };
    },
    createBufferSource: () => ({ connect: noop, start: noop, stop: noop, buffer: null }),
    createGain: () => ({ connect: noop, disconnect: noop, gain: { value: 1 } }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => {
      audioDriver?.stop();
      audioDriver = null;
      return Promise.resolve();
    },
  };
}

function inputEvent(kind: string, data: LegacyWorkerInputValues, charCode?: number) {
  return createLegacyWorkerInputEvent(
    kind,
    data,
    {
      view: globalThis,
      detail: "reported",
      offsets: true,
      wheel: "delta",
      modifierState: "reported",
    },
    charCode,
  );
}
declare const sdlCanvasCapability: unique symbol;
export interface SdlCanvasTransfer {
  readonly width: number;
  readonly height: number;
  readonly type?: "native-pixel-surface";
}

export interface SdlCanvasCapability {
  readonly [sdlCanvasCapability]: true;
}

export interface SdlWorkerHost {
  /** `onCommit` fires once per turn in which the engine drew — the surface
   *  commit a display-paced host needs (the engine cannot be asked to post it). */
  canvas(value: SdlCanvasTransfer | null | undefined, onCommit?: () => void): SdlCanvasCapability;
  dispatchInput(
    data: LegacyWorkerInputValues & {
      readonly ev: "mouse" | "key";
      readonly kind: string;
      readonly fx?: number;
      readonly fy?: number;
    },
  ): void;
  stopAudio(): void;
}

export function installSdlWorkerHost(
  options: { keyboardTarget?: "canvas" | "window"; dropSilent?: boolean } = {},
): SdlWorkerHost {
  const surfaces = new Map<ReturnType<typeof wrapCanvas>, ReturnType<typeof wrapCanvas>>();
  if (typeof OffscreenCanvas === "undefined")
    Object.assign(globalThis, { OffscreenCanvas: SoftwareCanvas });
  self.addEventListener("error", (event) => {
    try {
      const fault = event.error as { stack?: unknown } | null;
      worker.postMessage({
        type: "err",
        text:
          "UNCAUGHT: " +
          (event.message || "") +
          " @ " +
          (event.filename || "") +
          ":" +
          String(event.lineno || "") +
          "\n" +
          legacyFaultSuffix((fault && fault.stack) || ""),
      });
    } catch {}
  });
  Object.assign(globalThis, {
    window: globalThis,
    scrollX: 0,
    scrollY: 0,
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 },
  });
  const document = eventSurface({
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: unknown) =>
      String(tag).toLowerCase() === "canvas"
        ? wrapCanvas(new OffscreenCanvas(1, 1))
        : { style: styleStub(), addEventListener: noop, getContext: () => null },
    documentElement: { style: {} },
    body: { style: {} },
    hidden: false,
    visibilityState: "visible",
    hasFocus: () => true,
    exitPointerLock: noop,
    exitFullscreen: noop,
    fullscreenElement: null,
    pointerLockElement: null,
  });
  Object.assign(self, {
    document,
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  });
  const AudioContext = function () {
    return fakeAudioContext(options.dropSilent ?? true);
  };
  Object.assign(self, { AudioContext, webkitAudioContext: AudioContext });
  if (typeof self.requestAnimationFrame !== "function") {
    Object.assign(self, {
      requestAnimationFrame: (callback: (timestamp: number) => void) =>
        setTimeout(() => {
          callback(performance.now());
        }, 16),
      cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => {
        clearTimeout(id);
      },
    });
  }

  return {
    canvas(value, onCommit) {
      const surface = wrapCanvas(
        value?.type === "native-pixel-surface"
          ? new SoftwareCanvas(value.width, value.height)
          : (value as OffscreenCanvas | null | undefined) || new OffscreenCanvas(640, 480),
      );
      if (value && onCommit) watchCanvasCommits(surface, onCommit);
      surfaces.set(surface, surface);
      // The capability is deliberately opaque outside this worker adapter.
      return surface as unknown as SdlCanvasCapability;
    },
    dispatchInput(data) {
      const surface = surfaces.values().next().value;
      if (!surface) return;
      const x = data.fx != null ? Math.round(data.fx * surface.width) : data.x || 0;
      const y = data.fy != null ? Math.round(data.fy * surface.height) : data.y || 0;
      const event = inputEvent(data.kind, { ...data, x, y });
      const target =
        data.ev === "key" && options.keyboardTarget === "window"
          ? self
          : data.kind === "mouseup"
            ? document
            : surface;
      target.dispatchEvent(event);
      if (
        data.ev === "key" &&
        data.kind === "keydown" &&
        typeof data.key === "string" &&
        data.key.length === 1 &&
        !data.ctrl &&
        !data.meta
      ) {
        target.dispatchEvent(inputEvent("keypress", data, data.key.charCodeAt(0)));
      }
    },
    stopAudio() {
      audioDriver?.stop();
      audioDriver = null;
    },
  };
}
