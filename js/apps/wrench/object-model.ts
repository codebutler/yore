// Wrench's run-time object model as DATA — pure, bun-tested, no DOM/VFS at
// load. One description feeds three readers: the generated prelude (the Wren
// the program runs against), the code editor's completion (`Text1.` lists
// the same members, with their descriptions), and the Object Browser panel.
//
// Control classes come from the control registry (PropSpec + EventSpec +
// MethodSpec, so the Properties window reads the same rows). The library
// classes below are plain-named Wren classes — no VB constants module:
//
//   MsgBox, InputBox   dialogs as sheets on the running form
//   Program, Screen    the running program and the desktop it runs on
//   Keys, Modifiers,   the numbers KeyDown/KeyUp and the Mouse* events pass
//   Mouse
//   Color, Align       values for colour and Alignment properties
//   DragEvent          what the drag and drop handlers receive (e)

import {
  CONTROL_TYPES,
  FONT_KEYS,
  VISUAL_METHODS,
  controlType,
  dragEvents,
  type EventSpec,
  type MethodSpec,
  type PropSpec,
} from "./controls/registry.ts";

export type ModelMemberKind = "property" | "method" | "event" | "constant";

export interface ModelMember {
  readonly name: string;
  readonly kind: ModelMemberKind;
  /** How it reads in code: `text`, `addItem(text, index)`, `KeyDown(keyCode, shift)`. */
  readonly signature: string;
  readonly description: string;
  /** A property code cannot assign. */
  readonly readOnly?: boolean;
  /** A constant's Wren value, as source (`13`, `"#ff0000"`). */
  readonly value?: string;
  /** Called on the class itself (`MsgBox.show`), not on an instance. */
  readonly isStatic?: boolean;
}

export type ModelGroup = "form" | "control" | "component" | "menu" | "library";

export interface ModelClass {
  readonly name: string;
  readonly group: ModelGroup;
  readonly description: string;
  readonly members: readonly ModelMember[];
}

// ── Scalar kinds (host-side coercion) ─────────────────────────────────────

export type RuntimePropKind = "string" | "number" | "boolean" | "color";

export interface RuntimeProp {
  readonly key: string;
  readonly kind: RuntimePropKind;
  readonly readOnly: boolean;
  readonly description: string;
}

const FONT_DESCRIPTIONS: Readonly<Record<(typeof FONT_KEYS)[number], string>> = {
  fontName: 'The font face ("" is the window\'s own).',
  fontSize: "The font size, in pixels.",
  fontBold: "Whether the text is bold.",
  fontItalic: "Whether the text is italic.",
  fontUnderline: "Whether the text is underlined.",
};

/** Run-time props for a set of PropSpecs: the Font row splits into its five
 *  stored keys, `name` is read-only, everything else reads and writes. */
export function runtimeProps(specs: readonly PropSpec[]): RuntimeProp[] {
  const out: RuntimeProp[] = [];
  for (const spec of specs) {
    if (spec.kind === "font") {
      for (const key of FONT_KEYS)
        out.push({
          key,
          kind: key === "fontSize" ? "number" : key === "fontName" ? "string" : "boolean",
          readOnly: false,
          description: FONT_DESCRIPTIONS[key],
        });
      continue;
    }
    const kind: RuntimePropKind =
      spec.kind === "number"
        ? "number"
        : spec.kind === "boolean"
          ? "boolean"
          : spec.kind === "color"
            ? "color"
            : "string";
    out.push({
      key: spec.key,
      kind,
      readOnly: spec.key === "name" || spec.kind === "readonly",
      description: spec.description,
    });
  }
  return out;
}

/** Every method a control type's Wren class has. */
export function controlMethods(type: string): readonly MethodSpec[] {
  const kind = controlType(type);
  return [...(kind.visual ? VISUAL_METHODS : []), ...(kind.methods ?? [])];
}

// ── The form ──────────────────────────────────────────────────────────────

