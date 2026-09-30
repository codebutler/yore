// A Type (./model.ts) → the notation it is written in: the one printer for
// hover, hints, Help and SIGNATURES (§ 6.3). Whatever it prints parses back
// to the same type (./parse.ts), except an unnamed record, which has no
// spelling in an annotation and prints as its keys (`{ title as String }`).

import type { Type } from "./model.ts";

export function printType(t: Type): string {
  switch (t.kind) {
    case "any":
      return "Any";
    case "param":
      return t.name;
    case "literal":
      return typeof t.value === "string" ? JSON.stringify(t.value) : String(t.value);
    case "class": {
      const args = t.args?.length ? `(of ${t.args.map(printType).join(", ")})` : "";
      return `${t.name}${args}`;
    }
    case "union":
      // A function type with a result is parenthesized: `Fn(A) as B or Null`
      // would read as a function returning `B or Null`.
      return t.of
        .map((x) => (x.kind === "fn" && x.returns ? `(${printType(x)})` : printType(x)))
        .join(" or ");
    case "fn": {
      const head = `Fn(${t.params.map(printType).join(", ")})`;
      return t.returns ? `${head} as ${printType(t.returns)}` : head;
    }
    case "record": {
      if (t.name) return t.name;
      const keys = Object.entries(t.fields).map(
        ([k, f]) => `${k}${f.optional ? "?" : ""} as ${printType(f.type)}`,
      );
      return keys.length ? `{ ${keys.join(", ")} }` : "{}";
    }
  }
}
