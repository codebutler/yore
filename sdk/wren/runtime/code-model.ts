import { propertyAt } from "../../std/record.ts";
// Wrench code model — pure, bun-tested, no DOM/VFS at load.
//
// One Wren text per form. Everything the Code tab and the runtime need to know
// about that text comes from `outline()` (the shared Wren outline,
// sdk/wren/outline.ts, which every editor that shows Wren reads): each class
// and its members. This file adds what Wrench makes of it — handlers,
// procedures, the dropdowns.
//
// Line numbers are 1-BASED throughout (Wren's error lines, CodeEditor's
// diagnostics and selections). A handler is an instance method of the form's
// class that the project file wires an event to; its name means nothing.

import { findClass, memberAt, outline, type Outline, type OutlineMember } from "../outline.ts";
import {
  ensureMember as ensureClassMember,
  type CodeEdit,
  type ProcedureKind,
} from "../members.ts";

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
} from "../outline.ts";

// ── Handlers ──────────────────────────────────────────────────────────────
// An event runs the method the project file wires it to (a control's or the
// form's `handlers:`, a command's `handler:`). A method's name means
// nothing: the wiring is the only thing that makes a method a handler.

/** The Object dropdown's and the event list's word for the window itself. */
export const FORM_OBJECT = "Window";

/** An object code can handle events of: the form (FORM_OBJECT), a control,
 *  or a named command. */
export interface EventObject {
  readonly name: string;
  /** The form itself. */
  readonly own?: boolean;
  readonly events: readonly string[];
  /** Each wired event's method. */
  readonly wired: Readonly<Record<string, string>>;
  /** Each event's handler parameter type as a stub writes it
   *  (`PressSample(of Button)`); null: the event passes nothing typed. */
  readonly samples: Readonly<Record<string, string | null>>;
  /** The parameters a handler may declare after the event, as a stub writes
   *  them (`item as Todo`, `index as Num`): a Repeater row's control (F16
   *  § 6.4). Absent: the event alone. */
  readonly extra?: readonly string[];
}

export interface Handler {
  readonly object: string;
  readonly event: string;
  readonly member: OutlineMember;
}

/** The wired methods the form's class declares, by name: the object and
 *  event of the first one wired to each (one method may handle several).
 *  Any arity counts: the runtime passes an event's value to a handler that
 *  declares a parameter, and nothing to one that declares none. */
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
      const name = propertyAt(object.wired, event);
      if (name === undefined || out.has(name)) continue;
      const member = cls.members.find((m) => m.kind === "method" && m.name === name);
      if (member) out.set(name, { object: object.name, event, member });
    }
  return out;
}

/** Members of the form's class that handle no event — the "(General)"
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

/** The name Wrench suggests for a new handler: the object and the event
 *  (`addButtonClick`, `formLoad`). Only a suggestion — the user may call it
 *  anything, and nothing reads it. */
export function suggestedHandlerName(object: string, event: string): string {
  return `${object.charAt(0).toLowerCase()}${object.slice(1)}${event}`;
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

// ── Edits ─────────────────────────────────────────────────────────────────
// Inserting a member is shared by every Wren editor (sdk/wren/members.ts: the
// language service's Generate Event Handler uses it too); a form's class
// that has gone missing comes back as `class <Form> is Form`.

export {
  handlerParams,
  memberHeader,
  type Caret,
  type CodeEdit,
  type ProcedureKind,
} from "../members.ts";

/** Insert `header { … }` into the form's class, or find it (members.ts). */
export function ensureMember(
  source: string,
  formName: string,
  kind: ProcedureKind,
  name: string,
  params: readonly string[] = [],
): CodeEdit {
  return ensureClassMember(source, formName, kind, name, params, "Window");
}

/** Rename the form's class — a guarded edit of the `class` line only. */
export function renameFormClass(source: string, from: string, to: string): string {
  if (from === to) return source;
  const cls = findClass(outline(source), from);
  if (!cls) return source;
  return source.slice(0, cls.nameStart) + to + source.slice(cls.nameStart + from.length);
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
  return target.events.map((event) => {
    const method = propertyAt(target.wired, event);
    return {
      value: event,
      label: method ? `${event} — ${method}` : event,
      defined: method !== undefined && handlers.has(method),
    };
  });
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
