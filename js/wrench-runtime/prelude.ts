// Wrench run-time object model — pure Wren source generation, bun-tested as
// strings and executed against the real VM. No DOM/VFS at load.
//
// What the program sees is described once, as data, in object-model.ts (the
// control registry's PropSpecs, EventSpecs and MethodSpecs plus the library
// classes). This module turns that into Wren; completion and the Object
// Browser read the same data.
//
// The prelude is LIBRARY code (createVM's `library` option): it compiles with
// the stdlib bootstrap, so a failure inside a generated setter is attributed
// to the library, never to a line of the user's code. It declares:
//
//   class WrenchHost_          the host bridge (wrench.get/set/call/form/…),
//                              and which form's event is running
//   class WrenchForms_         every form instance by id, and which are loaded
//   class WrenchControls_      every control object by id (a sender, this.group)
//   class Event, KeyEvent,     what every handler and on<Event> closure
//         MouseEvent,          receives (each is an Event), and one drag's
//         DragEvent,           state
//         WrenchDrag_
//   class Control              base of every control object: name, group,
//                              on<Event> {|e| … }, remove()
//   class Label is Control …   one class per control type, plain type names;
//                              `Label.new()` makes one at run time, and
//                              `this.add(label)` puts it on the form
//   class Form                 base of the user's `class Form1 is Form`:
//                              show() / showDialog(arg) / hide() / close(result)
//                              run Form_Load and Form_Unload in place
//   class Forms                one static getter per form: `Forms.Detail`
//   class Menu,                menu items (F6): a Menu Editor item is a module
//         WrenchMenus_         variable like a control; Menu.new(text) makes
//                              one in code; every Click gets an Event whose
//                              sender is the item
//   class Program, Screen,     the library classes (object-model.ts)
//         Printer, Color, Align
//   var Button1 = Button.new_("c_9f2", "Button1", "f_1")   one per control
//
// A project is ONE Wren module (the VM's shim has no module loader), so every
// control of every form is a module variable and names are project-wide.
// Wren has no free functions — `MsgBox("hi")` does not compile — so the
// dialogs are classes with a static `show`; statics are not inherited either,
// so a user's `Detail.show()` cannot exist and `Forms.Detail` is the form.
// Constructors are not inherited, so each form class is instantiated through
// a subclass the boot source declares after the user's text: the text itself
// runs unmodified and keeps its real line numbers. That subclass also carries
// `raise_`, the one Wren-side dispatcher by method name.
//
// Events (M1): every handler gets ONE argument, an Event (`e.sender`, `e.type`,
// and for key and mouse events `e.key`, `e.button`, `e.x`, the modifiers and
// `e.preventDefault()`); a handler that declares no parameter just ignores
// it. An event runs the form's method for it — the one the designer picked
// in Events, else the default `Button1_Click` — and then a closure code gave
// with `b.onClick {|e| … }`: both, in that order, with the same Event. The
// host decides which exist; the prelude only calls them. Events come from the
// user only: code setting a property raises nothing.
//
// `this` is the form inside its own code; there is no `Me`. The form whose
// event is running is tracked here (WrenchHost_.current_) for what needs an
// owner — a timer, a dialog's parent window.
//
// Dialogs: showDialog(arg) loads the form fresh (Form_Load(arg)), shows it
// modally and runs a message loop INSIDE the calling handler. Each turn is a
// host call (wrench.modalWait) that parks until the host hands it the next
// event, which the loop dispatches in place; the host routes every event
// there while the loop waits (the event queue is blocked behind the caller).
// It returns when the dialog unloads — with what it passed to close(result),
// or null when the user closed its window.

import type { CodeEditorCompletionScope } from "../../sdk/gui/toolkit.ts";
import type { FormDoc, MenuItemSpec } from "./form-model.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import {
  FORM_OBJECT,
  handlerName,
  unknownHandlers,
  type EventObject,
  type HandlerWarning,
} from "./code-model.ts";
import {
  FORM_EVENTS,
  FORM_METHODS,
  FORM_RUNTIME_PROPS,
  LIBRARY_CLASSES,
  MENU_RUNTIME_PROPS,
  controlClass,
  menuClass,
  controlMethods,
  runtimeProps,
  type ModelClass,
  type ModelMember,
  type RuntimeProp,
} from "./object-model.ts";
import type { MethodSpec } from "./controls/registry.ts";
import { PRINTER_PROPS } from "./print-model.ts";

export {
  FORM_EVENTS,
  FORM_METHODS,
  FORM_RUNTIME_PROPS,
  runtimeProps,
  type RuntimeProp,
  type RuntimePropKind,
} from "./object-model.ts";

/** A control as the prelude needs it. */
export interface PreludeControl {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

/** A form as the prelude needs it: its id, class name, controls, and its
 *  titlebar menu (flat; separators are skipped). */
export interface PreludeForm {
  readonly id: string;
  readonly name: string;
  readonly controls: readonly PreludeControl[];
  /** Absent: none (test fixtures). */
  readonly menus?: readonly MenuItemSpec[];
}

/** A project's forms as the prelude needs them. */
export function preludeForms(forms: readonly { readonly id: string; readonly doc: FormDoc }[]) {
  return forms.map(
    (f): PreludeForm => ({
      id: f.id,
      name: f.doc.form.name,
      controls: f.doc.controls,
      menus: f.doc.menus,
    }),
  );
}

/** The named menu items (a separator is no object). */
export function menuObjects(menus: readonly MenuItemSpec[] = []): MenuItemSpec[] {
  return menus.filter((m) => !m.separator);
}

/** A Wren string literal. */
export function wrenString(text: string): string {
  let out = '"';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "%") out += "\\%";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else out += ch;
  }
  return out + '"';
}

/** An event argument naming a control: the Wren side hands the handler
 *  that control's object. Plain data, so it survives the JSON a modal
 *  form's loop receives its events through. */
export function controlArg(id: string): { readonly control_: string } {
  return { control_: id };
}

/** An event argument naming a form (a drop's target). */
export function formArg(id: string): { readonly form_: string } {
  return { form_: id };
}

/** One drag and drop event (F17), as the host sends it: the Wren side turns
 *  it into the handler's DragEvent, whose sender is the source (DragStart,
 *  DragEnd) or the target (DragOver, Drop). `serial` is one per drag — the
 *  data DragStart set and what DragOver accepted belong to it. */
