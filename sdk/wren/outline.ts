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
    const ch = source[i]!;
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
      while (k < n && IDENT_PART.test(source[k]!)) k++;
      out.push({ kind: "ident", text: source.slice(i, k), start: i, end: k, line: startLine });
      advance(k);
      continue;
    }
    if (DIGIT.test(ch)) {
      let k = i + 1;
      const hex = ch === "0" && (source[i + 1] === "x" || source[i + 1] === "X");
      while (k < n && /[0-9A-Za-z_.]/.test(source[k]!)) {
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

// ── Outline ───────────────────────────────────────────────────────────────

export type MemberKind = "method" | "getter" | "setter" | "static" | "constructor";

/** An attribute written above a class or member: `#deprecated`,
 *  `#deprecated = "Use load"`, `#!doc(…)` (`runtime` for `#!`). A group's
 *  entries are not read; `value` is a single value's text, quotes off. */
export interface OutlineAttribute {
  readonly name: string;
  readonly value: string | null;
  readonly runtime: boolean;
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
  readonly params: readonly string[];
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
}

export interface OutlineClass {
  readonly name: string;
  /** The attributes directly above it. */
  readonly attributes: readonly OutlineAttribute[];
  readonly superclass: string | null;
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

/** Index of the token that closes the bracket opened at `at` (or tokens.length
 *  when it never closes). */
function matching(tokens: readonly Token[], at: number, open: string, close: string): number {
  let depth = 0;
  for (let k = at; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "punct") continue;
    if (t.text === open) depth++;
    else if (t.text === close) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return tokens.length;
}

function paramsBetween(tokens: readonly Token[], from: number, to: number): string[] {
  const out: string[] = [];
  for (let k = from; k < to; k++) if (tokens[k]!.kind === "ident") out.push(tokens[k]!.text);
  return out;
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
  if (tokens[k]?.kind !== "punct" || tokens[k]!.text !== "#") return null;
  let j = k + 1;
  const runtime = tokens[j]?.text === "!";
  if (runtime) j++;
  const name = tokens[j];
  if (name?.kind !== "ident") return null;
  j++;
  let value: string | null = null;
  if (tokens[j]?.text === "=" && tokens[j + 1]) {
    const v = tokens[j + 1]!;
    value = v.kind === "string" ? v.text.replace(/^"|"$/g, "") : v.text;
    j += 2;
  } else if (tokens[j]?.text === "(") {
    j = matching(tokens, j, "(", ")") + 1;
  }
  return { attribute: { name: name.text, value, runtime }, next: j };
}

/** Parse one member starting at token `k` (inside a class body). Returns the
 *  member and the index after it, or null + the next index to try. */
function parseMember(
  tokens: readonly Token[],
  k: number,
  bodyClose: number,
  eofLine: number,
  eofOffset: number,
  attributes: readonly OutlineAttribute[] = [],
): { member: OutlineMember | null; next: number } {
  const first = tokens[k]!;
  let foreign = false;
  let isStatic = false;
  let isConstruct = false;
  let at = k;
  while (at < bodyClose && MEMBER_MODIFIERS.has(tokens[at]!.text)) {
    const word = tokens[at]!.text;
    if (word === "foreign") foreign = true;
    else if (word === "static") isStatic = true;
    else isConstruct = true;
    at++;
  }
  const nameTok = tokens[at];
  if (!nameTok || at >= bodyClose) return { member: null, next: at + 1 };
  let name: string;
  let kind: MemberKind;
  let params: string[] = [];
  let parens = false;
  let after = at + 1;
  if (nameTok.kind === "punct" && nameTok.text === "[") {
    // Subscript operator: `[index]` or `[index]=(value)`.
    const close = matching(tokens, at, "[", "]");
    params = paramsBetween(tokens, at + 1, close);
    name = "[]";
    after = close + 1;
    kind = "method";
  } else if (nameTok.kind === "ident" || OPERATOR_NAMES.has(nameTok.text)) {
    name = nameTok.text;
    kind = "getter";
  } else {
    return { member: null, next: at + 1 };
  }
  const t = tokens[after];
  if (t?.text === "=" && tokens[after + 1]?.text === "(") {
    const close = matching(tokens, after + 1, "(", ")");
    params = [...params, ...paramsBetween(tokens, after + 2, close)];
    name += "=";
    kind = "setter";
    parens = true;
    after = close + 1;
  } else if (t?.text === "(") {
    const close = matching(tokens, after, "(", ")");
    params = [...params, ...paramsBetween(tokens, after + 1, close)];
    kind = "method";
    parens = true;
    after = close + 1;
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
    params,
    signature,
    startLine: first.line,
    start: first.start,
  };
  const open = tokens[after];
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
      },
      next: Math.max(after, at + 1),
    };
  }
  const close = matching(tokens, after, "{", "}");
  const closed = close < bodyClose;
  const closeTok = closed ? tokens[close]! : null;
  return {
    member: {
      ...base,
      endLine: closeTok
        ? closeTok.line
        : bodyClose < tokens.length
          ? tokens[bodyClose]!.line
          : eofLine,
      end: closeTok
        ? closeTok.end
        : bodyClose < tokens.length
          ? tokens[bodyClose]!.start
          : eofOffset,
      bodyStart: open.end,
      bodyEnd: closeTok
        ? closeTok.start
        : bodyClose < tokens.length
          ? tokens[bodyClose]!.start
          : eofOffset,
      closed,
    },
    next: closed ? close + 1 : bodyClose,
  };
}

