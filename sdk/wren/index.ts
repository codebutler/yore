import { defined as checkedInvariant } from "./invariants.ts";
import { valueText } from "./value-text.ts";
import { propertyAt } from "../std/record.ts";
// Persistent Wren VMs. Host methods and stdlib services stay on the caller's
// thread; only source, output and host-call values cross the worker boundary.
// Main remains the compatibility default. Scribe explicitly chooses worker.
import { checkRandomSeed } from "./random-seed.ts";
import { FLUSH, hostSource } from "./host-source.ts";
import { ANSWER, BLOCK, DROPPED, ENDED, FAILED, RELEASE } from "./bindings/emit-wren.ts";
import { mapHostResult } from "./host-result.ts";
import type { JsonMethod } from "./bindings/dispatch.ts";
import { readLocalStorage } from "../platform/storage.ts";
import { interpretLibrarySource } from "./library-interpret.ts";
// Registers the `@libraries/` import root (module-names.ts).
import "./import-roots.ts";
import { VALUE_CALL, VALUE_ERROR_CALL, valueSource } from "./repl.ts";
import type { RawDebugPause } from "./debug-protocol.ts";
import {
  CORE_MODULE,
  USER_MODULE,
  attributeLine,
  lineCount,
  withoutShebang,
} from "./source-lines.ts";
import {
  errorMessage,
  type VMOptions,
  type VMHost,
  type LocalValue,
  type EngineDebugger,
  type WrenDebugPause,
  type WrenHotSwapResult,
  type WrenValueResult,
  type WrenVM,
} from "./types.ts";
import type { DrawingThread } from "../platform/drawing/thread.ts";
import { flagLog } from "../platform/perf-debug.ts";
import type {
  loadStdlibModules,
  loadStdlibSource,
  standaloneErrors,
  stdlibBindings,
} from "./stdlib.ts";
import { generatedBindingsSource } from "./generated-bindings-source.ts";
import {
  renameClassDeclaration,
  swapCompileError,
  swapResult,
  type SwapErrorRecord,
} from "./hot-swap.ts";
export type {
  InterpretOptions,
  VMOptions,
  WrenDebugAction,
  WrenDebugFrame,
  WrenDebugger,
  WrenDebugPause,
  WrenDebugVariable,
  WrenEvaluation,
  WrenHotSwapResult,
  WrenSetLineResult,
  WrenStopReason,
  WrenValueRef,
  WrenValueResult,
  WrenReplaceFailure,
  WrenVM,
  WrenWatchdog,
  WrenWatchdogControl,
  WrenWatchdogOptions,
} from "./types.ts";
export { WATCHDOG_MESSAGE } from "./debug-protocol.ts";
export {
  buildEvalSource,
  buildInterpretSource,
  buildPrintResultSource,
  formatReplTiming,
  interpretRepl,
  needsMore,
  type ReplInterpretOptions,
  type ReplInterpretResult,
} from "./repl.ts";

/** A worker stop in the caller's numbering: user lines for its own source,
 *  bootstrap frames under "stdlib", Wren's built-in classes under "core". */
