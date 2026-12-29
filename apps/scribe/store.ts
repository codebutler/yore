import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
// Scribe's path helpers and Wren error presentation.
// Dictionary groups and completions live in sdk/system/scripting/internal/dictionary-model.ts.

import type {
  createVM,
  VMOptions,
  WrenDebugAction,
  WrenDebugPause,
  WrenWatchdogOptions,
} from "../../sdk/wren/index.ts";
import { WATCHDOG_MESSAGE } from "../../sdk/wren/debug-protocol.ts";
import { needsMore, interpretRepl } from "../../sdk/wren/repl.ts";
import { USER_MODULE } from "../../sdk/wren/source-lines.ts";
import { compileErrorSpan } from "../../sdk/wren/diagnostics.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import type { CodeEditorDiagnostic, ConsoleEntryKind, Window } from "../../sdk/gui/toolkit.ts";

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Scribe";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Scribe";
}

// ── Run errors → editor diagnostics (roadmap I1b) ────────────────────────
// Wren reports through the embedder's errorFn, which sdk/wren/index.ts
// surfaces verbatim as (type, module, line, message) — there is no text to
// re-parse. The three WrenErrorType values are:
//
//   0 COMPILE      module + line + message, one record per error
//   1 RUNTIME      module "" and line -1: the message, with no location yet
//   2 STACK_TRACE  module + line + the FRAME's function name as `message`,
//                  innermost first, following the runtime record
//
// So a compile error maps straight across, while a runtime error has to
// borrow its line from the stack. createVM labels each frame's module
// (sdk/wren/source-lines.ts): the user's source is "main", the stdlib/host
// bootstrap is "stdlib". The innermost "main" frame is where the user's code
// was when it failed — the failing line itself, or the call into the library
// that raised (`Files.read` rejecting, `Apps.launch(42)` failing validation).

export const WREN_ERROR_COMPILE = 0;
export const WREN_ERROR_RUNTIME = 1;
export const WREN_ERROR_STACK_TRACE = 2;

/** One record exactly as `createVM({ onError })` delivers it. */
export interface WrenErrorRecord {
  readonly type: number;
  readonly module: string;
  readonly line: number;
  readonly message: string;
}

function isUserFrame(record: WrenErrorRecord): boolean {
  return record.type === WREN_ERROR_STACK_TRACE && record.module === USER_MODULE && record.line > 0;
}

/**
 * Map one Run's error records onto editor diagnostics.
 *
 * A runtime error is attributed to its innermost user frame. One with no
 * user frame at all (raised entirely inside library glue) gets no mark —
 * never a guessed line.
 */
export function wrenErrorsToDiagnostics(
  records: readonly WrenErrorRecord[],
): CodeEditorDiagnostic[] {
  const out: CodeEditorDiagnostic[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (rec === undefined) throw new Error(`Missing Wren error record at ${String(i)}`);
    if (rec.type === WREN_ERROR_COMPILE) {
      if (rec.line > 0) out.push({ line: rec.line, message: rec.message, severity: "error" });
      continue;
    }
    if (rec.type !== WREN_ERROR_RUNTIME) continue;

    for (let j = i + 1; j < records.length; j++) {
      const frame = records[j];
      if (frame === undefined) throw new Error(`Missing Wren stack frame at ${String(j)}`);
      if (frame.type !== WREN_ERROR_STACK_TRACE) break;
      if (!isUserFrame(frame)) continue;
      out.push({ line: frame.line, message: rec.message, severity: "error" });
      break;
    }
  }
  return out;
}

/**
 * Format Wren's error records for the REPL transcript, streaming.
 *
 * A runtime error's record carries no location at all (module "", line -1) —
 * the line lives on the stack frames that follow it, innermost first. The
 * message is held back, with any library frames ahead of it, until the first
 * user frame supplies its line, so the transcript's `main:N:` names the same
 * line the editor marks. Compile errors print straight through; each frame
 * prints under its own module (`stdlib:12: call(_,_)`).
 *
 * Returns a push/flush pair rather than a whole-list function so the caller
 * can keep interleaving these with the script's own `System.print` output.
 * `flush()` releases a runtime error that never got a user frame, unlabelled.
 * Bus dispatch interprets library code after Run/REPL have already flushed, so
 * that path must flush again when its interpret settles — otherwise a
 * library-only failure stays buffered and prints on the next Run.
 */