export interface DragArg {
  readonly drag_: "start" | "over" | "drop" | "end";
  readonly serial: number;
  readonly source: { readonly control_: string } | null;
  readonly target: { readonly control_: string } | { readonly form_: string } | null;
  readonly x: number;
  readonly y: number;
  readonly state?: "enter" | "over" | "leave";
  /** Files from Filer: their paths (also the drop's data). */
  readonly paths?: readonly string[];
}

/** A JSON-ish value as Wren source: event arguments. Lists and plain
 *  objects become Wren lists and maps; a number that is not finite, and
 *  anything else, is null. */
export function wrenLiteral(value: unknown): string {
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "string") return wrenString(value);
  if (Array.isArray(value)) return `[${value.map(wrenLiteral).join(", ")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${wrenString(k)}: ${wrenLiteral(v)}`)
      .join(", ")}}`;
  return "null";
}

/** Getters and setters over the host bridge. Every access names the form
 *  (`fid_`) so the bridge can load it first: a form loads the first time code
 *  touches it, Form_Load included. */
function accessors(
  props: readonly RuntimeProp[],
  target: string,
  skip: readonly string[] = [],
): string[] {
  const lines: string[] = [];
  for (const p of props) {
    if (p.key === "name" || skip.includes(p.key)) continue;
    lines.push(`  ${p.key} { WrenchHost_.get(fid_, ${target}, "${p.key}") }`);
    if (!p.readOnly)
      lines.push(`  ${p.key}=(value) { WrenchHost_.set(fid_, ${target}, "${p.key}", value) }`);
  }
  return lines;
}

function methodLines(methods: readonly MethodSpec[], target: string): string[] {
  return methods.map((m) =>
    m.getter
      ? `  ${m.name} { WrenchHost_.call(fid_, ${target}, "${m.name}", []) }`
      : `  ${m.name}(${m.params.join(", ")}) { WrenchHost_.call(fid_, ${target}, "${m.name}", [${m.params.join(", ")}]) }`,
  );
}

/** One class per control TYPE (plain type names: `Button`, `TextBox`…). */
function typeClass(type: string): string {
  const kind = controlType(type);
  return [
    `class ${kind.label} is Control {`,
    `  construct new_(id, name, fid) { super(id, name, fid) }`,
    // A control made at run time: on no form until something adds it.
    `  construct new() { init_(Host.callJSON("wrench.create", ${wrenString(type)}), null, null) }`,
    // A list's items are its live `items` (listLines), not a stored text.
    ...accessors(runtimeProps(kind.props), "id_", kind.list ? ["items", "tag"] : ["tag"]),
    ...methodLines(controlMethods(type), "id_"),
    ...listLines(kind.list),
    ...kind.events.map((e) => `  on${e.name}(fn) { on_(${wrenString(e.name)}, fn) }`),
    ...(kind.container ? ["  add(control) { WrenchHost_.place_(control, fid_, id_) }"] : []),
    `}`,
  ].join("\n");
}

/** A list control's items and selection (M1.10). `items` is a live
 *  sequence over the host's list (a ListBox's, a ComboBox's) or the List
 *  of a FileList's files; `selectedIndex` / `selected` are null for none. */
function listLines(list: "items" | "files" | undefined): string[] {
  if (!list) return [];
  const op = (name: string, args = "[]") => `WrenchHost_.call(fid_, id_, "${name}", ${args})`;
  return [
    list === "items" ? "  items { WrenchItems_.new_(this) }" : `  items { ${op("items.all")} }`,
    ...(list === "items" ? [`  items=(value) { WrenchItems_.replace_(this, value) }`] : []),
    `  selectedIndex { ${op("selectedIndex")} }`,
    "  selectedIndex=(value) {",
    `    ${op("selectedIndex=", "[value]")}`,
    "    return value",
    "  }",
    `  selected { ${op("selected")} }`,
    "  selected=(value) {",
    `    ${op("selected=", "[value == null ? null : WrenchItems_.text_(value)]")}`,
    "    return value",
    "  }",
  ];
}

/** A constants-only library class, from its model members. */
function constantClass(cls: ModelClass): string {
  return [
    `class ${cls.name} {`,
    ...cls.members
      .filter((m) => m.kind === "constant")
      .map((m) => `  static ${m.name} { ${m.value} }`),
    "}",
  ].join("\n");
}

function library(name: string): ModelClass {
  const cls = LIBRARY_CLASSES.find((c) => c.name === name);
  if (!cls) throw new Error(`no library class ${name}`);
  return cls;
}

const MSGBOX_SOURCE = `class MsgBox {
${library("MsgBox")
  .members.filter((m) => m.kind === "constant")
  .map((m) => `  static ${m.name} { ${m.value} }`)
  .join("\n")}
  static show(prompt) { show(prompt, "", "ok", "") }
  static show(prompt, title) { show(prompt, title, "ok", "") }
  static show(prompt, title, buttons) { show(prompt, title, buttons, "") }
  static show(prompt, title, buttons, icon) {
    return Host.callJSON("wrench.msgbox", {
      "form": WrenchHost_.current_,
      "prompt": prompt.toString,
      "title": title == null ? "" : title.toString,
      "buttons": buttons,
      "icon": icon
    })
  }
}`;

const INPUTBOX_SOURCE = `class InputBox {
  static show(prompt) { show(prompt, "", "") }
  static show(prompt, title) { show(prompt, title, "") }
  static show(prompt, title, initial) {
    return Host.callJSON("wrench.inputbox", {
      "form": WrenchHost_.current_,
      "prompt": prompt.toString,
      "title": title == null ? "" : title.toString,
      "initial": initial == null ? "" : initial.toString
    })
  }
}`;

/** The parts of the local date and time the Now class reads (VB6's Year(),
 *  Month(), Day(), Weekday(), Hour(), Minute(), Second() over Now). */
export const NOW_PARTS = ["year", "month", "day", "weekday", "hour", "minute", "second"] as const;

const PROGRAM_SOURCE = `class Program {
  static title { Host.callJSON("wrench.program", "title") }
  static path { Host.callJSON("wrench.program", "path") }
  static end() { Host.callJSON("wrench.program", "end") }
  static beep() { Host.callJSON("wrench.program", "beep") }
}
class Screen {
  static width { Host.callJSON("wrench.program", "screenWidth") }
  static height { Host.callJSON("wrench.program", "screenHeight") }
}
class Now {
${NOW_PARTS.map((key) => `  static ${key} { Host.callJSON("wrench.now", "${key}") }`).join("\n")}
}`;

const PRINTER_SOURCE = `class Printer {
  static print() { print("") }
  static print(text) { Host.callJSON("wrench.printer", ["print", text.toString]) }
  static newPage() { Host.callJSON("wrench.printer", ["newPage"]) }
  static endDoc() { Host.callJSON("wrench.printer", ["endDoc"]) }
  static killDoc() { Host.callJSON("wrench.printer", ["killDoc"]) }
  static page { Host.callJSON("wrench.printer", ["get", "page"]) }
${PRINTER_PROPS.map(
  (key) =>
    `  static ${key} { Host.callJSON("wrench.printer", ["get", "${key}"]) }\n` +
    `  static ${key}=(value) {\n` +
    `    Host.callJSON("wrench.printer", ["set", "${key}", value])\n` +
    `    return value\n` +
    `  }`,
).join("\n")}
}`;

const COLOR_SOURCE = `class Color {
${library("Color")
  .members.filter((m) => m.kind === "constant")
  .map((m) => `  static ${m.name} { ${m.value} }`)
  .join("\n")}
  static rgb(red, green, blue) { "#" + hex_(red) + hex_(green) + hex_(blue) }
  static hex_(n) {
    var v = n.round
    if (v < 0) v = 0
    if (v > 255) v = 255
    var digits = "0123456789abcdef"
    return digits[(v / 16).floor] + digits[v % 16]
  }
}`;

const HOST_SOURCE = `class WrenchHost_ {
  static get(fid, id, key) {
    WrenchForms_.ensure_(fid)
    return Host.callJSON("wrench.get", [id, key])
  }
  // A plain host call: setting a property raises no event (M1.2).
  static set(fid, id, key, value) {
    WrenchForms_.ensure_(fid)
    Host.callJSON("wrench.set", [id, key, value])
    return value
  }
  static call(fid, id, name, args) {
    WrenchForms_.ensure_(fid)
    return Host.callJSON("wrench.call", [id, name, args])
  }
  static form_(fid, what) { Host.callJSON("wrench.form", [fid, what]) }
  static form_(fid, what, arg) { Host.callJSON("wrench.form", [fid, what, arg]) }
  // The form whose event is running (null between events, and in Main.run()
  // outside any form's event): a dialog it shows has it as its owner.
  static current_ { __current }
  static enter_(fid) {
    var outer = __current
    __current = fid
    return outer
  }
  static leave_(outer) { __current = outer }
  // preventDefault() on a held key tells the host (it applies the key's
  // default after the handlers, unless told not to); on a press, it is
  // kept here, and the Click that press makes does not run.
  static prevent_(serial, type) {
    if (type == "MouseDown") {
      if (__pressed == null) __pressed = {}
      __pressed[serial] = true
    } else {
      Host.callJSON("wrench.prevent", serial)
    }
  }
  static pressPrevented_(serial) { __pressed != null && __pressed.remove(serial) != null }
  // One event on form fid: its method (a handler the designer picked, or the
  // default Name_Event; null: none), then — listen — the closure on<Event>
  // gave the sender. Both get the same Event. id null: the form itself.
  static run_(fid, method, id, listen, data) {
    var form = WrenchForms_.byId_(fid)
    var sender = id == null ? form : WrenchControls_.byId_(id)
    if (data["press"] != null && pressPrevented_(data["press"])) return
    var e = data.containsKey("drag_") ? WrenchDrag_.event_(data) : Event.of_(sender, data)
    if (e is DragEvent && !WrenchDrag_.before_(e)) return
    var outer = enter_(fid)
    if (method != null) form.raise_(method, [e])
    if (listen) {
      var fn = sender.listener_(e.type)
      if (fn != null) fn.call(e)
    }
    leave_(outer)
    if (e is DragEvent) WrenchDrag_.after_(e)
  }
  // A menu item was picked on form fid: the named handler the host found
  // (null: none), then the item's closure. Both get one Event whose sender
  // is the item.
  static menuClick_(fid, id, method) {
    var item = WrenchMenus_.byId_(id)
    var form = WrenchForms_.byId_(fid)
    var e = Event.new_(item, {"type": "Click"})
    var outer = enter_(fid)
    if (method != null) form.raise_(method, [e])
    if (item.onClick_ != null) item.onClick_.call(e)
    leave_(outer)
  }
  static popup_(fid, menu, x, y) {
    var spec = null
    if (menu is Menu) {
      spec = menu.id_
    } else if (menu is List) {
      spec = []
      for (m in menu) {
        if (!(m is Menu)) Fiber.abort("popup takes a Menu or a List of Menus.")
        spec.add(m.id_)
      }
    } else {
      Fiber.abort("popup takes a Menu or a List of Menus.")
    }
    Host.callJSON("wrench.menu", ["popup", fid, spec, x, y])
  }
  // A dialog's message loop: runs every event the host hands it until the
  // dialog unloads. Each is [form, kind, …]: "event" [method, sender,
  // listen, data]; "menu" [item, method]; "close" (a window's close button:
  // that form unloads); "host" [step] (the host's own work, kept in order
  // with the events around it).
  static loop_(form) {
    while (true) {
      var ev = Host.callJSON("wrench.modalWait", form.fid_)
      if (ev == null) return
      var kind = ev[1]
      if (kind == "event") {
        run_(ev[0], ev[2], ev[3], ev[4], ev[5])
      } else if (kind == "menu") {
        menuClick_(ev[0], ev[2], ev[3])
      } else if (kind == "close") {
        WrenchForms_.byId_(ev[0]).close()
      } else if (kind == "host") {
        Host.callJSON("wrench.hostStep", ev[2])
      }
    }
  }
  // Put a control on a form (or in its container), from this.add / Group1.add.
  static place_(control, fid, parent) {
    WrenchForms_.ensure_(fid)
    Host.callJSON("wrench.place", [control.id_, fid, parent])
    control.bindForm_(fid)
    return control
  }
}
// A ListBox's or ComboBox's items: a live Sequence over the host's list
// (a core List cannot be watched), so every change is one host call and
// the control shows it at once. Items are text: anything else is its
// toString. for, map, where, join, toList and the rest come from Sequence;
// a for loop reads the items once, when it starts.
class WrenchItems_ is Sequence {
  construct new_(control) { _c = control }
  static text_(value) { value is String ? value : value.toString }
  static replace_(control, value) {
    if (!(value is Sequence)) Fiber.abort("items takes a list of items.")
    var list = value.map {|v| text_(v) }.toList
    WrenchHost_.call(control.fid_, control.id_, "items.replace", [list])
  }
  op_(name, args) { WrenchHost_.call(_c.fid_, _c.id_, name, args) }
  count { op_("items.count", []) }
  [index] { op_("items.get", [index]) }
  [index]=(value) {
    op_("items.set", [index, WrenchItems_.text_(value)])
    return value
  }
  add(value) {
    op_("items.add", [WrenchItems_.text_(value)])
    return value
  }
  insert(index, value) {
    op_("items.insert", [index, WrenchItems_.text_(value)])
    return value
  }
  removeAt(index) { op_("items.removeAt", [index]) }
  clear() { op_("items.clear", []) }
  indexOf(value) { op_("items.indexOf", [WrenchItems_.text_(value)]) }
  toList { op_("items.all", []) }
  iterate(iterator) {
    if (iterator == null) iterator = WrenchItemsWalk_.new_(toList)
    return iterator.next_() ? iterator : false
  }
  iteratorValue(iterator) { iterator.value_ }
  toString { toList.toString }
}
// One pass of a for loop over items: the items as they were when it began.
class WrenchItemsWalk_ {
  construct new_(list) {
    _list = list
    _at = -1
  }
  next_() {
    _at = _at + 1
    return _at < _list.count
  }
  value_ { _list[_at] }
}
class WrenchForms_ {
  static add_(fid, form) {
    if (__byId == null) __byId = {}
    if (__loaded == null) __loaded = {}
    __byId[fid] = form
    form.bind_(fid)
  }
  static byId_(fid) { __byId[fid] }
  static loaded_(fid) { __loaded != null && __loaded.containsKey(fid) }
  static loaded_(fid, on) {
    if (on) {
      __loaded[fid] = true
    } else {
      __loaded.remove(fid)
    }
  }
  static ensure_(fid) {
    // A control made with new() and not yet added belongs to no form.
    if (fid != null && !loaded_(fid)) byId_(fid).load()
  }
}
// Every control object by id: a drag's source or target naming one
// ({"control_": id}, or {"form_": id} for a form) arrives as its object.
class WrenchControls_ {
  static add_(control) {
    if (__byId == null) __byId = {}
    __byId[control.id_] = control
  }
  static byId_(id) { __byId[id] }
  static list_(ids) { ids.map {|id| __byId[id] }.where {|c| c != null }.toList }
  static arg_(a) {
    if (!(a is Map)) return a
    if (a.containsKey("control_")) return __byId[a["control_"]]
    if (a.containsKey("form_")) return WrenchForms_.byId_(a["form_"])
    return a
  }
}
// What the drag and drop handlers receive (F17): an Event, the control it
// is raised on as its sender, with the drag's own members.
class DragEvent is Event {
  construct new_(kind, sender, x, y, state, paths) {
    super(sender, {"type": DragEvent.types_[kind]})
    _kind = kind
    _x = x
    _y = y
    _state = state
    _paths = paths
    _accepted = false
    _prevented = false
    _dropped = false
    _target = null
  }
  kind_ { _kind }
  x { _x }
  y { _y }
  static types_ { {"start": "DragStart", "over": "DragOver", "drop": "Drop", "end": "DragEnd"} }
  state { _state }
  paths { _paths }
  data { _data }
  data=(value) { _data = value }
  // DragOver: take the drop here. (preventDefault() does the same, as a
  // browser's dragover does; in DragStart it stops the drag.)
  accept() { _accepted = true }
  accepted_ { _accepted }
  preventDefault() {
    _prevented = true
    if (_kind == "over") _accepted = true
  }
  defaultPrevented { _prevented }
  prevented_ { _prevented }
  dropped { _dropped }
  dropped_=(value) { _dropped = value }
  target { _target }
  target_=(value) { _target = value }
}
// One drag's state, by its serial: what it carries (the dragged control,
// unless DragStart set other data), the targets whose DragOver did not
// accept it, and where it was dropped. A Drop on such a target never runs;
// DragEnd reads whether (and where) a Drop ran.
class WrenchDrag_ {
  static event_(m) {
    if (m["serial"] != __serial) {
      __serial = m["serial"]
      __data = WrenchControls_.arg_(m["source"])
      __refused = {}
      __dropped = false
      __target = null
    }
    var kind = m["drag_"]
    var on = kind == "start" || kind == "end" ? m["source"] : m["target"]
    var e = DragEvent.new_(kind, WrenchControls_.arg_(on), m["x"], m["y"], m["state"], m["paths"])
    e.data = m["paths"] != null ? m["paths"] : __data
    if (kind == "end") {
      e.dropped_ = __dropped
      e.target_ = __target
    }
    if (kind == "drop") e.target_ = e.sender
    return e
  }
  static key_(e) { e.sender is Form ? "form " + e.sender.fid_ : e.sender.id_ }
  static before_(e) { e.kind_ != "drop" || __refused[key_(e)] != true }
  static after_(e) {
    if (e.kind_ == "start") {
      __data = e.data
      if (e.prevented_) Host.callJSON("wrench.dragCancel", [__serial])
    } else if (e.kind_ == "over" && e.state != "leave") {
      __refused[key_(e)] = !e.accepted_
      Host.callJSON("wrench.dragAccept", [__serial, e.accepted_])
    } else if (e.kind_ == "drop") {
      __dropped = true
      __target = e.sender
    }
  }
}`;

/** Menu items: design-time ones (a module variable each, like controls) and
 *  ones code makes with Menu.new. Their state lives with the host, which
 *  builds the titlebar menu and popups from it; a closure stays here. */
function menuSource(): string {
  return [
    "class WrenchMenus_ {",
    "  static add_(id, item) {",
    "    if (__byId == null) __byId = {}",
    "    __byId[id] = item",
    "  }",
    "  static byId_(id) { __byId[id] }",
    "}",
    "class Menu {",
    "  construct new_(id, name, fid) { init_(id, name, fid) }",
    '  construct new(text) { init_(Host.callJSON("wrench.menu", ["new", text.toString]), null, null) }',
    "  construct new(text, fn) {",
    '    init_(Host.callJSON("wrench.menu", ["new", text.toString]), null, null)',
    "    _onClick = fn",
    "  }",
    "  init_(id, name, fid) {",
    "    _id = id",
    "    _name = name",
    "    _fid = fid",
    "    WrenchMenus_.add_(id, this)",
    "  }",
    "  id_ { _id }",
    "  name { _name }",
    // Tag holds any value, kept here (M1.14), starting as the Menu Editor's text.
    "  tag {",
    "    if (!_tagSet) {",
    '      _tag = Host.callJSON("wrench.menu", ["get", _id, "tag"])',
    "      _tagSet = true",
    "    }",
    "    return _tag",
    "  }",
    "  tag=(value) {",
    "    _tag = value",
    "    _tagSet = true",
    "    return value",
    "  }",
    ...MENU_RUNTIME_PROPS.filter((p) => p.key !== "name" && p.key !== "tag").flatMap((p) => [
      `  ${p.key} { Host.callJSON("wrench.menu", ["get", _id, "${p.key}"]) }`,
      `  ${p.key}=(value) {`,
      `    Host.callJSON("wrench.menu", ["set", _id, "${p.key}", value])`,
      "    return value",
      "  }",
    ]),
    '  items { Host.callJSON("wrench.menu", ["items", _id]).map {|id| WrenchMenus_.byId_(id) }.toList }',
    "  add(item) { add(item, null) }",
    "  add(item, index) {",
    '    if (!(item is Menu)) Fiber.abort("add takes a Menu.")',
    '    Host.callJSON("wrench.menu", ["add", _id, item.id_, index])',
    "    return item",
    "  }",
    "  remove(item) {",
    '    if (!(item is Menu)) Fiber.abort("remove takes a Menu.")',
    '    Host.callJSON("wrench.menu", ["remove", _id, item.id_])',
    "  }",
    '  clear() { Host.callJSON("wrench.menu", ["clear", _id]) }',
    "  onClick(fn) { _onClick = fn }",
    "  onClick_ { _onClick }",
    "  toString { _name == null ? text : _name }",
    "}",
  ].join("\n");
}

const CONTROL_SOURCE = `class Control {
  construct new_(id, name, fid) { init_(id, name, fid) }
  // Shared by both constructors (Wren cannot call another constructor).
  init_(id, name, fid) {
    _id = id
    _name = name
    _fid = fid
    WrenchControls_.add_(this)
  }
  id_ { _id }
  fid_ { _fid }
  bindForm_(fid) { _fid = fid }
  // A control made at run time has no name (code holds it in a variable).
  name { _name }
  toString { _name == null ? type.name : _name }
  // Tag holds any value (M1.14): kept here, starting as the designer's text.
  tag {
    if (!_tagSet) {
      _tag = WrenchHost_.get(_fid, _id, "tag")
      _tagSet = true
    }
    return _tag
  }
  tag=(value) {
    _tag = value
    _tagSet = true
    return value
  }
  listener_(event) { WrenchListeners_.get_(_listeners, event) }
  // on<Event> {|e| … }: a closure for the event, run after the form's own
  // handler for it (if any). null takes it off again.
  on_(event, fn) {
    _listeners = WrenchListeners_.set_(_listeners, _id, event, fn)
    return fn
  }
  // Take the control off its form. It keeps its properties and handlers,
  // and can be added again.
  remove() {
    Host.callJSON("wrench.place", [_id, null, null])
    _fid = null
  }
}
// on<Event>'s closures, for a control or a form: the Map lives on the
// object; the host only learns that the event has one (so an event nothing
// listens to never enters the VM).
class WrenchListeners_ {
  static get_(map, event) { map == null ? null : map[event] }
  static set_(map, id, event, fn) {
    if (map == null) map = {}
    if (fn is Fn) {
      map[event] = fn
      Host.callJSON("wrench.listen", [id, event, true])
    } else if (fn == null) {
      map.remove(event)
      Host.callJSON("wrench.listen", [id, event, false])
    } else {
      Fiber.abort("on%(event) takes a function: on%(event) {|e| … }.")
    }
    return map
  }
}`;

/** What every handler and on<Event> closure receives (M1.7): one Event —
 *  `sender`, `type`, `preventDefault()`. Key events are a KeyEvent (`key`,
 *  the DOM key string: "a", "A", "Enter", "ArrowUp", " "; `repeat`), mouse
 *  events a MouseEvent (`button`: "left"/"right"/"middle", `buttons`, `x`,
 *  `y`); both add `ctrl`, `shift`, `alt`, `meta`. Each reads the Map the host
 *  sent (the shape the bindings generator will emit for a value type).
 *  `preventDefault()` reports the event's serial so the host does not apply
 *  a held key's default, or the press's click. */
const EVENT_SOURCE = `class Event {
  construct new_(sender, m) {
    _sender = sender
    _m = m
    _defaultPrevented = false
  }
  // The right class for what the host sent.
  static of_(sender, m) {
    var type = m["type"]
    if (type == "KeyDown" || type == "KeyUp") return KeyEvent.new_(sender, m)
    if (type == "MouseDown" || type == "MouseUp" || type == "MouseMove") return MouseEvent.new_(sender, m)
    return Event.new_(sender, m)
  }
  sender { _sender }
  type { _m["type"] }
  m_ { _m }
  defaultPrevented { _defaultPrevented }
  preventDefault() {
    if (_defaultPrevented) return
    _defaultPrevented = true
    var serial = _m["serial"]
    if (serial != null) WrenchHost_.prevent_(serial, type)
  }
  toString { "%(type) from %(_sender)" }
}
class KeyEvent is Event {
  construct new_(sender, m) { super(sender, m) }
  key { m_["key"] }
  repeat { m_["repeat"] }
  ctrl { m_["ctrl"] }
  shift { m_["shift"] }
  alt { m_["alt"] }
  meta { m_["meta"] }
}
class MouseEvent is Event {
  construct new_(sender, m) { super(sender, m) }
  button { m_["button"] }
  buttons { m_["buttons"] }
  x { m_["x"] }
  y { m_["y"] }
  ctrl { m_["ctrl"] }
  shift { m_["shift"] }
  alt { m_["alt"] }
  meta { m_["meta"] }
}`;

/** The form base: its properties over the bridge, and its lifecycle in Wren
 *  so Form_Load / Form_Unload run in place, inside show(), showDialog() and
 *  close(). */
function formSource(): string {
  return [
    "class Form {",
    "  construct new() {}",
    "  bind_(fid) { _fid = fid }",
    "  fid_ { _fid }",
    '  name { WrenchHost_.get(_fid, _fid, "name") }',
    ...accessors(FORM_RUNTIME_PROPS, "_fid", ["visible"]),
    '  visible { WrenchForms_.loaded_(_fid) && WrenchHost_.form_(_fid, "visible") }',
    "  visible=(value) {",
    "    if (value == true) {",
    "      show()",
    "    } else {",
    "      hide()",
    "    }",
    "    return value",
    "  }",
    "  load() { load_(null) }",
    // Form_Load(arg) gets showDialog's argument; Form_Load() ignores it.
    "  load_(arg) {",
    "    if (WrenchForms_.loaded_(_fid)) return",
    "    WrenchForms_.loaded_(_fid, true)",
    '    WrenchHost_.form_(_fid, "load")',
    "    var outer = WrenchHost_.enter_(_fid)",
    '    raise_("Form_Load", [arg])',
    "    WrenchHost_.leave_(outer)",
    "  }",
    // The form whose event asked owns the window it opens.
    "  show() {",
    "    load()",
    '    WrenchHost_.form_(_fid, "show", [false, WrenchHost_.current_])',
    "  }",
    "  showDialog() { showDialog(null) }",
    // Loads the form fresh with `arg`, shows it modally, and waits for it to
    // unload: the result is what it passed to close(result) — null when the
    // user closed its window.
    "  showDialog(arg) {",
    "    if (WrenchForms_.loaded_(_fid)) {",
    '      Fiber.abort("%(name) is already loaded: close() it before showDialog(), which loads it fresh.")',
    "    }",
    "    _result = null",
    "    load_(arg)",
    // A dialog that closed itself in Form_Load never shows.
    "    if (WrenchForms_.loaded_(_fid)) {",
    '      WrenchHost_.form_(_fid, "show", [true, WrenchHost_.current_])',
    "      WrenchHost_.loop_(this)",
    "    }",
    "    var result = _result",
    "    _result = null",
    "    return result",
    "  }",
    "  hide() {",
    "    load()",
    '    WrenchHost_.form_(_fid, "hide")',
    "  }",
    // Run-time controls: add one (made with new()), list a Group, list all.
    "  add(control) { WrenchHost_.place_(control, _fid, null) }",
    "  group(name) {",
    "    load()",
    '    return WrenchControls_.list_(Host.callJSON("wrench.group", [_fid, name]))',
    "  }",
    "  controls {",
    "    load()",
    '    return WrenchControls_.list_(Host.callJSON("wrench.group", [_fid, null]))',
    "  }",
    "  close() { close(null) }",
    // Unloads the form: Form_Unload (and an onUnload closure) run, then its
    // window goes. A dialog's showDialog returns `result`.
    "  close(result) {",
    "    if (!WrenchForms_.loaded_(_fid)) return",
    "    _result = result",
    '    var e = Event.new_(this, {"type": "Unload"})',
    "    var outer = WrenchHost_.enter_(_fid)",
    '    raise_("Form_Unload", [e])',
    '    var fn = listener_("Unload")',
    "    if (fn != null) fn.call(e)",
    "    WrenchHost_.leave_(outer)",
    "    WrenchForms_.loaded_(_fid, false)",
    '    WrenchHost_.form_(_fid, "unload")',
    "  }",
    // Every other Form method (printForm…) is a host call like a control's.
    ...methodLines(
      FORM_METHODS.filter((m) => !FORM_LIFECYCLE.includes(m.name)),
      "_fid",
    ),
    "  popup(menu) { WrenchHost_.popup_(_fid, menu, null, null) }",
    "  popup(menu, x, y) { WrenchHost_.popup_(_fid, menu, x, y) }",
    // on<Event> {|e| … } for the form's own events (not Load: it has run by
    // the time code could give one).
    ...FORM_EVENTS.filter((e) => e.name !== "Load").map(
      (e) => `  on${e.name}(fn) { on_(${wrenString(e.name)}, fn) }`,
    ),
    "  listener_(event) { WrenchListeners_.get_(_listeners, event) }",
    "  on_(event, fn) {",
    "    _listeners = WrenchListeners_.set_(_listeners, _fid, event, fn)",
    "    return fn",
    "  }",
    "  raise_(method, args) { null }",
    "  toString { name }",
    "}",
  ].join("\n");
}

/** Form methods the prelude writes by hand (formSource). */
const FORM_LIFECYCLE: readonly string[] = [
  "show",
  "showDialog",
  "hide",
  "load",
  "close",
  "popup",
  "add",
  "group",
  "controls",
];

/** `Forms.<Name>` — each form of the project, by its class name. */
function formsClass(forms: readonly PreludeForm[]): string {
  return [
    "class Forms {",
    ...forms.map((f) => `  static ${f.name} { WrenchForms_.byId_(${wrenString(f.id)}) }`),
    "}",
  ].join("\n");
}

/** The whole prelude for a project's forms. Every registry type gets its
 *  class, used or not, so `is TextBox` checks work whatever is on a form. */
export function preludeSource(
  forms: readonly PreludeForm[],
  types: readonly string[] = CONTROL_TYPES.map((t) => t.type),
): string {
  const parts = [
    "// Wrench run-time object model (generated).",
    // Before the host: DragEvent (declared there) is an Event.
    EVENT_SOURCE,
    HOST_SOURCE,
    CONTROL_SOURCE,
    menuSource(),
    ...types.map(typeClass),
    formSource(),
    formsClass(forms),
    MSGBOX_SOURCE,
    INPUTBOX_SOURCE,
    PROGRAM_SOURCE,
    PRINTER_SOURCE,
    COLOR_SOURCE,
    constantClass(library("Align")),
    ...forms.flatMap((f) =>
      f.controls.map(
        (c) =>
          `var ${c.name} = ${controlType(c.type).label}.new_(${wrenString(c.id)}, ${wrenString(c.name)}, ${wrenString(f.id)})`,
      ),
    ),
    ...forms.flatMap((f) =>
      menuObjects(f.menus).map(
        (m) =>
          `var ${m.name} = Menu.new_(${wrenString(m.id)}, ${wrenString(m.name)}, ${wrenString(f.id)})`,
      ),
    ),
  ];
  return parts.join("\n") + "\n";
}

/** A handler the boot subclass can raise: its method name and arity. */
export interface BootHandler {
  readonly method: string;
  readonly arity: number;
}

/** A form as the boot source instantiates it. */
export interface BootForm {
  readonly id: string;
  readonly name: string;
  /** The user's class declares `construct new()`: the boot class calls it. */
  readonly userConstructor: boolean;
  readonly handlers: readonly BootHandler[];
}

/** The boot subclass's name. */
export function runClassName(formName: string): string {
  return `${formName}__Run_`;
}

/** One form's run class, declared AFTER the user's text so the text runs as
 *  written; `super()` runs the user's own `construct new()` when there is
 *  one. `raise_` dispatches by name to the handlers that exist, passing the
 *  first `arity` arguments (null past the event's own). Edit and Continue
 *  re-swaps it (WrenVM.hotSwap) when the form's handler set changes, with
 *  `alwaysRaise` so a later swap with no handlers never removes raise_. */
export function bootClassSource(form: BootForm, alwaysRaise = false): string {
  const runClass = runClassName(form.name);
  const lines = [
    `class ${runClass} is ${form.name} {`,
    `  construct new() {${form.userConstructor ? " super() " : ""}}`,
  ];
  if (form.handlers.length || alwaysRaise) {
    lines.push("  raise_(method, args) {");
    for (const h of form.handlers) {
      const args = Array.from(
        { length: h.arity },
        (_, i) => `args.count > ${i} ? args[${i}] : null`,
      );
      // `this.` is required: a capitalised bare name is a module variable.
      lines.push(
        `    if (method == ${wrenString(h.method)}) return this.${h.method}(${args.join(", ")})`,
      );
    }
    lines.push("    return null", "  }");
  }
  lines.push("}");
  return lines.join("\n");
}

/** Every form's run class, and one instance of each, registered by id. No
 *  form is loaded yet: that is the startup's (or code's) show(). */
export function bootSource(forms: readonly BootForm[]): string {
  return [
    ...forms.map((f) => bootClassSource(f)),
    ...forms.map((f) => `WrenchForms_.add_(${wrenString(f.id)}, ${f.name}__Run_.new())`),
  ].join("\n");
}

/** The startup object: show a form (by id), or run `Main.run()`. */
export function startSource(startup: { readonly form: string } | "main"): string {
  return startup === "main"
    ? "Main.run()"
    : `WrenchForms_.byId_(${wrenString(startup.form)}).show()`;
}

/** How one event is handled at run time (runtime.ts decides): the form's
 *  method for it, a closure, or both — the method runs first. */
export interface EventRoute {
  /** The designer's handler (Properties ▸ Events), else the default
   *  `<Name>_<Event>`; null when the form has neither. */
  readonly method: string | null;
  /** A closure code gave with on<Event>. */
  readonly listen: boolean;
  /** The control it happened to; null for the form itself. */
  readonly sender: string | null;
}

/** A key event as the Wren side's Event reads it. `serial` names a held
 *  key: preventDefault() reports it (wrench.prevent). */
export interface KeyEventData {
  readonly type: "KeyDown" | "KeyUp";
  readonly key: string;
  readonly repeat: boolean;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly serial?: number;
}

export type MouseButtonName = "left" | "right" | "middle";

/** A mouse event as the Wren side's Event reads it. `serial` names a press
 *  whose preventDefault() stops the control's own click. */
export interface MouseEventData {
  readonly type: "MouseDown" | "MouseUp" | "MouseMove";
  readonly button: MouseButtonName | null;
  readonly buttons: readonly MouseButtonName[];
  readonly x: number;
  readonly y: number;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly serial?: number;
}

/** Any other event: its type; a Click or DblClick names the press that
 *  made it, so a MouseDown's preventDefault() can stop it. */
export interface PlainEventData {
  readonly type: string;
  readonly press?: number;
}

/** One event as the host hands it to the Wren side. */
export type EventData = PlainEventData | KeyEventData | MouseEventData | DragArg;

/** A dialog's message-loop entry for one event: [form, "event", method,
 *  sender, listen, data] (the prelude's loop_). */
export function eventTuple(
  formId: string,
  route: EventRoute,
  data: EventData,
): [string, "event", string | null, string | null, boolean, EventData] {
  return [formId, "event", route.method, route.sender, route.listen, data];
}

/** One event through its route, on its own form. */
export function eventSource(formId: string, route: EventRoute, data: EventData): string {
  const method = route.method === null ? "null" : wrenString(route.method);
  const sender = route.sender === null ? "null" : wrenString(route.sender);
  return `WrenchHost_.run_(${wrenString(formId)}, ${method}, ${sender}, ${route.listen}, ${wrenLiteral(data)})`;
}

/** A menu item picked on form `formId`: `method` (the handler the host
 *  found on the item's form, or null), then the item's closure. */
export function menuClickSource(formId: string, itemId: string, method: string | null): string {
  return `WrenchHost_.menuClick_(${wrenString(formId)}, ${wrenString(itemId)}, ${method === null ? "null" : wrenString(method)})`;
}

/** A click on a form window's close button while the program is idle:
 *  Form_Unload, then the window goes. */
export function closeFormSource(formId: string): string {
  return `WrenchForms_.byId_(${wrenString(formId)}).close()`;
}

// ── Completion scope (the same model, as editor data) ─────────────────────

function completionMember(m: ModelMember) {
  const kind =
    m.kind === "method"
      ? ("method" as const)
      : m.kind === "event"
        ? ("event" as const)
        : ("property" as const);
  const detail =
    m.kind === "constant"
      ? `= ${m.value}`
      : m.readOnly
        ? `${m.signature} (read-only)`
        : m.signature;
  return { name: m.name, kind, detail, ...(m.description ? { info: m.description } : {}) };
}

/** Members as `<Name>.` should offer them: no events (they are handlers,
 *  not members), one row per name. */
function memberRows(members: readonly ModelMember[]) {
  const seen = new Set<string>();
  const out: ReturnType<typeof completionMember>[] = [];
  for (const m of members) {
    if (m.kind === "event" || seen.has(m.name)) continue;
    seen.add(m.name);
    out.push(completionMember(m));
  }
  return out;
}

/** One of the user's own members on the form class, for `this.`. */
export interface UserMember {
  readonly name: string;
  readonly kind: "method" | "getter" | "setter" | "static" | "constructor";
  readonly params: readonly string[];
}

/** `this` (the form's members plus the user's own), every control and menu
 *  item of every form, `Forms`, the library classes, and a bare-word row per
 *  handler name of the form being edited (`controls` and `menus`; none for a
 *  module) — for `CodeEditor.completions`. The caller merges the stdlib scope
 *  in. */
export function completionSymbols(
  controls: readonly PreludeControl[],
  userMembers: readonly UserMember[] = [],
  forms: readonly PreludeForm[] = [],
  handlerControls: readonly PreludeControl[] | null = controls,
  menus: readonly MenuItemSpec[] = [],
): CodeEditorCompletionScope["symbols"] {
  const own = userMembers
    .filter((m) => m.kind === "method" || m.kind === "getter")
    .map((m) => ({
      name: m.name,
      kind: m.kind === "method" ? ("method" as const) : ("property" as const),
      detail: m.kind === "method" ? `${m.name}(${m.params.join(", ")})` : m.name,
      info: "Declared in this form's code.",
    }));
  const form = [
    ...FORM_RUNTIME_PROPS.map((p) => ({
      name: p.key,
      kind: "property" as const,
      detail: p.readOnly ? `${p.key} (read-only)` : p.key,
      info: p.description,
    })),
    ...FORM_METHODS.map((m) => ({
      name: m.name,
      kind: "method" as const,
      detail: `${m.name}(${m.params.join(", ")})`,
      info: m.description,
    })),
    // Closures for the form's own events (not Load: it has run by then).
    ...FORM_EVENTS.filter((e) => e.name !== "Load").map((e) => ({
      name: `on${e.name}`,
      kind: "method" as const,
      detail: `on${e.name}(fn)`,
      info: `Handles the form's ${e.name} with a closure: this.on${e.name} {|e| … }. It runs after Form_${e.name}, if there is one.`,
    })),
  ];
  const seen = new Set(form.map((m) => m.name));
  const me = [...form, ...own.filter((m) => !seen.has(m.name) && seen.add(m.name))];
  const handlers = (handlerControls ? eventObjects(handlerControls, menus) : []).flatMap((o) =>
    o.events.map((event) => {
      const params = o.params?.[event] ?? [];
      return {
        name: handlerName(o.name, event),
        kind: "function" as const,
        detail: `${handlerName(o.name, event)}(${params.join(", ")})`,
        info: `The handler for ${o.name}'s ${event} event.`,
        members: [],
      };
    }),
  );
  return [
    {
      name: "this",
      kind: "object",
      detail: "this form",
      info: "The form whose code this is: its properties, methods, and the ones your code declares.",
      members: me,
    },
    ...(forms.length
      ? [
          {
            name: "Forms",
            kind: "class" as const,
            detail: "Forms",
            info: "Every form of the project by name: Forms.Detail.show().",
            members: forms.map((f) => ({
              name: f.name,
              kind: "property" as const,
              detail: f.name,
              info: `The form ${f.name}. Reading it (or anything on it) loads the form.`,
            })),
          },
        ]
      : []),
    ...[...forms.flatMap((f) => f.controls), ...controls]
      .filter((c, i, all) => all.findIndex((o) => o.name === c.name) === i)
      .map((c) => {
        const cls = controlClass(c.type);
        return {
          name: c.name,
          kind: "object" as const,
          detail: cls.name,
          info: cls.description,
          members: memberRows(cls.members),
        };
      }),
    ...[...forms.flatMap((f) => menuObjects(f.menus)), ...menuObjects(menus)]
      .filter((m, i, all) => all.findIndex((o) => o.name === m.name) === i)
      .map((m) => {
        const cls = menuClass(m.name);
        return {
          name: m.name,
          kind: "object" as const,
          detail: "Menu",
          info: cls.description,
          members: memberRows(cls.members),
        };
      }),
    ...[menuClass(), ...LIBRARY_CLASSES].map((cls) => ({
      name: cls.name,
      kind: "class" as const,
      detail: cls.name,
      info: cls.description,
      members: memberRows(cls.members),
    })),
    ...handlers,
    // Button.new() — every control type makes controls at run time.
    ...CONTROL_TYPES.map((t) => ({
      name: t.label,
      kind: "class" as const,
      detail: t.label,
      info: `The ${t.label} class: ${t.label}.new() makes one at run time; this.add(it) puts it on the form.`,
      members: [
        {
          name: "new",
          kind: "method" as const,
          detail: "new()",
          info: `A new ${t.label} with its default properties, on no form until added.`,
        },
      ],
    })),
  ];
}

