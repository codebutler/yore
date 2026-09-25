// Control and VisualControl — the base classes of every Wrench control, and
// the prop and event groups the control types share. Pure descriptors: each
// control module (controls/*.ts) declares its class on one of these bases,
// and everything a program or the designer sees of a control — the Wren
// class, the host dispatch, the Properties rows and their defaults, Help's
// pages, completions — comes from them.
//
// A control's host id is the designer's (`c_9f2`): the prelude makes one
// object per control (`Button.new_("c_9f2").bind_("button1", "f_1")`), its
// form's run class answers the control's getter with it (`button1`, M2), and
// the runtime resolves the id on every call (BindContext.instances). Touching a control loads its form first: its `id_` — what
// every host member sends as `self` — runs WrenchForms_.ensure_, so
// Form_Load runs in place, as VB6 loads a form the first time code touches it.
//
// Events are the VM's (listeners "vm"): a control keeps its on<Event> blocks
// itself, and the runtime runs the form's handler, then the block, with one
// Event (prelude.ts WrenchHost_.run_).

import {
  NAME,
  classRef,
  ctor,
  defineClass,
  event,
  method,
  prop,
  type EventDesc,
} from "../../bindings/define.ts";
import { t, type Params } from "../../bindings/types.ts";
import { Font } from "../../generated/std/font/Font.ts";
import { OPTIONAL_COLOR } from "./color.ts";
import { DragEvent, Event, KeyEvent, MouseEvent } from "./events.ts";

type EventClass = typeof Event | typeof KeyEvent | typeof MouseEvent | typeof DragEvent;

/** A Wrench event: its handler (and on<Event> block) gets one `e` of `cls`. */
export function wrenchEvent(
  cls: EventClass,
  description: string,
  options?: { readonly subscribable?: boolean },
): EventDesc<Params> {
  return event({ e: t.value(cls) }, description, options);
}

// ── Props every control has ────────────────────────────────────────────────

// Prop builders for the control types' own rows. Each is a runtime prop
// and its Properties row with the value a new control starts with.

/** A text row (any value, taken as its text); `NAME` starts it as the
 *  control's name. */
export const textProp = (
  label: string,
  description: string,
  options: { readonly multiline?: boolean; readonly default?: string | typeof NAME } = {},
) =>
  prop(t.text, description, {
    design: {
      label,
      ...(options.multiline ? { row: "multiline" as const } : {}),
      default: options.default ?? "",
    },
  });

export const boolProp = (label: string, description: string, def = false) =>
  prop(t.bool, description, { design: { label, default: def } });

export const numProp = (
  label: string,
  description: string,
  def: number,
  bounds: { readonly min?: number; readonly max?: number } = {},
) => prop(t.num, description, { design: { label, default: def, ...bounds } });

/** An enum row: [value, label] options, the first value the default unless
 *  `def` says otherwise. */
export const enumProp = <
  const O extends readonly [
    readonly [string, string],
    readonly [string, string],
    ...(readonly [string, string])[],
  ],
>(
  label: string,
  description: string,
  options: O,
  def: O[number][0] = options[0][0],
) =>
  prop(
    t.enum(
      options.map(([value]) => value) as unknown as [O[number][0], O[number][0], ...O[number][0][]],
    ),
    description,
    {
      design: {
        label,
        options: options.map(([value, text]) => ({ value, label: text })),
        default: def,
      },
    },
  );

/** A colour row; null (the default) follows the theme. */
export const colorProp = (label: string, description: string) =>
  prop(OPTIONAL_COLOR, description, { design: { label, default: null } });

/** A VFS path row (typed, or browsed for). */
export const pathProp = (
  label: string,
  description: string,
  def = "",
  row: "path" | "text" = "path",
) => prop(t.path, description, { design: { label, row, default: def } });