export const FORM_RUNTIME_PROPS: readonly RuntimeProp[] = [
  { key: "name", kind: "string", readOnly: true, description: "The form's class name." },
  { key: "caption", kind: "string", readOnly: false, description: "The window's title." },
  { key: "width", kind: "number", readOnly: false, description: "Client width, in pixels." },
  { key: "height", kind: "number", readOnly: false, description: "Client height, in pixels." },
  { key: "backColor", kind: "color", readOnly: false, description: "Background colour." },
  {
    key: "visible",
    kind: "boolean",
    readOnly: false,
    description: "Whether the form's window is showing. Setting it shows or hides the form.",
  },
  {
    key: "allowDrop",
    kind: "boolean",
    readOnly: false,
    description:
      "Whether things can be dropped on the form: dragged controls and files from Filer (Form_Drop).",
  },
];

/** The form's lifecycle — written by hand in the prelude (it runs Form_Load
 *  and Form_Unload in place, as VB6's Show and Unload do); listed here for
 *  completion and the Object Browser. */
export const FORM_METHODS: readonly MethodSpec[] = [
  {
    name: "show",
    params: ["modal"],
    description:
      "Shows the form, loading it first (Form_Load runs). show(true) is modal: the code after it waits until the form is hidden or closed, and the rest of the program's windows wait too.",
  },
  {
    name: "hide",
    params: [],
    description: "Hides the form. It stays loaded: its controls keep their values.",
  },
  {
    name: "load",
    params: [],
    description: "Loads the form without showing it (Form_Load runs once).",
  },
  {
    name: "close",
    params: [],
    description:
      "Unloads the form: Form_Unload runs, then its window closes. When no form is left loaded the program ends.",
  },
  {
    name: "add",
    params: ["control"],
    description:
      "Puts a control made at run time (Button.new()) on the form, at its Left/Top. A GroupBox, PictureBox, Row or Column has add(control) too.",
  },
  {
    name: "group",
    params: ["name"],
    description:
      'Every control on the form whose Group is name, in Tab order, as a List: for (key in Me.group("digits")) …',
  },
  {
    name: "controls",
    params: [],
    getter: true,
    description: "Every control on the form, in Tab order (run-time ones included), as a List.",
  },
  {
    name: "printForm",
    params: [],
    description:
      "Prints the form's client area as it looks now — typed text, moved controls and all — using Print Setup's page.",
  },
  {
    name: "popup",
    params: ["menu"],
    description:
      "Pops up a menu at the mouse: a Menu (its items) or a List of Menus. A click runs the item's Click as the next event; popup itself returns at once.",
  },
  {
    name: "popup",
    params: ["menu", "x", "y"],
    description: "Pops up a menu at x, y in the form's client area (pixels).",
  },
];

// ── Menus (F6) ────────────────────────────────────────────────────────────

/** A menu item's properties as code reads and sets them. */
export const MENU_RUNTIME_PROPS: readonly RuntimeProp[] = [
  {
    key: "name",
    kind: "string",
    readOnly: true,
    description: "The item's name (null if made in code).",
  },
  { key: "text", kind: "string", readOnly: false, description: "What the menu shows." },
  {
    key: "checked",
    kind: "boolean",
    readOnly: false,
    description: "Whether the item shows a check mark.",
  },
  {
    key: "enabled",
    kind: "boolean",
    readOnly: false,
    description:
      "Whether the item can be clicked (a disabled item is greyed, its shortcut ignored).",
  },
  {
    key: "visible",
    kind: "boolean",
    readOnly: false,
    description: "Whether the item is in the menu. popup still shows a hidden item's own items.",
  },
  {
    key: "shortcut",
    kind: "string",
    readOnly: false,
    description: 'The key that clicks it while the form is focused: "Ctrl+S", "F5"; null for none.',
  },
  { key: "tag", kind: "string", readOnly: false, description: "Free text for your code." },
];

export const MENU_METHODS: readonly MethodSpec[] = [
  {
    name: "items",
    params: [],
    getter: true,
    description: "The item's own items (its submenu), as a List of Menus.",
  },
  {
    name: "add",
    params: ["item"],
    description: "Adds a Menu at the end of this item's submenu and returns it.",
  },
  {
    name: "add",
    params: ["item", "index"],
    description: "Adds a Menu at index in this item's submenu and returns it.",
  },
  { name: "remove", params: ["item"], description: "Takes a Menu out of this item's submenu." },
  { name: "clear", params: [], description: "Empties this item's submenu." },
  {
    name: "onClick",
    params: ["fn"],
    description:
      "Handles Click with a function instead of a named handler: `Item.onClick {|event| … }` (event.sender is the item). null goes back to the named one.",
  },
];

