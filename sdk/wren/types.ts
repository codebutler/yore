import type { LocalValue } from "./wasm.ts";
import type { DrawingThread } from "../platform/drawing/thread.ts";
import type { ServiceBinding } from "./bindings/define.ts";
import type { WatchdogTimers } from "./watchdog.ts";
import type { BindContext, HostBindings } from "./bindings/dispatch.ts";
import type { ProgramSource } from "../system/program/internal/program.ts";
import type {
  WrenDebugAction,
  WrenDebugVariable,
  WrenEvaluation,
  WrenSetLineResult,
  WrenStopReason,
  WrenValueRef,
} from "./debug-protocol.ts";
export type {
  WrenDebugAction,
  WrenDebugVariable,
  WrenEvaluation,
  WrenSetLineResult,
  WrenStopReason,
  WrenValueRef,
} from "./debug-protocol.ts";

export type InterpretOptions = {
  /** Stop at breakpoints, steps and pause requests. Needs `VMOptions.debug`. */
  debug?: boolean;
  /**
   * Compiled-line start of this source. createVM sets it from the per-interpret
   * pad; a caller-supplied value is replaced. Lines at or below it are not this run.
   */
  debugOffset?: number;
  /**
   * Start as if Step Into were under way: the first line of the caller's
   * source this interpret runs stops (reason "step"). Needs `debug`. Unlike
   * `pause()` — which a later interpret discards when it was requested while
   * nothing ran — this belongs to the one interpret that carries it.
   */
  stepInto?: boolean;
  /**
   * Worker plumbing, set by the worker client: the nonzero tag a watchdog End
   * names when it aims at this interpret. Callers leave it unset.
   */
  watchTag?: number;
  /**
   * Glue the embedder writes (an event dispatch, a boot line), not the
   * caller's program. It compiles inside the bootstrap's line range, so its
   * frames are library frames, and it leaves the caller's program the source
   * that user lines are attributed to. With `debug`, it stops only in the
   * caller's program it calls (an event handler), never on its own lines.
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
  /** `wrenSetRandomSeed` (VMOptions.randomSeed), between interprets. */
  setRandomSeed(seed: number): Promise<void>;
  alive(): boolean;
  /** Top-level variables, read while the engine is idle. */
  inspectGlobals?: () => Promise<WrenDebugVariable[]>;
  /** Settles once the engine's thread is gone (a worker's has exited). */
  dispose(): Promise<void>;
  debugger?: EngineDebugger;
  watchdog?: WrenWatchdog;
  /** Where the program's Painter draws: a worker VM's thread. */
  drawing?: DrawingThread;
};

/** The engine's debugger: the public one plus what createVM's hotSwap uses
 *  while the program is stopped. */
export type EngineDebugger = WrenDebugger & {
  /** Interpret top-level code on the stopped thread; the Wren result code. */
  interpretStopped(source: string): Promise<number>;
  /** wrenReplaceMethods on the stopped thread. */
  replaceStopped(target: string, source: string): Promise<{ code: number; detail: string }>;
};

/** What `WrenVM.evaluateValue` answers. */
export type WrenValueResult =
  | { readonly ok: true; readonly value: string; readonly type: string }
  | { readonly ok: false; readonly kind: "compile" | "runtime"; readonly message: string };