const CONTROL_PROPS = {
  name: prop(
    t.optional(t.string),
    "The identifier code uses for this control: a member of its form (button1, or Forms.Main.button1 from elsewhere). Starts with a lowercase letter; letters, digits and underscores only.",
    {
      readOnly: true,
      wren: { get: "return _name" },
      design: { label: "(Name)" },
    },
  ),
  left: prop(t.num, "Distance from the left edge of the form, in pixels.", {
    design: { label: "Left" },
  }),
  top: prop(t.num, "Distance from the top edge of the form, in pixels.", {
    design: { label: "Top" },
  }),
  width: prop(t.num, "Width of the control, in pixels.", { design: { label: "Width", min: 1 } }),
  height: prop(t.num, "Height of the control, in pixels.", {
    design: { label: "Height", min: 1 },
  }),
  widthSizing: enumProp(
    "WidthSizing",
    'How the control\'s width is decided: "fixed" (its Width), "hug" (its content\'s width — a Row, Column or GroupBox hugs the controls in it) or "fill" (its container\'s space: a share of a Row\'s free width, stretched across a Column, or stretched to the form or box keeping its margins).',
    [
      ["fixed", "Fixed"],
      ["hug", "Hug"],
      ["fill", "Fill"],
    ],
  ),
  heightSizing: enumProp(
    "HeightSizing",
    'How the control\'s height is decided: "fixed" (its Height), "hug" (its content\'s height) or "fill" (its container\'s space: a share of a Column\'s free height, stretched across a Row, or stretched to the form or box keeping its margins).',
    [
      ["fixed", "Fixed"],
      ["hug", "Hug"],
      ["fill", "Fill"],
    ],
  ),
  visible: prop(t.bool, "Whether the control is shown at run time. The designer always shows it.", {
    design: { label: "Visible", default: true },
  }),
  tag: prop(
    t.any,
    "Text to keep with the control. In code, tag holds any value (a Map, a List, a number) and starts as this text.",
    {
      wren: {
        get: `
          if (!_tagSet) {
            _tag = tagText_
            _tagSet = true
          }
          return _tag
        `,
        set: `
          _tag = value
          _tagSet = true
        `,
      },
      design: { label: "Tag", row: "text", default: "" },
    },
  ),
  tagText_: prop(t.string, "The Tag the designer gave it (tag's first value).", {
    readOnly: true,
    internal: true,
  }),
  group: prop(
    t.text,
    'A set this control belongs to. this.group("digits") lists every control whose Group is digits, in Tab order — a keypad or a board as one list. Blank is no group.',
    { design: { label: "Group", default: "" } },
  ),
} as const;

/** Enabled, BackColor, Draggable and AllowDrop: a Row's and Column's, and
 *  every visual control's. */
export const BOX_PROPS = {
  enabled: prop(t.bool, "Whether the control responds to the user.", {
    design: { label: "Enabled", default: true },
  }),
  backColor: prop(
    OPTIONAL_COLOR,
    "Background colour. Theme follows the desktop's light/dark palette.",
    { design: { label: "BackColor", default: null } },
  ),
  draggable: prop(
    t.bool,
    "Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.",
    { design: { label: "Draggable", default: false } },
  ),
  allowDrop: prop(
    t.bool,
    "Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).",
    { design: { label: "AllowDrop", default: false } },
  ),
} as const;

const VISUAL_PROPS = {
  ...BOX_PROPS,
  tabIndex: prop(t.int, "The control's position in the form's Tab order.", {
    design: { label: "TabIndex", min: 0 },
  }),
  toolTip: prop(t.text, "Text shown when the pointer rests on the control at run time.", {
    design: { label: "ToolTipText", default: "" },
  }),
  foreColor: prop(OPTIONAL_COLOR, "Text colour. Theme follows the desktop's light/dark palette.", {
    design: { label: "ForeColor", default: null },
  }),
  font: prop(
    t.value(Font),
    "The text's Font: face, size and styles, as one value. Change it with the Font's with… methods: title.font = title.font.withSize(24).withBold(true).",
    {
      design: {
        label: "Font",
        description: "The face, size and style (bold, italic, underline) of the control's text.",
      },
    },
  ),
} as const;

/** A container's `add(control)` (GroupBox, PictureBox, Row, Column). */
export const ADD_METHOD = {
  add: method(
    { control: t.handle(classRef("Control")) },
    t.handle(classRef("Control")),
    "Puts a control made at run time inside this one, at its Left/Top.",
    { wren: "return WrenchHost_.place_(control, fid_, id_)" },
  ),
} as const;

