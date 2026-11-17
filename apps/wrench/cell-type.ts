// What a binding follows, by type: a cell of std/signal, the reactive core
// every Wrench binding is defined over (F16 § 2.1). These are the language's
// reactive types, read wherever a type is asked "does a binding follow
// this?"; they are not the Signal and Computed tray kinds, whose handling
// comes from their #tray declarations like every other kind's.
//
// A leaf module, so the language provider and binding-fit.ts share it
// without importing each other.

import type { Type } from "../../sdk/wren/language/types.ts";

/** std/signal's writable cell class. */
const SIGNAL_CLASS = "Signal";
/** std/signal's formula class: read like a cell, never written. */
const COMPUTED_CLASS = "Computed";

/** What a cell (a Signal or Computed) holds; null for anything else. */
export function heldType(type: Type | null): Type | null {
  if (type?.kind === "class" && (type.name === SIGNAL_CLASS || type.name === COMPUTED_CLASS))
    return type.args?.[0] ?? { kind: "any" };
  return null;
}

/** A cell a row can write back to: a Signal. */
export function isCell(type: Type | null): boolean {
  return type?.kind === "class" && type.name === SIGNAL_CLASS;
}
