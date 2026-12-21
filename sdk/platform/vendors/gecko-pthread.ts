import { workerMessage } from "./worker-host-values.ts";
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

import {
  prepareGeckoWorkerScope,
  transferable,
  installGeckoGlobal,
  geckoRecord,
  geckoWorkerFailure,
  geckoTemplateText,
  geckoText,
  isGeckoNativeSurface,
} from "./gecko-worker-host.ts";
import type { NativeWorkerWebGLModule } from "../webgl-worker.ts";
import type { NativeWebGLWorkerSurface, WorkerWebGL } from "../renderer/worker-surface-contract.ts";
import { startPthread as startGeckoPthread } from "../../../vendor/gecko/gecko-engine.mjs";
import { isNativeWebGLWorkerSurface } from "../renderer/worker-surface-contract.ts";

interface PthreadBoot {
  type: "yore-gecko-pthread";
  engineUrl: string;
  name: string;
  frames?: MessagePort;
  nativeWebGL?: string;
  glTrace?: boolean;
  threadFullDebug?: boolean;
}
function isPthreadBoot(value: unknown): value is PthreadBoot {
  return (
    geckoRecord(value) &&
    value.type === "yore-gecko-pthread" &&
    typeof value.engineUrl === "string" &&
    typeof value.name === "string" &&
    (value.frames === undefined || value.frames instanceof MessagePort) &&
    (value.nativeWebGL === undefined || typeof value.nativeWebGL === "string") &&
    (value.glTrace === undefined || typeof value.glTrace === "boolean") &&
    (value.threadFullDebug === undefined || typeof value.threadFullDebug === "boolean")
  );
}
function isNativeRealization(value: unknown): value is NativeWorkerWebGLModule {
  return geckoRecord(value) && typeof value.openNativeWorkerWebGL === "function";
}
function capturePost() {
  const post: unknown = Reflect.get(globalThis, "postMessage");
  if (typeof post !== "function") throw new TypeError("Gecko pthread has no postMessage");
  return (message: unknown, transfer?: unknown): void => {
    Reflect.apply(post, undefined, [message, transfer]);
  };
}
const nativePost: unknown = Reflect.get(globalThis, "postMessage");
if (typeof nativePost !== "function") throw new TypeError("Gecko pthread has no postMessage");
self.postMessage = (message: unknown, transfer?: unknown) => {
  Reflect.apply(nativePost, self, [message, transferable(transfer)]);
};
const early: MessageEvent<unknown>[] = [];
let observePthreadMessage: ((data: unknown) => void) | null = null;
// Registered before `self.onmessage` so diagnostic state (pthread_ptr,
// wasmMemory) is captured before Emscripten's `handleMessage` enters a
// long-running pthread entry point like the app thread.
self.addEventListener("message", (event: MessageEvent<unknown>) => {
  observePthreadMessage?.(event.data);
});
self.onmessage = (event: MessageEvent<unknown>) => {
  early.push(event);
};
function boot(event: MessageEvent<unknown>): void {
  const data: unknown = event.data;
  if (!geckoRecord(data) || data.type !== "yore-gecko-pthread") return;
  if (!isPthreadBoot(data)) throw new TypeError("Malformed Gecko pthread boot message");
  self.removeEventListener("message", boot);
  early.length = 0;
  self.onmessage = (later: MessageEvent<unknown>) => {
    early.push(later);
  };
  if (data.threadFullDebug) installPthreadFullDebug(data.name);
  void startPthread(data).catch(geckoWorkerFailure);
}

/** Detailed pthread diagnostics: captures uncaught error/rejection stacks
 *  with unlimited frames, linear memory size, wasm compiles, and JIT stack
 *  calibration probes inside the module pthread before Emscripten starts. */
