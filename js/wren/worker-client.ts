import { createModuleWorker } from "../make-worker.ts";
import {
  ABORT,
  CONTROL_BYTES,
  RESUME,
  RESUME_CODES,
  writeBreakpoints,
  PAUSE,
  type RawDebugPause,
} from "./debug-protocol.ts";
import {
  errorMessage,
  type VMHost,
  type WrenDebugger,
  type WrenEngine,
  type WrenWatchdog,
  type WrenWatchdogOptions,
} from "./types.ts";
import { createWatchdog, DEFAULT_BUDGET_MS } from "./watchdog.ts";
import { transferableBytes, type Request, type Response } from "./worker-protocol.ts";

export type ClientDebug = {
  /** Bootstrap line count (source-lines.ts). */
  offset: number;
  onPause(pause: RawDebugPause): void;
};

// Main-backend IDs are nonnegative C table slots. Worker IDs occupy a
// separate range; their local C slot is always 0 and never crosses the API.
let nextVMId = -1;

export async function createWorkerVM(
  host: VMHost,
  bootstrap: string,
  onDeath: () => void,
  debug?: ClientDebug,
  watchdogOpts?: WrenWatchdogOptions,
): Promise<WrenEngine> {
  // GitHub Pages serves the worker script through sw.js. Chromium blocks that
  // reconstructed top-level module worker (ERR_BLOCKED_BY_RESPONSE); the Blob
  // shim in createModuleWorker is the path that actually starts.
  let worker: Worker | null = createModuleWorker(new URL("./vm-worker.ts", import.meta.url));
  let alive = true;
  let nextRequest = 0;
  let death: Error | null = null;
  type Settled = { result: number; detail?: string };
  const pending = new Map<number, { resolve: (s: Settled) => void; reject: (e: Error) => void }>();
  // Stops block the worker and a runaway script never reads its messages, so
  // the debugger and the watchdog talk to it through shared memory.
  const control = debug || watchdogOpts ? new SharedArrayBuffer(CONTROL_BYTES) : null;
  const words = control ? new Int32Array(control) : null;
  let paused = false;
  // Interprets whose clock runs (not init: the bootstrap is ours, not the
  // caller's). Library dispatch counts: a Bus handler can spin too.
  const timed = new Set<number>();
  const clock =
    watchdogOpts && words
      ? createWatchdog({
          budgetMs: watchdogOpts.budgetMs ?? DEFAULT_BUDGET_MS,
          onNotResponding: () => watchdogOpts.onNotResponding(watchdogControl!),
          onResponding: () => watchdogOpts.onResponding?.(),
        })
      : null;

  function die(error: Error) {
    if (!worker) return;
    alive = false;
    paused = false;
    clock?.dispose();
    death = error;
    worker.terminate();
    worker = null;
    for (const job of pending.values()) job.reject(error);
    pending.clear();
    onDeath();
  }

  function request(message: Request): Promise<number> {
    return settle(message).then((settled) => settled.result);
  }

  function settle(message: Request): Promise<Settled> {
    if (!worker) return Promise.reject(death!);
    return new Promise((resolve, reject) => {
      pending.set(message.id, { resolve, reject });
      try {
        worker!.postMessage(message);
      } catch (error) {
        die(new Error(errorMessage(error)));
      }
    });
  }

  async function call(message: Extract<Response, { type: "call" | "callBin" }>) {
    // The worker is parked until the reply: control is back with the page.
    clock?.parked();
    try {
      const result =
        message.type === "call"
          ? await host.call(message.name, message.arg)
          : transferableBytes(await host.callBin(message.name, message.arg));
      // A promise may outlive disposal. Never reply to a dead worker (or
      // detach the host's result buffer after its consumer has been killed).
      if (!worker) return;
      const reply: Request = { type: "reply", id: message.id, result };
      clock?.unparked();
      worker.postMessage(reply, typeof result === "string" ? [] : [result.buffer]);
    } catch (error) {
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

  worker.onmessage = ({ data }: MessageEvent<Response>) => {
    if (!worker) return;
    try {
      switch (data.type) {
        case "write":
          host.write(data.text);
          break;
        case "error":
          host.onError(data.kind, data.module, data.line, data.message);
          break;
        case "call":
        case "callBin":
          void call(data);
          break;
        case "paused":
          paused = true;
          clock?.debugPaused(true);
          debug?.onPause(data.pause);
          break;
        case "result": {
          const job = pending.get(data.id);
          pending.delete(data.id);
          if (timed.delete(data.id)) clock?.interpretSettled();
          if ("error" in data) job?.reject(new Error(data.error));
          else job?.resolve({ result: data.result, detail: data.detail });
          break;
        }
      }
    } catch (error) {
      die(new Error(errorMessage(error)));
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    die(new Error(event.message || "wren: worker failed"));
  };
  worker.onmessageerror = () => die(new Error("wren: worker message could not be decoded"));

  const debuggerControl: WrenDebugger | undefined = words
    ? {
        setBreakpoints: (lines) => writeBreakpoints(words, lines),
        pause: () => Atomics.store(words, PAUSE, 1),
        resume(action) {
          if (!paused || !worker) return;
          paused = false;
          clock?.debugPaused(false);
          Atomics.store(words, RESUME, RESUME_CODES[action]);
          Atomics.notify(words, RESUME);
        },
        isPaused: () => paused,
      }
    : undefined;

  const watchdogControl: WrenWatchdog | undefined =
    clock && words
      ? {
          end() {
            if (!clock.notResponding() || !worker) return;
            Atomics.store(words, ABORT, 1);
          },
          wait: () => clock.wait(),
          notResponding: () => clock.notResponding(),
        }
      : undefined;

  const vm: WrenEngine = {
    id: nextVMId--,
    interpret: (source, opts) => {
      if (opts?.debug && !debug) return Promise.reject(new Error("wren: VM has no debugger"));
      const id = nextRequest++;
      const done = request({
        type: "interpret",
        id,
        source,
        debug: opts?.debug,
        ...(opts?.debugOffset !== undefined ? { debugOffset: opts.debugOffset } : {}),
      });
      if (clock && worker) {
        timed.add(id);
        clock.interpretStarted();
      }
      return done;
    },
    replaceMethods: (target, source) =>
      settle({ type: "replace", id: nextRequest++, target, source }).then((settled) => ({
        code: settled.result,
        detail: settled.detail ?? "",
      })),
    alive: () => alive,
    dispose: () => die(new Error("wren: VM disposed")),
    ...(debuggerControl ? { debugger: debuggerControl } : {}),
    ...(watchdogControl ? { watchdog: watchdogControl } : {}),
  };
  try {
    await request({
      type: "init",
      id: nextRequest++,
      bootstrap,
      ...(control ? { control } : {}),
      ...(debug ? { debug: { offset: debug.offset } } : {}),
      ...(watchdogOpts ? { watchdog: true } : {}),
    });
    return vm;
  } catch (error) {
    vm.dispose();
    throw error;
  }
}
