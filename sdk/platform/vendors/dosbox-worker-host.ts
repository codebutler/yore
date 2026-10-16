// DOSBox's worker-only Emscripten/js-dos host. The DOM-shaped compatibility
// surface is intentionally confined below the platform boundary; the app
// worker exchanges only a canvas capability, input values, and engine events.

/* eslint-disable */
// @ts-nocheck — this is the native compatibility adapter for vendored SDL1.

import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";

const noop = () => {};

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

function eventSurface(extra) {
  const events = new EventTarget();
  return Object.assign(events, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    ...extra,
  });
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
  surface.toDataURL = () => "data:,";
  return surface;
}

let audioT0 = performance.now();

function stubNode(extra = {}) {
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
    createBuffer(channels, length, rate) {
      const planar = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: (channel) => planar[channel],
        _planar: planar,
      };
    },
    createBufferSource() {
      const node = {
        buffer: null,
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
          self.postMessage(
            { type: "audio", sampleRate: buffer.sampleRate, length: buffer.length, channels },
            channels.map((channel) => channel.buffer),
          );
        },
      };
      return node;
    },
    createGain: () => stubNode(),
    createPanner: () => stubNode({ setPosition: noop, panningModel: "equalpower" }),
    decodeAudioData(_buffer, done) {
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

function inputEvent(kind, data, charCode) {
  return createLegacyWorkerInputEvent(
    kind,
    data,
    { view: self.window, detail: "reported", offsets: true, wheel: "delta-mode" },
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
export interface DosboxMountPoint {}
export interface DosboxMountDriver {
  mount(point: DosboxMountPoint): DosboxMountNode;
}
export type DosboxMountOptions = Readonly<Record<string, string | number | boolean | null>>;

export interface DosboxFileSystem {
  readonly fs: {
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
    ) => void,
  ): void;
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
  dispatchInput(data: { readonly ev: "mouse" | "key"; readonly kind: string }): void;
}

export function installDosboxWorkerHost(): DosboxWorkerHost {
  const surfaces = new Set();
  const postMessage = self.postMessage.bind(self);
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
  self.window = self;
  if (typeof XMLHttpRequest === "undefined") self.XMLHttpRequest = FetchXmlHttpRequest;
  if (typeof OffscreenCanvas === "undefined") self.OffscreenCanvas = SoftwareCanvas;
  if (typeof self.navigator?.appVersion !== "string")
    Object.defineProperty(self.navigator, "appVersion", {
      configurable: true,
      value: "Yore native worker",
    });
  self.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
  self.KeyboardEvent = self.KeyboardEvent || {
    DOM_KEY_LOCATION_STANDARD: 0,
    DOM_KEY_LOCATION_LEFT: 1,
    DOM_KEY_LOCATION_RIGHT: 2,
    DOM_KEY_LOCATION_NUMPAD: 3,
  };
  self.document = eventSurface({
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => {
      if (String(tag).toLowerCase() === "canvas") return stubCanvas(new OffscreenCanvas(1, 1));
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
  Object.assign(self, {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    requestAnimationFrame: (callback) => setTimeout(() => callback(performance.now()), 16),
    cancelAnimationFrame: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  });
  self.AudioContext = fakeAudioContext;
  self.webkitAudioContext = fakeAudioContext;
  self.Audio = function () {
    return {
      play: () => Promise.resolve(),
      pause: noop,
      load: noop,
      addEventListener: noop,
      removeEventListener: noop,
      canPlayType: () => "",
      style: styleStub(),
    };
  };

  self.postMessage = function (message, options) {
    if (typeof options === "string") {
      const event = new MessageEvent("message", { data: message });
      try {
        Object.defineProperty(event, "source", { value: self, configurable: true });
      } catch {}
      setTimeout(() => self.dispatchEvent(event), 0);
      return;
    }
    return postMessage(message, options);
  };

  return {
    canvas(value, onCommit) {
      const surface = stubCanvas(
        value.type === "native-pixel-surface"
          ? new SoftwareCanvas(value.width, value.height)
          : value,
      );
      if (onCommit) watchCanvasCommits(surface, onCommit);
      surfaces.add(surface);
      return surface;
    },
    async loadDos(base) {
      const url = base + "vendor/dosbox/js-dos.js";
      if (typeof importScripts === "function") importScripts(url);
      else {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Failed to load js-dos: ${response.status}`);
        new Function("module", "process", await response.text()).call(self, undefined, undefined);
      }
      return self.window.Dos || self.Dos;
    },
    dispatchInput(data) {
      const surface = [...surfaces][0];
      if (!surface) return;
      const x = data.fx != null ? Math.round(data.fx * surface.width) : data.x || 0;
      const y = data.fy != null ? Math.round(data.fy * surface.height) : data.y || 0;
      const event = inputEvent(data.kind, { ...data, x, y });
      if (data.ev === "key") {
        self.document.dispatchEvent(event);
        if (
          data.kind === "keydown" &&
          typeof data.key === "string" &&
          data.key.length === 1 &&
          !data.ctrl &&
          !data.alt &&
          !data.meta
        ) {
          self.document.dispatchEvent(inputEvent("keypress", data, data.key.charCodeAt(0)));
        }
      } else {
        surface.dispatchEvent(event);
      }
    },
  };
}
