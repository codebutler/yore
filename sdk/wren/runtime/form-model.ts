import { defined as checkedInvariant } from "../invariants.ts";
import {
  blankForm,
  colorKeys,
  controlNameShape,
  flowOfControl,
  FORM_MIN,
  HANDLER_RE,
  RESERVED_COMMAND_NAMES,
  slotOf,
  USER_CONTROL_MIN,
} from "./form-read.ts";
export {
  blankForm,
  controlNameShape,
  DEFAULT_FORM_SIZE,
  DEFAULT_FORM_TOOLBAR,
  defaultCode,
  flowOfControl,
  FORM_MIN,
  FORM_START_POSITIONS,
  HANDLER_RE,
  isFormStartPosition,
  parseFormRecord,
  RESERVED_COMMAND_NAMES,
  slotOf,
  USER_CONTROL_MIN,
} from "./form-read.ts";
export { isContainerType, parentMap, slotNames };
// Wrench form model — pure, bun-tested, no DOM/VFS at load.
//
// One form of a project (project-model.ts holds the file: forms, modules,
// startup, and the one `version`). Each form is stored as this record plus
// an `id`. `id` is stable identity (selection, retention, undo); `name` is the
// user-facing + code-facing identifier. Array order is z-order.
//
//   form:
//     name: Form1
//     width: 480
//     height: 320
//   controls:
//     - id: c_1                (then type, name, x, y, width, height, tabIndex,
//       …                       locked?, hidden?, parent?, handlers?, props)
//   commands: []              (then titleCommands, toolbar, popups when set)
//   code: |
//     class Form1 is Form {
//     }
//
// The file holds only what differs from the defaults: a form's switches
// (resizable, backColor…) and Text when it is the name, a control's props
// that differ from its descriptor's design defaults, a command's switches.
// Identity, type, name, geometry and Tab order are always written. The
// parser fills the rest from the same defaults, and the in-memory document
// is always FULL — only formRecord (the file, the YoreLink Y.Doc) is sparse.
//
// Every edit operation is `(doc, …) => doc`: the result is a new document, but
// every control the operation did not touch is the SAME object as before, so a
// store can hand identity-retained rows to `each()` / `DesignSurface`.

import { Color } from "../../std/color.ts";
import type { DesignJson } from "../bindings/designer.ts";
import { findClass, outline } from "./code-model.ts";
import { commandParents } from "./command-tree.ts";
import { isContainerType, liftCycles, parentMap, slotNames } from "./control-tree.ts";
import {
  builtinControlType,
  controlShape,
  effectiveDefaults,
  type ControlRegistry,
} from "./controls/registry.ts";
import { CONTAINER_DESIGN, CONTROL_METADATA } from "./controls/catalog.ts";
import { defaultSpecs, type ControlSpecs } from "./spec-model.ts";
import { cellTemplatesOf, templateColumns } from "./repeater-model.ts";
import { PRELUDE_CLASS_NAMES } from "./form-members.ts";
import { anchoredRect, axisMode, effectiveAnchors } from "./layout.ts";
import { CLASS_NAME_RE, CONTROL_NAME_RE, FormParseError } from "./names.ts";
// The rows a command may bind, for the editors that list them.
export { COMMAND_BIND_KEYS } from "./names.ts";
import { type AppParam } from "./params.ts";
import { writeYaml, type YamlRecord, type YamlValue } from "./project-yaml.ts";
import { unreadHint } from "./stored-value.ts";
import {
  isStateName,
  STATE_NAMES,
  stateField,
  stateValueFits,
  type StateLooks,
  type StateName,
} from "./state-looks.ts";
import {
  isTrayFieldKey,
  newTrayId,
  trayItemRecord,
  trayKindDefaults,
  type TrayItemSpec,
} from "./tray-model.ts";

/** Each command's parent id (command-tree.ts). */
export { commandParents };

/** The desktop's cell size — VB's dotted grid, in pixels (no twips). */
export const GRID = 10;
export const SAVE_DEBOUNCE_MS = 400;

// The name shapes and the parse error live in names.ts (a leaf; see there).
export { CLASS_NAME_RE, CONTROL_NAME_RE, FormParseError };

export type PropValue = string | number | boolean | null;

/** Where the run window opens: "center" of the screen every time, or
 *  "remember" — centred the first time, then where the user last left it
 *  (the window system's geometry persistence, keyed per project and form). */
export type FormStartPosition = "center" | "remember";

export interface WindowSpec {
  readonly name: string;
  /** The title bar's text. */
  readonly text: string;
  /** Client area, px. */
  readonly width: number;
  readonly height: number;
  /** The run window's frame switches (form-chrome.ts maps them; the designer
   *  draws the same frame around the window). Without a titlebar the others do
   *  nothing, and only a resizable window can be maximized. */
  readonly resizable: boolean;
  readonly titlebar: boolean;
  readonly closable: boolean;
  readonly minimizable: boolean;
  readonly maximizable: boolean;
  /** Compact titlebar used by tool windows. */
  readonly utility: boolean;
  /** null = theme. */
  readonly backColor: string | null;
  /** Format ▸ Lock Controls: the designer will not move or resize controls. */
  readonly locked: boolean;
  /** Where the run window opens. */
  readonly startPosition: FormStartPosition;
  /** Dragged controls and Filer's files can be dropped on the running window (F17). */
  readonly allowDrop: boolean;
  /** Control name that receives initial focus when shown, or null for automatic. */
  readonly initialFocus: string | null;
  /** Values used in mobile mode instead of the corresponding designer rows. */
  readonly mobile?: Readonly<Record<string, PropValue>>;
  /** The window's own events and the method each runs (`Load: loaded`), called
   *  with the event (`loaded(e as WindowLoadEvent)`). An event with no entry
   *  runs nothing. */
  readonly handlers?: Readonly<Record<string, string>>;
  /** A UserControl's surface (F15), not a window: its size may be as small
   *  as USER_CONTROL_MIN, and its only own rows are (Name), its size and
   *  its Load/Unload. In memory only: the project file says so by where the
   *  surface is (`userControls`). */
  readonly userControl?: true;
  /** A UserControl's forwarded properties (F15.3): each reads and writes
   *  one of its controls' properties. */
  readonly exposed?: readonly ExposedProp[];
  /** The events a UserControl raises (F15.3), and what each carries. */
  readonly raises?: readonly RaisedEvent[];
  /** A UserControl's glyph in the Toolbox and the Project Explorer (one of
   *  USER_CONTROL_ICONS); absent, `package`. */
  readonly icon?: string;
  /** A UserControl's slots (F15.6): each a name for one of its containers,
   *  where the controls a form places in it go. Those controls are the
   *  form's (its names, its handlers), drawn inside the UserControl. */
  readonly slots?: readonly UserControlSlot[];
}

/** A UserControl slot: its name, and the container of the UserControl's own
 *  that holds what a form places in it (by id, so a rename moves nothing). */
export interface UserControlSlot {
  readonly name: string;
  readonly control: string;
}

/** The glyphs a UserControl may wear: none is a Toolbox control's, so a
 *  placed one never looks like a built-in control. */
export const USER_CONTROL_ICONS: readonly string[] = [
  "package",
  "star",
  "calendar",
  "clock",
  "user",
  "users",
  "flag",
  "pin",
  "lock",
  "moon",
  "cloud",
  "home",
  "trophy",
  "chart",
  "contact",
  "mail",
  "shield",
  "eye",
  "book",
];

/** A UserControl's glyph: its own, or `package`. */
export function userControlIcon(form: WindowSpec): string {
  return form.icon ?? "package";
}

/** A UserControl property that forwards to one of its controls (F15.3):
 *  `title` reads and writes `titleLabel.text`. The control is named by its
 *  id, so renaming it moves nothing. Nothing observes anything: it is a
 *  getter and a setter, not a binding. */
export interface ExposedProp {
  readonly name: string;
  readonly control: string;
  readonly prop: string;
}

/** An event a UserControl raises with `raise("Changed", {"value": 3})`
 *  (F15.3): a form that places it wires it like any control event. */
export interface RaisedEvent {
  readonly name: string;
  readonly params: readonly AppParam[];
}

