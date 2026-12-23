// What a designer knows about a control: the shape of the generated
// `sdk/wren/generated/designer/<Widget>.ts` files (plan
// 2026-09-25-wrench-g1.md § G1.3c). Written by the generator from a
// `@wren-control` widget's tags, its `@wren-design` properties and events,
// and the defaults the probe read off a freshly built widget. Pure data.

/** A Properties row's kind (Wrench's PropSpec kinds). */
export type DesignRowKind =
  | "text"
  | "multiline"
  | "number"
  | "boolean"
  | "enum"
  | "color"
  | "font"
  | "insets"
  | "list"
  | "path"
  | "dockLayout"
  | "readonly"
  /** A value only a formula gives (`@wren-design row=formula`): a list of
   *  records, an id the program picks. The designer binds it and stores no
   *  value for it. */
  | "formula";

/** What a text row's text is (`DesignRow.format`). */
export type DesignTextFormat = "icon" | "tracks";

/** A value a row stores (a `.wrench` file's scalar). */
export type DesignValue = string | number | boolean | null;

/** The default that is the control's own name (a Button's text). */
export const DESIGN_NAME = { name: true } as const;

export interface DesignRow {
  /** The property (and Wren member) the row edits. */
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly kind: DesignRowKind;
  /** An enum row's options. */
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** A colour row whose value may be null: the theme's default. */
  readonly theme?: boolean;
  /** What a text row's text is (`@wren-design format=`): a pixel icon's name
   *  (`icon`: the grid offers the icons), or a grid's track shares
   *  (`tracks`, `"1 1 2"`: text the widget would refuse is never stored). */
  readonly format?: DesignTextFormat;
  /** Only one control holds it true: on the whole form, or in its container. */
  readonly exclusive?: "window" | "container";
  /** The value a new control starts with. For a `derived` row it is what
   *  the probe read off a standard widget, and only the fallback: the real
   *  default depends on the control's other rows. */
  readonly default: DesignValue | typeof DESIGN_NAME;
  /** `@wren-default auto`: the row's default is whatever the reader returns
   *  on a widget built from the control's OTHER stored rows (a Button's
   *  `look` and `iconName` change the padding it reads), so a new control
   *  stores none, a stored value equal to that default is not written, and
   *  the grid compares against it. */
  readonly derived?: true;
  /** The widget's fluent setter and its reader. */
  readonly setter: string;
  readonly reader: string;
}

export interface DesignEvent {
  /** The Wren event (`Click`); its hook is `on<name>`. */
  readonly name: string;
  readonly description: string;
  /** The value class the handler's `e` is. */
  readonly sample: string;
}

/** A named child container a control holds (SplitView's panes): the
 *  designer fills it with a fresh container, and the form's controls go in
 *  it. `via` says how the widget takes it: a constructor argument (by
 *  position) or a fluent setter of one widget. */
export interface DesignSlot {
  readonly name: string;
  readonly label: string;
  readonly via:
    /** `param`: the argument's name — also the public field a made widget
     *  keeps it in (SplitView's `paneA`), how a widget built in code finds it. */
    | { readonly kind: "constructor"; readonly index: number; readonly param: string }
    | { readonly kind: "setter"; readonly member: string }
    /** One slot per value of the `list` row (a TabbedPane's pages): the
     *  slot named N is made with `member(N, box)` (`keyIndex`/`widgetIndex`
     *  are the two arguments' places). The slot's own `name` is "". */
    | {
        readonly kind: "keyed";
        readonly member: string;
        readonly keyIndex: number;
        readonly widgetIndex: number;
        readonly list: string;
      }
    /** One slot per entry of the `spec`'s list at `path` whose boolean
     *  `field` is true (`@wren-cell-template`: a table's template columns),
     *  named by the entry's `id`: the slot's controls are a cell template,
     *  built once per item of the control's rows through `member`
     *  (`cells(column) {|item, index| widget }`, `@wren-cells`). The
     *  slot's own `name` is "". The widget asks for each shown cell
     *  through its `needed` hook and gives it back through `released`
     *  (`{ key, column, cell }`). */
    | {
        readonly kind: "cells";
        readonly member: string;
        readonly needed: string;
        readonly released: string;
        readonly spec: string;
        readonly path: readonly string[];
        readonly field: string;
      };
}

/** How a flow container lays its children out: along `direction`, by the
 *  Row's/Column's own properties, or (`own`) by the widget itself (a
 *  Toolbar's spacing and overflow). */
export interface DesignFlowKind {
  readonly direction: "row" | "column";
  readonly own: boolean;
}

