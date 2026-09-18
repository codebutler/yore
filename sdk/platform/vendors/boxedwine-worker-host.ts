// BoxedWine's worker-only browser compatibility host.
//
// The vendored BoxedWine/Emscripten bundle probes a browser-shaped global
// surface even in a dedicated Worker. Keep those shims and the native vendor
// globals behind this adapter; the app worker exchanges typed values only.

/* eslint-disable */
// @ts-nocheck — native compatibility adapter for the vendored BoxedWine build.

import { watchCanvasCommits } from "../worker-canvas-commits.ts";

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

function makeElement(id, extra) {
  return Object.assign(
    eventSurface({
      id,
      style: {},
      classList: { add: noop, remove: noop, contains: () => false },
      value: "",
      innerHTML: "",
      textContent: "",
      hidden: false,
      checked: false,
      disabled: false,
      width: 800,
      height: 600,
      clientWidth: 800,
      clientHeight: 600,
      offsetWidth: 800,
      offsetHeight: 800,
      getContext: () => null,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        right: 800,
        bottom: 600,
        toJSON: () => ({}),
      }),
      click: noop,
      focus: noop,
      blur: noop,
      appendChild: noop,
      removeChild: noop,
      insertBefore: noop,
      setAttribute: noop,
      getAttribute: () => null,
      remove: noop,
      parentNode: null,
    }),
    extra || {},
  );
}

function wrapCanvas(surface, id) {
  if (!surface.style) surface.style = {};
  if (surface.tabIndex === undefined) surface.tabIndex = -1;
  if (!surface.id) surface.id = id || "canvas";
  if (!surface.addEventListener) {
    const events = new EventTarget();
    surface.addEventListener = events.addEventListener.bind(events);
    surface.removeEventListener = events.removeEventListener.bind(events);
    surface.dispatchEvent = events.dispatchEvent.bind(events);
  }
  if (!surface.getBoundingClientRect) {
    surface.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      x: 0,
      y: 0,
      width: surface.width || 800,
      height: surface.height || 600,
      right: surface.width || 800,
      bottom: surface.height || 600,
      toJSON: () => ({}),
    });
  }
  if (!surface.focus) surface.focus = noop;
  if (!surface.blur) surface.blur = noop;
  if (!surface.toDataURL) surface.toDataURL = () => "";
  if (!surface.parentNode)
    surface.parentNode = {
      appendChild: noop,
      removeChild: noop,
      insertBefore: noop,
      replaceChild: noop,
    };
  return surface;
}

function inputEvent(kind, data, charCode) {
  const event = new Event(kind, { bubbles: true, cancelable: true });
  const modifiers = {
    Shift: !!data.shift,
    Control: !!data.ctrl,
    Alt: !!data.alt,
    Meta: !!data.meta,
  };
  Object.assign(event, {
    clientX: data.x || 0,
    clientY: data.y || 0,
    screenX: data.x || 0,
    screenY: data.y || 0,
    pageX: data.x || 0,
    pageY: data.y || 0,
    offsetX: data.x || 0,
    offsetY: data.y || 0,
    movementX: data.dx || 0,
    movementY: data.dy || 0,
    button: data.button || 0,
    buttons: data.buttons || 0,
    ctrlKey: !!data.ctrl,
    shiftKey: !!data.shift,
    altKey: !!data.alt,
    metaKey: !!data.meta,
    deltaY: data.deltaY || 0,
    detail: 1,
    view: self.window,
    relatedTarget: null,
    key: data.key,
    code: data.code,
    keyCode: charCode != null ? charCode : data.keyCode || 0,
    which: charCode != null ? charCode : data.keyCode || 0,
    charCode: charCode != null ? charCode : data.charCode || 0,
    location: data.location || 0,
    repeat: !!data.repeat,
    getModifierState: (key) => !!modifiers[key],
    preventDefault: noop,
    stopPropagation: noop,
  });
  return event;
}

const elements = {
  status: makeElement("status"),
  progress: makeElement("progress", { value: 0, max: 100 }),
  spinner: makeElement("spinner"),
  dropzone: makeElement("dropzone"),
  output: makeElement("output"),
  canvas: makeElement("canvas"),
  startbtn: makeElement("startbtn"),
  soundToggle: makeElement("soundToggle"),
  "sound-checkbox": makeElement("sound-checkbox"),
  uploadbtn: makeElement("uploadbtn"),
  downloadbtn: makeElement("downloadbtn"),
  showConsole: makeElement("showConsole", { checked: false }),
  pointerLock: makeElement("pointerLock", { checked: false }),
  resize: makeElement("resize", { checked: false }),
  tree: makeElement("tree"),
  items: makeElement("items"),
  message: makeElement("message"),
  selectedItem: makeElement("selectedItem"),
  modalLink: makeElement("modalLink"),
  modalLinkExe: makeElement("modalLinkExe"),
  openModalExeClick: makeElement("openModalExeClick"),
  loadStatus: makeElement("loadStatus"),
};

