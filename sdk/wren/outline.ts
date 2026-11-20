import { defined } from "./invariants.ts";
import { itemAt } from "../std/array.ts";
// The Wren outline — pure, bun-tested, no DOM/VFS at load. Every editor that
// shows Wren (Wrench's Code tabs, Scribe, Slide's scripts) reads a text's
// structure from here: a small Wren TOKENIZER (not a regex — strings with
// `%( )` interpolation, raw `"""` strings, line comments and NESTED block
// comments all hide braces) and a brace walk over its tokens that finds each
// class and its members. It never throws: half-typed code yields a
// best-effort outline (an unclosed body runs to the end of its class or file).
// On top of it: what a CodeEditor folds and rules off, how a member reads as
// written, and the rows of a code Outline tree. Wrench's code model
// (sdk/wren/runtime/code-model.ts) and the Wren language service
// (sdk/wren/language/) read their source through it too.
//
// Line numbers are 1-BASED throughout (Wren's error lines, CodeEditor's
// diagnostics, folds and selections).

import type { CodeEditorFoldRange, TreeNode } from "../gui/toolkit.ts";

// ── Tokens ────────────────────────────────────────────────────────────────

/** `comment` and `newline` come only from `tokenize(source, { trivia: true })`
 *  (the formatter's view: a line comment runs to its line's end, a block
 *  comment — nested — to its close; one `newline` per line break outside
 *  strings and comments). */
export type TokenKind = "ident" | "number" | "string" | "punct" | "comment" | "newline";

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  /** Offset of the first character. */
  readonly start: number;
  /** Offset one past the last character. */
  readonly end: number;
  /** 1-based line of `start`. */
  readonly line: number;
}

const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_]/;
const DIGIT = /[0-9]/;
// Only multi-character operators need lookahead. Single punctuation (and
// unknown characters in incomplete source) already falls back to the current
// character. Longest first within each prefix keeps `...` ahead of `..`.
const PUNCTS: Readonly<Record<string, readonly string[]>> = {
  ".": ["...", ".."],
  "=": ["=="],
  "!": ["!="],
  "<": ["<=", "<<"],
  ">": [">=", ">>"],
  "&": ["&&"],
  "|": ["||"],
};

/** Tokenize Wren source. Comments and whitespace are dropped; everything else
 *  becomes a token with its 1-based line. `trivia` keeps comments and line
 *  breaks as tokens too (spaces and tabs are still dropped). Never throws. */