export interface ControlSpec {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly tabIndex: number;
  /** Design time only: the designer will not move or resize this control
   *  (the Outline's per-row lock; Format ▸ Lock Controls locks them all). */
  readonly locked?: boolean;
  /** Design time only: not drawn on the designer and not selectable there
   *  (the Outline's eye). The run-time `visible` property is separate. */
  readonly hidden?: boolean;
  /** The container control (a Frame, a Box) this one sits in, on the
   *  same form. x/y are then relative to that control's top-left, and it
   *  moves, hides and disables with it. Absent = the form itself. */
  readonly parent?: string;
  /** Which of its container's named child containers it sits in (a
   *  SplitView's `a`/`b`, `@wren-slot`). x/y are then relative to that
   *  slot. Absent, or not one of the container's slots: its first slot.
   *  Meaningless (and dropped) in a container that has none. */
  readonly slot?: string;
  /** The control's events and the method each runs: event → a method on
   *  the form's class, called with the event (`digitClick(e as
   *  PressSample(of Button))`, e.source the control), so several controls —
   *  of any types — can share one. A method's name means nothing: this map
   *  is the only thing that wires an event. An event with no entry runs
   *  nothing. */
  readonly handlers?: Readonly<Record<string, string>>;
  readonly props: Readonly<Record<string, PropValue>>;
  /** Sparse mobile values, keyed by the same names as the Properties rows. */
  readonly mobile?: Readonly<Record<string, PropValue>>;
  /** Its state looks (hover, pressed, selected, focus): the paint fields
   *  that apply while it is in that state. They do not vary by layout, so
   *  mobile mode leaves them as they are. */
  readonly states?: StateLooks;
  /** Its bound rows (F16 § 5): row key → the formula that drives it. A
   *  bound row has no stored value (`props` and `binds` are disjoint by
   *  key); absent: none (the file leaves the key out). */
  readonly binds?: Readonly<Record<string, BindSpec>>;
  /** Its structured design properties (`@wren-spec`), by key: plain data
   *  its widget's metadata declares (a table's columns). */
  readonly specs?: ControlSpecs;
}

/** One bound row: the formula as written (one line, no leading `=`), and
 *  whether the row writes back to it (`↔`, a cell only). */
export interface BindSpec {
  readonly formula: string;
  readonly twoWay?: true;
}

/** One command of a form (Plan 4). Commands are a flat list, like the
 *  controls: a command names the command whose submenu it is in with
 *  `parent` (absent = the top level), and siblings keep the list's order. A
 *  command with children is a submenu command. A flat list is also what the
 *  file and the shared YoreLink document hold, so two peers editing
 *  different commands never touch the same value. `id` is stable identity
 *  (the editor's selection, undo); `name` is the code-facing identifier,
 *  unique on its form like a control's (`fileOpen`), and what the form's
 *  toolbar, title list and popups refer to it by. */
export interface CommandSpec {
  readonly id: string;
  /** The command whose submenu this command is in; absent = the top level. */
  readonly parent?: string;
  readonly name: string;
  /** What the palette, toolbar and menus show. */
  readonly text: string;
  /** A `px-` glyph name, or null for none. */
  readonly icon: string | null;
  /** The palette's group heading ("" = none). */
  readonly group: string;
  /** A toolkit chord ("mod+s", "f5", "mod+shift+z"), what `Command.shortcut`
   *  takes (command-shortcut.ts's `checkShortcut`); null = none. */
  readonly shortcut: string | null;
  /** Whether the command is a toggle (its `checked` state is shown). */
  readonly toggle: boolean;
  readonly checked: boolean;
  readonly enabled: boolean;
  /** Whether it is offered at all (palette, toolbar, menus, keys); false
   *  leaves it out where it does not apply. */
  readonly visible: boolean;
  /** The method on the form that handles this command's run; it gets a
   *  CommandRunEvent whose `command` is the command, so several commands
   *  can share one (the convention is `<name>Run`). null = none: running
   *  the command does nothing. */
  readonly handler: string | null;
  /** Free text for code (a recent file's path, say). */
  readonly tag: string;
  /** Its bound rows (F16 § 5): `enabled`, `visible`, `checked`, `text` and `icon`
   *  follow a formula, one way, as a control's rows do. */
  readonly binds?: Readonly<Record<string, BindSpec>>;
}

/** What a toolbar entry may be besides a command's name. */
export const TOOLBAR_FILLERS: readonly string[] = ["separator", "space", "flexible-space"];

/** Why a command or popup cannot be named `name`, a reserved word. */
export function reservedNameReason(name: string): string {
  return `${name} is a word toolbars and title lists use for rules and gaps.`;
}

/** A form's toolbar arrangement: the entries are command names,
 *  `"separator"`, `"space"` or `"flexible-space"`. */
export interface FormToolbarSpec {
  readonly entries: readonly string[];
  readonly labels: "icons" | "icons-and-text";
}

/** A designed popup menu: its items are command names or `"separator"`. */
export interface PopupSpec {
  readonly id: string;
  readonly name: string;
  readonly items: readonly string[];
}

export function isDefaultToolbar(t: FormToolbarSpec): boolean {
  return t.labels === "icons" && t.entries.length === 0;
}

export interface WindowDoc {
  readonly form: WindowSpec;
  readonly controls: readonly ControlSpec[];
  /** The form's commands, flat; siblings in list order. */
  readonly commands: readonly CommandSpec[];
  /** The form's curated title list: command names and `"separator"`. */
  readonly titleCommands: readonly string[];
  /** The form's default toolbar. */
  readonly toolbar: FormToolbarSpec;
  /** The form's designed popup menus. */
  readonly popups: readonly PopupSpec[];
  /** The form's component tray (F16 § 4): the Signals, Computeds and Timers
   *  it owns, made when it loads and reached from its code by name. Absent:
   *  none (the file leaves the key out). */
  readonly tray?: readonly TrayItemSpec[];
  /** The form's whole Wren module. */
  readonly code: string;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

// ── Naming ────────────────────────────────────────────────────────────────

/** The members the form's own code declares on its class (a setter by its
 *  bare name). */
export function formCodeMembers(doc: Pick<WindowDoc, "form" | "code">): Set<string> {
  const cls = findClass(outline(doc.code), doc.form.name);
  return new Set(cls?.members.map((m) => m.name.replace(/=$/, "")) ?? []);
}

/** A readable reason `name` cannot name a control, command or popup on the form,
 *  or null when it is fine. Names belong to their form: another form may
 *  have a `button1` of its own. `selfId` is the control, command or popup being
 *  renamed (it may keep its own name); a command or popup may not take a
 *  word toolbars and title lists reserve (`RESERVED_COMMAND_NAMES`), so every
 *  rename path — the model's and the rename engine's — refuses it alike.
 *  `members`: the form code's members, when the caller already has them. */
export function validateControlName(
  doc: WindowDoc,
  name: string,
  selfId: string | null = null,
  members: ReadonlySet<string> = formCodeMembers(doc),
): string | null {
  const shape = controlNameShape(name);
  if (shape) return shape;
  if (
    RESERVED_COMMAND_NAMES.has(name) &&
    selfId !== null &&
    (doc.commands.some((c) => c.id === selfId) || doc.popups.some((p) => p.id === selfId))
  )
    return reservedNameReason(name);
  if (doc.controls.some((c) => c.name === name && c.id !== selfId))
    return `There is already a control named ${name} on ${doc.form.name}.`;
  if (doc.commands.some((c) => c.name === name && c.id !== selfId))
    return `There is already a command named ${name} on ${doc.form.name}.`;
  if (doc.popups.some((p) => p.name === name && p.id !== selfId))
    return `There is already a popup named ${name} on ${doc.form.name}.`;
  if ((doc.tray ?? []).some((t) => t.name === name && t.id !== selfId))
    return `There is already a component named ${name} in ${doc.form.name}'s tray.`;
  if (members.has(name)) return `${doc.form.name}'s code already declares a member named ${name}.`;
  return null;
}

/** A control type's name stem: its prefix, lowercase-first (`Button` →
 *  `button`, `HSlider` → `hSlider`). */
export function nameStem(type: string): string {
  const prefix = controlShape(type).namePrefix;
  return checkedInvariant(prefix[0], "required prefix[0]").toLowerCase() + prefix.slice(1);
}

/** `button1`, `button2`, … — the first ordinal for the type's stem the form
 *  can take (another type sharing the stem, a command or a member of the
 *  form's code already using a name skips it). */
export function nextName(type: string, doc: WindowDoc): string {
  const stem = nameStem(type);
  const members = formCodeMembers(doc);
  for (let n = 1; ; n++) {
    const name = `${stem}${String(n)}`;
    if (validateControlName(doc, name, null, members) === null) return name;
  }
}

const NO_NAMES: ReadonlySet<string> = new Set();
const NOWHERE: ReadonlyMap<string, string> = new Map();

/** Names code already uses at run time: the prelude's classes (every control
 *  type's plain name, `Control`, `Event`, the dialogs), `Form` (every form's
 *  code imports it), and the Wren core and stdlib classes. A control or form named one of these would
 *  collide with that declaration when the form runs. */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  ...CONTROL_METADATA.map((t) => t.label),
  ...PRELUDE_CLASS_NAMES,
  "Window",
  "WrenchHost_",
  // Wren core
  "Bool",
  "Class",
  "Fiber",
  "Fn",
  "List",
  "Map",
  "Null",
  "Num",
  "Object",
  "Range",
  "Sequence",
  "String",
  "System",
  // pc's Wren stdlib (every class its bootstrap declares)
  "AppWindow",
  "Apps",
  "ArgumentError",
  "Bus",
  "BusDispatch_",
  "Callbacks_",
  "Clipboard",
  "Date",
  "Dialog",
  "Droplet",
  "Ensure",
  "Error",
  "Files",
  "FolderAction",
  "FolderActionHandle_",
  "Font",
  "Helper",
  "Host",
  "JSON",
  "JSONParser",
  "JSONScanner",
  "JSONStringifier",
  "RawHost_",
  "Refs_",
  "Runtime",
  "Time",
  // wren-name-ok: std/timers' class is a name the program already has, like Time
  "Timer",
  "Timers",
  "Token",
]);

