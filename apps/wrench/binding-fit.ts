// What a binding's source must be to fill a row: one rule for the binding
// picker (binding-selector.ts) and the connect drag's popup (connect.ts).
// Pure, over the language service's certain types.

import type { Type } from "../../sdk/wren/language/types.ts";
import type { PropSpec } from "../../sdk/wren/runtime/controls/types.ts";
import { TRAY_ITEM_SOURCES } from "../../sdk/wren/runtime/tray-model.ts";
import { fitsRow } from "./language-provider.ts";

/** What a formula row takes. `list`: a list of items (a List, a Store or
 *  Query, or a cell or block holding a list — what an Items row reads).
 *  `cell`: a writable cell holding one item (`item`, when the list's item
 *  type is known). `value`: a value of the row's type, read through a cell. */
export type BindingExpectation =
  | { readonly kind: "list" }
  | { readonly kind: "cell"; readonly item: Type | null }
  | { readonly kind: "value"; readonly type: Type };

/** What a cell (a Signal or Computed) holds; null for anything else. */
export function heldType(type: Type | null): Type | null {
  if (type?.kind === "class" && (type.name === "Signal" || type.name === "Computed"))
    return type.args?.[0] ?? { kind: "any" };
  return null;
}

/** A cell a row can write back to: a Signal. */
export function isCell(type: Type | null): boolean {
  return type?.kind === "class" && type.name === "Signal";
}

/** Readable as a cell (a Signal or a Computed). */
export function isReadCell(type: Type | null): boolean {
  return heldType(type) !== null;
}

/** The type without its `Null` alternative: a cell that may hold nothing
 *  still holds the item when it holds one. */
export function withoutNull(type: Type): Type {
  if (type.kind !== "union") return type;
  const rest = type.of.filter((t) => !(t.kind === "class" && t.name === "Null"));
  return rest.length === 1 ? rest[0]! : { kind: "union", of: rest };
}

const LISTS: ReadonlySet<string> = new Set(["List", "Sequence"]);
/** A class whose rows are a member (`#items`: a Store, a Query) is read as
 *  them (WrenchBind_.items_). */
const COLLECTIONS: ReadonlySet<string> = new Set(TRAY_ITEM_SOURCES.map((s) => s.className));

/** A list-shaped source: a List, a Store, a Query, or a cell or block of one. */
export function isListLike(type: Type | null): boolean {
  return listElement(type) !== null;
}

/** The item type of a list-shaped source (`Any` when it does not say);
 *  null when the source is not one. */
export function listElement(type: Type | null): Type | null {
  if (!type) return null;
  let inner = heldType(type) ?? type;
  if (inner.kind === "fn") inner = inner.returns ?? { kind: "any" };
  if (inner.kind !== "class") return null;
  if (LISTS.has(inner.name) || COLLECTIONS.has(inner.name))
    return inner.args?.[0] ?? { kind: "any" };
  return null;
}

/** Whether a source of `type` fills a row expecting `expected`. An unknown
 *  type fits nothing: the picker cannot say. */
export function fitsExpectation(type: Type | null, expected: BindingExpectation): boolean {
  if (!type) return false;
  switch (expected.kind) {
    case "list":
      return isListLike(type);
    case "cell":
      if (!isCell(type)) return false;
      return !expected.item || fitsRow(withoutNull(heldType(type)!), expected.item);
    case "value": {
      const value = heldType(type) ?? type;
      return fitsRow(withoutNull(value), expected.type);
    }
  }
}

/** What a row of a control expects of its formula: a formula row says it
 *  on its spec (`expects`); Selected's item is what the control's Items
 *  formula holds (`items`, its certain type, when it is bound). Any other
 *  row takes a value of its own type (`row`, the row's declared type). Null
 *  when nothing is certain: every source fits. */
export function rowExpectation(
  spec: PropSpec | undefined,
  row: Type | null,
  items: Type | null,
): BindingExpectation | null {
  if (spec?.kind === "formula") {
    if (spec.expects === "list") return { kind: "list" };
    if (spec.expects === "cell") {
      const item = listElement(items);
      return { kind: "cell", item: item && item.kind !== "any" ? item : null };
    }
    return null;
  }
  return row ? { kind: "value", type: row } : null;
}
