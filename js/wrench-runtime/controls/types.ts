// Control registry contract — data + one factory per control. Lives apart
// from registry.ts so a control module can import the shared prop list
// without a circular load (registry.ts imports every control module).

import type { KeyStrokeSample, Widget } from "../../../sdk/gui/toolkit.ts";

export type PropValue = string | number | boolean | null;

/** What a control's own method returns to code: a value, or a List of
 *  texts (a FileList's files). */
export type CallResult = PropValue | readonly string[];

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
  /** What a new handler stub declares: `["e"]` where the Event carries
   *  something (keys, mouse, drags), else nothing. Every handler is passed
   *  one Event either way; one that declares no parameter ignores it. */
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
  /** What the control itself does with a key (run-bridge's
   *  ControlKeyDefault): "replay" when `applyKey` can do it after a KeyDown
   *  handler that did not call preventDefault(). Absent: the generic rule. */
  keyDefault?(sample: KeyStrokeSample): "replay" | "native" | "none";
  /** Apply a held key's default (only keys keyDefault calls "replay"). */
  applyKey?(sample: KeyStrokeSample): void;
  /** One of the type's own methods (a PictureBox's `line`), run on the live
   *  control; absent when the type's methods are the runtime's business (a
   *  list's addItem). Throws a readable error for bad arguments. */
  call?(name: string, args: readonly unknown[]): CallResult;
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
  /** Methods beyond the properties (a PictureBox's drawing, CommonDialog's
   *  show…). The prelude adds setFocus/move/bringToFront/sendToBack to every
   *  visual control. */
  readonly methods?: readonly MethodSpec[];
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
    group: "",
    foreColor: null,
    backColor: null,
    fontName: "",
    fontSize: 14,
    fontBold: false,
    fontItalic: false,
    fontUnderline: false,
    draggable: false,
    allowDrop: false,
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

/** Group: the name of a set of controls code reaches as one list —
 *  `this.group("digits")`, in Tab order. Not stored until it is set. */
export const GROUP_SPEC: PropSpec = {
  key: "group",
  label: "Group",
  kind: "text",
  description:
    'A set this control belongs to. this.group("digits") lists every control whose Group is digits, in Tab order — a keypad or a board as one list. Blank is no group.',
};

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
    description:
      "Text to keep with the control. In code, tag holds any value (a Map, a List, a number) and starts as this text.",
  },
  GROUP_SPEC,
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

/** Drag and drop (F17). A drag carries data from a `draggable` control to
 *  one whose `allowDrop` is on; Filer's files drop on the same targets.
 *  Row, Column, Shape and Line pick these by key like the rest. */
function dragSpecs(): PropSpec[] {
  return [
    {
      key: "draggable",
      label: "Draggable",
      kind: "boolean",
      description:
        "Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.",
    },
    {
      key: "allowDrop",
      label: "AllowDrop",
      kind: "boolean",
      description:
        "Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).",
    },
  ];
}

// ── Events every visual control can raise (F5, M1.7) ────────────────────
// Each handler gets one Event: key events carry `e.key` (the DOM key string)
// and the modifiers, mouse events `e.button`, `e.x`/`e.y` (pixels from the
// control's top-left) and the modifiers; `e.preventDefault()` stops a key's
// default (the character typed, the Default button) or a press's click.

export const FOCUS_EVENTS: readonly EventSpec[] = [
  { name: "GotFocus", params: [], description: "The control received the keyboard focus." },
  { name: "LostFocus", params: [], description: "The control lost the keyboard focus." },
];

export const KEY_EVENTS: readonly EventSpec[] = [
  {
    name: "KeyDown",
    params: ["e"],
    description:
      'A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).',
  },
  {
    name: "KeyUp",
    params: ["e"],
    description: "A key came up while the control had the focus: e.key and the modifiers.",
  },
];

/** The drag and drop events of a control or the form (F17). Each handler
 *  gets one DragEvent `e`. */
export function dragEvents(what: "control" | "form"): EventSpec[] {
  const target: EventSpec[] = [
    {
      name: "DragOver",
      params: ["e"],
      description: `A drag is over the ${what} (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.`,
    },
    {
      name: "Drop",
      params: ["e"],
      description: `Something was dropped on the ${what} (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.`,
    },
  ];
  // A form is never dragged itself.
  if (what === "form") return target;
  return [
    {
      name: "DragStart",
      params: ["e"],
      description:
        "The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.",
    },
    ...target,
    {
      name: "DragEnd",
      params: ["e"],
      description:
        "A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).",
    },
  ];
}

export const MOUSE_EVENTS: readonly EventSpec[] = [
  {
    name: "MouseDown",
    params: ["e"],
    description:
      'A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.',
  },
  {
    name: "MouseUp",
    params: ["e"],
    description: "A mouse button came up over the control: e.button, e.x, e.y.",
  },
  {
    name: "MouseMove",
    params: ["e"],
    description: "The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.",
  },
  ...dragEvents("control"),
];

/** The focus, key and mouse events of a control that takes the focus. */
export const INPUT_EVENTS: readonly EventSpec[] = [...FOCUS_EVENTS, ...KEY_EVENTS, ...MOUSE_EVENTS];

// ── Spec builders the control modules share ─────────────────────────────

/** `text` on a control that shows it: a Button's face, a Label, a CheckBox
 *  or RadioButton's words, a GroupBox's title (M1.9: one name everywhere). */
export function textSpec(description: string, multiline = false): PropSpec {
  return {
    key: "text",
    label: "Text",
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

/** Methods every control with a run-time widget has. */
export const VISUAL_METHODS: readonly MethodSpec[] = [
  { name: "setFocus", params: [], description: "Gives the control the keyboard focus." },
  { name: "move", params: ["left", "top"], description: "Moves the control." },
  {
    name: "move",
    params: ["left", "top", "width", "height"],
    description: "Moves and resizes the control in one step.",
  },
  {
    name: "bringToFront",
    params: [],
    description: "Puts the control in front of the other controls in its container.",
  },
  {
    name: "sendToBack",
    params: [],
    description: "Puts the control behind the other controls in its container.",
  },
];

/** A list control's stored rows: the items it starts with and Sorted. In
 *  code, `items` is the live list and `selectedIndex` / `selected` the
 *  selection (null: none) — run-time state, not properties to design. */
export const LIST_SPECS: readonly PropSpec[] = [
  {
    key: "items",
    label: "Items",
    kind: "list",
    description: "The items the control starts with, one per line. Code changes them with items.",
  },
  booleanSpec("sorted", "Sorted", "Whether the items are shown in alphabetical order."),
];
