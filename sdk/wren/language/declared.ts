// The types a Wren source declares, read from its annotations (docs/
// superpowers/plans/2026-09-29-wren-type-hints.md § 3.4, slice T6): a
// class's type parameters and superclass, and each member's parameter types,
// result and own type parameters, keyed by Wren's signature (`add(_)`,
// `static new(_)`, `[_]=(_)`). The program's classes, the core's
// declaration file (sdk/wren/typing/core.wren) and the library modules
// written in Wren (std/signal) are all read this way. Pure.

import { outline, type OutlineClass, type OutlineMember } from "../outline.ts";
import { parseType } from "../typing/parse.ts";
import type { TypeParam } from "../typing/members.ts";
import type { Type } from "../typing/model.ts";

/** An annotation's type, with the type parameters in scope. */
export function annotationType(
  text: string,
  typeParams: ReadonlySet<string> = new Set(),
  named?: Named,
): Type | undefined {
  return parseType(text, { typeParams, ...(named ? { named } : {}) }) ?? undefined;
}

/** A name a type position may mean other than a class: a record the
 *  program declares (T9) — `record Contact { … }` makes `as Contact` a
 *  record type, named, whose fields are looked up by that name. */
export type Named = (name: string) => Type | null;

/** The type parameters in scope in a member: its class's (for instance
 *  members and constructors, which make an instance) and its own. */
export function typeParamsIn(
  cls: OutlineClass | null | undefined,
  m: OutlineMember | null | undefined,
): Set<string> {
  const names = new Set<string>();
  if (cls && (!m?.isStatic || m.kind === "constructor"))
    for (const p of cls.typeParams) names.add(p.name);
  for (const p of m?.typeParams ?? []) names.add(p.name);
  return names;
}

/** Declared type parameters with their bounds, read with `scope` in scope. */
function typeParamsOf(
  params: OutlineClass["typeParams"],
  scope: ReadonlySet<string>,
  named?: Named,
): TypeParam[] {
  return params.map((p) => {
    const bound = p.bound ? annotationType(p.bound.text, scope, named) : undefined;
    return bound ? { name: p.name, bound } : { name: p.name };
  });
}

/** A class's own type parameters and superclass as written. */
export function classTypes(
  cls: OutlineClass,
  named?: Named,
): {
  typeParams: TypeParam[];
  superclassType?: Type;
} {
  const own = typeParamsIn(cls, null);
  const superclassType = cls.superclassType
    ? annotationType(cls.superclassType.text, own, named)
    : undefined;
  return {
    typeParams: typeParamsOf(cls.typeParams, own, named),
    ...(superclassType ? { superclassType } : {}),
  };
}

export interface DeclaredMember {
  /** Each parameter's declared type, by position (undefined: none). */
  readonly params: readonly (Type | undefined)[];
  readonly returns?: Type;
  /** A generic method's own parameters: `map(of U)(fn)`. */
  readonly typeParams?: readonly TypeParam[];
}

/** A member's types as written. */
export function memberTypes(cls: OutlineClass, m: OutlineMember, named?: Named): DeclaredMember {
  const scope = typeParamsIn(cls, m);
  const returns = m.returns ? annotationType(m.returns.text, scope, named) : undefined;
  const typeParams = typeParamsOf(m.typeParams, scope, named);
  return {
    params: m.parameters.map((p) =>
      p.type ? annotationType(p.type.text, scope, named) : undefined,
    ),
    ...(returns ? { returns } : {}),
    ...(typeParams.length ? { typeParams } : {}),
  };
}

/** Wren's signature for an outlined member, spelled as sdk/wren/reference.ts
 *  spells the VM's (a constructor is `static new(_)`). */
export function outlineSignature(m: OutlineMember): string {
  const n = m.params.length;
  const holes = (k: number) => Array.from({ length: Math.max(k, 0) }, () => "_").join(",");
  const body =
    m.name === "[]="
      ? `[${holes(n - 1)}]=(_)`
      : m.name === "[]"
        ? `[${holes(n)}]`
        : m.parens
          ? `${m.name}(${holes(n)})`
          : m.name;
  return (m.isStatic || m.kind === "constructor" ? "static " : "") + body;
}

export interface DeclaredClass {
  readonly typeParams: readonly TypeParam[];
  readonly superclass: string | null;
  readonly superclassType?: Type;
  /** By signature: `add(_)`, `static new(_)`, `count`. */
  readonly members: ReadonlyMap<string, DeclaredMember>;
}

/** Every class a source declares, with its types. */
export function declaredTypes(source: string): Map<string, DeclaredClass> {
  const out = new Map<string, DeclaredClass>();
  for (const cls of outline(source).classes) {
    const members = new Map<string, DeclaredMember>();
    for (const m of cls.members) members.set(outlineSignature(m), memberTypes(cls, m));
    out.set(cls.name, { ...classTypes(cls), superclass: cls.superclass ?? null, members });
  }
  return out;
}
