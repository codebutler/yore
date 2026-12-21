import { requiredValue as checkedInvariant } from "../required-value.ts";
import { workerStack } from "./worker-host-values.ts";
// Gecko's worker-only host: runs the gecko.js embedding wrapper (and the
// Emscripten engine runtime it starts) inside a worker instead of a page.
// The wrapper expects a page: a <canvas> with DOM listeners,
// `requestAnimationFrame` for its paint loop and
// `navigator.clipboard`. Here those are small stand-ins: its canvas IS the
// worker's drawing surface (an OffscreenCanvas in a browser, a software
// canvas on native), the session's input arrives as DOM-shaped events, the
// paint loop is paced by the display (and slows down while nothing changes),
// and the clipboard is the desktop's, over the session's port.
//
// Gecko renders with the GPU (WebRender on WebGL 2) where the worker's canvas
// can carry it: its OffscreenCanvas goes on to the engine's render thread,
// which draws into it directly, and popups (menus, <select> lists) draw into
// a second, transparent overlay canvas. Otherwise it runs in its software
// mode (RenderDocument + blit) on the 2D canvas. In Bun the engine's pthreads need what Bun's workers lack: a
// WorkerGlobalScope and a name to recognise themselves by, a glue that does
// not see Node, and transfer lists without OffscreenCanvas
// (gecko-pthread.ts).

import type { NativeWebGLWorkerSurface } from "../renderer/worker-surface-contract.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";
import { isNativeWebGLWorkerSurface } from "../renderer/worker-surface-contract.ts";

export interface GeckoHostOptions {
  /** The engine module's location; workers without one get it as theirs. */
  readonly engineUrl: string;
  /** Whether a compositing renderer shows the canvas (frames are owed a
   *  display callback before the next one is drawn). */
  readonly displayPaced: boolean;
  /** Render with WebRender on the GPU: the canvas goes to the render thread. */
  readonly gpu?: boolean;
  /** The mouse cursor the page asked for, as a CSS keyword. */
  onCursor(this: void, cursor: string): void;
  /** One painted frame reached the canvas. */
  onCommit(this: void): void;
  /** The popup overlay changed (GPU mode). */
  onOverlayCommit?(this: void): void;
  /** A frame the render thread presented (GPU mode where the renderer takes
   *  frames over a port rather than showing the canvas itself). */
  onRenderFrame?(this: void, bitmap: ImageBitmap): void;
  /** Log every WebGL call on the render thread that the native binding does
   *  not answer, every getParameter and getExtension (native GPU bring-up). */
  readonly glTrace?: boolean;
  /** Capture full pthread death stacks, wasm compiles and stack probe traces. */
  readonly threadFullDebug?: boolean;
  /** Native GPU: the module that opens the native WebGL surface, which every
   *  pthread preloads (whichever becomes the render thread opens it). */
  readonly nativeWebGL?: string;
  /** The desktop clipboard. */
  readonly clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
  log?(this: void, text: string): void;
}

export interface GeckoWorkerHost {
  /** Gives the engine its drawing surface: an OffscreenCanvas, or a native
   *  pixel surface descriptor. Returns the canvas the wrapper is given
   *  (`element`) and the surface it draws into (`surface`, what frames are
   *  published from). */
  canvas(
    value: unknown,
    overlay?: unknown,
  ): { readonly element: unknown; readonly surface: unknown; readonly overlay?: unknown };
  /** The render thread presented a frame (GPU mode). */
  presented(): void;
  /** One DOM-shaped input event from the session. */
  dispatchInput(data: Record<string, unknown>): void;
  /** Update the CSS logical viewport size used for `getBoundingClientRect()`
   *  and pointer coordinates while keeping the backing buffer in physical px. */
  setLogicalSize(width: number, height: number): void;
  /** The display is ready for the next frame. */
  frameDue(): void;
  /** Stop or resume painting (a hidden surface). */
  park(parked: boolean): void;
  stop(): void;
}

