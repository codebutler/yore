// Wrench code model — pure, bun-tested, no DOM/VFS at load.
//
// One Wren text per form. Everything the Code tab and the runtime need to know
// about that text comes from `outline()`: a small Wren TOKENIZER (not a regex —
// strings with `%( )` interpolation, raw `"""` strings, line comments and
// NESTED block comments all hide braces) and a brace walk over its tokens that
// finds each class and its members. It never throws: half-typed code yields a
// best-effort outline (an unclosed body runs to the end of its class or file).
//
// Line numbers are 1-BASED throughout (Wren's error lines, CodeEditor's
// diagnostics and selections). Handlers are instance methods named
// `<Object>_<Event>` on the form's class; `Form_Load` names the form itself,
// as in VB6 — never `Form1_Load`.

// ── Tokens ────────────────────────────────────────────────────────────────

export type TokenKind = "ident" | "number" | "string" | "punct";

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
// Longest first, so `...` wins over `..` and `==` over `=`.
const PUNCTS = [
  "...",
  "..",
  "==",
  "!=",
  "<=",
  ">=",
  "<<",
  ">>",
  "&&",
  "||",
  "{",
  "}",
  "(",
  ")",
  "[",
  "]",
  ",",
  ".",
  "=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "!",
  "~",
  "?",
  ":",
  "&",
  "|",
  "^",
  "#",
];

/** Tokenize Wren source. Comments and whitespace are dropped; everything else
 *  becomes a token with its 1-based line. Never throws. */
export function tokenize(source: string): Token[] {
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
      advance(i + 1);
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const eol = source.indexOf("\n", i);
      advance(eol < 0 ? n : eol);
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
      while (k < n && /[0-9A-Za-z_.]/.test(source[k]!)) {
        // `1..2` is a range, not a malformed number.
        if (source[k] === "." && !DIGIT.test(source[k + 1] ?? "")) break;
        k++;
      }
      out.push({ kind: "number", text: source.slice(i, k), start: i, end: k, line: startLine });
      advance(k);
      continue;
    }
    const punct = PUNCTS.find((p) => source.startsWith(p, i)) ?? ch;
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