export function createWrenErrorPrinter(): {
  push(record: WrenErrorRecord): string[];
  flush(): string[];
} {
  let pending: string | null = null;
  let held: string[] = [];
  const at = (module: string, line: number, message: string) =>
    `${module}:${String(line)}: ${message}`;
  function release(): string[] {
    const out = pending === null ? held : [pending, ...held];
    pending = null;
    held = [];
    return out;
  }
  return {
    push(record: WrenErrorRecord): string[] {
      if (record.type === WREN_ERROR_RUNTIME) {
        const out = release();
        pending = record.message;
        return out;
      }
      if (record.type === WREN_ERROR_STACK_TRACE) {
        const frame = at(record.module, record.line, record.message);
        if (pending === null) return [frame];
        if (!isUserFrame(record)) {
          held.push(frame);
          return [];
        }
        const out = [at(record.module, record.line, pending), ...held, frame];
        pending = null;
        held = [];
        return out;
      }
      return [...release(), at(record.module, record.line, record.message)];
    },
    flush: release,
  };
}

/**
 * Diagnostic ownership: edits invalidate every older result and clear marks.
 * Run cancels checks and owns marks until the next edit. A run of an older
 * revision may still print its output, but cannot mark the edited document.
 * Checks resume on edits, even while an older run is suspended.
 */
export function createScribeDiagnostics(opts: {
  checker: {
    checkWren(source: string): Promise<{ line: number; message: string }[]>;
    cancel(): void;
    dispose(): void;
  };
  publish(diagnostics: readonly CodeEditorDiagnostic[]): void;
  onFailure(error: unknown): void;
  delay?: number;
}) {
  let revision = 0;
  let disposed = false;
  let checking = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  function invalidate() {
    revision++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (checking) opts.checker.cancel();
    checking = false;
    opts.publish([]);
  }
  return {
    edit(source: string) {
      if (disposed) return;
      invalidate();
      const current = revision;
      timer = setTimeout(() => {
        timer = null;
        checking = true;
        void opts.checker.checkWren(source).then(
          (diagnostics) => {
            if (disposed || current !== revision) return;
            checking = false;
            opts.publish(
              diagnostics.map((d) => ({
                ...d,
                ...compileErrorSpan(source, d.line, d.message),
                severity: "error",
              })),
            );
          },
          (error: unknown) => {
            if (disposed || current !== revision) return;
            checking = false;
            opts.onFailure(error);
          },
        );
      }, opts.delay ?? 350);
    },
    beginRun(): number {
      invalidate();
      return revision;
    },
    finishRun(token: number, diagnostics: readonly CodeEditorDiagnostic[]) {
      if (!disposed && token === revision) opts.publish(diagnostics);
    },
    dispose() {
      disposed = true;
      revision++;
      if (timer !== null) clearTimeout(timer);
      opts.checker.dispose();
    },
  };
}

// Per-window execution state. The lifecycle owns the VM lifetime; the view
// only dispatches actions and presents these values. Runtime import is lazy
// so path/diagnostic helpers remain importable headlessly.
//
// Scripts run in a worker-hosted VM (roadmap W1), so Stop can terminate an
// infinite loop. `vmEpoch` fences one VM's lifetime: Stop, Reset and window
// close bump it, and every callback or await that outlives its VM checks it
// before touching the view — late output, a late startup result, or the
// rejection of an interrupted interpret belong to a VM that no longer exists.
// The compile checks (createScribeDiagnostics) run in their own scratch
// workers and are unaffected by either lifecycle.
type WrenVM = Awaited<ReturnType<typeof createVM>>;
type HostBindings = Parameters<NonNullable<NonNullable<VMOptions["hosts"]>["onBindings"]>>[0];

/** Idle: no editor Run. Running: an editor Run the debugger can pause.
 *  Paused: that Run is stopped at a line (REPL lines are never debugged). */
export type ScribeDebugState = "idle" | "running" | "paused";

