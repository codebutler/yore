// Scribe's pure layout/path helpers and Wren error presentation.
// Dictionary groups and completions live in js/scripting/dictionary-model.ts.

import type { createVM } from "../../wren/index.ts";
import { needsMore, buildInterpretSource } from "../../wren/repl.ts";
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
// borrow its line from the stack. Every interpret — stdlib bootstrap, the
// REPL, and the editor — compiles into the module "main", so the innermost
// frames of `App.launch(42)` are unqualified stdlib signatures (`raise()`,
// `launch(_)`) with stdlib line numbers. The blamed frame has to be the
// user's own source, not whichever library raised.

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

/** Class names, member names, and setter spellings (`title=`) from a
 *  completion scope. Wren's stack often drops the class (`launch(_)`, not
 *  `App.launch(_)`), so an unqualified member name is a library frame.
 *  Pass private classes too (`parseWrenSymbols(source, { includePrivate: true })`):
 *  methods that live only on them (`register`, `fire`, `stop`) are ordinary
 *  identifiers, so a trailing `_` cannot recognize `fire()`. */
export function libraryFrameNames(
  symbols: readonly {
    readonly name: string;
    readonly members: readonly { readonly name: string; readonly detail?: string }[];
  }[],
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const symbol of symbols) {
    names.add(symbol.name);
    for (const member of symbol.members) {
      names.add(member.name);
      if (member.detail?.includes("=(")) names.add(`${member.name}=`);
    }
  }
  return names;
}

/** A stack frame belongs to the user's source unless it is library code.
 *  Wren prints `(script)` for the top-level script. A qualified name is
 *  library only when its class is a library class — a user method that
 *  shares a stdlib verb (`Widget.show()`) stays a user frame. A class
 *  whose name is private (`BusDispatch_`) is library even when the
 *  completion scope omitted it. An unqualified name is library when it
 *  is a known member, or when it is private-helper / setter plumbing
 *  (`invoke_()`, `title=(_)`) that the completion scope never lists. */
function isUserFrame(frameName: string, libraryNames: ReadonlySet<string>): boolean {
  if (frameName === "(script)" || frameName.startsWith("(script)")) return true;
  const paren = frameName.indexOf("(");
  const head = (paren >= 0 ? frameName.slice(0, paren) : frameName).trim();
  if (!head) return true;
  const dot = head.lastIndexOf(".");
  if (dot > 0) {
    const className = head.slice(0, dot);
    // A private class (`BusDispatch_`, `FolderActionHandle_`) is stdlib
    // plumbing even when the completion scope omitted it.
    if (className.endsWith("_") || className.startsWith("__")) return false;
    return !libraryNames.has(className);
  }
  if (libraryNames.has(head)) return false;
  if (head.endsWith("_") || head.includes("=")) return false;
  return true;
}

/**
 * Map one Run's error records onto editor diagnostics.
 *
 * `libraryClasses` names the classes and methods whose frames are library
 * code (pass `libraryFrameNames` of the completion scope). A runtime error is
 * attributed to the innermost frame that ISN'T library code, falling back to
 * the outermost frame — never to line 1, which a location-less record would
 * otherwise be clamped to.
 */
export function wrenErrorsToDiagnostics(
  records: readonly WrenErrorRecord[],
  libraryClasses: ReadonlySet<string> = new Set(),
): CodeEditorDiagnostic[] {
  const out: CodeEditorDiagnostic[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]!;
    if (rec.type === WREN_ERROR_COMPILE) {
      if (rec.line > 0) out.push({ line: rec.line, message: rec.message, severity: "error" });
      continue;
    }
    if (rec.type !== WREN_ERROR_RUNTIME) continue;

    const frames: WrenErrorRecord[] = [];
    for (let j = i + 1; j < records.length && records[j]!.type === WREN_ERROR_STACK_TRACE; j++) {
      frames.push(records[j]!);
    }
    const blamed =
      frames.find((f) => f.line > 0 && isUserFrame(f.message, libraryClasses)) ??
      frames.filter((f) => f.line > 0).at(-1);
    if (blamed) out.push({ line: blamed.line, message: rec.message, severity: "error" });
  }
  return out;
}

/**
 * Format Wren's error records for the REPL transcript, streaming.
 *
 * A runtime error's record carries no location at all (module "", line -1) —
 * the line lives on the stack frames that follow it. Printing each record as
 * it arrives therefore labelled every runtime error `main:-1:`, so the
 * message is held back until the first frame supplies its line. Compile
 * errors and the frames themselves print straight through.
 *
 * Returns a push/flush pair rather than a whole-list function so the caller
 * can keep interleaving these with the script's own `System.print` output.
 * `flush()` releases a runtime error that never got a frame. Pass `onIdle`
 * and that same release runs on its own when the turn ends, so a bare async
 * failure is not stuck until the next interpret.
 */