/** Names the rest of a project already uses → what uses each ("the form
 *  Detail", "the module Store"). A project compiles into ONE Wren module, so
 *  form and module class names are unique across it. (Controls and commands
 *  belong to their form and are checked there.) */
export type ProjectNames = ReadonlyMap<string, string>;

/** A readable reason `name` cannot name a form or module class, or null.
 *  `reserved`: the scripting system's per-app classes (Text, Mail…);
 *  `elsewhere`: the project's other forms and modules. */
export function validateClassName(
  name: string,
  reserved: ReadonlySet<string> = NO_NAMES,
  elsewhere: ProjectNames = NOWHERE,
  what = "a form",
): string | null {
  if (!CLASS_NAME_RE.test(name))
    return "Form and module names start with a capital letter and use only letters, digits, and underscores.";
  if (RESERVED_NAMES.has(name)) return `${name} is already a name in Wren code.`;
  if (reserved.has(name))
    return `${name} is the scripting class of an app (${name}.<verb>), so it can't name ${what}.`;
  const other = elsewhere.get(name);
  if (other) return `${name} is already ${other} in this project.`;
  return null;
}

/** Rename the form (its class in code follows through the store). */
export function renameForm(
  doc: WindowDoc,
  name: string,
  reserved: ReadonlySet<string> = NO_NAMES,
  elsewhere: ProjectNames = NOWHERE,
): WindowDoc {
  if (name === doc.form.name) return doc;
  const reason = validateClassName(name, reserved, elsewhere);
  if (reason) throw new Error(reason);
  return { ...doc, form: { ...doc.form, name } };
}

export function renameControl(doc: WindowDoc, id: string, name: string): WindowDoc {
  const reason = validateControlName(doc, name, id);
  if (reason) throw new Error(reason);
  const existing = doc.controls.find((c) => c.id === id);
  const next = mapControl(doc, id, (c) => (c.name === name ? c : { ...c, name }));
  if (existing && doc.form.initialFocus === existing.name && existing.name !== name) {
    return { ...next, form: { ...next.form, initialFocus: name } };
  }
  return next;
}

// ── The component tray (F16 § 4) ──────────────────────────────────────────
// Items share the controls' namespace and are edited like controls: one
// mutator per Properties row, each returning the same document when nothing
// changed, so a preview that lands on the current value is no step.

export function trayItemById(doc: WindowDoc, id: string): TrayItemSpec | undefined {
  return doc.tray?.find((t) => t.id === id);
}

/** `signal1`, `timer2`, … — the first ordinal for the kind's stem the form
 *  can take (a control, command or code member already using it skips). */
export function nextTrayName(kind: string, doc: WindowDoc): string {
  const stem = checkedInvariant(kind[0], "required kind[0]").toLowerCase() + kind.slice(1);
  const members = formCodeMembers(doc);
  for (let n = 1; ; n++) {
    const name = `${stem}${String(n)}`;
    if (validateControlName(doc, name, null, members) === null) return name;
  }
}

/** A new item of `kind` at the end of the tray, at its rows' defaults. */
export function addTrayItem(
  doc: WindowDoc,
  kind: string,
  options: { readonly name?: string; readonly id?: string } = {},
): { doc: WindowDoc; item: TrayItemSpec } {
  const name = options.name ?? nextTrayName(kind, doc);
  const reason = validateControlName(doc, name);
  if (reason) throw new Error(reason);
  const item: TrayItemSpec = {
    id: options.id ?? newTrayId(),
    kind,
    name,
    props: trayKindDefaults(kind),
  };
  return { doc: { ...doc, tray: [...(doc.tray ?? []), item] }, item };
}

function mapTrayItem(
  doc: WindowDoc,
  id: string,
  fn: (item: TrayItemSpec) => TrayItemSpec,
): WindowDoc {
  const change = { happened: false };
  const tray = (doc.tray ?? []).map((t) => {
    if (t.id !== id) return t;
    const next = fn(t);
    if (next !== t) change.happened = true;
    return next;
  });
  return change.happened ? { ...doc, tray } : doc;
}

export function renameTrayItem(doc: WindowDoc, id: string, name: string): WindowDoc {
  const reason = validateControlName(doc, name, id);
  if (reason) throw new Error(reason);
  return mapTrayItem(doc, id, (t) => (t.name === name ? t : { ...t, name }));
}

/** One row's value: `type`, `of`, `value` and `formula` are the item's own
 *  text (an empty text drops the key); any other key is one of its kind's
 *  props. */
export function setTrayField(doc: WindowDoc, id: string, key: string, value: PropValue): WindowDoc {
  return mapTrayItem(doc, id, (t) => {
    // The keys the file keeps as the item's own fields (TRAY_FIELD_KEYS).
    if (isTrayFieldKey(key)) {
      const text = value === null ? "" : String(value);
      if ((t[key] ?? "") === text) return t;
      const { [key]: _was, ...rest } = t;
      return text ? { ...rest, [key]: text } : rest;
    }
    return t.props[key] === value ? t : { ...t, props: { ...t.props, [key]: value } };
  });
}

/** Wire `event` of a tray item to `method` (null = unwire it). */
export function setTrayHandler(
  doc: WindowDoc,
  id: string,
  event: string,
  method: string | null,
): WindowDoc {
  if (method !== null && !HANDLER_RE.test(method))
    throw new Error(`${method} is not a method name: letters, digits and underscores.`);
  return mapTrayItem(doc, id, (t) => {
    if ((t.handlers?.[event] ?? null) === method) return t;
    const handlers = withHandler(t.handlers, event, method);
    const { handlers: _old, ...base } = t;
    return handlers ? { ...base, handlers } : base;
  });
}

export function removeTrayItems(doc: WindowDoc, ids: readonly string[]): WindowDoc {
  const wanted = new Set(ids);
  const tray = (doc.tray ?? []).filter((t) => !wanted.has(t.id));
  if (tray.length === (doc.tray ?? []).length) return doc;
  const { tray: _old, ...rest } = doc;
  return tray.length ? { ...rest, tray } : rest;
}

/** The method wired to `event` of a control (or the form), or null. */
export function handlerOf(
  owner: { readonly handlers?: Readonly<Record<string, string>> },
  event: string,
): string | null {
  return owner.handlers?.[event] ?? null;
}

/** A handlers map with `event` wired to `method` (null: unwired); absent
 *  when it ends up empty. */
function withHandler(
  handlers: Readonly<Record<string, string>> | undefined,
  event: string,
  method: string | null,
): Readonly<Record<string, string>> | undefined {
  const { [event]: _was, ...rest } = handlers ?? {};
  const next = method === null ? rest : { ...rest, [event]: method };
  return Object.keys(next).length ? next : undefined;
}

/** Wire the form's own `event` to `method` (null = unwire it). */
export function setFormHandler(doc: WindowDoc, event: string, method: string | null): WindowDoc {
  if (method !== null && !HANDLER_RE.test(method))
    throw new Error(`${method} is not a method name: letters, digits and underscores.`);
  if ((doc.form.handlers?.[event] ?? null) === method) return doc;
  const { handlers: _old, ...form } = doc.form;
  const handlers = withHandler(doc.form.handlers, event, method);
  return { ...doc, form: handlers ? { ...form, handlers } : form };
}

/** Wire `event` of every control in `ids` to `method` (null = unwire it).
 *  Controls whose type has no such event are left alone. */
export function setHandler(
  types: ControlRegistry,
  doc: WindowDoc,
  ids: readonly string[],
  event: string,
  method: string | null,
): WindowDoc {
  if (method !== null && !HANDLER_RE.test(method))
    throw new Error(`${method} is not a method name: letters, digits and underscores.`);
  const wanted = new Set(ids);
  const change = { happened: false };
  const controls = doc.controls.map((c) => {
    if (!wanted.has(c.id) || !types.type(c.type).events.some((e) => e.name === event)) return c;
    if ((c.handlers?.[event] ?? null) === method) return c;
    const handlers = withHandler(c.handlers, event, method);
    const { handlers: _old, ...base } = c;
    change.happened = true;
    return handlers ? { ...base, handlers } : base;
  });
  return change.happened ? { ...doc, controls } : doc;
}

// ── Geometry helpers ──────────────────────────────────────────────────────

/** Keeps a control inside its frame (`bounds`: its container's size, or
 *  the form's) and at least its type's minimum size. */
