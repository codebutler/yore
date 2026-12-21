// Stored control facts derived from generated designer metadata. No live widgets.
import type { DesignRow, DesignValue, DesignerControl } from "../../bindings/designer.ts";
import {
  REPEATER_GHOST_ROWS,
  REPEATER_ITEMS_KEY,
  REPEATER_ROWS_KEY,
  REPEATER_SELECTED_KEY,
} from "../repeater-model.ts";
import type { ControlType, PropSpec, PropValue } from "./types.ts";

// ── Wrench's own rows ──────────────────────────────────────────────────────
// What the designer knows about a control that the widget does not: its
// name, where it is and how it sizes (the form places it), its Tab order,
// the set it belongs to, and drag and drop (runtime-routed until the
// toolkit has a drag).

interface WrenchRow {
  readonly spec: PropSpec;
  /** Absent: a ControlSpec field, not a stored value. */
  readonly default?: PropValue;
}

const SIZING_OPTIONS = [
  { value: "fixed", label: "Fixed" },
  { value: "hug", label: "Hug" },
  { value: "fill", label: "Fill" },
] as const;

const PLACEMENT: readonly WrenchRow[] = [
  {
    spec: {
      key: "name",
      label: "(Name)",
      kind: "text",
      description:
        "The identifier code uses for this control: a member of its window (button1, or Windows.Main.button1 from elsewhere). Starts with a lowercase letter; letters, digits and underscores only.",
    },
  },
  {
    spec: {
      key: "left",
      label: "Left",
      kind: "number",
      description: "Distance from the left edge of its container, in pixels.",
    },
  },
  {
    spec: {
      key: "top",
      label: "Top",
      kind: "number",
      description: "Distance from the top edge of its container, in pixels.",
    },
  },
  {
    spec: {
      key: "width",
      label: "Width",
      kind: "number",
      min: 1,
      description: "Width of the control, in pixels.",
    },
  },
  {
    spec: {
      key: "height",
      label: "Height",
      kind: "number",
      min: 1,
      description: "Height of the control, in pixels.",
    },
  },
  {
    spec: {
      key: "widthSizing",
      label: "WidthSizing",
      kind: "enum",
      options: SIZING_OPTIONS,
      description:
        'How the control\'s width is decided: "fixed" (its Width), "hug" (its content\'s width) or "fill" (its container\'s space).',
    },
    default: "fixed",
  },
  {
    spec: {
      key: "heightSizing",
      label: "HeightSizing",
      kind: "enum",
      options: SIZING_OPTIONS,
      description:
        'How the control\'s height is decided: "fixed" (its Height), "hug" (its content\'s height) or "fill" (its container\'s space).',
    },
    default: "fixed",
  },
  {
    spec: {
      key: "colSpan",
      label: "Column Span",
      kind: "number",
      min: 1,
      description:
        "How many columns of its grid Box the control spans. Only a control in a Box laid out as a grid has it.",
    },
    default: 1,
  },
  {
    spec: {
      key: "group",
      label: "Group",
      kind: "text",
      description:
        'A set this control belongs to. this.group("digits") lists every control whose Group is digits, in Tab order. Blank is no group.',
    },
    default: "",
  },
];

/** A control the user works (it has events): its Tab order. */
const INTERACTIVE: readonly WrenchRow[] = [
  {
    spec: {
      key: "tabIndex",
      label: "TabIndex",
      kind: "number",
      min: 0,
      description: "The control's position in the form's Tab order.",
    },
  },
];

/** Every widget's drag and drop events (the toolkit's drag slice): they do
 *  not make a control one the user works with the keyboard. */
const DRAG_EVENTS: ReadonlySet<string> = new Set(["DragStart", "DragOver", "Drop", "DragEnd"]);

/** The rows of a control whose rows come from a row template (its widget
 *  declares `@wren-template`, F16 § 6.1): what the template repeats over,
 *  the item the picked row stands for, and how many rows the designer
 *  sketches. */
const TEMPLATE: readonly WrenchRow[] = [
  {
    spec: {
      key: REPEATER_ITEMS_KEY,
      label: "Items",
      kind: "formula",
      expects: "list",
      description:
        "A formula giving the items, one row each: a List, or a Signal, Computed or Fn holding one (a tray Store, or a Signal of List(of Todo)). Rows are kept by item identity, so a changed field never rebuilds its row. With no row template, a list that has a default row shows each item's text.",
    },
    default: "",
  },
  {
    spec: {
      key: REPEATER_SELECTED_KEY,
      label: "Selected",
      kind: "formula",
      linkable: true,
      expects: "cell",
      description:
        "A cell (a tray Signal, or a Store's selection) holding the item whose row is picked, two ways: picking a row sets it, setting it picks the row. A list whose rows are not picked (a Repeater that is not Selectable) never sets it.",
    },
    default: "",
  },
  {
    spec: {
      key: REPEATER_ROWS_KEY,
      label: "Rows",
      kind: "number",
      min: 1,
      max: 20,
      description:
        "Design time only: how many rows the designer draws so the layout is judged with several: the template, then faded copies, or with no template the list's own rows (Item 1, Item 2…).",
    },
    default: REPEATER_GHOST_ROWS,
  },
];

