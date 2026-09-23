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
//   class WrenchHost_          the host bridge (wrench.get/set/call/form/…)
//   class WrenchForms_         every form instance by id, and which are loaded
//   class WrenchControls_      every control object by id (event arguments,
//                              a shared handler's sender, this.group's list)
//   class Event, DragEvent     what shared handlers and on<Event> closures
//         WrenchDrag_          receive (DragEvent is Event, F17), and one
//                              drag's state
//   class Control              base of every control object: name, group,
//                              on<Event>(handler), remove()
//   class Label is Control …   one class per control type, plain type names;
//                              `Label.new()` makes one at run time, and
//                              `this.add(label)` puts it on the form
//   class Form                 base of the user's `class Form1 is Form`, with
//                              VB6's lifecycle: show([modal]) / hide / load /
//                              close run Form_Load and Form_Unload in place
//   class Forms                one static getter per form: `Forms.Detail`
//   class Menu,                menu items (F6): a Menu Editor item is a module
//         WrenchMenus_         variable like a control; Menu.new(text) makes
//                              one in code; every Click gets an Event whose
//                              sender is the item
//   class MsgBox, InputBox,    the library classes (object-model.ts)
//         Program, Screen,
//         Printer,
//         Keys, Modifiers,
//         Mouse, Color, Align
//   var Me = null              the form whose event is running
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
// `raise_`, the one Wren-side dispatcher: every event, a property assignment
// VB6 raises an event for (Text1.text → Text1_Change), Form_Load inside
// show(), and each event a modal form's loop pulls in.
//
// Shared handlers (F11): an event goes to the control's default handler
// (`Button1_Click()`, the event's own arguments), to a method the designer
// or code handed it to (`digitClick(sender)` — the SENDER first, then the
// event's arguments), or to a closure code gave it (`b.onClick {|sender| … }`,
// the same arguments). The host decides which; the prelude only calls it.
//
// Modal forms: show(true) runs a message loop INSIDE the calling handler, as
// VB6's does. Each turn is a host call (wrench.modalWait) that parks — like
// MsgBox — until the host hands it the next event, which the loop dispatches
// in place; the host routes every event there while the loop waits (the event
// queue is blocked behind the caller). It returns when the modal form is
// hidden or unloaded, and the caller's next line runs.

