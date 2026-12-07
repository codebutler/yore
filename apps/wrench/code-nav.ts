// Wrench's Code-tab helpers — pure, bun-tested: the navigation history stack
// (Last Position) and the navigation debug trace. What the Code tab folds and
// how the Outline spells a member are the shared Wren outline's
// (sdk/wren/outline.ts — Scribe and Slide show the same); what a name IS —
// hover, completion, Go to Definition — is the Wren language service's
// (sdk/wren/language/, with Wrench's provider in language-provider.ts).

import { readLocalStorage } from "../../sdk/system/prefs/storage.ts";

export { foldRegions, memberHead } from "../../sdk/wren/outline.ts";

/** One place in a Code or Declaration tab, for Last Position navigation. */
export interface CodePosition {
  readonly kind: "code" | "decl";
  readonly unit: string;
  readonly line: number;
  readonly col: number;
}

/** A jump's destination, used to skip recording no-op jumps to the same line. */
export interface CodeTarget {
  readonly kind: "code" | "decl";
  readonly unit: string;
  readonly line?: number;
}

export interface NavHistory {
  /** Remember `from` before jumping to `to`; false when `to` is the same line. */
  record(from: CodePosition, to?: CodeTarget): boolean;
  /** Pop the most recent valid position that differs from `current`, or null. */
  pop(opts?: {
    readonly current?: CodePosition | null;
    readonly isValid?: (pos: CodePosition) => boolean;
  }): CodePosition | null;
  /** Drop entries whose target no longer exists; true when any were dropped. */
  prune(isValid: (pos: CodePosition) => boolean): boolean;
  clear(): void;
  canGoBack(): boolean;
  entries(): readonly CodePosition[];
}

function sameLine(a: CodePosition, b: CodeTarget): boolean {
  return a.kind === b.kind && a.unit === b.unit && (b.line === undefined || a.line === b.line);
}

/** Bounded LIFO stack of previous code positions (VB6's View ▸ Last Position). */
export function createNavHistory(limit = 50): NavHistory {
  const stack: CodePosition[] = [];
  const cap = Math.max(1, limit);
  return {
    record(from, to) {
      if (to && sameLine(from, to)) return false;
      const top = stack[stack.length - 1];
      if (top && top.kind === from.kind && top.unit === from.unit && top.line === from.line) {
        stack[stack.length - 1] = { ...from };
        return true;
      }
      stack.push({ ...from });
      if (stack.length > cap) stack.splice(0, stack.length - cap);
      return true;
    },
    pop(opts) {
      const current = opts?.current ?? null;
      const isValid = opts?.isValid;
      while (stack.length > 0) {
        const next = stack.pop();
        if (!next) break;
        if (isValid && !isValid(next)) continue;
        if (current && sameLine(next, current)) continue;
        return next;
      }
      return null;
    },
    prune(isValid) {
      const before = stack.length;
      for (let i = stack.length - 1; i >= 0; i--) {
        const entry = stack[i];
        if (entry && !isValid(entry)) stack.splice(i, 1);
      }
      return stack.length !== before;
    },
    clear() {
      stack.length = 0;
    },
    canGoBack() {
      return stack.length > 0;
    },
    entries() {
      return [...stack];
    },
  };
}

/** `localStorage["yore.wrench.navDebug"]="1"` traces Wrench's side of code
 *  navigation — what each hover and Go to Definition asked the language
 *  service and where it landed — as `[wrench-nav]` lines. The service's own
 *  resolution traces under `yore.wren.langDebug` (`[wren-lang]`). */
export function navDebug(...args: unknown[]): void {
  if (readLocalStorage("yore.wrench.navDebug") === "1") console.debug("[wrench-nav]", ...args);
}