export const MENU_EVENTS: readonly EventSpec[] = [
  {
    name: "Click",
    params: ["event"],
    description:
      "The user picked the item (or pressed its shortcut). event.sender is the item, so one handler can serve several.",
  },
];

export function menuClass(name?: string): ModelClass {
  const owner = name ?? "FileOpen";
  return {
    name: name ?? "Menu",
    group: "menu",
    description: name
      ? `A menu item of the form's titlebar menu. Its Click handler is ${owner}_Click(event) — event.sender is the item — or the method named in its Handler property.`
      : "A menu item: one from the Menu Editor (a variable by its name, like a control), or one made in code with Menu.new(text) — Menu.new(text) {|event| … } handles its Click. Add made items to a submenu, or pass them to popup.",
    members: [
      ...(name
        ? []
        : [
            {
              name: "new",
              kind: "method" as const,
              signature: "new(text)",
              description:
                'A new item made in code (Menu.new("Open") {|event| … } handles its Click).',
              isStatic: true,
            },
          ]),
      ...MENU_RUNTIME_PROPS.map(propMember),
      ...MENU_METHODS.map(methodMember),
      ...MENU_EVENTS.map((e) => eventMember(owner, e)),
    ],
  };
}

/** The form's own events, in VB6's order (Load is the default). Key events
 *  reach the form for every key pressed in its window, whichever control has
 *  the focus (VB6's KeyPreview, always on). */
export const FORM_EVENTS: readonly EventSpec[] = [
  { name: "Load", params: [], description: "The form has opened; set it up here." },
  { name: "Unload", params: [], description: "The form is closing." },
  {
    name: "Resize",
    params: [],
    description:
      "The form's client area changed size: when it first shows, when the user resizes its window, or when code sets Width/Height. Anchored controls have already moved.",
  },
  { name: "Click", params: [], description: "The user clicked the form (not a control)." },
  { name: "DblClick", params: [], description: "The user double-clicked the form." },
  {
    name: "KeyDown",
    params: ["keyCode", "shift"],
    description: "A key went down anywhere in the form's window.",
  },
  {
    name: "KeyUp",
    params: ["keyCode", "shift"],
    description: "A key came up anywhere in the form's window.",
  },
  {
    name: "KeyPress",
    params: ["key"],
    description: "A key that types a character was pressed anywhere in the window.",
  },
  {
    name: "MouseDown",
    params: ["button", "shift", "x", "y"],
    description: "A mouse button went down over the form.",
  },
  {
    name: "MouseUp",
    params: ["button", "shift", "x", "y"],
    description: "A mouse button came up over the form.",
  },
  {
    name: "MouseMove",
    params: ["button", "shift", "x", "y"],
    description: "The pointer moved over the form.",
  },
  ...dragEvents("form"),
];

// ── Library classes ───────────────────────────────────────────────────────

const statics = (members: readonly Omit<ModelMember, "isStatic">[]): ModelMember[] =>
  members.map((m) => ({ ...m, isStatic: true }));

const constant = (name: string, value: string, description: string): ModelMember => ({
  name,
  kind: "constant",
  signature: name,
  value,
  description,
  isStatic: true,
});

const KEY_CONSTANTS: readonly ModelMember[] = [
  constant("backspace", "8", "Backspace"),
  constant("tab", "9", "Tab"),
  constant("enter", "13", "Enter"),
  constant("shift", "16", "Shift"),
  constant("ctrl", "17", "Ctrl"),
  constant("alt", "18", "Alt"),
  constant("escape", "27", "Escape"),
  constant("space", "32", "Space bar"),
  constant("pageUp", "33", "Page Up"),
  constant("pageDown", "34", "Page Down"),
  constant("end", "35", "End"),
  constant("home", "36", "Home"),
  constant("left", "37", "Left arrow"),
  constant("up", "38", "Up arrow"),
  constant("right", "39", "Right arrow"),
  constant("down", "40", "Down arrow"),
  constant("insert", "45", "Insert"),
  constant("delete", "46", "Delete"),
  ...Array.from({ length: 10 }, (_, i) => constant(`digit${i}`, String(48 + i), `The ${i} key`)),
  ...Array.from({ length: 26 }, (_, i) => {
    const letter = String.fromCharCode(97 + i);
    return constant(letter, String(65 + i), `The ${letter.toUpperCase()} key`);
  }),
  ...Array.from({ length: 12 }, (_, i) => constant(`f${i + 1}`, String(112 + i), `F${i + 1}`)),
];