export interface ScribeRuntimeState {
  vm: WrenVM | null;
  vmBusy: boolean;
  /** An editor Run or REPL interpret is still awaiting its result. */
  foregroundBusy: boolean;
  /** A host-called block has stopped in the debugger. */
  blockDebugBusy: boolean;
  blockErrors?: ReturnType<typeof createScribeBlockErrors>;
  vmEpoch: number;
  replBuffer: string;
  replCounter: number;
  stdoutCount?: number;
  runErrors: WrenErrorRecord[] | null;
  /** Editor lines with a breakpoint. Survive Stop and Reset VM. */
  breakpoints: number[];
  debugState: ScribeDebugState;
  /** Reports a run that stops responding (roadmap W3); the lifecycle supplies
   *  the End / Wait sheet. Absent in headless tests. */
  watchdog?: WrenWatchdogOptions;
  /** Set when the watchdog's End aborted the interpret now finishing. */
  watchdogEnded?: boolean;
  diagnostics: ReturnType<typeof createScribeDiagnostics>;
  errorPrinter: ReturnType<typeof createWrenErrorPrinter>;
  /** Scribe's own window: a script's dialogs sheet onto it and the windows
   *  it builds are Scribe's. Absent in headless tests. */
  callerWindow?: Window;
  /** The script, as `Program` answers for it: its name and its folder. */
  program?: {
    readonly title: () => string;
    readonly path: () => string;
    readonly source?: () => {
      readonly text: string;
      readonly own?: Promise<boolean>;
      readonly edited: true;
    };
  };
  view: {
    getEditorValue(): string;
    appendOutput(text: string, kind: ConsoleEntryKind): void;
    setVmBusy(busy: boolean): void;
    setVmStatus(label: string, state: "running" | "error" | null): void;
    setPromptCont(value: boolean): void;
    setBreakpoints(lines: readonly number[]): void;
    setDebugState(state: ScribeDebugState): void;
    /** A stop to present, or null when the program runs on or ends. */
    showPause(pause: WrenDebugPause | null): void;
  };
}

// ── Debugger (roadmap W2) ────────────────────────────────────────────────
// The editor Run is debugged; its breakpoints, stepping and pause go
// through the worker VM's debugger (sdk/wren/debug-engine.ts). A stopped
// program blocks only its own worker, so the desktop stays live, and Stop
// still terminates it.

/** One Call Stack row. Consecutive library frames collapse into one. */
export interface StackRow {
  readonly label: string;
  /** User line, or null for a collapsed run of library frames. */
  readonly line: number | null;
  /** Index into WrenDebugPause.frames, or -1 for collapsed library frames. */
  readonly frame: number;
}

export function stackRows(pause: WrenDebugPause): StackRow[] {
  const rows: StackRow[] = [];
  pause.frames.forEach((frame, index) => {
    if (!frame.library) {
      rows.push({ label: frame.function, line: frame.line, frame: index });
    } else if (rows.at(-1)?.frame !== -1) {
      rows.push({ label: "[library code]", line: null, frame: -1 });
    }
  });
  return rows;
}

/** One Locals row: the selected frame's variables, then the script's globals. */
export interface VariableRow {
  readonly scope: "local" | "global";
  readonly name: string;
  readonly value: string;
  readonly type: string;
}

export function variableRows(pause: WrenDebugPause, frame: number): VariableRow[] {
  // A block local can shadow an outer one; show the innermost (the later).
  const locals = new Map<string, VariableRow>();
  for (const v of pause.frames[frame]?.variables ?? []) {
    locals.delete(v.name);
    locals.set(v.name, { scope: "local", ...v });
  }
  const globals = pause.globals.map((v): VariableRow => ({ scope: "global", ...v }));
  return [...locals.values(), ...globals];
}

/** Toggle one line's breakpoint; a running program sees it at once. */
export function toggleBreakpoint(entry: ScribeRuntimeState, line: number): void {
  const set = new Set(entry.breakpoints);
  if (!set.delete(line)) set.add(line);
  entry.breakpoints = [...set].sort((a, b) => a - b);
  entry.view.setBreakpoints(entry.breakpoints);
  entry.vm?.debugger?.setBreakpoints(entry.breakpoints);
}

/** An edit moved the breakpoint marks (they follow the text): the program
 *  stops where the marks are. The editor already shows them. */
export function moveBreakpoints(entry: ScribeRuntimeState, lines: readonly number[]): void {
  entry.breakpoints = [...lines];
  entry.vm?.debugger?.setBreakpoints(entry.breakpoints);
}

export function debugResume(entry: ScribeRuntimeState, action: WrenDebugAction): void {
  if (entry.debugState !== "paused" || !entry.vm?.debugger) return;
  setDebugState(entry, "running");
  entry.view.showPause(null);
  entry.view.setVmStatus("Running…", "running");
  entry.vm.debugger.resume(action);
}

/** While stopped: `expression = value` in stack frame `frame`, for a data
 *  tip; null when it is not stopped or the expression does not evaluate.
 *  Evaluating runs the expression (a getter's side effects included), as a
 *  debugger's hover does. */
