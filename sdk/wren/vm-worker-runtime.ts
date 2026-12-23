// One module instance per worker/VM: a suspended dialog cannot stall another
// VM, and even a tight wasm loop is killable by terminating this worker.
import { createMainVM } from "./main.ts";
import type { createDebugEngine } from "./debug-engine.ts";
import { setImportRoots } from "./module-names.ts";
import type { WorkerScope } from "../platform/worker-scope.ts";
import { BLOCK, ENDED, RESUME } from "./bindings/emit-wren.ts";
import type {
  SurfaceHost,
  SurfaceHostEvents,
  SurfaceMessage,
} from "../platform/drawing/surface-host-contract.ts";
import { registerSurface, type DrawingSurface } from "../platform/drawing/surfaces.ts";
import { RecordingSurface } from "../platform/drawing/recording-surface.ts";
import { GENERATED_LOCAL_MODULES } from "./generated/local.ts";
import { localLoader, type LocalLoader } from "./local-loader.ts";
import { errorMessage, type WrenEngine } from "./types.ts";
import { wallMs } from "./watchdog-debug.ts";
import { transferableBytes, type Request, type Response } from "./worker-protocol.ts";

/**
 * Serves one Wren VM in this worker. `createSurfaceHost` makes its surface
 * host. `debugEngine` is the debugger (debug-engine.ts):
 * YoreOS's worker (vm-worker.ts) hands it in, and a packaged app's worker
 * does not, so a VM asked for with a debugger there fails to start rather
 * than run undebugged.
 */
