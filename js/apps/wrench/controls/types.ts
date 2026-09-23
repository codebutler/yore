// Control registry contract — data + one factory per control. Lives apart
// from registry.ts so a control module can import the shared prop list
// without a circular load (registry.ts imports every control module).

import type { Widget } from "../../../../sdk/gui/toolkit.ts";

export type PropValue = string | number | boolean | null;

interface PropSpecBase {
  readonly key: string;
  /** Row label, VB6-cased (`Caption`, `(Name)`). */
  readonly label: string;
  /** Shown in the Properties window's description pane. */
  readonly description: string;
  /** A boolean only one control of the type may hold: setting it true on one
   *  clears it on the others — on the whole form (`true`: Button Default /
   *  Cancel), or in the same container (`"container"`: RadioButton Value,
   *  one set per GroupBox/PictureBox, as VB6 groups OptionButtons). */
  readonly exclusive?: boolean | "container";
}

/** Drives the Properties pane (F2) AND the generated Wren object (F4). F3
 *  added `font` (one row over the five `font*` props), `list` (a newline-
 *  joined string) and `path` (a VFS path, picked with the file picker). */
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

export interface EventSpec {
  readonly name: string;
  readonly params: readonly string[];
  /** One line for the Object Browser and completion. */
  readonly description?: string;
}

/** A method a control's Wren object has beyond its properties. Wren
 *  overloads by arity, so one name may appear once per parameter count. */
export interface MethodSpec {
  readonly name: string;
  readonly params: readonly string[];
  /** A read-only getter (`List1.listCount`), not a call. */
  readonly getter?: boolean;
  readonly description: string;
}

/** Setting `prop` from code raises `event`, as VB6 does (TextBox.Text raises
 *  Change). `when` limits it to one new value (RadioButton Value = True). */
export interface SetEvent {
  readonly prop: string;
  readonly event: string;
  readonly when?: PropValue;
}

export interface ControlInstance {
  readonly widget: Widget;
  set(prop: string, value: PropValue): void;
  /** Live value at run time (`Text1.text`). */
  get(prop: string): PropValue;
  on(event: string, fire: (args: PropValue[]) => void): void;
  /** Give the control the keyboard focus (`setFocus`, access keys). */
  focus(): void;
  /** Do what a click does (access keys, the Default/Cancel buttons). A
   *  control with no click action ignores it. */
  activate(): void;
  /** One of the type's own methods (a PictureBox's `line`), run on the live
   *  control; absent when the type's methods are the runtime's business (a
   *  list's addItem). Throws a readable error for bad arguments. */
  call?(name: string, args: readonly unknown[]): PropValue;
  dispose(): void;
}

export type ControlMode = "design" | "run";

/** Where a control is built. `group` names its set of exclusive options (a
 *  RadioButton's native group): one per container on a running form. */
export interface BuildContext {
  readonly group?: string;
}

export interface ControlType {
  readonly type: string;
  /** Toolbox row. */
  readonly label: string;
  readonly icon: string;
  readonly namePrefix: string;
  readonly defaultSize: { readonly width: number; readonly height: number };
  readonly minSize: { readonly width: number; readonly height: number };
  readonly props: readonly PropSpec[];
  /** First entry = default (double-click) event. */
  readonly events: readonly EventSpec[];
  /** Methods beyond the properties (list items, CommonDialog's show…). The
   *  prelude adds setFocus/move/zOrder/refresh to every visual control. */
  readonly methods?: readonly MethodSpec[];
  /** A Label's access key moves the focus to the next control in Tab order
   *  instead of activating the control itself. */
  readonly accessKeyFocusesNext?: boolean;
  /** Properties whose assignment from code raises an event (VB6's rule). */
  readonly firesOnSet?: readonly SetEvent[];
  /** Other controls can be drawn into it and dropped onto it (GroupBox,
   *  PictureBox): they become its children — placed in its frame, moving,
   *  hiding and disabling with it, and grouping RadioButtons per container. */
  readonly container?: boolean;
  /** A layout container (Row, Column): its children FLOW in this direction
   *  instead of sitting at Left/Top (needs `container`). */
  readonly flow?: "row" | "column";
  /** false → a component with no run-time widget (Timer, CommonDialog):
   *  the designer shows a fixed-size tile, the running form shows nothing. */
  readonly visual: boolean;
  defaultProps(name: string): Record<string, PropValue>;
  build(
    mode: ControlMode,
    props: Readonly<Record<string, PropValue>>,
    context?: BuildContext,
  ): ControlInstance;
}

/** The keys every visual control stores in its `props` record, with their
 *  defaults. `name` and the geometry are fields on the ControlSpec. */