export async function debugDataTip(
  entry: ScribeRuntimeState,
  expression: string,
  frame: number,
): Promise<string | null> {
  const dbg = entry.debugState === "paused" ? entry.vm?.debugger : null;
  if (!dbg) return null;
  const result = await dbg.evaluate(expression, { frame, expression: true });
  return result.ok ? `${expression} = ${result.value.value}` : null;
}

export function debugPause(entry: ScribeRuntimeState): void {
  if (entry.debugState === "running") entry.vm?.debugger?.pause();
}

function setDebugState(entry: ScribeRuntimeState, state: ScribeDebugState): void {
  entry.debugState = state;
  entry.view.setDebugState(state);
}
/** Release a runtime error whose stack never arrived. */
function flushErrorPrinter(entry: ScribeRuntimeState): void {
  for (const text of entry.errorPrinter.flush()) entry.view.appendOutput(text, "error");
}

/** Hold callback errors until the bindings identify the failed block. */
export function createScribeBlockErrors(entry: ScribeRuntimeState, epoch: number) {
  let bindings: HostBindings | null = null;
  const errors = new Map<number, WrenErrorRecord[]>();
  // localStorage["yore.scribe.blockDebug"]="1" traces callback attribution.
  const trace = (...args: unknown[]) => {
    if (storage.get("yore.scribe.blockDebug") === "1") console.debug("[scribe-block]", ...args);
  };
  const print = (record: WrenErrorRecord) => {
    for (const text of entry.errorPrinter.push(record)) entry.view.appendOutput(text, "error");
  };
  const flush = (id?: number) => {
    for (const [blockId, held] of errors) {
      if (id !== undefined && blockId !== id) continue;
      errors.delete(blockId);
      const block = held.find(
        (record) =>
          record.type === WREN_ERROR_STACK_TRACE && record.message.endsWith(" block argument"),
      );
      const label = block?.message ?? `block #${String(blockId)}`;
      for (const record of held) {
        print(
          record.type === WREN_ERROR_RUNTIME
            ? { ...record, message: `Runtime error in ${label}: ${record.message}` }
            : record,
        );
      }
    }
    flushErrorPrinter(entry);
  };
  return {
    runningBlock: () => bindings?.runningBlocks().at(-1) ?? null,
    flush,
    onBindings(this: void, value: HostBindings) {
      bindings = value;
    },
    onError(record: WrenErrorRecord) {
      if (entry.vmEpoch !== epoch) return;
      const id = bindings?.runningBlocks().at(-1);
      trace("error", { id, type: record.type, module: record.module, line: record.line });
      if (id === undefined) print(record);
      else {
        const held = errors.get(id) ?? [];
        held.push(record);
        errors.set(id, held);
      }
      if (record.message === WATCHDOG_MESSAGE) entry.watchdogEnded = true;
      entry.runErrors?.push(record);
    },
    onBlockSettled(
      this: void,
      { id, failed }: { readonly id: number; readonly failed: number | null },
    ) {
      if (entry.vmEpoch !== epoch) return;
      const errorId = failed ?? id;
      trace("settled", { id, failed, records: errors.get(errorId)?.length ?? 0 });
      flush(errorId);
    },
  };
}

/** A worker can die without Stop. A non-null dead handle must not be reused. */
export function dropDeadVM<T extends { alive(): boolean }>(vm: T | null): T | null {
  return vm && vm.alive() ? vm : null;
}

// A stopped VM's late report must not raise a sheet over its successor.
function guardedWatchdog(
  entry: ScribeRuntimeState,
  epoch: number,
  watchdog: WrenWatchdogOptions,
): WrenWatchdogOptions {
  return {
    ...watchdog,
    onNotResponding(control) {
      if (entry.vmEpoch !== epoch) return;
      entry.view.setVmStatus("Not responding", "error");
      watchdog.onNotResponding(control);
    },
    onResponding() {
      watchdog.onResponding?.();
      if (entry.vmEpoch !== epoch || !entry.vmBusy) return;
      entry.view.setVmStatus(entry.debugState === "paused" ? "Paused" : "Running…", "running");
    },
  };
}

/** The status after an interpret: an End is not an error in the script. */
function finishedStatus(entry: ScribeRuntimeState, result: number, failed: string): void {
  if (entry.watchdogEnded) entry.view.setVmStatus("Ended (not responding)", null);
  else {
    const clean =
      result === 0 && !entry.runErrors?.some((record) => record.type === WREN_ERROR_RUNTIME);
    entry.view.setVmStatus(clean ? "VM ready" : failed, clean ? null : "error");
  }
  entry.watchdogEnded = false;
}

