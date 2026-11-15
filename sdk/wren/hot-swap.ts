import { defined as checkedInvariant } from "./invariants.ts";
import { itemAt } from "../std/array.ts";
// Edit and continue, the pure half: find and rename the class declaration a
// hot swap compiles, and turn the fork's wrenReplaceMethods result into a
// WrenHotSwapResult. createVM (index.ts) does the compiling and swapping.

import { USER_MODULE } from "./source-lines.ts";
import { REPLACE_FAILURES, type WrenHotSwapResult } from "./types.ts";

/** Wren's error record kinds (WrenErrorType). */
const COMPILE = 0;
const RUNTIME = 1;

export interface SwapErrorRecord {
  readonly type: number;
  readonly module: string;
  readonly line: number;
  readonly message: string;
}

/**
 * `source` with its first `class <from>` declaration renamed to `to`, or null
 * when it declares no such class. Comments and strings before the declaration
 * are skipped; the rest of the text, and every line number, is unchanged.
 */
export function renameClassDeclaration(source: string, from: string, to: string): string | null {
  let i = 0;
  let depth = 0; // block comments nest in Wren
  while (i < source.length) {
    if (depth > 0) {
      if (source.startsWith("*/", i)) {
        depth--;
        i += 2;
      } else if (source.startsWith("/*", i)) {
        depth++;
        i += 2;
      } else i++;
      continue;
    }
    if (source.startsWith("/*", i)) {
      depth = 1;
      i += 2;
      continue;
    }
    if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      if (end === -1) return null;
      i = end;
      continue;
    }
    if (source[i] === '"') {
      // Anything quoted before the declaration (an attribute's value).
      i++;
      while (i < source.length && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
      i++;
      continue;
    }
    const match = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(source.slice(i));
    const before = i === 0 ? "" : checkedInvariant(source[i - 1], "required source[i - 1]");
    if (match && !/[A-Za-z0-9_]/.test(before)) {
      if (match[1] !== from) return null;
      const at = i + match[0].length - from.length;
      return source.slice(0, at) + to + source.slice(at + from.length);
    }
    i++;
  }
  return null;
}

/** An interpret that failed to define the replacement class. */
export function swapCompileError(records: readonly SwapErrorRecord[]): WrenHotSwapResult {
  const compile = records.find((r) => r.type === COMPILE && r.module === USER_MODULE);
  if (compile) {
    return {
      status: "compile-error",
      line: compile.line > 0 ? compile.line : null,
      message: compile.message,
    };
  }
  const runtime = records.find((r) => r.type === RUNTIME);
  return {
    status: "compile-error",
    line: null,
    message: runtime?.message ?? "The class could not be defined.",
  };
}

/** The fork's result code (0 = success) as a WrenHotSwapResult. */
export function swapResult(code: number, detail: string): WrenHotSwapResult {
  if (code === 0) return { status: "ok" };
  const reason = itemAt(REPLACE_FAILURES, code - 1);
  if (!reason) throw new Error(`wren: unknown replace result ${String(code)}`);
  return { status: "restart-required", reason, detail: detail || null };
}
