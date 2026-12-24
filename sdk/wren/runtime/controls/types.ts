// Control registry contract. Every Wrench control is a toolkit widget
// (plan 2026-09-25-wrench-g1.md § G1.3c): its Toolbox facts, Properties rows,
// Events rows and defaults come from the widget's generated designer
// metadata (sdk/wren/generated/designer/), plus the few rows that are the
// designer's own (Wrench rows: the name, the geometry, Tab order, a
// Button's Default/Cancel, drag and drop, Group). A control's Wren class is
// the widget's generated class. `build` is the one generic build
// (widget-control.ts).

import type { ControlSpecs } from "../spec-model.ts";
import type { DesignRows } from "../../../gui/internal/widgets/widget.ts";
import type { DrawingThread } from "../../../platform/drawing/thread.ts";
import type { Widget } from "../../../gui/toolkit.ts";
import type { DesignerControl, DesignTextFormat } from "../../bindings/designer.ts";
import { lineage, type ClassDesc, type EventDesc } from "../../bindings/define.ts";
import { designRows } from "../../bindings/model.ts";
import type { StateLooks, StateName } from "../state-looks.ts";

export type PropValue = string | number | boolean | null;

interface PropSpecBase {
  readonly key: string;
  /** Row label (`Text`, `(Name)`). */
  readonly label: string;
  /** Shown in the Properties window's description pane. */
  readonly description: string;
  /** A boolean only one control of the type may hold: setting it true on one
   *  clears it on the others — on the whole form (`true`: Button Default /
   *  Cancel), or in the same container (`"container"`: a Radio's Checked,
   *  one set per Frame or Box). */
  readonly exclusive?: true | "container";
}

/** One Properties-window row. */
export type PropSpec = PropSpecBase &
  /** `format`: what the text is (`DesignTextFormat`): an icon's name, a
   *  grid's track shares. */
  (
    | { readonly kind: "text"; readonly format?: DesignTextFormat }
    | { readonly kind: "multiline" }
    | { readonly kind: "dockLayout" }
    | {
        readonly kind: "number";
        readonly min?: number;
        readonly max?: number;
        readonly step?: number;
      }
    | { readonly kind: "boolean" }
    | {
        readonly kind: "enum";
        readonly options: readonly { readonly value: string; readonly label: string }[];
      }
    /** `theme: true` → the value may be null, meaning "follow the theme tokens". */
    | { readonly kind: "color"; readonly theme: boolean }
    | { readonly kind: "readonly" }
    /** A Font value's text (`serif 18px bold`). */
    | { readonly kind: "font" }
    /** An Insets value's text, CSS-style (`12 14`): a padding or margin. */
    | { readonly kind: "insets" }
    /** Items one per line, stored as a single newline-joined string. */
    | { readonly kind: "list" }
    | { readonly kind: "path" }
    /** A row that only a formula fills (a Repeater's Items): it has no value
     *  editor, and `=` or a click asks for the formula. `linkable`: the
     *  formula may be two-way (Link) — the control writes it back.
     *  `expects`: what the formula must give, so a binding picker offers
     *  the sources that fit first — `list` a list of items (a List, a Store
     *  or Query, or a cell or block holding a list), `cell` a writable cell
     *  holding one item (a list's picked item). */
    | {
        readonly kind: "formula";
        readonly linkable?: true;
        readonly expects?: "list" | "cell";
      }
  );

/** One Events row: an event and what its new handler stub declares — `["e"]`
 *  where the event carries a value, else nothing. */
export interface EventSpec {
  readonly name: string;
  readonly params: readonly string[];
  readonly description: string;
}

/** A built control: its widget, its stored values, and what the runtime
 *  needs to route input to it. */
