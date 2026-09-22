// Scribe's pure layout/path helpers and Wren error presentation.
// Dictionary groups and completions live in js/scripting/dictionary-model.ts.

import type { createVM } from "../../wren/index.ts";
import { needsMore, buildInterpretSource } from "../../wren/repl.ts";
import { USER_MODULE } from "../../wren/source-lines.ts";
import type { CodeEditorDiagnostic, ConsoleEntryKind } from "../../../sdk/gui/toolkit.ts";

export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.85;
export const SPLIT_DEFAULT = 0.6;
export const DICT_MIN_PX = 200;
export const DICT_DEFAULT_PX = 320;

export function clampSplit(r: number): number {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r));
}

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Scribe";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Scribe";
}

// ── Run errors → editor diagnostics (roadmap I1b) ────────────────────────
// Wren reports through the embedder's errorFn, which js/wren/index.ts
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
// (js/wren/source-lines.ts): the user's source is "main", the stdlib/host
// bootstrap is "stdlib". The innermost "main" frame is where the user's code
// was when it failed — the failing line itself, or the call into the library
// that raised (`VFS.read` rejecting, `App.launch(42)` failing validation).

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
    const rec = records[i]!;
    if (rec.type === WREN_ERROR_COMPILE) {
      if (rec.line > 0) out.push({ line: rec.line, message: rec.message, severity: "error" });
      continue;
    }
    if (rec.type !== WREN_ERROR_RUNTIME) continue;

    for (let j = i + 1; j < records.length && records[j]!.type === WREN_ERROR_STACK_TRACE; j++) {
      if (!isUserFrame(records[j]!)) continue;
      out.push({ line: records[j]!.line, message: rec.message, severity: "error" });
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
 * prints under its own module (`stdlib:13: checked_(_)`).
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
  const at = (module: string, line: number, message: string) => `${module}:${line}: ${message}`;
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
            opts.publish(diagnostics.map((d) => ({ ...d, severity: "error" })));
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
export interface ScribeRuntimeState {
  vm: WrenVM | null;
  vmBusy: boolean;
  vmEpoch: number;
  replBuffer: string;
  replCounter: number;
  runErrors: WrenErrorRecord[] | null;
  diagnostics: ReturnType<typeof createScribeDiagnostics>;
  errorPrinter: ReturnType<typeof createWrenErrorPrinter>;
  view: {
    getEditorValue(): string;
    appendOutput(text: string, kind: ConsoleEntryKind): void;
    setVmBusy(busy: boolean): void;
    setVmStatus(label: string, state: "running" | "error" | null): void;
    setPromptCont(value: boolean): void;
  };
}
/** Release a runtime error whose stack never arrived. */
function flushErrorPrinter(entry: ScribeRuntimeState): void {
  for (const text of entry.errorPrinter.flush()) entry.view.appendOutput(text, "error");
}

/** A worker can die without Stop. A non-null dead handle must not be reused. */
export function dropDeadVM<T extends { alive(): boolean }>(vm: T | null): T | null {
  return vm && vm.alive() ? vm : null;
}

async function ensureVM(entry: ScribeRuntimeState, epoch: number): Promise<WrenVM> {
  entry.vm = dropDeadVM(entry.vm);
  if (entry.vm) return entry.vm;
  entry.view.setVmStatus("VM starting…", "running");
  const { createVM } = await import("../../wren/index.ts");
  const vm = await createVM({
    thread: "worker",
    stdlib: true,
    write: (s: string) => {
      if (entry.vmEpoch !== epoch) return;
      const trimmed = s.replace(/\n$/, "");
      if (trimmed) entry.view.appendOutput(trimmed, "stdout");
    },
    onLibrarySettled: () => {
      if (entry.vmEpoch !== epoch) return;
      flushErrorPrinter(entry);
    },
    onError: (type: number, module: string, line: number, message: string) => {
      if (entry.vmEpoch !== epoch) return;
      // A runtime error's own record has no location (module "", line -1);
      // the printer holds it until the first user frame supplies one.
      for (const text of entry.errorPrinter.push({ type, module, line, message })) {
        entry.view.appendOutput(text, "error");
      }
      // Only an editor Run has a buffer open — see ScribeRuntimeState.runErrors.
      entry.runErrors?.push({ type, module, line, message });
    },
  });
  // Stop/close can happen during async startup. Dispose that late result
  // and never let it run source or replace a newer VM.
  if (entry.vmEpoch !== epoch) {
    vm.dispose();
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
  entry.view.setVmBusy(true);
  entry.view.setVmStatus("Running…", "running");
  const diagnosticRun = entry.diagnostics.beginRun();
  const errors: WrenErrorRecord[] = [];
  entry.runErrors = errors;
  try {
    const vm = await ensureVM(entry, epoch);
    entry.view.appendOutput("// Run", "info");
    const result = await vm.interpret(source);
    if (entry.vmEpoch !== epoch) return;
    entry.view.setVmStatus(
      result === 0 ? "VM ready" : "Run finished with errors",
      result === 0 ? null : "error",
    );
  } catch (e) {
    if (entry.vmEpoch !== epoch) return;
    entry.vm?.dispose();
    entry.vm = null;
    entry.view.appendOutput(String((e as { message?: string } | undefined)?.message ?? e), "error");
    entry.view.setVmStatus("VM error", "error");
  } finally {
    // A stopped run owns nothing any more: releaseVM already reset the
    // printer, the run buffer and the busy state, and a stopped script has
    // no error to mark.
    if (entry.vmEpoch === epoch) {
      flushErrorPrinter(entry);
      entry.runErrors = null;
      entry.vmBusy = false;
      entry.view.setVmBusy(false);
      const diagnostics = wrenErrorsToDiagnostics(errors);
      entry.diagnostics.finishRun(diagnosticRun, diagnostics);
    }
  }
}

/** End this window's VM lifetime: terminate it and drop its user state. */
export function releaseVM(entry: ScribeRuntimeState): void {
  entry.vmEpoch++;
  entry.vm?.dispose();
  entry.vm = null;
  entry.vmBusy = false;
  entry.runErrors = null;
  entry.errorPrinter.flush();
  entry.replBuffer = "";
  entry.replCounter = 0;
  entry.view.setVmBusy(false);
  entry.view.setPromptCont(false);
}

export function stopVM(entry: ScribeRuntimeState): void {
  if (!entry.vmBusy) return;
  releaseVM(entry);
  entry.view.appendOutput("// Stopped; VM reset", "info");
  entry.view.setVmStatus("VM stopped", null);
}

export async function resetVM(entry: ScribeRuntimeState): Promise<void> {
  if (entry.vmBusy) return;
  releaseVM(entry);
  entry.view.appendOutput("// VM reset", "info");
  entry.view.setVmStatus("VM idle", null);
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
  entry.view.setVmBusy(true);
  entry.view.setVmStatus("Running…", "running");
  try {
    const vm = await ensureVM(entry, epoch);
    const toRun = buildInterpretSource(source, entry.replCounter++);
    const result = await vm.interpret(toRun);
    if (entry.vmEpoch !== epoch) return;
    entry.view.setVmStatus(
      result === 0 ? "VM ready" : "Last statement failed",
      result === 0 ? null : "error",
    );
  } catch (e) {
    if (entry.vmEpoch !== epoch) return;
    entry.vm?.dispose();
    entry.vm = null;
    entry.view.appendOutput(String((e as { message?: string } | undefined)?.message ?? e), "error");
    entry.view.setVmStatus("VM error", "error");
  } finally {
    if (entry.vmEpoch === epoch) {
      flushErrorPrinter(entry);
      entry.vmBusy = false;
      entry.view.setVmBusy(false);
    }
  }
}
