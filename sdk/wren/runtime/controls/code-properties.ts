import { defined } from "../../invariants.ts";
// A UserControl's code properties (F15.3): the public getter/setter pairs of
// its class whose setter's parameter is annotated. The designer shows them
// as rows (their values are applied at run, never previewed); the prelude
// applies the stored values. A type a Properties row edits (text, a number, a
// color) gets that row; any other (a list, an object of the project) gets a
// row only a formula fills, as a list's Items is. Pure, over the outline
// alone.

import { findClass, outline } from "../code-model.ts";
import type { WindowDoc } from "../form-model.ts";
import type { PropSpec } from "./types.ts";

/** The rows a placed UserControl has whatever it exposes: where it is, its
 *  size and its Tab place — what the form, not the UserControl, decides. */
export const PLACEMENT: ReadonlySet<string> = new Set([
  "name",
  "tag",
  "left",
  "top",
  "width",
  "height",
  "widthSizing",
  "heightSizing",
  "colSpan",
  "tabIndex",
  "visible",
  "enabled",
]);

/** Whether a placed UserControl's row can follow a formula: every property
 *  of its own, and Visible, Enabled and Tag. Where it is stays the form's. */
export function partTakesFormula(key: string): boolean {
  return !PLACEMENT.has(key) || key === "visible" || key === "enabled" || key === "tag";
}

/** A code property's row for its setter's annotation. */
function rowForType(type: string): object {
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
  // No value editor writes it: a formula gives it (`rows` a list of the
  // project's objects, `post` one of them).
  return /^(?:List|Sequence)\b/.test(t)
    ? { kind: "formula", expects: "list" }
    : { kind: "formula" };
}

/** The UserControl's code properties (F15.3): a public getter with a setter
 *  of the same name whose parameter is annotated. `unannotated` lists the
 *  pairs with no annotation, which get no row (a hint). */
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
    if (!annotation) {
      unannotated.push(name);
      continue;
    }
    rows.push({
      ...rowForType(annotation),
      key: name,
      label: name,
      description: `${doc.form.name}'s ${name} (set in its code). Applied when the program runs; the designer does not run code, so it does not preview it.`,
    } as PropSpec);
  }
  return { rows, unannotated };
}