import type { CodeEditorCompletionScope } from "../../../sdk/gui/toolkit.ts";
import type { FormDoc, MenuItemSpec } from "./form-model.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import { FORM_OBJECT, handlerName, type EventObject } from "./code-model.ts";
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
 *  (`fid_`) so the bridge can load it first: VB6 loads a form the first time
 *  code touches it, Form_Load included. */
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
    ...accessors(runtimeProps(kind.props), "id_"),
    ...methodLines(controlMethods(type), "id_"),
    ...kind.events.map((e) => `  on${e.name}(handler) { on_(${wrenString(e.name)}, handler) }`),
    ...(kind.container ? ["  add(control) { WrenchHost_.place_(control, fid_, id_) }"] : []),
    `}`,
  ].join("\n");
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
      "form": Me == null ? null : Me.fid_,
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
      "form": Me == null ? null : Me.fid_,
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
  // A setter's host call answers with the handler VB6 would raise for the
  // assignment (Text1_Change), or null; it runs in place, on the control's
  // own form.
  static set(fid, id, key, value) {
    WrenchForms_.ensure_(fid)
    var raise = Host.callJSON("wrench.set", [id, key, value])
    if (raise != null) run_(raise[0], raise[1], raise[2], raise[3], raise[4], [])
    return value
  }
  static call(fid, id, name, args) {
    WrenchForms_.ensure_(fid)
    return Host.callJSON("wrench.call", [id, name, args])
  }
  static form_(fid, what) { Host.callJSON("wrench.form", [fid, what]) }
  static form_(fid, what, arg) { Host.callJSON("wrench.form", [fid, what, arg]) }
  // Me is the form whose event is running, for as long as it runs.
  static raiseIn_(form, method, args) {
    var outer = Me
    Me = form
    var result = form.raise_(method, args)
    Me = outer
    return result
  }
  static dispatch_(fid, method, args) {
    args = args.map {|a| WrenchControls_.arg_(a) }.toList
    var e = args.count > 0 && args[0] is DragEvent ? args[0] : null
    if (e != null && !WrenchDrag_.before_(e)) return
    raiseIn_(WrenchForms_.byId_(fid), method, args)
    if (e != null) WrenchDrag_.after_(e)
  }
  // One event, however the control's event is handled: "method" (a
  // default handler: the event's own arguments), "shared" (a method the
  // event was handed to) or "listener" (a closure given with on<Event>) —
  // those two get ONE argument, an Event carrying the sender. A drag's
  // arrives as its DragEvent (an Event), passed through unchanged. name is
  // the method (unused for a listener).
  static run_(fid, kind, name, id, event, args) {
    if (kind == "method") return dispatch_(fid, name, args)
    var sender = WrenchControls_.byId_(id)
    args = args.map {|a| WrenchControls_.arg_(a) }.toList
    var e = args.count > 0 && args[0] is Event ? args[0] : Event.new_(sender, event, args)
    if (kind == "shared") return dispatch_(fid, name, [e])
    var fn = sender.listener_(event)
    if (fn == null) return
    if (e is DragEvent && !WrenchDrag_.before_(e)) return
    var outer = Me
    Me = WrenchForms_.byId_(fid)
    fn.call(e)
    Me = outer
    if (e is DragEvent) WrenchDrag_.after_(e)
  }
  // A menu item was picked on form fid: its closure if it has one, else
  // the named handler the host found (null: none). Either gets an Event —
  // the same one a control's shared handler or on<Event> closure gets.
  static menuClick_(fid, id, method) {
    var item = WrenchMenus_.byId_(id)
    var form = WrenchForms_.byId_(fid)
    var event = Event.new_(item, "Click", [])
    if (item.onClick_ != null) {
      var outer = Me
      Me = form
      item.onClick_.call(event)
      Me = outer
    } else if (method != null) {
      raiseIn_(form, method, [event])
    }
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
  // A modal form's message loop: runs every event the host hands it, until
  // the form is hidden or unloaded. [fid, null, …] is a click on a window's
  // close button: that form unloads.
  static loop_(form) {
    while (true) {
      var event = Host.callJSON("wrench.modalWait", form.fid_)
      if (event == null) return
      if (event[1] == null) {
        WrenchForms_.byId_(event[0]).close()
      } else if (event[1] == "menu_") {
        menuClick_(event[0], event[2], event[3])
      } else {
        run_(event[0], event[1], event[2], event[3], event[4], event[5])
      }
    }
  }
  // Put a control on a form (or in its container), from Me.add / Group1.add.
  static place_(control, fid, parent) {
    WrenchForms_.ensure_(fid)
    Host.callJSON("wrench.place", [control.id_, fid, parent])
    control.bindForm_(fid)
    return control
  }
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
// Every control object by id: an event argument naming one ({"control_":
// id}) arrives as that control's object, and a drag event's map as the
// handler's DragEvent.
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
    if (a.containsKey("drag_")) return WrenchDrag_.event_(a)
    return a
  }
}
// What the drag and drop handlers receive (F17): an Event, the control it
// is raised on as its sender, with the drag's own members.
class DragEvent is Event {
  construct new_(kind, sender, x, y, state, paths) {
    super(sender, DragEvent.types_[kind], [])
    _kind = kind
    _sender = sender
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
  sender { _sender }
  type { DragEvent.types_[_kind] }
  static types_ { {"start": "DragStart", "over": "DragOver", "drop": "Drop", "end": "DragEnd"} }
  x { _x }
  y { _y }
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
  prevented_ { _prevented }
  dropped { _dropped }
  dropped_=(value) { _dropped = value }
  target { _target }
  target_=(value) { _target = value }
  toString { "%(type) from %(_sender)" }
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
    // A Click gets F11's Event (eventClassSource): one Event class.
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
    ...MENU_RUNTIME_PROPS.filter((p) => p.key !== "name").flatMap((p) => [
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
  listener_(event) { _listeners == null ? null : _listeners[event] }
  // on<Event>(handler): a function (a block) gets (sender, …the event's
  // arguments); a String names a method of the form, called the same way;
  // null goes back to the handler the designer gave it.
  on_(event, handler) {
    if (_listeners == null) _listeners = {}
    if (handler is Fn) {
      _listeners[event] = handler
      Host.callJSON("wrench.listen", [_id, event, true])
    } else if (handler is String || handler == null) {
      _listeners.remove(event)
      Host.callJSON("wrench.listen", [_id, event, handler])
    } else {
      Fiber.abort("on%(event) takes a function or a method name.")
    }
    return handler
  }
  // Take the control off its form. It keeps its properties and handlers,
  // and can be added again.
  remove() {
    Host.callJSON("wrench.place", [_id, null, null])
    _fid = null
  }
}`;

/** Each event's argument names, for Event to read them by name. */
function eventParams(): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const e of [...FORM_EVENTS, ...CONTROL_TYPES.flatMap((t) => t.events)])
    if (e.params.length && !out.has(e.name)) out.set(e.name, e.params);
  return out;
}

/** What a shared handler or an on<Event> closure receives: one Event.
 *  `sender` and `type` always; mouse events add x, y and button; key
 *  events add key, keyCode; both add shift, ctrl and alt as booleans (read
 *  from the event's Modifiers bits). Anything an event lacks is null. */
function eventClassSource(): string {
  const params = [...eventParams()]
    .map(([name, list]) => `${wrenString(name)}: [${list.map(wrenString).join(", ")}]`)
    .join(", ");
  return `class Event {
  construct new_(sender, type, args) {
    _sender = sender
    _type = type
    _values = {}
    var names = Event.params_(type)
    for (i in 0...names.count) _values[names[i]] = i < args.count ? args[i] : null
    // KeyDown and KeyUp carry the key's name after their own arguments.
    if (names.count < args.count && !_values.containsKey("key")) _values["key"] = args[names.count]
  }
  static params_(type) {
    var all = {${params}}
    return all.containsKey(type) ? all[type] : []
  }
  sender { _sender }
  type { _type }
  x { _values["x"] }
  y { _values["y"] }
  button { _values["button"] }
  key { _values["key"] }
  keyCode { _values["keyCode"] }
  shift { bit_(1) }
  ctrl { bit_(2) }
  alt { bit_(4) }
  bit_(n) {
    var bits = _values["shift"]
    return bits is Num && (bits / n).floor % 2 == 1
  }
  toString { "%(_type) from %(_sender)" }
}`;
}

/** The form base: its properties over the bridge, and VB6's lifecycle in
 *  Wren so Form_Load / Form_Unload run in place, inside show() and close(). */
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
    "  load() {",
    "    if (WrenchForms_.loaded_(_fid)) return",
    "    WrenchForms_.loaded_(_fid, true)",
    '    WrenchHost_.form_(_fid, "load")',
    '    WrenchHost_.raiseIn_(this, "Form_Load", [])',
    "  }",
    "  show() { show(false) }",
    "  show(modal) {",
    "    load()",
    // The form whose code asked owns a modal form's window (it sheets onto it).
    '    WrenchHost_.form_(_fid, "show", [modal == true, Me == null ? null : Me.fid_])',
    "    if (modal == true) WrenchHost_.loop_(this)",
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
    "  close() {",
    "    if (!WrenchForms_.loaded_(_fid)) return",
    '    WrenchHost_.raiseIn_(this, "Form_Unload", [])',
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
    "  raise_(method, args) { null }",
    "  toString { name }",
    "}",
  ].join("\n");
}

/** Form methods the prelude writes by hand (formSource). */
const FORM_LIFECYCLE: readonly string[] = [
  "show",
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
    // First: the bridge below assigns it.
    "var Me = null",
    // Before the host: DragEvent (declared there) is an Event.
    eventClassSource(),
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
    ...["Keys", "Modifiers", "Mouse", "Align"].map((name) => constantClass(library(name))),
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

/** One event: its handler on its own form, with Me set to that form. */
export function dispatchSource(
  formId: string,
  method: string,
  args: readonly unknown[] = [],
): string {
  return `WrenchHost_.dispatch_(${wrenString(formId)}, ${wrenString(method)}, [${args.map(wrenLiteral).join(", ")}])`;
}

/** How one control's event is handled at run time (runtime.ts decides). */
export type EventRoute =
  /** A default handler (`Button1_Click`): the event's own arguments. */
  | { readonly kind: "method"; readonly method: string }
  /** A method the event was handed to: one Event (`e.sender`, `e.x` …). */
  | {
      readonly kind: "shared";
      readonly method: string;
      readonly sender: string;
      readonly event: string;
    }
  /** A closure code gave with on<Event>: one Event, the same. */
  | { readonly kind: "listener"; readonly event: string; readonly sender: string };

/** The route as the prelude's `run_` takes it: [kind, method, sender id,
 *  event name]. */
export function routeTuple(
  route: EventRoute,
): [kind: string, name: string, sender: string | null, event: string | null] {
  switch (route.kind) {
    case "method":
      return ["method", route.method, null, null];
    case "shared":
      return ["shared", route.method, route.sender, route.event];
    case "listener":
      return ["listener", "", route.sender, route.event];
  }
}

/** One event through its route, on its own form. */
export function eventSource(
  formId: string,
  route: EventRoute,
  args: readonly unknown[] = [],
): string {
  if (route.kind === "method") return dispatchSource(formId, route.method, args);
  const [kind, name, sender, event] = routeTuple(route);
  return `WrenchHost_.run_(${wrenString(formId)}, ${wrenString(kind)}, ${wrenString(name)}, ${wrenString(sender!)}, ${wrenString(event!)}, [${args.map(wrenLiteral).join(", ")}])`;
}

/** A menu item picked on form `formId`: its closure, else `method` (the
 *  handler the host found on the item's form, or null). */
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

/** One of the user's own members on the form class, for `Me.`. */
export interface UserMember {
  readonly name: string;
  readonly kind: "method" | "getter" | "setter" | "static" | "constructor";
  readonly params: readonly string[];
}

/** `Me` (the form's members plus the user's own), every control and menu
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
      name: "Me",
      kind: "object",
      detail: "the running form",
      info: "The running form: its properties, methods, and the ones your code declares.",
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
