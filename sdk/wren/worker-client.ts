import { defined } from "./invariants.ts";
import type { HostWorker } from "../platform/host-worker.ts";
import { wrenWorkers } from "./worker-factory.ts";
import { postDrawingTarget } from "../platform/drawing/drawing-target.ts";
import { claimRemoteDrawingTarget } from "../gui/internal/remote-canvas-targets.ts";
import type { DrawingSurfaceEvents, DrawingThread } from "../platform/drawing/thread.ts";
import type { PainterCommand } from "../platform/drawing/recording-surface.ts";

import { readLocalStorage } from "../platform/storage.ts";

/** `localStorage["yore.wrench.frameDebug"]="1"`: the worker traces its
 *  drawing too (CanvasKit's load, each frame's flush) as `[wrench-frame]`. */
const FRAME_DEBUG = "yore.wrench.frameDebug";

/** The site's root, where a worker fetches CanvasKit and fonts from. */
const SITE_ROOT = new URL("../../", import.meta.url).href;
import {
  ABORT,
  ABORT_ANY,
  COMMAND,
  CONTROL_BYTES,
  MAILBOX_BYTES,
  RESUME,
  RESUME_CODES,
  SYNC,
  writeBreakpoints,
  writeMailbox,
  writeMailboxJSON,
  PAUSE,
  type DebugCommand,
  type DebugReply,
  type RawDebugPause,
} from "./debug-protocol.ts";
import {
  errorMessage,
  type EngineDebugger,
  type VMHost,
  type WrenEngine,
  type WrenDebugVariable,
  type WrenWatchdog,
  type WrenWatchdogOptions,
} from "./types.ts";
import { createWatchdog, DEFAULT_BUDGET_MS } from "./watchdog.ts";
import { wallMs, watchdogDebugEnabled, wdbg } from "./watchdog-debug.ts";
import { transferableBytes, type Request, type Response } from "./worker-protocol.ts";
import { ATTACH_DEBUG } from "../platform/drawing/kit-module.ts";
import { flagLog } from "../platform/perf-debug.ts";
import { importRoots } from "./module-names.ts";

export type ClientDebug = {
  /** Bootstrap line count (source-lines.ts). */
  offset: number;
  stopOnErrors?: boolean;
  onPause(pause: RawDebugPause): void;
  trace?: (line: string) => void;
};

// Main-backend IDs are nonnegative C table slots. Worker IDs occupy a
// separate range; their local C slot is always 0 and never crosses the API.
let nextVMId = -1;