export function createWrenErrorPrinter(onIdle?: (lines: readonly string[]) => void): {
  push(record: WrenErrorRecord): string[];
  flush(): string[];
} {
  let pending: string | null = null;
  let idle = false;
  const at = (line: number, message: string) => `main:${line}: ${message}`;
  const releaseIdle = () => {
    idle = false;
    if (!onIdle || pending === null) return;
    const out = [pending];
    pending = null;
    onIdle(out);
  };
  // A runtime record often has no location; the line arrives on a following
  // frame in the same turn. If the turn ends with the message still held —
  // an async failure that never got a frame — hand it to `onIdle`.
  const armIdle = () => {
    if (!onIdle || idle) return;
    idle = true;
    queueMicrotask(releaseIdle);
  };
  return {
    push(record: WrenErrorRecord): string[] {
      if (record.type === WREN_ERROR_RUNTIME) {
        const out = pending ? [pending] : [];
        pending = record.message;
        armIdle();
        return out;
      }
      if (record.type === WREN_ERROR_STACK_TRACE) {
        const frame = at(record.line, record.message);
        if (pending === null) return [frame];
        const out = [at(record.line, pending), frame];
        pending = null;
        return out;
      }
      const out = pending ? [pending] : [];
      pending = null;
      return [...out, at(record.line, record.message)];
    },
    flush(): string[] {
      if (pending === null) return [];
      const out = [pending];
      pending = null;
      return out;
    },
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
type WrenVM = Awaited<ReturnType<typeof createVM>>;
export interface ScribeRuntimeState {
  vm: WrenVM | null;
  vmBusy: boolean;
  replBuffer: string;
  replCounter: number;
  runErrors: WrenErrorRecord[] | null;
  libraryClasses: ReadonlySet<string>;
  /** Library frame names from the stdlib completion scope, once loaded. */
  loadLibraryNames(): Promise<ReadonlySet<string>>;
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

async function ensureVM(entry: ScribeRuntimeState): Promise<WrenVM> {
  if (entry.vm) return entry.vm;
  entry.view.setVmStatus("VM starting…", "running");
  const { createVM } = await import("../../wren/index.ts");
  entry.vm = await createVM({
    stdlib: true,
    write: (s: string) => {
      const trimmed = s.replace(/\n$/, "");
      if (trimmed) entry.view.appendOutput(trimmed, "stdout");
    },
    onError: (type: number, module: string, line: number, message: string) => {
      // A runtime error's own record has no location (module "", line -1);
      // the printer holds it until the first stack frame supplies one.
      for (const text of entry.errorPrinter.push({ type, module, line, message })) {
        entry.view.appendOutput(text, "error");
      }
      // Only an editor Run has a buffer open — see ScribeRuntimeState.runErrors.
      entry.runErrors?.push({ type, module, line, message });
    },
  });
  entry.view.setVmStatus("VM ready", null);
  return entry.vm;
}

export async function runEditor(entry: ScribeRuntimeState): Promise<void> {
  if (entry.vmBusy) return;
  const source = entry.view.getEditorValue();
  if (!source.trim()) return;
  entry.vmBusy = true;
  entry.view.setVmBusy(true);
  entry.view.setVmStatus("Running…", "running");
  const diagnosticRun = entry.diagnostics.beginRun();
  const errors: WrenErrorRecord[] = [];
  entry.runErrors = errors;
  try {
    const vm = await ensureVM(entry);
    entry.view.appendOutput("// Run", "info");
    const result = await vm.interpret(source);
    entry.view.setVmStatus(
      result === 0 ? "VM ready" : "Run finished with errors",
      result === 0 ? null : "error",
    );
  } catch (e) {
    entry.view.appendOutput(String((e as { message?: string } | undefined)?.message ?? e), "error");
    entry.view.setVmStatus("VM error", "error");
  } finally {
    flushErrorPrinter(entry);
    entry.runErrors = null;
    // Library frames are only recognizable once the stdlib scope has
    // loaded. A Run started before that fetch returns must still wait.
    entry.libraryClasses = await entry.loadLibraryNames();
    const diagnostics = wrenErrorsToDiagnostics(errors, entry.libraryClasses);
    entry.diagnostics.finishRun(diagnosticRun, diagnostics);
    entry.vmBusy = false;
    entry.view.setVmBusy(false);
  }
}

export async function resetVM(entry: ScribeRuntimeState): Promise<void> {
  if (entry.vmBusy) return;
  if (entry.vm) {
    try {
      entry.vm.dispose();
    } catch {
      /* already gone */
    }
    entry.vm = null;
  }
  entry.replBuffer = "";
  entry.replCounter = 0;
  entry.view.setPromptCont(false);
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

  entry.vmBusy = true;
  entry.view.setVmBusy(true);
  entry.view.setVmStatus("Running…", "running");
  try {
    const vm = await ensureVM(entry);
    const toRun = buildInterpretSource(source, entry.replCounter++);
    const result = await vm.interpret(toRun);
    entry.view.setVmStatus(
      result === 0 ? "VM ready" : "Last statement failed",
      result === 0 ? null : "error",
    );
  } catch (e) {
    entry.view.appendOutput(String((e as { message?: string } | undefined)?.message ?? e), "error");
    entry.view.setVmStatus("VM error", "error");
  } finally {
    flushErrorPrinter(entry);
    entry.vmBusy = false;
    entry.view.setVmBusy(false);
  }
}
