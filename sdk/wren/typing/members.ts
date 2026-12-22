// Generic classes (docs/superpowers/plans/2026-09-29-wren-type-hints.md
// § 3.4): substituting type arguments for parameters, filling omitted
// arguments from their bounds, and walking a class's ancestors with the
// arguments passed on (`class SortedList(of T) is List(of T)`).
//
// What a class declares — its parameters and its superclass — comes from a
// `TypeEnv` the caller supplies (the program's outline, core.wren, the
// bindings); this module only computes with it.

import { ANY, cls, sameType, union, type Type } from "./model.ts";

/** One declared type parameter: `T`, `V as Widget`. */
export interface TypeParam {
  readonly name: string;
  readonly bound?: Type;
}

/** What a class declares about its generics. */
export interface ClassDecl {
  readonly name: string;
  readonly params?: readonly TypeParam[];
  /** The superclass as written, in terms of `params`
   *  (`List(of T)` for `class SortedList(of T) is List(of T)`). */
  readonly superclass?: Type;
  /** A value class a binding also takes as a record of its fields (its
   *  twin): a Map passes where it is declared, like a record (§ 3.5). */
  readonly record?: boolean;
}

export interface TypeEnv {
  classDecl(name: string): ClassDecl | null;
}

/** `type` with every `param` named in `bindings` replaced. */
export function substitute(type: Type, bindings: ReadonlyMap<string, Type>): Type {
  if (bindings.size === 0) return type;
  switch (type.kind) {
    case "param":
      return bindings.get(type.name) ?? type;
    case "class":
      return type.args ? { ...type, args: type.args.map((a) => substitute(a, bindings)) } : type;
    case "union":
      return union(...type.of.map((t) => substitute(t, bindings)));
    case "fn": {
      const params = type.params.map((t) => substitute(t, bindings));
      return type.returns
        ? { kind: "fn", params, returns: substitute(type.returns, bindings) }
        : { kind: "fn", params };
    }
    case "record": {
      const fields = Object.fromEntries(
        Object.entries(type.fields).map(([k, f]) => [
          k,
          { ...f, type: substitute(f.type, bindings) },
        ]),
      );
      return { ...type, fields };
    }
    default:
      return type;
  }
}

/** What an omitted argument is: its bound, or `Any` with none. */
export function defaultArgument(p: TypeParam): Type {
  return p.bound ?? ANY;
}

/** A class type with every argument present: omitted ones are their
 *  parameter's bound or `Any` (a bare `PressSample` is
 *  `PressSample(of Widget)`), extra ones dropped. A class the env does not
 *  know, or one with no parameters, is returned as it is. */
export function instantiate(type: Type, env: TypeEnv): Type {
  if (type.kind !== "class" || type.static) return type;
  const params = env.classDecl(type.name)?.params;
  if (!params?.length) return type;
  const given = type.args ?? [];
  const args = params.map((p, i) => given[i] ?? defaultArgument(p));
  // A bound may name an earlier parameter (`(of K, V as List(of K))`): only
  // a filled-in default is substituted. A given argument is the caller's
  // and may name a parameter of the caller's own that shares a name with
  // this class's (`Signal(of List(of T))` in a method generic in T).
  const bindings = bindingsFor(params, args);
  return cls(
    type.name,
    args.map((a, i) => (given[i] ? a : substitute(a, bindings))),
  );
}

/** Parameter name → argument, for a class type with its arguments filled. */
export function classBindings(type: Type, env: TypeEnv): Map<string, Type> {
  if (type.kind !== "class") return new Map();
  const params = env.classDecl(type.name)?.params ?? [];
  const full = instantiate(type, env);
  return bindingsFor(params, full.kind === "class" ? (full.args ?? []) : []);
}

function bindingsFor(params: readonly TypeParam[], args: readonly Type[]): Map<string, Type> {
  const out = new Map<string, Type>();
  params.forEach((p, i) => out.set(p.name, args[i] ?? defaultArgument(p)));
  return out;
}

/** The class's superclass with this instance's arguments passed on, or null
 *  at the top (or for a class the env does not know). */
export function superOf(type: Type, env: TypeEnv): Type | null {
  if (type.kind !== "class") return null;
  const decl = env.classDecl(type.name);
  if (!decl?.superclass) return null;
  return instantiate(substitute(decl.superclass, classBindings(type, env)), env);
}

/** The class itself, then each ancestor, arguments passed on. Stops at a
 *  cycle (a program mid-edit can write one) and at 64 levels. */
export function ancestors(type: Type, env: TypeEnv): Type[] {
  const out: Type[] = [];
  let at: Type | null = instantiate(type, env);
  while (at && out.length < 64) {
    const name = at.kind === "class" ? at.name : null;
    if (out.some((t) => t.kind === "class" && t.name === name)) break;
    out.push(at);
    at = superOf(at, env);
  }
  return out;
}

/** The ancestor of `type` named `name` (`List(of Edit)` for a
 *  `SortedList(of Edit)` asked for `List`), or null. */
export function asAncestor(type: Type, name: string, env: TypeEnv): Type | null {
  return ancestors(type, env).find((t) => t.kind === "class" && t.name === name) ?? null;
}

/** Whether two types are the same after both are instantiated. */
export function sameInstance(a: Type, b: Type, env: TypeEnv): boolean {
  return sameType(instantiate(a, env), instantiate(b, env));
}