export function commonDefaults(_name: string): Record<string, PropValue> {
  return {
    enabled: true,
    visible: true,
    toolTip: "",
    tag: "",
    foreColor: null,
    backColor: null,
    fontName: "",
    fontSize: 14,
    fontBold: false,
    fontItalic: false,
    fontUnderline: false,
    dragMode: "manual",
    dragIcon: "",
    acceptFiles: false,
  };
}

/** The keys the Font row stands for, in the order they are stored. */
export const FONT_KEYS = [
  "fontName",
  "fontSize",
  "fontBold",
  "fontItalic",
  "fontUnderline",
] as const;

/** Common props every visual control carries. Geometry and `name` read and
 *  write ControlSpec fields; the rest live in `props`. The Properties window
 *  and the Wren object model (F4) read this one list. */
export const COMMON_PROPS: readonly PropSpec[] = [
  {
    key: "name",
    label: "(Name)",
    kind: "text",
    description:
      "The identifier code uses for this control. Starts with a capital letter; letters, digits and underscores only.",
  },
  {
    key: "left",
    label: "Left",
    kind: "number",
    description: "Distance from the left edge of the form, in pixels.",
  },
  {
    key: "top",
    label: "Top",
    kind: "number",
    description: "Distance from the top edge of the form, in pixels.",
  },
  {
    key: "width",
    label: "Width",
    kind: "number",
    min: 1,
    description: "Width of the control, in pixels.",
  },
  {
    key: "height",
    label: "Height",
    kind: "number",
    min: 1,
    description: "Height of the control, in pixels.",
  },
  {
    key: "enabled",
    label: "Enabled",
    kind: "boolean",
    description: "Whether the control responds to the user.",
  },
  {
    key: "visible",
    label: "Visible",
    kind: "boolean",
    description: "Whether the control is shown at run time. The designer always shows it.",
  },
  {
    key: "tabIndex",
    label: "TabIndex",
    kind: "number",
    min: 0,
    description: "The control's position in the form's Tab order.",
  },
  {
    key: "toolTip",
    label: "ToolTipText",
    kind: "text",
    description: "Text shown when the pointer rests on the control at run time.",
  },
  {
    key: "tag",
    label: "Tag",
    kind: "text",
    description: "Any text you want to keep with the control; code can read it.",
  },
  {
    key: "foreColor",
    label: "ForeColor",
    kind: "color",
    theme: true,
    description: "Text colour. Theme follows the desktop's light/dark palette.",
  },
  {
    key: "backColor",
    label: "BackColor",
    kind: "color",
    theme: true,
    description: "Background colour. Theme follows the desktop's light/dark palette.",
  },
  {
    key: "font",
    label: "Font",
    kind: "font",
    description: "The face, size and style (bold, italic, underline) of the control's text.",
  },
  ...dragSpecs(),
];

/** Drag and drop (F17): how a control starts a drag, what follows the
 *  pointer while it does, and whether files dropped from Filer land on it.
 *  Row, Column, Shape and Line pick these by key like the rest. */
function dragSpecs(): PropSpec[] {
  return [
    {
      key: "dragMode",
      label: "DragMode",
      kind: "enum",
      description:
        "Manual: the control drags only when code calls its drag() method (usually in MouseDown). Automatic: pressing the control starts a drag at once, and it raises no Click or Mouse events of its own.",
      options: [
        { value: "manual", label: "0 - Manual" },
        { value: "automatic", label: "1 - Automatic" },
      ],
    },
    {
      key: "dragIcon",
      label: "DragIcon",
      kind: "path",
      description:
        "A picture that follows the pointer while the control is dragged. Empty shows an outline of the control instead.",
    },
    {
      key: "acceptFiles",
      label: "AcceptFiles",
      kind: "boolean",
      description:
        "Whether files dragged from Filer can be dropped on the control at run time: each drop raises FilesDropped with their paths.",
    },
  ];
}

// ── Events every visual control can raise (F5) ──────────────────────────
// VB6's arguments, plain-named: `shift` is a bitmask (Modifiers.shift 1,
// Modifiers.ctrl 2, Modifiers.alt 4), `button` too (Mouse.left 1, right 2,
// middle 4), `x`/`y` are pixels from the control's top-left, `keyCode` is the
// key's number (Keys.enter, Keys.a …) and KeyPress's `key` is the character.

export const FOCUS_EVENTS: readonly EventSpec[] = [
  { name: "GotFocus", params: [], description: "The control received the keyboard focus." },
  { name: "LostFocus", params: [], description: "The control lost the keyboard focus." },
];

export const KEY_EVENTS: readonly EventSpec[] = [
  {
    name: "KeyDown",
    params: ["keyCode", "shift"],
    description: "A key went down while the control had the focus.",
  },
  {
    name: "KeyUp",
    params: ["keyCode", "shift"],
    description: "A key came up while the control had the focus.",
  },
  {
    name: "KeyPress",
    params: ["key"],
    description: "A key that types a character was pressed; `key` is that character.",
  },
];

