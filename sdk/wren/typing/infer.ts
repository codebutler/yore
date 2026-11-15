import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// Inferring type arguments at a call (docs/superpowers/plans/
// 2026-09-29-wren-type-hints.md § 3.4, slice T6). Types are never written in
// an expression, so a generic's arguments come from what it is given:
// `Signal.new(0)` is a `Signal(of Num)` because `new(initial as T)` was
// passed a Num, and `names.map {|n| n.count }` is a `Sequence(of Num)`
// because `map(of U)(fn as Fn(T) as U)` was given a block whose result is a
// Num. Pure over ./model.ts and a TypeEnv.
//
// Only what is certain binds (§ 3.8). A parameter two arguments disagree on
// binds nothing, and so does one given `Any`; what is left unbound becomes
// its bound (or `Any`) through `close`, so a bare `U` never reaches a hover.

import { nonNull, sameType, union, type Type } from "./model.ts";
import {
  asAncestor,
  defaultArgument,
  substitute,
  type TypeEnv,
  type TypeParam,
} from "./members.ts";
import { known } from "./ops.ts";

/** What each of a call's type parameters was found to be. */
export class Bindings {
  readonly #found = new Map<string, Type>();
  readonly #conflicts = new Set<string>();
  constructor(readonly params: ReadonlySet<string>) {}
  /** Binds `name` to `type`; a second, different answer unbinds it. */
  bind(name: string, type: Type): void {
    if (this.#conflicts.has(name)) return;
    const had = this.#found.get(name);
    if (!had) this.#found.set(name, type);
    else if (!sameType(had, type)) {
      this.#found.delete(name);
      this.#conflicts.add(name);
    }
  }
  get(name: string): Type | undefined {
    return this.#found.get(name);
  }
  /** Every parameter bound so far. */
  get map(): ReadonlyMap<string, Type> {
    return this.#found;
  }
}

/** A literal's class: `"a"` gives String, `3` gives Num. */
function widen(type: Type): Type {
  if (type.kind === "literal")
    return { kind: "class", name: typeof type.value === "string" ? "String" : "Num" };
  if (type.kind === "union") return union(...type.of.map(widen));
  return type;
}

/** Match a declared type against the type of what was passed, binding the
 *  parameters it names in `into`. An argument that does not fit binds
 *  nothing (a checker reports it; inference only says what is certain). */
export function unify(declared: Type, actual: Type, into: Bindings, env: TypeEnv): void {
  if (actual.kind === "any") return;
  switch (declared.kind) {
    case "param":
      if (into.params.has(declared.name)) into.bind(declared.name, widen(actual));
      return;
    case "class": {
      if (!declared.args?.length || declared.static) return;
      // `Class(of T)` given the class itself binds T to its instances:
      // `Store.new(Todo)` is a `Store(of Todo)` (F16 decision 13).
      if (declared.name === "Class" && declared.args.length === 1) {
        if (actual.kind === "class" && actual.static)
          unify(
            checkedInvariant(declared.args[0], "required declared.args[0]"),
            { kind: "class", name: actual.name, ...(actual.args ? { args: actual.args } : {}) },
            into,
            env,
          );
        return;
      }
      const given = nonNull(actual);
      if (!given || given.kind !== "class" || given.static) return;
      const at = asAncestor(given, declared.name, env);
      if (at?.kind !== "class") return;
      declared.args.forEach((d, i) => {
        const a = at.args?.[i];
        if (a) unify(d, a, into, env);
      });
      return;
    }
    case "union": {
      // `T or Null` given a Contact binds T to Contact; given `Contact or
      // Null` too. `Signal(of T) or Fn` given a Signal matches its first
      // alternative. When more than one alternative could match, nothing
      // is certain.
      const given = nonNull(actual) ?? actual;
      const open = declared.of.filter((t) => !(t.kind === "class" && t.name === "Null"));
      const fits = open.filter((t) =>
        t.kind === "fn"
          ? given.kind === "fn"
          : t.kind === "class"
            ? given.kind === "class" && !given.static && !!asAncestor(given, t.name, env)
            : true,
      );
      const one = open.length === 1 ? open[0] : fits.length === 1 ? fits[0] : undefined;
      if (one) unify(one, given, into, env);
      return;
    }
    case "fn": {
      if (actual.kind !== "fn") return;
      declared.params.forEach((d, i) => {
        const a = itemAt(actual.params, i);
        if (a) unify(d, a, into, env);
      });
      if (declared.returns && actual.returns) unify(declared.returns, actual.returns, into, env);
      return;
    }
    default:
      return;
  }
}

/** `type` with every parameter in `params` that `bindings` left open
 *  replaced by its bound, or `Any` (§ 3.4: an omitted argument is its
 *  bound); a class left with only `Any` arguments is the bare class. */
export function close(
  type: Type,
  params: readonly TypeParam[],
  bindings: ReadonlyMap<string, Type> = new Map(),
): Type {
  if (!params.length) return type;
  const all = new Map<string, Type>();
  for (const p of params) all.set(p.name, bindings.get(p.name) ?? defaultArgument(p));
  // A bound may name another parameter (`(of K, V as List(of K))`).
  for (const [k, v] of all) all.set(k, substitute(v, all));
  return known(substitute(type, all));
}
