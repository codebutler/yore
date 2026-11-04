// The run-time host bridge's pure half — bun-tested, no DOM/VFS/VM at load.
// runtime.ts owns the VM, the window and the queue; this owns the decision
// that does not need them: turning one interpret's error records into what
// Output and the editor show.

import {
  WREN_ERROR_COMPILE,
  WREN_ERROR_RUNTIME,
  WREN_ERROR_STACK_TRACE,
  type WrenErrorRecord,
} from "../diagnostics.ts";
import { USER_MODULE } from "../source-lines.ts";
import { isLibraryImport } from "../module-names.ts";

export interface ErrorReport {
  readonly kind: "compile" | "runtime";
  readonly message: string;
  /** 1-based line in the form's text, or null when no user frame exists. */
  readonly line: number | null;
  /** A library the error is in (its path, F12): `line` is then a line of
   *  that library's module source. Absent: the program's own text. */
  readonly module?: string;
  /** The method that frame runs, as Wren names it ("button1_Click()",
   *  "add(_)"): what a failing block is called. Absent with no user frame. */
  readonly frame?: string;
}

/** The library an import could not load because it does not compile (the
 *  VM's "Could not compile module '<path>'." runtime error), or null. */
export function uncompiledLibrary(message: string): string | null {
  const m = /^Could not compile module '(.+)'\.$/.exec(message);
  return m && isLibraryImport(m[1]!) ? m[1]! : null;
}

/** One interpret's error records → reports. `dispatch` marks an interpret of
 *  the runtime's own one-line source (boot, `WrenchHost_.run_(…)`): its
 *  `(script)` frame is the runtime's line, not the user's, so it never takes
 *  the blame. A runtime error is blamed on its innermost user frame. */
export function errorReports(
  records: readonly WrenErrorRecord[],
  dispatch: boolean,
): ErrorReport[] {
  const out: ErrorReport[] = [];
  // Libraries that did not compile: the import's "Could not compile module"
  // runtime error is only the consequence, and their own errors say why.
  const broken = new Set<string>();
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]!;
    if (rec.type === WREN_ERROR_COMPILE) {
      if (rec.module === USER_MODULE)
        out.push({ kind: "compile", message: rec.message, line: rec.line > 0 ? rec.line : null });
      // A library that does not compile: its own file and line.
      else if (isLibraryImport(rec.module)) {
        broken.add(rec.module);
        out.push({
          kind: "compile",
          message: rec.message,
          line: rec.line > 0 ? rec.line : null,
          module: rec.module,
        });
      }
      continue;
    }
    if (rec.type !== WREN_ERROR_RUNTIME) continue;
    const uncompiled = uncompiledLibrary(rec.message);
    if (uncompiled && broken.has(uncompiled)) continue;
    let line: number | null = null;
    let module: string | undefined;
    let frameName: string | undefined;
    // The innermost frame of code someone wrote: the program's, or a
    // library's (a library is user code too; the stdlib is not).
    for (let j = i + 1; j < records.length && records[j]!.type === WREN_ERROR_STACK_TRACE; j++) {
      const frame = records[j]!;
      if (frame.line <= 0) continue;
      if (isLibraryImport(frame.module)) {
        line = frame.line;
        module = frame.module;
        frameName = frame.message;
        break;
      }
      if (frame.module !== USER_MODULE) continue;
      if (dispatch && frame.message === "(script)") continue;
      line = frame.line;
      frameName = frame.message;
      break;
    }
    out.push({
      kind: "runtime",
      message: rec.message,
      line,
      ...(module ? { module } : {}),
      ...(frameName ? { frame: frameName } : {}),
    });
  }
  return out;
}

/** What stopped a fiber, and what failed on the way: an interpret or block
 *  that ended with an error reports it LAST; the runtime reports before it
 *  are posts the page could not apply (recorded at once on a main-thread
 *  VM). The error sheet shows `ending`; `posts` are Output lines. When
 *  nothing stopped (`stopped` false), every runtime report is a post. */
export function fiberEnding(
  reports: readonly ErrorReport[],
  stopped = true,
): { readonly posts: readonly ErrorReport[]; readonly ending: ErrorReport | undefined } {
  const runtime = reports.filter((r) => r.kind === "runtime");
  if (!stopped) return { posts: runtime, ending: undefined };
  return { posts: runtime.slice(0, -1), ending: runtime.at(-1) };
}

/** Counts post failures by place and message, so a loop that fails the same
 *  post each time prints it once: "print" the first time, then a count at
 *  10, 100, 1000…, else "quiet". */
export function postFailureCounter(): (r: ErrorReport) => "print" | "quiet" | number {
  const counts = new Map<string, number>();
  return (r) => {
    const key = `${r.module ?? ""}:${r.line ?? ""}:${r.message}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (n === 1) return "print";
    return /^10+$/.test(String(n)) ? n : "quiet";
  };
}