export interface OutlineMember {
  readonly name: string;
  readonly kind: MemberKind;
  readonly foreign: boolean;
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

/** Parse one member starting at token `k` (inside a class body). Returns the
 *  member and the index after it, or null + the next index to try. */
function parseMember(
  tokens: readonly Token[],
  k: number,
  bodyClose: number,
  eofLine: number,
  eofOffset: number,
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
    after = close + 1;
  } else if (t?.text === "(") {
    const close = matching(tokens, after, "(", ")");
    params = [...params, ...paramsBetween(tokens, after + 1, close)];
    kind = "method";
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
    kind,
    foreign,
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

/** Classes and their members, best effort. Never throws. */
export function outline(source: string): Outline {
  const tokens = tokenize(source);
  const eofLine = lastLine(source);
  const classes: OutlineClass[] = [];
  let k = 0;
  while (k < tokens.length) {
    const t = tokens[k]!;
    // Anything outside a class that opens a block (a top-level `if`, a Fn)
    // is skipped whole, so its braces cannot be mistaken for a class body.
    if (t.text === "{") {
      k = matching(tokens, k, "{", "}") + 1;
      continue;
    }
    const isForeign = t.text === "foreign" && tokens[k + 1]?.text === "class";
    if (t.text !== "class" && !isForeign) {
      k++;
      continue;
    }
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
    while (m < closeIdx) {
      const parsed = parseMember(tokens, m, closeIdx, eofLine, source.length);
      if (parsed.member) members.push(parsed.member);
      m = Math.max(parsed.next, m + 1);
    }
    const closeTok = closed ? tokens[closeIdx]! : null;
    classes.push({
      name: nameTok.text,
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

// ── Handlers ──────────────────────────────────────────────────────────────

/** VB6 names the form's own events `Form_<Event>`, whatever the form is called. */
export const FORM_OBJECT = "Form";

/** An object code can handle events of: a control (by name) or the form. */
export interface EventObject {
  readonly name: string;
  readonly events: readonly string[];
  /** Each event's argument names (`KeyDown` → e); a new stub
   *  declares them. Absent means none. */
  readonly params?: Readonly<Record<string, readonly string[]>>;
}

export function handlerName(object: string, event: string): string {
  return `${object}_${event}`;
}

export interface Handler {
  readonly object: string;
  readonly event: string;
  readonly member: OutlineMember;
}

/** The `<Object>_<Event>` methods that exist on the form's class for LIVE
 *  objects and events — the Procedure dropdown's marked entries and the
 *  runtime's dispatch table (keyed by method name). Methods matching nothing
 *  are ordinary (General) procedures. Any instance method with the name
 *  counts, whatever its arity: the runtime passes an event's first N
 *  arguments to a handler that declares N (and null for any it declares
 *  beyond the event's), so `Button1_MouseDown()` still fires. */
export function handlersFor(
  o: Outline,
  formName: string,
  objects: readonly EventObject[],
): Map<string, Handler> {
  const out = new Map<string, Handler>();
  const cls = findClass(o, formName);
  if (!cls) return out;
  for (const object of objects)
    for (const event of object.events) {
      const name = handlerName(object.name, event);
      const member = cls.members.find((m) => m.kind === "method" && m.name === name);
      if (member && !out.has(name)) out.set(name, { object: object.name, event, member });
    }
  return out;
}

/** Members of the form's class that handle no live event — the "(General)"
 *  procedures. */
export function generalMembers(
  o: Outline,
  formName: string,
  objects: readonly EventObject[],
): OutlineMember[] {
  const cls = findClass(o, formName);
  if (!cls) return [];
  const handlers = handlersFor(o, formName, objects);
  return cls.members.filter((m) => handlers.get(m.name)?.member !== m);
}

/** A method shaped like a handler that nothing will ever call (M1.1): named
 *  `<X>_<Event>` where Event is an event some object has, but X is neither
 *  an object on this form nor `Form`, and no control's Events row or menu
 *  item's Handler names it. A warning, not an error — it may be a helper on
 *  purpose. `Form1_Load` (the form's own name) is the classic slip. `line` is
 *  the method's line in `source`. */
export interface HandlerWarning {
  readonly line: number;
  readonly message: string;
}

const HANDLER_SHAPE = /^([A-Za-z_][A-Za-z0-9_]*)_([A-Z][A-Za-z0-9]*)$/;

export function unknownHandlers(
  source: string,
  formName: string,
  objects: readonly EventObject[],
  eventNames: ReadonlySet<string>,
  assigned: ReadonlySet<string>,
): HandlerWarning[] {
  const cls = findClass(outline(source), formName);
  if (!cls) return [];
  const known = new Set(objects.map((o) => o.name));
  const out: HandlerWarning[] = [];
  for (const m of cls.members) {
    if (m.kind !== "method" || assigned.has(m.name)) continue;
    const shape = HANDLER_SHAPE.exec(m.name);
    if (!shape || !eventNames.has(shape[2]!) || known.has(shape[1]!)) continue;
    const [, object, event] = shape;
    out.push({
      line: m.startLine,
      message:
        object === formName
          ? `The form's events are ${FORM_OBJECT}_${event}, whatever the form is called; ${m.name} never runs.`
          : `No control named ${object} on ${formName}; this method never runs.`,
    });
  }
  return out;
}

/** Wren's reserved words. */
export const WREN_KEYWORDS: ReadonlySet<string> = new Set([
  "as",
  "break",
  "class",
  "construct",
  "continue",
  "else",
  "false",
  "for",
  "foreign",
  "if",
  "import",
  "in",
  "is",
  "null",
  "return",
  "static",
  "super",
  "this",
  "true",
  "var",
  "while",
]);

/** Bare lowercase names in the form class's instance members that `this`
 *  does not answer (M2). Inside a method Wren compiles such a name to a send
 *  to `this`, so a misspelt control (`buton1.text`) or one renamed since is
 *  no compile error: it fails when the line runs. `known` is what the form
 *  answers — its Form members, its controls and menu items, and the user's
 *  own members. A member's locals are every name it declares anywhere
 *  (parameters, `var`, block parameters, `for` variables), so a warning is
 *  never a guess about scope. One warning per name per member. */
export function unknownSends(
  source: string,
  formName: string,
  known: ReadonlySet<string>,
): HandlerWarning[] {
  const cls = findClass(outline(source), formName);
  if (!cls) return [];
  const tokens = tokenize(source);
  const out: HandlerWarning[] = [];
  for (const m of cls.members) {
    if (m.kind === "static" || m.bodyStart === null || m.bodyEnd === null) continue;
    const from = m.bodyStart;
    const to = m.bodyEnd;
    const body = tokens.filter((t) => t.start >= from && t.end <= to);
    const locals = new Set(m.params);
    body.forEach((t, i) => {
      if (t.kind !== "ident") return;
      const prev = body[i - 1]?.text;
      if (prev === "var" || (prev === "(" && body[i - 2]?.text === "for")) locals.add(t.text);
      if (prev === "|" || prev === ",") {
        // Inside `{|a, b|`: walk back to the opening `{|`.
        let k = i - 1;
        while (k > 0 && (body[k]!.kind === "ident" || body[k]!.text === ",")) k--;
        if (body[k]?.text === "|" && body[k - 1]?.text === "{") locals.add(t.text);
      }
    });
    const seen = new Set<string>();
    body.forEach((t, i) => {
      if (t.kind !== "ident" || !/^[a-z]/.test(t.text)) return;
      if (body[i - 1]?.text === ".") return;
      const name = t.text;
      if (WREN_KEYWORDS.has(name) || locals.has(name) || known.has(name) || seen.has(name)) return;
      seen.add(name);
      out.push({
        line: t.line,
        message: `${formName} has no control, menu item or member named ${name}; this line fails when it runs.`,
      });
    });
  }
  return out;
}

// ── Edits ─────────────────────────────────────────────────────────────────

export interface Caret {
  readonly line: number;
  readonly col: number;
}

export interface CodeEdit {
  readonly source: string;
  /** Where the caret belongs afterwards: inside the (new or found) body. */
  readonly caret: Caret;
}

const MEMBER_INDENT = "  ";
const BODY_INDENT = "    ";

export type ProcedureKind = "method" | "getter" | "setter" | "static";

/** The declaration line for a new member, without indentation or body. */
export function memberHeader(kind: ProcedureKind, name: string, params: readonly string[]): string {
  const list = params.join(", ");
  switch (kind) {
    case "getter":
      return name;
    case "setter":
      return `${name}=(${params[0] ?? "value"})`;
    case "static":
      return `static ${name}(${list})`;
    default:
      return `${name}(${list})`;
  }
}

function lineCol(source: string, offset: number): Caret {
  let line = 1;
  let last = -1;
  for (let k = 0; k < offset && k < source.length; k++)
    if (source.charCodeAt(k) === 10) {
      line++;
      last = k;
    }
  return { line, col: offset - last };
}

/** The caret for an existing member: the first body line's end when the
 *  body has one, else just inside the opening brace. */
function caretIn(source: string, member: OutlineMember): Caret {
  if (member.bodyStart === null) return { line: member.startLine, col: 1 };
  const nl = source.indexOf("\n", member.bodyStart);
  if (nl < 0 || (member.bodyEnd !== null && nl >= member.bodyEnd))
    return lineCol(source, member.bodyStart);
  // The first body line: park at its end (a blank stub line's indent).
  const next = source.indexOf("\n", nl + 1);
  const lineEnd = next < 0 ? source.length : next;
  const end = member.bodyEnd !== null ? Math.min(lineEnd, member.bodyEnd) : lineEnd;
  return lineCol(source, end);
}

/** Insert `header { … }` into the form's class, or find it. Idempotent: a
 *  member with the same name and kind is reused. Re-creates the class shell
 *  when the user deleted it. */
export function ensureMember(
  source: string,
  formName: string,
  kind: ProcedureKind,
  name: string,
  params: readonly string[] = [],
): CodeEdit {
  const o = outline(source);
  const cls = findClass(o, formName);
  const memberName = kind === "setter" ? `${name}=` : name;
  const existing = cls?.members.find((m) => m.name === memberName && m.kind === kind);
  if (existing) return { source, caret: caretIn(source, existing) };

  const header = memberHeader(kind, name, params);
  const stub = `${MEMBER_INDENT}${header} {\n${BODY_INDENT}\n${MEMBER_INDENT}}\n`;
  if (!cls || cls.close === null) {
    // No class (deleted) or one that never closed: append a shell that
    // carries the member. An unclosed class gets only the member + `}`.
    const base = source.length && !source.endsWith("\n") ? source + "\n" : source;
    const block = cls ? `${stub}}\n` : `class ${formName} is Form {\n${stub}}\n`;
    const next = base + block;
    const stubLine = lineCol(next, base.length).line + (cls ? 0 : 1);
    return { source: next, caret: { line: stubLine + 1, col: BODY_INDENT.length + 1 } };
  }
  const closeAt = cls.close;
  const lineStart = source.lastIndexOf("\n", closeAt - 1) + 1;
  const beforeBrace = source.slice(lineStart, closeAt);
  let insertAt: number;
  let text: string;
  if (beforeBrace.trim() === "") {
    // `}` on its own line: insert whole lines above it, a blank line
    // separating the new member from the previous one.
    insertAt = lineStart;
    const blank = cls.members.length > 0 ? "\n" : "";
    text = blank + stub;
  } else {
    // `class Form1 is Form {}` or `… }` sharing a line: break the brace out.
    insertAt = closeAt;
    const blank = cls.members.length > 0 ? "\n" : "";
    text = `\n${blank}${stub}`;
  }
  const next = source.slice(0, insertAt) + text + source.slice(insertAt);
  const headerLine = lineCol(next, insertAt + text.indexOf(header)).line;
  return { source: next, caret: { line: headerLine + 1, col: BODY_INDENT.length + 1 } };
}

/** `ensureMember` for an event handler (`button1_Click() { … }`). */
export function ensureHandler(
  source: string,
  formName: string,
  object: string,
  event: string,
  params: readonly string[] = [],
): CodeEdit {
  return ensureMember(source, formName, "method", handlerName(object, event), params);
}

/** Rename the form's class — a guarded edit of the `class` line only. */
export function renameFormClass(source: string, from: string, to: string): string {
  if (from === to) return source;
  const cls = findClass(outline(source), from);
  if (!cls) return source;
  return source.slice(0, cls.nameStart) + to + source.slice(cls.nameStart + from.length);
}

/** A control rename carries its handlers: every method DECLARATION on the
 *  form's class named `<from>_<Something>` becomes `<to>_<Something>`. Call
 *  sites and the control's own references are left alone (the live
 *  diagnostics flag them). */
export function renameHandlers(source: string, formName: string, from: string, to: string): string {
  if (from === to) return source;
  const cls = findClass(outline(source), formName);
  if (!cls) return source;
  const prefix = `${from}_`;
  // Instance methods carry no modifiers, so a member starts at its name.
  const edits = cls.members
    .filter(
      (m) => m.kind === "method" && m.name.startsWith(prefix) && source.startsWith(m.name, m.start),
    )
    .map((m) => m.start);
  let out = source;
  for (const at of edits.sort((a, b) => b - a))
    out = out.slice(0, at) + to + out.slice(at + from.length);
  return out;
}

// ── Procedure View ────────────────────────────────────────────────────────

export interface LineRange {
  readonly startLine: number;
  readonly endLine: number;
}

function splitLines(source: string): string[] {
  return source.split("\n");
}

/** The text of whole lines `startLine..endLine` (Procedure View's buffer). */
export function sliceProcedure(source: string, range: LineRange): string {
  return splitLines(source)
    .slice(range.startLine - 1, range.endLine)
    .join("\n");
}

/** Replace lines `startLine..endLine` with `text`; returns the new source and
 *  the range the text now occupies. */
export function spliceProcedure(
  source: string,
  range: LineRange,
  text: string,
): { source: string; range: LineRange } {
  const lines = splitLines(source);
  const replacement = splitLines(text);
  lines.splice(range.startLine - 1, range.endLine - range.startLine + 1, ...replacement);
  return {
    source: lines.join("\n"),
    range: { startLine: range.startLine, endLine: range.startLine + replacement.length - 1 },
  };
}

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

// ── The Code tab's Object / Procedure dropdowns ─────────────────────────────

/** The Object dropdown's first entry: procedures no event reaches. */
export const GENERAL = "(General)";
/** The Procedure dropdown's first entry under (General): above the first
 *  procedure (VB6's declarations section). */
export const DECLARATIONS = "(Declarations)";

export interface DropdownOption {
  readonly value: string;
  readonly label: string;
  /** Marks an event whose handler exists (VB6 shows those in bold). */
  readonly defined?: boolean;
}

export function objectOptions(objects: readonly EventObject[]): DropdownOption[] {
  return [
    { value: GENERAL, label: GENERAL },
    ...objects.map((o) => ({ value: o.name, label: o.name })),
  ];
}

/** Procedures for one Object entry: its events (marked when handled), or —
 *  under (General) — the declarations and every procedure no event reaches,
 *  keyed by signature so overloads stay distinct. */
export function procedureOptions(
  o: Outline,
  formName: string,
  objects: readonly EventObject[],
  object: string,
): DropdownOption[] {
  if (object === GENERAL)
    return [
      { value: DECLARATIONS, label: DECLARATIONS },
      ...generalMembers(o, formName, objects).map((m) => ({
        value: m.signature,
        label: m.kind === "static" ? `static ${m.signature}` : m.signature,
      })),
    ];
  const target = objects.find((x) => x.name === object);
  if (!target) return [];
  const handlers = handlersFor(o, formName, objects);
  return target.events.map((event) => ({
    value: event,
    label: event,
    defined: handlers.has(handlerName(object, event)),
  }));
}

/** What the dropdowns show for the caret on `line`. */
export function dropdownsAt(
  o: Outline,
  formName: string,
  objects: readonly EventObject[],
  line: number,
): { object: string; procedure: string } {
  const hit = memberAt(o, line);
  if (hit && hit.cls.name === formName) {
    const handler = handlersFor(o, formName, objects).get(hit.member.name);
    if (handler?.member === hit.member) return { object: handler.object, procedure: handler.event };
    return { object: GENERAL, procedure: hit.member.signature };
  }
  return { object: GENERAL, procedure: DECLARATIONS };
}

/** A (General) member by its signature. */
export function generalMemberBySignature(
  o: Outline,
  formName: string,
  signature: string,
): OutlineMember | null {
  return findClass(o, formName)?.members.find((m) => m.signature === signature) ?? null;
}