function installPthreadFullDebug(name: string): void {
  (Error as ErrorConstructor & { stackTraceLimit?: number }).stackTraceLimit = Infinity;
  let ptr: unknown = null;
  let compiles = 0;
  let lastReport = 0;
  let pendingProbe: WebAssembly.Instance | null = null;
  let memory: WebAssembly.Memory | null = null;
  let lastReportedReason: unknown = null;
  const report = (entry: Record<string, unknown>) => {
    self.postMessage({ ...entry, name, ptr });
  };
  const reportProbe = () => {
    if (!pendingProbe) return;
    const probeDepth = pendingProbe.exports.d;
    if (typeof probeDepth !== "function") {
      pendingProbe = null;
      return;
    }
    const depth = Number(Reflect.apply(probeDepth, undefined, []));
    if (depth < 50) return;
    report({
      geckoThread: "probe",
      depth,
      limit: Math.max(200000, Math.min(2800000, Math.floor(depth * 800 * 0.6))),
    });
    pendingProbe = null;
  };
  observePthreadMessage = (data: unknown) => {
    if (!geckoRecord(data)) return;
    if (data.cmd === 1 && data.wasmMemory instanceof WebAssembly.Memory) {
      memory = data.wasmMemory;
      return;
    }
    if (data.cmd !== 2) return;
    if (!("pthread_ptr" in data) || !("start_routine" in data) || !("arg" in data)) return;
    ptr = data.pthread_ptr;
    report({ geckoThread: "run", start: data.start_routine, arg: data.arg });
  };
  const death = (reason: unknown) => {
    if (reason != null && reason === lastReportedReason) return;
    lastReportedReason = reason;
    const message =
      reason instanceof Error
        ? reason.message || String(reason)
        : geckoRecord(reason) && typeof reason.message === "string" && reason.message
          ? reason.message
          : geckoText(reason);
    const stack =
      reason instanceof Error
        ? reason.stack || ""
        : geckoRecord(reason) && typeof reason.stack === "string"
          ? reason.stack
          : "";
    if (compiles) report({ geckoThread: "compiles", n: compiles, at: performance.now() });
    report({
      geckoThread: "death",
      message,
      stack,
      memBytes: memory ? memory.buffer.byteLength : undefined,
    });
  };
  self.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    death(event.reason);
  });
  self.addEventListener("error", (event: ErrorEvent) => {
    death(event.error ?? event.message);
  });
  const OriginalModule = WebAssembly.Module;
  WebAssembly.Module = new Proxy(OriginalModule, {
    construct(target, args: unknown[]) {
      reportProbe();
      const mod = Reflect.construct(target, args, target) as WebAssembly.Module;
      compiles++;
      const now = performance.now();
      if (compiles === 1 || now - lastReport >= 2000) {
        report({ geckoThread: "compiles", n: compiles, at: now });
        lastReport = now;
      }
      return mod;
    },
  });
  const OriginalInstance = WebAssembly.Instance;
  WebAssembly.Instance = new Proxy(OriginalInstance, {
    construct(target, args: unknown[]) {
      reportProbe();
      if (!memory && geckoRecord(args[1]))
        scan: for (const ns of Object.values(args[1])) {
          if (!geckoRecord(ns)) continue;
          for (const value of Object.values(ns))
            if (value instanceof WebAssembly.Memory) {
              memory = value;
              break scan;
            }
        }
      const instance = Reflect.construct(target, args, target) as WebAssembly.Instance;
      const exports = instance.exports;
      if (typeof exports.r === "function" && typeof exports.d === "function")
        pendingProbe = instance;
      return instance;
    },
  });
}
async function startPthread(data: PthreadBoot): Promise<void> {
  prepareGeckoWorkerScope(data.engineUrl);
  self.name = data.name;
  if (data.frames) exportFrames(data.frames);
  if (data.nativeWebGL) {
    const realization: unknown = await import(data.nativeWebGL);
    if (!isNativeRealization(realization))
      throw new TypeError("Gecko native WebGL module has no factory");
    interceptNativeCanvases(realization, !!data.glTrace);
    for (const queued of early.splice(0))
      self.dispatchEvent(new MessageEvent("message", { data: queued.data }));
  }
  // The factory installs its handler synchronously. Replay messages right
  // away, as the classic entrypoint did; its returned promise does not
  // represent the pthread's later WASM initialization.
  startGeckoPthread().catch((error: unknown) => {
    queueMicrotask(() => {
      throw error;
    });
  });
  const handler = self.onmessage;
  for (const queued of early.splice(0)) handler?.call(self, queued);
}
self.addEventListener("message", boot);

/** Native: a native WebGL surface arrives as a descriptor where the glue
 *  expects an OffscreenCanvas, in whichever message carries the thread's
 *  canvases (Emscripten's run message). The glue replaces its message handler
 *  after loading, so `onmessage` becomes an accessor: every handler it
 *  installs sees the message after the descriptor has become a canvas. */
