import { defined as checkedInvariant } from "../invariants.ts";
// Edit and Continue, the pure half: decide what an edit made while the program
// runs can do to it. Only the form's class is live: its method bodies swap
// into the running program (WrenVM.hotSwap over the fork's
// wrenReplaceMethods). Anything else needs a restart. runtime.ts runs the plan
// it is handed: the IDE gives its runs `editAndContinue` (RunInfo), and a
// made app's run has none, so a packaged app's run time never carries this.

import { findClass, outline, tokenize } from "./code-model.ts";
import type { WrenHotSwapResult } from "../index.ts";

export type SwapPlan =
  /** The program already runs this text. */
  | { readonly kind: "unchanged" }
  /** Only a restart can take this edit; `reason` completes "This edit …". */
  | { readonly kind: "restart"; readonly reason: string }
  /** Swap the form's class. `source` is the class alone, padded with blank
   *  lines so it sits at its own lines of the form's text. */
  | { readonly kind: "swap"; readonly source: string };

/** Offset where 1-based `line` starts. */
function lineStart(source: string, line: number): number {
  let at = 0;
  for (let n = 1; n < line; n++) {
    const next = source.indexOf("\n", at);
    if (next === -1) return source.length;
    at = next + 1;
  }
  return at;
}

/** The form's class and everything around it, split at whole lines. */
function split(source: string, formName: string) {
  const cls = findClass(outline(source), formName);
  if (!cls) return null;
  const from = lineStart(source, cls.startLine);
  return {
    cls,
    classText: source.slice(from, cls.end),
    outside: source.slice(0, from) + source.slice(cls.end),
  };
}

/** Same code, ignoring comments and whitespace. */
function sameTokens(a: string, b: string): boolean {
  const x = tokenize(a);
  const y = tokenize(b);
  return (
    x.length === y.length &&
    x.every((t, i) => t.text === checkedInvariant(y[i], "required y[i]").text)
  );
}

/** What the running program can do with `code`, given it runs `live`. */
export function planSwap(live: string, code: string, formName: string): SwapPlan {
  if (code === live) return { kind: "unchanged" };
  const next = split(code, formName);
  if (!next) return { kind: "restart", reason: `removes or renames class ${formName}` };
  const source = "\n".repeat(next.cls.startLine - 1) + next.classText;
  // A class body that never closed swallows the code after it; compiling it
  // reports the real error instead of calling that "code outside".
  if (next.cls.close === null) return { kind: "swap", source };
  const prev = split(live, formName);
  if (!prev || !sameTokens(prev.outside, next.outside))
    return { kind: "restart", reason: `changes code outside class ${formName}` };
  return { kind: "swap", source };
}

/** A refused swap, as the rest of "This edit …". */
export function restartReason(
  result: Extract<WrenHotSwapResult, { status: "restart-required" }>,
  formName: string,
): string {
  const what = result.detail ? ` ${result.detail}` : "";
  switch (result.reason) {
    case "fields-changed":
      return `adds, removes or reorders a field of ${formName}${what ? ` (${what.trim()})` : ""}`;
    case "method-removed":
      return `removes${what} or changes its parameters`;
    case "superclass-changed":
      return `changes what ${formName} inherits from`;
    default:
      return `changes class ${formName} in a way the running program can't take`;
  }
}

/** Edit and Continue as a run takes it (RunInfo.editAndContinue). */
export const editAndContinue = { planSwap, restartReason } as const;
export type EditAndContinue = typeof editAndContinue;
