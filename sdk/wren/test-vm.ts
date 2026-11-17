// Test-only harness around createVM. The Wren wasm runs fine under `bun
// test` as-is (the test preload binds Bun's WebAssembly as the realm's wasm
// host, and bun's fetch resolves the file: URLs the loaders use), so this
// file adds no loader shim — only the plumbing every executed-VM test wants:
// captured output, captured errors, disposal.
//
// Not imported by app code. Nothing here may become a production seam
// without moving it out of a *-vm.ts named "test".

import { createVM, type InterpretOptions, type WrenVM } from "./index.ts";
import type { VMHosts, VMOptions, WrenDebugger } from "./types.ts";

/** One `onError` callback, as the C shim delivers it. */
export type WrenErrorEvent = {
  /** 0 = compile, 1 = runtime, 2 = stack-trace frame. */
  type: number;
  /** "main" for compile + stack frames, "" for the runtime message. */
  module: string;
  /** 1-based source line; -1 on the runtime message (it carries none). */
  line: number;
  message: string;
  /** A failed post's record (its runtime error and its frames). */
  post?: boolean;
};

export type TestVM = {
  id: number;
  /** Wren result code: 0 ok, 1 compile error, 2 runtime error. */
  interpret: (source: string, opts?: InterpretOptions) => Promise<number>;
  /** WrenVM.evaluateValue. */
  evaluateValue: WrenVM["evaluateValue"];
  /** Everything written so far, concatenated (System.print emits two writes). */
  output: () => string;
  errors: () => WrenErrorEvent[];
  /** Drop captured output + errors, keeping the VM (and its `var`s) alive. */
  reset: () => void;
  /** Reseed unseeded `Random.new()`s (WrenVM.setRandomSeed). */
  setRandomSeed: (seed: number) => Promise<void>;
  /** Settles after the actual main-thread or worker VM has retired. */
  dispose: () => Promise<void>;
  /** Present when the VM was made with `debug` (a worker VM). */
  debugger?: WrenDebugger;
  /** The worker's drawing channel, for transport-order regressions. */
  drawing?: WrenVM["drawing"];
};

/**
 * Boot a VM with output and errors captured.
 *
 * `stdlib: true` loads the real pc Wren stdlib. Its host methods are the
 * real ones (VFS, dialogs, app dispatch) — override the handful a test
 * exercises through `methods`, which createVM merges over the stdlib table.
 * Each method takes and returns a JSON string, because that is what
 * `Host.callJSON` writes and parses.
 */
export async function createTestVM(
  opts: {
    thread?: "main" | "worker";
    stdlib?: boolean;
    library?: string;
    methods?: Record<string, (arg: string) => unknown>;
    localBindings?: VMOptions["localBindings"];
    binMethods?: Record<string, (arg: Uint8Array) => unknown>;
    hosts?: VMHosts;
    /** Modules `import` may load, by name (createVM's). */
    modules?: VMOptions["modules"];
    /** The program's own file (createVM's): relative library imports. */
    mainPath?: VMOptions["mainPath"];
    /** The program `Program` answers for (createVM's). */
    program?: VMOptions["program"];
    /** A debugger (needs `thread: "worker"`). */
    debug?: VMOptions["debug"];
    /** Run-time annotation checks (createVM's). */
    checkAnnotations?: boolean;
    /** Seed unseeded `Random.new()`s (createVM's). */
    randomSeed?: number;
  } = {},
): Promise<TestVM> {
  const chunks: string[] = [];
  const errors: WrenErrorEvent[] = [];
  const vm = await createVM({
    stdlib: opts.stdlib ?? false,
    thread: opts.thread,
    ...(opts.library ? { library: opts.library } : {}),
    ...(opts.methods ? { methods: opts.methods } : {}),
    ...(opts.localBindings ? { localBindings: opts.localBindings } : {}),
    ...(opts.binMethods ? { binMethods: opts.binMethods } : {}),
    ...(opts.hosts ? { hosts: opts.hosts } : {}),
    ...(opts.program ? { program: opts.program } : {}),
    ...(opts.modules ? { modules: opts.modules } : {}),
    ...(opts.mainPath ? { mainPath: opts.mainPath } : {}),
    ...(opts.debug ? { debug: opts.debug } : {}),
    ...(opts.checkAnnotations ? { checkAnnotations: true } : {}),
    ...(opts.randomSeed !== undefined ? { randomSeed: opts.randomSeed } : {}),
    write: (text) => chunks.push(text),
    onError: (type, module, line, message, post) =>
      errors.push({ type, module, line, message, ...(post ? { post: true } : {}) }),
  });
  return {
    id: vm.id,
    interpret: vm.interpret,
    evaluateValue: vm.evaluateValue,
    output: () => chunks.join(""),
    errors: () => errors.slice(),
    reset: () => {
      chunks.length = 0;
      errors.length = 0;
    },
    setRandomSeed: vm.setRandomSeed,
    dispose: vm.dispose,
    ...(vm.debugger ? { debugger: vm.debugger } : {}),
    ...(vm.drawing ? { drawing: vm.drawing } : {}),
  };
}

/** Let pending microtasks *and* one macrotask run — enough for a parked fiber. */
export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Wait, a macrotask at a time, until `ready()` holds: the VM's own signal
 * (parked, a line printed, a block settled), never a guess at how long it
 * takes. A worker VM on a loaded CI runner can need far more than the
 * hundred ticks the old loops gave it, and a loop that gave up silently
 * then failed an unrelated assertion. The deadline only turns a real hang
 * into a failure that names what never happened, well before the test's
 * own timeout.
 */
export async function until(
  ready: () => boolean | Promise<boolean>,
  what: string,
  ms = 4_000,
): Promise<void> {
  const deadline = performance.now() + ms;
  while (!(await ready())) {
    if (performance.now() >= deadline)
      throw new Error(`until: ${what} (not after ${String(ms)} ms)`);
    await tick();
  }
}

/**
 * A promise plus its resolver, for stubbing a host method that must park
 * the Wren fiber until the test says otherwise.
 */
export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