function interceptNativeCanvases(realization: NativeWorkerWebGLModule, trace: boolean): void {
  const native = nativeWebGL(realization, trace);
  const waiting: MessageEvent<unknown>[] = [];
  let inner: unknown = null;
  let open = false;
  self.onmessage = null;
  Object.defineProperty(self, "onmessage", {
    configurable: true,
    get: () => inner,
    set: (fn: unknown) => {
      inner = fn;
      // The glue installs its handler while it is still being evaluated:
      // hand it the queued messages once the evaluation has finished.
      if (fn && !open)
        queueMicrotask(() => {
          open = true;
          for (const queued of waiting.splice(0)) {
            if (typeof inner === "function") Reflect.apply(inner, self, [queued]);
          }
        });
    },
  });
  self.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (geckoRecord(event.data) && event.data.type === "yore-gecko-pthread") return;
    native.prepare(event.data);
    if (open && typeof inner === "function") Reflect.apply(inner, self, [event]);
    else waiting.push(event);
  });
}

/** The native render thread's canvas: Emscripten's run message names each
 *  canvas it owns (`offscreenCanvases`); a native WebGL surface there becomes
 *  a canvas whose WebGL 2 context is ANGLE over that surface, committed to the
 *  desktop each time the engine presents. */
function nativeWebGL(realization: NativeWorkerWebGLModule, trace: boolean) {
  const views = new Set<WorkerWebGL>();
  let presents = 0;
  const send = capturePost();
  self.postMessage = (message: unknown, transfer?: unknown) => {
    if (geckoRecord(message) && message.handler === "geckoOnPresent")
      for (const view of views) {
        const ok = view.commit();
        if (trace && presents++ < 5)
          console.log(
            `[gecko-gl] present ${String(presents)} commit=${String(ok)} ${String(view.width)}x${String(view.height)} error=0x${view.gl.getError().toString(16)}`,
          );
      }
    send(message, transfer);
  };
  return {
    prepare(data: unknown) {
      const canvases = geckoRecord(data) ? data.offscreenCanvases : undefined;
      if (!canvases || typeof canvases !== "object") return;
      for (const info of Object.values(canvases)) {
        if (!geckoRecord(info) || !isNativeWebGLWorkerSurface(info.offscreenCanvas)) continue;
        if (!isGeckoNativeSurface(info.offscreenCanvas))
          throw new TypeError("Malformed Gecko native WebGL surface");
        if (trace) console.log(`[gecko-gl] native surface for canvas ${geckoText(info.id)}`);
        info.offscreenCanvas = nativeCanvas(info.offscreenCanvas, realization, views, trace);
      }
    },
  };
}

function nativeCanvas(
  surface: NativeWebGLWorkerSurface,
  realization: NativeWorkerWebGLModule,
  views: Set<WorkerWebGL>,
  trace: boolean,
) {
  // Emscripten checks `instanceof OffscreenCanvas` (the decoy class here).
  const Base: unknown = Reflect.get(globalThis, "OffscreenCanvas");
  if (typeof Base !== "function") throw new TypeError("Gecko pthread has no canvas constructor");
  const prototype: unknown = Reflect.get(Base, "prototype");
  if (!geckoRecord(prototype)) throw new TypeError("Gecko canvas constructor has no prototype");
  let width = surface.width;
  let height = surface.height;
  let view: WorkerWebGL | null = null;
  let gl: WebGLRenderingContext | null = null;
  const created: unknown = Object.create(prototype);
  if (!geckoRecord(created)) throw new TypeError("Gecko canvas allocation failed");
  const canvas = created;
  const listeners = new Map<string, Set<(event: { preventDefault(): void }) => unknown>>();
  Object.assign(canvas, {
    id: "",
    addEventListener(type: string, fn: (event: { preventDefault(): void }) => unknown) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn);
    },
    removeEventListener(type: string, fn: (event: { preventDefault(): void }) => unknown) {
      listeners.get(type)?.delete(fn);
    },
    getContext(kind: string, attributes?: WebGLContextAttributes) {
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
        const webgl2: unknown = Reflect.get(globalThis, "WebGL2RenderingContext");
        if (webgl2 == null) installGeckoGlobal("WebGL2RenderingContext", view.gl.constructor);
        const webgl1: unknown = Reflect.get(globalThis, "WebGLRenderingContext");
        if (webgl1 == null) {
          // oxlint-disable-next-line typescript/no-extraneous-class -- The pinned glue uses this constructor only as its WebGL1 instanceof marker.
          installGeckoGlobal("WebGLRenderingContext", class WebGLRenderingContext {});
        }
        gl = trace ? traced(view.gl) : view.gl;
      }
      return gl;
    },
  });
  Object.defineProperty(canvas, "width", {
    get: () => width,
    set: (next: number) => {
      width = Math.max(1, next | 0);
      view?.resize(width, height);
    },
  });
  Object.defineProperty(canvas, "height", {
    get: () => height,
    set: (next: number) => {
      height = Math.max(1, next | 0);
      view?.resize(width, height);
    },
  });
  return canvas;
}