/** The rows of a control whose rows are values its Items give (its widget
 *  declares `@wren-rows`): what they follow and the item the picked row
 *  stands for. Its specs' formulas make each row (`item`, `index`). */
const VALUE_ROWS: readonly WrenchRow[] = [
  {
    spec: {
      key: REPEATER_ITEMS_KEY,
      label: "Items",
      kind: "formula",
      expects: "list",
      description:
        "A formula giving the items, one row each: a List, or a Signal, Computed or Fn holding one (a tray Store, or a Signal of List(of Contact)). Rows are kept by item identity; each row's values are its formulas over item.",
    },
    default: "",
  },
  {
    spec: {
      key: REPEATER_SELECTED_KEY,
      label: "Selected",
      kind: "formula",
      linkable: true,
      expects: "cell",
      description:
        "A cell (a tray Signal, or a Store's selection) holding the item whose row is picked, two ways: picking a row sets it, setting it picks the row.",
    },
    default: "",
  },
];

export function wrenchRows(design: DesignerControl): readonly WrenchRow[] {
  return [
    ...PLACEMENT.map((row) => {
      const mode =
        row.spec.key === "widthSizing"
          ? design.sizing?.width
          : row.spec.key === "heightSizing"
            ? design.sizing?.height
            : undefined;
      return mode === undefined ? row : { ...row, default: mode };
    }),
    // Every widget can be dragged; one with other events takes the focus.
    ...(design.events.some((e) => !DRAG_EVENTS.has(e.name)) ? INTERACTIVE : []),
    ...(design.template ? TEMPLATE : design.rowValues ? VALUE_ROWS : []),
  ];
}

export type ControlMetadata = Pick<
  ControlType,
  | "type"
  | "design"
  | "label"
  | "icon"
  | "namePrefix"
  | "defaultSize"
  | "minSize"
  | "props"
  | "container"
  | "flow"
  | "ownFlow"
  | "slots"
  | "slotList"
  | "repeats"
  | "defaultProps"
>;

export function controlMetadata(design: DesignerControl): ControlMetadata {
  const own = wrenchRows(design);
  /** A keyed slot's making (a TabbedPane's pages), if it has one. */
  const keyedVia = design.slots
    .map((s) => s.via)
    .find((via): via is Extract<typeof via, { kind: "keyed" }> => via.kind === "keyed");
  const rowSpec = (row: DesignRow): PropSpec => {
    const base = {
      key: row.key,
      label: row.label,
      description: row.description,
      ...(row.exclusive === "container"
        ? { exclusive: "container" as const }
        : row.exclusive === "window"
          ? { exclusive: true as const }
          : {}),
    };
    switch (row.kind) {
      case "number":
        return {
          ...base,
          kind: "number",
          ...(row.min !== undefined ? { min: row.min } : {}),
          ...(row.max !== undefined ? { max: row.max } : {}),
          ...(row.step !== undefined ? { step: row.step } : {}),
        };
      case "enum":
        return { ...base, kind: "enum", options: row.options ?? [] };
      case "color":
        return { ...base, kind: "color", theme: row.theme === true };
      case "text":
        return { ...base, kind: "text", ...(row.format ? { format: row.format } : {}) };
      case "formula":
        return { ...base, kind: "formula" };
      default:
        return { ...base, kind: row.kind };
    }
  };
  const props = [...own.map((r) => r.spec), ...design.rows.map(rowSpec)].sort((a, b) =>
    a.label.localeCompare(b.label),
  );
  const defaultProps = (name: string): Record<string, PropValue> => {
    const out: Record<string, PropValue> = {};
    for (const r of own) if (r.default !== undefined) out[r.spec.key] = r.default;
    for (const row of design.rows)
      if (!row.derived && row.kind !== "formula") out[row.key] = designDefault(row.default, name);
    return out;
  };
  return {
    type: design.widget,
    design,
    label: design.widget,
    icon: design.icon,
    namePrefix: design.widget,
    defaultSize: design.size,
    minSize: design.min,
    props,
    ...(design.container ? { container: true } : {}),
    ...(design.flow ? { flow: design.flow.direction } : {}),
    ...(design.flow?.own ? { ownFlow: true } : {}),
    // A keyed slot's names come from a list row and a cell template's from
    // a spec (control-tree.ts slotNames): neither is a fixed slot.
    ...(design.slots.some((s) => s.via.kind !== "keyed" && s.via.kind !== "cells")
      ? {
          slots: design.slots
            .filter((s) => s.via.kind !== "keyed" && s.via.kind !== "cells")
            .map((s) => ({ name: s.name, label: s.label })),
        }
      : {}),
    ...(keyedVia ? { slotList: keyedVia.list } : {}),
    ...(design.template ? { repeats: true as const } : {}),
    defaultProps,
  };
}

/** A design default: a stored value, or the control's name (`NAME`). */
function designDefault(value: DesignRow["default"], name: string): PropValue {
  return typeof value === "object" && value !== null ? name : (value as DesignValue);
}
