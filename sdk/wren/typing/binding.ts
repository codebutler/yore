// A binding type (`t.*`, sdk/wren/bindings/types.ts) → a Type (./model.ts):
// the total mapping of docs/superpowers/plans/2026-09-29-wren-type-hints.md
// § 4.1. Nothing is dropped: a record keeps its fields, an enum and a
// `t.literals` their literals, an optional value its `Null`, a block its
// parameters, a sample's `source` its type parameter. A block's result is
// never a binding's to declare: the generator refuses a callback that
// returns a value (a worker VM cannot answer one), so a `t.fn` is `Fn(…)`
// with nothing said about its result. A
// descriptor the mapping cannot place (a handle with no class, an enum with
// no options) throws, naming it: never a guess.

import type { ClassDesc, ValueDesc } from "../bindings/define.ts";
import type { WrenType } from "../bindings/types.ts";
import type { ClassDecl } from "./members.ts";
import {
  ANY,
  NULL,
  cls,
  fn,
  literal,
  nullable,
  param,
  record,
  union,
  type Field,
  type Type,
} from "./model.ts";

export function fromWrenType(w: WrenType): Type {
  const base = w.param
    ? param(w.param)
    : w.literals?.length
      ? union(...w.literals.map(literal))
      : w.follows
        ? w.orValue
          ? union(fromWrenType(w.follows), followsType(fromWrenType(w.follows)))
          : followsType(fromWrenType(w.follows))
        : w.cell
          ? cls("Signal", [fromWrenType(w.cell)])
          : baseType(w);
  return w.optional ? nullable(base) : base;
}

/** What a generated class declares about its generics and ancestry, for a
 *  `TypeEnv` (./members.ts): its type parameters with their bounds, and
 *  its superclass. */
export function classDeclOf(desc: ClassDesc | ValueDesc): ClassDecl {
  const params =
    desc.kind === "value"
      ? desc.typeParams.map((p) =>
          p.bound ? { name: p.name, bound: cls(p.bound) } : { name: p.name },
        )
      : [];
  return {
    name: desc.name,
    ...(params.length ? { params } : {}),
    ...(desc.extends ? { superclass: cls(desc.extends.name) } : {}),
  };
}

/** What `t.follows(of)` takes: a std/signal Signal or Computed of it, or a
 *  block giving it (`bindText(s)`, `each(items)`) — and what a bindable
 *  property's setter takes beside the value itself. */
export function followsType(of: Type): Type {
  return union(cls("Signal", [of]), cls("Computed", [of]), fn([], of));
}

function baseType(w: WrenType): Type {
  switch (w.type) {
    case "string":
      return cls("String");
    case "num":
      return cls("Num");
    case "bool":
      return cls("Bool");
    case "int":
      return cls("Int");
    case "path":
      return cls("FilePath");
    case "text":
      return cls("Printable");
    case "bytes":
      return cls("Bytes");
    case "any":
      return ANY;
    case "void":
      return NULL;
    case "enum":
      if (!w.options?.length) throw new Error("an enum descriptor has no options");
      return union(...w.options.map(literal));
    case "list":
      return w.of ? cls("List", [fromWrenType(w.of)]) : cls("List");
    case "record":
      if (w.fields) return record(fieldsOf(w.fields), w.recordName);
      return w.of ? cls("Map", [cls("String"), fromWrenType(w.of)]) : cls("Map");
    case "handle":
    case "value":
      if (!w.cls) throw new Error(`a ${w.type} descriptor has no class`);
      return cls(w.cls.name);
    case "fn":
      return fn(Object.values(w.params ?? {}).map(fromWrenType));
    case "oneOf":
      if (!w.anyOf?.length) throw new Error("a oneOf descriptor has no alternatives");
      return union(...w.anyOf.map(fromWrenType));
  }
}

function fieldsOf(fields: Readonly<Record<string, WrenType>>): Record<string, Field> {
  return Object.fromEntries(
    Object.entries(fields).map(([k, f]): [string, Field] => [
      k,
      f.optional ? { type: fromWrenType(f), optional: true } : { type: fromWrenType(f) },
    ]),
  );
}