const COLOR_CONSTANTS: readonly [string, string][] = [
  ["black", "#000000"],
  ["white", "#ffffff"],
  ["gray", "#808080"],
  ["silver", "#c0c0c0"],
  ["red", "#ff0000"],
  ["maroon", "#800000"],
  ["yellow", "#ffff00"],
  ["olive", "#808000"],
  ["green", "#00ff00"],
  ["teal", "#008080"],
  ["cyan", "#00ffff"],
  ["blue", "#0000ff"],
  ["navy", "#000080"],
  ["magenta", "#ff00ff"],
  ["purple", "#800080"],
  ["orange", "#ffa500"],
];

export const LIBRARY_CLASSES: readonly ModelClass[] = [
  {
    name: "MsgBox",
    group: "library",
    description:
      "A message on the running form. show waits for a button and returns which one: a plain string, the same as the MsgBox constant.",
    members: statics([
      {
        name: "show",
        kind: "method",
        signature: "show(prompt)",
        description: "Shows a message with OK. Returns MsgBox.ok.",
      },
      {
        name: "show",
        kind: "method",
        signature: "show(prompt, title)",
        description: "The same, with a title.",
      },
      {
        name: "show",
        kind: "method",
        signature: "show(prompt, title, buttons)",
        description:
          "buttons: MsgBox.ok, okCancel, yesNo, yesNoCancel, retryCancel or abortRetryIgnore. Returns the button chosen (MsgBox.yes, no, cancel…).",
      },
      {
        name: "show",
        kind: "method",
        signature: "show(prompt, title, buttons, icon)",
        description: "icon: MsgBox.info, warning, error or question.",
      },
      constant("ok", '"ok"', "The OK button alone; also the result of OK."),
      constant("okCancel", '"okCancel"', "OK and Cancel."),
      constant("yesNo", '"yesNo"', "Yes and No."),
      constant("yesNoCancel", '"yesNoCancel"', "Yes, No and Cancel."),
      constant("retryCancel", '"retryCancel"', "Retry and Cancel."),
      constant("abortRetryIgnore", '"abortRetryIgnore"', "Abort, Retry and Ignore."),
      constant("info", '"info"', "An information icon."),
      constant("warning", '"warning"', "A warning icon."),
      constant("error", '"error"', "An error icon."),
      constant("question", '"question"', "A question icon."),
      constant("yes", '"yes"', "Result: Yes."),
      constant("no", '"no"', "Result: No."),
      constant("cancel", '"cancel"', "Result: Cancel (also Escape or the close button)."),
      constant("retry", '"retry"', "Result: Retry."),
      constant("abort", '"abort"', "Result: Abort."),
      constant("ignore", '"ignore"', "Result: Ignore."),
    ]),
  },
  {
    name: "InputBox",
    group: "library",
    description: "Asks the user for a line of text, as a sheet on the running form.",
    members: statics([
      {
        name: "show",
        kind: "method",
        signature: "show(prompt)",
        description: "Returns the text typed, or null when the user cancels.",
      },
      {
        name: "show",
        kind: "method",
        signature: "show(prompt, title)",
        description: "The same, with a title.",
      },
      {
        name: "show",
        kind: "method",
        signature: "show(prompt, title, default)",
        description: "The same, with the field starting on `default`.",
      },
    ]),
  },
  {
    name: "Event",
    group: "library",
    description:
      "What a shared handler, an on<Event> closure or a menu item's Click handler receives: digitClick(e) { display.text = display.text + e.sender.caption }, FileOpen_Click(e), Item.onClick {|e| … }. e.sender is the control or menu item. A control's default handler (Button1_Click) keeps its own arguments.",
    members: [
      {
        name: "sender",
        kind: "property",
        signature: "sender",
        readOnly: true,
        description: "The control the event happened to.",
      },
      {
        name: "type",
        kind: "property",
        signature: "type",
        readOnly: true,
        description: 'The event\'s name: "Click", "KeyDown", "MouseMove" …',
      },
      {
        name: "x",
        kind: "property",
        signature: "x",
        readOnly: true,
        description: "Mouse events: pixels from the control's left edge (null otherwise).",
      },
      {
        name: "y",
        kind: "property",
        signature: "y",
        readOnly: true,
        description: "Mouse events: pixels from the control's top edge (null otherwise).",
      },
      {
        name: "button",
        kind: "property",
        signature: "button",
        readOnly: true,
        description: "Mouse events: Mouse.left, Mouse.right or Mouse.middle (null otherwise).",
      },
      {
        name: "key",
        kind: "property",
        signature: "key",
        readOnly: true,
        description:
          'Key events: the key\'s name ("Enter", "a", "ArrowUp"); KeyPress: the character it types.',
      },
      {
        name: "keyCode",
        kind: "property",
        signature: "keyCode",
        readOnly: true,
        description: "KeyDown/KeyUp: the key's number (Keys.enter, Keys.a …).",
      },
      {
        name: "shift",
        kind: "property",
        signature: "shift",
        readOnly: true,
        description: "Key and mouse events: whether Shift was held.",
      },
      {
        name: "ctrl",
        kind: "property",
        signature: "ctrl",
        readOnly: true,
        description: "Key and mouse events: whether Ctrl was held.",
      },
      {
        name: "alt",
        kind: "property",
        signature: "alt",
        readOnly: true,
        description: "Key and mouse events: whether Alt was held.",
      },
    ],
  },
  {
    name: "Program",
    group: "library",
    description:
      "The running program. (App is the scripting system's class for other apps, so Wrench's is Program.)",
    members: statics([
      {
        name: "title",
        kind: "property",
        signature: "title",
        readOnly: true,
        description: "The project's name (its file name without .wrench).",
      },
      {
        name: "path",
        kind: "property",
        signature: "path",
        readOnly: true,
        description: "The folder the project is saved in.",
      },
      {
        name: "end",
        kind: "method",
        signature: "end()",
        description: "Ends the program at once, without Form_Unload (VB6's End).",
      },
      {
        name: "beep",
        kind: "method",
        signature: "beep()",
        description: "Plays the system beep.",
      },
    ]),
  },
  {
    name: "Printer",
    group: "library",
    description:
      'Builds a document line by line and prints it on endDoc(): `Printer.print("Total: %(total)")`, `Printer.newPage()`, `Printer.endDoc()`. Each line keeps the font it was printed in.',
    members: statics([
      {
        name: "print",
        kind: "method",
        signature: "print(text)",
        description: 'Adds one line (any value, as text; "\\n" starts another line).',
      },
      { name: "print", kind: "method", signature: "print()", description: "Adds a blank line." },
      {
        name: "newPage",
        kind: "method",
        signature: "newPage()",
        description: "Starts the next page.",
      },
      {
        name: "endDoc",
        kind: "method",
        signature: "endDoc()",
        description:
          "Prints the document and starts a new one (font and page setup stay). Does nothing if nothing was printed.",
      },
      {
        name: "killDoc",
        kind: "method",
        signature: "killDoc()",
        description: "Throws the document away without printing it.",
      },
      {
        name: "page",
        kind: "property",
        signature: "page",
        readOnly: true,
        description: "The page being written, from 1.",
      },
      {
        name: "fontName",
        kind: "property",
        signature: "fontName",
        description: 'The font for the next lines ("" is the default face; "code" is monospace).',
      },
      {
        name: "fontSize",
        kind: "property",
        signature: "fontSize",
        description: "The font size for the next lines, in pixels.",
      },
      {
        name: "fontBold",
        kind: "property",
        signature: "fontBold",
        description: "Whether the next lines are bold.",
      },
      {
        name: "fontItalic",
        kind: "property",
        signature: "fontItalic",
        description: "Whether the next lines are italic.",
      },
      {
        name: "fontUnderline",
        kind: "property",
        signature: "fontUnderline",
        description: "Whether the next lines are underlined.",
      },
      {
        name: "orientation",
        kind: "property",
        signature: "orientation",
        description: '"portrait" or "landscape" (starts as Print Setup\'s).',
      },
      {
        name: "margin",
        kind: "property",
        signature: "margin",
        description: '"normal", "narrow" or "none" (starts as Print Setup\'s).',
      },
    ]),
  },
  {
    name: "Screen",
    group: "library",
    description: "The desktop the program runs on.",
    members: statics([
      {
        name: "width",
        kind: "property",
        signature: "width",
        readOnly: true,
        description: "The desktop's width, in pixels.",
      },
      {
        name: "height",
        kind: "property",
        signature: "height",
        readOnly: true,
        description: "The desktop's height, in pixels.",
      },
    ]),
  },
  {
    name: "Now",
    group: "library",
    description: "The local date and time, read afresh each time.",
    members: statics(
      (
        [
          ["year", "The year (2003)."],
          ["month", "The month, 1 (January) to 12."],
          ["day", "The day of the month, 1 to 31."],
          ["weekday", "The day of the week, 1 (Sunday) to 7 (Saturday)."],
          ["hour", "The hour, 0 to 23."],
          ["minute", "The minute, 0 to 59."],
          ["second", "The second, 0 to 59."],
        ] as const
      ).map(([name, description]) => ({
        name,
        kind: "property" as const,
        signature: name,
        readOnly: true,
        description,
      })),
    ),
  },
  {
    name: "Keys",
    group: "library",
    description:
      "Key numbers, as KeyDown and KeyUp pass them in keyCode: `if (keyCode == Keys.enter) …`.",
    members: KEY_CONSTANTS,
  },
  {
    name: "Modifiers",
    group: "library",
    description:
      "The bits of the `shift` argument of key and mouse events: `if (shift & Modifiers.ctrl != 0) …`.",
    members: [
      constant("shift", "1", "Shift was held."),
      constant("ctrl", "2", "Ctrl was held."),
      constant("alt", "4", "Alt was held."),
    ],
  },
  {
    name: "Mouse",
    group: "library",
    description: "The bits of the `button` argument of the mouse events.",
    members: [
      constant("left", "1", "The left button."),
      constant("right", "2", "The right button."),
      constant("middle", "4", "The middle button."),
    ],
  },
  {
    name: "Color",
    group: "library",
    description:
      'Colours for ForeColor, BackColor and friends, as "#rrggbb" strings. Color.theme (null) follows the desktop\'s light/dark palette.',
    members: [
      ...COLOR_CONSTANTS.map(([name, hex]) => constant(name, `"${hex}"`, hex)),
      constant("theme", "null", "Follow the desktop's theme colour."),
      {
        name: "rgb",
        kind: "method",
        signature: "rgb(red, green, blue)",
        description: 'A colour from three numbers 0–255, as "#rrggbb".',
        isStatic: true,
      },
    ],
  },
  {
    name: "Align",
    group: "library",
    description: "Values for Alignment.",
    members: [
      constant("left", '"left"', "Left-justified."),
      constant("right", '"right"', "Right-justified."),
      constant("center", '"center"', "Centred."),
    ],
  },
  {
    name: "DragEvent",
    group: "library",
    description:
      "The one event object every drag and drop handler receives — an Event (sender, type) with the drag's own members. `Fruit_DragStart(e) { e.data = Fruit.item(Fruit.listIndex) }`, `Basket_DragOver(e) { e.accept() }`, `Basket_Drop(e) { Basket.addItem(e.data) }`; a shared handler or `Basket.onDrop {|e| … }` gets the same object.",
    members: [
      {
        name: "sender",
        kind: "property",
        signature: "sender",
        readOnly: true,
        description:
          "The control (or form) the event is raised on: the dragged control in DragStart and DragEnd, the target in DragOver and Drop.",
      },
      {
        name: "type",
        kind: "property",
        signature: "type",
        readOnly: true,
        description: 'Which event this is: "DragStart", "DragOver", "Drop" or "DragEnd".',
      },
      {
        name: "data",
        kind: "property",
        signature: "data",
        description:
          "What the drag carries: the dragged control, unless DragStart set something else (any value). For files from Filer, their paths.",
      },
      {
        name: "paths",
        kind: "property",
        signature: "paths",
        readOnly: true,
        description: "Files from Filer: the list of their full paths. Null for a control's drag.",
      },
      {
        name: "x",
        kind: "property",
        signature: "x",
        readOnly: true,
        description: "Where the pointer is, in pixels from the left of the sender.",
      },
      {
        name: "y",
        kind: "property",
        signature: "y",
        readOnly: true,
        description: "Where the pointer is, in pixels from the top of the sender.",
      },
      {
        name: "state",
        kind: "property",
        signature: "state",
        readOnly: true,
        description:
          'DragOver: "enter" as the drag arrives, "over" as it moves, "leave" as it goes.',
      },
      {
        name: "accept",
        kind: "method",
        signature: "accept()",
        description:
          "DragOver: take the drop here (the outline lights up). A target with a DragOver handler takes nothing it does not accept; one with none takes whatever AllowDrop lets in.",
      },
      {
        name: "preventDefault",
        kind: "method",
        signature: "preventDefault()",
        description:
          "DragStart: do not drag after all. DragOver: the same as accept(), as in a browser.",
      },
      {
        name: "dropped",
        kind: "property",
        signature: "dropped",
        readOnly: true,
        description: "DragEnd: whether a Drop handler took the drag.",
      },
      {
        name: "target",
        kind: "property",
        signature: "target",
        readOnly: true,
        description: "DragEnd: the control or form it was dropped on (null when nothing took it).",
      },
    ],
  },
];