function clampRect(rect: Rect, type: string, bounds: Size): Rect {
  const min = controlShape(type).minSize;
  const width = Math.max(min.width, Math.min(rect.width, bounds.width));
  const height = Math.max(min.height, Math.min(rect.height, bounds.height));
  const x = Math.max(0, Math.min(rect.x, bounds.width - width));
  const y = Math.max(0, Math.min(rect.y, bounds.height - height));
  return { x, y, width, height };
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** Whether the control's container lays it out (a Row or Box), so its
 *  Left/Top mean nothing and anchors do not apply. */
export function isFlowed(doc: WindowDoc, id: string): boolean {
  const parent = parentOf(doc, id);
  return parent !== null && flowOfControl(controlById(doc, parent)) !== null;
}

/** Whether the control's container is a Box laid out as a grid, so its
 *  Column Span means something. */
export function isInGrid(doc: WindowDoc, id: string): boolean {
  const parent = parentOf(doc, id);
  return parent !== null && flowOfControl(controlById(doc, parent))?.direction === "grid";
}

/** The container `parent` (null = the form) went from `was` to `now`: move
 *  and size its anchored children to match, and — for each child container
 *  whose size changed — its children too. Flowed children are the flowing
 *  Box's to lay out. */
function reanchor(controls: ControlSpec[], parent: string | null, was: Size, now: Size): void {
  if (was.width === now.width && was.height === now.height) return;
  const parents = parentMap(controls);
  const container = parent === null ? undefined : controls.find((c) => c.id === parent);
  if (container && flowOfControl(container)) return;
  // A cell template was drawn against its column's cell, not the table.
  if (container && cellTemplatesOf(container.type)) return;
  controls.forEach((c, i) => {
    if ((parents.get(c.id) ?? null) !== parent) return;
    const min = controlShape(c.type).minSize;
    const next = anchoredRect(c, effectiveAnchors(c.props), was, now, min);
    if (sameRect(next, c)) return;
    controls[i] = { ...c, ...next };
    if (isContainerType(c.type))
      reanchor(controls, c.id, c, { width: next.width, height: next.height });
  });
}

/** A Frame or Box that Hugs an axis is as big as the controls
 *  placed in it, plus the margin its first control keeps from its left edge
 *  (at least 8) — its children sit at Left/Top, so the box is sized from
 *  their rectangles, innermost boxes first. (A Row or Box hugs in the
 *  layout instead: its controls flow.) Returns `doc` when nothing changes. */
export function fitHuggingBoxes(doc: WindowDoc): WindowDoc {
  const parents = parentMap(doc.controls);
  const hugging = doc.controls.filter(
    (c) =>
      isContainerType(c.type) &&
      !flowOfControl(c) &&
      (axisMode(c.props, "width") === "hug" || axisMode(c.props, "height") === "hug"),
  );
  if (!hugging.length) return doc;
  const depth = (id: string) => {
    let n = 0;
    for (let up = parents.get(id) ?? null; up !== null; up = parents.get(up) ?? null) n++;
    return n;
  };
  let controls = doc.controls;
  for (const box of [...hugging].sort((a, b) => depth(b.id) - depth(a.id))) {
    const kids = controls.filter((c) => parents.get(c.id) === box.id);
    if (!kids.length) continue;
    const margin = Math.max(8, Math.min(...kids.map((c) => c.x)));
    const width = Math.max(...kids.map((c) => c.x + c.width)) + margin;
    const height = Math.max(...kids.map((c) => c.y + c.height)) + margin;
    const current = controls.find((c) => c.id === box.id);
    if (!current) throw new Error(`Missing hugging container ${box.id}`);
    const next = {
      ...current,
      ...(axisMode(current.props, "width") === "hug" ? { width } : {}),
      ...(axisMode(current.props, "height") === "hug" ? { height } : {}),
    };
    if (next.width !== current.width || next.height !== current.height)
      controls = controls.map((c) => (c.id === box.id ? next : c));
  }
  return controls === doc.controls ? doc : { ...doc, controls };
}

/** The control's container id, or null (the form). */
export function parentOf(doc: WindowDoc, id: string): string | null {
  return parentMap(doc.controls).get(id) ?? null;
}

/** The ids given plus everything inside them, at any depth, in z-order. */
export function withDescendants(controls: readonly ControlSpec[], ids: Iterable<string>): string[] {
  const parents = parentMap(controls);
  const wanted = new Set(ids);
  const inside = (id: string): boolean => {
    for (let at: string | null = id; at !== null; at = parents.get(at) ?? null)
      if (wanted.has(at)) return true;
    return false;
  };
  return controls.filter((c) => inside(c.id)).map((c) => c.id);
}

/** The other controls of `control`'s type that share one exclusive boolean
 *  with it: the whole form's, or (`"container"`) its container's. */
export function exclusivePeers(
  doc: WindowDoc,
  control: ControlSpec,
  scope: boolean | "container",
): ControlSpec[] {
  const parents = parentMap(doc.controls);
  const home = parents.get(control.id) ?? null;
  return doc.controls.filter(
    (other) =>
      other.type === control.type &&
      other.id !== control.id &&
      (scope !== "container" || (parents.get(other.id) ?? null) === home),
  );
}

/** Controls that just arrived in a container (a drop, a paste) keep the
 *  container's set of exclusive options intact: an arriving RadioButton
 *  whose Value is True lets go when one already there holds it. */
export function settleExclusive(doc: WindowDoc, arrived: readonly string[]): WindowDoc {
  let out = doc;
  const moved = new Set(arrived);
  for (const id of arrived) {
    const control = controlById(out, id);
    if (!control) continue;
    // Only a Toolbox control has exclusive options (a Radio's Value).
    for (const spec of builtinControlType(control.type)?.props ?? []) {
      if (spec.exclusive !== "container" || control.props[spec.key] !== true) continue;
      const held = exclusivePeers(out, control, "container").some(
        (peer) => !moved.has(peer.id) && peer.props[spec.key] === true,
      );
      if (held) out = setProp(out, id, spec.key, false);
    }
  }
  return out;
}

/** The size a control is clamped to: its container's, or the form's. */
export function frameSize(doc: WindowDoc, parent: string | null): Size {
  const container = parent === null ? undefined : controlById(doc, parent);
  return container ?? doc.form;
}

/** The control's rectangle in form coordinates. */
export function absoluteRect(doc: WindowDoc, id: string): Rect | null {
  const parents = parentMap(doc.controls);
  const own = controlById(doc, id);
  if (!own) return null;
  let x = own.x,
    y = own.y;
  for (let up = parents.get(id) ?? null; up !== null; up = parents.get(up) ?? null) {
    const c = controlById(doc, up);
    if (!c) throw new Error(`Missing parent control ${up}`);
    x += c.x;
    y += c.y;
  }
  return { x, y, width: own.width, height: own.height };
}

/** Pull every direct child of `container` back inside its (new) size. */
function clampChildren(controls: ControlSpec[], container: string): void {
  const parents = parentMap(controls);
  const bounds = controls.find((c) => c.id === container);
  if (!bounds) return;
  controls.forEach((c, i) => {
    if (parents.get(c.id) !== container) return;
    const rect = clampRect(c, c.type, bounds);
    if (!sameRect(rect, c)) controls[i] = { ...c, ...rect };
  });
}

/** Move controls into `parent` (null = the form), shifting each by dx/dy
 *  in the new frame (the DesignSurface's reparent proposal), clamped there.
 *  A parent that is not a container, or is inside one of the controls, is
 *  refused (the document comes back unchanged). */
export function reparentControls(
  doc: WindowDoc,
  ids: readonly string[],
  parent: string | null,
  dx = 0,
  dy = 0,
  /** The container's slot it lands in (its first when absent). */
  slot?: string,
): WindowDoc {
  if (!ids.length) return doc;
  let into: string | null = null;
  if (parent !== null) {
    const container = controlById(doc, parent);
    if (!container || !isContainerType(container.type)) return doc;
    if (withDescendants(doc.controls, ids).includes(parent)) return doc;
    into = slotOf(container, slot);
  }
  const bounds = frameSize(doc, parent);
  const wanted = new Set(ids);
  const change = { happened: false };
  const controls = doc.controls.map((c) => {
    if (!wanted.has(c.id)) return c;
    const rect = clampRect({ ...c, x: c.x + dx, y: c.y + dy }, c.type, bounds);
    const { parent: _was, slot: _wasIn, ...rest } = c;
    const next: ControlSpec =
      parent === null
        ? { ...rest, ...rect }
        : { ...rest, ...rect, parent, ...(into !== null ? { slot: into } : {}) };
    if (sameRect(rect, c) && (c.parent ?? null) === parent && (c.slot ?? null) === into) return c;
    change.happened = true;
    return next;
  });
  if (!change.happened) return doc;
  // Land on top of the new container's other children.
  return settleExclusive(bringToFront({ ...doc, controls }, ids), ids);
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function mapControl(doc: WindowDoc, id: string, fn: (c: ControlSpec) => ControlSpec): WindowDoc {
  const change = { happened: false };
  const controls = doc.controls.map((c) => {
    if (c.id !== id) return c;
    const next = fn(c);
    if (next !== c) change.happened = true;
    return next;
  });
  return change.happened ? { ...doc, controls } : doc;
}

/** The controls in Tab order (TabIndex, then z-order for ties). */
export function tabOrder(doc: WindowDoc): ControlSpec[] {
  return doc.controls
    .map((c, z) => ({ c, z }))
    .sort((a, b) => a.c.tabIndex - b.c.tabIndex || a.z - b.z)
    .map(({ c }) => c);
}

/** Give one control a place in the Tab order and renumber every control
 *  0…n-1 around it, as VB6 does when TabIndex is set. The runtime skips
 *  what cannot take the focus (a Label). */
export function setTabIndex(doc: WindowDoc, id: string, index: number): WindowDoc {
  const ordered = tabOrder(doc);
  const at = ordered.findIndex((c) => c.id === id);
  if (at < 0) return doc;
  const [moved] = ordered.splice(at, 1);
  ordered.splice(
    Math.max(0, Math.min(Math.round(index), ordered.length)),
    0,
    checkedInvariant(moved, "required moved"),
  );
  const next = new Map(ordered.map((c, i) => [c.id, i]));
  if (doc.controls.every((c) => c.tabIndex === next.get(c.id))) return doc;
  return {
    ...doc,
    controls: doc.controls.map((c) => {
      const tabIndex = next.get(c.id);
      if (tabIndex === undefined) throw new Error(`Missing tab-order control ${c.id}`);
      return c.tabIndex === tabIndex ? c : { ...c, tabIndex };
    }),
  };
}

export function controlById(doc: WindowDoc, id: string): ControlSpec | undefined {
  return doc.controls.find((c) => c.id === id);
}

export function newControlId(): string {
  return "c_" + Math.random().toString(36).slice(2, 10);
}

// ── Edit operations ───────────────────────────────────────────────────────

export interface AddControlOptions {
  /** Omit width/height (a click-to-place) to take the type's default size. */
  readonly rect: { x: number; y: number; width?: number; height?: number };
  readonly id?: string;
  /** The container it is drawn into (null/absent = the form); `rect` is in
   *  that container's frame. */
  readonly parent?: string | null;
  /** The container's slot it is drawn into (its first when absent). */
  readonly slot?: string;
  /** Its name, already checked (validateControlName); absent: the next free
   *  one for the type (`nextName`). */
  readonly name?: string;
}

/** Appends a control of `type` on top (last = frontmost), named by `nextName`,
 *  sized to the type's default when the rect carries no size, clamped to the
 *  form and the type's minimum. */
/** The plain container's control type (`@wren-role container`): what
 *  wrapping controls in a box makes. */
export const CONTAINER_TYPE: string = CONTAINER_DESIGN.widget;

export function addControl(
  doc: WindowDoc,
  type: string,
  options: AddControlOptions,
): { doc: WindowDoc; control: ControlSpec } {
  const kind = controlShape(type);
  const name = options.name ?? nextName(type, doc);
  const into = options.parent ? controlById(doc, options.parent) : undefined;
  const parent = into && isContainerType(into.type) ? into.id : null;
  const slot = parent === null ? null : slotOf(into, options.slot);
  const rect = clampRect(
    {
      x: options.rect.x,
      y: options.rect.y,
      width: options.rect.width ?? kind.defaultSize.width,
      height: options.rect.height ?? kind.defaultSize.height,
    },
    type,
    frameSize(doc, parent),
  );
  const control: ControlSpec = {
    id: options.id ?? newControlId(),
    type,
    name,
    ...rect,
    tabIndex: doc.controls.length,
    ...(parent ? { parent } : {}),
    ...(slot !== null ? { slot } : {}),
    ...(defaultSpecs(type)
      ? { specs: checkedInvariant(defaultSpecs(type), "required defaultSpecs(type)") }
      : {}),
    // A UserControl's instance keeps only what the host sets (F15).
    props: builtinControlType(type)?.defaultProps(name) ?? {},
  };
  return { doc: { ...doc, controls: [...doc.controls, control] }, control };
}

export function moveControls(
  doc: WindowDoc,
  ids: readonly string[],
  dx: number,
  dy: number,
): WindowDoc {
  if ((!dx && !dy) || !ids.length) return doc;
  const wanted = new Set(ids);
  const parents = parentMap(doc.controls);
  const change = { happened: false };
  const controls = doc.controls.map((c) => {
    if (!wanted.has(c.id)) return c;
    const bounds = frameSize(doc, parents.get(c.id) ?? null);
    const rect = clampRect({ ...c, x: c.x + dx, y: c.y + dy }, c.type, bounds);
    if (sameRect(rect, c)) return c;
    change.happened = true;
    return { ...c, ...rect };
  });
  return change.happened ? { ...doc, controls } : doc;
}

/** A container that shrinks pulls its children back inside, as the form does. */
export function resizeControl(doc: WindowDoc, id: string, rect: Rect): WindowDoc {
  const next = mapControl(doc, id, (c) => {
    const clamped = clampRect(rect, c.type, frameSize(doc, parentOf(doc, c.id)));
    return sameRect(clamped, c) ? c : { ...c, ...clamped };
  });
  if (next === doc) return doc;
  const controls = [...next.controls];
  const before = controlById(doc, id);
  const after = controlById(next, id);
  if (!before || !after) throw new Error(`Missing resized control ${id}`);
  // Anchored children follow the container's edges (WinForms' designer).
  reanchor(controls, id, before, after);
  clampChildren(controls, id);
  return { ...next, controls };
}

/** Deleting a container deletes everything inside it. */
export function deleteControls(doc: WindowDoc, ids: readonly string[]): WindowDoc {
  const wanted = new Set(withDescendants(doc.controls, ids));
  const controls = doc.controls.filter((c) => !wanted.has(c.id));
  if (controls.length === doc.controls.length) return doc;
  const clearInitialFocus =
    doc.form.initialFocus !== null &&
    doc.controls.some((c) => wanted.has(c.id) && c.name === doc.form.initialFocus);
  // tabIndex stays dense so a later control keeps its keyboard order.
  return {
    ...doc,
    ...(clearInitialFocus ? { form: { ...doc.form, initialFocus: null } } : {}),
    controls: controls.map((c, i) => (c.tabIndex === i ? c : { ...c, tabIndex: i })),
  };
}

export function setProp(doc: WindowDoc, id: string, key: string, value: PropValue): WindowDoc {
  return mapControl(doc, id, (c) => {
    const kind = builtinControlType(c.type);
    // UserControl rows are supplied by the project or a library, outside this
    // form model. Built-in rows are known here, so stale names must fail now.
    // Anchor is a placement row supplied by Wrench for every placed control.
    if (kind && key !== "anchor" && !kind.props.some((row) => row.key === key))
      throw new Error(`${c.type} has no property row "${key}".`);
    return c.props[key] === value ? c : { ...c, props: { ...c.props, [key]: value } };
  });
}

/** Forget one stored value, so the control reads the row's default again. */
export function removeProp(doc: WindowDoc, id: string, key: string): WindowDoc {
  return mapControl(doc, id, (c) => {
    if (!(key in c.props)) return c;
    const { [key]: _removed, ...props } = c.props;
    return { ...c, props };
  });
}

/** Set one mobile Properties value without changing its desktop value. */
export function setMobileOverride(
  doc: WindowDoc,
  id: string | null,
  key: string,
  value: PropValue,
): WindowDoc {
  if (id === null) {
    if (doc.form.mobile?.[key] === value) return doc;
    return { ...doc, form: { ...doc.form, mobile: { ...doc.form.mobile, [key]: value } } };
  }
  return mapControl(doc, id, (control) =>
    control.mobile?.[key] === value
      ? control
      : { ...control, mobile: { ...control.mobile, [key]: value } },
  );
}

/** Remove an override so the mobile layout inherits the desktop value. */
export function removeMobileOverride(doc: WindowDoc, id: string | null, key: string): WindowDoc {
  const remove = <T extends { readonly mobile?: Readonly<Record<string, PropValue>> }>(
    value: T,
  ): T => {
    if (!value.mobile || !(key in value.mobile)) return value;
    const { [key]: _removed, ...mobile } = value.mobile;
    const { mobile: _old, ...rest } = value;
    return (Object.keys(mobile).length ? { ...rest, mobile } : rest) as T;
  };
  if (id === null) {
    const form = remove(doc.form);
    return form === doc.form ? doc : { ...doc, form };
  }
  return mapControl(doc, id, (control) => remove(control));
}

/** The control's state looks (none: an empty record). */
export function stateLooksOf(control: ControlSpec): StateLooks {
  return control.states ?? {};
}

/** Give a control a look for `state` (empty until a field is set), or take
 *  it away. */
export function setStateLook(doc: WindowDoc, id: string, state: StateName, on: boolean): WindowDoc {
  if (!isStateName(state)) throw new Error(`"${String(state)}" is not a state.`);
  return mapControl(doc, id, (control) => {
    const states = control.states ?? {};
    if (on) return state in states ? control : { ...control, states: { ...states, [state]: {} } };
    if (!(state in states)) return control;
    const { [state]: _removed, ...rest } = states;
    const { states: _old, ...without } = control;
    return Object.keys(rest).length ? { ...without, states: rest } : without;
  });
}

/** Set one field of a control's `state` look (adding the look when it has
 *  none), or forget the field when `value` is undefined. Throws for a state
 *  or field that does not exist or a value the field cannot hold. */
export function setStateValue(
  doc: WindowDoc,
  id: string,
  state: StateName,
  field: string,
  value: PropValue | undefined,
): WindowDoc {
  // Refuse what the file would refuse on reopening.
  if (!isStateName(state)) throw new Error(`"${String(state)}" is not a state.`);
  const spec = stateField(field);
  if (!spec) throw new Error(`"${field}" is not a state field.`);
  if (value !== undefined) {
    const fits =
      spec.kind === "color"
        ? typeof value === "string" && Color.parse(value) !== null
        : stateValueFits(spec, value);
    if (!fits) throw new Error(`${JSON.stringify(value)} is not a valid ${spec.label} value.`);
  }
  return mapControl(doc, id, (control) => {
    const states = control.states ?? {};
    const fields = states[state];
    if (value === undefined) {
      if (!fields || !(field in fields)) return control;
      const { [field]: _removed, ...rest } = fields;
      return { ...control, states: { ...states, [state]: rest } };
    }
    if (fields && fields[field] === value) return control;
    return { ...control, states: { ...states, [state]: { ...fields, [field]: value } } };
  });
}

/** The concrete form and control values for the desktop's mobile mode. */
export function withMobileOverrides(doc: WindowDoc): WindowDoc {
  // An override that cannot be read is not set: the desktop's value stands.
  const readable = (
    values: Readonly<Record<string, PropValue>>,
    kind: (key: string) => string | undefined,
  ) => Object.fromEntries(Object.entries(values).filter(([k, v]) => !unreadHint(kind(k), v)));
  const formValues = readable(doc.form.mobile ?? {}, (key) =>
    key === "backColor" ? "color" : undefined,
  );
  const form = { ...doc.form, ...formValues };
  const controls = doc.controls.map((control) => {
    const values = control.mobile;
    if (!values || !Object.keys(values).length) return control;
    const { left, top, width, height, ...props } = values;
    return {
      ...control,
      ...(typeof left === "number" ? { x: left } : {}),
      ...(typeof top === "number" ? { y: top } : {}),
      ...(typeof width === "number" ? { width } : {}),
      ...(typeof height === "number" ? { height } : {}),
      props: {
        ...control.props,
        ...readable(
          props,
          (key) => builtinControlType(control.type)?.props.find((p) => p.key === key)?.kind,
        ),
      },
    };
  });
  return { ...doc, form, controls };
}

/** The formula bound to a control's row, or null. */
export function bindOf(control: ControlSpec, key: string): BindSpec | null {
  return control.binds?.[key] ?? null;
}

/** Replace one of a control's structured design properties (`@wren-spec`)
 *  as one immutable form edit; a key its type does not declare is left alone. */
export function setSpec(doc: WindowDoc, id: string, key: string, value: DesignJson): WindowDoc {
  const next = mapControl(doc, id, (control) =>
    control.specs?.[key] !== undefined &&
    JSON.stringify(control.specs[key]) !== JSON.stringify(value)
      ? { ...control, specs: { ...control.specs, [key]: value } }
      : control,
  );
  // A designed cell whose column went (or stopped being designed) goes
  // with it, in the same change: its controls would be built nowhere.
  const control = next === doc ? undefined : controlById(next, id);
  if (!control || !cellTemplatesOf(control.type)) return next;
  const columns = new Set(templateColumns(control));
  const gone = next.controls
    // (No slot is the first slot, as `slotOf` reads it.)
    .filter((c) => c.parent === id && (c.slot === undefined ? !columns.size : !columns.has(c.slot)))
    .map((c) => c.id);
  return gone.length ? deleteControls(next, gone) : next;
}

/** Bind a control's row to a formula (its stored value goes back to the
 *  type's default: a bound row has none), or unbind it (`null`: the row
 *  keeps the default, as Unbind restores it). */
export function setBind(doc: WindowDoc, id: string, key: string, bind: BindSpec | null): WindowDoc {
  return mapControl(doc, id, (c) => {
    const was = c.binds?.[key] ?? null;
    if (bind === null) {
      if (!was) return c;
      const { [key]: _gone, ...rest } = c.binds ?? {};
      const { binds: _old, ...base } = c;
      return Object.keys(rest).length ? { ...base, binds: rest } : base;
    }
    const next: BindSpec = bind.twoWay
      ? { formula: bind.formula, twoWay: true }
      : { formula: bind.formula };
    if (was && was.formula === next.formula && (was.twoWay ?? false) === (next.twoWay ?? false))
      return c;
    const fallback = builtinControlType(c.type)?.defaultProps(c.name)[key];
    const { [key]: _value, ...props } = c.props;
    const { [key]: _mobileValue, ...mobile } = c.mobile ?? {};
    const { mobile: _oldMobile, ...base } = c;
    return {
      ...base,
      props: fallback === undefined ? props : { ...props, [key]: fallback },
      binds: { ...c.binds, [key]: next },
      ...(Object.keys(mobile).length ? { mobile } : {}),
    };
  });
}

export type FormPropKey = keyof WindowSpec;

/** Width/height are clamped to `FORM_MIN`; controls that no longer fit are
 *  pulled back inside (a form never hides a control off its edge). */
export function setFormProp<K extends FormPropKey>(
  doc: WindowDoc,
  key: K,
  value: WindowSpec[K],
): WindowDoc {
  let next = value;
  if (key === "width" || key === "height") {
    const min = doc.form.userControl ? USER_CONTROL_MIN : FORM_MIN;
    const floor = key === "width" ? min.width : min.height;
    const n = Math.round(Number(value));
    next = Math.max(floor, Number.isFinite(n) ? n : floor) as WindowSpec[K];
  }
  if (doc.form[key] === next) return doc;
  const form = { ...doc.form, [key]: next };
  if (key !== "width" && key !== "height") return { ...doc, form };
  // Anchored controls follow the form's edges, then everything is pulled
  // back inside.
  const anchored = [...doc.controls];
  reanchor(anchored, null, doc.form, form);
  const parents = parentMap(doc.controls);
  const controls = anchored.map((c) => {
    // Children stay in their container's frame.
    if (parents.get(c.id) !== null) return c;
    const rect = clampRect(c, c.type, form);
    return sameRect(rect, c) ? c : { ...c, ...rect };
  });
  return { ...doc, form, controls };
}

export function setCode(doc: WindowDoc, code: string): WindowDoc {
  return doc.code === code ? doc : { ...doc, code };
}

// ── Z-order ───────────────────────────────────────────────────────────────
// Array order is z-order (last = frontmost). TabIndex is independent of it,
// as in VB6, so neither operation touches it. Z-order is per container: a
// control's stack is its siblings (the controls with the same parent), so
// every operation below reorders among siblings only.

/** Moves the controls so they sit at `index` in their container's stack of
 *  the siblings that are NOT moving, keeping their relative order. The
 *  controls should share a container (the first one's is used). Out-of-range
 *  indexes clamp to the bottom (0) or top (the siblings' count). */
export function placeInStack(doc: WindowDoc, ids: readonly string[], index: number): WindowDoc {
  const wanted = new Set(ids);
  const moving = doc.controls.filter((c) => wanted.has(c.id));
  if (!moving.length) return doc;
  const parents = parentMap(doc.controls);
  const home = parents.get(checkedInvariant(moving[0], "required moving[0]").id) ?? null;
  const rest = doc.controls.filter((c) => !wanted.has(c.id));
  const siblings = rest.filter((c) => (parents.get(c.id) ?? null) === home);
  const at = Math.max(0, Math.min(siblings.length, Math.trunc(index)));
  // Before the sibling now at `at`, or just after the last one (or at the
  // very end when there is none).
  const pivot =
    at < siblings.length
      ? rest.indexOf(checkedInvariant(siblings[at], "required siblings[at]"))
      : siblings.length
        ? rest.indexOf(
            checkedInvariant(
              siblings[siblings.length - 1],
              "required siblings[siblings.length - 1]",
            ),
          ) + 1
        : rest.length;
  const controls = [...rest.slice(0, pivot), ...moving, ...rest.slice(pivot)];
  return controls.every((c, i) => c === doc.controls[i]) ? doc : { ...doc, controls };
}

/** Each container's selected controls, in the order met. */
function byContainer(doc: WindowDoc, ids: readonly string[]): string[][] {
  const parents = parentMap(doc.controls);
  const groups = new Map<string | null, string[]>();
  for (const c of doc.controls)
    if (ids.includes(c.id)) {
      const key = parents.get(c.id) ?? null;
      groups.set(key, [...(groups.get(key) ?? []), c.id]);
    }
  return [...groups.values()];
}

/** Moves the controls to the top of their containers' stacks. */
export function bringToFront(doc: WindowDoc, ids: readonly string[]): WindowDoc {
  return byContainer(doc, ids).reduce((d, group) => placeInStack(d, group, Infinity), doc);
}

/** Moves the controls to the bottom of their containers' stacks. */
export function sendToBack(doc: WindowDoc, ids: readonly string[]): WindowDoc {
  return byContainer(doc, ids).reduce((d, group) => placeInStack(d, group, 0), doc);
}

// ── Design-time flags (the Outline's lock and eye) ────────────────────────

export type DesignFlag = "locked" | "hidden";

export function setDesignFlag(
  doc: WindowDoc,
  id: string,
  flag: DesignFlag,
  on: boolean,
): WindowDoc {
  return mapControl(doc, id, (c) => {
    if ((c[flag] === true) === on) return c;
    const { [flag]: _was, ...rest } = c;
    return on ? { ...rest, [flag]: true } : rest;
  });
}

/** Whether the designer may move or resize the control. */
export function isLocked(doc: WindowDoc, control: ControlSpec): boolean {
  return doc.form.locked || control.locked === true;
}

// ── Outline ───────────────────────────────────────────────────────────────

/** A cycle (A in B, B in A) has no root: lift the first member it reaches. */
export interface OutlineEntry {
  readonly control: ControlSpec;
  readonly children: readonly OutlineEntry[];
}

/** The form's controls as a tree, each level in z-order (bottom first,
 *  topmost last — the array's order, so a row's index is its stack
 *  position). `parentOf` names a control's container; a missing or unknown
 *  parent, or one that would make a cycle, puts the control at the top
 *  level. Every control appears exactly once. */
export function outlineTree(
  controls: readonly ControlSpec[],
  parentOf: (control: ControlSpec) => string | null = () => null,
): OutlineEntry[] {
  const byId = new Map(controls.map((c) => [c.id, c]));
  const parent = new Map<string, string | null>();
  for (const control of controls) {
    let up = parentOf(control);
    if (up !== null && (!byId.has(up) || up === control.id)) up = null;
    parent.set(control.id, up);
  }
  liftCycles(controls, parent);
  const build = (container: string | null): OutlineEntry[] =>
    controls
      .filter((c) => parent.get(c.id) === container)
      .map((control) => ({ control, children: build(control.id) }));
  return build(null);
}

/** Writes new geometry for several controls at once (a Format command's
 *  result). Values are rounded to whole pixels, then clamped to the form and
 *  each type's minimum like any other move or resize. */
export function applyRects(
  doc: WindowDoc,
  rects: readonly ({ readonly id: string } & Rect)[],
): WindowDoc {
  const byId = new Map(rects.map((r) => [r.id, r]));
  const parents = parentMap(doc.controls);
  const change = { happened: false };
  const controls = doc.controls.map((c) => {
    const r = byId.get(c.id);
    if (!r) return c;
    const rect = clampRect(
      {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
      c.type,
      frameSize(doc, parents.get(c.id) ?? null),
    );
    if (sameRect(rect, c)) return c;
    change.happened = true;
    return { ...c, ...rect };
  });
  return change.happened ? { ...doc, controls } : doc;
}

// ── Serialization ─────────────────────────────────────────────────────────

function compareSerializedEntries(
  a: readonly [string, unknown],
  b: readonly [string, unknown],
): number {
  // Preserve legacy Array#toString ordering, including the bind record's object suffix.
  const left = a.join(",");
  const right = b.join(",");
  return left < right ? -1 : left > right ? 1 : 0;
}

const PROP_ORDER = [
  "text",
  "value",
  "enabled",
  "visible",
  "toolTip",
  "tag",
  "group",
  "foreColor",
  "backColor",
  "fontName",
  "fontSize",
  "fontBold",
  "fontItalic",
  "fontUnderline",
] as const;

function orderedProps(props: Readonly<Record<string, PropValue>>): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const key of PROP_ORDER) {
    const value = props[key];
    if (value !== undefined) out[key] = value;
  }
  for (const [key, value] of Object.entries(props).sort(([a], [b]) => a.localeCompare(b)))
    if (!(key in out)) out[key] = value;
  return out;
}

/** The form's own properties as the file writes them: the name, the Text
 *  when it is not the name (a form's Text starts as its name), the size,
 *  and each switch only when it differs from a blank form's. The parser
 *  fills what is missing from the same defaults, so an omitted value and
 *  an explicit default read back the same. */
export function formSpecRecord(form: WindowSpec): YamlRecord {
  const blank = blankForm().form;
  const out: Record<string, YamlValue> = { name: form.name };
  if (form.text !== form.name) out.text = form.text;
  out.width = form.width;
  out.height = form.height;
  for (const key of FORM_SWITCHES) if (form[key] !== blank[key]) out[key] = form[key];
  if (form.backColor) out.backColor = colorYaml(form.backColor);
  if (form.handlers && Object.keys(form.handlers).length)
    out.handlers = Object.fromEntries(Object.entries(form.handlers).sort(compareSerializedEntries));
  if (form.mobile && Object.keys(form.mobile).length)
    out.mobile = mobileRecord(form.mobile, new Set(["backColor"]));
  Object.assign(out, surfaceRecord(form));
  return out;
}

/** A UserControl's forwarded properties and raised events as the file
 *  writes them (each left out when empty). */
export function surfaceRecord(form: WindowSpec): Record<string, YamlValue> {
  const out: Record<string, YamlValue> = {};
  if (form.exposed?.length)
    out.exposed = form.exposed.map((e) => ({ name: e.name, control: e.control, prop: e.prop }));
  if (form.raises?.length)
    out.raises = form.raises.map((e) => ({
      name: e.name,
      ...(e.params.length ? { params: e.params.map((p) => ({ name: p.name, type: p.type })) } : {}),
    }));
  if (form.icon) out.icon = form.icon;
  if (form.slots?.length) out.slots = form.slots.map((x) => ({ name: x.name, control: x.control }));
  return out;
}

// ── Colours in the file ────────────────────────────────────────────────────
// A colour is written as a theme colour's name (`backColor: accent`), a hex
// (`backColor: "#336699"`), or — when it differs in dark mode — a mapping
// (`backColor: { light: "#336699", dark: "#88aadd" }`, plus `opacity: 0.5` when
// translucent). In memory it is the Color's text (`#336699/#88aadd@0.5`); the
// slash form never reaches a file.

/** A stored colour as the file writes it; text that is no colour as it was
 *  read (colorFromYaml). */
function colorYaml(value: PropValue): YamlValue {
  const color = typeof value === "string" ? Color.parse(value) : null;
  if (!color && typeof value === "string" && /^[[{]/.test(value)) {
    try {
      return JSON.parse(value) as YamlValue;
    } catch {
      return value;
    }
  }
  if (!color?.isAdaptive) return value;
  return color.opacity === 1
    ? { light: color.light, dark: color.dark }
    : { light: color.light, dark: color.dark, opacity: color.opacity };
}

/** The form's properties that have a blank-form default, in file order. */
const FORM_SWITCHES = [
  "resizable",
  "titlebar",
  "closable",
  "minimizable",
  "maximizable",
  "utility",
  "backColor",
  "locked",
  "startPosition",
  "allowDrop",
  "initialFocus",
] as const satisfies readonly (keyof WindowSpec)[];

/** What a derived row (`DesignRow.derived`) reads on a control that has not
 *  set it: its reader's answer given the control's other rows. Undefined for
 *  any other row, and for a type that is not a Toolbox control. */
export function derivedDefault(
  c: Pick<ControlSpec, "type" | "name" | "props">,
  key: string,
): PropValue | undefined {
  const kind = builtinControlType(c.type);
  if (!kind?.design.rows.some((row) => row.derived && row.key === key)) return undefined;
  return effectiveDefaults(kind, c.props, c.name)[key];
}

/** A control's stored values that differ from what a new control of its
 *  type and name starts with (its descriptor's design defaults), in stable
 *  key order. A value the type does not declare is always kept. */
export function changedProps(
  c: Pick<ControlSpec, "type" | "name" | "props">,
): Record<string, PropValue> {
  // Any other type (a UserControl) stores only what was set: all of it. A
  // derived row (a Button's padding) is compared with what the control's
  // other rows give it, so an explicit 12 on a tool Button (which reads 0) is
  // written, and an unset one never is.
  const kind = builtinControlType(c.type);
  const defaults = kind ? effectiveDefaults(kind, c.props, c.name) : {};
  const out: Record<string, PropValue> = {};
  for (const [key, value] of Object.entries(orderedProps(c.props)))
    if (!(key in defaults) || defaults[key] !== value) out[key] = value;
  return out;
}

/** One control as the file writes it: identity, type, name, geometry and
 *  Tab order always (no Left/Top when its container lays it out: `flowed`,
 *  where they would mean nothing); design-time flags, container and shared
 *  handlers only when set; `props` only the values that differ from the
 *  defaults. */
export function controlRecord(c: ControlSpec, flowed = false): YamlRecord {
  return {
    id: c.id,
    type: c.type,
    name: c.name,
    ...(flowed ? {} : { x: c.x, y: c.y }),
    width: c.width,
    height: c.height,
    tabIndex: c.tabIndex,
    ...(c.locked ? { locked: true } : {}),
    ...(c.hidden ? { hidden: true } : {}),
    ...(c.parent ? { parent: c.parent } : {}),
    ...(c.parent && c.slot ? { slot: c.slot } : {}),
    ...(c.handlers && Object.keys(c.handlers).length
      ? { handlers: Object.fromEntries(Object.entries(c.handlers).sort(compareSerializedEntries)) }
      : {}),
    ...(c.binds && Object.keys(c.binds).length
      ? {
          binds: Object.fromEntries(
            Object.entries(c.binds)
              .sort(compareSerializedEntries)
              .map(([key, b]) => [
                key,
                b.twoWay ? { formula: b.formula, twoWay: true } : b.formula,
              ]),
          ),
        }
      : {}),
    ...(c.specs ? { specs: c.specs as unknown as YamlRecord } : {}),
    props: yamlProps(c),
    ...(c.mobile && Object.keys(c.mobile).length
      ? { mobile: mobileRecord(c.mobile, colorKeys(c.type)) }
      : {}),
    ...statesRecord(c.states),
  };
}

/** `states:` — the looks in state order, each state's fields sorted, colours
 *  in their file form. A look with no field yet is written as `{}`: it exists
 *  once added, so a save, a peer and an undo all keep it. */
function statesRecord(states: StateLooks | undefined): { states?: YamlRecord } {
  const out: Record<string, YamlRecord> = {};
  for (const name of STATE_NAMES) {
    const fields = states?.[name];
    if (!fields) continue;
    out[name] = Object.fromEntries(
      Object.entries(fields)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [key, stateField(key)?.kind === "color" ? colorYaml(value) : value]),
    );
  }
  return Object.keys(out).length ? { states: out } : {};
}

function mobileRecord(
  values: Readonly<Record<string, PropValue>>,
  colors: ReadonlySet<string>,
): YamlRecord {
  return Object.fromEntries(
    Object.entries(values)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => [key, colors.has(key) ? colorYaml(value) : value]),
  );
}

/** A control's changed props, colours in their file form. */
function yamlProps(c: ControlSpec): YamlRecord {
  const colors = colorKeys(c.type);
  // Files have always treated an omitted sizing axis as Fixed. Keep that
  // contract even when a new Toolbox control now starts with Hug or Fill.
  const props = changedProps(c);
  if (builtinControlType(c.type))
    for (const key of ["widthSizing", "heightSizing"] as const) {
      const mode = c.props[key];
      if (mode === undefined || mode === "fixed") Reflect.deleteProperty(props, key);
      else props[key] = mode;
    }
  return Object.fromEntries(
    Object.entries(orderedProps(props)).map(([key, value]) => [
      key,
      colors.has(key) ? colorYaml(value) : value,
    ]),
  );
}

/** The form as a plain object in stable key order (so version-history diffs
 *  are line-clean), holding only what differs from the defaults. A project
 *  file (project-model.ts) writes one per form. */
export function formRecord(doc: WindowDoc): YamlRecord {
  return {
    window: formSpecRecord(doc.form),
    controls: doc.controls.map((c) => controlRecord(c, isFlowed(doc, c.id))),
    ...(doc.tray?.length ? { tray: doc.tray.map(trayItemRecord) } : {}),
    commands: doc.commands.map(commandRecord),
    ...(doc.titleCommands.length ? { titleCommands: [...doc.titleCommands] } : {}),
    ...(isDefaultToolbar(doc.toolbar) ? {} : { toolbar: toolbarRecord(doc.toolbar) }),
    ...(doc.popups.length ? { popups: doc.popups.map(popupRecord) } : {}),
    code: doc.code,
  };
}

/** One command in stable key order; the fields only when they differ from
 *  a new command's (no icon or group, no shortcut, not a toggle, unchecked,
 *  enabled, visible, no handler, no tag). */
export function commandRecord(c: CommandSpec): YamlRecord {
  return {
    id: c.id,
    ...(c.parent ? { parent: c.parent } : {}),
    name: c.name,
    text: c.text,
    ...(c.icon ? { icon: c.icon } : {}),
    ...(c.group ? { group: c.group } : {}),
    ...(c.shortcut ? { shortcut: c.shortcut } : {}),
    ...(c.toggle ? { toggle: true } : {}),
    ...(c.checked ? { checked: true } : {}),
    ...(c.enabled ? {} : { enabled: false }),
    ...(c.visible ? {} : { visible: false }),
    ...(c.handler ? { handler: c.handler } : {}),
    ...(c.tag ? { tag: c.tag } : {}),
    ...(c.binds && Object.keys(c.binds).length
      ? {
          binds: Object.fromEntries(
            Object.entries(c.binds)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, b]) => [k, b.formula]),
          ),
        }
      : {}),
  };
}