export interface AnyControlInstance {
  readonly widget: Widget;
  /** Start this design image's optional isolated Wren preview. */
  preview?(
    project: ProjectDoc,
    onError: (message: string) => void,
    /** Whether this code may run. */
    mayRun: (code: readonly string[]) => Promise<boolean>,
  ): {
    stop(): void;
    update(props: Readonly<Record<string, PropValue>>): void;
    colorScheme(mode: "light" | "dark" | null): void;
  };
  /** Set a stored value (and repaint). */
  set(prop: string, value: PropValue): void;
  /** Show the control's state looks (Hover, Pressed, Selected, Focused) over
   *  the widget's own state styles; `{}` shows the widget's own. Looks equal
   *  to the ones shown paint nothing. In run mode call it once at build,
   *  before program code runs: a later call discards state styles the code
   *  made (`.hover`, `.selectedStyle`…). A form's builds call it with the
   *  control's stored looks. */
  setStates(states: StateLooks): void;
  /** Paint the widget as if it were in `state` (a designer's preview of that
   *  state's look); `null` puts it back to what it really is. Confined to the
   *  control's own widget. */
  previewState(state: StateName | null): void;
  /** A stored value, live at run time (what the user typed or picked). */
  get(prop: string): PropValue;
  /** Hear one of the widget's own events (Click, Change, Input…) with the
   *  host args its hook fired with (`{ e: sample }`). */
  on(
    event: string,
    fire: (args: Record<string, unknown>) => void,
    caller?: { readonly drawing?: DrawingThread | null },
  ): void;
  /** Give the control the keyboard focus (`focus()`, access keys). */
  focus(): void;
  /** The widget that takes the focus (a Label's `labelFor` points at it). */
  focusTarget(): Widget;
  /** Click it where the focus is (Enter for the Default button, Escape for
   *  Cancel: the focus stays in the field the user was typing in). */
  press(): void;
  /** The container widget of its slot `name` (its children go in it), or
   *  null when it has no such slot. */
  slot?(name: string): Widget | null;
  /** In a designer, sketches rows inside a control whose rows a row
   *  template fills: the template's rows, or its own default rows with
   *  these labels (null: none). */
  designRows?(rows: DesignRows | null): void;
  /** In a designer, applies the control's structured design properties
   *  (`@wren-spec`) and, for rows that are values (`@wren-rows`), sketches
   *  rows from its formulas while its Items are bound or written. */
  designSpecs?(specs: ControlSpecs | undefined, itemsBound: boolean): void;
  /** In a designer, fills the cells a control whose columns take designed
   *  cells (`@wren-cells`) shows: each shown cell of a template column, by
   *  column and sketched row (from 0; -1 for a row the sketch did not
   *  make), now and as cells come (null: stop). */
  designCells?(fill: ((column: string, index: number, cell: Widget) => void) | null): void;
  dispose(): void;
}

export type ControlMode = "design" | "run";

/** A named child container of a control: what a child's `slot` names. */
export interface ControlSlot {
  readonly name: string;
  readonly label: string;
}

/** Where a control is built. `group` names its set of exclusive options (a
 *  Radio's group): one per container on a running form. */
export interface BuildContext {
  readonly group?: string;
  /** The control's id on its form (a run build): a UserControl's instance
   *  is named after the control that places it (F15). */
  readonly controlId?: string;
}

