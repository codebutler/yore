import {
  installWorkerGlobal,
  workerGlobal,
  workerConcat,
  workerMessage,
  workerRecord,
  sendWorkerMessage,
  evaluateWorkerScript,
} from "./worker-host-values.ts";
// v86's worker-only platform adapter. The vendored classic build still gets
// the compatibility objects it expects, but the application worker sees only
// typed emulator values and opaque rendering capabilities.

import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";

const noop = () => {};

function rectFor(el: { readonly width: number; readonly height: number }) {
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
    childNodes: [] as unknown[],
    get firstChild() {
      return this.childNodes.at(0) || null;
    },
    appendChild: noop,
    removeChild: noop,
    replaceChild: noop,
    parentNode: null as { replaceChild(): void } | null,
    textContent: "",
    width: 0,
    height: 0,
    addEventListener: noop,
    removeEventListener: noop,
  };
  const sized = Object.assign(el, { getBoundingClientRect: rectFor(el) });
  el.parentNode = { replaceChild: noop };
  return sized;
}

function wrapCanvas(surface: OffscreenCanvas | SoftwareCanvas) {
  const style = {};
  const wrapped = {
    get width() {
      return surface.width;
    },
    set width(value: number) {
      surface.width = value;
    },
    get height() {
      return surface.height;
    },
    set height(value: number) {
      surface.height = value;
    },
    style,
    classList: { add: noop, remove: noop },
    getContext: (type: string, attrs?: unknown): unknown => {
      const getContext: unknown = Reflect.get(surface, "getContext");
      if (typeof getContext !== "function") throw new TypeError("v86 canvas has no getContext");
      return Reflect.apply(getContext, surface, [type, attrs]);
    },
    toDataURL: () => "",
    addEventListener: noop,
    removeEventListener: noop,
    _surface: surface,
  };
  return Object.assign(wrapped, { getBoundingClientRect: rectFor(wrapped) });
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
export type V86BusValue = V86ConfigPrimitive | Uint8Array | Float32Array | readonly V86BusValue[];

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
  add_listener(
    event: "net0-send" | "virtio-vsock-tx" | `virtio-console${number}-output-bytes`,
    handler: (data: Uint8Array) => void,
  ): void;
  add_listener(
    event: "dac-send-data",
    handler: (data: readonly [Float32Array, Float32Array]) => void,
  ): void;
  add_listener(
    event: "ide-read-end" | "ide-write-end",
    handler: (data: readonly [number]) => void,
  ): void;
  // Snapshot restore re-emits the raw saved absolute slot without coercion.
  add_listener(event: "vmware-absolute-mouse", handler: (data: unknown) => void): void;
  add_listener(
    event: "download-progress" | "download-error",
    handler: (data: V86DownloadProgress) => void,
  ): void;
  add_listener(event: "emulator-loaded", handler: () => void): void;
  add_listener(event: `serial${number}-output-byte`, handler: (data: number) => void): void;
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
  | Uint8Array
  | Float32Array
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
  if (typeof OffscreenCanvas === "undefined")
    installWorkerGlobal("OffscreenCanvas", SoftwareCanvas);
  const Canvas = typeof OffscreenCanvas === "undefined" ? SoftwareCanvas : OffscreenCanvas;
  const canvases = new WeakMap<V86CanvasCapability, OffscreenCanvas | SoftwareCanvas>();
  const canvasOf = (capability: V86CanvasCapability) => {
    const surface = canvases.get(capability);
    if (!surface) throw new TypeError("Unknown v86 canvas capability");
    return surface;
  };
  let rafId = 1;
  const rafCbs = new Map<number, ReturnType<typeof setTimeout>>();
  const containerFor = (surface: OffscreenCanvas | SoftwareCanvas) => {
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
      getElementsByTagName: (tag: string) =>
        tag === "canvas" ? [canvasWrap] : tag === "div" ? [textDiv] : [],
    };
  };

  self.addEventListener("error", (ev) => {
    sendWorkerMessage({ type: "worker-log", message: workerConcat("error: ", ev.message || ev) });
  });
  self.addEventListener("unhandledrejection", (ev) => {
    sendWorkerMessage({
      type: "worker-log",
      message: workerConcat("unhandledrejection: ", workerMessage(ev.reason) || ev.reason),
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
  installWorkerGlobal("window", self);
  installWorkerGlobal("devicePixelRatio", 1);
  installWorkerGlobal("innerWidth", 1024);
  installWorkerGlobal("innerHeight", 768);
  installWorkerGlobal("getComputedStyle", () => ({ font: "16px monospace" }));
  installWorkerGlobal("document", {
    pointerLockElement: null,
    body: fakeEl(),
    createElement: (tag: unknown) => (tag === "canvas" ? wrapCanvas(new Canvas(8, 8)) : fakeEl()),
    getElementById: () => null,
    getElementsByClassName: () => [],
    addEventListener: noop,
    removeEventListener: noop,
    exitPointerLock: noop,
  });

  return {
    async loadV86(url) {
      const importScripts = workerGlobal("importScripts");
      if (typeof importScripts === "function") Reflect.apply(importScripts, undefined, [url]);
      else {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Failed to load v86: ${String(response.status)}`);
        const source = await response.text();
        // These explicit parameters keep the browser asset loader selected.
        // The source is a pinned, local vendored file, never guest content.
        evaluateWorkerScript(
          source,
          ["process", "module", "XMLHttpRequest"],
          [undefined, undefined, FetchXmlHttpRequest],
          self,
        );
      }
    },
    createCanvas(width, height) {
      const canvas = new Canvas(width, height);
      // Opaque producer handle; every later operation resolves this same retained canvas.
      const capability = canvas as unknown as V86CanvasCapability;
      canvases.set(capability, canvas);
      return capability;
    },
    createScreenContainer(surface) {
      return containerFor(canvasOf(surface)) as unknown as V86ContainerCapability;
    },
    canvasSize(capability) {
      const surface = canvasOf(capability);
      return { width: surface.width, height: surface.height };
    },
    captureFrame(capability) {
      const surface = canvasOf(capability);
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
      const constructor = workerGlobal("V86");
      if (typeof constructor !== "function")
        throw new TypeError("v86 bundle did not publish its constructor");
      const emulator: unknown = Reflect.construct(constructor, [config]);
      if (!isV86Emulator(emulator))
        throw new TypeError("v86 constructor did not return its emulator interface");
      return emulator;
    },
  };
}

/** Required methods of the pinned v86 public emulator API; retain the original object. */
function isV86Emulator(value: unknown): value is V86Emulator {
  return (
    workerRecord(value) &&
    [
      "add_listener",
      "keyboard_send_scancodes",
      "serial_send_bytes",
      "eject_cdrom",
      "set_cdrom",
      "save_state",
      "stop",
      "run",
      "restart",
    ].every((name) => typeof value[name] === "function")
  );
}
