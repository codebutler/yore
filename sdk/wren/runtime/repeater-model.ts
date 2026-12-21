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

import type { DesignSlot, DesignTemplate } from "../bindings/designer.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { isTrayFieldKey, trayKind, trayRowWith } from "./tray-model.ts";

const TEMPLATES = new Map<string, DesignTemplate>(
  DESIGNER_CONTROLS.flatMap((d) => (d.template ? [[d.widget, d.template] as const] : [])),
);

/** How a control type's cells take templates (`@wren-cells`). */
export type CellTemplates = Extract<DesignSlot["via"], { readonly kind: "cells" }>;

const CELLS = new Map<string, CellTemplates>(
  DESIGNER_CONTROLS.flatMap((d) => {
    const via = d.slots.map((s) => s.via).find((v): v is CellTemplates => v.kind === "cells");
    return via ? [[d.widget, via] as const] : [];
  }),
);

/** How a control type's cells take templates (`@wren-cells`: a table's
 *  template columns, one slot each); null when they do not. Which types do
 *  is the generated designer metadata's answer. */
export function cellTemplatesOf(type: string): CellTemplates | null {
  return CELLS.get(type) ?? null;
}

type SpecValue =
  | string
  | number
  | boolean
  | null
  | readonly SpecValue[]
  | { readonly [key: string]: SpecValue };

/** The entries of a spec value at `path` (through lists of records). */
function entriesAt(value: SpecValue | undefined, path: readonly string[]): SpecValue[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value))
    return (value as readonly SpecValue[]).flatMap((v) => entriesAt(v, path));
  if (!path.length) return [value];
  if (typeof value !== "object") return [];
  const [head, ...rest] = path;
  return head === undefined ? [] : entriesAt((value as Record<string, SpecValue>)[head], rest);
}

/** A control's template columns now: the ids of the entries of its
 *  `@wren-cells` spec whose template field is true, in order (none for a
 *  type whose cells take no templates). The slot names of its cell
 *  templates. */
export function templateColumns(control: {
  readonly type: string;
  readonly specs?: Readonly<Record<string, unknown>>;
}): string[] {
  const via = cellTemplatesOf(control.type);
  if (!via) return [];
  return entriesAt(control.specs?.[via.spec] as SpecValue | undefined, via.path).flatMap((e) => {
    if (typeof e !== "object" || e === null || Array.isArray(e)) return [];
    const r = e as Record<string, SpecValue>;
    return r[via.field] === true && typeof r.id === "string" ? [r.id] : [];
  });
}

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

/** Whether a control type's controls are a row template, or (`@wren-cells`)
 *  its columns' cell templates. */
export function holdsTemplate(type: string): boolean {
  return TEMPLATES.has(type) || CELLS.has(type);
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
  readonly slot?: string;
  readonly specs?: Readonly<Record<string, unknown>>;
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

/** The key of a template: its container's id for a row template, and
 *  `<container id>#<column>` for a column's cell template. */
export function templateKey(container: string, column: string | null): string {
  return column === null ? container : `${container}#${column}`;
}

/** Each template control's template, by id: its key (`templateKey`), its
 *  container and (a cell template's) its column — the slot of the
 *  container's child it is in. A control under a cell-template container
 *  in no template column now (its column went, or stopped being a
 *  template) is in no template: it is built nowhere. */
export function templateUnits(
  controls: readonly Nested[],
): Map<
  string,
  { readonly key: string; readonly container: string; readonly column: string | null }
> {
  const byId = new Map(controls.map((c) => [c.id, c]));
  const out = new Map<
    string,
    { readonly key: string; readonly container: string; readonly column: string | null }
  >();
  for (const [id, containerId] of templateMap(controls)) {
    const container = byId.get(containerId);
    if (!container) continue;
    if (!cellTemplatesOf(container.type)) {
      out.set(id, { key: containerId, container: containerId, column: null });
      continue;
    }
    // The container's direct child this control is in names the column.
    let top = byId.get(id);
    while (top && top.parent !== containerId) top = top.parent ? byId.get(top.parent) : undefined;
    const column = top?.slot;
    if (column === undefined || !templateColumns(container).includes(column)) continue;
    out.set(id, { key: templateKey(containerId, column), container: containerId, column });
  }
  return out;
}

/** The controls of the cell template in `container`'s `column` (every
 *  depth, in z-order) and how tall one cell is: the box its top-level
 *  controls cover from the slot's top-left (at least a pixel), or 24 with
 *  none yet. */
export function cellTemplate<T extends Placed>(
  controls: readonly T[],
  container: Placed,
  column: string,
): { readonly controls: T[]; readonly width: number; readonly height: number } {
  const key = templateKey(container.id, column);
  const units = templateUnits(controls);
  const cell = controls.filter((c) => units.get(c.id)?.key === key);
  const top = cell.filter((c) => c.parent === container.id);
  if (!top.length) return { controls: cell, width: container.width, height: 24 };
  let width = 1;
  let height = 1;
  for (const c of top) {
    width = Math.max(width, c.x + c.width);
    height = Math.max(height, c.y + c.height);
  }
  return { controls: cell, width, height };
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