/** Every event name any object has (the form's, every control type's, a
 *  menu item's Click). */
const EVENT_NAMES: ReadonlySet<string> = new Set([
  ...FORM_EVENTS.map((e) => e.name),
  ...CONTROL_TYPES.flatMap((t) => t.events.map((e) => e.name)),
  "Click",
]);

/** One form's handler-shaped methods that never run (M1.1's live warning),
 *  at lines of its own code. Methods a control's Events row or a menu
 *  item's Handler names are in use, whatever they are called. */
export function handlerWarnings(form: {
  readonly name: string;
  readonly code: string;
  readonly controls: readonly (PreludeControl & {
    readonly handlers?: Readonly<Record<string, string>>;
  })[];
  readonly menus?: readonly MenuItemSpec[];
}): HandlerWarning[] {
  const assigned = new Set<string>([
    ...form.controls.flatMap((c) => Object.values(c.handlers ?? {})),
    ...(form.menus ?? []).flatMap((m) => (m.handler ? [m.handler] : [])),
  ]);
  const objects = [
    ...eventObjects(form.controls, form.menus),
    // A menu item with its own Handler still is an object on the form.
    ...menuObjects(form.menus).map((m) => ({ name: m.name, events: ["Click"] })),
  ];
  return unknownHandlers(form.code, form.name, objects, EVENT_NAMES, assigned);
}

/** Events every object can handle: the form's, then each control's, then
 *  each menu item's Click — except an item whose Handler names another
 *  method (that method is its handler, not `<Name>_Click`). */
export function eventObjects(
  controls: readonly PreludeControl[],
  menus: readonly MenuItemSpec[] = [],
): EventObject[] {
  return [
    {
      name: FORM_OBJECT,
      events: FORM_EVENTS.map((e) => e.name),
      params: Object.fromEntries(FORM_EVENTS.map((e) => [e.name, e.params])),
    },
    ...controls.map((c) => {
      const events = controlType(c.type).events;
      return {
        name: c.name,
        events: events.map((e) => e.name),
        params: Object.fromEntries(events.map((e) => [e.name, e.params])),
      };
    }),
    ...menuObjects(menus)
      .filter((m) => !m.handler)
      .map((m) => ({ name: m.name, events: ["Click"], params: { Click: ["event"] } })),
  ];
}