const noop = () => {};
export function installGeckoGlobal(name: string, value: unknown): void {
  if (!Reflect.set(globalThis, name, value)) throw new TypeError(`Cannot install Gecko ${name}`);
}
export function geckoRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function text(value: unknown): string {
  return String(value);
}
export function geckoTemplateText(value: unknown): string {
  // oxlint-disable-next-line typescript/restrict-template-expressions -- Preserve the worker protocol's original template ToString, including arbitrary thrown values.
  return `${value}`;
}
export function geckoErrorText(error: unknown): string {
  const stack = workerStack(error);
  return geckoTemplateText(stack ?? error);
}
export { text as geckoText };
export function geckoWorkerFailure(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}
interface GeckoSurface {
  width: number;
  height: number;
}
export function isGeckoNativeSurface(value: unknown): value is NativeWebGLWorkerSurface {
  return (
    geckoRecord(value) &&
    value.type === "native-webgl-surface" &&
    typeof value.surface === "number" &&
    typeof value.width === "number" &&
    typeof value.height === "number" &&
    typeof value.library === "string" &&
    typeof value.angleDirectory === "string" &&
    typeof value.module === "string" &&
    (value.version === undefined || value.version === 1 || value.version === 2)
  );
}

function pixelCanvas(value: unknown): OffscreenCanvas | SoftwareCanvas {
  if (
    value instanceof SoftwareCanvas ||
    (typeof OffscreenCanvas !== "undefined" && value instanceof OffscreenCanvas)
  )
    return value;
  if (
    geckoRecord(value) &&
    value.type === "native-pixel-surface" &&
    typeof value.width === "number" &&
    typeof value.height === "number"
  )
    return new SoftwareCanvas(value.width, value.height);
  throw new TypeError("Gecko requires a transferred canvas or native pixel surface");
}
function gpuSurface(value: unknown): GeckoSurface {
  if (
    isGeckoNativeSurface(value) ||
    value instanceof SoftwareCanvas ||
    (typeof OffscreenCanvas !== "undefined" && value instanceof OffscreenCanvas)
  )
    return value;
  throw new TypeError("Gecko requires a transferred canvas or native WebGL surface");
}
interface GuestNode {
  parentElement: GuestNode | null;
  parentNode: GuestNode | null;
}

const ACTIVE_MS = 16;
const IDLE_MS = 125;
/** Frames without a change before the paint loop slows down. */
const IDLE_AFTER = 30;

/** A 1x1 stand-in for the decoy canvas the glue hands its main pthread
 *  (OFFSCREENCANVASES_TO_PTHREAD), where OffscreenCanvas does not exist. */
export class GeckoDecoyCanvas {
  width: number;
  height: number;
  id = "";
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return null;
  }
}

/** Drop stand-ins a runtime cannot transfer from a transfer list. */
export function transferable(list: unknown): unknown {
  // A native WebGL surface is a plain descriptor: it is cloned, not moved.
  return Array.isArray(list)
    ? list.filter(
        (item) => !(item instanceof GeckoDecoyCanvas) && !isNativeWebGLWorkerSurface(item),
      )
    : list;
}

/** What a worker needs before the glue can tell it is a worker. */
export function prepareGeckoWorkerScope(engineUrl: string): void {
  if (typeof Reflect.get(globalThis, "WorkerGlobalScope") === "undefined")
    installGeckoGlobal("WorkerGlobalScope", function () {});
  const location: unknown = Reflect.get(globalThis, "location");
  if (!location)
    Object.defineProperty(self, "location", { value: new URL(engineUrl), configurable: true });
  if (typeof Reflect.get(globalThis, "OffscreenCanvas") === "undefined")
    installGeckoGlobal("OffscreenCanvas", GeckoDecoyCanvas);
}

function parseCssPx(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)px$/i.exec(value.trim());
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.max(1, Math.round(parsed)) : null;
}

function styleStub(
  onCursor: (cursor: string) => void,
  onLogicalAxis?: (axis: "width" | "height", px: number) => void,
) {
  let cursor = "auto";
  let width = "";
  let height = "";
  let display = "";
  return {
    get cursor() {
      return cursor;
    },
    set cursor(value: string) {
      if (value === cursor) return;
      cursor = value;
      onCursor(value);
    },
    get width() {
      return width;
    },
    set width(value: string) {
      width = text(value);
      const px = parseCssPx(width);
      if (px !== null) onLogicalAxis?.("width", px);
    },
    get height() {
      return height;
    },
    set height(value: string) {
      height = text(value);
      const px = parseCssPx(height);
      if (px !== null) onLogicalAxis?.("height", px);
    },
    get display() {
      return display;
    },
    set display(value: string) {
      display = text(value);
    },
    setProperty: noop,
    removeProperty: noop,
    getPropertyValue: () => "",
  };
}

