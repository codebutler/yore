// Executor's Emscripten worker host. This is the renderer/platform boundary
// for the worker-only SDL compatibility surface; the app worker deals in an
// opaque canvas capability and input values rather than manufacturing host
// objects itself.

/* eslint-disable */
// @ts-nocheck — the vendored Emscripten runtime asks for browser globals in a
// Worker. Keep this implementation isolated here, below the app boundary.

import { watchCanvasCommits } from "../../../worker-canvas-commits.ts";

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

function eventSurface(extra) {
  const events = new EventTarget();
  return Object.assign(events, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    ...extra,
  });
}

function wrapCanvas(surface) {
  surface.id ||= "canvas";
  surface.style = styleStub();
  surface.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    x: 0,
    y: 0,
    width: surface.width,
    height: surface.height,
    right: surface.width,
    bottom: surface.height,
  });
  Object.defineProperty(surface, "clientWidth", {
    get: () => surface.width,
    configurable: true,
  });
  Object.defineProperty(surface, "clientHeight", {
    get: () => surface.height,
    configurable: true,
  });
  surface.setAttribute = noop;
  surface.getAttribute = () => null;
  surface.focus = noop;
  surface.blur = noop;
  surface.parentNode = null;
  surface.ownerDocument = self.document;
  surface.requestPointerLock = noop;
  surface.requestFullscreen = () => Promise.resolve();
  surface.toDataURL = () => "data:,";
  return surface;
}

let audioDriver = null;

function fakeAudioContext() {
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
    createScriptProcessor(bufferSize, _inputChannels, outputChannels) {
      const channels = Math.max(1, outputChannels | 0);
      const node = { onaudioprocess: null, connect: noop, disconnect: noop, bufferSize };
      const period = Math.max(4, (bufferSize / sampleRate) * 1000);
      const timer = setInterval(() => {
        if (!node.onaudioprocess) return;
        const planar = Array.from({ length: channels }, () => new Float32Array(bufferSize));
        const outputBuffer = {
          numberOfChannels: channels,
          length: bufferSize,
          sampleRate,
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
        let silent = true;
        for (const samples of planar) {
          for (let i = 0; i < samples.length; i += 64) {
            if (samples[i] !== 0) {
              silent = false;
              break;
            }
          }
          if (!silent) break;
        }
        if (silent) return;
        self.postMessage(
          { type: "audio", sampleRate, bufferSize, channels: planar },
          planar.map((a) => a.buffer),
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
    close: () => {
      audioDriver?.stop();
      audioDriver = null;
      return Promise.resolve();
    },
  };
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
    detail: data.detail || 0,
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

declare const executorCanvasCapability: unique symbol;
export interface ExecutorCanvasTransfer {
  readonly width: number;
  readonly height: number;
}

export interface ExecutorCanvasCapability {
  readonly [executorCanvasCapability]: true;
}

export interface ExecutorWorkerHost {
  /** `onCommit` fires once per turn in which the engine drew — the surface
   *  commit a display-paced host needs (the engine cannot be asked to post it). */
  canvas(
    value: ExecutorCanvasTransfer | null | undefined,
    onCommit?: () => void,
  ): ExecutorCanvasCapability;
  dispatchInput(data: { readonly ev: "mouse" | "key"; readonly kind: string }): void;
  stopAudio(): void;
}

export function installExecutorWorkerHost(): ExecutorWorkerHost {
  const surfaces = new Map();
  self.addEventListener("error", (event) => {
    try {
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
    } catch {}
  });
  self.window = self;
  self.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 };
  self.document = eventSurface({
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) =>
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
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  });
  self.AudioContext = fakeAudioContext;
  self.webkitAudioContext = fakeAudioContext;
  if (typeof self.requestAnimationFrame !== "function") {
    self.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);
    self.cancelAnimationFrame = (id) => clearTimeout(id);
  }

  return {
    canvas(value, onCommit) {
      const surface = wrapCanvas(value || new OffscreenCanvas(640, 480));
      if (value && onCommit) watchCanvasCommits(surface, onCommit);
      surfaces.set(surface, surface);
      return surface;
    },
    dispatchInput(data) {
      const surface = [...surfaces.values()][0];
      if (!surface) return;
      const x = data.fx != null ? Math.round(data.fx * surface.width) : data.x || 0;
      const y = data.fy != null ? Math.round(data.fy * surface.height) : data.y || 0;
      const event = inputEvent(data.kind, { ...data, x, y });
      const target = data.kind === "mouseup" ? self.document : surface;
      target.dispatchEvent(event);
      if (
        data.ev === "key" &&
        data.kind === "keydown" &&
        typeof data.key === "string" &&
        data.key.length === 1 &&
        !data.ctrl &&
        !data.meta
      ) {
        surface.dispatchEvent(inputEvent("keypress", data, data.key.charCodeAt(0)));
      }
    },
    stopAudio() {
      audioDriver?.stop();
      audioDriver = null;
    },
  };
}