/** DragDrop, DragOver and FilesDropped for a control or the form (F17).
 *  Every control with mouse events is a place something can be dropped. */
export function dragEvents(what: "control" | "form"): EventSpec[] {
  return [
    {
      name: "DragDrop",
      params: ["source", "x", "y"],
      description: `A dragged control was dropped on the ${what}. \`source\` is that control; x and y are where, from the ${what}'s top-left.`,
    },
    {
      name: "DragOver",
      params: ["source", "x", "y", "state"],
      description: `A dragged control is over the ${what}. \`state\` is Drag.enter as it arrives, Drag.over as it moves, and Drag.leave as it goes.`,
    },
    {
      name: "FilesDropped",
      params: ["paths", "x", "y"],
      description: `Files were dropped on the ${what} from Filer (AcceptFiles must be on). \`paths\` is a list of their full paths.`,
    },
  ];
}

export const MOUSE_EVENTS: readonly EventSpec[] = [
  {
    name: "MouseDown",
    params: ["button", "shift", "x", "y"],
    description: "A mouse button went down over the control.",
  },
  {
    name: "MouseUp",
    params: ["button", "shift", "x", "y"],
    description: "A mouse button came up over the control.",
  },
  {
    name: "MouseMove",
    params: ["button", "shift", "x", "y"],
    description: "The pointer moved over the control; `button` holds the buttons down.",
  },
  ...dragEvents("control"),
];

/** The focus, key and mouse events of a control that takes the focus. */
export const INPUT_EVENTS: readonly EventSpec[] = [...FOCUS_EVENTS, ...KEY_EVENTS, ...MOUSE_EVENTS];

// ── Spec builders the control modules share ─────────────────────────────

export function captionSpec(description: string, multiline = false): PropSpec {
  return {
    key: "caption",
    label: "Caption",
    kind: multiline ? "multiline" : "text",
    description,
  };
}

export function numberSpec(
  key: string,
  label: string,
  description: string,
  bounds: { min?: number; max?: number } = {},
): PropSpec {
  return { key, label, kind: "number", description, ...bounds };
}

export function booleanSpec(key: string, label: string, description: string): PropSpec {
  return { key, label, kind: "boolean", description };
}

export function alignmentSpec(description: string): PropSpec {
  return {
    key: "alignment",
    label: "Alignment",
    kind: "enum",
    description,
    options: [
      { value: "left", label: "0 - Left Justify" },
      { value: "right", label: "1 - Right Justify" },
      { value: "center", label: "2 - Center" },
    ],
  };
}

/** VB6's list methods, plain-named. Indexes count from 0 in display order
 *  (sorted when Sorted is on), as ListIndex does. */
export const LIST_METHODS: readonly MethodSpec[] = [
  { name: "addItem", params: ["text"], description: "Adds an item to the end of the list." },
  {
    name: "addItem",
    params: ["text", "index"],
    description: "Inserts an item so it lands at index (from 0).",
  },
  { name: "removeItem", params: ["index"], description: "Removes the item at index (from 0)." },
  { name: "clear", params: [], description: "Removes every item." },
  { name: "item", params: ["index"], description: "The text of the item at index (from 0)." },
  { name: "listCount", params: [], getter: true, description: "How many items the list holds." },
];

/** Methods every control with a run-time widget has. */
export const VISUAL_METHODS: readonly MethodSpec[] = [
  { name: "setFocus", params: [], description: "Gives the control the keyboard focus." },
  { name: "move", params: ["left", "top"], description: "Moves the control." },
  {
    name: "move",
    params: ["left", "top", "width", "height"],
    description: "Moves and resizes the control in one step.",
  },
  { name: "zOrder", params: [], description: "Brings the control in front of the others." },
  {
    name: "zOrder",
    params: ["position"],
    description: "0 brings the control to the front, 1 sends it to the back.",
  },
  {
    name: "refresh",
    params: [],
    description: "Repaints the control (it already repaints on every change).",
  },
  {
    name: "drag",
    params: [],
    description:
      "Starts dragging the control (DragMode Manual); call it in MouseDown. Releasing the button drops it: DragDrop runs on whatever is under the pointer.",
  },
  {
    name: "drag",
    params: ["action"],
    description:
      "Drag.begin starts a drag, Drag.end drops it where the pointer is now, Drag.cancel stops it without a drop.",
  },
];

export const LIST_SPECS: readonly PropSpec[] = [
  {
    key: "list",
    label: "List",
    kind: "list",
    description: "The items the control shows, one per line.",
  },
  numberSpec(
    "listIndex",
    "ListIndex",
    "Which item is selected, counting from 0; -1 selects none.",
    { min: -1 },
  ),
  booleanSpec("sorted", "Sorted", "Whether the items are shown in alphabetical order."),
];
