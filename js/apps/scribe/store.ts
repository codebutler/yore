// Scribe's pure layout/path helpers and Wren error presentation.
// Dictionary groups and completions live in js/scripting/dictionary-model.ts.

import type { CodeEditorDiagnostic } from "../../../sdk/gui/toolkit.ts";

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
// frame of `App.launch(42)` is stdlib code with a stdlib line number: the
// frame has to be attributed to the user's own source, not to whichever
// library raised.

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

/** A stack frame belongs to the user's source unless it is library code.
 *  Wren names the user's top-level frame `(script)`. Frames raised inside
 *  the stdlib are often unqualified — `raise()`, `argumentError(_)`,
 *  `launch(_)` — and must not be blamed on the document. A qualified name
 *  is library code when its class is in the completion scope. */
function isUserFrame(frameName: string, libraryClasses: ReadonlySet<string>): boolean {
  if (frameName.startsWith("(script)")) return true;
  const dot = frameName.indexOf(".");
  if (dot <= 0) return false;
  return !libraryClasses.has(frameName.slice(0, dot));
}

/**
 * Map one Run's error records onto editor diagnostics.
 *
 * `libraryClasses` names the classes whose frames are library code (pass the
 * completion scope's symbol names). A runtime error is attributed to the
 * innermost frame that ISN'T library code, falling back to the outermost
 * frame — never to line 1, which a location-less record would otherwise be
 * clamped to.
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
 * `flush()` releases a runtime error that never got a frame.
 */
export function createWrenErrorPrinter(): {
  push(record: WrenErrorRecord): string[];
  flush(): string[];
} {
  let pending: string | null = null;
  const at = (line: number, message: string) => `main:${line}: ${message}`;
  return {
    push(record: WrenErrorRecord): string[] {
      if (record.type === WREN_ERROR_RUNTIME) {
        const out = pending ? [pending] : [];
        pending = record.message;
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
