// Track the first pthread run (the app thread) before importing the engine.
// Background worker errors can leave that thread healthy, so only its death
// stops the session. Detailed debug mode runs inside the module pthread
// bootstrap (gecko-pthread.ts) and reports back via `geckoThread` messages.

type ThreadReport = {
  geckoThread: "run" | "compiles" | "probe" | "death";
  name: string;
  ptr: unknown;
  start?: unknown;
  arg?: unknown;
  n?: number;
  at?: number;
  depth?: number;
  limit?: number;
  message?: string;
  stack?: string;
  memBytes?: number;
};

function stackSummary(stack: string): string {
  const frames = stack.split("\n").filter((line) => /^\s*at /.test(line));
  const keys = frames.map((line) => line.trim().replace(/:0x[\da-f]+/g, ""));
  let cycle = 0;
  let repeats = 0;
  for (let size = 3; size <= Math.min(100, Math.floor(keys.length / 2)); size++) {
    let hits = 0;
    for (let i = 0; i + 2 * size <= keys.length; i++) {
      let matches = true;
      for (let j = 0; j < size; j++)
        if (keys[i + j] !== keys[i + size + j]) {
          matches = false;
          break;
        }
      if (matches) hits++;
    }
    if (hits * size > repeats * cycle) {
      cycle = size;
      repeats = hits;
    }
  }
  const head = frames.slice(0, 60);
  const tail = frames.length > 100 ? frames.slice(-40) : frames.slice(60);
  return `frames=${String(frames.length)} cycle=${String(cycle || "unknown")} repeated=${String(repeats)}\n${head.join("\n")}${tail.length ? `\n...\n${tail.join("\n")}` : ""}`;
}

export function installGeckoThreadDebug(
  enabled: boolean,
  _detailed: boolean,
  diagnostics?: () => Record<string, number | null> | null,
  sessionDebug = false,
): void {
  const BaseWorker = self.Worker;
  const log = (text: string) => {
    self.postMessage({ type: "thread-log", text });
  };
  const appThreads = new WeakSet<Worker>();
  let appThreadSeen = false;
  self.Worker = class extends BaseWorker {
    private threadPtr: unknown = null;
    private threadName: string | null = null;
    override postMessage(message: unknown, transfer: Transferable[]): void;
    override postMessage(message: unknown, options?: StructuredSerializeOptions): void;
    override postMessage(
      message: unknown,
      options?: Transferable[] | StructuredSerializeOptions,
    ): void {
      const data = message as
        | null
        | undefined
        | {
            cmd?: number;
            pthread_ptr?: unknown;
            start_routine?: unknown;
            arg?: unknown;
          };
      if (this.threadName && data?.cmd === 2) {
        this.threadPtr = data.pthread_ptr;
        if (!appThreadSeen) {
          appThreads.add(this);
          appThreadSeen = true;
        }
        if (enabled)
          log(
            `[gecko-thread] run ptr=${String(this.threadPtr)} name=${this.threadName} start=${String(data.start_routine)} arg=${String(data.arg)}`,
          );
      }
      if (Array.isArray(options)) super.postMessage(message, options);
      else super.postMessage(message, options);
    }
    constructor(url: string | URL, options?: WorkerOptions) {
      const pthread = options?.name?.startsWith("em-pthread") ?? false;
      const classic = pthread && options?.type !== "module";
      const name = options?.name || "em-pthread";
      super(url, options);
      if (!pthread) return;
      this.threadName = name;
      if (enabled) log(`[gecko-thread] worker ${name} classic=${String(classic)}`);
      let fatal = false;
      let deathReported = false;
      const stop = (detail: string) => {
        if (fatal) return;
        fatal = true;
        if (enabled) {
          try {
            const state = diagnostics?.();
            if (state) log(`[gecko-thread] fatal-state ${JSON.stringify(state)}`);
          } catch {
            /* diagnostic reads must not mask a thread death */
          }
        }
        self.postMessage({ type: "fatal", text: detail });
      };
      this.addEventListener(
        "message",
        (event: MessageEvent<Partial<ThreadReport> | null | undefined>) => {
          const data = event.data;
          if (!data || typeof data !== "object" || !data.geckoThread) return;
          event.stopImmediatePropagation();
          if (!enabled) return;
          const prefix = `ptr=${String(data.ptr)} name=${String(data.name)}`;
          switch (data.geckoThread) {
            case "run":
              log(
                `[gecko-thread] run ${prefix} start=${String(data.start)} arg=${String(data.arg)}`,
              );
              break;
            case "compiles":
              log(`[gecko-thread] compiles ${prefix} n=${String(data.n)} at=${String(data.at)}`);
              break;
            case "probe":
              log(
                `[gecko-thread] probe ${prefix} depth=${String(data.depth)} limit=${String(data.limit)}`,
              );
              break;
            case "death":
              deathReported = true;
              log(
                `[gecko-thread] DEATH ${prefix} ${String(data.message)}` +
                  (data.memBytes === undefined ? "" : ` memBytes=${String(data.memBytes)}`),
              );
              log(`[gecko-thread] STACK ${prefix}\n${stackSummary(data.stack || "")}`);
              log(`[gecko-thread] RAW STACK ${prefix}\n${data.stack || "<empty>"}`);
              if (appThreads.has(this))
                stop(`pthread ${String(data.ptr)}: ${data.message || "worker error"}`);
              break;
          }
        },
      );
      this.addEventListener("error", (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        // The listener above takes ownership of this event, so Emscripten's
        // worker.onerror no longer emits its usual pthread error line.
        if (sessionDebug)
          log(
            `[gecko-thread] pthread error ptr=${String(this.threadPtr)} name=${name}: ${event.message || "worker error"}`,
          );
        if (enabled && !fatal && !deathReported) {
          const prefix = `ptr=${String(this.threadPtr)} name=${name}`;
          log(`[gecko-thread] DEATH ${prefix} ${event.message}`);
          const stack = (event.error as Error | null)?.stack;
          if (stack) {
            log(`[gecko-thread] STACK ${prefix}\n${stackSummary(stack)}`);
            log(`[gecko-thread] RAW STACK ${prefix}\n${stack}`);
          }
        }
        if (!appThreadSeen || appThreads.has(this))
          stop(`pthread ${name}: ${event.message || "worker error"}`);
      });
    }
  };
}