/** `@wren-container flow=… columns=… rowSizes=…`: a placed container that
 *  flows when its own `direction` row says "row", "column" or "grid" (a
 *  Box). `columns` is the row with a grid's column count, `rowSizes` the
 *  row with its rows' shares. */
export interface DesignFlowRows {
  readonly direction: string;
  readonly columns?: string;
  readonly rowSizes?: string;
}

/** `@wren-template`: a designer's row template fills the control's rows.
 *  `items` and `selected` name the generated members the run drives (one
 *  row per item; the picked row's item), `default` the member whose rows
 *  show when no template is given. `across` is the row (and the value of
 *  it) that lays the rows out across — each row one template wide, the
 *  list's height tall — instead of down; `picks` the boolean row saying
 *  the user may pick a row (absent from a control's rows: its widget's own
 *  answer); `fills` the boolean row saying the rows share the list's
 *  length, each row filling an equal part of it. A subclass inherits each
 *  field it does not give itself. */
export interface DesignTemplate {
  readonly items: string;
  readonly selected: string;
  readonly default?: string;
  readonly across?: { readonly key: string; readonly value: string };
  readonly picks?: string;
  readonly fills?: string;
}

/** `@wren-rows`: the control's rows are values a list's items give, each
 *  handed whole to `setter`. `items` and `selected` name the generated
 *  members the run drives, as a template's do. A subclass inherits it. */
export interface DesignRowValues {
  readonly items: string;
  readonly selected: string;
  readonly setter: string;
  /** The row's boolean a designer sets on its sketched copies (`dim=`). */
  readonly dim?: string;
}

/** The shape of a structured design value (`@wren-spec`), from the
 *  TypeScript type the spec's method takes. */
export type DesignSchema =
  | { readonly k: "string" | "number" | "boolean" }
  | { readonly k: "enum"; readonly options: readonly string[] }
  | { readonly k: "list"; readonly of: DesignSchema }
  | { readonly k: "map"; readonly of: DesignSchema }
  | { readonly k: "oneOf"; readonly of: readonly DesignSchema[] }
  | {
      readonly k: "record";
      readonly fields: readonly {
        readonly name: string;
        readonly schema: DesignSchema;
        readonly optional?: true;
      }[];
    };

/** One formula field of a spec (`@wren-formula`): where it is (`path`,
 *  the fields from the spec down to the list whose records hold it; empty:
 *  the spec's own record), its field, and where its results go in a row
 *  value (`target`, a list field of the `@wren-rows` setter's row; `or`,
 *  the field whose formula an empty one falls back to). */
export interface DesignFormula {
  readonly path: readonly string[];
  readonly field: string;
  readonly target?: string;
  readonly or?: string;
}

/** A structured design property (`@wren-spec <key>`): stored under `key`
 *  in a control's `specs`, handed whole to `member`, edited with the
 *  designer editor registered as `editor`. */
export interface DesignSpec {
  readonly key: string;
  readonly label: string;
  readonly member: string;
  readonly editor?: string;
  readonly schema: DesignSchema;
  readonly default: DesignJson;
  readonly formulas: readonly DesignFormula[];
  /** `@wren-rows-from`: the control's rows come from its Items while the
   *  spec's top-level `field` holds `value`, and from the spec otherwise. */
  readonly rowsFrom?: { readonly field: string; readonly value: string };
}

/** A JSON value (a spec's stored value). */
export type DesignJson =
  | string
  | number
  | boolean
  | null
  | readonly DesignJson[]
  | { readonly [key: string]: DesignJson };