/** The toolbar as a record: the labels only when they are not the default. */
export function toolbarRecord(t: FormToolbarSpec): YamlRecord {
  return {
    entries: [...t.entries],
    ...(t.labels === "icons" ? {} : { labels: t.labels }),
  };
}

export function popupRecord(p: PopupSpec): YamlRecord {
  return { id: p.id, name: p.name, items: [...p.items] };
}

/** One form's record as YAML text (the project file's canonical form): what
 *  a form's store hands out, and what tests compare. A file is always a
 *  project (project-model.ts's serializeProject). */
export function serializeForm(doc: WindowDoc): string {
  return writeYaml(formRecord(doc));
}

// ── Presentation helpers (pure) ───────────────────────────────────────────

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Untitled.wrench";
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The status-bar readout: the selection's name + geometry, or the form's. */
export function selectionLabel(
  doc: WindowDoc,
  selection: readonly string[],
  /** A Hug or Fill control's laid-out size, when the designer has one. */
  laidOut?: (id: string) => { readonly width: number; readonly height: number } | null,
): string {
  const selected = doc.controls.filter((c) => selection.includes(c.id));
  if (selected.length === 1) {
    const c = checkedInvariant(selected[0], "required selected[0]");
    const size = laidOut?.(c.id) ?? c;
    return `${c.name} — ${String(c.x)}, ${String(c.y)} × ${String(Math.round(size.width))} × ${String(Math.round(size.height))}`;
  }
  if (selected.length > 1) return `${String(selected.length)} controls selected`;
  return `${doc.form.name} — ${String(doc.form.width)} × ${String(doc.form.height)}`;
}

