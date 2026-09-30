// An annotation as the language service's `TypeRef` (docs/superpowers/plans/
// 2026-09-29-wren-type-hints.md, slice T5a). The notation is read by the
// type model (sdk/wren/typing/parse.ts); this is the ONE place its `Type`
// narrows to the class-and-element `TypeRef` the resolver still speaks. T5c
// swaps the resolver to `Type` and deletes this file, so every loss is here,
// in one table:
//
//   Button                       → Button
//   List(of Item)                → List<Item>  (Sequence, Range: the same)
//   Map(of String, Contact)      → Map<Contact> (a subscript gives the value)
//   Contact or Null              → Contact      (null checks are T8's)
//   "left" or "right"            → String       (a Num literal set: Num)
//   Int / Path, Bytes / Text     → Num / String / nothing (Text is Any)
//   a record                     → Map
//   Fn(…) …                      → Fn
//   A or B, Any, a type parameter → nothing: no one class answers for it

import { parseType } from "../typing/parse.ts";
import { nonNull, type Type } from "../typing/model.ts";
import type { TypeRef } from "./types.ts";

/** What a subscript or a `for` over an instance gives, by argument. */
const ELEMENT_ARG: Readonly<Record<string, number>> = { List: 0, Sequence: 0, Range: 0, Map: 1 };

const REFINED: Readonly<Record<string, string | null>> = {
  Int: "Num",
  Path: "String",
  Bytes: "String",
  Text: null,
};

/** The class an annotation's type is, as the resolver spells it; undefined
 *  when no one class is (or the text is not a type). `typeParams` are the
 *  type parameters in scope, which name no class. */
export function annotationRef(
  text: string,
  typeParams: ReadonlySet<string> = new Set(),
): TypeRef | undefined {
  const type = parseType(text, { typeParams });
  return type ? refOfType(type) : undefined;
}

/** A `Type` as a `TypeRef`, per the table above. */
export function refOfType(type: Type): TypeRef | undefined {
  switch (type.kind) {
    case "class": {
      const refined = type.args?.length ? undefined : REFINED[type.name];
      if (refined === null) return undefined;
      const className = refined ?? type.name;
      const at = ELEMENT_ARG[className];
      const arg = at === undefined ? undefined : type.args?.[at];
      const element = arg ? refOfType(arg) : undefined;
      return {
        className,
        ...(type.static ? { static: true } : {}),
        ...(element ? { element } : {}),
      };
    }
    case "union": {
      const rest = nonNull(type);
      if (!rest) return undefined;
      if (rest.kind !== "union") return refOfType(rest);
      const refs = rest.of.map(refOfType);
      const first = refs[0];
      return first && refs.every((r) => r && sameRef(r, first)) ? first : undefined;
    }
    case "literal":
      return { className: typeof type.value === "string" ? "String" : "Num" };
    case "record":
      return { className: "Map" };
    case "fn":
      return { className: "Fn" };
    default:
      return undefined;
  }
}

function sameRef(a: TypeRef, b: TypeRef): boolean {
  if (a.className !== b.className || !!a.static !== !!b.static) return false;
  if (!a.element || !b.element) return !a.element && !b.element;
  return sameRef(a.element, b.element);
}
