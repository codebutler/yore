// Names a Wren unit declares below the class level — pure, bun-tested.
//
// One token pass over a unit finds every `var` (a local in a block, or a
// module variable at the top level), every loop variable, block parameter
// (`{|a, b| … }`) and method parameter, and each class's fields (`_x`,
// `__x`). Each carries where it is visible (offsets) and, when it was
// assigned where it was declared, the tokens of that value — the service
// infers the value's class from them (`_bill = Bill.new()` → Bill).
//
// A name may carry a type annotation (`var total as Num = 0`,
// `{|c as Contact| … }`); its text is kept as written and not interpreted
// here. The words of the notation (`of`, `or`, `record`) are listed so the
// index never takes them for names.

import { outline, tokenize, typeEnd, type Outline, type Token, type TypeSpan } from "../outline.ts";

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
  /** A loop variable: the token range of what `for (x in …)` walks. */
  readonly iterates?: readonly [number, number];
  /** A block parameter: the token index of the block's `{` and the
   *  parameter's position in `|a, b|`. */
  readonly block?: { readonly open: number; readonly index: number };
  /** Its type annotation as written: `var total as Num`. */
  readonly annotation?: TypeSpan;
}

export interface FieldName {
  readonly name: string;
  readonly isStatic: boolean;
  /** The first assignment, else the first use. */
  readonly at: Token;
  readonly init?: readonly [number, number];
  /** The type its declaration in the class body gives it:
   *  `_items as List(of Item)`. */
  readonly annotation?: TypeSpan;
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
  /** Start offsets of every token inside an attribute (`#key`,
   *  `#!doc(summary = "…")`): not code, so never a name's use. */
  readonly attributes: ReadonlySet<number>;
  /** Start offsets of the type notation's own words and of what a record
   *  declares: `of` and `or` in a type, `record` and a record's field names.
   *  Never a name's use. */
  readonly typeWords: ReadonlySet<number>;
}

/** The notation's words in a unit (see `UnitScopes.typeWords`): inside every
 *  type after `as`, every `(of` list, and every record declaration. */
export function typeWordTokens(tokens: readonly Token[], tree: Outline): Set<number> {
  const out = new Set<number>();
  const words = (from: number, to: number) => {
    for (let j = from; j < to; j++) {
      const t = tokens[j]!;
      if (t.kind === "ident" && (t.text === "of" || t.text === "or")) out.add(t.start);
    }
  };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "ident") continue;
    if (t.text === "as") words(k + 1, typeEnd(tokens, k + 1));
    else if (t.text === "of" && tokens[k - 1]?.text === "(" && tokens[k + 1]?.kind === "ident")
      out.add(t.start);
  }
  for (const r of tree.records) {
    out.add(r.start);
    for (const f of r.fields) out.add(f.start);
  }
  return out;
}

/** The annotation after token `k` when token `k + 1` is `as`, and the index
 *  after it (else `k + 1`). */
function annotationAfter(
  source: string,
  tokens: readonly Token[],
  k: number,
): { annotation?: TypeSpan; next: number } {
  if (tokens[k + 1]?.text !== "as" || tokens[k + 1]!.line !== tokens[k]!.line)
    return { next: k + 1 };
  const end = typeEnd(tokens, k + 2);
  if (end === k + 2) return { next: k + 2 };
  const start = tokens[k + 2]!.start;
  const stop = tokens[end - 1]!.end;
  return { annotation: { text: source.slice(start, stop), start, end: stop }, next: end };
}

/** The tokens of every attribute: `#` (or `#!`), its name, then `= value`
 *  or a parenthesized group of `key` / `key = value` entries. */