export type WrenVM = {
  id: number;
  /** 0 = success, 1 = compile error, 2 = runtime error. */
  interpret(this: void, source: string, opts?: InterpretOptions): Promise<number>;
  /**
   * Edit and continue: replace the methods of the live class `className` with
   * those of `source`, a class declaration of the same name written in the
   * caller's numbering (pad it with blank lines so it sits at its own lines).
   * It is compiled into the running program under a temporary name, so it
   * sees the same top-level variables, then swapped in with the fork's
   * `wrenReplaceMethods`: instances keep their fields, static fields keep
   * their values, and a call already running finishes its old body. Waits
   * for every earlier interpret to settle. Its error records are returned,
   * not sent to `onError`. `library`: the class is embedder glue (see
   * InterpretOptions.library) and compiles in the bootstrap's range.
   */
  hotSwap(
    source: string,
    className: string,
    opts?: { library?: boolean },
  ): Promise<WrenHotSwapResult>;
  /**
   * Seed every unseeded `Random.new()` from now on from `seed`, counting
   * afresh, as `randomSeed` does at creation: the next one gets the stream
   * `Random.new(seed)` gets. Runs after every earlier interpret, never during
   * one. A test runner calls it before each test so each test draws the same
   * numbers however many ran before it.
   */
  setRandomSeed(this: void, seed: number): Promise<void>;
  /**
   * Evaluate one expression at the program's top level, between interprets
   * (it waits for every earlier one), and answer its value's text
   * (`toString`) and class — or why it failed. Anything it calls really
   * runs. Not debugged; its errors are the answer, never `onError`'s.
   * Watches and Quick Watch between events read values this way.
   */
  evaluateValue(this: void, expression: string): Promise<WrenValueResult>;
  /** False after dispose, or after a worker dies on its own. */
  alive(): boolean;
  /** Current top-level variables without running Wren code. */
  inspectGlobals?: () => Promise<WrenDebugVariable[]>;
  /** Worker: terminates immediately. Main: frees after the current host call.
   *  Settles once the VM's thread is gone: a worker's has exited (at once in
   *  a browser; Bun tears it down afterwards), a main VM's at once. Nothing
   *  needs to wait for it but a measurement of the next boot. */
  dispose(this: void): Promise<void>;
  /** Present when created with `debug`. */
  debugger?: WrenDebugger;
  /** Present when created with `watchdog`. */
  watchdog?: WrenWatchdog;
  /** Where the program's Painter draws (a Canvas's Paint event): the VM's
   *  own thread. Present for a worker VM; a main-thread VM cannot draw. */
  drawing?: DrawingThread;
};

/** The answers to "not responding" (Wrench W3), as Windows offers them. */
export type WrenWatchdogControl = {
  /** Abort the running interpret with a runtime error (WATCHDOG_MESSAGE).
   *  The VM stays usable: its variables survive and the next interpret runs.
   *  Takes effect at the VM's next check, within microseconds of compute; a
   *  script parked in a host call is ended when that call returns. */
  end(): void;
  /** Give the script another budget; "not responding" returns if it still
   *  has not yielded by then. */
  wait(): void;
};

export type WrenWatchdog = WrenWatchdogControl & {
  /** True from onNotResponding until the script yields, finishes, or Wait. */
  notResponding(): boolean;
};

export type WrenWatchdogOptions = {
  /** How long an interpret may compute without yielding to the page (finishing,
   *  calling a host method, stopping in the debugger). Default 5000 ms. */
  budgetMs?: number;
  /** The budget ran out. Show End / Wait; the script keeps running meanwhile. */
  onNotResponding(control: WrenWatchdogControl): void;
  /** The not-responding spell is over: the script yielded or finished, on its
   *  own or after End. Dismiss whatever onNotResponding showed. */
  onResponding?(): void;
  /** The clock the budget runs on; the global timers by default. A test passes
   *  its own to decide when a budget runs out instead of racing wall time. */
  timers?: WatchdogTimers;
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
  /** Native callback context captured before debugger evaluation or unwind. */
  context?: number;
  reason: WrenStopReason;
  /** The caller's source line the program stopped before (for an error
   *  stop, the line that failed). */
  line: number;
  /** For an "error" stop: the error. Resuming lets it end the program's
   *  call, unless the frame was moved first (setNextStatement). */
  message?: string;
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
  /**
   * While stopped: compile and run `source` in the scope of stack frame
   * `frame` (0 = innermost, as in WrenDebugPause.frames): its locals, the
   * variables it captured, and in a method `this`, the class's fields and
   * implicit calls on `this`; other names are top-level variables.
   * `expression` (the default) returns its value; false runs statements.
   * Assigning a local changes it. Anything it calls REALLY RUNS — a method
   * call, a property with a setter, a host call — side effects included, and
   * code that never returns is ended after a few million steps. The value
   * is described without running code (no toString).
   */
  evaluate(
    source: string,
    opts?: { frame?: number; expression?: boolean },
  ): Promise<WrenEvaluation>;
  /** While stopped: the children of a value (list items, map entries,
   *  instance fields), at most 200. */
  children(ref: WrenValueRef): Promise<WrenDebugVariable[]>;
  /**
   * While stopped: set the next statement. The innermost frame continues
   * from the first statement starting on `line` (the caller's numbering) of
   * the same function. Refused ("out-of-scope") when that line is inside a
   * block or loop the frame is not in, and ("no-statement") when no
   * statement starts there. From an error stop, a move discards the error.
   * A new stop is reported with the frame's new line.
   */
  setNextStatement(line: number): Promise<WrenSetLineResult>;
};