/** A sampled fingerprint of a frame: cheap, and enough to tell an idle page
 *  from one that is still drawing (a changed frame is published regardless
 *  of what the sample saw on the next one). */
function fingerprint(data: Uint8ClampedArray): number {
  const words = new Uint32Array(data.buffer, data.byteOffset, data.byteLength >>> 2);
  let hash = words.length | 0;
  const step = 61;
  for (let i = (hash * 7) % step; i < words.length; i += step)
    hash =
      (Math.imul(hash ^ checkedInvariant(words[i], "frame fingerprint word"), 0x01000193) + i) | 0;
  return hash;
}

export function installGeckoWorkerHost(options: GeckoHostOptions): GeckoWorkerHost {
  const log = options.log ?? noop;
  prepareGeckoWorkerScope(options.engineUrl);

  // All pthreads import the same vendored module through our module-worker
  // bootstrap. It installs native capabilities and optional frame forwarding
  // before starting Emscripten, then replays any early messages.
  const exportFrames = options.onRenderFrame;
  {
    const RealWorker = self.Worker;
    const bootstrap = new URL("./gecko-pthread.ts", import.meta.url).href;
    installGeckoGlobal(
      "Worker",
      class extends RealWorker {
        constructor(url: string | URL, init?: WorkerOptions) {
          const pthread = typeof init?.name === "string" && init.name.startsWith("em-pthread");
          super(pthread ? bootstrap : url, pthread ? { type: "module", name: init.name } : init);
          if (pthread) {
            const channel = exportFrames ? new MessageChannel() : null;
            if (channel) {
              channel.port1.onmessage = ({ data }: MessageEvent<unknown>) => {
                if (!geckoRecord(data)) return;
                if (data.type === "frame") {
                  if (!(data.bitmap instanceof ImageBitmap))
                    throw new TypeError("Gecko frame has no ImageBitmap");
                  exportFrames?.(data.bitmap);
                } else if (data.type === "error") log(`frame export: ${text(data.text)}`);
              };
              channel.port1.start();
            }
            super.postMessage(
              {
                type: "yore-gecko-pthread",
                name: init.name,
                engineUrl: options.engineUrl,
                frames: channel?.port2,
                glTrace: !!options.glTrace,
                ...(options.threadFullDebug ? { threadFullDebug: true } : {}),
                nativeWebGL: options.nativeWebGL,
              },
              channel ? [channel.port2] : [],
            );
          }
        }
        override postMessage(message: unknown, transfer?: unknown): void {
          const post: unknown = Reflect.get(RealWorker.prototype, "postMessage");
          if (typeof post !== "function") throw new TypeError("Gecko Worker has no postMessage");
          Reflect.apply(post, this, [message, transferable(transfer)]);
        }
      },
    );
  }

  // Elements the wrapper makes: in GPU mode a <div> it wraps the canvas in
  // and the <canvas> it draws popups into. They keep their parents, which the
  // wrapper reads back; the popup canvas is the overlay surface.
  let overlayElement: object | null = null;
  const element = (tag: unknown) => {
    const node = {
      tagName: text(tag).toUpperCase(),
      style: {},
      dataset: {},
      parentElement: null as GuestNode | null,
      parentNode: null as GuestNode | null,
      appendChild<T extends GuestNode>(child: T) {
        child.parentElement = child.parentNode = node;
        return child;
      },
      insertBefore<T extends GuestNode>(child: T) {
        child.parentElement = child.parentNode = node;
        return child;
      },
      removeChild<T extends GuestNode>(child: T) {
        child.parentElement = child.parentNode = null;
        return child;
      },
      replaceWith: noop,
      remove: noop,
      addEventListener: noop,
      removeEventListener: noop,
    };
    return node;
  };
  installGeckoGlobal("document", {
    head: { appendChild: noop },
    body: { appendChild: noop },
    querySelector: () => null,
    getElementById: () => null,
    createElement: (tag: unknown) =>
      text(tag).toLowerCase() === "canvas" && overlayElement ? overlayElement : element(tag),
    addEventListener: noop,
    removeEventListener: noop,
  });

  // The wrapper converts wheel units with WheelEvent's constants.
  if (typeof self.WheelEvent === "undefined")
    installGeckoGlobal("WheelEvent", { DOM_DELTA_PIXEL: 0, DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 });
  const navigator: unknown = Reflect.get(globalThis, "navigator");
  if (!navigator) installGeckoGlobal("navigator", {});
  try {
    Object.defineProperty(self.navigator, "clipboard", {
      value: options.clipboard,
      configurable: true,
    });
  } catch {
    log("clipboard stand-in unavailable");
  }

  // The paint loop: the wrapper asks for a frame after each paint. A frame
  // that reached the canvas waits for the display to want the next one (a
  // hidden or minimized surface is never asked, so painting stops); one that
  // changed nothing waits a timer, longer once the page has been still.
  const callbacks: Array<(time: number) => void> = [];
  let nextHandle = 1;
  const handles = new Map<number, (time: number) => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let owedDisplay = false;
  let committed = false;
  let still = 0;
  let parked = false;
  let stopped = false;

  const runFrame = () => {
    timer = null;
    if (parked || stopped) return;
    const due = [...handles.values()];
    handles.clear();
    callbacks.length = 0;
    const now = performance.now();
    for (const callback of due) {
      try {
        callback(now);
      } catch (error) {
        log(`frame callback failed: ${geckoErrorText(error)}`);
      }
    }
  };
  const schedule = () => {
    if (timer || parked || stopped || !handles.size) return;
    if (committed && options.displayPaced) {
      owedDisplay = true;
      return;
    }
    timer = setTimeout(runFrame, still >= IDLE_AFTER ? IDLE_MS : ACTIVE_MS);
  };
  self.requestAnimationFrame = (callback) => {
    const handle = nextHandle++;
    handles.set(handle, callback);
    schedule();
    committed = false;
    return handle;
  };
  self.cancelAnimationFrame = (handle) => {
    handles.delete(handle);
  };
  const wake = () => {
    still = 0;
    if (timer && !owedDisplay) {
      clearTimeout(timer);
      timer = null;
      schedule();
    }
  };

  // Frames painted and frames that changed, logged once a second when the
  // session traces (yore.gecko.sessionDebug).
  let paints = 0;
  let changes = 0;
  const rate = options.log
    ? setInterval(() => {
        if (paints)
          log(`frames: ${String(paints)} painted, ${String(changes)} changed in the last second`);
        paints = changes = 0;
      }, 1000)
    : null;
  const listeners = new Map<string, Set<(event: object) => void>>();
  let surface: GeckoSurface | null = null;
  const activeSurface = (): GeckoSurface => {
    if (!surface) throw new Error("Gecko has no canvas");
    return surface;
  };
  // The size input is placed against: the CSS logical viewport size when known
  // (HiDPI / >1x DPR keeps the backing buffer in physical pixels while pointer
  // coordinates and getBoundingClientRect() remain in CSS logical pixels), else
  // the backing surface's own dimensions for 1x / legacy callers.
  let logicalWidth: number | null = null;
  let logicalHeight: number | null = null;
  let physicalSize = () => ({ width: activeSurface().width, height: activeSurface().height });
  const logicalSize = () => {
    const phys = physicalSize();
    return {
      width: logicalWidth ?? phys.width,
      height: logicalHeight ?? phys.height,
    };
  };
  const noteLogicalAxis = (axis: "width" | "height", px: number) => {
    if (axis === "width") logicalWidth = px;
    else logicalHeight = px;
  };
  let lastPrint = 0;

  const listen = {
    addEventListener(type: string, listener: (event: object) => void) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: object) => void) {
      listeners.get(type)?.delete(listener);
    },
  };

  // GPU mode: the engine's emscripten_webgl_create_context("#screen") moves
  // the canvas to its render thread (transferControlToOffscreen), which then
  // draws into it; the size the wrapper sets after that goes to the engine,
  // not the transferred canvas.
  const gpuCanvas = (input: unknown, overlay: unknown) => {
    const value = gpuSurface(input);
    surface = value;
    let width = value.width;
    let height = value.height;
    let transferred = false;
    physicalSize = () => ({ width, height });
    const parent = element("div");
    const canvas = {
      ...element("canvas"),
      ...listen,
      id: "",
      style: styleStub(options.onCursor, noteLogicalAxis),
      get width() {
        return width;
      },
      set width(next: number) {
        width = next;
        if (!transferred) activeSurface().width = next;
      },
      get height() {
        return height;
      },
      set height(next: number) {
        height = next;
        if (!transferred) activeSurface().height = next;
      },
      getContext: () => null,
      transferControlToOffscreen() {
        if (transferred) throw new DOMException("already transferred", "InvalidStateError");
        transferred = true;
        return surface;
      },
      getBoundingClientRect: () => {
        const rect = logicalSize();
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: rect.width,
          bottom: rect.height,
          width: rect.width,
          height: rect.height,
        };
      },
      focus: noop,
      hasAttribute: () => true,
      setAttribute: noop,
      getAttribute: () => null,
    };
    parent.appendChild(canvas);

    // The popup overlay: what the wrapper paints popups into (on native, a
    // pixel canvas the session publishes).
    const target = pixelCanvas(overlay ?? new OffscreenCanvas(1, 1));
    const context = target.getContext("2d");
    if (!context) throw new Error("Gecko overlay has no 2D context");
    const putImageData = context.putImageData.bind(context);
    context.putImageData = (image: ImageData, x: number, y: number) => {
      putImageData(image, x, y);
      options.onOverlayCommit?.();
    };
    const clearRect = context.clearRect.bind(context);
    context.clearRect = (...args: [number, number, number, number]) => {
      clearRect(...args);
      options.onOverlayCommit?.();
    };
    overlayElement = {
      ...element("canvas"),
      style: {},
      get width() {
        return target.width;
      },
      set width(next: number) {
        target.width = Math.max(1, next);
      },
      get height() {
        return target.height;
      },
      set height(next: number) {
        target.height = Math.max(1, next);
      },
      getContext: (kind: string) => (kind === "2d" ? context : null),
    };
    return { element: canvas, surface, overlay: target };
  };

  const host: GeckoWorkerHost = {
    canvas(value, overlay) {
      if (options.gpu) return gpuCanvas(value, overlay);
      const drawingSurface = pixelCanvas(value);
      surface = drawingSurface;
      const context = drawingSurface.getContext("2d");
      if (!context) throw new Error("Gecko: the canvas has no 2D context");
      const putImageData = context.putImageData.bind(context);
      context.putImageData = (image: ImageData, x: number, y: number) => {
        paints++;
        const print = fingerprint(image.data);
        if (print === lastPrint) {
          still++;
          return;
        }
        lastPrint = print;
        still = 0;
        changes++;
        putImageData(image, x, y);
        committed = true;
        options.onCommit();
      };
      const canvas = {
        id: "",
        tagName: "CANVAS",
        style: styleStub(options.onCursor, noteLogicalAxis),
        parentElement: null as GuestNode | null,
        parentNode: null as GuestNode | null,
        get width() {
          return activeSurface().width;
        },
        set width(value: number) {
          if (activeSurface().width !== value) {
            activeSurface().width = value;
            lastPrint = 0;
          }
        },
        get height() {
          return activeSurface().height;
        },
        set height(value: number) {
          if (activeSurface().height !== value) {
            activeSurface().height = value;
            lastPrint = 0;
          }
        },
        getContext: (kind: string) => (kind === "2d" ? context : null),
        getBoundingClientRect: () => {
          const rect = logicalSize();
          return {
            x: 0,
            y: 0,
            left: 0,
            top: 0,
            right: rect.width,
            bottom: rect.height,
            width: rect.width,
            height: rect.height,
          };
        },
        addEventListener(type: string, listener: (event: object) => void) {
          let set = listeners.get(type);
          if (!set) listeners.set(type, (set = new Set()));
          set.add(listener);
        },
        removeEventListener(type: string, listener: (event: object) => void) {
          listeners.get(type)?.delete(listener);
        },
        focus: noop,
        hasAttribute: () => true,
        setAttribute: noop,
        getAttribute: () => null,
      };
      return { element: canvas, surface };
    },
    presented() {
      committed = true;
      options.onCommit();
    },
    setLogicalSize(nextWidth, nextHeight) {
      if (Number.isFinite(nextWidth) && nextWidth > 0)
        logicalWidth = Math.max(1, Math.round(nextWidth));
      if (Number.isFinite(nextHeight) && nextHeight > 0)
        logicalHeight = Math.max(1, Math.round(nextHeight));
    },
    dispatchInput(data) {
      if (!surface) return;
      wake();
      const prevent = noop;
      const mods = {
        altKey: !!data.alt,
        ctrlKey: !!data.ctrl,
        shiftKey: !!data.shift,
        metaKey: !!data.meta,
        preventDefault: prevent,
        stopPropagation: noop,
      };
      const deliver = (name: string, value: object) => {
        const dueListeners = [...(listeners.get(name) ?? [])];
        for (const listener of dueListeners) {
          try {
            listener(value);
          } catch (error) {
            log(`${name} listener failed: ${geckoErrorText(error)}`);
          }
        }
      };
      if (data.ev === "text") {
        // Legacy fallback for vendored gecko.mjs builds without OP_IME:
        // deliver each Unicode code point through the wrapper's key listeners
        // so OP_KEY receives its UTF-8 key value and charCode.
        const committed = text(data.text ?? "");
        for (const ch of Array.from(committed)) {
          const keyEvent = {
            ...mods,
            key: ch,
            code: "",
            keyCode: 0,
            repeat: false,
          };
          deliver("keydown", { ...keyEvent, type: "keydown" });
          deliver("keyup", { ...keyEvent, type: "keyup" });
        }
        return;
      }
      if (
        data.ev === "compositionstart" ||
        data.ev === "compositionupdate" ||
        data.ev === "compositionend"
      ) {
        deliver(data.ev, {
          type: data.ev,
          data: text(data.data ?? data.text ?? ""),
          preventDefault: prevent,
          stopPropagation: noop,
        });
        return;
      }
      const type = text(data.kind);
      let event: Record<string, unknown> & { type: string; button?: number };
      if (data.ev === "key") {
        const keyValue = text(data.key ?? "");
        const keyCode = Number(data.keyCode) || 0;
        if (keyValue === "Process" || keyCode === 229 || data.composing === true) return;
        event = {
          ...mods,
          type,
          key: keyValue,
          code: text(data.code ?? ""),
          keyCode,
          repeat: !!data.repeat,
        };
      } else {
        const { width, height } = logicalSize();
        const clientX = Math.round(Number(data.fx ?? 0) * width);
        const clientY = Math.round(Number(data.fy ?? 0) * height);
        if (type === "wheel") {
          const mode = Number(data.deltaMode) || 0;
          event = {
            ...mods,
            type,
            clientX,
            clientY,
            deltaX: Number(data.deltaX) || 0,
            deltaY: Number(data.deltaY) || 0,
            deltaMode: mode,
            DOM_DELTA_LINE: 1,
            DOM_DELTA_PAGE: 2,
          };
        } else {
          event = {
            ...mods,
            type,
            clientX,
            clientY,
            button: Number(data.button) || 0,
            buttons: Number(data.buttons) || 0,
            detail: Number(data.detail) || 1,
          };
        }
      }
      deliver(type, event);
      // Gecko opens a context menu only on an explicit contextmenu event.
      if (type === "mouseup" && event.button === 2)
        deliver("contextmenu", { ...event, type: "contextmenu" });
    },
    frameDue() {
      if (!owedDisplay) return;
      owedDisplay = false;
      committed = false;
      runFrame();
    },
    park(value) {
      parked = value;
      if (parked) {
        if (timer) clearTimeout(timer);
        timer = null;
      } else {
        owedDisplay = false;
        committed = false;
        still = 0;
        schedule();
      }
    },
    stop() {
      stopped = true;
      if (rate) clearInterval(rate);
      if (timer) clearTimeout(timer);
      timer = null;
      handles.clear();
    },
  };
  return host;
}
