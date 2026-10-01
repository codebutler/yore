// ScummVM's worker-only Emscripten host. Browser compatibility objects remain
// inside this platform adapter; the app worker exchanges only typed values and
// an opaque rendering capability.

/* eslint-disable */
// @ts-nocheck — native compatibility adapter for the vendored SDL build.

import { watchCanvasCommits } from "../../../worker-canvas-commits.ts";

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
      const channels = Math.max(1, outputChannels | 0);
      const node = { onaudioprocess: null, connect: noop, disconnect: noop, bufferSize };
      const period = Math.max(4, (bufferSize / AUDIO_SAMPLE_RATE) * 1000);
      const timer = setInterval(() => {
        if (!node.onaudioprocess) return;
        const planar = Array.from({ length: channels }, () => new Float32Array(bufferSize));
        const outputBuffer = {
          numberOfChannels: channels,
          length: bufferSize,
          sampleRate: AUDIO_SAMPLE_RATE,
          getChannelData: (channel) => planar[channel],
        };
        try {
          node.onaudioprocess({ outputBuffer, playbackTime: 0 });
        } catch (error) {
          self.postMessage({
            type: "err",
            text: "audio onaudioprocess: " + (error?.message || error),
          });
          return;
        }
        const transfer = planar.map((samples) => samples.buffer);
        self.postMessage(
          { type: "audio", sampleRate: AUDIO_SAMPLE_RATE, bufferSize, channels: planar },
          transfer,
        );
      }, period);
      audioDriver = { stop: () => clearInterval(timer) };
      return node;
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

function inputEvent(type, data) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    clientX: data.x || 0,
    clientY: data.y || 0,
    screenX: data.x || 0,
    screenY: data.y || 0,
    pageX: data.x || 0,
    pageY: data.y || 0,
    movementX: data.dx || 0,
    movementY: data.dy || 0,
    button: data.button || 0,
    buttons: data.buttons || 0,
    ctrlKey: !!data.ctrl,
    shiftKey: !!data.shift,
    altKey: !!data.alt,
    metaKey: !!data.meta,
    detail: 1,
    view: self.window,
    relatedTarget: null,
    key: data.key,
    code: data.code,
    keyCode: data.keyCode || 0,
    which: data.keyCode || 0,
    charCode: data.charCode || 0,
    location: data.location || 0,
    repeat: !!data.repeat,
    preventDefault: noop,
    stopPropagation: noop,
    getModifierState: () => false,
  });
  return event;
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
  loadModule(base: string): ScummModuleFactory;
  dispatchInput(data: ScummInput): void;
  stopAudio(): void;
}

export function installScummWorkerHost(): ScummWorkerHost {
  let surface = null;
  self.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
  self.document = eventSurface({
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, addEventListener: noop, getContext: () => null }),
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
      surface = stubCanvas(value);
      if (onCommit) watchCanvasCommits(surface, onCommit);
      return surface;
    },
    loadModule(base) {
      importScripts(base + "vendor/scummvm/scummvm.js");
      return self.createScummVMModule;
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