// ── Structural sharing ──────────────────────────────────────────────────────
// A document read back from somewhere else (a collaboration peer) is all
// fresh objects. The stores key retained UI on identity (a control's
// designer wrapper, a Properties push), so such a read is folded into the
// current document keeping every object whose content did not change.

export function sameRecord(a: object, b: object): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const rb = b as Record<string, unknown>;
  const ra = a as Record<string, unknown>;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(rb, k) && ra[k] === rb[k]);
}

function sameControl(a: ControlSpec, b: ControlSpec): boolean {
  const { props: pa, binds: ba, specs: ta, ...ra } = a;
  const { props: pb, binds: bb, specs: tb, ...rb } = b;
  return (
    sameRecord(ra, rb) &&
    sameRecord(pa, pb) &&
    JSON.stringify(ba) === JSON.stringify(bb) &&
    JSON.stringify(ta) === JSON.stringify(tb)
  );
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** `next`'s items, each the previous list's object when its content did not
 *  change; the previous list itself when nothing did. */
function shareList<T extends { readonly id: string }>(
  prev: readonly T[],
  next: readonly T[],
): readonly T[] {
  const before = new Map(prev.map((x) => [x.id, x]));
  const list = next.map((x) => {
    const was = before.get(x.id);
    return was && JSON.stringify(was) === JSON.stringify(x) ? was : x;
  });
  return list.length === prev.length && list.every((x, i) => x === prev[i]) ? prev : list;
}

export function shareForm(prev: WindowDoc, next: WindowDoc): WindowDoc {
  const form = sameRecord(prev.form, next.form) ? prev.form : next.form;
  const before = new Map(prev.controls.map((c) => [c.id, c]));
  const list = next.controls.map((c) => {
    const was = before.get(c.id);
    return was && sameControl(was, c) ? was : c;
  });
  const controls =
    list.length === prev.controls.length && list.every((c, i) => c === prev.controls[i])
      ? prev.controls
      : list;
  const commands = shareList(prev.commands, next.commands);
  const popups = shareList(prev.popups, next.popups);
  const titleCommands = sameList(prev.titleCommands, next.titleCommands)
    ? prev.titleCommands
    : next.titleCommands;
  const toolbar =
    prev.toolbar.labels === next.toolbar.labels &&
    sameList(prev.toolbar.entries, next.toolbar.entries)
      ? prev.toolbar
      : next.toolbar;
  const previousTray = prev.tray ?? [];
  const trayBefore = new Map(previousTray.map((t) => [t.id, t]));
  const trayList = (next.tray ?? []).map((t) => {
    const was = trayBefore.get(t.id);
    return was && sameRecord(was, t) ? was : t;
  });
  const tray =
    trayList.length === previousTray.length && trayList.every((t, i) => t === previousTray[i])
      ? prev.tray
      : trayList;
  if (
    form === prev.form &&
    controls === prev.controls &&
    commands === prev.commands &&
    titleCommands === prev.titleCommands &&
    toolbar === prev.toolbar &&
    popups === prev.popups &&
    tray === prev.tray &&
    next.code === prev.code
  )
    return prev;
  return {
    ...next,
    form,
    controls,
    commands,
    titleCommands,
    toolbar,
    popups,
    ...(tray?.length ? { tray } : {}),
  };
}
