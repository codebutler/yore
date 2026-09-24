// Names a Wren unit declares below the class level — pure, bun-tested.
//
// One token pass over a unit finds every `var` (a local in a block, or a
// module variable at the top level), every loop variable, block parameter
// (`{|a, b| … }`) and method parameter, and each class's fields (`_x`,
// `__x`). Each carries where it is visible (offsets) and, when it was
// assigned where it was declared, the tokens of that value — the service
// infers the value's class from them (`_bill = Bill.new()` → Bill).

import { outline, tokenize, type Outline, type Token } from "../outline.ts";

export interface LocalName {
  readonly name: string;
  readonly kind: "local" | "param" | "module";
  /** The declaring token. */
  readonly at: Token;
  /** Visible from `from` to `to` (offsets). */
  readonly from: number;
  readonly to: number;
  /** Token index range [start, end) of its initial value, if any. */
  readonly init?: readonly [number, number];
}

export interface FieldName {
  readonly name: string;
  readonly isStatic: boolean;
  /** The first assignment, else the first use. */
  readonly at: Token;
  readonly init?: readonly [number, number];
}

export interface UnitScopes {
  readonly source: string;
  readonly tokens: readonly Token[];
  readonly outline: Outline;
  readonly locals: readonly LocalName[];
  /** Fields by class name. */
  readonly fields: ReadonlyMap<string, readonly FieldName[]>;
  /** Offset of each line's first character (index 0 = line 1). */
  readonly lineStarts: readonly number[];
}

const STOP = new Set(["{", "}"]);

/** Token index range of the expression starting at `from`: to the end of
 *  its line, or further while a bracket it opened is still open. */
function expressionEnd(tokens: readonly Token[], from: number): number {
  let depth = 0;
  const line = tokens[from]?.line ?? 0;
  let k = from;
  for (; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (depth === 0 && t.line !== line) break;
    if (t.kind === "punct") {
      if (t.text === "(" || t.text === "[" || t.text === "{") depth++;
      else if (t.text === ")" || t.text === "]" || t.text === "}") {
        if (depth === 0) break;
        depth--;
      }
    }
  }
  return k;
}

export function analyzeUnit(source: string): UnitScopes {
  const tokens = tokenize(source);
  const tree = outline(source);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) lineStarts.push(i + 1);

  // Matching close for every opening brace.
  const closeOf = new Map<number, number>();
  const stack: number[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "punct" || !STOP.has(t.text)) continue;
    if (t.text === "{") stack.push(k);
    else {
      const open = stack.pop();
      if (open !== undefined) closeOf.set(open, k);
    }
  }
  const endOf = (open: number) => {
    const close = closeOf.get(open);
    return close === undefined ? source.length : tokens[close]!.start;
  };

  const locals: LocalName[] = [];
  const open: number[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind === "punct" && t.text === "{") {
      open.push(k);
      // Block parameters: `{|a, b| … }`.
      if (tokens[k + 1]?.text === "|") {
        let p = k + 2;
        while (p < tokens.length && tokens[p]!.text !== "|") {
          const name = tokens[p]!;
          if (name.kind === "ident")
            locals.push({
              name: name.text,
              kind: "param",
              at: name,
              from: name.start,
              to: endOf(k),
            });
          p++;
        }
      }
      continue;
    }
    if (t.kind === "punct" && t.text === "}") {
      open.pop();
      continue;
    }
    if (t.kind !== "ident") continue;
    if (t.text === "var" && tokens[k + 1]?.kind === "ident") {
      const name = tokens[k + 1]!;
      const inner = open[open.length - 1];
      const init =
        tokens[k + 2]?.text === "=" ? ([k + 3, expressionEnd(tokens, k + 3)] as const) : undefined;
      locals.push({
        name: name.text,
        // A class body opens a brace too, but a `var` is never directly in
        // one; at depth 0 it is a module variable.
        kind: open.length === 0 ? "module" : "local",
        at: name,
        from: open.length === 0 ? 0 : name.start,
        to: inner === undefined ? source.length : endOf(inner),
        ...(init ? { init } : {}),
      });
      continue;
    }
    if (t.text === "for" && tokens[k + 1]?.text === "(" && tokens[k + 2]?.kind === "ident") {
      const name = tokens[k + 2]!;
      // The loop body: the block after the closing paren, else its line.
      let depth = 0;
      let p = k + 1;
      for (; p < tokens.length; p++) {
        const x = tokens[p]!.text;
        if (x === "(") depth++;
        else if (x === ")" && --depth === 0) break;
      }
      const body = tokens[p + 1];
      const to =
        body?.text === "{"
          ? endOf(p + 1)
          : body
            ? tokens[expressionEnd(tokens, p + 1) - 1]!.end
            : source.length;
      locals.push({ name: name.text, kind: "local", at: name, from: name.start, to });
    }
  }

  // Method parameters: visible in the member's body.
  for (const cls of tree.classes)
    for (const m of cls.members) {
      if (m.bodyStart === null) continue;
      for (const param of m.params) {
        const at = tokens.find(
          (x) => x.start >= m.start && x.start < m.bodyStart! && x.text === param,
        );
        if (at)
          locals.push({
            name: param,
            kind: "param",
            at,
            from: m.bodyStart,
            to: m.bodyEnd ?? m.end,
          });
      }
    }

  // Fields: `_x` and `__x` inside each class.
  const fields = new Map<string, FieldName[]>();
  for (const cls of tree.classes) {
    const found = new Map<string, FieldName>();
    const end = cls.close ?? source.length;
    for (let k = 0; k < tokens.length; k++) {
      const t = tokens[k]!;
      if (t.start < cls.open || t.start >= end) continue;
      if (t.kind !== "ident" || !t.text.startsWith("_")) continue;
      const assigned =
        tokens[k + 1]?.text === "=" && tokens[k + 2]?.text !== "=" && tokens[k - 1]?.text !== ".";
      const prior = found.get(t.text);
      if (prior?.init) continue;
      if (prior && !assigned) continue;
      found.set(t.text, {
        name: t.text,
        isStatic: t.text.startsWith("__"),
        at: t,
        ...(assigned ? { init: [k + 2, expressionEnd(tokens, k + 2)] as const } : {}),
      });
    }
    fields.set(cls.name, [...found.values()]);
  }

  return { source, tokens, outline: tree, locals, fields, lineStarts };
}

/** The offset of a 1-based line and column, clamped. */
export function offsetOf(scopes: UnitScopes, line: number, col: number): number {
  const start = scopes.lineStarts[Math.max(0, Math.min(line, scopes.lineStarts.length) - 1)] ?? 0;
  return Math.min(scopes.source.length, start + Math.max(0, col - 1));
}

/** The 1-based line and column of an offset. */
export function positionOf(scopes: UnitScopes, offset: number): { line: number; col: number } {
  let lo = 0;
  let hi = scopes.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (scopes.lineStarts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, col: offset - scopes.lineStarts[lo]! + 1 };
}
