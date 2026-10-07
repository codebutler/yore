// A member's head in the annotation notation (docs/superpowers/plans/
// 2026-09-29-wren-type-hints.md § 6.3, slice T7): the one spelling signature
// help, hover and the declaration view share, so what the editor shows is
// what a program could write. `find(name as String) as Contact or Null`,
// `count as Num`, `[index as Num]=(value as T)`, `map(of U)(fn as Fn(T) as
// U) as Sequence(of U)`. Pure.

import { printType } from "../typing/print.ts";
import type { LangMember, Type } from "./types.ts";

export interface HeadOptions {
  /** Each type as the reader sees it (a receiver's arguments substituted). */
  readonly seen?: (type: Type) => Type;
  /** The result to print, when it is not the member's own (an override's). */
  readonly returns?: Type;
  /** Print a CONSTRUCTOR's result too (`new(text as String) as Button`).
   *  Hover, signature help and the completion list say what a call makes;
   *  the declaration view cannot — the fork's grammar refuses `as` on a
   *  `construct` ("A constructor cannot have a return type"), and that view
   *  must stay Wren a program could write. */
  readonly constructorResult?: boolean;
}

/** Without `static`/`construct`: the callers place those. */
export function memberHead(m: LangMember, opts: HeadOptions = {}): string {
  const seen = opts.seen ?? ((t: Type) => t);
  const params = (m.params ?? []).map((p) =>
    p.type ? `${p.name} as ${printType(seen(p.type))}` : p.name,
  );
  const typeParams = m.typeParams?.length
    ? `(of ${m.typeParams.map((p) => (p.bound ? `${p.name} as ${printType(p.bound)}` : p.name)).join(", ")})`
    : "";
  const display = m.display.replace(/^(static|construct) /, "");
  const called = /^[^([]*\(/.test(display) || m.kind === "setter";
  const head =
    m.name === "[]="
      ? `[${params.slice(0, -1).join(", ")}]=(${params.at(-1) ?? "value"})`
      : m.name === "[]"
        ? `[${params.join(", ")}]`
        : m.kind === "setter"
          ? `${m.name.replace(/=$/, "")}=(${params[0] ?? "value"})`
          : called
            ? `${m.name}${typeParams}(${params.join(", ")})`
            : m.name;
  const returns = opts.returns ?? m.returns;
  const shown =
    returns &&
    m.kind !== "setter" &&
    m.name !== "[]=" &&
    (m.kind !== "constructor" || opts.constructorResult)
      ? ` as ${printType(seen(returns))}`
      : "";
  return `${head}${shown}`;
}
