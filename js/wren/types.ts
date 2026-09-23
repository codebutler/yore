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
};

export type WrenVM = {
  id: number;
  /** 0 = success, 1 = compile error, 2 = runtime error. */
  interpret(source: string, opts?: InterpretOptions): Promise<number>;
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
