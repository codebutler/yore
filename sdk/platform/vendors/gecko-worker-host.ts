// Gecko's worker-only host: runs the gecko.js embedding wrapper (and the
// Emscripten engine runtime it starts) inside a worker instead of a page.
// The wrapper expects a page: a <canvas> with DOM listeners, a <script> tag
// to evaluate the engine glue, `requestAnimationFrame` for its paint loop and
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

/* eslint-disable */
// @ts-nocheck — compatibility adapter for the vendored Gecko embedding.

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
  onCursor(cursor: string): void;
  /** One painted frame reached the canvas. */
  onCommit(): void;
  /** The popup overlay changed (GPU mode). */
  onOverlayCommit?(): void;
  /** A frame the render thread presented (GPU mode where the renderer takes
   *  frames over a port rather than showing the canvas itself). */
  onRenderFrame?(bitmap: ImageBitmap): void;
  /** Log every WebGL call on the render thread that the native binding does
   *  not answer, every getParameter and getExtension (native GPU bring-up). */
  readonly glTrace?: boolean;
  /** Native GPU: the module that opens the native WebGL surface, which every
   *  pthread preloads (whichever becomes the render thread opens it). */
  readonly nativeWebGL?: string;
  /** The desktop clipboard. */
  readonly clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
  log?(text: string): void;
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
  /** The display is ready for the next frame. */
  frameDue(): void;
  /** Stop or resume painting (a hidden surface). */
  park(parked: boolean): void;
  stop(): void;
}

const noop = () => {};
const ACTIVE_MS = 16;
const IDLE_MS = 125;
/** Frames without a change before the paint loop slows down. */
const IDLE_AFTER = 30;

/** Evaluate a classic script in this worker's global scope without letting
 *  it see Node: Bun answers `process.versions.node`, and the glue refuses to
 *  run in an environment it was not built for. */
export function evaluateGeckoScript(source: string, filename: string): void {
  const view = new Proxy(globalThis, {
    get: (target, key) => (key === "process" ? undefined : Reflect.get(target, key)),
    has: (target, key) => key !== "process" && Reflect.has(target, key),
  });
  new Function("process", "globalThis", `${source}\n//# sourceURL=${filename}`).call(
    self,
    undefined,
    view,
  );
}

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
  if (typeof self.WorkerGlobalScope === "undefined") self.WorkerGlobalScope = function () {};
  if (!self.location)
    Object.defineProperty(self, "location", { value: new URL(engineUrl), configurable: true });
  if (typeof self.OffscreenCanvas === "undefined") self.OffscreenCanvas = GeckoDecoyCanvas;
}