export function attributePause(raw: RawDebugPause, offset: number): WrenDebugPause {
  return {
    reason: raw.reason,
    ...(raw.context !== undefined ? { context: raw.context } : {}),
    line: attributeLine(USER_MODULE, raw.line, offset).line,
    ...(raw.message !== undefined ? { message: raw.message } : {}),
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

// A transient failed module fetch is cached by the browser for that URL for
// the rest of the page. Share the lazy load across VMs and give a failed
// fetch a fresh URL before reporting the same transport error for every
// script started during boot.
type StdlibModule = {
  loadStdlibModules: typeof loadStdlibModules;
  loadStdlibSource: typeof loadStdlibSource;
  standaloneErrors: typeof standaloneErrors;
  stdlibBindings: typeof stdlibBindings;
};
let stdlibLoad: Promise<StdlibModule> | null = null;
function loadStdlib(): Promise<StdlibModule> {
  if (stdlibLoad) return stdlibLoad;
  stdlibLoad = (async () => {
    try {
      return await import("./stdlib.ts");
    } catch (error) {
      if (!(error instanceof TypeError) || !/fetch|network|load/i.test(error.message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
      // A failed fetch stays in the module map: ask under another URL. The
      // module is named literally, so an import-graph reader sees it.
      return import(
        /* @vite-ignore */ new URL("./stdlib.ts?retry=1", import.meta.url).href
      ) as Promise<StdlibModule>;
    }
  })().catch((error: unknown) => {
    stdlibLoad = null;
    throw error;
  });
  return stdlibLoad;
}

export async function createVM(opts: VMOptions = {}): Promise<WrenVM> {
  if (opts.debug && opts.thread !== "worker") {
    throw new Error('wren: debugging needs thread: "worker"');
  }
  if (opts.watchdog && opts.thread !== "worker") {
    throw new Error('wren: a watchdog needs thread: "worker"');
  }
  if (opts.randomSeed !== undefined) checkRandomSeed(opts.randomSeed);
  const vmRef: {
    interpretLibrary: ((source: string) => Promise<number>) | null;
    disposers: Array<() => void>;
    end: (() => void) | null;
    drawing: DrawingThread | null;
    interpretStarted: (() => void) | null;
    interpretEnded: (() => void) | null;
    debugPaused: ((paused: boolean) => void) | null;
  } = {
    interpretStarted: null,
    interpretEnded: null,
    debugPaused: null,
    interpretLibrary: null,
    disposers: [],
    end: null,
    drawing: null,
  };
  // Keep both the wasm and the DOM/VFS graph lazy. Neither is needed merely
  // to import createVM, and the worker never imports stdlib.ts at all.
  const stdlib = opts.stdlib ? await loadStdlib() : null;
  // Captured once: the bindings, the bootstrap and the modules all come from
  // the same source, and its carried set reaches a worker VM through them.
  const source = stdlib ? generatedBindingsSource() : null;
  const generated = await stdlib?.stdlibBindings({
    vmRef,
    ...(source ? { source } : {}),
    ...(opts.hosts ? { hosts: opts.hosts } : {}),
    ...(opts.program ? { program: opts.program } : {}),
  });
  const methods: NonNullable<VMOptions["methods"]> = {
    ...(opts.hostAccess === "embedder-only" ? {} : generated?.methods),
    ...opts.methods,
  };
  // A positional post (host-source.ts's POST_ARGS) goes to its member's slot
  // form (a bound member's `slots`); a member an embedder answers with a
  // plain JSON method gets the map its JSON twin would have carried.
  const slotArgs = generated?.slotArgs ?? {};
  const binMethods: NonNullable<VMOptions["binMethods"]> = {
    ...(opts.hostAccess === "embedder-only" ? {} : generated?.binMethods),
    ...opts.binMethods,
  };
  // Set once the bootstrap is known; see source-lines.ts. Bootstrap errors
  // arrive while it is still Infinity, so all of them read as library lines.
  let offset = Infinity;
  const onError = opts.onError ?? (() => {});
  // A packaged program's: an import of a module it does not carry says why.
  const said =
    stdlib && source?.modules
      ? stdlib.standaloneErrors(source.modules, Object.keys(opts.modules ?? {}), source)
      : null;
  // A hot swap's own error records go back to its caller, not to onError.
  let captured: SwapErrorRecord[] | null = null;
  /** What the evaluateValue in flight reported (VALUE_CALL, VALUE_ERROR_CALL). */
  let valueCapture: [string, string][] | null = null;
  // `@wren-thread vm` modules, answered in the VM's own thread: here for a
  // main-thread VM (a worker VM binds its own, vm-worker.ts).
  // Each loads on its first call (local-loader.ts).
  const local =
    opts.stdlib && opts.thread !== "worker"
      ? await (async () => {
          const { GENERATED_LOCAL_MODULES } = await import("./generated/local.ts");
          const { localLoader } = await import("./local-loader.ts");
          const loader = localLoader(GENERATED_LOCAL_MODULES, opts.localBindings ?? [], (text) => {
            flagLog("yore.wren.localDebug", "wren-local", text);
          });
          await loader.ready();
          return loader;
        })()
      : null;
  const host: VMHost = {
    debugPaused: (paused) => vmRef.debugPaused?.(paused),
    ...(local
      ? {
          local: (args) => local.call(args),
          localBinary: (wire) => local.binary(wire),
          releaseLocal: (id) => {
            local.release(id);
          },
          loadLocal: (module) => local.load(module),
        }
      : {}),
    write: opts.write ?? (() => {}),
    onError(type, module, line, raw, post, context) {
      const message = said && type === 1 ? said(raw) : raw;
      const at = attributeLine(module, line, offset);
      if (captured) captured.push({ type, module: at.module, line: at.line, message });
      else if (post) onError(type, at.module, at.line, message, true, context);
      else onError(type, at.module, at.line, message, false, context);
    },
    call(name, arg, context) {
      if (name === VALUE_CALL || name === VALUE_ERROR_CALL) {
        valueCapture?.push([name, arg]);
        return "";
      }
      const failed = (error: unknown): never => {
        opts.onCallFailed?.(name, error, errorMessage(error));
        throw error;
      };
      let result: string | Promise<string>;
      try {
        applyHeld();
        result = mapHostResult(
          inContext(context, () => methods[name]?.(arg)),
          (value) => (value == null ? "" : valueText(value)),
        );
      } catch (error) {
        return failed(error);
      }
      return typeof result === "string" ? result : result.catch((error: unknown) => failed(error));
    },
    callBin(name, bytes, context) {
      const failed = (error: unknown): never => {
        opts.onCallFailed?.(name, error, errorMessage(error));
        throw error;
      };
      let result: Uint8Array | Promise<Uint8Array>;
      try {
        applyHeld();
        result = mapHostResult(
          inContext(context, () => binMethods[name]?.(bytes)),
          (value) => {
            if (value == null) return new Uint8Array(0);
            if (value instanceof Uint8Array) return value;
            if (value instanceof ArrayBuffer) return new Uint8Array(value);
            return new TextEncoder().encode(valueText(value));
          },
        );
      } catch (error) {
        return failed(error);
      }
      return result instanceof Uint8Array
        ? result
        : result.catch((error: unknown) => failed(error));
    },
    // A one-way call (Host.post). Between a reactive flush's begin and end
    // the posts are held and applied together, so every property a flush
    // pushed changes in one turn of the page; a failure (no reply carries
    // it) is a runtime error naming the member.
    post(name, arg, frames = "", context) {
      // Applied NOW, not on a microtask: on a main-thread VM the fiber's next
      // waited call starts before any microtask runs, and must see the post.
      if (
        name === BLOCK ||
        name === FAILED ||
        name === ANSWER ||
        name === ENDED ||
        name === DROPPED ||
        name === RELEASE
      ) {
        if (propertyAt(methods, name)) apply(name, arg, frames, context);
        return;
      }
      if (name === FLUSH) {
        if (arg === '"begin"') {
          flushDepth++;
          held ??= [];
          return;
        }
        if (flushDepth > 0 && --flushDepth === 0) {
          const posts = held ?? [];
          held = null;
          const t0 = postDbg ? performance.now() : 0;
          const perMember = postDbg ? new Map<string, [number, number]>() : null;
          for (const [member, json, at, context] of posts) {
            const p0 = perMember ? performance.now() : 0;
            apply(member, json, at, context);
            if (perMember) {
              const at = perMember.get(member) ?? [0, 0];
              perMember.set(member, [at[0] + 1, at[1] + performance.now() - p0]);
            }
          }
          if (perMember && posts.length)
            console.log(
              `[wren-post] flush: ${String(posts.length)} posts applied in ${(performance.now() - t0).toFixed(1)} ms — ${[
                ...perMember,
              ]
                .sort((a, b) => b[1][1] - a[1][1])
                .slice(0, 6)
                .map(([m, [n, ms]]) => `${m} ×${String(n)} ${ms.toFixed(0)} ms`)
                .join(", ")}`,
            );
        }
        return;
      }
      if (held) held.push([name, arg, frames, context]);
      else apply(name, arg, frames, context);
    },
  };
  let flushDepth = 0;
  let held: Array<[string, string | readonly LocalValue[], string, number | undefined]> | null =
    null;
  /** One post, applied: a failure (no reply carries it) is a runtime error
   *  naming the member, with the frames the post was made in as its stack
   *  trace, so it is blamed on the line that made it, as any runtime error
   *  is (the program has gone on: nothing aborts). */
  function inContext<T>(context: number | undefined, action: () => T): T {
    return generated ? generated.withCallContext(context, action) : action();
  }
  function apply(
    member: string,
    arg: string | readonly LocalValue[],
    frames = "",
    context?: number,
  ): void {
    const failed = (error: unknown) => {
      host.onError(1, "", -1, `${member}: ${errorMessage(error)}`, true, context);
      for (const frame of frames.split("\x1e")) {
        if (!frame) continue;
        const [module = "", line = "", fn = ""] = frame.split("\x1f");
        host.onError(2, module, Number(line), fn, true, context);
      }
    };
    const method = methods[member];
    if (!method) {
      failed(new Error("no host method answers this call."));
      return;
    }
    try {
      const slots = typeof arg === "string" ? undefined : (method as JsonMethod).slots;
      const result = inContext(context, () =>
        slots
          ? slots(arg as readonly LocalValue[])
          : method(
              typeof arg === "string" ? arg : JSON.stringify(slotArgs[member]?.(arg) ?? null),
              true,
            ),
      );
      if (result instanceof Promise)
        result.catch((error: unknown) => {
          failed(error);
        });
    } catch (error) {
      failed(error);
    }
  }
  /** A waited call inside a flush sees every post the program made before
   *  it: the ones held so far are applied first, in order (a widget made and
   *  set up, then put in a shown container, is shown as it was set up). The
   *  posts after it are held again until the flush ends. */
  function applyHeld(): void {
    if (!held?.length) return;
    const posts = held;
    held = [];
    for (const [member, json, at, context] of posts) apply(member, json, at, context);
  }
  /** `localStorage["yore.wren.postDebug"]="1"`: time each flush's posts,
   *  by member (`[wren-post]`). */
  const postDbg = readLocalStorage("yore.wren.postDebug") === "1";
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
    const base =
      stdlib && source ? await stdlib.loadStdlibSource(source.modules, source) : hostSource();
    // An embedder's own library (Wrench's generated object model) compiles
    // with the bootstrap, so its frames are library frames too.
    const bootstrap = opts.library ? `${base}\n${opts.library}` : base;
    // The first caller interpret starts just past the bootstrap. Later ones
    // start above that, so a frame's line says which interpret compiled it.
    const bootstrapLines = lineCount(bootstrap);
    const modules = {
      ...(stdlib && source ? await stdlib.loadStdlibModules(source.modules, source) : {}),
      ...opts.modules,
    };
    const debug = opts.debug;
    const engine =
      opts.thread === "worker"
        ? await (
            await import("./worker-client.ts")
          ).createWorkerVM(
            host,
            bootstrap,
            (error) => {
              cleanup();
              if (error) opts.onDeath?.(error);
            },
            debug && {
              offset: bootstrapLines,
              ...(debug.stopOnErrors ? { stopOnErrors: true } : {}),
              ...(debug.trace ? { trace: debug.trace } : {}),
              // `offset` moves with each interpret; read it when the stop arrives.
              onPause: (raw) => {
                debug.onPause(attributePause(raw, offset));
              },
            },
            opts.watchdog,
            modules,
            opts.mainPath,
            opts.checkAnnotations === true,
            opts.randomSeed,
          )
        : await (
            await import("./main.ts")
          ).createMainVM(
            host,
            bootstrap,
            undefined,
            undefined,
            modules,
            opts.mainPath,
            opts.checkAnnotations === true,
            opts.randomSeed,
            () => vmRef.interpretStarted?.(),
            () => vmRef.interpretEnded?.(),
          );
    offset = bootstrapLines;
    vmRef.drawing = engine.drawing ?? null;
    // Each caller interpret takes the next free line range above everything
    // already compiled into "main". See source-lines.ts.
    let nextPad = bootstrapLines;
    // Settles after every interpret queued so far (the engine runs them in order).
    let quiet: Promise<unknown> = Promise.resolve();
    const track = (run: Promise<number>) => {
      quiet = run.catch(() => {});
      return run;
    };
    let swapSerial = 0;
    /** Swaps and value evaluations, one at a time: each collects the
     *  error records of its own interpret. */
    let exclusive: Promise<unknown> = Promise.resolve();
    const serially = <T>(step: () => Promise<T>): Promise<T> => {
      const run = exclusive.then(step, step);
      exclusive = run.catch(() => {});
      return run;
    };
    const evaluate = async (expression: string): Promise<WrenValueResult> => {
      const records: SwapErrorRecord[] = [];
      const reports: [string, string][] = [];
      captured = records;
      valueCapture = reports;
      let rc: number;
      try {
        rc = await track(engine.interpret(valueSource(expression)));
      } finally {
        captured = null;
        valueCapture = null;
      }
      const failed = reports.find(([name]) => name === VALUE_ERROR_CALL);
      if (failed) return { ok: false, kind: "runtime", message: failed[1] };
      const values = reports.filter(([name]) => name === VALUE_CALL).map(([, text]) => text);
      if (rc === 0 && values.length === 2)
        return {
          ok: true,
          value: checkedInvariant(values[0], "required values[0]"),
          type: checkedInvariant(values[1], "required values[1]"),
        };
      const record = records.find((r) => r.type === 0 || r.type === 1);
      return {
        ok: false,
        kind: rc === 1 ? "compile" : "runtime",
        message: record?.message ?? "The expression has no value.",
      };
    };
    const vm: WrenVM = {
      id: engine.id,
      ...(engine.drawing ? { drawing: engine.drawing } : {}),
      interpret: (source: string | null | undefined, interpretOpts) => {
        const text = withoutShebang(source ?? "");
        if (interpretOpts?.library) {
          // Glue: inside the bootstrap's range, and the caller's program stays
          // the source user lines belong to. Debugged glue (an event dispatch)
          // stops in the program it calls: the program's own range, never its
          // own lines.
          return track(
            engine.interpret(
              text,
              interpretOpts.debug
                ? {
                    debug: true,
                    debugOffset: offset,
                    ...(interpretOpts.stepInto ? { stepInto: true } : {}),
                  }
                : undefined,
            ),
          );
        }
        const padStart = nextPad;
        nextPad += lineCount(text);
        offset = padStart;
        return track(
          engine.interpret("\n".repeat(padStart) + text, {
            ...interpretOpts,
            ...(interpretOpts?.debug ? { debugOffset: padStart } : {}),
          }),
        );
      },
      async hotSwap(source: string | null | undefined, className, swapOpts) {
        const text = withoutShebang(source ?? "");
        const temp = `${className}__Swap${String(++swapSerial)}`;
        const renamed = renameClassDeclaration(text, className, temp);
        if (renamed === null) {
          return {
            status: "compile-error",
            line: null,
            message: `The source does not declare class ${className}.`,
          };
        }
        // Stopped in the debugger (edit and continue in break mode): the
        // interpret that is stopped never settles until resumed, so the swap
        // compiles and replaces on the stopped thread itself.
        const stopped = engine.debugger?.isPaused() ? engine.debugger : null;
        // A swap between interprets waits for every earlier one, and for an
        // evaluateValue in flight: each collects its own error records.
        if (!stopped) return serially(() => quiet.then(() => swap(null)));
        return swap(stopped);
        async function swap(stopped: EngineDebugger | null): Promise<WrenHotSwapResult> {
          // The replacement is the running program's own code, so it compiles in
          // that program's line range: a frame in a swapped method reports the
          // caller's line exactly as the original did. The range grows if the
          // edit made the program longer.
          const padStart = swapOpts?.library ? 0 : offset;
          if (!swapOpts?.library) nextPad = Math.max(nextPad, padStart + lineCount(text));
          const records: SwapErrorRecord[] = [];
          captured = records;
          let rc: number;
          try {
            const padded = "\n".repeat(padStart) + String(renamed);
            rc = stopped
              ? await stopped.interpretStopped(padded)
              : await track(engine.interpret(padded));
          } finally {
            captured = null;
          }
          if (rc !== 0) return swapCompileError(records);
          const { code, detail } = stopped
            ? await stopped.replaceStopped(className, temp)
            : await engine.replaceMethods(className, temp);
          return swapResult(code, detail);
        }
      },
      // One at a time (and never during a swap between interprets): each
      // has the error records and value reports of its own interpret.
      evaluateValue: (expression) => serially(() => quiet.then(() => evaluate(expression))),
      setRandomSeed: async (seed) => engine.setRandomSeed(checkRandomSeed(seed)),
      alive: () => engine.alive(),
      ...(engine.inspectGlobals
        ? {
            inspectGlobals: () => {
              if (!engine.inspectGlobals) throw new Error("Wren engine cannot inspect globals");
              return engine.inspectGlobals();
            },
          }
        : {}),
      dispose() {
        const exited = engine.dispose();
        cleanup();
        return exited;
      },
      ...(engine.debugger ? { debugger: engine.debugger } : {}),
      ...(engine.watchdog ? { watchdog: engine.watchdog } : {}),
    };
    // Stdlib glue (Bus dispatch) is library code: compiled without the pad, so
    // its frames stay in the bootstrap and are never blamed on the user's
    // source. It runs after Run/REPL have flushed, so settle releases a
    // library-only error now instead of on the next Run.
    vmRef.end = () => {
      void vm.dispose().catch((error: unknown) => {
        if (opts.onError) opts.onError(2, "", -1, `Wren disposal failed: ${errorMessage(error)}`);
        else console.error("Wren disposal failed", error);
      });
    };
    vmRef.interpretLibrary = (source) =>
      interpretLibrarySource(
        (text) =>
          track(
            engine.interpret(
              text,
              opts.debug?.blocks
                ? {
                    debug: true,
                    debugOffset: offset,
                    ...(opts.debug.blocks.stepInto?.() ? { stepInto: true } : {}),
                  }
                : undefined,
            ),
          ),
        source,
        () => opts.onLibrarySettled?.(),
      );
    return vm;
  } catch (error) {
    cleanup();
    throw error;
  }
}
