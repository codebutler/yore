// A tray item's type, read from its kind's declarations (never its kind's
// name): the language provider types a form's tray getters with it, and
// the connect drag offers what it holds.

import type { Type } from "../../sdk/wren/language/types.ts";
import { parseTypeText } from "../../sdk/wren/runtime/record-model.ts";
import {
  trayKind,
  trayRowValue,
  trayTypeRow,
  type TrayItemSpec,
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
