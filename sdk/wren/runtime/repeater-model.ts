// The Repeater control (F16 § 6): a container whose controls are a ROW
// TEMPLATE. Pure and a leaf (the prelude imports it, so it must not import
// form-model): which controls of a form are template controls, the extent
// one row takes, and the synthetic form document the run builds one row
// from. Template controls are ordinary controls with `parent` set to the
// Repeater; they are NOT members of the form's class (a row's control exists
// once per item), so everything that lists a form's members skips them.

import type { ControlSpec, FormDoc } from "./form-model.ts";

/** The control type that repeats its template (the toolkit's Repeater). */
export const REPEATER_TYPE = "Repeater";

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

/** Each template control's Repeater (the nearest one above it), by id;
 *  a control under no Repeater is absent. A parent that is not on the form
 *  counts as the form (the form model lifts those; this is the leaf's
 *  reading of the same list). */
export function templateMap<T extends Nested>(controls: readonly T[]): Map<string, string> {
  const byId = new Map(controls.map((c) => [c.id, c]));
  const out = new Map<string, string>();
  for (const c of controls) {
    const seen = new Set<string>([c.id]);
    for (let up = c.parent; up !== undefined && !seen.has(up); ) {
      seen.add(up);
      const container = byId.get(up);
      if (!container) break;
      if (container.type === REPEATER_TYPE) {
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
export function templateExtent<T extends Placed>(
  controls: readonly T[],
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

/** The form as the run builds it: without any Repeater's template controls
 *  (those are built per row, `rowDoc`). */
export function withoutTemplates(doc: FormDoc): FormDoc {
  const under = templateMap(doc.controls);
  if (!under.size) return doc;
  return { ...doc, controls: doc.controls.filter((c) => !under.has(c.id)) };
}

/** One row's form document: the Repeater's template controls with their
 *  ids suffixed `suffix` (a row's key), the top-level ones re-based onto the
 *  row (no `parent`: their x/y were relative to the Repeater already), the
 *  nested ones following their containers. The row is `width` × `height`
 *  (the Repeater's width across the flow, the template's extent along it). */
export function rowDoc(
  doc: FormDoc,
  repeaterId: string,
  suffix: string,
  size: { readonly width: number; readonly height: number },
): FormDoc {
  const templates = templateControls(doc.controls, repeaterId);
  const ids = new Set(templates.map((c) => c.id));
  const controls: ControlSpec[] = templates.map((c) => {
    const { parent, slot, ...rest } = c;
    const inRow = parent !== undefined && parent !== repeaterId && ids.has(parent);
    return {
      ...rest,
      id: `${c.id}${suffix}`,
      ...(inRow ? { parent: `${parent}${suffix}`, ...(slot ? { slot } : {}) } : {}),
    };
  });
  return {
    form: {
      ...doc.form,
      width: size.width,
      height: size.height,
      // A row has no frame of its own: the Repeater's host clips it.
      resizable: false,
      handlers: {},
    },
    controls,
    commands: [],
    titleCommands: [],
    // DEFAULT_FORM_TOOLBAR: spelled out, since form-model imports this
    // module and a runtime import back would be a cycle.
    toolbar: { entries: [], labels: "icons" },
    popups: [],
    code: "",
  };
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
  if (item.kind === "Store") return item.of?.trim() || null;
  if (head !== formula) return null;
  const type = item.type?.replace(/\s+/g, " ").trim();
  if (!type) return null;
  const m = /^(?:Signal\(of |Computed\(of )?List\(of (.+?)\)\)?$/.exec(type);
  return m ? m[1]! : null;
}

/** The suffix a row's control ids carry: `c_done@3` is template control
 *  `c_done` in the row whose item key is 3. */
export function rowSuffix(key: number): string {
  return `@${key}`;
}
