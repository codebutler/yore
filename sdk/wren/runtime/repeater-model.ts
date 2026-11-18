import { defined as checkedInvariant } from "../invariants.ts";
// Row templates (F16 § 6): a control whose widget declares `@wren-template`
// (the toolkit's Repeater, and any subclass) is a container whose controls
// are a ROW TEMPLATE. Pure and a leaf (the prelude imports it, so it must
// not import form-model): which controls of a form are template controls,
// the extent one row takes, and the synthetic form document the run builds
// one row from. Template controls are ordinary controls with `parent` set
// to their template container; they are NOT members of the form's class (a
// row's control exists once per item), so everything that lists a form's
// members skips them. Which types hold a template is the generated designer
// metadata's answer (its `template`), never a type name.

import type { DesignTemplate } from "../bindings/designer.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { isTrayFieldKey, trayKind, trayRowWith } from "./tray-model.ts";

const TEMPLATES = new Map<string, DesignTemplate>(
  DESIGNER_CONTROLS.flatMap((d) => (d.template ? [[d.widget, d.template] as const] : [])),
);

/** The row template a control type's widget declares (`@wren-template`):
 *  the generated members its rows and pick go through; null when it holds
 *  none (a plain control, a UserControl). */
export function templateOf(type: string): DesignTemplate | null {
  return TEMPLATES.get(type) ?? null;
}

/** Whether a template control's rows run across (each row one template
 *  wide, the list's height tall) rather than down: its template's `across`
 *  row holds the value that says so (a Repeater's Direction "row"). */
export function rowsRunAcross(control: {
  readonly type: string;
  readonly props?: Readonly<Record<string, unknown>>;
}): boolean {
  const across = templateOf(control.type)?.across;
  return across !== undefined && control.props?.[across.key] === across.value;
}

/** Whether a control type's controls are a row template. */
export function holdsTemplate(type: string): boolean {
  return TEMPLATES.has(type);
}

/** The Repeater's rows that are not widget properties: Items (`=`, the list
 *  of items, required), Selected (`=`, a cell of the item type, two-way) and
 *  Rows (design time only: how many ghost rows the designer draws). */
export const REPEATER_ITEMS_KEY = "items";
export const REPEATER_SELECTED_KEY = "selected";
export const REPEATER_ROWS_KEY = "rows";
export const REPEATER_GHOST_ROWS = 3;

/** The names a row template's formulas see beyond the form's members. */
export const ROW_ITEM = "item";
export const ROW_INDEX = "index";

interface Nested {
  readonly id: string;
  readonly type: string;
  readonly parent?: string;
}

interface Placed extends Nested {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Each template control's template container (the nearest one above
 *  it), by id; a control under none is absent. A parent that is not on the
 *  form counts as the form (the form model lifts those; this is the leaf's
 *  reading of the same list). `isTemplate` says which types hold a template
 *  (by default, the generated metadata's `template`). */
export function templateMap(
  controls: readonly Nested[],
  isTemplate: (type: string) => boolean = holdsTemplate,
): Map<string, string> {
  const byId = new Map(controls.map((c) => [c.id, c]));
  const out = new Map<string, string>();
  for (const c of controls) {
    const seen = new Set<string>([c.id]);
    for (let up = c.parent; up !== undefined && !seen.has(up); ) {
      seen.add(up);
      const container = byId.get(up);
      if (!container) break;
      if (isTemplate(container.type)) {
        out.set(c.id, container.id);
        break;
      }
      up = container.parent;
    }
  }
  return out;
}

/** The ids of the Repeater's template controls (every depth), in z-order. */
export function templateControls<T extends Placed>(
  controls: readonly T[],
  repeaterId: string,
): T[] {
  const under = templateMap(controls);
  return controls.filter((c) => under.get(c.id) === repeaterId);
}

/** How big one row is: the box the template's top-level controls cover
 *  from the Repeater's top-left (at least one pixel each way), or — with no
 *  template yet — the Repeater's width and a default row height. */
export function templateExtent(
  controls: readonly Placed[],
  repeater: Placed,
): { readonly width: number; readonly height: number } {
  const direct = controls.filter((c) => c.parent === repeater.id);
  if (!direct.length) return { width: repeater.width, height: 24 };
  let width = 1;
  let height = 1;
  for (const c of direct) {
    width = Math.max(width, c.x + c.width);
    height = Math.max(height, c.y + c.height);
  }
  return { width, height };
}

/** The item type a Repeater's rows see as `item`, as type text (`Todo`),
 *  when the file says it: Items is the bare name of a tray item whose Type
 *  is `List(of X)` (or `Signal(of List(of X))`). Null when the type is not
 *  written down (the language service may still infer it). */
export function repeaterItemType(
  doc: {
    readonly controls: readonly {
      readonly id: string;
      readonly binds?: Readonly<Record<string, { readonly formula: string }>>;
    }[];
    readonly tray?: readonly {
      readonly name: string;
      readonly kind?: string;
      readonly type?: string;
      readonly of?: string;
      readonly props?: Readonly<Record<string, unknown>>;
    }[];
  },
  repeaterId: string,
): string | null {
  const formula = doc.controls
    .find((c) => c.id === repeaterId)
    ?.binds?.[REPEATER_ITEMS_KEY]?.formula.trim();
  if (!formula) return null;
  // A tray item's name, or a query over a tray Store (`todos.where {…}`):
  // the item's type says what the rows hold.
  const head = /^([a-z_][A-Za-z0-9_]*)(?:\.(?:where|sortBy)\b.*)?$/.exec(formula)?.[1];
  if (!head) return null;
  const item = doc.tray?.find((t) => t.name === head);
  if (!item) return null;
  // A kind whose rows are a member (#items) of the Record its record row
  // names (a Store's Of) holds that Record's records.
  const kind = trayKind(item.kind ?? "");
  const record = trayRowWith(kind, "record");
  if (kind?.items && record) {
    const name = isTrayFieldKey(record.key)
      ? (item as Readonly<Record<string, unknown>>)[record.key]
      : item.props?.[record.key];
    return (typeof name === "string" && name.trim()) || null;
  }
  if (head !== formula) return null;
  const type = item.type?.replace(/\s+/g, " ").trim();
  if (!type) return null;
  const m = /^(?:Signal\(of |Computed\(of )?List\(of (.+?)\)\)?$/.exec(type);
  return m ? checkedInvariant(m[1], "required m[1]") : null;
}