export interface DesignerControl {
  /** The widget class (`Button`) and its Wren module. */
  readonly widget: string;
  readonly module: string;
  /** Its TypeScript file, for the generic build's import. */
  readonly file: string;
  readonly category: string;
  /** Still a supported control type, but omitted from Wrench's Toolbox. */
  readonly toolbox?: "hidden";
  readonly icon: string;
  readonly size: { readonly width: number; readonly height: number };
  /** Default sizing on a form; omitted axes use the saved fixed size. */
  readonly sizing?: {
    readonly width?: "fixed" | "hug" | "fill";
    readonly height?: "fixed" | "hug" | "fill";
  };
  readonly min: { readonly width: number; readonly height: number };
  readonly container: "place" | "flow" | null;
  /** A flow container's direction and who lays it out; null otherwise. */
  readonly flow: DesignFlowKind | null;
  /** The rows that make a placed container flow (a Box's Flow). */
  readonly flowBy?: DesignFlowRows;
  /** Its named child containers, in declaration order (none: the control
   *  itself is the one container, when it is one). */
  readonly slots: readonly DesignSlot[];
  readonly rows: readonly DesignRow[];
  readonly events: readonly DesignEvent[];
  /** A component-tray kind (`@wren-tray`, F16 § 4), not a Toolbox control:
   *  no surface, no size; its rows are the item's Properties and its
   *  constructor takes them as a map. */
  readonly tray?: true;
  /** `@wren-tray-dispose` (a tray kind's own): the instance method, taking
   *  nothing, that lets an item go when its form unloads. Without it an
   *  item is let go with its form. */
  readonly trayDispose?: string;
  /** `@wren-template` (its own or inherited): its rows come from a row template. */
  readonly template?: DesignTemplate;
  /** `@wren-exclusive-group` (its own or inherited): the control is one of
   *  a set of exclusive options, and this fluent member names its set. A
   *  designer gives every such control on a form one set per container, and
   *  each one in the designer a set of its own. */
  readonly exclusiveGroup?: string;
  /** `@wren-placed` (its own or inherited): the fluent calls a designer
   *  makes on the control in a fixed box on a form (a Button's dialog
   *  min-width undone, a caption kept on one line), in order. */
  readonly placed?: readonly (readonly [string, ...(string | number)[]])[];
  /** `@wren-design-outline` (its own or inherited): the reader whose falsy
   *  answer means the control shows nothing of itself (a Box with no border,
   *  an Image with no picture), so the designer outlines it. Without one,
   *  a control is outlined when it paints nothing at all. */
  readonly designOutline?: string;
  /** `@wren-role container` (its own, never inherited): the one plain
   *  container a designer makes when it needs a box — a slot's, a stand-in
   *  for a control no one provides, Wrap in Box, a UserControl's surface. */
  readonly role?: "container";
  /** `@wren-control order=<n>` (its own, never inherited): where the
   *  control sits in a Toolbox, before every control without one. */
  readonly order?: number;
  /** `@wren-paint-surface` (its own or inherited): the control shows a
   *  picture — painted by its program in `event`, or by itself (a picture
   *  of its own at whatever size it has). */
  readonly paintSurface?: DesignPaintSurface;
  /** `@wren-rows` (its own or inherited): its rows are values its Items give. */
  readonly rowValues?: DesignRowValues;
  /** `@wren-spec`s (its own or inherited): structured design properties. */
  readonly specs?: readonly DesignSpec[];
}

/** What a paint surface declares (`@wren-paint-surface`). With `event`, a
 *  program paints it: the event comes with a sample whose `painter` field
 *  is what it draws with, and `update` (when declared) starts each frame of
 *  an animation (its sample's `elapsed` and `now`). Without, it paints
 *  itself. */
export interface DesignPaintSurface {
  readonly event?: string;
  readonly painter?: string;
  readonly update?: string;
}

/** Why a stored spec value does not fit its schema (`at` names it), or
 *  null when it fits. Extra keys of a record are refused, so a misspelt
 *  field is not silently dropped. */
export function designJsonProblem(schema: DesignSchema, value: unknown, at: string): string | null {
  switch (schema.k) {
    case "string":
      return typeof value === "string" ? null : `${at} must be text.`;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : `${at} must be a number.`;
    case "boolean":
      return typeof value === "boolean" ? null : `${at} must be true or false.`;
    case "enum":
      return typeof value === "string" && schema.options.includes(value)
        ? null
        : `${at} must be one of ${schema.options.join(", ")}.`;
    case "list": {
      if (!Array.isArray(value)) return `${at} must be a list.`;
      for (let i = 0; i < value.length; i++) {
        const problem = designJsonProblem(schema.of, value[i], `${at}[${String(i)}]`);
        if (problem) return problem;
      }
      return null;
    }
    case "map": {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return `${at} must be a map.`;
      for (const [key, item] of Object.entries(value)) {
        const problem = designJsonProblem(schema.of, item, `${at}.${key}`);
        if (problem) return problem;
      }
      return null;
    }
    case "oneOf":
      return schema.of.some((s) => designJsonProblem(s, value, at) === null)
        ? null
        : `${at} is not a value it takes.`;
    case "record": {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return `${at} must be a map.`;
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record))
        if (!schema.fields.some((f) => f.name === key)) return `${at}.${key} is not a field.`;
      for (const field of schema.fields) {
        const item = record[field.name];
        if (item === undefined || item === null) {
          if (field.optional) continue;
          return `${at}.${field.name} is missing.`;
        }
        const problem = designJsonProblem(field.schema, item, `${at}.${field.name}`);
        if (problem) return problem;
      }
      return null;
    }
  }
}
