// Cords (F16 § 8): the lines the designer draws from a bound property's
// control to each source its formula names — a control, or a tray chip —
// and from a tray Computed's chip to what its formula reads. Pure: which
// cords a form has, where each one's ends sit, the catenary a static cord
// hangs in (reduced motion, and F16.7 before the physics), and where its
// label rides (the geometry is cords-geometry.ts, a leaf the painter worker
// shares). No widgets, no DOM; the view measures and the worker paints.

import type { WindowDoc } from "../../sdk/wren/runtime/form-model.ts";
import { trayKind, trayRowValue } from "../../sdk/wren/runtime/tray-model.ts";
import {
  REPEATER_ITEMS_KEY,
  REPEATER_SELECTED_KEY,
} from "../../sdk/wren/runtime/repeater-model.ts";
import { formulaUnitId, headNames } from "./formula-units.ts";

/** One end of a cord: a control on the surface, or a tray chip. */
export interface CordEnd {
  readonly kind: "control" | "tray";
  readonly id: string;
}

export interface CordSpec {
  /** `<target id>.<key>.<source name>`: stable while the binding stands. */
  readonly id: string;
  /** The bound control (or the tray Computed) and the row. */
  readonly target: CordEnd;
  readonly key: string;
  /** The reader's label: `Text ← left`, `Checked ↔ item.done`, `left ← todos`. */
  readonly label: string;
  readonly formula: string;
  readonly twoWay: boolean;
  /** What the formula names: the control or chip the cord runs to. */
  readonly source: CordEnd;
  readonly sourceName: string;
  /** The formula's language-service unit (its cycle state is per unit). */
  readonly unit: string;
}

/** The cords whose bound row the design preview could not read, with the
 *  error, from the preview's failed rows (control id → key → error). Their
 *  labels are marked stale: the canvas shows the row's last good value. */
export function staleCords(
  cords: readonly CordSpec[],
  failed: ReadonlyMap<string, Readonly<Record<string, string>>>,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (!failed.size) return out;
  for (const cord of cords) {
    if (cord.target.kind !== "control") continue;
    const message = failed.get(cord.target.id)?.[cord.key];
    if (message !== undefined) out.set(cord.id, message);
  }
  return out;
}

/** A cord label's tooltip: its label, and why it is marked. */
export function cordTooltip(
  label: string,
  mark: { readonly cycle: boolean; readonly failed: boolean; readonly stale: string | null },
): string {
  if (mark.cycle) return `${label} — on a cycle`;
  if (mark.failed) return `${label} — failed in the last run`;
  if (mark.stale !== null)
    return `${label} — the design preview could not read it (${mark.stale}); the canvas shows its last value`;
  return label;
}

/** Names a row's formula may use that are no source on the form. */
const ROW_NAMES: ReadonlySet<string> = new Set(["item", "index"]);

/** A row's label when the caller has no registry: the key, capitalised. */
export function defaultRowLabel(_type: string, key: string): string {
  if (key === REPEATER_ITEMS_KEY) return "Items";
  if (key === REPEATER_SELECTED_KEY) return "Selected";
  return key.charAt(0).toUpperCase() + key.slice(1);
}

/** Every cord of a form, in document order: one per source a bound row's
 *  formula names (a control or a tray item of the form, the control itself
 *  left out), and one per source a tray Computed's formula names.
 *  `rowLabel` names a control type's row (the designer's registry knows
 *  the Properties labels; the default capitalises the key). */
export function cordsFor(
  formId: string,
  doc: WindowDoc,
  rowLabel: (type: string, key: string) => string = defaultRowLabel,
): CordSpec[] {
  const byName = new Map<string, CordEnd>();
  for (const c of doc.controls) byName.set(c.name, { kind: "control", id: c.id });
  for (const t of doc.tray ?? []) byName.set(t.name, { kind: "tray", id: t.id });
  const out: CordSpec[] = [];
  const add = (
    target: CordEnd,
    key: string,
    label: string,
    formula: string,
    twoWay: boolean,
    unit: string,
  ) => {
    const seen = new Set<string>();
    for (const name of headNames(formula)) {
      if (seen.has(name) || ROW_NAMES.has(name)) continue;
      seen.add(name);
      const source = byName.get(name);
      if (!source || (source.kind === target.kind && source.id === target.id)) continue;
      out.push({
        id: `${target.id}.${key}.${name}`,
        target,
        key,
        label: `${label} ${twoWay ? "↔" : "←"} ${formula}`,
        formula,
        twoWay,
        source,
        sourceName: name,
        unit,
      });
    }
  };
  for (const c of doc.controls)
    for (const [key, bind] of Object.entries(c.binds ?? {}))
      add(
        { kind: "control", id: c.id },
        key,
        rowLabel(c.type, key),
        bind.formula,
        bind.twoWay === true,
        formulaUnitId({ formId, objectId: c.id, key }),
      );
  // A tray item's formula rows (a Computed's Formula), by their declared role.
  for (const t of doc.tray ?? [])
    for (const row of trayKind(t.kind)?.rows ?? []) {
      const formula = row.role === "formula" ? String(trayRowValue(t, row.key) ?? "") : "";
      if (formula.trim())
        add(
          { kind: "tray", id: t.id },
          row.key,
          t.name,
          formula,
          false,
          formulaUnitId({ formId, objectId: t.id, key: row.key }),
        );
    }
  return out;
}

export {
  anchorsOf,
  catenary,
  CORD_CAP,
  labelPoint,
  polylineLength,
  restLength,
  segmentsFor,
  type Point,
  type Rect,
} from "./cords-geometry.ts";