function queryOne(selector) {
  if (!selector) return null;
  const value = String(selector);
  if (value === "#canvas" || value === "canvas") return elements.canvas;
  if (value.startsWith("#")) return elements[value.slice(1)] || null;
  return null;
}

function fakeAudioContext() {
  const sampleRate = 44100;
  return {
    sampleRate,
    state: "running",
    currentTime: 0,
    destination: {},
    listener: {},
    createScriptProcessor(bufferSize, _inputChannels, outputChannels) {
      const channels = Math.max(1, outputChannels | 0);
      return { onaudioprocess: null, connect: noop, disconnect: noop, bufferSize, channels };
    },
    createGain: () => ({ connect: noop, disconnect: noop, gain: { value: 1 } }),
    createBufferSource: () => ({
      connect: noop,
      disconnect: noop,
      start: noop,
      stop: noop,
      buffer: null,
    }),
    createBuffer: (channels, length, rate) => ({
      numberOfChannels: channels,
      length,
      sampleRate: rate,
      getChannelData: () => new Float32Array(length),
    }),
    decodeAudioData: (buffer, success, failure) => {
      try {
        success?.(buffer);
      } catch (error) {
        failure?.(error);
      }
    },
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

declare const boxedWineCanvasCapability: unique symbol;
export interface BoxedWineCanvasCapability {
  readonly [boxedWineCanvasCapability]: true;
}
export interface BoxedWineCanvasTransfer {
  readonly width: number;
  readonly height: number;
}
export interface BoxedWineInput {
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

export interface BoxedWineModule {
  wasmJitStats?: {
    readonly freshCompiled?: number;
    readonly hits?: number;
    readonly misses?: number;
  };
  wasmJitCache?: { readonly size?: number };
  wasmJitInstalledCache?: { readonly size?: number };
  wasmJitRuntimeGroups?: { readonly size?: number };
  HEAPU8?: Uint8Array;
  yoreJitBatching?: {
    readonly compiledBlocks?: number;
    readonly browserModules?: number;
  };
  bwStrace?: (op: string, args: string, result?: string, dt?: number) => void;
  bwNetSab?: SharedArrayBuffer;
  bwNetReadySab?: SharedArrayBuffer;
  bwNetOnGo?: () => void;
  bwNetHeartbeat?: () => void;
  bwNetDebug?: boolean;
  bwWmSab?: SharedArrayBuffer;
  bwWmOnGo?: () => void;
  bwWmPushWrite?: (bytes: Uint8Array | ArrayBuffer) => void;
  bwWmHeartbeat?: () => void;
  bwWmDebug?: boolean;
  bwAudioSab?: SharedArrayBuffer;
  bwAudioOnGo?: () => void;
  bwAudioHeartbeat?: () => void;
  bwAudioDebug?: boolean;
  bwHostSab?: SharedArrayBuffer;
  bwHostOnGo?: () => void;
  bwOverlaySab?: SharedArrayBuffer;
  bwOverlayOnGo?: () => void;
  bwOverlayHost?: string;
  bwZDriveHost?: string;
  _yore_profile_start?: () => void;
  _yore_profile_stop?: () => void;
  _exit?: (status: number) => void;
}

export interface BoxedWineBootOptions {
  readonly canvas: BoxedWineCanvasCapability;
  readonly vendorBase: string;
  readonly rootZip: string;
  readonly rootZipBytes: Uint8Array | null;
  readonly appZip: string;
  readonly appZipBytes: Uint8Array | null;
  readonly program: string;
  readonly programArgs: string;
  readonly resolution: string;
  readonly sound: boolean;
  readonly wineDebug?: string;
  readonly wineDebugFile?: string;
  readonly onStatus: (message: string) => void;
  onStrace: (op: string, args: string, result?: string, dt?: number) => void;
  readonly onLog: (message: string) => void;
}

export interface BoxedWineWorkerHost {
  /** `onCommit` fires once per turn in which the framed guest drew — the
   *  surface commit a display-paced host needs. */
  canvas(value: BoxedWineCanvasTransfer, onCommit?: () => void): BoxedWineCanvasCapability;
  installBoot(options: BoxedWineBootOptions): void;
  module(): BoxedWineModule;
  heap(): Uint8Array | null;
  readFile(path: string): Uint8Array;
  profile(action: "start" | "stop"): void;
  exit(): void;
  dispatchInput(data: BoxedWineInput): void;
}

export function installBoxedWineWorkerHost(): BoxedWineWorkerHost {
  let liveCanvas = null;
  const screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
  self.screen = screen;
  self.document = eventSurface({
    getElementById: (id) => elements[id] || makeElement(id),
    querySelector: queryOne,
    querySelectorAll: (selector) => {
      const element = queryOne(selector);
      return element ? [element] : [];
    },
    createElement: (tag) => {
      const value = String(tag).toLowerCase();
      if (value === "canvas") return wrapCanvas(new OffscreenCanvas(8, 8), "scratch");
      if (value === "img" || value === "image")
        return makeElement("img", { src: "", onload: null, onerror: null, complete: false });
      if (value === "audio")
        return makeElement("audio", {
          src: "",
          play: () => Promise.resolve(),
          pause: noop,
          load: noop,
        });
      return makeElement(value);
    },
    createElementNS: (_namespace, tag) => self.document.createElement(tag),
    documentElement: { style: {} },
    body: makeElement("body", { appendChild: noop, removeChild: noop, insertBefore: noop }),
    head: makeElement("head"),
    hidden: false,
    visibilityState: "visible",
    hasFocus: () => true,
    cookie: "",
    title: "boxedwine",
    exitPointerLock: noop,
    exitFullscreen: noop,
    fullscreenElement: null,
    pointerLockElement: null,
  });
  const rafTimers = new Map();
  let rafSeq = 1;
  self.requestAnimationFrame = (callback) => {
    const id = rafSeq++;
    rafTimers.set(
      id,
      setTimeout(() => {
        rafTimers.delete(id);
        try {
          callback(performance.now());
        } catch (error) {
          console.error("[boxedwine] rAF callback error", error);
        }
      }, 16),
    );
    return id;
  };
  self.cancelAnimationFrame = (id) => {
    const timer = rafTimers.get(id);
    if (timer != null) clearTimeout(timer);
    rafTimers.delete(id);
  };
  self.window = eventSurface({
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    screen,
    document: self.document,
    location: { href: "http://boxedwine.local/", hash: "", search: "", pathname: "/" },
    requestAnimationFrame: self.requestAnimationFrame.bind(self),
    cancelAnimationFrame: self.cancelAnimationFrame.bind(self),
    matchMedia: () => ({
      matches: false,
      addEventListener: noop,
      removeEventListener: noop,
      addListener: noop,
      removeListener: noop,
    }),
    getComputedStyle: () =>
      new Proxy(
        {},
        { get: (_target, property) => (property === "getPropertyValue" ? () => "" : "") },
      ),
    alert: noop,
    onerror: null,
    setTimeout: self.setTimeout.bind(self),
    clearTimeout: self.clearTimeout.bind(self),
    setInterval: self.setInterval.bind(self),
    clearInterval: self.clearInterval.bind(self),
    performance: self.performance,
  });
  self.alert = noop;
  self.Window = self.Window || function Window() {};
  self.AudioContext = self.webkitAudioContext = fakeAudioContext;
  self.addEventListener("error", (event) => {
    const message = event?.message || "";
    if (message.includes("unwind")) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  });

  return {
    canvas(value, onCommit) {
      if (!value) throw new Error("boot: missing OffscreenCanvas");
      liveCanvas = wrapCanvas(value, "canvas");
      if (onCommit) watchCanvasCommits(liveCanvas, onCommit);
      elements.canvas = liveCanvas;
      return liveCanvas;
    },
    installBoot(options) {
      self.BoxedWineBoot = options;
    },
    module() {
      self.Module = self.Module || {};
      return self.Module;
    },
    heap() {
      return self.HEAPU8 || self.Module?.HEAPU8 || null;
    },
    readFile(path) {
      const bytes = self.FS.readFile(path);
      return bytes.slice();
    },
    profile(action) {
      const mod = self.Module;
      if (action === "start") mod._yore_profile_start?.();
      else if (action === "stop") mod._yore_profile_stop?.();
      else throw new Error("unknown profile action");
    },
    exit() {
      self.Module?._exit?.(0);
    },
    dispatchInput(data) {
      if (!liveCanvas) return;
      const point = boxedWineInputPoint(data, liveCanvas.width || 800, liveCanvas.height || 600);
      const x = point.x;
      const y = point.y;
      const event = inputEvent(data.kind, { ...data, x, y });
      const target =
        data.ev === "key" ? self.window : data.kind === "mouseup" ? self.document : liveCanvas;
      target.dispatchEvent(event);
      if (
        data.ev === "key" &&
        data.kind === "keydown" &&
        typeof data.key === "string" &&
        data.key.length === 1 &&
        !data.ctrl &&
        !data.meta
      )
        self.window.dispatchEvent(inputEvent("keypress", data, data.key.charCodeAt(0)));
    },
  };
}

export function boxedWineInputPoint(
  data: Pick<BoxedWineInput, "fx" | "fy" | "x" | "y">,
  width: number,
  height: number,
): { readonly x: number; readonly y: number } {
  return {
    x: data.fx != null ? Math.round(data.fx * (width || 800)) : data.x || 0,
    y: data.fy != null ? Math.round(data.fy * (height || 600)) : data.y || 0,
  };
}
