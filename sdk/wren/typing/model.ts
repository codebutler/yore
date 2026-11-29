import { defined as checkedInvariant } from "../invariants.ts";
import { propertyAt } from "../../std/record.ts";
// The Wren type model (docs/superpowers/plans/2026-09-29-wren-type-hints.md
// § 3) — pure, headless, bun-tested. One closed union describes every type
// the editor can know: a class (with type arguments), a union, a literal, a
// record (a Map with known string keys), a function, a type parameter, and
// `Any`. The language service, the bindings (./binding.ts) and the notation
// (./parse.ts, ./print.ts) all speak it, so a type written in the source, a
// type generated from TypeScript and a type shown on hover are one thing.
//
// An expression has a Type or it has none: there are no tiers and no
// confidence. `Null` is a class, and a value that may be null is a union
// with it (`Contact or Null`). `Int`, `FilePath`, `Printable` and `Bytes` are
// refinement names (§ 3.7): class-shaped, but checked as Num, String, Any
// and String (./assign.ts).

/** One field of a record: `phone as String or Null`. */
export interface Field {
  readonly type: Type;
  /** The key may be missing (a descriptor's optional field). */
  readonly optional?: true;
}

export type Type =
  /** A class, with its type arguments when written (`List(of Item)`);
   *  `static` is the class object itself (`Button` as a value). */
  | {
      readonly kind: "class";
      readonly name: string;
      readonly args?: readonly Type[];
      readonly static?: true;
    }
  /** One of several types; never nested, never one member, no duplicates. */
  | { readonly kind: "union"; readonly of: readonly Type[] }
  /** One exact value: `"left"`, `3`. */
  | { readonly kind: "literal"; readonly value: string | number }
  /** A Map with known string keys; named when a `record` declared it. */
  | {
      readonly kind: "record";
      readonly name?: string;
      readonly fields: Readonly<Record<string, Field>>;
    }
  /** A block: its parameters' types, and its result when declared
   *  (`Fn(Item) as Bool`; absent: not said). */
  | { readonly kind: "fn"; readonly params: readonly Type[]; readonly returns?: Type }
  /** A type parameter inside a generic declaration: `T`. */
  | { readonly kind: "param"; readonly name: string }
  /** Anything: written deliberately (`Any`), and what JSON and Prefs give. */
  | { readonly kind: "any" };

/** The names the notation gives meaning without a class (§ 3.7). */
export const REFINEMENTS: Readonly<Record<string, string | null>> = {
  Int: "Num",
  FilePath: "String",
  Bytes: "String",
  Printable: null,
};

/** The notation's own names, which are no class: `Any` and the
 *  refinements. No class anywhere may be called one of them — in an
 *  annotation the name would mean this, not the class (T5c's `Path`, T6's
 *  `Text`) — which the generator and `typing/reserved.test.ts` enforce. */
export const RESERVED_TYPE_NAMES: ReadonlySet<string> = new Set([
  "Any",
  ...Object.keys(REFINEMENTS),
]);

export const ANY: Type = { kind: "any" };
export const NULL: Type = { kind: "class", name: "Null" };

export function cls(name: string, args?: readonly Type[]): Type {
  return args && args.length ? { kind: "class", name, args } : { kind: "class", name };
}

/** The class itself as a value: `Contacts` in `Contacts.load()`. */
export function classObject(name: string): Type {
  return { kind: "class", name, static: true };
}

export function literal(value: string | number): Type {
  return { kind: "literal", value };
}

export function fn(params: readonly Type[], returns?: Type): Type {
  return returns ? { kind: "fn", params, returns } : { kind: "fn", params };
}

export function param(name: string): Type {
  return { kind: "param", name };
}

export function record(fields: Readonly<Record<string, Field>>, name?: string): Type {
  return name ? { kind: "record", name, fields } : { kind: "record", fields };
}

/** Two types written the same way. */
export function sameType(a: Type, b: Type): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "class": {
      const o = b as typeof a;
      return a.name === o.name && !!a.static === !!o.static && sameList(a.args ?? [], o.args ?? []);
    }
    case "union": {
      const o = b as typeof a;
      return a.of.length === o.of.length && a.of.every((x) => o.of.some((y) => sameType(x, y)));
    }
    case "literal":
      return a.value === (b as typeof a).value;
    case "record": {
      const o = b as typeof a;
      if (a.name !== undefined || o.name !== undefined) return a.name === o.name;
      const keys = Object.keys(a.fields);
      return (
        keys.length === Object.keys(o.fields).length &&
        keys.every((k) => {
          const f = propertyAt(o.fields, k);
          return (
            !!f &&
            !!f.optional === !!checkedInvariant(a.fields[k], "required a.fields[k]").optional &&
            sameType(f.type, checkedInvariant(a.fields[k], "required a.fields[k]").type)
          );
        })
      );
    }
    case "fn": {
      const o = b as typeof a;
      if (!sameList(a.params, o.params)) return false;
      if (!a.returns || !o.returns) return !a.returns && !o.returns;
      return sameType(a.returns, o.returns);
    }
    case "param":
      return a.name === (b as typeof a).name;
    case "any":
      return true;
  }
}

function sameList(a: readonly Type[], b: readonly Type[]): boolean {
  return (
    a.length === b.length && a.every((x, i) => sameType(x, checkedInvariant(b[i], "required b[i]")))
  );
}

/** `a or b or …`: nested unions flattened, duplicates dropped, one member
 *  alone is itself, and `Any` among them is `Any`. A union of nothing is
 *  not a type: it throws. */
export function union(...types: readonly Type[]): Type {
  if (types.length === 0) throw new Error("a union needs at least one type");
  const out: Type[] = [];
  const add = (t: Type) => {
    if (t.kind === "union") for (const x of t.of) add(x);
    else if (!out.some((x) => sameType(x, t))) out.push(t);
  };
  for (const t of types) add(t);
  if (out.some((t) => t.kind === "any")) return ANY;
  if (out.length === 1) return checkedInvariant(out[0], "required out[0]");
  return { kind: "union", of: out };
}

/** `t or Null`. */
export function nullable(t: Type): Type {
  return union(t, NULL);
}

/** `t` without `Null` (what a `!= null` guard leaves), or null when nothing
 *  is left. */
export function nonNull(t: Type): Type | null {
  if (t.kind === "class" && t.name === "Null" && !t.static) return null;
  if (t.kind !== "union") return t;
  const rest = t.of.filter((x) => !(x.kind === "class" && x.name === "Null" && !x.static));
  return rest.length ? union(...rest) : null;
}

/** Whether a value of `t` may be null. */
export function mayBeNull(t: Type): boolean {
  if (t.kind === "any") return true;
  if (t.kind === "class") return t.name === "Null" && !t.static;
  return t.kind === "union" && t.of.some(mayBeNull);
}