/** Classes and their members, best effort. Never throws. Callers that already
 * tokenized the same source without trivia can reuse that immutable token list. */
export function outline(source: string, tokens: readonly Token[] = tokenize(source)): Outline {
  const eofLine = lastLine(source);
  const classes: OutlineClass[] = [];
  let k = 0;
  // Attributes since the last statement: the next class's.
  let pending: OutlineAttribute[] = [];
  while (k < tokens.length) {
    const t = tokens[k]!;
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
    const isForeign = t.text === "foreign" && tokens[k + 1]?.text === "class";
    if (t.text !== "class" && !isForeign) {
      if (t.kind !== "comment" && t.kind !== "newline") pending = [];
      k++;
      continue;
    }
    const classAttributes = pending;
    pending = [];
    const classTok = isForeign ? tokens[k + 1]! : t;
    const nameTok = tokens[isForeign ? k + 2 : k + 1];
    if (!nameTok || nameTok.kind !== "ident") {
      k++;
      continue;
    }
    let at = (isForeign ? k + 2 : k + 1) + 1;
    let superclass: string | null = null;
    if (tokens[at]?.text === "is" && tokens[at + 1]?.kind === "ident") {
      superclass = tokens[at + 1]!.text;
      at += 2;
    }
    if (tokens[at]?.text !== "{") {
      k = at;
      continue;
    }
    const openIdx = at;
    const closeIdx = matching(tokens, openIdx, "{", "}");
    const closed = closeIdx < tokens.length;
    const members: OutlineMember[] = [];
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
      const parsed = parseMember(tokens, m, closeIdx, eofLine, source.length, above);
      above = [];
      if (parsed.member) members.push(parsed.member);
      m = Math.max(parsed.next, m + 1);
    }
    const closeTok = closed ? tokens[closeIdx]! : null;
    classes.push({
      name: nameTok.text,
      attributes: classAttributes,
      superclass,
      startLine: (isForeign ? t : classTok).line,
      endLine: closeTok ? closeTok.line : eofLine,
      start: t.start,
      end: closeTok ? closeTok.end : source.length,
      open: tokens[openIdx]!.start,
      close: closeTok ? closeTok.start : null,
      nameStart: nameTok.start,
      members,
    });
    k = closed ? closeIdx + 1 : tokens.length;
  }
  return { classes };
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

/** A member as the user wrote its header: `total(bill, tip)`, a getter's
 *  bare name (`static helper`), a setter's `name=(value)`. The outline's
 *  own signature cannot tell a static getter from a method. */
export function memberHead(source: string, m: OutlineMember): string {
  // A getter has no parameter list after its name (`static helper { … }`);
  // the setter's name already ends in `=`.
  // The header's line only: splitting the rest of the source made an
  // outline of a long module quadratic.
  const eol = source.indexOf("\n", m.start);
  const header = source.slice(m.start, eol < 0 ? undefined : eol);
  const at = header.indexOf(m.name);
  const takesList =
    at >= 0 &&
    header
      .slice(at + m.name.length)
      .trimStart()
      .startsWith("(");
  const getter = m.kind === "getter" || (m.kind !== "setter" && !takesList);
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
    return n ? `${key}#${n}` : key;
  };
  const nodes = outline(source).classes.map((cls): TreeNode => {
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
