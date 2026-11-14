import type { createVfsFs } from "../../lib/emscripten-vfs-fs.ts";
import {
  installWorkerGlobal,
  workerGlobal,
  workerText,
  workerConcat,
  workerMessage,
  workerStack,
  sendWorkerMessage,
  eventSurface,
  workerPixelCanvas,
  evaluateWorkerScript,
} from "./worker-host-values.ts";
// ScummVM's worker-only Emscripten host. Browser compatibility objects remain
// inside this platform adapter; the app worker exchanges only typed values and
// an opaque rendering capability.

import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";
import { createLegacyScriptProcessor } from "./legacy-worker-script-processor.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";

const noop = () => {};
const AUDIO_SAMPLE_RATE = 44100;
let audioDriver: ReturnType<typeof createLegacyScriptProcessor> | null = null;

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
  });
  return canvas;
}

function fakeAudioContext() {
  return {
    sampleRate: AUDIO_SAMPLE_RATE,
    state: "running",
    currentTime: 0,
    destination: {},
    listener: {},
    createScriptProcessor(bufferSize: number, _inputChannels: number, outputChannels: number) {
      const driver = createLegacyScriptProcessor({
        sampleRate: AUDIO_SAMPLE_RATE,
        bufferSize,
        outputChannels,
        onError: (error) => {
          sendWorkerMessage({
            type: "err",
            text: workerConcat("audio onaudioprocess: ", workerMessage(error) || error),
          });
        },
        onFrame: (planar) => {
          sendWorkerMessage(
            { type: "audio", sampleRate: AUDIO_SAMPLE_RATE, bufferSize, channels: planar },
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
    close: () => Promise.resolve(),
  };
}

function inputEvent(kind: string, data: ScummInput) {
  return createLegacyWorkerInputEvent(kind, data, { view: workerGlobal("window"), detail: "one" });
}
declare const scummCanvasCapability: unique symbol;
export interface ScummCanvasTransfer {
  readonly width: number;
  readonly height: number;
}
export interface ScummCanvasCapability {
  readonly [scummCanvasCapability]: true;
}
export interface ScummMountNode {
  readonly name: string;
  readonly mode: number;
}
export type ScummMountPoint = object;
export interface ScummMountDriver {
  mount(point: ScummMountPoint): ScummMountNode;
}
type ScummMountFs = Parameters<typeof createVfsFs>[0];
export interface ScummFileSystem extends ScummMountFs {
  mkdir(path: string): void;
  createDataFile(
    directory: string,
    name: string,
    data: Uint8Array,
    canRead: boolean,
    canWrite: boolean,
  ): void;
  mount(
    driver: ScummMountDriver,
    options: Readonly<Record<string, string | number | boolean | null>>,
    path: string,
  ): void;
  readonly filesystems: { readonly IDBFS: ScummMountDriver };
  addRunDependency(name: string): void;
  removeRunDependency(name: string): void;
  syncfs(populate: boolean, callback: (error?: Error) => void): void;
  analyzePath(path: string): { readonly exists: boolean };
  writeFile(path: string, data: string | Uint8Array): void;
  readFile(path: string, options: { readonly encoding: "utf8" }): string;
}
export interface ScummRuntime {
  readonly FS: ScummFileSystem;
}
export interface ScummModuleConfig {
  readonly canvas: ScummCanvasCapability;
  readonly arguments: readonly string[];
  readonly locateFile: (path: string) => string;
  readonly preRun: () => void;
  readonly print: (text: string) => void;
  readonly printErr: (text: string) => void;
  readonly setStatus: () => void;
  readonly monitorRunDependencies: () => void;
  readonly quit: (status: number, error: Error) => never;
  FS?: ScummFileSystem;
  addRunDependency?: (name: string) => void;
  removeRunDependency?: (name: string) => void;
}
export type ScummModuleFactory = (config: ScummModuleConfig) => Promise<ScummRuntime>;
export interface ScummInput {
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
  readonly deltaY?: number;
}
export interface ScummWorkerHost {
  /** `onCommit` fires once per turn in which the engine drew — the surface
   *  commit a display-paced host needs (the engine cannot be asked to post it). */
  canvas(value: ScummCanvasTransfer, onCommit?: () => void): ScummCanvasCapability;
  loadModule(base: string): Promise<ScummModuleFactory>;
  dispatchInput(data: ScummInput): void;
  stopAudio(): void;
}

export function installScummWorkerHost(): ScummWorkerHost {
  let surface: ReturnType<typeof stubCanvas> | null = null;
  if (typeof XMLHttpRequest === "undefined")
    installWorkerGlobal("XMLHttpRequest", FetchXmlHttpRequest);
  if (typeof OffscreenCanvas === "undefined")
    installWorkerGlobal("OffscreenCanvas", SoftwareCanvas);
  const Canvas = typeof OffscreenCanvas === "undefined" ? SoftwareCanvas : OffscreenCanvas;
  const screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
  installWorkerGlobal("screen", screen);
  const document = eventSurface({
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: unknown) =>
      workerText(tag).toLowerCase() === "canvas"
        ? stubCanvas(new Canvas(1, 1))
        : { style: {}, addEventListener: noop, getContext: () => null },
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
  const window = eventSurface({
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    screen,
    document,
    location: { href: "", hash: "", search: "" },
    requestAnimationFrame: (callback: (time: number) => void) =>
      setTimeout(() => {
        callback(performance.now());
      }, 16),
    cancelAnimationFrame: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  });
  installWorkerGlobal("window", window);
  installWorkerGlobal("document", document);
  installWorkerGlobal("AudioContext", fakeAudioContext);
  installWorkerGlobal("webkitAudioContext", fakeAudioContext);
  self.addEventListener("error", (event) => {
    sendWorkerMessage({
      type: "err",
      text:
        "UNCAUGHT: " +
        (event.message || "") +
        " @ " +
        (event.filename || "") +
        ":" +
        workerText(event.lineno || "") +
        "\n" +
        workerConcat("", workerStack(event.error) || ""),
    });
  });
  return {
    canvas(value, onCommit) {
      surface = stubCanvas(workerPixelCanvas(value));
      if (onCommit) watchCanvasCommits(surface, onCommit);
      // Opaque producer handle; the retained admitted canvas stays the same object.
      return surface as unknown as ScummCanvasCapability;
    },
    async loadModule(base) {
      const url = base + "vendor/scummvm/scummvm.js";
      const importScripts = workerGlobal("importScripts");
      if (typeof importScripts === "function") {
        Reflect.apply(importScripts, undefined, [url]);
        const factory = workerGlobal("createScummVMModule");
        if (!isScummFactory(factory))
          throw new TypeError("ScummVM bundle did not publish its factory");
        return factory;
      }
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Failed to load ScummVM: ${String(response.status)}`);
      const factory = evaluateWorkerScript(
        (await response.text()) + "\nreturn createScummVMModule;",
        ["module", "process"],
        [undefined, undefined],
        self,
      );
      if (!isScummFactory(factory))
        throw new TypeError("ScummVM bundle did not return its factory");
      return factory;
    },
    dispatchInput(data) {
      if (!surface) return;
      const x = data.fx != null ? Math.round(data.fx * surface.width) : data.x || 0;
      const y = data.fy != null ? Math.round(data.fy * surface.height) : data.y || 0;
      const event = inputEvent(data.kind, { ...data, x, y });
      const target = data.ev === "key" ? window : data.kind === "mouseup" ? document : surface;
      target.dispatchEvent(event);
    },
    stopAudio() {
      audioDriver?.stop();
      audioDriver = null;
    },
  };
}

/** The pinned MODULARIZE export follows ScummModuleConfig/ScummRuntime;
 * retain the actual factory and its returned Promise identities. */
function isScummFactory(value: unknown): value is ScummModuleFactory {
  return typeof value === "function";
}