export type VMOptions = {
  /** Defaults to main for compatibility. Use worker for untrusted compute. */
  thread?: "main" | "worker";
  stdlib?: boolean;
  /** A designer preview may use the stdlib's VM-local values and drawing,
   *  while only its embedder's explicit host methods can reach the page. */
  hostAccess?: "all" | "embedder-only";
  /** Extra Wren source compiled into the bootstrap after the stdlib/host
   *  classes. Its declarations are visible to every interpret, and errors in
   *  it are reported under module "stdlib" (see source-lines.ts), never at a
   *  line of the caller's source. */
  library?: string;
  /** Modules a program may `import` by name (`import "desktop" for Files`),
   *  beside the stdlib's own. A module compiles the first time it is
   *  imported; its frames are its own module's, never the caller's. */
  modules?: Readonly<Record<string, string>>;
  /** The program's own file (a Wrench project's path): a relative
   *  `import "Contacts.wrench"` in its code is resolved against it
   *  (module-names.ts). Libraries themselves are passed in `modules`, by
   *  absolute path. */
  mainPath?: string;
  /** Test annotations at run time (the fork's checkAnnotations): an
   *  annotated method parameter on entry and an annotated result at each
   *  return; a value that does not fit aborts the fiber with
   *  `TypeError: expected Contact for 'c', got Num`. Only classes in scope
   *  are tested (`List(of T)` as List, `A or B`); literals, `Any`, records,
   *  type parameters and refinements are not. Off by default: Wrench turns
   *  it on for a debug run whose project asks (design § 5.4). */
  checkAnnotations?: boolean;
  /** Seed every unseeded `Random.new()` from this instead of the clock (the
   *  fork's wrenSetRandomSeed): the first gets the stream `Random.new(seed)`
   *  gets, each later one another, so the same program draws the same
   *  numbers every run. A Random given its own seed is unaffected. Absent,
   *  the clock seeds them. A test run sets it (Fake.random). */
  randomSeed?: number;
  /** With `stdlib`: the program this VM runs, as `Program` answers for it
   *  (its title and folder, read at each call, so a renamed script answers
   *  with its new name; `Program.end()` disposes the VM). A `hosts` caller
   *  that names a program of its own wins. */
  program?: VMProgram;
  write?: (text: string) => void;
  /** Worker only: the VM's thread died under the program (a send the host
   *  refused, a crashed or exited worker), never when it is disposed. Every
   *  interpret in flight rejects with the same error; nothing else tells an
   *  idle program it has stopped. */
  onDeath?: (error: Error) => void;
  /** `post`: the record is a failed post's (its runtime error, then its
   *  frames), not the error that stopped a fiber. */
  onError?: (
    type: number,
    module: string,
    line: number,
    message: string,
    post?: boolean,
    context?: number,
  ) => void;
  /** Observes a host call that failed: its member, what it threw (the same
   *  object) and the message the script's error carries. A test runner
   *  tells a failure it has already reported from a new one by identity. */
  onCallFailed?: (member: string, error: unknown, message: string) => void;
  /** Fires after a library interpret (Bus dispatch) settles, success or failure. */
  onLibrarySettled?: () => void;
  /** Host members by wire name. `oneWay` is true when a post
   *  (`Host.post`) applies it: no fiber waits on it. */
  methods?: Record<string, (arg: string, oneWay?: boolean) => unknown>;
  /** Main thread only: implementations of `@wren-thread vm` members that
   *  replace the generated ones (a test's recording double). */
  localBindings?: readonly ServiceBinding[];
  /** Worker results transfer ownership of their ArrayBuffer to the VM. */
  binMethods?: Record<string, (arg: Uint8Array) => unknown>;
  /** Worker only: a stopped program blocks its thread. Called on each stop.
   *  `stopOnErrors`: a runtime error nothing catches stops the program at
   *  the failing line (reason "error"), the stack intact, before it unwinds. */
  debug?: {
    onPause(pause: WrenDebugPause): void;
    stopOnErrors?: boolean;
    /** Debug host-called blocks like other interprets, stopping in program
     *  lines rather than glue. Read stepInto for each block interpret. */
    blocks?: { readonly stepInto?: () => boolean };
    /** Trace lines from the worker's debug engine (arming, polls, stops).
     *  Present only when the embedder's trace flag is on. */
    trace?: (line: string) => void;
  };
  /** Worker only: report a script that computes too long without yielding.
   *  Applies to every interpret on the VM (runs, REPL lines, Bus dispatch). */
  watchdog?: WrenWatchdogOptions;
  /** With `stdlib`: the embedder's own implementations — replacing the
   *  stdlib's for the same descriptor (a Wrench run's Dialog sheets onto its
   *  form) — and its own generated services, bound in ONE host table with
   *  the stdlib's, so handle ids never collide. */
  hosts?: VMHosts;
};

