// Wrench code model — pure, bun-tested, no DOM/VFS at load.
//
// One Wren text per form. Everything the Code tab and the runtime need to know
// about that text comes from `outline()` (the shared Wren outline,
// js/wren/outline.ts, which every editor that shows Wren reads): each class
// and its members. This file adds what Wrench makes of it — handlers,
// procedures, the dropdowns.
//
// Line numbers are 1-BASED throughout (Wren's error lines, CodeEditor's
// diagnostics and selections). Handlers are instance methods named
// `<Object>_<Event>` on the form's class; `Form_Load` names the form itself,
// as in VB6 — never `Form1_Load`.

import {
  findClass,
  memberAt,
  outline,
  tokenize,
  type Outline,
  type OutlineMember,
} from "../wren/outline.ts";

export {
  findClass,
  memberAt,
  outline,
  separatorLines,
  tokenize,
  type MemberKind,
  type Outline,
  type OutlineClass,
  type OutlineMember,
  type Token,
  type TokenKind,
} from "../wren/outline.ts";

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