/** Every class name the prelude declares (reserved for control names). */
export const PRELUDE_CLASS_NAMES: readonly string[] = [
  "Control",
  // Every control object by id (a shared handler's sender).
  "WrenchControls_",
  "Form",
  // The project's forms by name (`Forms.Detail.show()`), and their registry.
  "Forms",
  "WrenchForms_",
  "WrenchControls_",
  "WrenchDrag_",
  "Menu",
  "WrenchMenus_",
  ...LIBRARY_CLASSES.map((c) => c.name),
  ...CONTROL_TYPES.map((t) => t.label),
];

// ── Classes as the Object Browser and completion read them ────────────────

function propMember(p: RuntimeProp): ModelMember {
  return {
    name: p.key,
    kind: "property",
    signature: p.key,
    description: p.description,
    ...(p.readOnly ? { readOnly: true } : {}),
  };
}

function methodMember(m: MethodSpec): ModelMember {
  return {
    name: m.name,
    kind: m.getter ? "property" : "method",
    signature: m.getter ? m.name : `${m.name}(${m.params.join(", ")})`,
    description: m.description,
    ...(m.getter ? { readOnly: true } : {}),
  };
}

function eventMember(owner: string, e: EventSpec): ModelMember {
  return {
    name: e.name,
    kind: "event",
    signature: `${owner}_${e.name}(${e.params.join(", ")})`,
    description: e.description ?? "",
  };
}

