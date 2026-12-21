import { defined } from "../../invariants.ts";
// A UserControl's code properties (F15.3): the public getter/setter pairs of
// its class whose setter's parameter is annotated with a type a Properties
// row can edit. The designer shows them as rows (their values are applied at
// run, never previewed); the prelude applies the stored values. Pure, over
// the outline alone.

import { findClass, outline } from "../code-model.ts";
import type { WindowDoc } from "../form-model.ts";
import type { PropSpec } from "./types.ts";

/** A code property's row for its setter's annotation, or null when the
 *  annotation is not one a Properties row can edit. */
function rowForType(type: string): object | null {
  const t = type.trim();
  if (t === "String") return { kind: "text" };
  if (t === "Num") return { kind: "number" };
  if (t === "Bool") return { kind: "boolean" };
  if (t === "Color") return { kind: "color", theme: true };
  if (t === "Font") return { kind: "font" };
  if (t === "Insets") return { kind: "insets" };
  const literals = t.split(/\s+or\s+/).map((part) => /^"([^"\\]*)"$/.exec(part)?.[1]);
  if (literals.length > 1 && literals.every((l) => l !== undefined))
    return {
      kind: "enum",
      options: literals.map((l) => ({ value: l, label: l })),
    };
  return null;
}

/** The UserControl's code properties (F15.3): a public getter with a setter
 *  of the same name whose parameter is annotated with a type a row edits.
 *  `unannotated` lists the pairs with no usable annotation (a hint). */
export function codeProperties(doc: WindowDoc): {
  readonly rows: readonly PropSpec[];
  readonly unannotated: readonly string[];
} {
  const cls = findClass(outline(doc.code), doc.form.name);
  const rows: PropSpec[] = [];
  const unannotated: string[] = [];
  for (const m of cls?.members ?? []) {
    if (m.kind !== "setter" || m.isStatic) continue;
    const name = m.name.replace(/=$/, "");
    if (name.endsWith("_")) continue;
    if (
      !defined(cls, "cls must exist").members.some(
        (g) => g.kind === "getter" && !g.isStatic && g.name === name,
      )
    )
      continue;
    const annotation = m.parameters[0]?.type?.text;
    const row = annotation ? rowForType(annotation) : null;
    if (!row) {
      unannotated.push(name);
      continue;
    }
    rows.push({
      ...row,
      key: name,
      label: name,
      description: `${doc.form.name}'s ${name} (set in its code). Applied when the program runs; the designer does not run code, so it does not preview it.`,
    } as PropSpec);
  }
  return { rows, unannotated };
}
