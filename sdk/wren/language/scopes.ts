import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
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
  /** Every name in a type position, by its start: a use inside a type
   *  (`Contact` in `as List(of Contact)`, a bound) or the declaration of a
   *  type parameter (`T` in `(of T)`) or a record (`record Contact`). Such
   *  a name is a class, a record, a type parameter or a built-in type
   *  (`Any`, `Int`, …), never a variable (T5d). */
  readonly typeNames: ReadonlyMap<number, "use" | "declaration">;
}

/** The notation's words in a unit (see `UnitScopes.typeWords`): inside every
 *  type after `as`, every `(of` list, and every record declaration. */
export function typeWordTokens(tokens: readonly Token[], tree: Outline): Set<number> {
  const out = new Set<number>();
  const words = (from: number, to: number) => {
    for (let j = from; j < to; j++) {
      const t = checkedInvariant(tokens[j], "required tokens[j]");
      if (t.kind === "ident" && (t.text === "of" || t.text === "or")) out.add(t.start);
    }
  };
  for (let k = 0; k < tokens.length; k++) {
    const t = checkedInvariant(tokens[k], "required tokens[k]");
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

/** The names in type positions (see `UnitScopes.typeNames`). */
export function typeNameTokens(
  tokens: readonly Token[],
  tree: Outline,
): Map<number, "use" | "declaration"> {
  const out = new Map<number, "use" | "declaration">();
  for (let k = 0; k < tokens.length; k++) {
    if (
      checkedInvariant(tokens[k], "required tokens[k]").kind !== "ident" ||
      checkedInvariant(tokens[k], "required tokens[k]").text !== "as"
    )
      continue;
    // `import "m" for A as B` is a renaming, not a type.
    let first = k;
    while (
      first > 0 &&
      checkedInvariant(tokens[first - 1], "required tokens[first - 1]").line ===
        checkedInvariant(tokens[k], "required tokens[k]").line
    )
      first--;
    if (tokens[first]?.text === "import") continue;
    for (let j = k + 1, end = typeEnd(tokens, k + 1); j < end; j++) {
      const t = checkedInvariant(tokens[j], "required tokens[j]");
      // The notation's words (`as` inside `Fn(T) as U` too) are not names.
      if (t.kind === "ident" && t.text !== "of" && t.text !== "or" && t.text !== "as")
        out.set(t.start, "use");
    }
  }
  const declare = (params: readonly { readonly start: number }[]) => {
    for (const p of params) out.set(p.start, "declaration");
  };
  for (const c of tree.classes) {
    declare(c.typeParams);
    for (const m of c.members) declare(m.typeParams);
  }
  for (const r of tree.records) {
    out.set(r.nameStart, "declaration");
    declare(r.typeParams);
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
  if (
    tokens[k + 1]?.text !== "as" ||
    checkedInvariant(tokens[k + 1], "required tokens[k + 1]").line !==
      checkedInvariant(tokens[k], "required tokens[k]").line
  )
    return { next: k + 1 };
  const end = typeEnd(tokens, k + 2);
  if (end === k + 2) return { next: k + 2 };
  const start = checkedInvariant(tokens[k + 2], "required tokens[k + 2]").start;
  const stop = checkedInvariant(tokens[end - 1], "required tokens[end - 1]").end;
  return { annotation: { text: source.slice(start, stop), start, end: stop }, next: end };
}

interface LocalIndex {
  readonly locals: readonly LocalName[];
  /** Furthest visibility end among entries up to this index. */
  readonly ends: readonly number[];
}
const localIndexes = new WeakMap<UnitScopes, ReadonlyMap<string, LocalIndex>>();

/** The innermost visible local, retaining source-order ties. Index by scope
 * start so a name reused in many disjoint methods does not scan every method
 * on every identifier. The prefix end also bounds searches through closed scopes. */
export function visibleLocal(
  scopes: UnitScopes,
  name: string,
  offset: number,
): LocalName | undefined {
  let indexes = localIndexes.get(scopes);
  if (!indexes) {
    const grouped = new Map<string, { local: LocalName; order: number }[]>();
    scopes.locals.forEach((local, order) => {
      const entries = grouped.get(local.name);
      if (entries) entries.push({ local, order });
      else grouped.set(local.name, [{ local, order }]);
    });
    indexes = new Map(
      [...grouped].map(([key, entries]) => {
        entries.sort((a, b) => a.local.from - b.local.from || b.order - a.order);
        let end = -Infinity;
        const locals = entries.map(({ local }) => local);
        return [key, { locals, ends: locals.map((local) => (end = Math.max(end, local.to))) }];
      }),
    );
    localIndexes.set(scopes, indexes);
  }
  const index = indexes.get(name);
  if (!index) return undefined;
  let low = 0,
    high = index.locals.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (checkedInvariant(index.locals[middle], "required index.locals[middle]").from <= offset)
      low = middle + 1;
    else high = middle;
  }
  for (
    let at = low - 1;
    at >= 0 && checkedInvariant(index.ends[at], "required index.ends[at]") >= offset;
    at--
  ) {
    const local = checkedInvariant(index.locals[at], "required index.locals[at]");
    if (local.to >= offset && (local.kind === "module" || local.at.start <= offset)) return local;
  }
  return undefined;
}

/** The tokens of every attribute: `#` (or `#!`), its name, then `= value`
 *  or a parenthesized group of `key` / `key = value` entries. */
export function attributeTokens(tokens: readonly Token[]): Set<number> {
  const out = new Set<number>();
  for (let k = 0; k < tokens.length; k++) {
    if (
      checkedInvariant(tokens[k], "required tokens[k]").text !== "#" ||
      checkedInvariant(tokens[k], "required tokens[k]").kind !== "punct"
    )
      continue;
    let j = k;
    out.add(checkedInvariant(tokens[j++], "required tokens[j++]").start);
    if (tokens[j]?.text === "!")
      out.add(checkedInvariant(tokens[j++], "required tokens[j++]").start);
    if (tokens[j]?.kind !== "ident") continue;
    out.add(checkedInvariant(tokens[j++], "required tokens[j++]").start);
    if (tokens[j]?.text === "=") {
      out.add(checkedInvariant(tokens[j++], "required tokens[j++]").start);
      if (tokens[j]) out.add(checkedInvariant(tokens[j++], "required tokens[j++]").start);
    } else if (tokens[j]?.text === "(") {
      let depth = 0;
      for (; j < tokens.length; j++) {
        out.add(checkedInvariant(tokens[j], "required tokens[j]").start);
        if (checkedInvariant(tokens[j], "required tokens[j]").text === "(") depth++;
        else if (checkedInvariant(tokens[j], "required tokens[j]").text === ")" && --depth === 0)
          break;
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
    const t = checkedInvariant(tokens[k], "required tokens[k]");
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
  const tree = outline(source, tokens);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) lineStarts.push(i + 1);

  // Matching close for every opening brace.
  const closeOf = new Map<number, number>();
  const stack: number[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = checkedInvariant(tokens[k], "required tokens[k]");
    if (t.kind !== "punct" || !STOP.has(t.text)) continue;
    if (t.text === "{") stack.push(k);
    else {
      const open = stack.pop();
      if (open !== undefined) closeOf.set(open, k);
    }
  }
  const endOf = (open: number) => {
    const close = closeOf.get(open);
    return close === undefined
      ? source.length
      : checkedInvariant(tokens[close], "required tokens[close]").start;
  };

  const locals: LocalName[] = [];
  const open: number[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = checkedInvariant(tokens[k], "required tokens[k]");
    if (t.kind === "punct" && t.text === "{") {
      open.push(k);
      // Block parameters: `{|a, b| … }`, each perhaps `as` a type.
      if (tokens[k + 1]?.text === "|") {
        let p = k + 2;
        let index = 0;
        while (
          p < tokens.length &&
          checkedInvariant(tokens[p], "required tokens[p]").text !== "|"
        ) {
          const name = checkedInvariant(tokens[p], "required tokens[p]");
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
          while (
            p < tokens.length &&
            checkedInvariant(tokens[p], "required tokens[p]").text !== "," &&
            checkedInvariant(tokens[p], "required tokens[p]").text !== "|"
          )
            p++;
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
      const name = checkedInvariant(tokens[k + 1], "required tokens[k + 1]");
      const inner = itemAt(open, open.length - 1);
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
      const name = checkedInvariant(tokens[k + 2], "required tokens[k + 2]");
      // The loop body: the block after the closing paren, else its line.
      let depth = 0;
      let p = k + 1;
      for (; p < tokens.length; p++) {
        const x = checkedInvariant(tokens[p], "required tokens[p]").text;
        if (x === "(") depth++;
        else if (x === ")" && --depth === 0) break;
      }
      const body = itemAt(tokens, p + 1);
      const to =
        body?.text === "{"
          ? endOf(p + 1)
          : body
            ? checkedInvariant(
                tokens[expressionEnd(tokens, p + 1) - 1],
                "required tokens[expressionEnd(tokens, p + 1) - 1]",
              ).end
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
        const at = itemAt(tokens, tokenIndexFrom(tokens, param.start));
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
    // A field with a declaration line (`_items as List(of Item)`) is
    // declared THERE: that is its definition, whatever assigns it later.
    const declaredAt = new Set<string>();
    for (const f of cls.fields) {
      const at = itemAt(tokens, tokenIndexFrom(tokens, f.start));
      if (at?.start !== f.start || at.text !== f.name || found.has(f.name)) continue;
      declaredAt.add(f.name);
      found.set(f.name, {
        name: f.name,
        isStatic: f.isStatic,
        at,
        ...(f.type ? { annotation: f.type } : {}),
      });
    }
    const end = cls.close ?? source.length;
    // Only the class's own tokens: a pass over the whole unit per class
    // made a long module quadratic.
    for (let k = tokenIndexFrom(tokens, cls.open); k < tokens.length; k++) {
      const t = checkedInvariant(tokens[k], "required tokens[k]");
      if (t.start >= end) break;
      if (t.kind !== "ident" || !t.text.startsWith("_")) continue;
      const assigned =
        tokens[k + 1]?.text === "=" && tokens[k + 2]?.text !== "=" && tokens[k - 1]?.text !== ".";
      const prior = found.get(t.text);
      if (prior?.init) continue;
      if (prior && !assigned) continue;
      const init = assigned ? ([k + 2, expressionEnd(tokens, k + 2)] as const) : undefined;
      if (prior && declaredAt.has(t.text)) {
        // The first assignment of a declared field: its value, not its place.
        found.set(t.text, { ...prior, ...(init ? { init } : {}) });
        continue;
      }
      found.set(t.text, {
        name: t.text,
        isStatic: t.text.startsWith("__"),
        at: t,
        ...(init ? { init } : {}),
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
    typeNames: typeNameTokens(tokens, tree),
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
    if (checkedInvariant(scopes.lineStarts[mid], "required scopes.lineStarts[mid]") <= offset)
      lo = mid;
    else hi = mid - 1;
  }
  return {
    line: lo + 1,
    col: offset - checkedInvariant(scopes.lineStarts[lo], "required scopes.lineStarts[lo]") + 1,
  };
}

/** Whether the call closing at token `close` takes a block argument: a
 *  `{` right after the `)`, on the same line — on the next line it is a
 *  block statement of its own. */
export function trailingBlock(tokens: readonly Token[], close: number): boolean {
  const at = itemAt(tokens, close);
  const next = itemAt(tokens, close + 1);
  return at !== undefined && next?.text === "{" && next.line === at.line;
}

/** The index of the first token starting at or after `offset`
 *  (`tokens.length` when none does). */
export function tokenIndexFrom(tokens: readonly Token[], offset: number): number {
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (checkedInvariant(tokens[mid], "required tokens[mid]").start < offset) lo = mid + 1;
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
