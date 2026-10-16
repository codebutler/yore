// v86's worker-only platform adapter. The vendored classic build still gets
// the compatibility objects it expects, but the application worker sees only
// typed emulator values and opaque rendering capabilities.

/* eslint-disable */
// @ts-nocheck — native compatibility adapter for the vendored v86 build.

import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";

const noop = () => {};

function rectFor(el) {
  return () => ({
    width: el.width || 0,
    height: el.height || 0,
    left: 0,
    top: 0,
    right: el.width || 0,
    bottom: el.height || 0,
  });
}

function fakeEl() {
  const el = {
    style: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    childNodes: [],
    get firstChild() {
      return this.childNodes[0] || null;
    },
    appendChild: noop,
    removeChild: noop,
    replaceChild: noop,
    parentNode: null,
    textContent: "",
    width: 0,
    height: 0,
    addEventListener: noop,
    removeEventListener: noop,
  };
  el.getBoundingClientRect = rectFor(el);
  el.parentNode = { replaceChild: noop };
  return el;
}

function wrapCanvas(surface) {
  const style = {};
  const wrapped = {
    get width() {
      return surface.width;
    },
    set width(value) {
      surface.width = value;
    },
    get height() {
      return surface.height;
    },
    set height(value) {
      surface.height = value;
    },
    style,
    classList: { add: noop, remove: noop },
    getContext: (type, attrs) => surface.getContext(type, attrs),
    toDataURL: () => "",
    addEventListener: noop,
    removeEventListener: noop,
    _surface: surface,
  };
  wrapped.getBoundingClientRect = rectFor(wrapped);
  return wrapped;
}

declare const v86CanvasCapability: unique symbol;
declare const v86ContainerCapability: unique symbol;

export interface V86CanvasCapability {
  readonly [v86CanvasCapability]: true;
}
export interface V86ContainerCapability {
  readonly [v86ContainerCapability]: true;
}
export interface V86Frame {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray<ArrayBuffer>;
}

export type V86ConfigPrimitive = string | number | boolean | null;
export type V86ConfigValue =
  | V86ConfigPrimitive
  | ArrayBuffer
  | Uint8Array
  | V86ConfigRecord
  | V86CanvasCapability
  | V86ContainerCapability
  | ((bytes: Uint8Array, reply: (bytes: Uint8Array) => void) => void)
  | undefined
  | readonly V86ConfigValue[];
export interface V86ConfigRecord {
  readonly [key: string]: V86ConfigValue;
}

export interface V86Bus {
  send(event: string, data?: V86BusValue): void;
}
export type V86BusValue =
  | V86ConfigPrimitive
  | Uint8Array<ArrayBufferLike>
  | Float32Array<ArrayBufferLike>
  | readonly V86BusValue[];

export interface V86DiskBuffer {
  readonly get_state?: () => V86DiskState;
  readonly set_state?: (state: V86DiskState) => void;
}
export type V86DiskState = readonly V86BusValue[];
export interface V86Device {
  readonly handle_fn?: () => void;
  tag_bufchain: Map<number, V86BusValue>;
  readonly buffer?: V86DiskBuffer;
}
export interface V86Devices {
  cdrom?: V86Device;
  readonly ide?: {
    readonly secondary?: { readonly master?: V86Device };
    readonly primary?: { readonly master?: V86Device };
  };
  readonly virtio_9p?: V86Device;
  readonly virtio_9p_extra?: readonly V86Device[];
}
export interface V86Core {
  readonly running: boolean;
  readonly stopping: boolean;
  readonly idle: boolean;
  readonly cpu?: { readonly devices?: V86Devices };
  do_tick(): void;
}

export interface V86DownloadProgress {
  readonly loaded?: number;
  readonly total?: number;
  readonly lengthComputable?: boolean;
  readonly file_name?: string;
}
export interface V86Emulator {
  readonly bus?: V86Bus;
  readonly v86?: V86Core;
  add_listener(event: "net0-send", handler: (data: Uint8Array) => void): void;
  add_listener(
    event: "dac-send-data",
    handler: (data: readonly [Float32Array, Float32Array]) => void,
  ): void;
  add_listener(
    event: "ide-read-end" | "ide-write-end",
    handler: (data: readonly [number]) => void,
  ): void;
  add_listener(event: "vmware-absolute-mouse", handler: (data: boolean) => void): void;
  add_listener(event: "virtio-vsock-tx", handler: (data: Uint8Array) => void): void;
  add_listener(event: "download-progress", handler: (data: V86DownloadProgress) => void): void;
  add_listener(event: "download-error", handler: (data: V86DownloadProgress) => void): void;
  add_listener(event: "emulator-loaded", handler: () => void): void;
  add_listener(event: `serial${number}-output-byte`, handler: (data: number) => void): void;
  add_listener(
    event: `virtio-console${number}-output-bytes`,
    handler: (data: Uint8Array) => void,
  ): void;
  add_listener(event: string, handler: (data: V86EventValue) => void): void;
  keyboard_send_scancodes(codes: readonly number[]): void;
  serial_send_bytes(uart: number, data: Uint8Array): void;
  eject_cdrom(): void;
  set_cdrom(value: { readonly buffer: ArrayBuffer }): Promise<void>;
  save_state(): Promise<ArrayBuffer>;
  stop(): void;
  run(): void;
  restart(): void;
  destroy?(): void;
}
export type V86EventValue =
  | V86ConfigPrimitive
  | Uint8Array<ArrayBufferLike>
  | Float32Array<ArrayBufferLike>
  | V86DownloadProgress
  | readonly V86BusValue[];
