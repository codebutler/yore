// A Gecko engine pthread, started from this bootstrap instead of the glue's
// own Blob. Under Bun: Emscripten recognises a pthread worker by
// `WorkerGlobalScope` and a name starting "em-pthread", neither of which a Bun
// worker has, and its glue refuses to run where it sees Node. Where the
// renderer takes frames over a port (browser Skia): the render thread's WebGL
// canvas is one no page shows, so each frame it presents is snapshotted here
// and sent back to the spawning worker (gecko-worker-host.ts), which forwards
// it. On the native desktop the render thread's canvas arrives as a native
// WebGL surface; it becomes a canvas whose WebGL 2 context is ANGLE over that
// surface, committed each time the engine presents. The spawning worker sends
// the name, that port and (native) the WebGL implementation's
// module; messages that arrive before the glue has installed its handler are
// replayed to it. `localStorage["yore.gecko.glTrace"]="1"` logs, on native,
// every WebGL call the binding lacks or that raises a GL error.

/* eslint-disable */
// @ts-nocheck — compatibility adapter for the vendored Gecko engine.

import { prepareGeckoWorkerScope, transferable } from "./gecko-worker-host.ts";
import { startPthread } from "../../../vendor/gecko/gecko-engine.mjs";
import { isNativeWebGLWorkerSurface } from "../renderer/worker-surface-contract.ts";

const post = self.postMessage.bind(self);
self.postMessage = (message, transfer) => post(message, transferable(transfer));

const early: MessageEvent[] = [];
self.onmessage = (event) => void early.push(event);
self.addEventListener("message", async function boot(event) {
  if (event.data?.type !== "yore-gecko-pthread") return;
  self.removeEventListener("message", boot);
  early.length = 0;
  self.onmessage = (later) => void early.push(later);
  prepareGeckoWorkerScope(event.data.engineUrl);
  self.name = event.data.name;
  if (event.data.frames) exportFrames(event.data.frames);
  if (event.data.nativeWebGL) {
    const realization = await import(event.data.nativeWebGL);
    interceptNativeCanvases(realization, !!event.data.glTrace);
    for (const queued of early.splice(0))
      self.dispatchEvent(new MessageEvent("message", { data: queued.data }));
  }
  // The factory installs its handler synchronously. Replay messages right
  // away, as the classic entrypoint did; its returned promise does not
  // represent the pthread's later WASM initialization.
  void startPthread().catch((error) =>
    queueMicrotask(() => {
      throw error;
    }),
  );
  const handler = self.onmessage;
  for (const queued of early.splice(0)) handler?.call(self, queued);
});

/** Native: a native WebGL surface arrives as a descriptor where the glue
 *  expects an OffscreenCanvas, in whichever message carries the thread's
 *  canvases (Emscripten's run message). The glue replaces its message handler
 *  after loading, so `onmessage` becomes an accessor: every handler it
 *  installs sees the message after the descriptor has become a canvas. */
function interceptNativeCanvases(realization, trace: boolean): void {
  const native = nativeWebGL(realization, trace);
  const waiting: MessageEvent[] = [];
  let inner = null;
  let open = false;
  self.onmessage = null;
  Object.defineProperty(self, "onmessage", {
    configurable: true,
    get: () => inner,
    set: (fn) => {
      inner = fn;
      // The glue installs its handler while it is still being evaluated:
      // hand it the queued messages once the evaluation has finished.
      if (fn && !open)
        queueMicrotask(() => {
          open = true;
          for (const queued of waiting.splice(0)) inner?.call(self, queued);
        });
    },
  });
  self.addEventListener("message", (event) => {
    if (event.data?.type === "yore-gecko-pthread") return;
    native.prepare(event.data);
    if (open && inner) inner.call(self, event);
    else waiting.push(event);
  });
}

/** The native render thread's canvas: Emscripten's run message names each
 *  canvas it owns (`offscreenCanvases`); a native WebGL surface there becomes
 *  a canvas whose WebGL 2 context is ANGLE over that surface, committed to the
 *  desktop each time the engine presents. */
function nativeWebGL(realization, trace: boolean) {
  const views = new Set();
  let presents = 0;
  const send = self.postMessage;
  self.postMessage = (message, transfer) => {
    if (message?.handler === "geckoOnPresent")
      for (const view of views) {
        const ok = view.commit();
        if (trace && presents++ < 5)
          console.log(
            `[gecko-gl] present ${presents} commit=${ok} ${view.width}x${view.height} error=0x${view.gl.getError().toString(16)}`,
          );
      }
    return send(message, transfer);
  };
  return {
    prepare(data) {
      const canvases = data?.offscreenCanvases;
      if (!canvases || typeof canvases !== "object") return;
      for (const info of Object.values(canvases)) {
        if (!info || !isNativeWebGLWorkerSurface(info.offscreenCanvas)) continue;
        if (trace) console.log(`[gecko-gl] native surface for canvas ${info.id}`);
        info.offscreenCanvas = nativeCanvas(info.offscreenCanvas, realization, views, trace);
      }
    },
  };
}

