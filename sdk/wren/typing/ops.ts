// What the language service asks of a Type (docs/superpowers/plans/
// 2026-09-29-wren-type-hints.md, slice T5c): which classes answer a member
// sent to it, what a subscript or a `for` gives, how a hover spells it, and
// a member's declared type seen from a receiver with type arguments.
// Pure over ./model.ts and a TypeEnv.
//
// Two rules the whole service follows, decided here once:
// - `Null` is dropped before a member is looked up: `find() as Contact or
//   Null` completes Contact's members. `possibly-null` is T8's, with
//   narrowing (§ 3.6).
// - A refinement is its class at lookup: an `Int` has Num's members, a
//   `FilePath` String's; a `Printable` is any value and has none it can promise.

import { ANY, cls, nonNull, union, type Type } from "./model.ts";
import { asAncestor, classBindings, instantiate, substitute, type TypeEnv } from "./members.ts";

const REFINED: Readonly<Record<string, string | null>> = {
  Int: "Num",
  FilePath: "String",
  Bytes: "String",
  Printable: null,
};

/** Which argument a subscript gives, by class, nearest first: a Map is
 *  also a Sequence (of its entries), and its subscript is its value. */
const ELEMENT_ARG: Readonly<Record<string, number>> = { Map: 1, List: 0, Range: 0, Sequence: 0 };

/** A type as the class whose members it answers with, or null when there is
 *  no one class: Null dropped, a refinement its class, a literal its
 *  class, a record a Map, a block a Fn. A union stays a union of these
 *  (its members are what every alternative has); `Any`, a type parameter
 *  and `Printable` answer with nothing certain. */
export function receiver(type: Type): Type | null {
  const t = nonNull(type);
  if (!t) return null;
  switch (t.kind) {
    case "class": {
      if (t.static || t.args?.length || !(t.name in REFINED)) return t;
      const as = REFINED[t.name];
      return as ? cls(as) : null;
    }
    case "literal":
      return cls(typeof t.value === "string" ? "String" : "Num");
    case "record":
      return cls("Map");
    case "fn":
      return cls("Fn");
    case "union": {
      const parts = t.of.map(receiver);
      if (parts.some((p) => !p)) return null;
      return union(...(parts as Type[]));
    }
    default:
      return null;
  }
}

/** The classes a member sent to `type` is looked up in: one, or each
 *  alternative's; null when any alternative has none. */
export function receiverClasses(type: Type): { name: string; static: boolean }[] | null {
  const r = receiver(type);
  if (!r) return null;
  const all = r.kind === "union" ? r.of : [r];
  const out: { name: string; static: boolean }[] = [];
  for (const t of all) {
    if (t.kind !== "class") return null;
    out.push({ name: t.name, static: !!t.static });
  }
  return out;
}

/** The one class a type answers with (Null dropped), or undefined. */
export function className(type: Type): string | undefined {
  const classes = receiverClasses(type);
  return classes?.length === 1 ? classes[0]!.name : undefined;
}

/** Whether it is a class itself (`Contacts` in `Contacts.load()`), not an
 *  instance. */
export function isStaticType(type: Type): boolean {
  return type.kind === "class" && !!type.static;
}

/** What `x[i]` gives: a List's, Sequence's or Range's element, a Map's
 *  value — through the ancestors, so a `SortedList(of Edit)` gives Edit. */
export function subscriptElement(type: Type, env: TypeEnv): Type | undefined {
  const r = receiver(type);
  if (!r || r.kind !== "class" || r.static) return undefined;
  for (const [name, at] of Object.entries(ELEMENT_ARG)) {
    const found = asAncestor(r, name, env);
    if (found?.kind !== "class") continue;
    // The nearest one decides: a Map of unknown values says nothing, even
    // though it is also a Sequence of entries.
    const arg = found.args?.[at];
    return arg && arg.kind !== "any" ? known(arg) : undefined;
  }
  return undefined;
}

/** What iterating gives (`for (x in …)`, a Sequence block's parameter):
 *  the Sequence it is's element (core.wren: a Map is a `Sequence(of
 *  MapEntry(of K, V))`, a String one of Strings); else a Map's entries are
 *  MapEntries and anything else's, its element. */
