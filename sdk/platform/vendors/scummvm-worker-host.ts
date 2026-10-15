// ScummVM's worker-only Emscripten host. Browser compatibility objects remain
// inside this platform adapter; the app worker exchanges only typed values and
// an opaque rendering capability.

/* eslint-disable */
// @ts-nocheck — native compatibility adapter for the vendored SDL build.

import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";
import { createLegacyScriptProcessor } from "./legacy-worker-script-processor.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";

const noop = () => {};
const AUDIO_SAMPLE_RATE = 44100;
let audioDriver = null;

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

function stubCanvas(surface) {
  if (!surface.style || typeof surface.style.setProperty !== "function")
    surface.style = styleStub();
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
  for (const property of ["clientWidth", "clientHeight"]) {
    Object.defineProperty(surface, property, {
      get: () => (property === "clientWidth" ? surface.width : surface.height),
      configurable: true,
    });
  }
  surface.requestPointerLock = noop;
  surface.exitPointerLock = noop;
  surface.requestFullscreen = noop;
  surface.setAttribute = noop;
  surface.getAttribute = () => null;
  surface.addEventListener = surface.addEventListener?.bind(surface) || noop;
  surface.focus = noop;
  surface.parentElement = null;
  return surface;
}

function eventSurface(extra) {
  const events = new EventTarget();
  return Object.assign(events, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    ...extra,
  });
}

function fakeAudioContext() {
  return {
    sampleRate: AUDIO_SAMPLE_RATE,
    state: "running",
    currentTime: 0,
    destination: {},
    listener: {},
    createScriptProcessor(bufferSize, _inputChannels, outputChannels) {
      const driver = createLegacyScriptProcessor({
        sampleRate: AUDIO_SAMPLE_RATE,
        bufferSize,
        outputChannels,
        onError: (error) =>
          self.postMessage({
            type: "err",
            text: "audio onaudioprocess: " + (error?.message || error),
          }),
        onFrame: (planar) =>
          self.postMessage(
            { type: "audio", sampleRate: AUDIO_SAMPLE_RATE, bufferSize, channels: planar },
            planar.map((samples) => samples.buffer),
          ),
      });
      audioDriver = driver;
      return driver.node;
    },
    createBuffer(channels, length, rate) {
      const planar = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        getChannelData: (channel) => planar[channel],
      };
    },
    createBufferSource: () => ({ connect: noop, start: noop, stop: noop, buffer: null }),
    createGain: () => ({ connect: noop, disconnect: noop, gain: { value: 1 } }),
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function inputEvent(kind, data) {
  return createLegacyWorkerInputEvent(kind, data, { view: self.window, detail: "one" });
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
export interface ScummMountPoint {}
export interface ScummMountDriver {
  mount(point: ScummMountPoint): ScummMountNode;
}
export interface ScummFileSystem {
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
  let surface = null;
  if (typeof XMLHttpRequest === "undefined") self.XMLHttpRequest = FetchXmlHttpRequest;
  if (typeof OffscreenCanvas === "undefined") self.OffscreenCanvas = SoftwareCanvas;
  self.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
  self.document = eventSurface({
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) =>
      String(tag).toLowerCase() === "canvas"
        ? stubCanvas(new OffscreenCanvas(1, 1))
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
  self.window = eventSurface({
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    screen: self.screen,
    document: self.document,
    location: { href: "", hash: "", search: "" },
    requestAnimationFrame: (callback) => setTimeout(() => callback(performance.now()), 16),
    cancelAnimationFrame: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  });
  self.AudioContext = fakeAudioContext;
  self.webkitAudioContext = fakeAudioContext;
  self.addEventListener("error", (event) => {
    self.postMessage({
      type: "err",
      text:
        "UNCAUGHT: " +
        (event.message || "") +
        " @ " +
        (event.filename || "") +
        ":" +
        (event.lineno || "") +
        "\n" +
        ((event.error && event.error.stack) || ""),
    });
  });
  return {
    canvas(value, onCommit) {
      surface = stubCanvas(
        value.type === "native-pixel-surface"
          ? new SoftwareCanvas(value.width, value.height)
          : value,
      );
      if (onCommit) watchCanvasCommits(surface, onCommit);
      return surface;
    },
    async loadModule(base) {
      const url = base + "vendor/scummvm/scummvm.js";
      if (typeof importScripts === "function") {
        importScripts(url);
        return self.createScummVMModule;
      }
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Failed to load ScummVM: ${response.status}`);
      return new Function(
        "module",
        "process",
        (await response.text()) + "\nreturn createScummVMModule;",
      ).call(self, undefined, undefined);
    },
    dispatchInput(data) {
      if (!surface) return;
      const x = data.fx != null ? Math.round(data.fx * surface.width) : data.x || 0;
      const y = data.fy != null ? Math.round(data.fy * surface.height) : data.y || 0;
      const event = inputEvent(data.kind, { ...data, x, y });
      const target =
        data.ev === "key" ? self.window : data.kind === "mouseup" ? self.document : surface;
      target.dispatchEvent(event);
    },
    stopAudio() {
      audioDriver?.stop();
      audioDriver = null;
    },
  };
}
