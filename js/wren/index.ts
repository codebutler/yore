// Persistent Wren VMs. Host methods and stdlib services stay on the caller's
// thread; only source, output and host-call values cross the worker boundary.
// Main remains the compatibility default. Scribe explicitly chooses worker.
import { hostSource } from "./host-source.ts";
import { interpretLibrarySource } from "./library-interpret.ts";
import type { RawDebugPause } from "./debug-protocol.ts";
import {
  CORE_MODULE,
  USER_MODULE,
  attributeLine,
  lineCount,
  withoutShebang,
} from "./source-lines.ts";
import type { VMOptions, VMHost, WrenDebugPause, WrenVM } from "./types.ts";
export type {
  InterpretOptions,
  VMOptions,
  WrenDebugAction,
  WrenDebugFrame,
  WrenDebugger,
  WrenDebugPause,
  WrenDebugVariable,
  WrenVM,
  WrenWatchdog,
  WrenWatchdogControl,
  WrenWatchdogOptions,
} from "./types.ts";
export { WATCHDOG_MESSAGE } from "./debug-protocol.ts";

/** A worker stop in the caller's numbering: user lines for its own source,
 *  bootstrap frames under "stdlib", Wren's built-in classes under "core". */
export function attributePause(raw: RawDebugPause, offset: number): WrenDebugPause {
  return {
    reason: raw.reason,
    line: attributeLine(USER_MODULE, raw.line, offset).line,
    frames: raw.frames.map((frame) => {
      const at =
        frame.module === ""
          ? { module: CORE_MODULE, line: frame.line }
          : attributeLine(frame.module, frame.line, offset);
      return { ...frame, ...at, library: at.module !== USER_MODULE };
    }),
    globals: raw.globals,
  };
}

export async function createVM(opts: VMOptions = {}): Promise<WrenVM> {
  if (opts.debug && opts.thread !== "worker") {
    throw new Error('wren: debugging needs thread: "worker"');
  }
  if (opts.watchdog && opts.thread !== "worker") {
    throw new Error('wren: a watchdog needs thread: "worker"');
  }
  const vmRef: {
    vm: WrenVM | null;
    interpretLibrary: ((source: string) => Promise<number>) | null;
    disposers: Array<() => void>;
  } = {
    vm: null,
    interpretLibrary: null,
    disposers: [],
  };
  // Keep both the wasm and the DOM/VFS graph lazy. Neither is needed merely
  // to import createVM, and the worker never imports stdlib.ts at all.
  const stdlib = opts.stdlib ? await import("./stdlib.ts") : null;
  const methods: NonNullable<VMOptions["methods"]> = {
    ...stdlib?.stdlibMethods({ vmRef }),
    ...opts.methods,
  };
  const binMethods: NonNullable<VMOptions["binMethods"]> = {
    ...stdlib?.stdlibBinMethods(),
    ...opts.binMethods,
  };
  // Set once the bootstrap is known; see source-lines.ts. Bootstrap errors
  // arrive while it is still Infinity, so all of them read as library lines.
  let offset = Infinity;
  const onError = opts.onError ?? (() => {});
  const host: VMHost = {
    write: opts.write ?? (() => {}),
    onError(type, module, line, message) {
      const at = attributeLine(module, line, offset);
      onError(type, at.module, at.line, message);
    },
    async call(name, arg) {
      const result = await methods[name]?.(arg);
      return result == null ? "" : String(result);
    },
    async callBin(name, bytes) {
      const result = await binMethods[name]?.(bytes);
      if (result == null) return new Uint8Array(0);
      if (result instanceof Uint8Array) return result;
      if (result instanceof ArrayBuffer) return new Uint8Array(result);
      return new TextEncoder().encode(String(result));
    },
  };
  const cleanup = () => {
    for (const fn of vmRef.disposers.splice(0)) {
      try {
        fn();
      } catch (error) {
        console.warn("[wren] disposer threw:", error);
      }
    }
  };
  try {
    const bootstrap = stdlib ? await stdlib.loadStdlibSource() : hostSource();
    // The first caller interpret starts just past the bootstrap. Later ones
    // start above that, so a frame's line says which interpret compiled it.
    const bootstrapLines = lineCount(bootstrap);
    const debug = opts.debug;
    const engine =
      opts.thread === "worker"
        ? await (
            await import("./worker-client.ts")
          ).createWorkerVM(
            host,
            bootstrap,
            cleanup,
            debug && {
              offset: bootstrapLines,
              // `offset` moves with each interpret; read it when the stop arrives.
              onPause: (raw) => debug.onPause(attributePause(raw, offset)),
            },
            opts.watchdog,
          )
        : await (await import("./main.ts")).createMainVM(host, bootstrap);
    offset = bootstrapLines;
    // Each caller interpret takes the next free line range above everything
    // already compiled into "main". See source-lines.ts.
    let nextPad = bootstrapLines;
    const vm: WrenVM = {
      id: engine.id,
      interpret: (source, interpretOpts) => {
        const text = withoutShebang(String(source ?? ""));
        const padStart = nextPad;
        nextPad += lineCount(text);
        offset = padStart;
        return engine.interpret("\n".repeat(padStart) + text, {
          ...interpretOpts,
          ...(interpretOpts?.debug ? { debugOffset: padStart } : {}),
        });
      },
      alive: () => engine.alive(),
      dispose() {
        engine.dispose();
        cleanup();
      },
      ...(engine.debugger ? { debugger: engine.debugger } : {}),
      ...(engine.watchdog ? { watchdog: engine.watchdog } : {}),
    };
    vmRef.vm = vm;
    // Stdlib glue (Bus dispatch) is library code: compiled without the pad, so
    // its frames stay in the bootstrap and are never blamed on the user's
    // source. It runs after Run/REPL have flushed, so settle releases a
    // library-only error now instead of on the next Run.
    vmRef.interpretLibrary = (source) =>
      interpretLibrarySource(engine.interpret, source, () => opts.onLibrarySettled?.());
    return vm;
  } catch (error) {
    cleanup();
    throw error;
  }
}
