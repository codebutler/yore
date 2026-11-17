// Track the first pthread run (the app thread) before importing the engine.
// Background worker errors can leave that thread healthy, so only its death
// stops the session. Detailed debug mode injects a classic pthread prelude.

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

function pthreadPreludeDetailed(name: string): void {
  (Error as ErrorConstructor & { stackTraceLimit: number }).stackTraceLimit = Infinity;
  let ptr: unknown = null;
  let compiles = 0;
  let lastReport = 0;
  const report = (entry: Omit<ThreadReport, "name" | "ptr">) => {
    self.postMessage({ ...entry, name, ptr });
  };
  let pendingProbe: WebAssembly.Instance | null = null;
  // The engine's shared linear memory, from the first instance that imports
  // one: a death reports its size, to tell a full 4 GiB heap from corruption.
  let memory: WebAssembly.Memory | null = null;
  const reportProbe = () => {
    if (!pendingProbe) return;
    const depth = Number((pendingProbe.exports.d as () => unknown)());
    if (depth < 50) return;
    report({
      geckoThread: "probe",
      depth,
      limit: Math.max(200000, Math.min(2800000, Math.floor(depth * 800 * 0.6))),
    });
    pendingProbe = null;
  };
  self.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (!data || typeof data !== "object" || !("cmd" in data) || data.cmd !== 2) return;
    if (!("pthread_ptr" in data) || !("start_routine" in data) || !("arg" in data)) return;
    ptr = data.pthread_ptr;
    report({ geckoThread: "run", start: data.start_routine, arg: data.arg });
  });
  const death = (reason: unknown) => {
    const error = reason as { message?: string; stack?: string } | null;
    if (compiles) report({ geckoThread: "compiles", n: compiles, at: performance.now() });
    report({
      geckoThread: "death",
      message: error?.message || String(reason),
      stack: error?.stack || "",
      memBytes: memory ? memory.buffer.byteLength : undefined,
    });
  };
  self.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    death(event.reason);
  });
  self.addEventListener("error", (event: ErrorEvent) => {
    death(event.error || event.message);
  });

  const OriginalModule = WebAssembly.Module;
  WebAssembly.Module = new Proxy(OriginalModule, {
    construct(target, args: unknown[]) {
      reportProbe();
      // Reflect constructs this exact native constructor; argument validation stays native.
      const module = Reflect.construct(target, args, target) as WebAssembly.Module;
      compiles++;
      const now = performance.now();
      if (compiles === 1 || now - lastReport >= 2000) {
        report({ geckoThread: "compiles", n: compiles, at: now });
        lastReport = now;
      }
      return module;
    },
  });
  const OriginalInstance = WebAssembly.Instance;
  WebAssembly.Instance = new Proxy(OriginalInstance, {
    construct(target, args: unknown[]) {
      reportProbe();
      if (!memory && args[1] && typeof args[1] === "object")
        scan: for (const ns of Object.values(args[1] as Record<string, unknown>))
          for (const value of Object.values((ns ?? {}) as Record<string, unknown>))
            if (value instanceof WebAssembly.Memory) {
              memory = value;
              break scan;
            }
      const instance = Reflect.construct(target, args, target) as WebAssembly.Instance;
      const exports = instance.exports;
      if (typeof exports.r === "function" && typeof exports.d === "function")
        pendingProbe = instance;
      return instance;
    },
  });
}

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
  detailed: boolean,
  diagnostics?: () => Record<string, number | null> | null,
  sessionDebug = false,
): void {
  if (enabled && detailed) {
    // The engine gives pthreads its own source Blob. Insert the prelude into
    // that Blob so self.location and Emscripten's script URL stay intact.
    const BaseBlob = self.Blob;
    self.Blob = new Proxy(BaseBlob, {
      construct(target, args: unknown[]) {
        const [parts, options] = args;
        if (
          Array.isArray(parts) &&
          parts.length === 1 &&
          typeof parts[0] === "string" &&
          parts[0].length > 100_000 &&
          parts[0].includes("onunhandledrejection")
        ) {
          const source = `if (self.name?.startsWith("em-pthread")) (${pthreadPreludeDetailed.toString()})(self.name);\n${parts[0]}`;
          return Reflect.construct(target, [[source], options], target) as Blob;
        }
        return Reflect.construct(target, args, target) as Blob;
      },
    });
  }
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
        if (enabled && !fatal) {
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