export async function createWorkerVM(
  host: VMHost,
  bootstrap: string,
  /** The VM's end: `null` when disposed, the error when its thread died
   *  (a send failed, the worker crashed or exited). */
  onDeath: (error: Error | null) => void,
  debug?: ClientDebug,
  watchdogOpts?: WrenWatchdogOptions,
  modules: Readonly<Record<string, string>> = {},
  mainPath?: string,
  checkAnnotations = false,
  randomSeed?: number,
): Promise<WrenEngine> {
  // GitHub Pages serves the worker script through sw.js. Chromium blocks that
  // reconstructed top-level module worker (ERR_BLOCKED_BY_RESPONSE); the Blob
  // shim supplied by the browser factory is the path that actually starts.
  const owned = wrenWorkers.create();
  let worker: HostWorker<Request, Response> | null = owned.worker;
  const bridgeDebug = readLocalStorage("yore.wren.bridgeDebug") === "1";
  let alive = true;
  let nextRequest = 0;
  let death: Error | null = null;
  type Settled = {
    result: number;
    detail?: string;
    globals?: WrenDebugVariable[];
    recorded?: PainterCommand[];
  };
  const pending = new Map<number, { resolve: (s: Settled) => void; reject: (e: Error) => void }>();
  // Stops block the worker and a runaway script never reads its messages, so
  // the debugger and the watchdog talk to it through shared memory.
  const control = debug || watchdogOpts ? new SharedArrayBuffer(CONTROL_BYTES) : null;
  const words = control ? new Int32Array(control) : null;
  const mailbox = debug ? new SharedArrayBuffer(MAILBOX_BYTES) : null;
  let paused = false;
  // Commands to a stopped worker go one at a time: the mailbox holds one.
  let commands: Promise<unknown> = Promise.resolve();
  const replies: Array<{ resolve: (reply: DebugReply) => void; reject: (e: Error) => void }> = [];
  // Interprets whose clock runs (not init: the bootstrap is ours, not the
  // caller's). Library dispatch counts: a Bus handler can spin too.
  const timed = new Set<number>();
  // When each timed interpret was sent (yore.wren.watchdogDebug only).
  const sent = new Map<number, number>();
  const clock =
    watchdogOpts && words
      ? createWatchdog({
          budgetMs: watchdogOpts.budgetMs ?? DEFAULT_BUDGET_MS,
          onNotResponding: () => {
            watchdogOpts.onNotResponding(defined(watchdogControl, "watchdogControl must exist"));
          },
          onResponding: () => watchdogOpts.onResponding?.(),
          ...(watchdogOpts.timers ? { timers: watchdogOpts.timers } : {}),
        })
      : null;

  /** Settles when the terminated worker's thread has exited. */
  let exited = Promise.resolve();
  function die(error: Error, disposed = false) {
    if (!worker) return;
    if (!disposed) flagLog(ATTACH_DEBUG, "canvas-attach", "wren vm died", error.message);
    alive = false;
    paused = false;
    clock?.dispose();
    death = error;
    worker = null;
    // A script spinning in a loop (`while (true) {}`) that has run long
    // enough to be optimized gives JavaScriptCore no point to stop its thread
    // at: Bun ended one only seconds after terminate() (1-15 s idle, 30 s and
    // more under load). End the script first through the interrupt hook, so
    // the thread is back in its event loop when the termination lands. Only
    // VMs with a watchdog install the hook.
    if (words && watchdogOpts) Atomics.store(words, ABORT, ABORT_ANY);
    exited = owned.dispose();
    for (const job of pending.values()) job.reject(error);
    pending.clear();
    for (const reply of replies.splice(0)) reply.reject(error);
    onDeath(disposed ? null : error);
  }

  type Settling = Exclude<Request, { type: "surface" | "record" }>;

  function request(message: Settling): Promise<number> {
    return settle(message).then((settled) => settled.result);
  }

  const pendingClaims = new Set<Promise<void>>();
  const drainClaims = async (): Promise<void> => {
    while (pendingClaims.size > 0) {
      await Promise.all(pendingClaims);
    }
  };
  const afterClaims = (send: () => void): void => {
    if (pendingClaims.size === 0) {
      send();
      return;
    }
    void drainClaims().then(send);
  };

  function settle(message: Settling): Promise<Settled> {
    if (!worker) return Promise.reject(defined(death, "death must exist"));
    return new Promise((resolve, reject) => {
      pending.set(message.id, { resolve, reject });
      afterClaims(() => {
        if (!worker) return;
        try {
          worker.postMessage(message);
        } catch (error) {
          die(new Error(errorMessage(error)));
        }
      });
    });
  }

  async function call(message: Extract<Response, { type: "call" | "callBin" }>) {
    // The worker is parked until the reply: control is back with the page.
    clock?.parked();
    try {
      const result =
        message.type === "call"
          ? await host.call(message.name, message.arg, message.context)
          : transferableBytes(await host.callBin(message.name, message.arg, message.context));
      // A host call's reply may carry `Callbacks_.early_` blocks (such as a
      // Canvas's Paint) for a surface whose async remote-target claim started
      // during this call. Wait for every in-flight claim to post `surface:
      // attach` before unparking the worker with the reply.
      await drainClaims();
      // A promise may outlive disposal. Never reply to a dead worker (or
      // detach the host's result buffer after its consumer has been killed).
      if (!worker) return;
      const reply: Request = { type: "reply", id: message.id, result };
      clock?.unparked();
      worker.postMessage(reply, typeof result === "string" ? [] : [result.buffer]);
    } catch (error) {
      await drainClaims();
      if (!worker) return;
      try {
        const reply: Request = { type: "reply", id: message.id, error: errorMessage(error) };
        clock?.unparked();
        worker.postMessage(reply);
      } catch (error) {
        die(new Error(errorMessage(error)));
      }
    }
  }

  worker.onMessage((data) => {
    if (!worker) return;
    try {
      switch (data.type) {
        case "drawing-picture":
          surfaceEvents.get(data.surface)?.picture(data.value);
          break;
        case "write":
          host.write(data.text);
          if (bridgeDebug) console.log("[wren-bridge] stdout", data.text);
          break;
        case "pictureDrawn":
          surfaceEvents.get(data.surface)?.committed();
          break;
        case "frames":
          settled(data.committed);
          break;
        case "drawTrace":
          console.log("[wrench-frame] worker", data.text);
          break;
        case "localTrace":
          console.log("[wren-local] worker", data.text);
          break;
        case "error":
          host.onError(data.kind, data.module, data.line, data.message, false, data.context);
          break;
        case "call":
        case "callBin":
          void call(data);
          break;
        case "post":
          host.post?.(data.name, data.arg, data.frames, data.context);
          break;
        case "paused":
          paused = true;
          clock?.debugPaused(true);
          host.debugPaused?.(true);
          debug?.onPause(data.pause);
          break;
        case "trace":
          debug?.trace?.(data.text);
          break;
        case "debugReply":
          replies.shift()?.resolve(data.reply);
          break;
        case "syncCall":
        case "syncCallBin":
          void syncCall(data);
          break;
        case "result": {
          const job = pending.get(data.id);
          pending.delete(data.id);
          if (timed.has(data.id) && watchdogDebugEnabled()) {
            const now = wallMs();
            const ran = "ran" in data && data.ran;
            wdbg(
              `result #${String(data.id)}`,
              ran
                ? `worker ran ${(ran[1] - ran[0]).toFixed(1)} ms, started ${(ran[0] - (sent.get(data.id) ?? ran[0])).toFixed(1)} ms after send, read ${(now - ran[1]).toFixed(1)} ms after it finished`
                : "",
            );
          }
          if ("bridge" in data && data.bridge) {
            performance.mark(`wren-bridge:${String(data.id)}:worker-start`, {
              startTime: data.bridge.started - performance.timeOrigin,
            });
            performance.mark(`wren-bridge:${String(data.id)}:result`);
            console.log(
              "[wren-bridge]",
              `interpret #${String(data.id)}`,
              JSON.stringify({
                calls: data.bridge.calls,
                posts: data.bridge.posts,
                waitMs: Math.round(data.bridge.waitMs * 10) / 10,
                runMs: Math.round(data.bridge.runMs * 10) / 10,
              }),
            );
          }
          sent.delete(data.id);
          if (timed.delete(data.id)) clock?.interpretSettled();
          settled(data.committed);
          if ("error" in data) job?.reject(new Error(data.error));
          else
            job?.resolve({
              result: data.result,
              detail: data.detail,
              globals: data.globals,
              recorded: data.recorded,
            });
          break;
        }
      }
    } catch (error) {
      die(new Error(errorMessage(error)));
    }
  });
  /** A host call from code a command runs on the stopped worker, which waits
   *  on SYNC for the answer in the mailbox. */
  async function syncCall(message: {
    type: "syncCall" | "syncCallBin";
    name: string;
    arg: string | Uint8Array;
    context?: number;
  }) {
    let bytes: Uint8Array;
    let flags = 0;
    try {
      bytes =
        message.type === "syncCall"
          ? new TextEncoder().encode(
              await host.call(message.name, message.arg as string, message.context),
            )
          : await host.callBin(message.name, message.arg as Uint8Array, message.context);
    } catch (error) {
      bytes = new TextEncoder().encode(errorMessage(error));
      flags = 1;
    }
    if (!worker || !mailbox || !words) return;
    try {
      writeMailbox(mailbox, bytes, flags);
    } catch (error) {
      writeMailbox(mailbox, new TextEncoder().encode(errorMessage(error)), 1);
    }
    Atomics.store(words, SYNC, 1);
    Atomics.notify(words, SYNC);
  }

  /** Sends one command to the stopped worker; resolves with its reply. */
  function command<R extends DebugReply>(cmd: DebugCommand): Promise<R> {
    const run = commands.then(
      () =>
        new Promise<R>((resolve, reject) => {
          if (!worker || !words || !mailbox) {
            reject(death ?? new Error("wren: VM disposed"));
            return;
          }
          if (!paused) {
            reject(new Error("wren: the program is not stopped"));
            return;
          }
          // Written first: a command too large for the mailbox rejects here,
          // before any reply is expected for it.
          writeMailboxJSON(mailbox, cmd);
          replies.push({ resolve: resolve as (reply: DebugReply) => void, reject });
          Atomics.store(words, RESUME, COMMAND);
          Atomics.notify(words, RESUME);
        }),
    );
    commands = run.catch(() => {});
    return run;
  }

  worker.onError((error) => {
    die(error instanceof Error ? error : new Error(errorMessage(error)));
  });
  owned.signal.addEventListener(
    "abort",
    () => {
      die(new Error("wren: worker exited"));
    },
    {
      once: true,
    },
  );

  const debuggerControl: EngineDebugger | undefined =
    words && debug
      ? {
          setBreakpoints: (lines) => {
            writeBreakpoints(words, lines);
          },
          pause: () => Atomics.store(words, PAUSE, 1),
          resume(action) {
            if (!paused || !worker) return;
            paused = false;
            clock?.debugPaused(false);
            host.debugPaused?.(false);
            // After any command still in flight: the worker clears the resume
            // word once it has read a command.
            void commands.then(() => {
              if (!worker) return;
              Atomics.store(words, RESUME, RESUME_CODES[action]);
              Atomics.notify(words, RESUME);
            });
          },
          isPaused: () => paused,
          evaluate: (source, opts) =>
            command<Extract<DebugReply, { op: "evaluate" }>>({
              op: "evaluate",
              frame: opts?.frame ?? 0,
              source,
              expression: opts?.expression ?? true,
            }).then((reply) => reply.result),
          children: (ref) =>
            command<Extract<DebugReply, { op: "children" }>>({ op: "children", ref }).then(
              (reply) => reply.children,
            ),
          setNextStatement: (line) =>
            command<Extract<DebugReply, { op: "setLine" }>>({ op: "setLine", line }).then(
              (reply) => reply.result,
            ),
          interpretStopped: (source) =>
            command<Extract<DebugReply, { op: "interpret" }>>({ op: "interpret", source }).then(
              (reply) => reply.result,
            ),
          replaceStopped: (target, source) =>
            command<Extract<DebugReply, { op: "replace" }>>({ op: "replace", target, source }).then(
              (reply) => ({ code: reply.code, detail: reply.detail }),
            ),
        }
      : undefined;

  const watchdogControl: WrenWatchdog | undefined =
    clock && words
      ? {
          end() {
            if (!clock.notResponding() || !worker) return;
            // The worker runs interprets in order, so the oldest timed one is
            // the one computing. Its tag is its request id + 1 (vm-worker.ts).
            const running = timed.values().next();
            if (running.done) return;
            Atomics.store(words, ABORT, running.value + 1);
          },
          wait: () => {
            clock.wait();
          },
          notResponding: () => clock.notResponding(),
        }
      : undefined;

  // Drawing: a Canvas hands its surface to this worker, where the program's
  // Painter draws on it (sdk/platform/drawing/canvaskit-surface.ts).
  const surfaceEvents = new Map<number, DrawingSurfaceEvents>();
  let nextSurface = 0;
  const post = (message: Request) => {
    afterClaims(() => {
      try {
        worker?.postMessage(message);
      } catch (error) {
        die(new Error(errorMessage(error)));
      }
    });
  };
  const drawing: DrawingThread = {
    attach(transfer, size, appearance, events, options) {
      const surface = ++nextSurface;
      surfaceEvents.set(surface, events);
      const sendAttach = (resolved: typeof transfer) => {
        if (!worker || !surfaceEvents.has(surface)) return;
        flagLog(ATTACH_DEBUG, "canvas-attach", "wren attach", {
          surface,
          target: resolved.type,
        });
        try {
          postDrawingTarget(worker, resolved, {
            type: "surface",
            op: "attach",
            surface,
            size,
            appearance,
            root: SITE_ROOT,
            trace: readLocalStorage(FRAME_DEBUG) === "1",
            ...(options?.software ? { software: true } : {}),
          });
        } catch (error) {
          flagLog(
            ATTACH_DEBUG,
            "canvas-attach",
            "wren attach failed",
            surface,
            errorMessage(error),
          );
          die(new Error(errorMessage(error)));
        }
      };
      if (worker) {
        const claimed = claimRemoteDrawingTarget(transfer);
        if (claimed) {
          const wait = claimed
            .then(
              (resolved) => {
                sendAttach(resolved);
              },
              (error: unknown) => {
                console.warn("[wren] remote canvas drawing claim failed:", error);
              },
            )
            .finally(() => {
              pendingClaims.delete(wait);
            });
          pendingClaims.add(wait);
        } else {
          sendAttach(transfer);
        }
      }
      return surface;
    },
    resize: (surface, size) => {
      post({ type: "surface", op: "resize", surface, size });
    },
    picture: (surface, frame, picture) => {
      post({ type: "surface", op: "picture", surface, frame, picture });
    },
    appearance: (surface, appearance) => {
      post({ type: "surface", op: "appearance", surface, appearance });
    },
    detach(surface) {
      surfaceEvents.delete(surface);
      post({ type: "surface", op: "detach", surface });
    },
    record() {
      const surface = ++nextSurface;
      post({ type: "record", surface });
      return surface;
    },
    recorded: (surface, frame) =>
      settle({ type: "recorded", id: nextRequest++, surface, frame }).then(
        (settled) => settled.recorded ?? [],
      ),
  };
  /** A request finished: its frames reached their surfaces, and every
   *  canvas waiting on a frame hears that the worker is free again. */
  const settled = (committed: readonly number[] | undefined) => {
    for (const id of committed ?? []) surfaceEvents.get(id)?.committed();
    for (const events of surfaceEvents.values()) events.idle();
  };

  const vm: WrenEngine = {
    id: nextVMId--,
    drawing,
    interpret: (source, opts) => {
      if (opts?.debug && !debug) return Promise.reject(new Error("wren: VM has no debugger"));
      const id = nextRequest++;
      const done = request({
        type: "interpret",
        id,
        source,
        debug: opts?.debug,
        ...(opts?.debugOffset !== undefined ? { debugOffset: opts.debugOffset } : {}),
        ...(opts?.debug && opts.stepInto ? { stepInto: true } : {}),
      });
      if (clock && worker) {
        timed.add(id);
        if (watchdogDebugEnabled()) {
          sent.set(id, wallMs());
          wdbg(`interpret #${String(id)} sent: ${JSON.stringify(source.trim().slice(0, 40))}`);
        }
        clock.interpretStarted();
      }
      return done;
    },
    replaceMethods: (target, source) =>
      settle({ type: "replace", id: nextRequest++, target, source }).then((settled) => ({
        code: settled.result,
        detail: settled.detail ?? "",
      })),
    setRandomSeed: (seed) =>
      settle({ type: "seed", id: nextRequest++, seed }).then(() => undefined),
    alive: () => alive,
    inspectGlobals: () =>
      settle({ type: "inspect", id: nextRequest++ }).then((settled) => settled.globals ?? []),
    dispose: () => {
      die(new Error("wren: VM disposed"), true);
      return exited;
    },
    ...(debuggerControl ? { debugger: debuggerControl } : {}),
    ...(watchdogControl ? { watchdog: watchdogControl } : {}),
  };
  try {
    await settle({
      type: "init",
      id: nextRequest++,
      bootstrap,
      modules: { ...modules },
      ...(mainPath ? { mainPath } : {}),
      importRoots: { ...importRoots() },
      ...(checkAnnotations ? { checkAnnotations: true } : {}),
      ...(randomSeed !== undefined ? { randomSeed } : {}),
      local: true,
      ...(readLocalStorage("yore.wren.localDebug") === "1" ? { localTrace: true } : {}),
      ...(control ? { control } : {}),
      ...(mailbox ? { mailbox } : {}),
      ...(debug
        ? {
            debug: {
              offset: debug.offset,
              stopOnErrors: debug.stopOnErrors,
              ...(debug.trace ? { trace: true } : {}),
            },
          }
        : {}),
      ...(watchdogOpts ? { watchdog: true } : {}),
      ...(watchdogOpts && watchdogDebugEnabled() ? { watchdogTrace: true } : {}),
      ...(bridgeDebug ? { bridgeTrace: true } : {}),
    });
    return vm;
  } catch (error) {
    try {
      await vm.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Wren startup and cleanup both failed");
    }
    throw error;
  }
}