export const Control = defineClass("Control", {
  description:
    "The base of every control: its name, where it is, whether it shows, its tag and group, and the focus and stacking methods.",
  listeners: "vm",
  idGetter: false,
  props: CONTROL_PROPS,
  methods: {
    setFocus: method({}, t.void, "Gives the control the keyboard focus."),
    move: method(
      { left: t.num, top: t.num, width: t.optional(t.num), height: t.optional(t.num) },
      t.void,
      "Moves the control (and resizes it, given a width and height) in one step.",
    ),
    bringToFront: method(
      {},
      t.void,
      "Puts the control in front of the other controls in its container.",
    ),
    sendToBack: method({}, t.void, "Puts the control behind the other controls in its container."),
    remove: method(
      {},
      t.void,
      "Takes the control off its form. It keeps its properties and handlers and can be added again.",
      {
        wren: `
          Host.callJSON("wrench.place", [_id, null, null])
          _fid = null
        `,
      },
    ),
  },
  wren: `
    // The receiver every host member sends: loading the control's form
    // first (Form_Load runs in place), as the first touch of it does.
    id_ {
      WrenchForms_.ensure_(_fid)
      return _id
    }
    fid_ { _fid }
    // A control on a form the designer drew: its name and form.
    bind_(name, fid) {
      _name = name
      _fid = fid
      Refs_.add(_id, this)
      return this
    }
    // A control code made (new()): on no form until something adds it.
    made_(id) {
      _id = id
      Refs_.add(id, this)
    }
    bindForm_(fid) { _fid = fid }
    toString { _name == null ? type.name : _name }
    listener_(event) { WrenchListeners_.get_(_listeners, event) }
    // on<Event> {|e| … }: a block for the event, run after the form's own
    // handler for it (if any). null takes it off again.
    on_(event, fn) {
      _listeners = WrenchListeners_.set_(_listeners, _id, event, fn)
      return fn
    }
  `,
});

export const VisualControl = defineClass("VisualControl", {
  description:
    "The base of every control with a face: enabled, the Tab order, a tooltip, colours, a Font, and drag and drop.",
  extends: Control,
  props: VISUAL_PROPS,
});

// ── Events the control types share ────────────────────────────────────────

export const FOCUS_EVENTS = {
  GotFocus: wrenchEvent(Event, "The control received the keyboard focus."),
  LostFocus: wrenchEvent(Event, "The control lost the keyboard focus."),
} as const;

export const KEY_EVENTS = {
  KeyDown: wrenchEvent(
    KeyEvent,
    'A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).',
  ),
  KeyUp: wrenchEvent(
    KeyEvent,
    "A key came up while the control had the focus: e.key and the modifiers.",
  ),
} as const;

/** The drag and drop events of a control or the form (F17). */
export function dragEvents(what: "control" | "form") {
  const target = {
    DragOver: wrenchEvent(
      DragEvent,
      `A drag is over the ${what} (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.`,
    ),
    Drop: wrenchEvent(
      DragEvent,
      `Something was dropped on the ${what} (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.`,
    ),
  };
  return target;
}

export const DRAG_EVENTS = {
  DragStart: wrenchEvent(
    DragEvent,
    "The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.",
  ),
  ...dragEvents("control"),
  DragEnd: wrenchEvent(
    DragEvent,
    "A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).",
  ),
} as const;

export const MOUSE_EVENTS = {
  MouseDown: wrenchEvent(
    MouseEvent,
    'A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.',
  ),
  MouseUp: wrenchEvent(MouseEvent, "A mouse button came up over the control: e.button, e.x, e.y."),
  MouseMove: wrenchEvent(
    MouseEvent,
    "The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.",
  ),
  ...DRAG_EVENTS,
} as const;

/** The focus, key and mouse events of a control that takes the focus. */
export const INPUT_EVENTS = { ...FOCUS_EVENTS, ...KEY_EVENTS, ...MOUSE_EVENTS } as const;

/** A control's design default for its name-bearing text (a Label's starts
 *  as its name). */
export { NAME };

// ── A list's items and selection (M1.10) ─────────────────────────────────

/** A ListBox's or ComboBox's items and selection: the stored rows (the items
 *  it starts with, Sorted), the live `items` sequence (prelude.ts's
 *  WrenchItems_, over the internal listOp_), and the selection (null: none). */
export const LIST_PROPS = {
  items: prop(
    t.any,
    'The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.',
    {
      wren: {
        get: "return WrenchItems_.new_(this)",
        set: "WrenchItems_.replace_(this, value)",
      },
      design: {
        label: "Items",
        row: "list",
        description:
          "The items the control starts with, one per line. Code changes them with items.",
        default: "",
      },
    },
  ),
  sorted: boolProp("Sorted", "Whether the items are shown in alphabetical order."),
  selectedIndex: prop(
    t.optional(t.int),
    "Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.",
  ),
  selected: prop(
    t.optional(t.text),
    "The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.",
  ),
} as const;

export const LIST_METHODS = {
  listOp_: method(
    { op: t.string, args: t.list(t.any) },
    t.any,
    "One operation on the items (WrenchItems_'s plumbing).",
    { internal: true },
  ),
} as const;

/** A control type's `new()`: made on no form, with its default properties,
 *  until code adds it (`type` is the registry's name for it). */
export function made(type: string, label: string) {
  return ctor(
    {},
    `Makes a ${label} at run time, with its default properties. Set them, give it handlers, then this.add(it).`,
    { wren: `made_(Host.callJSON("wrench.create", "${type}"))` },
  );
}