export interface V86EmulatorConfig extends V86ConfigRecord {
  readonly wasm_path: string;
  readonly bios: V86ConfigRecord;
  readonly vga_bios: V86ConfigRecord;
  readonly screen: {
    readonly container: V86ContainerCapability;
    readonly use_graphical_text: boolean;
  };
  readonly disable_keyboard: boolean;
  readonly disable_mouse: boolean;
  readonly disable_speaker: boolean;
  readonly net_device: V86ConfigRecord;
  readonly autostart: boolean;
  readonly initial_state?: V86ConfigRecord;
}
export interface V86WorkerHost {
  loadV86(url: string): Promise<void> | void;
  createCanvas(width: number, height: number): V86CanvasCapability;
  createScreenContainer(canvas: V86CanvasCapability): V86ContainerCapability;
  canvasSize(canvas: V86CanvasCapability): { readonly width: number; readonly height: number };
  captureFrame(canvas: V86CanvasCapability): Promise<V86Frame | null>;
  createEmulator(config: V86EmulatorConfig): V86Emulator;
}

export function installV86WorkerHost(): V86WorkerHost {
  if (typeof OffscreenCanvas === "undefined") self.OffscreenCanvas = SoftwareCanvas;
  let canvas = null;
  let rafId = 1;
  const rafCbs = new Map();
  const containerFor = (surface) => {
    const canvasWrap = wrapCanvas(surface);
    const textDiv = fakeEl();
    return {
      style: {},
      offsetLeft: 0,
      offsetTop: 0,
      offsetWidth: surface.width,
      offsetHeight: surface.height,
      appendChild: noop,
      addEventListener: noop,
      removeEventListener: noop,
      getElementsByTagName: (tag) =>
        tag === "canvas" ? [canvasWrap] : tag === "div" ? [textDiv] : [],
    };
  };

  self.addEventListener("error", (ev) => {
    self.postMessage({ type: "worker-log", message: "error: " + (ev.message || ev) });
  });
  self.addEventListener("unhandledrejection", (ev) => {
    self.postMessage({
      type: "worker-log",
      message: "unhandledrejection: " + (ev.reason?.message || ev.reason),
    });
  });
  self.requestAnimationFrame = (cb) => {
    const id = rafId++;
    rafCbs.set(
      id,
      setTimeout(() => {
        rafCbs.delete(id);
        cb(performance.now());
      }, 16),
    );
    return id;
  };
  self.cancelAnimationFrame = (id) => {
    clearTimeout(rafCbs.get(id));
    rafCbs.delete(id);
  };
  self.window = self;
  self.devicePixelRatio = 1;
  self.innerWidth = 1024;
  self.innerHeight = 768;
  self.getComputedStyle = () => ({ font: "16px monospace" });
  self.document = {
    pointerLockElement: null,
    body: fakeEl(),
    createElement: (tag) => (tag === "canvas" ? wrapCanvas(new OffscreenCanvas(8, 8)) : fakeEl()),
    getElementById: () => null,
    getElementsByClassName: () => [],
    addEventListener: noop,
    removeEventListener: noop,
    exitPointerLock: noop,
  };

  return {
    async loadV86(url) {
      if (typeof importScripts === "function") importScripts(url);
      else {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Failed to load v86: ${response.status}`);
        const source = await response.text();
        // These explicit parameters keep the browser asset loader selected.
        // The source is a pinned, local vendored file, never guest content.
        new Function("process", "module", "XMLHttpRequest", source).call(
          self,
          undefined,
          undefined,
          FetchXmlHttpRequest,
        );
      }
    },
    createCanvas(width, height) {
      canvas = new OffscreenCanvas(width, height);
      return canvas;
    },
    createScreenContainer(surface) {
      return containerFor(surface);
    },
    canvasSize(surface) {
      return { width: surface.width, height: surface.height };
    },
    captureFrame(surface) {
      if (surface instanceof SoftwareCanvas)
        return Promise.resolve({
          width: surface.width,
          height: surface.height,
          pixels: surface.pixels().slice(),
        });
      return createImageBitmap(surface).then((bitmap) => {
        const width = bitmap.width;
        const height = bitmap.height;
        const staging = new OffscreenCanvas(width, height);
        const context = staging.getContext("2d");
        if (!context) {
          bitmap.close();
          return null;
        }
        context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(0, 0, width, height).data;
        bitmap.close();
        return { width, height, pixels };
      });
    },
    createEmulator(config) {
      return new self.V86(config);
    },
  };
}
