// Control registry contract. Each control module declares its class as a
// binding descriptor (on model/control.ts's Control or VisualControl) and
// hands it to `control()` with its Toolbox metadata and one `build`. The
// Properties rows, their defaults, the event rows, the Wren class, the host
// dispatch, completions and Help's pages all come from that descriptor.
// Lives apart from registry.ts so a control module can import it without a
// circular load (registry.ts imports every control module).

import type { KeyStrokeSample, Widget } from "../../../gui/toolkit.ts";
import {
  NAME,
  lineage,
  type ClassDesc,
  type EventDesc,
  type HostKeys,
  type MethodsImpl,
  type PropsImpl,
} from "../../bindings/define.ts";
import { designProps, designRows } from "../../bindings/model.ts";

export type PropValue = string | number | boolean | null;

interface PropSpecBase {
  readonly key: string;
  /** Row label, PascalCase (`Text`, `(Name)`). */
  readonly label: string;
  /** Shown in the Properties window's description pane. */
  readonly description: string;
  /** A boolean only one control of the type may hold: setting it true on one
   *  clears it on the others — on the whole form (`true`: Button Default /
   *  Cancel), or in the same container (`"container"`: RadioButton Value,
   *  one set per GroupBox/PictureBox, as VB6 groups OptionButtons). */
  readonly exclusive?: true | "container";
}

/** One Properties-window row — derived from a descriptor prop's `design`
 *  (designRows), never written by hand. */
export type PropSpec = PropSpecBase &
  (
    | { readonly kind: "text" }
    | { readonly kind: "multiline" }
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
    /** The Font row: reads/writes fontName, fontSize, fontBold, fontItalic
     *  and fontUnderline as one value. */
    | { readonly kind: "font" }
    /** Items one per line, stored as a single newline-joined string. */
    | { readonly kind: "list" }
    | { readonly kind: "path" }
  );

/** One Events row: an event and what its new handler stub declares — `["e"]`
 *  where the Event carries something (keys, mouse, drags), else nothing.
 *  Derived from the descriptor's events. */
export interface EventSpec {
  readonly name: string;
  readonly params: readonly string[];
  readonly description: string;
}

/** A class's own host members that its stored values do not answer: the
 *  methods it declares (a PictureBox's drawing, a FileList's reload), and
 *  props it answers itself (a list's selection). */
export type ControlMembers<D extends ClassDesc> = {
  readonly props?: Partial<PropsImpl<D["props"]>>;
} & ([HostKeys<D["methods"]>] extends [never]
  ? { readonly methods?: never }
  : { readonly methods: MethodsImpl<D["methods"]> });

interface InstanceBase {
  readonly widget: Widget;
  /** A container's box its controls are placed in, when it is not the
   *  widget itself (a Row's flow box). Its top-left is their (0, 0). */
  readonly content?: Widget;
  /** Set a stored value (and repaint). */
  set(prop: string, value: PropValue): void;
  /** A stored value, live at run time (what the user typed or picked). */
  get(prop: string): PropValue;
  on(event: string, fire: () => void): void;
  /** Give the control the keyboard focus (`setFocus`, access keys). */
  focus(): void;
  /** Do what a click does, focus included (an access key). A control with
   *  no click action ignores it. */
  activate(): void;
  /** Click it where the focus is (Enter for the Default button, Escape for
   *  Cancel: the focus stays in the field the user was typing in, as VB6
   *  leaves it). */
  press(): void;
  /** What the control itself does with a key (run-bridge's
   *  ControlKeyDefault): "replay" when `applyKey` can do it after a KeyDown
   *  handler that did not call preventDefault(). Absent: the generic rule. */
  keyDefault?(sample: KeyStrokeSample): "replay" | "native" | "none";
  /** Apply a held key's default (only keys keyDefault calls "replay"). */
  applyKey?(sample: KeyStrokeSample): void;
  dispose(): void;
}

/** A built control of class `D`: its members typed against `D`. */
export interface ControlInstance<D extends ClassDesc> extends InstanceBase {
  /** The class's own host members (see ControlMembers). */
  readonly members?: ControlMembers<D>;
}

/** A built control, whatever its class: how the registry, the designer and
 *  the runtime hold one. The host side of its members is assembled from its
 *  class descriptor (control-host.ts). */
export interface AnyControlInstance extends InstanceBase {
  readonly members?: {
    readonly props?: Readonly<
      Record<string, { get(): unknown; set?(value: never): unknown } | undefined>
    >;
    readonly methods?: Readonly<Record<string, (args: never, caller: never) => unknown>>;
  };
}

export type ControlMode = "design" | "run";

/** Where a control is built. `group` names its set of exclusive options (a
 *  RadioButton's native group): one per container on a running form;
 *  `name` is how its own errors name it (a list's `list1.items[]: …`). */
export interface BuildContext {
  readonly group?: string;
  readonly name?: string;
}