export function attributeTokens(tokens: readonly Token[]): Set<number> {
  const out = new Set<number>();
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k]!.text !== "#" || tokens[k]!.kind !== "punct") continue;
    let j = k;
    out.add(tokens[j++]!.start);
    if (tokens[j]?.text === "!") out.add(tokens[j++]!.start);
    if (tokens[j]?.kind !== "ident") continue;
    out.add(tokens[j++]!.start);
    if (tokens[j]?.text === "=") {
      out.add(tokens[j++]!.start);
      if (tokens[j]) out.add(tokens[j++]!.start);
    } else if (tokens[j]?.text === "(") {
      let depth = 0;
      for (; j < tokens.length; j++) {
        out.add(tokens[j]!.start);
        if (tokens[j]!.text === "(") depth++;
        else if (tokens[j]!.text === ")" && --depth === 0) break;
      }
      j++;
    }
    k = j - 1;
  }
  return out;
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
      // Block parameters: `{|a, b| … }`, each perhaps `as` a type.
      if (tokens[k + 1]?.text === "|") {
        let p = k + 2;
        let index = 0;
        while (p < tokens.length && tokens[p]!.text !== "|") {
          const name = tokens[p]!;
          if (name.kind !== "ident") {
            p++;
            continue;
          }
          const typed = annotationAfter(source, tokens, p);
          locals.push({
            name: name.text,
            kind: "param",
            at: name,
            from: name.start,
            to: endOf(k),
            block: { open: k, index: index++ },
            ...(typed.annotation ? { annotation: typed.annotation } : {}),
          });
          p = typed.next;
          while (p < tokens.length && tokens[p]!.text !== "," && tokens[p]!.text !== "|") p++;
          if (tokens[p]?.text === ",") p++;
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
      const typed = annotationAfter(source, tokens, k + 1);
      const eq = typed.next;
      const init =
        tokens[eq]?.text === "=" ? ([eq + 1, expressionEnd(tokens, eq + 1)] as const) : undefined;
      locals.push({
        name: name.text,
        // A class body opens a brace too, but a `var` is never directly in
        // one; at depth 0 it is a module variable.
        kind: open.length === 0 ? "module" : "local",
        at: name,
        from: open.length === 0 ? 0 : name.start,
        to: inner === undefined ? source.length : endOf(inner),
        ...(init ? { init } : {}),
        ...(typed.annotation ? { annotation: typed.annotation } : {}),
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
      const typed = annotationAfter(source, tokens, k + 2);
      const inAt = typed.next;
      const iterates =
        tokens[inAt]?.text === "in" && p > inAt + 1 ? ([inAt + 1, p] as const) : null;
      locals.push({
        name: name.text,
        kind: "local",
        at: name,
        from: name.start,
        to,
        ...(iterates ? { iterates } : {}),
        ...(typed.annotation ? { annotation: typed.annotation } : {}),
      });
    }
  }

  // Method parameters: visible in the member's body.
  for (const cls of tree.classes)
    for (const m of cls.members) {
      if (m.bodyStart === null) continue;
      for (const param of m.parameters) {
        const at = tokens[tokenIndexFrom(tokens, param.start)];
        if (at?.start === param.start)
          locals.push({
            name: param.name,
            kind: "param",
            at,
            from: m.bodyStart,
            to: m.bodyEnd ?? m.end,
            ...(param.type ? { annotation: param.type } : {}),
          });
      }
    }

  // Fields: `_x` and `__x` inside each class.
  const fields = new Map<string, FieldName[]>();
  for (const cls of tree.classes) {
    const found = new Map<string, FieldName>();
    const declared = new Map(cls.fields.map((f) => [f.name, f.type] as const));
    const end = cls.close ?? source.length;
    // Only the class's own tokens: a pass over the whole unit per class
    // made a long module quadratic.
    for (let k = tokenIndexFrom(tokens, cls.open); k < tokens.length; k++) {
      const t = tokens[k]!;
      if (t.start >= end) break;
      if (t.kind !== "ident" || !t.text.startsWith("_")) continue;
      const assigned =
        tokens[k + 1]?.text === "=" && tokens[k + 2]?.text !== "=" && tokens[k - 1]?.text !== ".";
      const prior = found.get(t.text);
      if (prior?.init) continue;
      if (prior && !assigned) continue;
      const annotation = declared.get(t.text);
      found.set(t.text, {
        name: t.text,
        isStatic: t.text.startsWith("__"),
        at: t,
        ...(assigned ? { init: [k + 2, expressionEnd(tokens, k + 2)] as const } : {}),
        ...(annotation ? { annotation } : {}),
      });
    }
    fields.set(cls.name, [...found.values()]);
  }

  return {
    source,
    tokens,
    outline: tree,
    locals,
    fields,
    lineStarts,
    attributes: attributeTokens(tokens),
    typeWords: typeWordTokens(tokens, tree),
  };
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

/** Whether the call closing at token `close` takes a block argument: a
 *  `{` right after the `)`, on the same line — on the next line it is a
 *  block statement of its own. */
export function trailingBlock(tokens: readonly Token[], close: number): boolean {
  const at = tokens[close];
  const next = tokens[close + 1];
  return at !== undefined && next?.text === "{" && next.line === at.line;
}

/** The index of the first token starting at or after `offset`
 *  (`tokens.length` when none does). */
export function tokenIndexFrom(tokens: readonly Token[], offset: number): number {
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid]!.start < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The token range of a member's body: [first, end). */
export function bodyTokens(
  scopes: UnitScopes,
  m: { readonly bodyStart: number | null; readonly bodyEnd: number | null; readonly end: number },
): readonly [number, number] | null {
  if (m.bodyStart === null) return null;
  const tokens = scopes.tokens;
  const first = tokenIndexFrom(tokens, m.bodyStart);
  if (first >= tokens.length) return null;
  return [first, tokenIndexFrom(tokens, m.bodyEnd ?? m.end)];
}

/** The expression a member's body gives back: its last `return` directly in
 *  the body, else the whole body when it holds no statement keyword
 *  (`people { _people }`, `make() { Book.new() }`). Null when neither. */
export function returnedExpression(
  scopes: UnitScopes,
  m: { readonly bodyStart: number | null; readonly bodyEnd: number | null; readonly end: number },
): readonly [number, number] | null {
  const body = bodyTokens(scopes, m);
  if (!body) return null;
  const [first, end] = body;
  const tokens = scopes.tokens;
  let depth = 0;
  let from = -1;
  let statement = false;
  for (let k = first; k < end; k++) {
    const x = tokens[k]!.text;
    if (x === "{") depth++;
    else if (x === "}") depth--;
    else if (x === "return" && depth === 0) from = k + 1;
    else if (x === "if" || x === "for" || x === "while" || x === "var" || x === "return")
      statement = true;
  }
  if (from < 0) {
    if (statement) return null;
    from = first;
  }
  return from < end ? [from, expressionEnd(tokens, from)] : null;
}

/** The class a METHOD's result is an instance of, read from its shape alone:
 *  it gives back `ClassName.new(…)`, or a variable of the method declared as
 *  one (`var bill = Bill.new()` … `return bill`). Methods are otherwise not
 *  guessed — their results depend on their arguments. */
export function constructedReturn(
  scopes: UnitScopes,
  m: {
    readonly bodyStart: number | null;
    readonly bodyEnd: number | null;
    readonly start: number;
    readonly end: number;
  },
): string | null {
  const range = returnedExpression(scopes, m);
  if (!range) return null;
  const tokens = scopes.tokens;
  const newCall = (k: number, to: number) => {
    const cls = tokens[k];
    if (cls?.kind !== "ident" || !/^[A-Z]/.test(cls.text)) return null;
    if (tokens[k + 1]?.text !== "." || tokens[k + 2]?.text !== "new") return null;
    // Nothing may follow the call: `Foo.new().bar` is something else.
    let depth = 0;
    let j = k + 3;
    if (tokens[j]?.text === "(") {
      for (; j < to; j++) {
        if (tokens[j]!.text === "(") depth++;
        else if (tokens[j]!.text === ")" && --depth === 0) {
          j++;
          break;
        }
      }
    }
    if (tokens[j]?.text === "{") return null;
    return j >= to ? cls.text : null;
  };
  const [from, to] = range;
  const direct = newCall(from, to);
  if (direct) return direct;
  const name = tokens[from];
  if (to !== from + 1 || name?.kind !== "ident") return null;
  const local = scopes.locals.find(
    (l) =>
      l.name === name.text &&
      l.init &&
      l.at.start >= m.start &&
      l.at.start < m.end &&
      l.kind === "local",
  );
  return local?.init ? newCall(local.init[0], local.init[1]) : null;
}