export function serveWrenWorker<Surface extends SurfaceMessage>(
  scope: WorkerScope<Exclude<Request, { readonly type: "surface" }> | Surface, Response>,
  createSurfaceHost: (events: SurfaceHostEvents) => SurfaceHost<Surface>,
  debugEngine?: typeof createDebugEngine,
): void {
  let vm: WrenEngine | null = null;

  let nextCall = 0;
  let traceRuns = false;
  let traceBridge = false;
  type BridgeTrace = {
    calls: Record<string, number>;
    posts: Record<string, number>;
    waitMs: number;
    started: number;
  };
  let activeBridge: BridgeTrace | null = null;
  let requests = Promise.resolve();
  const pending = new Map<
    number,
    {
      resolve: (value: string | Uint8Array) => void;
      reject: (error: Error) => void;
    }
  >();

  function call(
    name: string,
    arg: string | Uint8Array,
    context?: number,
  ): Promise<string | Uint8Array> {
    // A parked call goes back to waiting: the blocks it ran early are done.
    // End their frames now, or a Canvas painted while its program waits (a
    // dialog's chart, painted while `showDialog` waits) would show nothing
    // until the call returns, and would never be asked to paint again.
    if (name === RESUME) return endEarlyFrames().then(() => send(name, arg, context));
    return send(name, arg, context);
  }

  async function endEarlyFrames(): Promise<void> {
    const ids = await surfaces.flush();
    scope.postMessage({ type: "frames", committed: ids });
  }

  function send(
    name: string,
    arg: string | Uint8Array,
    context?: number,
  ): Promise<string | Uint8Array> {
    const id = nextCall++;
    const trace = activeBridge;
    if (trace) trace.calls[name] = (trace.calls[name] ?? 0) + 1;
    const started = trace ? performance.now() : 0;
    return new Promise((resolve, reject) => {
      pending.set(id, {
        resolve: (value) => {
          if (trace) trace.waitMs += performance.now() - started;
          resolve(value);
        },
        reject: (error) => {
          if (trace) trace.waitMs += performance.now() - started;
          reject(error);
        },
      });
      if (typeof arg === "string") scope.postMessage({ type: "call", id, name, arg, context });
      else {
        const bytes = transferableBytes(arg);
        scope.postMessage({ type: "callBin", id, name, arg: bytes, context }, [bytes.buffer]);
      }
    });
  }

  // The VM-thread bindings (set by init when the VM answers local calls).
  let local: LocalLoader | null = null;

  // Drawing surfaces (sdk/platform/drawing/surface-host.ts): CanvasKit loads
  // with the first one, and work waits for a surface still being attached.
  const surfaceEvents: SurfaceHostEvents = {
    picture: (surface, value) => {
      scope.postMessage({ type: "drawing-picture", surface, value });
    },
    trace: (text) => {
      scope.postMessage({ type: "drawTrace", text });
    },
    pictureDrawn: (surface) => {
      scope.postMessage({ type: "pictureDrawn", surface });
    },
    // A program's canvases are not read back (DrawingThread.read is absent).
    pixels: () => {},
    failed: (message) => {
      scope.postMessage({ type: "write", text: `[drawing] ${message}\n` });
    },
  };
  const surfaces: SurfaceHost<Surface> = createSurfaceHost(surfaceEvents);

  // A canvas taken out of its window lets its surface go at once, though a
  // Paint for it may be queued here or on the page, or be waiting in a host
  // call half way through. That is no mistake of the program's: what such a
  // Paint draws goes nowhere, and its text still has a size (an estimate).
  // An id this thread never held is still refused (`drawingBackend`).
  const letGo: DrawingSurface = { begin: (frame) => new RecordingSurface().begin(frame) };

  function surfaceMessage(data: Surface): void {
    if (data.op === "detach") {
      // A recording surface is detached here: the surface host never had it.
      if (recording.delete(data.surface)) {
        registerSurface(data.surface, letGo);
        return;
      }
      surfaces.handle(data);
      // Once the host has dropped it, and before anything that waits on that.
      void surfaces.ready().then(() => {
        registerSurface(data.surface, letGo);
      });
      return;
    }
    // A Paint follows an attach: have the Painter's bindings ready for it
    // rather than loading them on its first call.
    if (data.op === "attach") void local?.load("gui/drawing").catch(() => {});
    surfaces.handle(data);
  }

  // Recording surfaces (DrawingThread.record): registered here, where the
  // program's Painter looks its surface up, and read back once a Paint ran.
  // No CanvasKit: nothing is drawn.
  const recording = new Map<number, RecordingSurface>();

  function recordSurface(surface: number): void {
    const recorder = new RecordingSurface({ images: "bytes" });
    recording.set(surface, recorder);
    registerSurface(surface, recorder);
    // A Paint follows: have the Painter's bindings ready for it.
    void local?.load("gui/drawing").catch(() => {});
  }

  /** End the frames the request drew: the surfaces that showed a new one. */
  async function committedSurfaces(): Promise<{ committed?: number[] }> {
    const ids = await surfaces.flush();
    return ids.length ? { committed: ids } : {};
  }

  scope.onMessage((data) => {
    if (data.type === "surface") {
      surfaceMessage(data);
      return;
    }
    if (data.type === "record") {
      recordSurface(data.surface);
      return;
    }
    if (data.type === "recorded") {
      const recorder = recording.get(data.surface);
      if (recorder)
        scope.postMessage({
          type: "result",
          id: data.id,
          result: 0,
          recorded: [...recorder.end(data.frame)],
        });
      else
        scope.postMessage({
          type: "result",
          id: data.id,
          error: `drawing: no recording surface ${String(data.surface)}`,
        });
      return;
    }
    if (data.type === "reply") {
      const job = pending.get(data.id);
      pending.delete(data.id);
      // A host call's answer may carry blocks fired while the program waited
      // in it (`Callbacks_.early_`): a Canvas's Paint among them, its surface
      // attached just before (the page posts the attach first). Like a fresh
      // interpret, it waits for that attach, or its Painter finds no surface
      // ("this canvas is not drawn here"): a form whose canvas mounts while
      // its show() call is parked paints inside that call.
      void surfaces.ready().then(() => {
        if ("error" in data) job?.reject(new Error(data.error));
        else job?.resolve(data.result);
      });
      return;
    }
    const started = wallMs();
    // An interpret owns its drawing until it publishes the result. Starting
    // the next interpret before the previous flush can end the next painter's
    // frame while it is suspended in a host call. Replies and surface
    // messages above must still run immediately to unblock the current job.
    const run = async () => {
      let bridge: BridgeTrace | null = null;
      try {
        let result = 0;
        if (data.type === "inspect") {
          if (!vm?.inspectGlobals) throw new Error("wren: worker not initialized");
          const globals = await vm.inspectGlobals();
          scope.postMessage({ type: "result", id: data.id, result: 0, globals });
          return;
        }
        if (data.type === "seed") {
          if (!vm) throw new Error("wren: worker not initialized");
          await vm.setRandomSeed(data.seed);
          scope.postMessage({ type: "result", id: data.id, result: 0 });
          return;
        }
        if (data.type === "replace") {
          if (!vm) throw new Error("wren: worker not initialized");
          const replaced = await vm.replaceMethods(data.target, data.source);
          scope.postMessage({
            type: "result",
            id: data.id,
            result: replaced.code,
            detail: replaced.detail,
          });
          return;
        }
        if (data.type === "init") {
          if (data.debug && !debugEngine) throw new Error("wren: this worker has no debugger");
          // The page's roots: this realm has no filesystem to ask.
          setImportRoots(data.importRoots ?? null);
          traceRuns = data.watchdogTrace === true;
          traceBridge = data.bridgeTrace === true;
          // `@wren-thread vm` modules are answered here, in the program's own
          // thread: no trip to the page. Each loads on its first call
          // (local-loader.ts), so a program that never uses one loads nothing.
          const loader = data.local
            ? localLoader(
                GENERATED_LOCAL_MODULES,
                [],
                data.localTrace
                  ? (text) => {
                      scope.postMessage({ type: "localTrace", text });
                    }
                  : undefined,
              )
            : null;
          local = loader;
          vm = await createMainVM(
            {
              ...(loader
                ? {
                    local: (args) => loader.call(args),
                    localBinary: (wire) => loader.binary(wire),
                    releaseLocal: (id) => {
                      loader.release(id);
                    },
                    loadLocal: (module) => loader.load(module),
                  }
                : {}),
              write: (text) => {
                scope.postMessage({ type: "write", text });
              },
              onError: (kind, module, line, message, _post, context) => {
                scope.postMessage({ type: "error", kind, module, line, message, context });
              },
              call: async (name, arg, context) => (await call(name, arg, context)) as string,
              callBin: async (name, arg, context) => (await call(name, arg, context)) as Uint8Array,
              post: (name, arg, frames, context) => {
                if (activeBridge) activeBridge.posts[name] = (activeBridge.posts[name] ?? 0) + 1;
                scope.postMessage({
                  type: "post",
                  name,
                  arg,
                  context,
                  ...(frames ? { frames } : {}),
                });
              },
            },
            data.bootstrap,
            data.debug &&
              debugEngine &&
              data.control &&
              data.mailbox && {
                create: debugEngine,
                control: data.control,
                mailbox: data.mailbox,
                offset: data.debug.offset,
                send: (message) => {
                  scope.postMessage(message);
                },
                stopOnErrors: data.debug.stopOnErrors === true,
                trace: data.debug.trace === true,
              },
            data.watchdog && data.control ? { control: data.control } : undefined,
            data.modules ?? {},
            data.mainPath,
            data.checkAnnotations === true,
            data.randomSeed,
            () => {
              scope.postMessage({ type: "post", name: BLOCK, arg: "0" });
            },
            () => {
              scope.postMessage({ type: "post", name: ENDED, arg: "0" });
            },
          );
        } else {
          if (!vm) throw new Error("wren: worker not initialized");
          await surfaces.ready();
          if (traceBridge) {
            bridge = { calls: {}, posts: {}, waitMs: 0, started: wallMs() };
            activeBridge = bridge;
          }
          result = await vm.interpret(data.source, {
            debug: data.debug,
            debugOffset: data.debugOffset,
            stepInto: data.stepInto,
            watchTag: data.id + 1,
          });
        }
        scope.postMessage({
          type: "result",
          id: data.id,
          result,
          ...(await committedSurfaces()),
          ...(traceRuns ? { ran: [started, wallMs()] as [number, number] } : {}),
          ...(bridge ? { bridge: { ...bridge, runMs: wallMs() - started } } : {}),
        });
      } catch (error) {
        scope.postMessage({
          type: "result",
          id: data.id,
          error: errorMessage(error),
          ...(await committedSurfaces()),
        });
      } finally {
        activeBridge = null;
      }
    };
    const settle = (error: unknown) => {
      // A failed surface flush must settle the request (and release the queue).
      scope.postMessage({ type: "result", id: data.id, error: errorMessage(error) });
    };
    // Only interprets draw, so only they wait their turn. Inspecting globals,
    // replacing methods or seeding still answer while a program is parked in
    // a host call, as Watches and Apply Code Changes need.
    if (data.type === "interpret") requests = requests.then(run).catch(settle);
    else void run().catch(settle);
  });
}