export interface ControlType {
  readonly type: string;
  /** The class code sees (`Button`), and every reader's source. */
  readonly desc: ClassDesc;
  /** Toolbox row: the class's name. */
  readonly label: string;
  readonly icon: string;
  readonly namePrefix: string;
  readonly defaultSize: { readonly width: number; readonly height: number };
  readonly minSize: { readonly width: number; readonly height: number };
  /** The Properties rows (derived from the descriptor's design metadata). */
  readonly props: readonly PropSpec[];
  /** First entry = default (double-click) event. */
  readonly events: readonly EventSpec[];
  /** A Label's access key moves the focus to the next control in Tab order
   *  instead of activating the control itself. */
  readonly accessKeyFocusesNext?: boolean;
  /** An `&` in its `text` marks its access key (Button, Label, CheckBox,
   *  RadioButton, GroupBox; not a TextBox's typed text). */
  readonly mnemonic?: boolean;
  /** Its items are code's (M1.10): "items" — a list code fills (`items`
   *  is a live sequence; `selectedIndex` / `selected`); "files" — a folder's
   *  files (`items` is a List it reads; the selection likewise). */
  readonly list?: "items" | "files";
  /** Other controls can be drawn into it and dropped onto it (GroupBox,
   *  PictureBox): they become its children — placed in its frame, moving,
   *  hiding and disabling with it, and grouping RadioButtons per container. */
  readonly container?: boolean;
  /** A layout container (Row, Column): its children FLOW in this direction
   *  instead of sitting at Left/Top (needs `container`). */
  readonly flow?: "row" | "column";
  /** The stored values a new control named `name` starts with. */
  defaultProps(name: string): Record<string, PropValue>;
  build(
    mode: ControlMode,
    props: Readonly<Record<string, PropValue>>,
    context?: BuildContext,
  ): AnyControlInstance;
}

/** The keys the Font row stands for, in the order they are stored. */
export const FONT_KEYS = [
  "fontName",
  "fontSize",
  "fontBold",
  "fontItalic",
  "fontUnderline",
] as const;

/** A new control's Font: the default face at 14 pixels, no styles. */
const FONT_DEFAULTS: Record<(typeof FONT_KEYS)[number], PropValue> = {
  fontName: "",
  fontSize: 14,
  fontBold: false,
  fontItalic: false,
  fontUnderline: false,
};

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

/** A class's events as Events rows, in declaration order (the default
 *  event first). A handler's stub declares `e` unless the event carries
 *  only the plain Event. */
export function eventSpecs(desc: ClassDesc): EventSpec[] {
  const out = new Map<string, EventDesc>();
  for (const c of lineage(desc)) for (const [name, e] of Object.entries(c.events)) out.set(name, e);
  return [...out].map(([name, e]) => ({
    name,
    params: Object.values(e.args).some((a) => a.cls?.name !== "Event") ? Object.keys(e.args) : [],
    description: e.description,
  }));
}

/** A new control's stored values, from its design defaults: every design
 *  prop that is not a ControlSpec field, the Font row as its five keys. */
export function designDefaults(desc: ClassDesc, name: string): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const [key, p] of designProps(desc)) {
    if (SPEC_FIELDS.has(key)) continue;
    if (p.type.type === "value" && p.type.cls?.name === "Font") {
      Object.assign(out, FONT_DEFAULTS);
      continue;
    }
    const d = p.design.default;
    if (d === undefined)
      throw new Error(`${desc.name}.${key}: a stored prop needs a design default.`);
    out[key] = d === NAME ? name : d;
  }
  return out;
}

/** A control type from its class descriptor, its Toolbox metadata and its
 *  one `build`. */
export function control<D extends ClassDesc>(
  desc: D,
  spec: Omit<ControlType, "desc" | "label" | "props" | "events" | "defaultProps" | "build"> & {
    build(
      mode: ControlMode,
      props: Readonly<Record<string, PropValue>>,
      context?: BuildContext,
    ): ControlInstance<D>;
  },
): ControlType {
  return {
    ...spec,
    desc,
    label: desc.name,
    props: propSpecs(desc),
    events: eventSpecs(desc),
    defaultProps: (name) => designDefaults(desc, name),
  };
}

/** The Alignment options (Label, TextBox). */
export const ALIGNMENT = [
  ["left", "Left"],
  ["right", "Right"],
  ["center", "Center"],
] as const;

/** A Label's: its lines may also be justified. */
export const LABEL_ALIGNMENT = [...ALIGNMENT, ["justify", "Justify"]] as const;

/** The VerticalAlignment options: where the text sits between the control's
 *  top and bottom (each type keeps its own default — what it drew before). */
export const VERTICAL_ALIGNMENT = [
  ["top", "Top"],
  ["middle", "Middle"],
  ["bottom", "Bottom"],
] as const;

export type VerticalAlignment = (typeof VERTICAL_ALIGNMENT)[number][0];

/** A stored VerticalAlignment, or the type's default. */
export function verticalAlignmentOf(
  value: PropValue | undefined,
  fallback: VerticalAlignment,
): VerticalAlignment {
  return value === "top" || value === "middle" || value === "bottom" ? value : fallback;
}

/** The toolkit row alignment a VerticalAlignment is on a row-shaped control
 *  (a CheckBox's box and caption). */
export function rowAlignOf(value: VerticalAlignment): "start" | "center" | "end" {
  return value === "top" ? "start" : value === "bottom" ? "end" : "center";
}

/** The stored keys a new control starts as its name (a Label's Text): the
 *  design props whose default is `NAME`. */
export function nameKeys(desc: ClassDesc): string[] {
  return designProps(desc)
    .filter(([key, p]) => !SPEC_FIELDS.has(key) && p.design.default === NAME)
    .map(([key]) => key);
}