export interface ControlType {
  /** The widget's class name (`Button`): the stored `type`. */
  readonly type: string;
  /** The widget's generated class (Help, completions). */
  readonly desc: ClassDesc;
  /** Its designer metadata. */
  readonly design: DesignerControl;
  /** Toolbox row: the class's name. */
  readonly label: string;
  readonly icon: string;
  /** A new control's name stem (`button` → button1). */
  readonly namePrefix: string;
  readonly defaultSize: { readonly width: number; readonly height: number };
  readonly minSize: { readonly width: number; readonly height: number };
  /** The Properties rows. */
  readonly props: readonly PropSpec[];
  /** First entry = default (double-click) event. */
  readonly events: readonly EventSpec[];
  /** Other controls can be drawn into it and dropped onto it (a Frame,
   *  a Box): they become its children. */
  readonly container?: boolean;
  /** A layout container (Row, Column): its children FLOW in this direction
   *  instead of sitting at Left/Top (needs `container`). */
  readonly flow?: "row" | "column";
  /** A flow container that lays its children out itself (a Toolbar):
   *  nothing applies Row/Column layout to it. */
  readonly ownFlow?: boolean;
  /** Its named child containers (a SplitView's panes, `@wren-slot`): a
   *  child sits in one of them, its first by default. Needs `container`. */
  readonly slots?: readonly ControlSlot[];
  /** A control with one slot per value of a list property (a TabbedPane's
   *  pages, one per tab): that property's key. Needs `container`. */
  readonly slotList?: string;
  /** The stored values a new control named `name` starts with. A derived
   *  row (`DesignRow.derived`) has none: a new control stores nothing for it. */
  defaultProps(name: string): Record<string, PropValue>;
  /** What every row reads on a control named `name` holding `props`: the
   *  `defaultProps`, plus each derived row's value on a widget built from
   *  the other rows (a tool Button with a glyph has no padding). Absent: no
   *  derived rows, so `defaultProps` is it. */
  propDefaults?(
    this: void,
    props: Readonly<Record<string, PropValue>>,
    name: string,
  ): Record<string, PropValue>;
  build(
    mode: ControlMode,
    props: Readonly<Record<string, PropValue>>,
    context?: BuildContext,
  ): AnyControlInstance;
  /** A widget a program made (`Button.new()`), as a running control: its
   *  values are what the program set. */
  adopt(widget: Widget, context?: BuildContext): AnyControlInstance;
  /** A widget a form's Wren code built from this control's stored values
   *  (`sourceCalls`), read and set as the running control it is, changing
   *  nothing on it: Wrench's own rows read `props`. Absent: not a widget
   *  type (a UserControl). */
  observe?(
    this: void,
    widget: Widget,
    props: Readonly<Record<string, PropValue>>,
  ): AnyControlInstance;
  /** The Wren a form's build emits after `<Class>.new(…)` for a control
   *  holding `props`: one fluent call per stored row the widget does not
   *  already have, with its value as Wren, then how a widget sits in a
   *  fixed box on a form. `color`, `font` and `insets` name the classes
   *  the source parses those rows with. Absent: not a widget type. */
  sourceCalls?(
    props: Readonly<Record<string, PropValue>>,
    names: { readonly color: string; readonly font: string; readonly insets: string },
  ): string[];
  /** The sample value class an event's `e` is (`PressSample`); null for
   *  the runtime's own (drag) events. */
  sampleOf(event: string): string | null;
  /** `sampleOf` names the whole class (a UserControl's `RatingChangedEvent`),
   *  not one `(of <type>)` fills in. */
  readonly exactSample?: true;
  /** Its controls are a row template, built once per item at run time (the
   *  Repeater, F16 § 6): they are not members of the form. Needs `container`. */
  readonly repeats?: true;
}

/** What a control's rows read when nothing was set on them: its type's
 *  `propDefaults` for the values it holds, else the plain `defaultProps`. */
export function effectiveDefaults(
  kind: Pick<ControlType, "defaultProps" | "propDefaults">,
  props: Readonly<Record<string, PropValue>>,
  name: string,
): Record<string, PropValue> {
  return kind.propDefaults ? kind.propDefaults(props, name) : kind.defaultProps(name);
}

/** Design props that are ControlSpec fields, not stored values: the name,
 *  the geometry and the Tab order. */
export const SPEC_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "left",
  "top",
  "width",
  "height",
  "tabIndex",
]);

// ── The form's rows (the hand Form descriptor, until G1.3c-2c) ─────────────

/** A descriptor's design rows as Properties rows. */
export function propSpecs(desc: ClassDesc): PropSpec[] {
  return designRows(desc).map((row): PropSpec => {
    const base = {
      key: row.key,
      label: row.label,
      description: row.description,
      ...(row.exclusive ? { exclusive: row.exclusive } : {}),
    };
    switch (row.row) {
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
      default:
        return { ...base, kind: row.row };
    }
  });
}

/** A hand descriptor's events as Events rows, in declaration order (the
 *  default event first). */
export function eventSpecs(desc: ClassDesc): EventSpec[] {
  const out = new Map<string, EventDesc>();
  for (const c of lineage(desc)) for (const [name, e] of Object.entries(c.events)) out.set(name, e);
  return [...out].map(([name, e]) => ({
    name,
    params: Object.values(e.args).some((a) => a.cls?.name !== "Event") ? Object.keys(e.args) : [],
    description: e.description,
  }));
}

/** The stored keys a new control starts as its name (a Label's Text). */
export function nameKeys(kind: ControlType): string[] {
  return kind.design.rows
    .filter((row) => typeof row.default === "object" && row.default !== null)
    .map((row) => row.key);
}
import type { ProjectDoc } from "../project-model.ts";