/** What a VM's embedder says about the program it runs. */
export type VMProgram = {
  readonly title: () => string;
  readonly path?: () => string;
  /** What it runs (ProgramSpec.source). */
  readonly source?: () => ProgramSource;
};

/** How far `VMHosts.refuseUnfaked` fails closed (stdlib.ts has the rules). */
export type RefuseUnfaked = "all" | "desktop";

export type VMHosts = {
  readonly bindings: readonly ServiceBinding[];
  readonly blockCaller?: BindContext["blockCaller"];
  readonly onEventError?: BindContext["onEventError"];
  readonly onBlockSettled?: BindContext["onBlockSettled"];
  readonly waitingBlocks?: BindContext["waitingBlocks"];
  readonly onWait?: BindContext["onWait"];
  /** Classes to dispatch beyond those the services reach, and the
   *  embedder's own instances (see BindContext). */
  readonly classes?: BindContext["classes"];
  readonly instances?: BindContext["instances"];
  /** Who calls, per host call: the window a dialog sheets onto and the
   *  signal that ends what the call starts (a Wrench run's dispatching
   *  form). What it leaves out defaults: no window, the VM's lifetime. */
  readonly caller?: BindContext["caller"];
  /** Fail closed (stdlib.ts `refusedUnfaked`): a generated binding that no
   *  `bindings` entry replaces answers each member with an error instead of
   *  reaching the real service, window or printer, and so does a member a
   *  replacing fake still shares with the real implementation (bar a vetted
   *  pure helper). `"all"` (the design-time preview) refuses everything but
   *  `std/`; `"desktop"` (a test run) refuses `system/`, `net/` and the
   *  `lib/documents` factory (its `gui/` widgets act on the run's own UI
   *  environment, given as the caller's).
   *  Absent: no sandbox. */
  readonly refuseUnfaked?: RefuseUnfaked;
  /** Additional per-call host-member restriction. Composes with (and cannot
   *  relax) refuseUnfaked. VM-local values and drawing do not cross it. */
  readonly refuseMember?: BindContext["refuseMember"];
  /** The VM's host bindings, once made: an embedder that hands the VM
   *  objects it did not ask for (Wrench's controls) interns them here. */
  readonly onBindings?: (bindings: HostBindings) => void;
};

export type VMHost = {
  debugPaused?(paused: boolean): void;
  write(text: string): void;
  onError(
    type: number,
    module: string,
    line: number,
    message: string,
    post?: boolean,
    context?: number,
  ): void;
  call(name: string, arg: string, context?: number): string | Promise<string>;
  callBin(name: string, bytes: Uint8Array, context?: number): Uint8Array | Promise<Uint8Array>;
  /** A one-way call (`Host.post`): applied in order with the waited calls,
   *  never answered; a failure is reported through `onError` as a runtime
   *  error naming the member, then `frames` (where the post was made,
   *  innermost first: `module\x1fline\x1ffunction\x1e` each, read by the
   *  VM at the call) as its stack trace. `__wren.flush` begin/end brackets
   *  a reactive flush, whose posts the page applies as one batch. `arg` is
   *  a list for a generated post whose arguments are positional slots
   *  (host-source.ts's POST_ARGS), answered by the bindings' `slotMethods`.
   *  Absent:
   *  posts are dropped. */
  post?(name: string, arg: string | readonly LocalValue[], frames?: string, context?: number): void;
  /** A worker-placed module's call (`LocalHost_.local(id, …)`), answered
   *  synchronously in the VM's own thread. The first argument is the
   *  member's id; a throw aborts the calling fiber with its message. */
  local?(args: readonly LocalValue[], context?: number): LocalValue;
  /** The argument slots of the local member `wire` that carry raw bytes
   *  (they arrive as a Uint8Array), or null for none. */
  localBinary?(wire: string): readonly number[] | null;
  /** A `LocalRef_` holding `id` was collected: drop the object it named. */
  releaseLocal?(id: number): void;
  /** Load a VM-thread module's bindings: `local` threw a `LocalMiss` for it
   *  (sdk/wren/local-loader.ts), and wren_host.c calls again once this
   *  settles. */
  loadLocal?(module: string): Promise<void>;
};

/** What crosses `LocalHost_.local` either way: typed slots, no JSON.
 *  `undefined` in is a slot of any other type (a List, an instance). */
export type { LocalValue } from "./wasm.ts";

export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)) || "Host call failed";
}