export function tokenize(source: string, opts: { trivia?: boolean } = {}): Token[] {
  const trivia = opts.trivia === true;
  const out: Token[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  // Line of an offset we have walked past; kept in step with `i`.
  const advance = (to: number) => {
    for (let k = i; k < to && k < n; k++) if (source.charCodeAt(k) === 10) line++;
    i = to;
  };

  /** End offset of a `"` string opening at `at` (after its closing quote).
   *  Interpolated `%( … )` expressions may hold strings and parens of their
   *  own. An unterminated string ends at its line's end — the half-typed case —
   *  so one stray quote cannot swallow the rest of the file. */
  const stringEnd = (at: number): number => {
    let k = at + 1;
    while (k < n) {
      const ch = source[k];
      if (ch === "\\") {
        k += 2;
        continue;
      }
      if (ch === '"') return k + 1;
      if (ch === "%" && source[k + 1] === "(") {
        k = interpolationEnd(k + 2);
        continue;
      }
      k++;
    }
    const eol = source.indexOf("\n", at);
    return eol < 0 ? n : eol;
  };
  const interpolationEnd = (at: number): number => {
    let depth = 1;
    let k = at;
    while (k < n && depth > 0) {
      const ch = source[k];
      if (ch === '"') {
        k = stringEnd(k);
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      k++;
    }
    return k;
  };

  while (i < n) {
    const ch = defined(source[i], "required source[i]");
    if (ch === "\n" || ch === " " || ch === "\t" || ch === "\r") {
      if (trivia && ch === "\n")
        out.push({ kind: "newline", text: "\n", start: i, end: i + 1, line });
      advance(i + 1);
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const eol = source.indexOf("\n", i);
      const end = eol < 0 ? n : eol;
      if (trivia) {
        // A `\r` before the break belongs to the line ending, not the text.
        const textEnd = source[end - 1] === "\r" ? end - 1 : end;
        out.push({ kind: "comment", text: source.slice(i, textEnd), start: i, end: textEnd, line });
      }
      advance(end);
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      // Wren block comments nest.
      let depth = 1;
      let k = i + 2;
      while (k < n && depth > 0) {
        if (source[k] === "/" && source[k + 1] === "*") {
          depth++;
          k += 2;
        } else if (source[k] === "*" && source[k + 1] === "/") {
          depth--;
          k += 2;
        } else k++;
      }
      if (trivia) out.push({ kind: "comment", text: source.slice(i, k), start: i, end: k, line });
      advance(k);
      continue;
    }
    const startLine = line;
    if (ch === '"') {
      let end: number;
      if (source.startsWith('"""', i)) {
        const close = source.indexOf('"""', i + 3);
        end = close < 0 ? n : close + 3;
      } else end = stringEnd(i);
      out.push({ kind: "string", text: source.slice(i, end), start: i, end, line: startLine });
      advance(end);
      continue;
    }
    if (IDENT_START.test(ch)) {
      let k = i + 1;
      while (k < n && IDENT_PART.test(defined(source[k], "required source[k]"))) k++;
      out.push({ kind: "ident", text: source.slice(i, k), start: i, end: k, line: startLine });
      advance(k);
      continue;
    }
    if (DIGIT.test(ch)) {
      let k = i + 1;
      const hex = ch === "0" && (source[i + 1] === "x" || source[i + 1] === "X");
      while (k < n && /[0-9A-Za-z_.]/.test(defined(source[k], "required source[k]"))) {
        // `1..2` is a range, not a malformed number.
        if (source[k] === "." && !DIGIT.test(source[k + 1] ?? "")) break;
        // An exponent's sign is the number's: `314.159e-02`.
        if (
          !hex &&
          (source[k] === "e" || source[k] === "E") &&
          (source[k + 1] === "-" || source[k + 1] === "+") &&
          DIGIT.test(source[k + 2] ?? "")
        )
          k++;
        k++;
      }
      out.push({ kind: "number", text: source.slice(i, k), start: i, end: k, line: startLine });
      advance(k);
      continue;
    }
    const punct = PUNCTS[ch]?.find((p) => source.startsWith(p, i)) ?? ch;
    out.push({
      kind: "punct",
      text: punct,
      start: i,
      end: i + punct.length,
      line: startLine,
    });
    advance(i + punct.length);
  }
  return out;
}

// ── Types ─────────────────────────────────────────────────────────────────
//
// Wren type annotations (docs/superpowers/plans/2026-09-29-wren-type-hints.md
// § 2.3), parsed and erased by the codebutler/wren compiler:
//
//     annotation = "as" type
//     type       = primary { "or" primary }
//     primary    = NAME [ "(" "of" type { "," type } ")" ]
//                | "Fn" "(" [ type { "," type } ] ")" [ "as" type ]
//                | STRING | "(" type ")"
//
// The outline reads where each one is and keeps its text; it does not
// interpret it. A type is written on one line.

/** A type as written: its text and offsets. */
export interface TypeSpan {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** The index after the type that starts at token `k`, or `k` when no type
 *  starts there. Best effort on half-typed input; never throws. */
export function typeEnd(tokens: readonly Token[], k: number): number {
  const line = tokens[k]?.line;
  const at = (j: number): Token | undefined =>
    tokens[j] && tokens[j].line === line ? tokens[j] : undefined;
  const isPunct = (j: number, text: string) =>
    at(j)?.kind === "punct" && defined(at(j), "at(j) must exist").text === text;
  // A comma-separated list of types up to and past its `)`.
  const list = (j: number): number => {
    if (isPunct(j, ")")) return j + 1;
    let e = j;
    for (;;) {
      const next = union(e);
      if (next === e) return e;
      e = next;
      if (!isPunct(e, ",")) break;
      e++;
    }
    return isPunct(e, ")") ? e + 1 : e;
  };
  const primary = (j: number): number => {
    const t = at(j);
    if (!t) return j;
    if (isPunct(j, "(")) {
      const e = union(j + 1);
      return isPunct(e, ")") ? e + 1 : e;
    }
    if (t.kind === "string" || t.kind === "number") return j + 1;
    if (t.kind !== "ident" || t.text === "as" || t.text === "or") return j;
    if (!isPunct(j + 1, "(")) return j + 1;
    if (t.text === "Fn") {
      const e = list(j + 2);
      return at(e)?.text === "as" ? union(e + 1) : e;
    }
    return at(j + 2)?.text === "of" ? list(j + 3) : j + 1;
  };
  const union = (j: number): number => {
    let e = primary(j);
    while (e > j && at(e)?.kind === "ident" && defined(at(e), "at(e) must exist").text === "or") {
      const next = primary(e + 1);
      if (next === e + 1) break;
      e = next;
    }
    return e;
  };
  return union(k);
}

/** The type starting at token `k` as a span, and the index after it. */
function readType(
  source: string,
  tokens: readonly Token[],
  k: number,
): { type: TypeSpan | null; next: number } {
  const end = typeEnd(tokens, k);
  if (end === k) return { type: null, next: k };
  const start = defined(tokens[k], "required tokens[k]").start;
  const stop = defined(tokens[end - 1], "required tokens[end - 1]").end;
  return { type: { text: source.slice(start, stop), start, end: stop }, next: end };
}

/** A declared parameter: its name, where the name is, and its type. */
export interface OutlineParam {
  readonly name: string;
  readonly start: number;
  readonly type: TypeSpan | null;
}

/** A type parameter, `T` or `V as Widget` in `(of T, V as Widget)`. */
export interface OutlineTypeParam {
  readonly name: string;
  readonly start: number;
  readonly bound: TypeSpan | null;
}

/** A field declared in a class body: `_items as List(of Item)`. */
export interface OutlineField {
  readonly name: string;
  readonly isStatic: boolean;
  readonly type: TypeSpan | null;
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

/** A record, `record Contact { name as String, phone as String or Null }`:
 *  a description of a Map with known string keys. It compiles to nothing. */
export interface OutlineRecord {
  readonly name: string;
  readonly nameStart: number;
  readonly typeParams: readonly OutlineTypeParam[];
  readonly fields: readonly OutlineParam[];
  readonly startLine: number;
  readonly endLine: number;
  readonly start: number;
  readonly end: number;
}

/** Parameters between tokens `from` and `to` (exclusive): a name each,
 *  optionally `as` a type, separated by commas. */
function paramsBetween(
  source: string,
  tokens: readonly Token[],
  from: number,
  to: number,
): OutlineParam[] {
  const out: OutlineParam[] = [];
  let k = from;
  while (k < to) {
    const name = defined(tokens[k], "required tokens[k]");
    if (name.kind !== "ident") {
      k++;
      continue;
    }
    let type: TypeSpan | null = null;
    let next = k + 1;
    if (tokens[next]?.text === "as" && next < to) {
      const read = readType(source, tokens, next + 1);
      type = read.type;
      next = Math.min(Math.max(read.next, next + 1), to);
    }
    out.push({ name: name.text, start: name.start, type });
    // On to the token after the next comma.
    while (next < to && defined(tokens[next], "required tokens[next]").text !== ",") next++;
    k = next + 1;
  }
  return out;
}

/** Type parameters between `(of` at token `open` and its `)`: the list and
 *  the index after the `)`. */
function typeParamsAt(
  source: string,
  tokens: readonly Token[],
  open: number,
): { params: OutlineTypeParam[]; next: number } {
  const close = matching(tokens, open, "(", ")");
  const params = paramsBetween(source, tokens, open + 2, close).map((p) => ({
    name: p.name,
    start: p.start,
    bound: p.type,
  }));
  return { params, next: close + 1 };
}

/** Whether token `k` opens `(of NAME` — type parameters or arguments. */
function opensOf(tokens: readonly Token[], k: number): boolean {
  return (
    tokens[k]?.text === "(" &&
    tokens[k + 1]?.text === "of" &&
    defined(tokens[k + 1], "required tokens[k + 1]").kind === "ident" &&
    tokens[k + 2]?.kind === "ident"
  );
}

// ── Outline ───────────────────────────────────────────────────────────────

export type MemberKind = "method" | "getter" | "setter" | "static" | "constructor";

/** An attribute written above a class or member: `#deprecated`,
 *  `#deprecated = "Use load"`, `#!doc(…)` (`runtime` for `#!`). `value` is
 *  a single value's text (a string's quotes off and escapes read); a group
 *  (`#tray(label = "Signal", icon = "x")`) has its `entries` in order, each
 *  key with its value's text (null for a bare key). */
export interface OutlineAttribute {
  readonly name: string;
  readonly value: string | null;
  readonly runtime: boolean;
  readonly entries?: readonly OutlineAttributeEntry[];
}

/** One `key = value` of an attribute group. */
export interface OutlineAttributeEntry {
  readonly key: string;
  readonly value: string | null;
}

/** A Wren string token's text as the string it spells (quotes off, escapes
 *  read); any other token's text unchanged. */
function literalText(token: Token): string {
  if (token.kind !== "string") return token.text;
  const body = token.text.replace(/^"|"$/g, "");
  const simple: Record<string, string> = {
    '"': '"',
    "\\": "\\",
    "%": "%",
    "0": "\0",
    a: "\x07",
    b: "\b",
    e: "\x1b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
  };
  return body.replace(
    /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g,
    (all, esc: string) => {
      if (esc.length > 1) return String.fromCodePoint(parseInt(esc.slice(1), 16));
      return simple[esc] ?? all;
    },
  );
}

export interface OutlineMember {
  readonly name: string;
  /** The attributes directly above it. */
  readonly attributes: readonly OutlineAttribute[];
  readonly kind: MemberKind;
  readonly foreign: boolean;
  /** Declared `static` (its `kind` is then "static" whatever its shape). */
  readonly isStatic: boolean;
  /** Written with a parameter list: a method or setter, not a getter. */
  readonly parens: boolean;
  /** The parameters' names. */
  readonly params: readonly string[];
  /** The parameters with where each is and its annotation. */
  readonly parameters: readonly OutlineParam[];
  /** A generic method's type parameters: `map(of U)(fn)`. */
  readonly typeParams: readonly OutlineTypeParam[];
  /** The return annotation: `find(name) as Contact or Null`. */
  readonly returns: TypeSpan | null;
  /** `name(_,_)`-style identity: overloads by arity are distinct members. */
  readonly signature: string;
  readonly startLine: number;
  readonly endLine: number;
  /** Offset of the member's first token and one past its closing brace. */
  readonly start: number;
  readonly end: number;
  /** Offsets just inside the body braces, or null for a foreign member. */
  readonly bodyStart: number | null;
  readonly bodyEnd: number | null;
  /** false when the body never closed (half-typed input). */
  readonly closed: boolean;
  /** The body can only give back null: it is empty, or its statements
   *  start on the line after `{` (a block body) and no `return` of its own
   *  gives a value. A one-line `{ expr }` body is `expr`'s value instead. */
  readonly returnsNothing: boolean;
  /** A one-line `{ expr }` body: the offsets of `expr` (its value is the
   *  member's result). Null for a block body, an empty one, or a foreign
   *  member. */
  readonly expressionBody: readonly [number, number] | null;
}

export interface OutlineClass {
  readonly name: string;
  /** The attributes directly above it. */
  readonly attributes: readonly OutlineAttribute[];
  readonly superclass: string | null;
  /** The superclass as written with its type arguments: `Store(of K)`. */
  readonly superclassType: TypeSpan | null;
  /** A generic class's type parameters: `class Stack(of T)`. */
  readonly typeParams: readonly OutlineTypeParam[];
  /** Fields declared in the body (`_items as List(of Item)`). */
  readonly fields: readonly OutlineField[];
  readonly startLine: number;
  readonly endLine: number;
  readonly start: number;
  readonly end: number;
  /** Offset of the `{` that opens the body, and of the `}` that closes it
   *  (null when it never closed). */
  readonly open: number;
  readonly close: number | null;
  readonly nameStart: number;
  readonly members: readonly OutlineMember[];
}

export interface Outline {
  readonly classes: readonly OutlineClass[];
  readonly records: readonly OutlineRecord[];
}

const MEMBER_MODIFIERS = new Set(["foreign", "static", "construct"]);
const OPERATOR_NAMES = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "<=",
  ">=",
  "==",
  "!=",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  "..",
  "...",
  "!",
  "~",
  "is",
]);

/** Whether a member body (`{` at `open`, `}` at `close`) can only give back
 *  null: it is empty, or it is a block body (its first statement on a later
 *  line than the `{`) in which no `return` gives a value. A `return` inside a
 *  block literal returns from that block, so a block literal's body is
 *  skipped; an `if`/`while`/`for`/`else` body is the member's own. */
function bodyReturnsNothing(tokens: readonly Token[], open: number, close: number): boolean {
  const code = (k: number) => {
    while (
      k < close &&
      (defined(tokens[k], "required tokens[k]").kind === "comment" ||
        defined(tokens[k], "required tokens[k]").kind === "newline")
    )
      k++;
    return k;
  };
  const first = code(open + 1);
  if (first === close) return true;
  if (
    defined(tokens[first], "required tokens[first]").line ===
    defined(tokens[open], "required tokens[open]").line
  )
    return false;
  for (let k = first; k < close; k = code(k + 1)) {
    const t = defined(tokens[k], "required tokens[k]");
    if (t.kind === "punct" && t.text === "{" && !controlBody(tokens, k)) {
      k = matching(tokens, k, "{", "}");
      continue;
    }
    if (t.kind !== "ident" || t.text !== "return") continue;
    const next = tokens[code(k + 1)];
    if (!next || next.line !== t.line || next.text === "}" || next.text === "null") continue;
    return false;
  }
  return true;
}

/** Words that start a statement, never an expression. */
const STATEMENT_WORDS = new Set([
  "var",
  "if",
  "while",
  "for",
  "return",
  "break",
  "continue",
  "import",
  "class",
]);

/** The offsets of a one-line body's expression (`{ expr }`, all on the `{`
 *  line), or null. */
function bodyExpression(
  tokens: readonly Token[],
  open: number,
  close: number,
): readonly [number, number] | null {
  const body = tokens
    .slice(open + 1, close)
    .filter((t) => t.kind !== "comment" && t.kind !== "newline");
  const first = body[0];
  const last = body[body.length - 1];
  if (!first || !last || STATEMENT_WORDS.has(first.text)) return null;
  const line = defined(tokens[open], "required tokens[open]").line;
  if (first.line !== line || defined(tokens[close], "required tokens[close]").line !== line)
    return null;
  return [first.start, last.end];
}

/** Whether the `{` at `at` opens a statement body (`else {`, `if (…) {`,
 *  `while (…) {`, `for (…) {`) rather than a block or map literal. */
function controlBody(tokens: readonly Token[], at: number): boolean {
  const before = tokens[at - 1];
  if (!before) return false;
  if (before.text === "else") return true;
  if (before.text !== ")") return false;
  let depth = 0;
  for (let k = at - 1; k >= 0; k--) {
    const x = defined(tokens[k], "required tokens[k]").text;
    if (x === ")") depth++;
    else if (x === "(" && --depth === 0) {
      const head = tokens[k - 1]?.text;
      return head === "if" || head === "while" || head === "for";
    }
  }
  return false;
}

/** Index of the token that closes the bracket opened at `at` (or tokens.length
 *  when it never closes). */
function matching(tokens: readonly Token[], at: number, open: string, close: string): number {
  let depth = 0;
  for (let k = at; k < tokens.length; k++) {
    const t = defined(tokens[k], "required tokens[k]");
    if (t.kind !== "punct") continue;
    if (t.text === open) depth++;
    else if (t.text === close) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return tokens.length;
}

/** The 1-based line of an offset. */
function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let k = 0; k < offset && k < source.length; k++) if (source.charCodeAt(k) === 10) line++;
  return line;
}

function lastLine(source: string): number {
  let lines = 1;
  for (let k = 0; k < source.length; k++) if (source.charCodeAt(k) === 10) lines++;
  return lines;
}

/** The attribute starting at token `k` (a `#`), and the index after it —
 *  or null when `k` starts none. */
function parseAttribute(
  tokens: readonly Token[],
  k: number,
): { attribute: OutlineAttribute; next: number } | null {
  if (tokens[k]?.kind !== "punct" || tokens[k].text !== "#") return null;
  let j = k + 1;
  const runtime = tokens[j]?.text === "!";
  if (runtime) j++;
  const name = itemAt(tokens, j);
  if (name?.kind !== "ident") return null;
  j++;
  let value: string | null = null;
  let entries: OutlineAttributeEntry[] | undefined;
  if (tokens[j]?.text === "=" && tokens[j + 1]) {
    value = literalText(defined(tokens[j + 1], "required tokens[j + 1]"));
    j += 2;
  } else if (tokens[j]?.text === "(") {
    const close = matching(tokens, j, "(", ")");
    entries = [];
    for (let e = j + 1; e < close; ) {
      const key = defined(tokens[e], "required tokens[e]");
      if (key.kind !== "ident") {
        e++;
        continue;
      }
      if (tokens[e + 1]?.text === "=" && e + 2 < close) {
        entries.push({
          key: key.text,
          value: literalText(defined(tokens[e + 2], "required tokens[e + 2]")),
        });
        e += 3;
      } else {
        entries.push({ key: key.text, value: null });
        e++;
      }
    }
    j = close + 1;
  }
  return {
    attribute: { name: name.text, value, runtime, ...(entries ? { entries } : {}) },
    next: j,
  };
}

/** Parse one member starting at token `k` (inside a class body). Returns the
 *  member and the index after it, or null + the next index to try. */
function parseMember(
  source: string,
  tokens: readonly Token[],
  k: number,
  bodyClose: number,
  eofLine: number,
  eofOffset: number,
  attributes: readonly OutlineAttribute[] = [],
): { member: OutlineMember | null; next: number } {
  const first = defined(tokens[k], "required tokens[k]");
  let foreign = false;
  let isStatic = false;
  let isConstruct = false;
  let at = k;
  while (at < bodyClose && MEMBER_MODIFIERS.has(defined(tokens[at], "required tokens[at]").text)) {
    const word = defined(tokens[at], "required tokens[at]").text;
    if (word === "foreign") foreign = true;
    else if (word === "static") isStatic = true;
    else isConstruct = true;
    at++;
  }
  const nameTok = itemAt(tokens, at);
  if (!nameTok || at >= bodyClose) return { member: null, next: at + 1 };
  let name: string;
  let kind: MemberKind;
  let params: OutlineParam[] = [];
  let typeParams: OutlineTypeParam[] = [];
  let parens = false;
  let after = at + 1;
  if (nameTok.kind === "punct" && nameTok.text === "[") {
    // Subscript operator: `[index]` or `[index]=(value)`.
    const close = matching(tokens, at, "[", "]");
    params = paramsBetween(source, tokens, at + 1, close);
    name = "[]";
    after = close + 1;
    kind = "method";
  } else if (nameTok.kind === "ident" || OPERATOR_NAMES.has(nameTok.text)) {
    name = nameTok.text;
    kind = "getter";
  } else {
    return { member: null, next: at + 1 };
  }
  // A generic method's type parameters come before its parameters.
  if (nameTok.kind === "ident" && opensOf(tokens, after)) {
    const read = typeParamsAt(source, tokens, after);
    typeParams = read.params;
    after = read.next;
  }
  const t = itemAt(tokens, after);
  if (t?.text === "=" && tokens[after + 1]?.text === "(") {
    const close = matching(tokens, after + 1, "(", ")");
    params = [...params, ...paramsBetween(source, tokens, after + 2, close)];
    name += "=";
    kind = "setter";
    parens = true;
    after = close + 1;
  } else if (t?.text === "(") {
    const close = matching(tokens, after, "(", ")");
    params = [...params, ...paramsBetween(source, tokens, after + 1, close)];
    kind = "method";
    parens = true;
    after = close + 1;
  }
  // The return annotation, before the body.
  let returns: TypeSpan | null = null;
  if (tokens[after]?.text === "as" && after < bodyClose) {
    const read = readType(source, tokens, after + 1);
    returns = read.type;
    after = Math.min(Math.max(read.next, after + 1), bodyClose);
  }
  if (isConstruct) kind = "constructor";
  else if (isStatic) kind = "static";
  const signatureParams = nameTok.text === "[" ? `[${params.map(() => "_").join(",")}]` : "";
  const signature =
    name === "[]"
      ? signatureParams
      : kind === "getter"
        ? name
        : `${name}(${params.map(() => "_").join(",")})`;
  const base = {
    name,
    attributes,
    kind,
    foreign,
    isStatic,
    parens,
    params: params.map((p) => p.name),
    parameters: params,
    typeParams,
    returns,
    signature,
    startLine: first.line,
    start: first.start,
  };
  const open = itemAt(tokens, after);
  if (foreign || open?.text !== "{" || after >= bodyClose) {
    // A foreign member has no body; a half-typed one ends where it stops.
    const lastTok = tokens[Math.min(after, bodyClose) - 1] ?? nameTok;
    return {
      member: {
        ...base,
        endLine: lastTok.line,
        end: lastTok.end,
        bodyStart: null,
        bodyEnd: null,
        closed: foreign,
        returnsNothing: false,
        expressionBody: null,
      },
      next: Math.max(after, at + 1),
    };
  }
  const close = matching(tokens, after, "{", "}");
  const closed = close < bodyClose;
  const closeTok = closed ? defined(tokens[close], "required tokens[close]") : null;
  return {
    member: {
      ...base,
      endLine: closeTok
        ? closeTok.line
        : bodyClose < tokens.length
          ? defined(tokens[bodyClose], "required tokens[bodyClose]").line
          : eofLine,
      end: closeTok
        ? closeTok.end
        : bodyClose < tokens.length
          ? defined(tokens[bodyClose], "required tokens[bodyClose]").start
          : eofOffset,
      bodyStart: open.end,
      bodyEnd: closeTok
        ? closeTok.start
        : bodyClose < tokens.length
          ? defined(tokens[bodyClose], "required tokens[bodyClose]").start
          : eofOffset,
      closed,
      returnsNothing: closed && bodyReturnsNothing(tokens, after, close),
      expressionBody: closed ? bodyExpression(tokens, after, close) : null,
    },
    next: closed ? close + 1 : bodyClose,
  };
}

/** Classes and their members, best effort. Never throws. Callers that already
 * tokenized the same source without trivia can reuse that immutable token list. */
export function outline(source: string, tokens: readonly Token[] = tokenize(source)): Outline {
  const eofLine = lastLine(source);
  const classes: OutlineClass[] = [];
  const records: OutlineRecord[] = [];
  let k = 0;
  // Attributes since the last statement: the next class's.
  let pending: OutlineAttribute[] = [];
  while (k < tokens.length) {
    const t = defined(tokens[k], "required tokens[k]");
    const attr = parseAttribute(tokens, k);
    if (attr) {
      pending.push(attr.attribute);
      k = attr.next;
      continue;
    }
    // Anything outside a class that opens a block (a top-level `if`, a Fn)
    // is skipped whole, so its braces cannot be mistaken for a class body.
    if (t.text === "{") {
      pending = [];
      k = matching(tokens, k, "{", "}") + 1;
      continue;
    }
    // `record Name` begins a statement: a record declaration.
    if (
      t.text === "record" &&
      tokens[k + 1]?.kind === "ident" &&
      (k === 0 || defined(tokens[k - 1], "required tokens[k - 1]").line !== t.line)
    ) {
      pending = [];
      const read = parseRecord(source, tokens, k, eofLine);
      records.push(read.record);
      k = read.next;
      continue;
    }
    const isForeign = t.text === "foreign" && tokens[k + 1]?.text === "class";
    if (t.text !== "class" && !isForeign) {
      if (t.kind !== "comment" && t.kind !== "newline") pending = [];
      k++;
      continue;
    }
    const classAttributes = pending;
    pending = [];
    const classTok = isForeign ? defined(tokens[k + 1], "required tokens[k + 1]") : t;
    const nameTok = itemAt(tokens, isForeign ? k + 2 : k + 1);
    if (!nameTok || nameTok.kind !== "ident") {
      k++;
      continue;
    }
    let at = (isForeign ? k + 2 : k + 1) + 1;
    let typeParams: OutlineTypeParam[] = [];
    if (opensOf(tokens, at)) {
      const read = typeParamsAt(source, tokens, at);
      typeParams = read.params;
      at = read.next;
    }
    let superclass: string | null = null;
    let superclassType: TypeSpan | null = null;
    if (tokens[at]?.text === "is" && tokens[at + 1]?.kind === "ident") {
      superclass = defined(tokens[at + 1], "required tokens[at + 1]").text;
      const read = readType(source, tokens, at + 1);
      superclassType = read.type;
      at = Math.max(read.next, at + 2);
    }
    if (tokens[at]?.text !== "{") {
      k = at;
      continue;
    }
    const openIdx = at;
    const closeIdx = matching(tokens, openIdx, "{", "}");
    const closed = closeIdx < tokens.length;
    const members: OutlineMember[] = [];
    const fields: OutlineField[] = [];
    let m = openIdx + 1;
    // Attributes are not members: they belong to the member after them.
    let above: OutlineAttribute[] = [];
    while (m < closeIdx) {
      const attr = parseAttribute(tokens, m);
      if (attr) {
        above.push(attr.attribute);
        m = attr.next;
        continue;
      }
      // A field declaration: `_items as List(of Item)`, `__all as Num`.
      const fieldTok = defined(tokens[m], "required tokens[m]");
      if (
        fieldTok.kind === "ident" &&
        fieldTok.text.startsWith("_") &&
        tokens[m + 1]?.text === "as" &&
        defined(tokens[m + 1], "required tokens[m + 1]").line === fieldTok.line
      ) {
        const read = readType(source, tokens, m + 2);
        const last = defined(
          tokens[Math.max(read.next, m + 2) - 1],
          "required tokens[Math.max(read.next, m + 2) - 1]",
        );
        fields.push({
          name: fieldTok.text,
          isStatic: fieldTok.text.startsWith("__"),
          type: read.type,
          line: fieldTok.line,
          start: fieldTok.start,
          end: last.end,
        });
        above = [];
        m = Math.max(read.next, m + 2);
        continue;
      }
      const parsed = parseMember(source, tokens, m, closeIdx, eofLine, source.length, above);
      above = [];
      if (parsed.member) members.push(parsed.member);
      m = Math.max(parsed.next, m + 1);
    }
    const closeTok = closed ? defined(tokens[closeIdx], "required tokens[closeIdx]") : null;
    classes.push({
      name: nameTok.text,
      attributes: classAttributes,
      superclass,
      superclassType,
      typeParams,
      fields,
      startLine: (isForeign ? t : classTok).line,
      endLine: closeTok ? closeTok.line : eofLine,
      start: t.start,
      end: closeTok ? closeTok.end : source.length,
      open: defined(tokens[openIdx], "required tokens[openIdx]").start,
      close: closeTok ? closeTok.start : null,
      nameStart: nameTok.start,
      members,
    });
    k = closed ? closeIdx + 1 : tokens.length;
  }
  return { classes, records };
}

/** A record declaration starting at token `k` (the `record` word). Fields are
 *  separated by commas or line breaks. */
function parseRecord(
  source: string,
  tokens: readonly Token[],
  k: number,
  eofLine: number,
): { record: OutlineRecord; next: number } {
  const nameTok = defined(tokens[k + 1], "required tokens[k + 1]");
  let at = k + 2;
  let typeParams: OutlineTypeParam[] = [];
  if (opensOf(tokens, at)) {
    const read = typeParamsAt(source, tokens, at);
    typeParams = read.params;
    at = read.next;
  }
  const fields: OutlineParam[] = [];
  let close = at;
  if (tokens[at]?.text === "{") {
    close = matching(tokens, at, "{", "}");
    let f = at + 1;
    while (f < close) {
      const name = defined(tokens[f], "required tokens[f]");
      if (name.kind !== "ident") {
        f++;
        continue;
      }
      let type: TypeSpan | null = null;
      let next = f + 1;
      if (tokens[next]?.text === "as") {
        const read = readType(source, tokens, next + 1);
        type = read.type;
        next = Math.max(read.next, next + 1);
      }
      fields.push({ name: name.text, start: name.start, type });
      // The next field follows a comma or begins a new line.
      while (
        next < close &&
        defined(tokens[next], "required tokens[next]").text !== "," &&
        defined(tokens[next], "required tokens[next]").line === name.line
      )
        next++;
      f = tokens[next]?.text === "," ? next + 1 : next;
    }
  }
  const last = tokens[Math.min(close, tokens.length - 1)] ?? nameTok;
  const closed =
    close < tokens.length && defined(tokens[close], "required tokens[close]").text === "}";
  return {
    record: {
      name: nameTok.text,
      nameStart: nameTok.start,
      typeParams,
      fields,
      startLine: defined(tokens[k], "required tokens[k]").line,
      endLine: closed ? last.line : eofLine,
      start: defined(tokens[k], "required tokens[k]").start,
      end: closed ? last.end : source.length,
    },
    next: closed ? close + 1 : Math.max(close, at),
  };
}

export function findClass(o: Outline, name: string): OutlineClass | null {
  return o.classes.find((c) => c.name === name) ?? null;
}

/** The member whose lines contain `line`, if any. */
export function memberAt(
  o: Outline,
  line: number,
): { cls: OutlineClass; member: OutlineMember } | null {
  for (const cls of o.classes)
    for (const member of cls.members)
      if (line >= member.startLine && line <= member.endLine) return { cls, member };
  return null;
}

// ── What an editor shows of the structure ─────────────────────────────────

/** Full Module View's procedure separators: above every member after the
 *  first in its class (VB6 draws a rule above each procedure). A procedure's
 *  own `//` comment lines directly above it sit under its rule. */
export function separatorLines(o: Outline, source = ""): number[] {
  const lines = source.split("\n");
  const out: number[] = [];
  for (const cls of o.classes)
    for (const m of cls.members.slice(1)) {
      let line = m.startLine;
      while (line > 1 && (lines[line - 2] ?? "").trim().startsWith("//")) line--;
      out.push(line);
    }
  return out;
}

/** Every class and every member that spans more than one line. */
export function foldRegions(tree: Outline): CodeEditorFoldRange[] {
  const out: CodeEditorFoldRange[] = [];
  for (const cls of tree.classes) {
    if (cls.endLine > cls.startLine) out.push({ from: cls.startLine, to: cls.endLine });
    for (const m of cls.members)
      if (m.endLine > m.startLine) out.push({ from: m.startLine, to: m.endLine });
  }
  return out;
}

/** A member as the user wrote its header, annotations left out:
 *  `total(bill, tip)`, a getter's bare name (`static helper`), a setter's
 *  `name=(value)`. */
export function memberHead(_source: string, m: OutlineMember): string {
  // A getter has no parameter list after its name (`static helper { … }`,
  // and a generic one's `(of T)` is not one); the setter's name already ends
  // in `=`.
  const getter = m.kind === "getter" || (m.kind !== "setter" && !m.parens);
  const head = getter ? m.name : `${m.name}(${m.params.join(", ")})`;
  return m.kind === "static" ? `static ${head}` : head;
}

// ── The code Outline tree ─────────────────────────────────────────────────

/** A text's classes and members as the rows of a code Outline `Tree`. */
export interface CodeOutline {
  /** A row per class, its members under it (as written: `memberHead`). */
  readonly nodes: TreeNode[];
  /** Every row's 1-based first line. */
  readonly lines: ReadonlyMap<string, number>;
  /** The innermost row whose lines hold `line` (the caret's row), or null. */
  rowAt(line: number): string | null;
}

export function codeOutline(source: string): CodeOutline {
  const lines = new Map<string, number>();
  const spans: { id: string; from: number; to: number }[] = [];
  // Ids name a row by what it is, counting namesakes, never by its line: a
  // line added above keeps every row (and a long module's outline is not
  // rebuilt on each Enter).
  const seen = new Map<string, number>();
  const unique = (key: string): string => {
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n ? `${key}#${String(n)}` : key;
  };
  const tree = outline(source);
  const classRows = tree.classes.map((cls): TreeNode => {
    const id = unique(`c:${cls.name}`);
    lines.set(id, cls.startLine);
    spans.push({ id, from: cls.startLine, to: cls.endLine });
    return {
      id,
      label: cls.name,
      icon: "script",
      children: cls.members.map((m): TreeNode => {
        const memberId = unique(`m:${id}:${m.isStatic ? "s" : "i"}:${m.signature}`);
        lines.set(memberId, m.startLine);
        spans.push({ id: memberId, from: m.startLine, to: m.endLine });
        return {
          id: memberId,
          label: memberHead(source, m),
          icon: m.kind === "getter" || m.kind === "setter" ? "settings-cog" : "zap",
        };
      }),
    };
  });
  // A record is a row too, its fields under it.
  const recordRows = tree.records.map((r): TreeNode => {
    const id = unique(`r:${r.name}`);
    lines.set(id, r.startLine);
    spans.push({ id, from: r.startLine, to: r.endLine });
    return {
      id,
      label: r.name,
      icon: "card-text",
      children: r.fields.map((f): TreeNode => {
        const fieldId = unique(`f:${id}:${f.name}`);
        lines.set(fieldId, lineAt(source, f.start));
        return { id: fieldId, label: f.name, icon: "settings-cog" };
      }),
    };
  });
  // Rows in document order; a row's spans were pushed with it.
  const nodes = [...classRows, ...recordRows].sort(
    (a, b) =>
      defined(lines.get(a.id), "lines.get(a.id) must exist") -
      defined(lines.get(b.id), "lines.get(b.id) must exist"),
  );
  spans.sort((a, b) => a.from - b.from);
  return {
    nodes,
    lines,
    rowAt(line) {
      // Spans are in document order, a class before its members: the last
      // one that holds the line is the innermost.
      let at: string | null = null;
      for (const s of spans) if (line >= s.from && line <= s.to) at = s.id;
      return at;
    },
  };
}