export function formClass(): ModelClass {
  return {
    name: "Form",
    group: "form",
    description:
      "The base of your form's class (`class Form1 is Form`). Me is the form whose event is running; another form is Forms.<Name>. Its handlers are named Form_Load, Form_Click, …",
    members: [
      ...FORM_RUNTIME_PROPS.map(propMember),
      ...FORM_METHODS.map(methodMember),
      ...FORM_EVENTS.map((e) => eventMember("Form", e)),
    ],
  };
}

/** What every control object has beyond its type's properties: run-time
 *  construction, event handlers as values, and removal. */
function runtimeMembers(type: string): ModelMember[] {
  const kind = controlType(type);
  return [
    {
      name: "new",
      kind: "method",
      signature: `${kind.label}.new()`,
      isStatic: true,
      description: `Makes a ${kind.label} at run time, with its default properties. Set them, give it handlers, then Me.add(it).`,
    },
    ...kind.events.map(
      (e): ModelMember => ({
        name: `on${e.name}`,
        kind: "method",
        signature: `on${e.name}(handler)`,
        description: `Handles ${e.name}: a function gets one Event — b.on${e.name} {|e| … e.sender … } — and a String names a method of the form, called the same way. null goes back to the designer's handler. It hears the user only, never code setting a property.`,
      }),
    ),
    ...(kind.container
      ? [
          {
            name: "add",
            kind: "method" as const,
            signature: "add(control)",
            description: "Puts a control made at run time inside this one, at its Left/Top.",
          },
        ]
      : []),
    {
      name: "remove",
      kind: "method",
      signature: "remove()",
      description:
        "Takes the control off its form. It keeps its properties and handlers and can be added again.",
    },
  ];
}

