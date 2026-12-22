// Emscripten pthreads under Bun, for glue built to run on Node as well as the
// web (Executor's). That glue sees Node in Bun (`process.versions.node`) and
// starts each pthread as a `node:worker_threads` Worker. Bun gives such a
// worker a global `postMessage`, but delivers what its parent posts only to
// `parentPort`, never to the global `onmessage`; the glue, seeing the
// `postMessage`, skips the `parentPort` bridge it installs under Node and
// listens on `onmessage`. Every pthread then misses its "load" message, and the
// runtime waits on its pthread pool forever with no error (the boot stopped
// at one run dependency left, on the JIT desktop and on iOS alike).
//
// A Bun Web Worker takes the same `workerData` and delivers to `onmessage`. So
// the Worker the glue reads from `node:worker_threads` becomes a Web Worker
// with the Node `.on()` the glue's Node path calls as well. Called by the
// worker host before it loads such glue; elsewhere (a browser, Node) it does
// nothing.

type NodeListener = (value: unknown) => void;

/** The Node `on()` events the adapter carries, by the Web Worker event each is. */
const NODE_EVENTS = { message: "message", error: "error" } as const;

/** A Web Worker that also answers Node's `on("message" | "error", fn)`.
 *  Listeners given to `on()` take a message's data and an error's error; while
 *  any are registered for an event, the matching `on…` property is not also
 *  called, so a glue that sets both (`worker.onmessage = …` and
 *  `worker.on("message", data => worker.onmessage({ data }))`, as Emscripten's
 *  does) handles each message once. */
export function nodeStyleWorker(Base: typeof Worker): typeof Worker {
  return class NodeStyleWorker extends Base {
    #listeners: Record<keyof typeof NODE_EVENTS, NodeListener[]> = { message: [], error: [] };
    #onmessage: ((event: MessageEvent) => unknown) | null = null;
    #onerror: ((event: ErrorEvent) => unknown) | null = null;

    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      super.onmessage = (event: MessageEvent) => {
        const listeners = this.#listeners.message;
        if (listeners.length) for (const listener of listeners) listener(event.data);
        else this.#onmessage?.(event);
      };
      super.onerror = (event: ErrorEvent) => {
        const listeners = this.#listeners.error;
        const failure: unknown = event.error ?? new Error(event.message);
        if (listeners.length) for (const listener of listeners) listener(failure);
        else this.#onerror?.(event);
      };
    }

    override get onmessage() {
      return this.#onmessage;
    }
    override set onmessage(handler: ((event: MessageEvent) => unknown) | null) {
      this.#onmessage = handler;
    }
    override get onerror() {
      return this.#onerror;
    }
    override set onerror(handler: ((event: ErrorEvent) => unknown) | null) {
      this.#onerror = handler;
    }

    on(event: string, listener: NodeListener): this {
      if (event !== "message" && event !== "error")
        throw new TypeError(`A pthread Web Worker has no Node "${event}" event`);
      this.#listeners[event].push(listener);
      return this;
    }
  };
}

/** Makes `node:worker_threads`' Worker a Node-style Web Worker in this thread,
 *  under Bun only. Returns whether it did. */
export function startEmscriptenNodePthreadsAsWebWorkers(): boolean {
  if (typeof (globalThis as { Bun?: unknown }).Bun === "undefined") return false;
  if (typeof Worker === "undefined") return false;
  const scope = globalThis as {
    process?: { getBuiltinModule?: (name: string) => unknown };
  };
  const threads = scope.process?.getBuiltinModule?.("node:worker_threads");
  if (threads === null || typeof threads !== "object") return false;
  Reflect.set(threads, "Worker", nodeStyleWorker(Worker));
  return true;
}