function disposeRuntimeVM(entry: ScribeRuntimeState, vm: WrenVM): void {
  const caller = entry.callerWindow;
  const retirement = caller ? mountedEnvironmentOf(caller)?.retirement : undefined;
  const completion = vm.dispose();
  if (retirement) retirement.own(completion);
  else
    completion.catch((error: unknown) => {
      console.error("[scribe] VM disposal failed:", error);
    });
}

async function ensureVM(entry: ScribeRuntimeState, epoch: number): Promise<WrenVM> {
  entry.vm = dropDeadVM(entry.vm);
  if (entry.vm) return entry.vm;
  entry.view.setVmStatus("VM starting…", "running");
  const { createVM } = await import("../../sdk/wren/index.ts");
  const blockErrors = createScribeBlockErrors(entry, epoch);
  entry.blockErrors = blockErrors;
  const vm = await createVM({
    thread: "worker",
    stdlib: true,
    hosts: {
      bindings: [],
      caller: () => ({ window: entry.callerWindow ?? null }),
      onBindings: blockErrors.onBindings,
      onBlockSettled: (settled) => {
        blockErrors.onBlockSettled(settled);
        if (!settled.idle || !entry.blockDebugBusy || entry.vmEpoch !== epoch) return;
        entry.blockDebugBusy = false;
        if (entry.foregroundBusy) return;
        entry.vmBusy = false;
        entry.view.setVmBusy(false);
        setDebugState(entry, "idle");
        entry.view.showPause(null);
        entry.view.setVmStatus(
          settled.failed === null ? "VM ready" : "Block finished with errors",
          settled.failed === null ? null : "error",
        );
      },
    },
    ...(entry.program ? { program: entry.program } : {}),
    debug: {
      blocks: {},
      onPause: (pause) => {
        if (entry.vmEpoch !== epoch) return;
        if (blockErrors.runningBlock() !== null) {
          entry.blockDebugBusy = true;
          entry.vmBusy = true;
          entry.view.setVmBusy(true);
        }
        setDebugState(entry, "paused");
        entry.view.showPause(pause);
        entry.view.setVmStatus(`Paused at line ${String(pause.line)}`, "running");
      },
    },
    ...(entry.watchdog ? { watchdog: guardedWatchdog(entry, epoch, entry.watchdog) } : {}),
    write: (s: string) => {
      if (entry.vmEpoch !== epoch) return;
      if (s.length > 0) entry.stdoutCount = (entry.stdoutCount ?? 0) + s.length;
      const trimmed = s.replace(/\n$/, "");
      if (trimmed) entry.view.appendOutput(trimmed, "stdout");
    },
    onLibrarySettled: () => {
      if (entry.vmEpoch !== epoch) return;
      blockErrors.flush();
    },
    onError: (type: number, module: string, line: number, message: string) => {
      blockErrors.onError({ type, module, line, message });
    },
  });
  // Stop/close can happen during async startup. Dispose that late result
  // and never let it run source or replace a newer VM.
  if (entry.vmEpoch !== epoch) {
    disposeRuntimeVM(entry, vm);
    throw new Error("wren: VM disposed");
  }
  entry.vm = vm;
  entry.view.setVmStatus("Running…", "running");
  return vm;
}