export function controlClass(type: string, name?: string): ModelClass {
  const kind = controlType(type);
  const owner = name ?? kind.namePrefix + "1";
  return {
    name: name ?? kind.label,
    group: kind.visual ? "control" : "component",
    description: kind.visual
      ? `The ${kind.label} control. Handlers are named ${owner}_<Event> for a control named ${owner}.`
      : `The ${kind.label} component: not shown on the running form.`,
    members: [
      ...runtimeProps(kind.props).map(propMember),
      ...controlMethods(type).map(methodMember),
      ...runtimeMembers(type),
      ...kind.events.map((e) => eventMember(owner, e)),
    ],
  };
}

/** Form, every control type, then the library — the Object Browser's
 *  "Wrench" library, and the prelude's classes in declaration order. */
export function wrenchClasses(): ModelClass[] {
  return [
    formClass(),
    ...CONTROL_TYPES.map((t) => controlClass(t.type)),
    menuClass(),
    ...LIBRARY_CLASSES,
  ];
}

// ── Object Browser libraries ──────────────────────────────────────────────

export interface BrowserLibrary {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly classes: readonly ModelClass[];
}

/** A completion symbol as the browser shows it (the Wren stdlib and app
 *  verbs arrive in that shape). */
export interface ScopeSymbol {
  readonly name: string;
  readonly detail?: string;
  readonly info?: string;
  readonly members: readonly {
    readonly name: string;
    readonly kind: "property" | "method" | "event";
    readonly detail?: string;
    readonly info?: string;
  }[];
}

