// Adding a member to a Wren class — pure, bun-tested (members.test.ts). A
// new handler stub, a procedure, an extracted method: every editor inserts
// members the same way, a blank line from the one before, two-space member
// indent and four-space body, and the caret goes inside the body. Wrench's
// Code tab (wrench-runtime/code-model.ts) and the language service's Generate
// Event Handler share it.

import { findClass, outline, type OutlineMember } from "./outline.ts";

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

/** A handler's parameter list as a stub writes it: the event, typed with
 *  the class it is (`e as PressSample(of Button)`), or bare when the event
 *  passes nothing typed — then whatever else the event passes (`item as
 *  Todo`, `index as Num` for a Repeater row's control). */
export function handlerParams(sample: string | null, extra: readonly string[] = []): string[] {
  return [sample ? `e as ${sample}` : "e", ...extra];
}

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

/** Insert `header { … }` into class `className`, or find it. Idempotent: a
 *  member with the same name and kind is reused. Re-creates the class shell
 *  (`class <Name> is <superclass>`) when it is missing. */
export function ensureMember(
  source: string,
  className: string,
  kind: ProcedureKind,
  name: string,
  params: readonly string[] = [],
  superclass: string | null = null,
): CodeEdit {
  const o = outline(source);
  const cls = findClass(o, className);
  const memberName = kind === "setter" ? `${name}=` : name;
  const existing = cls?.members.find((m) => m.name === memberName && m.kind === kind);
  if (existing) return { source, caret: caretIn(source, existing) };

  const header = memberHeader(kind, name, params);
  const stub = `${MEMBER_INDENT}${header} {\n${BODY_INDENT}\n${MEMBER_INDENT}}\n`;
  if (!cls || cls.close === null) {
    // No class (deleted) or one that never closed: append a shell that
    // carries the member. An unclosed class gets only the member + `}`.
    const base = source.length && !source.endsWith("\n") ? source + "\n" : source;
    const block = cls
      ? `${stub}}\n`
      : `class ${className}${superclass ? ` is ${superclass}` : ""} {\n${stub}}\n`;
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
    // `class Window1 is Window {}` or `… }` sharing a line: break the brace out.
    insertAt = closeAt;
    const blank = cls.members.length > 0 ? "\n" : "";
    text = `\n${blank}${stub}`;
  }
  const next = source.slice(0, insertAt) + text + source.slice(insertAt);
  const headerLine = lineCol(next, insertAt + text.indexOf(header)).line;
  return { source: next, caret: { line: headerLine + 1, col: BODY_INDENT.length + 1 } };
}