function nativeCanvas(surface, realization, views, trace) {
  // Emscripten checks `instanceof OffscreenCanvas` (the decoy class here).
  const Base = self.OffscreenCanvas;
  let width = surface.width;
  let height = surface.height;
  let view = null;
  let gl = null;
  const canvas = Object.create(Base.prototype);
  const listeners = new Map();
  Object.assign(canvas, {
    id: "",
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    getContext(kind, attributes) {
      if (kind !== "webgl2") return null;
      if (!view) {
        view = realization.openNativeWorkerWebGL(surface, attributes ?? {});
        if (!view) return null;
        views.add(view);
        view.resize(width, height);
        view.onContextLost(() => {
          for (const fn of listeners.get("webglcontextlost") ?? []) fn({ preventDefault() {} });
        });
        Object.defineProperty(view.gl, "canvas", { value: canvas, configurable: true });
        // The glue tells a WebGL 1 context from a WebGL 2 one by class.
        self.WebGL2RenderingContext ??= view.gl.constructor;
        self.WebGLRenderingContext ??= class WebGLRenderingContext {};
        gl = trace ? traced(view.gl) : view.gl;
      }
      return gl;
    },
  });
  Object.defineProperty(canvas, "width", {
    get: () => width,
    set: (next) => {
      width = Math.max(1, next | 0);
      view?.resize(width, height);
    },
  });
  Object.defineProperty(canvas, "height", {
    get: () => height,
    set: (next) => {
      height = Math.max(1, next | 0);
      view?.resize(width, height);
    },
  });
  return canvas;
}

/** Bring-up trace: what the engine asks of the native WebGL 2 binding that it
 *  does not have, and which parameters and extensions it queries. Each name
 *  is logged once. */
function traced(gl) {
  const seen = new Set();
  let pending = 0;
  const once = (line) => {
    if (seen.has(line)) return;
    seen.add(line);
    console.log(`[gecko-gl] ${line}`);
  };
  return new Proxy(gl, {
    get(target, name) {
      const value = Reflect.get(target, name, target);
      if (value === undefined && typeof name === "string") {
        once(`missing ${name}`);
        // Keep going so one run lists every missing call (drawing is wrong).
        if (/^[a-z]/.test(name) && name !== "canvas")
          return (...args) => {
            once(`called missing ${name}/${args.length}`);
            return null;
          };
      }
      if (typeof value !== "function") return value;
      if (name === "getParameter")
        return (pname) => {
          const result = value.call(target, pname);
          once(
            `getParameter 0x${Number(pname).toString(16)} -> ${result === null ? "null" : typeof result}`,
          );
          return result;
        };
      if (name === "getExtension")
        return (ext) => {
          const result = value.call(target, ext);
          once(`getExtension ${ext} -> ${result ? "yes" : "no"}`);
          return result;
        };
      if (name === "getError")
        return () => {
          const held = pending;
          pending = 0;
          return held || value.call(target);
        };
      return (...args) => {
        try {
          return value.apply(target, args);
        } catch (error) {
          once(`threw ${String(name)}: ${error?.message ?? error}`);
          throw error;
        } finally {
          // Which call raised a GL error (kept for the engine's getError).
          const code = target.getError();
          if (code) {
            pending ||= code;
            const shown = args.map((a) =>
              typeof a === "number" ? `0x${a.toString(16)}` : a === null ? "null" : typeof a,
            );
            once(`error 0x${code.toString(16)} from ${String(name)}(${shown.join(", ")})`);
          }
        }
      };
    },
  });
}

/** Snapshot the render thread's WebGL canvas each time the engine presents
 *  (the glue reports a present with a geckoOnPresent message, after the frame
 *  is drawn) and send it on `port`. The drawing buffer is preserved between
 *  presents so the snapshot sees the frame, not a cleared buffer. */
function exportFrames(port: MessagePort): void {
  let canvas = null;
  const getContext = OffscreenCanvas.prototype.getContext;
  OffscreenCanvas.prototype.getContext = function (kind, attributes) {
    if (kind === "webgl2" || kind === "webgl") {
      canvas = this;
      return getContext.call(this, kind, { ...attributes, preserveDrawingBuffer: true });
    }
    return getContext.call(this, kind, attributes);
  };
  let busy = false;
  let again = false;
  const snapshot = async () => {
    if (busy) return void (again = true);
    busy = true;
    try {
      do {
        again = false;
        const bitmap = await createImageBitmap(canvas);
        port.postMessage({ type: "frame", bitmap }, [bitmap]);
      } while (again);
    } catch (error) {
      port.postMessage({ type: "error", text: String(error?.message ?? error) });
    } finally {
      busy = false;
    }
  };
  const send = self.postMessage;
  self.postMessage = (message, transfer) => {
    if (canvas && message?.handler === "geckoOnPresent") void snapshot();
    return send(message, transfer);
  };
}