export async function runEditor(entry: ScribeRuntimeState): Promise<void> {
  if (entry.vmBusy) return;
  const source = entry.view.getEditorValue();
  if (!source.trim()) return;
  const epoch = entry.vmEpoch;
  entry.vmBusy = true;
  entry.foregroundBusy = true;
  entry.view.setVmBusy(true);
  entry.view.setVmStatus("Running…", "running");
  const diagnosticRun = entry.diagnostics.beginRun();
  const errors: WrenErrorRecord[] = [];
  entry.runErrors = errors;
  try {
    const vm = await ensureVM(entry, epoch);
    entry.view.appendOutput("// Run", "info");
    vm.debugger?.setBreakpoints(entry.breakpoints);
    setDebugState(entry, "running");
    const result = await vm.interpret(source, { debug: true });
    if (entry.vmEpoch !== epoch) return;
    entry.blockErrors?.flush();
    finishedStatus(entry, result, "Run finished with errors");
  } catch (e) {
    if (entry.vmEpoch !== epoch) return;
    const failedVM = entry.vm;
    if (failedVM) disposeRuntimeVM(entry, failedVM);
    entry.vm = null;
    entry.view.appendOutput(String((e as { message?: string } | undefined)?.message ?? e), "error");
    entry.view.setVmStatus("VM error", "error");
  } finally {
    // A stopped run owns nothing any more: releaseVM already reset the
    // printer, the run buffer and the busy state, and a stopped script has
    // no error to mark.
    if (entry.vmEpoch === epoch) {
      entry.blockErrors?.flush();
      entry.runErrors = null;
      entry.foregroundBusy = false;
      if (!entry.blockDebugBusy) {
        setDebugState(entry, "idle");
        entry.view.showPause(null);
        entry.vmBusy = false;
        entry.view.setVmBusy(false);
      }
      const diagnostics = wrenErrorsToDiagnostics(errors);
      entry.diagnostics.finishRun(diagnosticRun, diagnostics);
    }
  }
}

/** End this window's VM lifetime: terminate it and drop its user state. */
export function releaseVM(entry: ScribeRuntimeState): void {
  entry.vmEpoch++;
  const previousVM = entry.vm;
  if (previousVM) disposeRuntimeVM(entry, previousVM);
  entry.vm = null;
  entry.vmBusy = false;
  entry.foregroundBusy = false;
  entry.blockDebugBusy = false;
  entry.blockErrors = undefined;
  entry.runErrors = null;
  entry.watchdogEnded = false;
  entry.errorPrinter.flush();
  entry.replBuffer = "";
  entry.replCounter = 0;
  entry.stdoutCount = 0;
  setDebugState(entry, "idle");
  entry.view.showPause(null);
  entry.view.setVmBusy(false);
  entry.view.setPromptCont(false);
}

export function stopVM(entry: ScribeRuntimeState): void {
  if (!entry.vmBusy) return;
  releaseVM(entry);
  entry.view.appendOutput("// Stopped; VM reset", "info");
  entry.view.setVmStatus("VM stopped", null);
}

export function resetVM(entry: ScribeRuntimeState): Promise<void> {
  return promiseFrom(() => {
    if (entry.vmBusy) return;
    releaseVM(entry);
    entry.view.appendOutput("// VM reset", "info");
    entry.view.setVmStatus("VM idle", null);
  });
}

export async function submitReplLine(entry: ScribeRuntimeState, line: string): Promise<void> {
  if (entry.vmBusy) {
    entry.view.appendOutput(line, "input");
    entry.view.appendOutput("// VM busy, ignoring", "info");
    return;
  }

  // Multi-line buffer: append, then decide whether to dispatch or wait for
  // more. The prompt switches to `…` while the buffer is open.
  entry.replBuffer += (entry.replBuffer ? "\n" : "") + line;
  entry.view.appendOutput((entry.replBuffer === line ? "> " : "… ") + line, "input");

  if (needsMore(entry.replBuffer)) {
    entry.view.setPromptCont(true);
    return;
  }

  const source = entry.replBuffer;
  entry.replBuffer = "";
  entry.view.setPromptCont(false);

  const epoch = entry.vmEpoch;
  entry.vmBusy = true;
  entry.foregroundBusy = true;
  entry.view.setVmBusy(true);
  entry.view.setVmStatus("Running…", "running");
  try {
    const vm = await ensureVM(entry, epoch);
    const { rc, timing } = await interpretRepl(
      (code) => vm.interpret(code),
      source,
      entry.replCounter++,
      { getStdoutCount: () => entry.stdoutCount ?? 0 },
    );
    if (entry.vmEpoch !== epoch) return;
    entry.blockErrors?.flush();
    entry.view.appendOutput(timing, "info");
    finishedStatus(entry, rc, "Last statement failed");
  } catch (e) {
    if (entry.vmEpoch !== epoch) return;
    const failedVM = entry.vm;
    if (failedVM) disposeRuntimeVM(entry, failedVM);
    entry.vm = null;
    entry.view.appendOutput(String((e as { message?: string } | undefined)?.message ?? e), "error");
    entry.view.setVmStatus("VM error", "error");
  } finally {
    if (entry.vmEpoch === epoch) {
      entry.blockErrors?.flush();
      entry.foregroundBusy = false;
      if (!entry.blockDebugBusy) {
        entry.vmBusy = false;
        entry.view.setVmBusy(false);
      }
    }
  }
}