export function iterated(type: Type, env: TypeEnv): Type | undefined {
  const r = receiver(type);
  if (!r || r.kind !== "class" || r.static) return undefined;
  const seq = asAncestor(r, "Sequence", env);
  const element = seq?.kind === "class" ? seq.args?.[0] : undefined;
  if (element && element.kind !== "any") return known(element);
  if (asAncestor(r, "Map", env)) return cls("MapEntry");
  return subscriptElement(r, env);
}

/** A class whose arguments say nothing (all `Any`, what omitted ones
 *  are) as the bare class, all the way down: a bare Map's entries are
 *  `MapEntry`, not `MapEntry(of Any, Any)`, and its keys a `Sequence`. */
export function known(type: Type): Type {
  switch (type.kind) {
    case "class": {
      if (!type.args?.length) return type;
      const args = type.args.map(known);
      if (args.every((a) => a.kind === "any")) return type.static ? type : cls(type.name);
      return { ...type, args };
    }
    case "union":
      return union(...type.of.map(known));
    case "fn": {
      const params = type.params.map(known);
      return type.returns
        ? { kind: "fn", params, returns: known(type.returns) }
        : { kind: "fn", params };
    }
    default:
      return type;
  }
}

/** A member's declared type as a receiver sees it: the owner class's type
 *  parameters replaced by the receiver's arguments (an omitted one is its
 *  bound, or `Any`). `PressSample(of Button)`'s `source` (declared `T`) is a
 *  Button. A parameter left unresolved stays a `param`. */
export function asSeenFrom(declared: Type, receiverType: Type, owner: string, env: TypeEnv): Type {
  // Nearly every declared type names no type parameter: nothing to do, and
  // no ancestor walk (completion asks this for every row of every class).
  if (!mentionsParam(declared)) return declared;
  const r = receiver(receiverType);
  if (!r || r.kind !== "class" || r.static) return declared;
  const at = asAncestor(r, owner, env);
  if (!at) return declared;
  return known(substitute(declared, classBindings(at, env)));
}

/** Whether a type names a type parameter anywhere in it. */
function mentionsParam(type: Type): boolean {
  switch (type.kind) {
    case "param":
      return true;
    case "class":
      return !!type.args?.some(mentionsParam);
    case "union":
      return type.of.some(mentionsParam);
    case "fn":
      return type.params.some(mentionsParam) || (!!type.returns && mentionsParam(type.returns));
    case "record":
      return Object.values(type.fields).some((f) => mentionsParam(f.type));
    default:
      return false;
  }
}

/** A type parameter's bound, where one is declared; else Any. */
export function boundOf(name: string, className: string, env: TypeEnv): Type {
  const p = env.classDecl(className)?.params?.find((x) => x.name === name);
  return p?.bound ?? ANY;
}

/** How hover, signature labels and completion details spell a type:
 *  `List<Contact>`, `Map<Contact>` (a Map by its value), `Button | Label`.
 *  (T7 switches this to the annotation notation.) */
export function label(type: Type): string {
  switch (type.kind) {
    case "class": {
      // A Map is spelled by its value, as a subscript gives it (`Map<Contact>`).
      const args = type.name === "Map" && type.args?.length === 2 ? [type.args[1]!] : type.args;
      return args?.length ? `${type.name}<${args.map(label).join(", ")}>` : type.name;
    }
    case "union":
      return type.of.map(label).join(" | ");
    case "literal":
      return JSON.stringify(type.value);
    case "record":
      return type.name ?? "Map";
    case "fn":
      return "Fn";
    case "param":
      return type.name;
    case "any":
      return "Any";
  }
}

/** A type with its string/number literals widened to their class
 *  (`"bold" | "italic"` → `String`), for labels that only name the class
 *  (inlay hints): a union whose members widen to one class is that class. */
export function widenLiterals(type: Type): Type {
  switch (type.kind) {
    case "literal":
      return { kind: "class", name: typeof type.value === "number" ? "Num" : "String" };
    case "union": {
      const of = type.of.map(widenLiterals);
      const first = of[0];
      if (first && of.every((t) => label(t) === label(first))) return first;
      return { kind: "union", of };
    }
    case "class":
      return type.args?.length ? { ...type, args: type.args.map(widenLiterals) } : type;
    default:
      return type;
  }
}

/** Every argument filled in (a bare `PressSample` is its bound's). */
export function complete(type: Type, env: TypeEnv): Type {
  return type.kind === "class" ? instantiate(type, env) : type;
}