function styleStub(onCursor: (cursor: string) => void) {
  let cursor = "auto";
  return {
    get cursor() {
      return cursor;
    },
    set cursor(value) {
      if (value === cursor) return;
      cursor = value;
      onCursor(value);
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
    hash = (Math.imul(hash ^ words[i], 0x01000193) + i) | 0;
  return hash;
}

export function installGeckoWorkerHost(options: GeckoHostOptions): GeckoWorkerHost {
  const log = options.log ?? noop;
  prepareGeckoWorkerScope(options.engineUrl);
  const isBun = typeof globalThis.Bun !== "undefined";

  // The engine's pthreads start in a bootstrap (gecko-pthread.ts): under Bun,
  // to give them what Bun's workers lack; where frames go over a port, to
  // export the render thread's frames. The glue's own source is the Blob
  // behind the URL it spawns them with.
  const exportFrames = options.onRenderFrame;
  if (isBun || exportFrames) {
    const blobs = new Map<string, Blob>();
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = createObjectURL(blob);
      blobs.set(url, blob);
      return url;
    };
    const revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      blobs.delete(url);
      revokeObjectURL(url);
    };
    const RealWorker = self.Worker;
    const bootstrap = new URL("./gecko-pthread.ts", import.meta.url).href;
    self.Worker = class extends RealWorker {
      constructor(url, init) {
        const pthread = typeof init?.name === "string" && init.name.startsWith("em-pthread");
        super(pthread ? bootstrap : url, pthread ? { type: "module", name: init.name } : init);
        if (pthread) {
          const channel = exportFrames ? new MessageChannel() : null;
          if (channel) {
            channel.port1.onmessage = ({ data }) => {
              if (data?.type === "frame") exportFrames(data.bitmap);
              else if (data?.type === "error") log(`frame export: ${data.text}`);
            };
            channel.port1.start();
          }
          super.postMessage(
            {
              type: "yore-gecko-pthread",
              name: init.name,
              engineUrl: options.engineUrl,
              source: blobs.get(String(url)),
              frames: channel?.port2,
              glTrace: !!options.glTrace,
              nativeWebGL: options.nativeWebGL,
            },
            channel ? [channel.port2] : [],
          );
        }
      }
      postMessage(message, transfer) {
        return super.postMessage(message, transferable(transfer));
      }
    };
  }

  // The wrapper evaluates the engine glue with a <script> tag.
  const head = {
    appendChild(script) {
      void (async () => {
        try {
          const response = await fetch(script.src);
          if (!response.ok) throw new Error(`engine glue: ${response.status}`);
          evaluateGeckoScript(await response.text(), "gecko-engine.js");
          script.onload?.();
        } catch (error) {
          log(`engine glue failed: ${error?.stack ?? error}`);
          script.onerror?.(error);
        }
      })();
      return script;
    },
  };
  // Elements the wrapper makes: in GPU mode a <div> it wraps the canvas in
  // and the <canvas> it draws popups into. They keep their parents, which the
  // wrapper reads back; the popup canvas is the overlay surface.
  let overlayElement = null;
  const element = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      style: {},
      dataset: {},
      parentElement: null,
      parentNode: null,
      appendChild(child) {
        child.parentElement = child.parentNode = node;
        return child;
      },
      insertBefore(child) {
        child.parentElement = child.parentNode = node;
        return child;
      },
      removeChild(child) {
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
  self.document = {
    head,
    body: head,
    querySelector: () => null,
    getElementById: () => null,
    createElement: (tag) =>
      String(tag).toLowerCase() === "canvas" && overlayElement ? overlayElement : element(tag),
    addEventListener: noop,
    removeEventListener: noop,
  };

  // The wrapper converts wheel units with WheelEvent's constants.
  if (typeof self.WheelEvent === "undefined")
    self.WheelEvent = { DOM_DELTA_PIXEL: 0, DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 };
  if (!self.navigator) self.navigator = {};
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
        log(`frame callback failed: ${error?.stack ?? error}`);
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
        if (paints) log(`frames: ${paints} painted, ${changes} changed in the last second`);
        paints = changes = 0;
      }, 1000)
    : null;
  const listeners = new Map<string, Set<(event: object) => void>>();
  let surface = null;
  // The size input is placed against: the surface's, or in GPU mode the
  // canvas's own (its surface has moved to the render thread).
  let size = () => ({ width: surface.width, height: surface.height });
  let lastPrint = 0;

  const listen = {
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };

  // GPU mode: the engine's emscripten_webgl_create_context("#screen") moves
  // the canvas to its render thread (transferControlToOffscreen), which then
  // draws into it; the size the wrapper sets after that goes to the engine,
  // not the transferred canvas.
  const gpuCanvas = (value, overlay) => {
    surface = value;
    let width = value.width;
    let height = value.height;
    let transferred = false;
    size = () => ({ width, height });
    const parent = element("div");
    const canvas = {
      ...element("canvas"),
      ...listen,
      id: "",
      style: styleStub(options.onCursor),
      get width() {
        return width;
      },
      set width(next) {
        width = next;
        if (!transferred) surface.width = next;
      },
      get height() {
        return height;
      },
      set height(next) {
        height = next;
        if (!transferred) surface.height = next;
      },
      getContext: () => null,
      transferControlToOffscreen() {
        if (transferred) throw new DOMException("already transferred", "InvalidStateError");
        transferred = true;
        return surface;
      },
      getBoundingClientRect: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: width,
        bottom: height,
        width,
        height,
      }),
      focus: noop,
      hasAttribute: () => true,
      setAttribute: noop,
      getAttribute: () => null,
    };
    parent.appendChild(canvas);

    // The popup overlay: what the wrapper paints popups into (on native, a
    // pixel canvas the session publishes).
    const target =
      overlay?.type === "native-pixel-surface"
        ? new SoftwareCanvas(overlay.width, overlay.height)
        : (overlay ?? new OffscreenCanvas(1, 1));
    const context = target.getContext("2d");
    const putImageData = context.putImageData.bind(context);
    context.putImageData = (image, x, y) => {
      putImageData(image, x, y);
      options.onOverlayCommit?.();
    };
    const clearRect = context.clearRect.bind(context);
    context.clearRect = (...args) => {
      clearRect(...args);
      options.onOverlayCommit?.();
    };
    overlayElement = {
      ...element("canvas"),
      style: {},
      get width() {
        return target.width;
      },
      set width(next) {
        target.width = Math.max(1, next);
      },
      get height() {
        return target.height;
      },
      set height(next) {
        target.height = Math.max(1, next);
      },
      getContext: (kind) => (kind === "2d" ? context : null),
    };
    return { element: canvas, surface, overlay: target };
  };

  const host: GeckoWorkerHost = {
    canvas(value, overlay) {
      if (options.gpu) return gpuCanvas(value, overlay);
      surface =
        value?.type === "native-pixel-surface"
          ? new SoftwareCanvas(value.width, value.height)
          : value;
      const context = surface.getContext("2d");
      if (!context) throw new Error("Gecko: the canvas has no 2D context");
      const putImageData = context.putImageData.bind(context);
      context.putImageData = (image, x, y) => {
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
        style: styleStub(options.onCursor),
        parentElement: null,
        parentNode: null,
        get width() {
          return surface.width;
        },
        set width(value) {
          if (surface.width !== value) {
            surface.width = value;
            lastPrint = 0;
          }
        },
        get height() {
          return surface.height;
        },
        set height(value) {
          if (surface.height !== value) {
            surface.height = value;
            lastPrint = 0;
          }
        },
        getContext: (kind) => (kind === "2d" ? context : null),
        getBoundingClientRect: () => ({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: surface.width,
          bottom: surface.height,
          width: surface.width,
          height: surface.height,
        }),
        addEventListener(type, listener) {
          let set = listeners.get(type);
          if (!set) listeners.set(type, (set = new Set()));
          set.add(listener);
        },
        removeEventListener(type, listener) {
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
      let type = String(data.kind);
      let event;
      if (data.ev === "key") {
        event = {
          ...mods,
          type,
          key: String(data.key ?? ""),
          code: String(data.code ?? ""),
          keyCode: Number(data.keyCode) || 0,
          repeat: !!data.repeat,
        };
      } else {
        const { width, height } = size();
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
      const deliver = (name, value) => {
        for (const listener of [...(listeners.get(name) ?? [])]) {
          try {
            listener(value);
          } catch (error) {
            log(`${name} listener failed: ${error?.stack ?? error}`);
          }
        }
      };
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
