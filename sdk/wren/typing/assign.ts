import { defined as checkedInvariant } from "../invariants.ts";
import { propertyAt } from "../../std/record.ts";
import { itemAt } from "../../std/array.ts";
// Assignability (docs/superpowers/plans/2026-09-29-wren-type-hints.md § 3):
// may a value of type `from` go where `to` is declared?
//
// The rules lean toward "yes" wherever the type cannot settle it, because a
// false error is worse than a missed one:
// - `Any` goes anywhere and takes anything; `Printable` is `Any` (§ 3.7).
// - An unresolved type parameter is lenient both ways.
// - A class the env does not know (a mid-edit name, a library that has not
//   loaded) is lenient: its ancestors cannot be seen.
// - Type arguments are compared covariantly, and a bare class (no
//   arguments) matches any arguments (§ 3.4).
// - A `Map` and a record are interchangeable (§ 3.5): a Map's keys are not
//   known, so they are not checked. A Map also fits a value class whose
//   twin record a binding takes (`SidebarGroup`).
// - `Int` is checked as `Num` except that a fractional literal is not an
//   Int; `FilePath` and `Bytes` are `String`.

import { REFINEMENTS, type Type } from "./model.ts";
import { ancestors, instantiate, type TypeEnv } from "./members.ts";

export function assignable(from: Type, to: Type, env: TypeEnv): boolean {
  if (from.kind === "any" || to.kind === "any") return true;
  if (from.kind === "param" || to.kind === "param") return true;
  // Every member of a union must fit; a union target takes a fit to any
  // member. Both before refining, so each leaf still sees `Int`.
  if (from.kind === "union") return from.of.every((x) => assignable(x, to, env));
  if (to.kind === "union") return to.of.some((x) => assignable(from, x, env));
  if (to.kind === "class" && !to.static && to.name === "Int" && from.kind === "literal") {
    return typeof from.value === "number" && Number.isInteger(from.value);
  }
  const f = refine(from);
  const t = refine(to);
  if (f.kind === "any" || t.kind === "any") return true;

  if (t.kind === "literal") return f.kind === "literal" && f.value === t.value;
  if (f.kind === "literal") {
    return assignable(
      { kind: "class", name: typeof f.value === "string" ? "String" : "Num" },
      t,
      env,
    );
  }

  if (t.kind === "class" && !t.static && t.name === "Object") return true;

  if (t.kind === "fn") {
    if (f.kind === "class") return !f.static && f.name === "Fn";
    if (f.kind !== "fn") return false;
    // A block may take fewer parameters than it is called with (Wren passes
    // what it declares); each one must accept what the caller passes.
    if (f.params.length > t.params.length) return false;
    if (
      !f.params.every((p, i) =>
        assignable(checkedInvariant(t.params[i], "required t.params[i]"), p, env),
      )
    )
      return false;
    return !f.returns || !t.returns || assignable(f.returns, t.returns, env);
  }
  if (f.kind === "fn") return t.kind === "class" && !t.static && t.name === "Fn";

  if (t.kind === "record") {
    // A value class passes where its twin record is taken (the record a
    // binding takes, named like the value it gives: `ScreenBounds`).
    if (f.kind === "class") return !f.static && (f.name === "Map" || f.name === t.name);
    if (f.kind !== "record") return false;
    if (f.name !== undefined && f.name === t.name) return true;
    return Object.entries(t.fields).every(([key, field]) => {
      const have = propertyAt(f.fields, key);
      if (!have) return !!field.optional;
      return assignable(have.type, field.type, env);
    });
  }
  // A record passes where a Map is taken, and where its twin value class is
  // (a value class crosses as its fields, so the record of its name is the
  // same value: `List(of DocumentLayoutTab)` built from tab records).
  if (f.kind === "record")
    return (
      t.kind === "class" &&
      !t.static &&
      (t.name === "Map" || (f.name !== undefined && f.name === t.name))
    );

  // A Map passes where a value class with a twin record is declared: the
  // binding takes it as that record (a SidebarGroup built from a literal),
  // and its keys are checked against the record where it is written.
  if (
    f.kind === "class" &&
    t.kind === "class" &&
    !f.static &&
    !t.static &&
    f.name === "Map" &&
    env.classDecl(t.name)?.record
  )
    return true;
  if (f.kind === "class" && t.kind === "class") return classAssignable(f, t, env);
  return false;
}

type ClassType = Extract<Type, { kind: "class" }>;

function classAssignable(from: ClassType, to: ClassType, env: TypeEnv): boolean {
  // A class object fits `Class`, and `Class(of T)` when its instances fit T
  // (`Store.new(Todo)` takes a `Class(of T)`; F16 decision 13).
  if (from.static && !to.static && to.name === "Class") {
    const of = to.args?.[0];
    return (
      !of ||
      assignable(
        { kind: "class", name: from.name, ...(from.args ? { args: from.args } : {}) },
        of,
        env,
      )
    );
  }
  if (!!from.static !== !!to.static) return false;
  if (from.name === to.name) return argsFit(from, to, env);
  // A target the env does not know may yet be an ancestor.
  if (!env.classDecl(to.name)) return true;
  if (from.static) {
    // A class object fits its superclass's class object.
    return ancestorsOf({ kind: "class", name: from.name }, to.name, env, () => true);
  }
  return ancestorsOf(from, to.name, env, (found) => argsFit(found, to, env));
}

/** Walk `from`'s ancestors for `name`: `check(found)` when found; true when
 *  the chain ends at a class the env does not know (it may still be there);
 *  false when the whole chain is known and `name` is not in it. */
function ancestorsOf(
  from: ClassType,
  name: string,
  env: TypeEnv,
  check: (found: ClassType) => boolean,
): boolean {
  const chain = ancestors(from, env);
  const found = chain.find((t) => t.kind === "class" && t.name === name);
  if (found) return check(found as ClassType);
  const last = itemAt(chain, chain.length - 1);
  return !(last?.kind === "class" && env.classDecl(last.name));
}

/** Covariant, lenient type arguments: a bare class on either side fits. */
function argsFit(from: ClassType, to: ClassType, env: TypeEnv): boolean {
  if (!from.args?.length || !to.args?.length) return true;
  const f = instantiate(from, env) as ClassType;
  const t = instantiate(to, env) as ClassType;
  const fromArgs = f.args ?? [];
  const toArgs = t.args ?? [];
  const n = Math.min(fromArgs.length, toArgs.length);
  for (let i = 0; i < n; i++)
    if (
      !assignable(
        checkedInvariant(fromArgs[i], "source type argument"),
        checkedInvariant(toArgs[i], "target type argument"),
        env,
      )
    )
      return false;
  return true;
}

/** A refinement name as the class it is checked as (§ 3.7). */
function refine(t: Type): Type {
  if (t.kind !== "class" || t.static || t.args?.length) return t;
  if (!(t.name in REFINEMENTS)) return t;
  const as = propertyAt(REFINEMENTS, t.name);
  return as === null || as === undefined ? { kind: "any" } : { kind: "class", name: as };
}