/** Bring-up trace: what the engine asks of the native WebGL 2 binding that it
 *  does not have, and which parameters and extensions it queries. Each name
 *  is logged once. */
function traced(gl: WebGLRenderingContext): WebGLRenderingContext {
  const seen = new Set<string>();
  let pending = 0;
  const once = (line: string) => {
    if (seen.has(line)) return;
    seen.add(line);
    console.log(`[gecko-gl] ${line}`);
  };
  return new Proxy(gl, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name, target);
      if (value === undefined && typeof name === "string") {
        once(`missing ${name}`);
        // Keep going so one run lists every missing call (drawing is wrong).
        if (/^[a-z]/.test(name) && name !== "canvas")
          return (...args: unknown[]) => {
            once(`called missing ${name}/${String(args.length)}`);
            return null;
          };
      }
      if (typeof value !== "function") return value;
      if (name === "getParameter")
        return (pname: unknown) => {
          const result: unknown = Reflect.apply(value, target, [pname]);
          once(
            `getParameter 0x${Number(pname).toString(16)} -> ${result === null ? "null" : typeof result}`,
          );
          return result;
        };
      if (name === "getExtension")
        return (ext: string) => {
          const result: unknown = Reflect.apply(value, target, [ext]);
          once(`getExtension ${ext} -> ${result ? "yes" : "no"}`);
          return result;
        };
      if (name === "getError")
        return (): unknown => {
          const held = pending;
          pending = 0;
          return held || Reflect.apply(value, target, []);
        };
      return (...args: unknown[]): unknown => {
        try {
          return Reflect.apply(value, target, args);
        } catch (error) {
          once(`threw ${String(name)}: ${geckoTemplateText(workerMessage(error) ?? error)}`);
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
  const rendering: { canvas: OffscreenCanvas | null } = { canvas: null };
  const getContext: unknown = Reflect.get(OffscreenCanvas.prototype, "getContext");
  if (typeof getContext !== "function") throw new TypeError("Gecko canvas has no getContext");
  Object.defineProperty(OffscreenCanvas.prototype, "getContext", {
    value: function (this: OffscreenCanvas, kind: string, attributes?: unknown): unknown {
      if (kind === "webgl2" || kind === "webgl") {
        rendering.canvas = this;
        return Reflect.apply(getContext, this, [
          kind,
          Object.assign({}, attributes, { preserveDrawingBuffer: true }),
        ]);
      }
      return Reflect.apply(getContext, this, [kind, attributes]);
    },
  });
  let busy = false;
  let again = false;
  const snapshotAgain = (): boolean => again;
  const snapshot = async () => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      do {
        again = false;
        const selected = rendering.canvas;
        if (!selected) throw new Error("Gecko has no rendered canvas to snapshot");
        const bitmap = await createImageBitmap(selected);
        port.postMessage({ type: "frame", bitmap }, [bitmap]);
      } while (snapshotAgain());
    } catch (error) {
      port.postMessage({
        type: "error",
        text: geckoText(workerMessage(error) ?? error),
      });
    } finally {
      busy = false;
    }
  };
  const send = capturePost();
  self.postMessage = (message: unknown, transfer?: unknown) => {
    if (rendering.canvas && geckoRecord(message) && message.handler === "geckoOnPresent")
      void snapshot().catch(geckoWorkerFailure);
    send(message, transfer);
  };
}
