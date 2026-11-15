import { defined as checkedInvariant } from "./invariants.ts";
import { itemAt } from "../std/array.ts";
// Wren error presentation and live-diagnostic ownership, shared by the apps
// that edit and run Wren (Scribe, Wrench). Leaf module: no wasm, no DOM.

import { USER_MODULE } from "./source-lines.ts";
import type { CodeEditorDiagnostic } from "../gui/toolkit.ts";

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
  /** A post the page could not apply (VMHost.post), not the error that
   *  stopped a fiber: reported with the frames the post was made in. */
  readonly post?: boolean;
  /** Native callback context captured before an error unwinds. */
  readonly context?: number;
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
    const rec = checkedInvariant(records[i], "required records[i]");
    if (rec.type === WREN_ERROR_COMPILE) {
      if (rec.line > 0) out.push({ line: rec.line, message: rec.message, severity: "error" });
      continue;
    }
    if (rec.type !== WREN_ERROR_RUNTIME) continue;

    for (
      let j = i + 1;
      j < records.length &&
      checkedInvariant(records[j], "required records[j]").type === WREN_ERROR_STACK_TRACE;
      j++
    ) {
      if (!isUserFrame(checkedInvariant(records[j], "required records[j]"))) continue;
      out.push({
        line: checkedInvariant(records[j], "required records[j]").line,
        message: rec.message,
        severity: "error",
      });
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
 * Where on its line a compile error points, from Wren's message (its
 * errorFn gives no column): `Error at 'tok': …` marks `tok` — the first
 * whole-token match on the line — and anything else (`at end of file`,
 * `at newline`, a lexer error) the line itself. 1-based, end exclusive.
 */
export function compileErrorSpan(
  source: string,
  line: number,
  message: string,
): { col: number; endCol: number } | null {
  const quoted = /^Error at '([^']*)'/.exec(message)?.[1];
  if (!quoted) return null;
  const text = itemAt(source.split("\n"), line - 1);
  if (text === undefined) return null;
  const word = /^\w+$/.test(quoted);
  for (let at = text.indexOf(quoted); at >= 0; at = text.indexOf(quoted, at + 1)) {
    if (word && (/\w/.test(text[at - 1] ?? "") || /\w/.test(text[at + quoted.length] ?? "")))
      continue;
    return { col: at + 1, endCol: at + 1 + quoted.length };
  }
  return null;
}

/**
 * Diagnostic ownership: edits invalidate every older result and clear marks.
 * Run cancels checks and owns marks until the next edit. A run of an older
 * revision may still print its output, but cannot mark the edited document.
 * Checks resume on edits, even while an older run is suspended.
 */
export function createLiveDiagnostics(opts: {
  checker: {
    checkWren(source: string): Promise<{ line: number; message: string }[]>;
    cancel(): void;
    dispose(): void;
  };
  publish(diagnostics: readonly CodeEditorDiagnostic[]): void;
  onFailure(error: unknown): void;
  /** The embedder's own checks of the same text (warnings, say), run on
   *  every edit without waiting for the compiler and shown beside its errors. */
  lint?(source: string): readonly CodeEditorDiagnostic[];
  delay?: number;
}) {
  let revision = 0;
  let disposed = false;
  let checking = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lints: readonly CodeEditorDiagnostic[] = [];
  function invalidate() {
    revision++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (checking) opts.checker.cancel();
    checking = false;
    opts.publish(lints);
  }
  return {
    edit(source: string) {
      if (disposed) return;
      lints = opts.lint?.(source) ?? [];
      invalidate();
      const current = revision;
      timer = setTimeout(() => {
        timer = null;
        checking = true;
        void opts.checker.checkWren(source).then(
          (diagnostics) => {
            if (disposed || current !== revision) return;
            checking = false;
            opts.publish([
              ...diagnostics.map((d) => ({
                ...d,
                ...compileErrorSpan(source, d.line, d.message),
                severity: "error" as const,
              })),
              ...lints,
            ]);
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
    /** The current edit revision: a token for marks that belong to the text
     *  as it is now (a live program running exactly this text). */
    revision(): number {
      return revision;
    },
    dispose() {
      disposed = true;
      revision++;
      if (timer !== null) clearTimeout(timer);
      opts.checker.dispose();
    },
  };
}
