// A binding type (`t.*`, sdk/wren/bindings/types.ts) → a Type (./model.ts):
// the total mapping of docs/superpowers/plans/2026-09-29-wren-type-hints.md
// § 4.1. Nothing is dropped: a record keeps its fields, an enum its
// literals, an optional value its `Null`, a block its parameters. A
// descriptor the mapping cannot place (a handle with no class, an enum with
// no options) throws, naming it: never a guess.

import type { WrenType } from "../bindings/types.ts";
import {
  ANY,
  NULL,
  cls,
  fn,
  literal,
  nullable,
  record,
  union,
  type Field,
  type Type,
} from "./model.ts";

export function fromWrenType(w: WrenType): Type {
  const base = baseType(w);
  return w.optional ? nullable(base) : base;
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
      return cls("Path");
    case "text":
      return cls("Text");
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
      if (w.fields) return record(fieldsOf(w.fields));
      return w.of ? cls("Map", [cls("String"), fromWrenType(w.of)]) : cls("Map");
    case "handle":
    case "value":
      if (!w.cls) throw new Error(`a ${w.type} descriptor has no class`);
      return cls(w.cls.name);
    case "fn":
      return fn(
        Object.values(w.params ?? {}).map(fromWrenType),
        w.returns ? fromWrenType(w.returns) : undefined,
      );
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
