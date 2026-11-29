// A library class, or a record, as body-less annotated Wren (docs/superpowers/
// plans/2026-09-29-wren-type-hints.md § 6.3): what a declaration tab shows
// (the service's `declaration`) and what docs/wren/declarations/ holds (T9b,
// sdk/wren/declarations-document.ts). One printer, so the two cannot
// disagree. Pure.

import { printType } from "../typing/print.ts";
import { memberHead } from "./heads.ts";
import type { LangClass, LangMember, Type } from "./types.ts";

/** `text` as `//` comment lines, wrapped at 78 columns. */
export function commentLines(text: string, indent: string): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && indent.length + 3 + line.length + 1 + word.length > 78) {
      out.push(`${indent}// ${line}`);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(`${indent}// ${line}`);
  return out;
}

export interface ClassSource {
  readonly lines: readonly string[];
  /** Each member's head line (0-based, into `lines`), by `static name` or `name`. */
  readonly at: ReadonlyMap<string, number>;
}

const memberId = (m: LangMember): string =>
  `${m.isStatic || m.kind === "constructor" ? "static " : ""}${m.name}`;

/** The members a declaration writes, in its order: constructors, statics,
 *  then the rest, each overload once (`sort()`, `sort(comparer)`). */
export function declaredMembers(cls: LangClass): LangMember[] {
  const rank = (m: LangMember) => (m.kind === "constructor" ? 0 : m.isStatic ? 1 : 2);
  const written = new Set<string>();
  return [...cls.members]
    .sort((a, b) => rank(a) - rank(b))
    .filter((m) => {
      const overload = `${memberId(m)}/${m.kind}/${String(m.params?.length ?? 0)}`;
      if (written.has(overload)) return false;
      written.add(overload);
      return true;
    });
}

/** What a fluent method of `cls` gives back: the receiver, as its type. */
export function fluentResult(cls: LangClass): Type {
  return cls.typeParams?.length
    ? {
        kind: "class",
        name: cls.name,
        args: cls.typeParams.map((p) => ({ kind: "param", name: p.name }) as Type),
      }
    : { kind: "class", name: cls.name };
}

/** A class: its description, then `class Name(of T) is Base(of T) {`, then
 *  each member's typed head (every overload its own) under its description. */
export function classSource(cls: LangClass): ClassSource {
  const lines: string[] = [];
  if (cls.description) lines.push(...commentLines(cls.description, ""));
  const own = cls.typeParams?.length
    ? `(of ${cls.typeParams.map((p) => (p.bound ? `${p.name} as ${printType(p.bound)}` : p.name)).join(", ")})`
    : "";
  const lineage = cls.superclassType
    ? ` is ${printType(cls.superclassType)}`
    : cls.superclass && cls.superclass !== "Object"
      ? ` is ${cls.superclass}`
      : "";
  lines.push(`class ${cls.name}${own}${lineage} {`);
  const at = new Map<string, number>();
  let first = true;
  for (const m of declaredMembers(cls)) {
    const id = memberId(m);
    if (!first) lines.push("");
    first = false;
    if (m.description) lines.push(...commentLines(m.description, "  "));
    // The head as a program would write it; a "(read-only)" note rides
    // on its line as a comment.
    const typed = m.typed?.replace(/ \(read-only\)$/, "");
    const readOnlyNote = typed !== undefined && typed !== m.typed;
    if (!at.has(id)) at.set(id, lines.length);
    // A fluent method gives back its receiver (`moveTo(x, y) as Path`):
    // the descriptor's `returns` is the property it sets, not the call's.
    const head =
      (typed ?? memberHead(m)).replace(/^(static|construct) /, "") +
      (m.fluent && m.kind === "method" ? ` as ${printType(fluentResult(cls))}` : "");
    const display =
      m.kind === "constructor" ? `construct ${head}` : m.isStatic ? `static ${head}` : head;
    lines.push(`  ${display}${readOnlyNote ? " // read-only" : ""}`);
  }
  lines.push("}");
  return { lines, at };
}

/** A named record: `record Name {`, one field a line, `}`. A field that may
 *  be missing is written `or Null` (the record's rule for an optional key). */
export function recordSource(record: Type & { kind: "record" }): string[] {
  const lines = [`record ${String(record.name)} {`];
  for (const [name, field] of Object.entries(record.fields))
    lines.push(`  ${name} as ${printType(field.type)}`);
  lines.push("}");
  return lines;
}
