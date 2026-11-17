// A tray item's type, read from its kind's declarations (never its kind's
// name): the language provider types a form's tray getters with it, and
// the connect drag offers what it holds.

import { substitute, type LangClass, type Type } from "../../sdk/wren/language/types.ts";
import { heldType, isCell, withoutNull } from "./binding-fit.ts";
import { parseTypeText } from "../../sdk/wren/runtime/record-model.ts";
import {
  trayKind,
  trayRowValue,
  trayRowWith,
  trayTypeRow,
  type TrayItemSpec,
  type TrayRowSpec,
} from "../../sdk/wren/runtime/tray-model.ts";

/** A tray item's type: its kind's class, with the type argument its type
 *  or record row gives (`Signal(of Num)`, `Store(of Todo)`; Any while that
 *  row is empty), or the bare class when the kind has no such row (Timer). */
export function trayItemType(item: TrayItemSpec): Type {
  const kind = trayKind(item.kind);
  const name = kind?.className ?? item.kind;
  const row = trayTypeRow(kind);
  if (!row) return { kind: "class", name };
  const text = trayRowValue(item, row.key);
  const arg: Type = (typeof text === "string" && text && parseTypeText(text)) || { kind: "any" };
  return { kind: "class", name, args: [arg] };
}

/** The row a formula is written into when a cord drops on a tray item: its
 *  kind's formula row (a Computed's Formula), whatever its key. Null for a
 *  kind with none. */
export function trayFormulaRow(item: TrayItemSpec | undefined): TrayRowSpec | null {
  return item ? trayRowWith(trayKind(item.kind), "formula") : null;
}

/** A class model the helpers read (the language service's library). */
export type TrayClasses = ReadonlyMap<string, LangClass>;

/** What a connect drag offers from a tray item, by its kind's `#connect`:
 *  the item itself (a cell), or the declared members typed from the class
 *  model with the item's type argument (a Store(of Todo)'s `selection` is a
 *  Signal(of Todo or Null)). Null when the kind declares nothing (the caller
 *  offers its readable properties). A member the class model does not know
 *  (the library not loaded yet) is offered as Any, never dropped. */
export function trayConnectMembers(
  item: TrayItemSpec,
  classes: TrayClasses | null,
): { readonly name: string; readonly type: Type }[] | null {
  const kind = trayKind(item.kind);
  const type = trayItemType(item);
  if (kind?.connect === "self") return [{ name: "", type }];
  if (!kind?.connect) return null;
  const cls = classes?.get(kind.className);
  const args = type.kind === "class" ? (type.args ?? []) : [];
  const bindings = new Map<string, Type>(
    (cls?.typeParams ?? []).map((p, i) => [p.name, args[i] ?? { kind: "any" }]),
  );
  return kind.connect.map((name) => {
    const m = cls?.members.find((x) => x.name === name && !x.isStatic);
    return { name, type: m?.returns ? substitute(m.returns, bindings) : { kind: "any" } };
  });
}

/** The getter of an item's class that holds the picked row: a Signal of the
 *  class's type parameter (a Store's `selection`), read from the class
 *  model. Null when the class has none, or the model is not loaded. */
export function traySelectionMember(
  item: TrayItemSpec,
  classes: TrayClasses | null,
): string | null {
  const kind = trayKind(item.kind);
  const cls = kind ? classes?.get(kind.className) : undefined;
  const param = cls?.typeParams?.[0]?.name;
  if (!cls || !param) return null;
  return (
    cls.members.find((m) => {
      if (m.kind !== "getter" || m.isStatic || !isCell(m.returns ?? null)) return false;
      const held = heldType(m.returns ?? null);
      const one = held ? withoutNull(held) : null;
      return one?.kind === "param" && one.name === param;
    })?.name ?? null
  );
}