function scopeClass(symbol: ScopeSymbol): ModelClass {
  return {
    name: symbol.name,
    group: "library",
    description: symbol.info ?? symbol.detail ?? "",
    members: symbol.members.map((m) => ({
      name: m.name,
      kind: m.kind,
      signature: m.detail && m.detail.startsWith(m.name) ? m.detail : m.name,
      description: m.info ?? (m.detail && !m.detail.startsWith(m.name) ? m.detail : ""),
    })),
  };
}

/** The Object Browser's libraries: this project (its form and each control
 *  by name), Wrench's classes, the Wren stdlib, and the scriptable apps. */
export function browserLibraries(
  project: {
    /** The project's name (or its file's). */
    readonly title: string;
    readonly forms: readonly {
      readonly name: string;
      readonly controls: readonly { readonly name: string; readonly type: string }[];
      /** The form's named menu items, any depth. */
      readonly menus?: readonly { readonly name: string }[];
    }[];
  },
  scope: readonly ScopeSymbol[],
  appClasses: ReadonlySet<string>,
): BrowserLibrary[] {
  const byName = (a: ModelClass, b: ModelClass) => a.name.localeCompare(b.name);
  const form = formClass();
  return [
    {
      id: "project",
      label: project.title,
      icon: "wrench",
      classes: [
        { ...form, name: "Me" },
        {
          name: "Forms",
          group: "library",
          description: "Every form of the project by name: Forms.Detail.show().",
          members: project.forms.map((f) => ({
            name: f.name,
            kind: "property" as const,
            signature: `Forms.${f.name}`,
            description: `The form ${f.name}. Reading it (or anything on it) loads the form.`,
            isStatic: true,
          })),
        },
        ...project.forms
          .flatMap((f) => [
            ...f.controls.map((c) => controlClass(c.type, c.name)),
            ...(f.menus ?? []).map((m) => menuClass(m.name)),
          ])
          .sort(byName),
      ],
    },
    { id: "wrench", label: "Wrench", icon: "toolcase", classes: wrenchClasses() },
    {
      id: "wren",
      label: "Wren",
      icon: "script",
      classes: scope
        .filter((s) => !appClasses.has(s.name))
        .map(scopeClass)
        .sort(byName),
    },
    {
      id: "apps",
      label: "Apps",
      icon: "app",
      classes: scope
        .filter((s) => appClasses.has(s.name))
        .map(scopeClass)
        .sort(byName),
    },
  ];
}
