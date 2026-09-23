import type { WrenDebugAction, WrenDebugVariable, WrenStopReason } from "./debug-protocol.ts";
export type { WrenDebugAction, WrenDebugVariable, WrenStopReason } from "./debug-protocol.ts";

export type InterpretOptions = {
  /** Stop at breakpoints, steps and pause requests. Needs `VMOptions.debug`. */
  debug?: boolean;
  /**
   * Compiled-line start of this source. createVM sets it from the per-interpret
   * pad; a caller-supplied value is replaced. Lines at or below it are not this run.
   */
  debugOffset?: number;
  /**
   * Glue the embedder writes (an event dispatch, a boot line), not the
   * caller's program. It compiles inside the bootstrap's line range, so its
   * frames are library frames, and it leaves the caller's program the source
   * that user lines are attributed to. Not debuggable.
   */
  library?: boolean;
};

/** Why `wrenReplaceMethods` refused (the fork's WrenReplaceResult). */
export type WrenReplaceFailure =
  | "not-found"
  | "unsupported"
  | "superclass-changed"
  | "fields-changed"
  | "method-removed";

/** The fork's WrenReplaceResult codes, in declaration order (0 = success). */
export const REPLACE_FAILURES: readonly WrenReplaceFailure[] = [
  "not-found",
  "unsupported",
  "superclass-changed",
  "fields-changed",
  "method-removed",
];

export type WrenHotSwapResult =
  | { status: "ok" }
  /** Nothing was replaced. `line` is in the caller's numbering. */
  | { status: "compile-error"; line: number | null; message: string }
  /** Nothing was replaced; the running program must restart to take the
   *  edit. `detail` names the field or method signature that differed. */
  | { status: "restart-required"; reason: WrenReplaceFailure; detail: string | null };

/** A backend (main thread or worker): what createVM builds a WrenVM on. */
export type WrenEngine = {
  id: number;
  /** 0 = success, 1 = compile error, 2 = runtime error. */
  interpret(source: string, opts?: InterpretOptions): Promise<number>;
  /** `wrenReplaceMethods` in module "main": code 0 = success, else
   *  1 + an index into REPLACE_FAILURES. Runs between interprets. */
  replaceMethods(target: string, source: string): Promise<{ code: number; detail: string }>;
  alive(): boolean;
  dispose(): void;
  debugger?: WrenDebugger;
};

export type WrenVM = {
  id: number;
  /** 0 = success, 1 = compile error, 2 = runtime error. */
  interpret(source: string, opts?: InterpretOptions): Promise<number>;
  /**
   * Edit and continue: replace the methods of the live class `className` with
   * those of `source`, a class declaration of the same name written in the
   * caller's numbering (pad it with blank lines so it sits at its own lines).
   * It is compiled into the running program under a temporary name, so it
   * sees the same top-level variables, then swapped in with the fork's
   * `wrenReplaceMethods`: instances keep their fields, static fields keep
   * their values, and a call already running finishes its old body. Waits
   * for every earlier interpret to settle. Its error records are returned,
   * not sent to `onError`.
   */
  hotSwap(source: string, className: string): Promise<WrenHotSwapResult>;
  /** False after dispose, or after a worker dies on its own. */
  alive(): boolean;
  /** Worker: terminates immediately. Main: frees after the current host call. */
  dispose(): void;
  /** Present when created with `debug`. */
  debugger?: WrenDebugger;
};

/** One frame of a stopped program, innermost first. */
export type WrenDebugFrame = {
  /** Wren's name for the function, as in stack traces: "(script)", "add(_)". */
  function: string;
  /** "main" for the caller's source, "stdlib" for the bootstrap, "core" for
   *  Wren's built-in classes (source-lines.ts). */
  module: string;
  /** In the module's own numbering: user lines for "main". */
  line: number;
  /** True for stdlib and core frames, which a debugger may hide. */
  library: boolean;
  /** Locals in scope (parameters included), then captured variables. */
  variables: WrenDebugVariable[];
};

export type WrenDebugPause = {
  reason: WrenStopReason;
  /** The caller's source line the program stopped before. */
  line: number;
  frames: WrenDebugFrame[];
  /** Top-level variables the caller's source declared. */
  globals: WrenDebugVariable[];
};

export type WrenDebugger = {
  /** Replaces the breakpoint set (user lines). Applies while running, too. */
  setBreakpoints(lines: readonly number[]): void;
  /** Stops a debugged interpret before its next line of the caller's source. */
  pause(): void;
  /** Resumes a stopped program. Ignored when not stopped. */
  resume(action: WrenDebugAction): void;
  isPaused(): boolean;
};

export type VMOptions = {
  /** Defaults to main for compatibility. Use worker for untrusted compute. */
  thread?: "main" | "worker";
  stdlib?: boolean;
  /** Extra Wren source compiled into the bootstrap after the stdlib/host
   *  classes. Its declarations are visible to every interpret, and errors in
   *  it are reported under module "stdlib" (see source-lines.ts), never at a
   *  line of the caller's source. */
  library?: string;
  write?: (text: string) => void;
  onError?: (type: number, module: string, line: number, message: string) => void;
  /** Fires after a library interpret (Bus dispatch) settles, success or failure. */
  onLibrarySettled?: () => void;
  methods?: Record<string, (arg: string) => unknown>;
  /** Worker results transfer ownership of their ArrayBuffer to the VM. */
  binMethods?: Record<string, (arg: Uint8Array) => unknown>;
  /** Worker only: a stopped program blocks its thread. Called on each stop. */
  debug?: { onPause(pause: WrenDebugPause): void };
};

export type VMHost = {
  write(text: string): void;
  onError(type: number, module: string, line: number, message: string): void;
  call(name: string, arg: string): Promise<string>;
  callBin(name: string, bytes: Uint8Array): Promise<Uint8Array>;
};

export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)) || "Host call failed";
}
