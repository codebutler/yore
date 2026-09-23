// Wrench run-time object model — pure Wren source generation, bun-tested as
// strings and executed against the real VM. No DOM/VFS at load.
//
// What the program sees is described once, as binding descriptors
// (model/*.ts and each control module's class): the Event family, Control
// and VisualControl, one class per control type, Form, Menu, Program,
// Screen, Color, Align, PrintDocument and Printer. `emitWren` turns them
// into Wren; runtime.ts and test-run.ts answer their host members through
// the generated dispatcher; completion, Help and the Properties window read
// the same descriptors (object-model.ts, this module's completionSymbols,
// controls/types.ts). What is left here is the glue no descriptor
// describes: the event loop's Wren side, the modal loop, the live items
// sequence, one drag's state, the project's forms, and every control and
// menu item the designer drew.
//
// The prelude is LIBRARY code (createVM's `library` option): it compiles with
// the stdlib bootstrap, so a failure inside a generated setter is attributed
// to the library, never to a line of the user's code. It declares:
//
//   the descriptors' classes   emitted by js/wren/bindings/emit-wren.ts
//   class WrenchHost_          which form's event is running, the event and
//                              menu dispatchers, a block's delivery, the
//                              dialog message loop, placing a control
//   class WrenchItems_         a list's live items (over its listOp_)
//   class WrenchForms_         every form instance by id, which are loaded,
//                              and the designer's controls and menu items
//   class WrenchListeners_     on<Event> blocks of a control or form
//   class WrenchDrag_          one drag's state (F17)
//   class Forms                one static getter per form: `Forms.Detail`
//   WrenchForms_.keep_("c_9f2", Button.new_("c_9f2").bind_("button1", "f_1"))
//   WrenchForms_.keep_("m_3", Menu.new_("m_3", "fileOpen", "f_1"))
//
// Every control, form and menu item is registered with the bindings'
// `Refs_` under its host id, so a handle the host sends back (an event's
// sender, `this.controls`, a Menu's items) is the same object code holds.
//
// A project is ONE Wren module (the VM's shim has no module loader), but
// controls and menu items belong to their form (M2): each is a GETTER on the
// form's run class (bootClassSource: `button1 { WrenchForms_.own_("c_9f2") }`).
// Inside a method Wren compiles a lowercase bare name to a send to `this`,
// so the form's own code says `button1.text`; anything else says
// `Forms.Main.button1`. Two forms may each have a `button1`.
// Statics are not inherited, so a user's `Detail.show()` cannot exist and
// `Forms.Detail` is the form.
// Constructors are not inherited, so each form class is instantiated through
// a subclass the boot source declares after the user's text: the text itself
// runs unmodified and keeps its real line numbers. That subclass also carries
// `raise_`, the one Wren-side dispatcher by method name.
//
// Events (M1): every handler gets ONE argument, an Event (`e.sender`, `e.type`,
// and for key and mouse events `e.key`, `e.button`, `e.x`, the modifiers and
// `e.preventDefault()`); a handler that declares no parameter just ignores
// it. An event runs the form's method for it — the one the designer picked
// in Events, else the default `button1_Click` — and then a closure code gave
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

import type {
  CodeEditorCompletionMember,
  CodeEditorCompletionScope,
} from "../../sdk/gui/toolkit.ts";
import type { FormDoc, MenuItemSpec } from "./form-model.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import { eventSpecs } from "./controls/types.ts";
import {
  FORM_OBJECT,
  findClass,
  handlerName,
  outline,
  unknownHandlers,
  unknownSends,
  type EventObject,
  type HandlerWarning,
} from "./code-model.ts";
import { emitWren } from "../wren/bindings/emit-wren.ts";
import { completionMembers, inheritedSignatures } from "../wren/bindings/model.ts";
import { bindingSignatures } from "../wren/bindings/signatures.ts";
import { WRENCH_DESCRIPTORS } from "./model/index.ts";
import { Form } from "./model/form.ts";
import { Menu } from "./model/menu.ts";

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

/** A handle ref, as the bindings send one (`Refs_.get` takes it): the Wren
 *  object the host id names. Every Wrench object is registered under its id,
 *  so the class name is for reading only. */
export interface ObjectRef {
  readonly __ref: readonly [string, string];
}

/** An event argument naming a control. Plain data, so it survives the JSON
 *  a modal form's loop receives its events through. */
export function controlArg(id: string): ObjectRef {
  return { __ref: ["Control", id] };
}

/** An event argument naming a form (an event's sender, a drop's target). */
export function formArg(id: string): ObjectRef {
  return { __ref: ["Form", id] };
}

/** One drag and drop event (F17), as the host sends it: the Wren side turns
 *  it into the handler's DragEvent, whose sender is the source (DragStart,
 *  DragEnd) or the target (DragOver, Drop). `serial` is one per drag — the
 *  data DragStart set and what DragOver accepted belong to it. */
export interface DragArg {
  readonly drag_: "start" | "over" | "drop" | "end";
  readonly serial: number;
  readonly source: ObjectRef | null;
  readonly target: ObjectRef | null;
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

const HOST_SOURCE = `class WrenchHost_ {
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
  // gave the sender. Both get the same Event, made from what the host sent
  // (its sender a ref; a drag's, the drag's own).
  static run_(fid, method, listen, data) {
    var form = WrenchForms_.byId_(fid)
    if (data["press"] != null && pressPrevented_(data["press"])) return
    var e = data.containsKey("drag_") ? WrenchDrag_.event_(data) : Event.of_(data)
    if (e is DragEvent && !WrenchDrag_.before_(e)) return
    var outer = enter_(fid)
    if (method != null) form.raise_(method, [e])
    if (listen) {
      var fn = e.sender.listener_(e.type)
      if (fn != null) fn.call(e)
    }
    leave_(outer)
    if (e is DragEvent) WrenchDrag_.after_(e)
  }
  // A menu item was picked on form fid: the named handler the host found
  // (null: none), then the item's closure. Both get one Event whose sender
  // is the item.
  static menuClick_(fid, id, method) {
    var item = Refs_.get({"__ref": ["Menu", id]})
    var form = WrenchForms_.byId_(fid)
    var e = Event.on_(item, "Click")
    var outer = enter_(fid)
    if (method != null) form.raise_(method, [e])
    if (item.onClick_ != null) item.onClick_.call(e)
    leave_(outer)
  }
  // The host calls a block back (a timer's tick) on the form it belongs to
  // (fid null: none), or lets it go.
  static block_(fid, op, id, json) {
    var outer = enter_(fid)
    if (op == "fire") {
      Callbacks_.fire(id, json)
    } else {
      Callbacks_.release(id)
    }
    leave_(outer)
  }
  // A dialog's message loop: runs every event the host hands it until the
  // dialog unloads. Each is [form, kind, …]: "event" [method, listen, data];
  // "menu" [item, method]; "close" (a window's close button: that form
  // unloads); "block" ["fire", id, json] / ["release", id] (a block the host
  // calls back — a timer's tick — on its own form); "host" [step] (the
  // host's own work, kept in order with the events around it).
  static loop_(form) {
    while (true) {
      var ev = Host.callJSON("wrench.modalWait", form.fid_)
      if (ev == null) return
      var kind = ev[1]
      if (kind == "event") {
        run_(ev[0], ev[2], ev[3], ev[4])
      } else if (kind == "menu") {
        menuClick_(ev[0], ev[2], ev[3])
      } else if (kind == "close") {
        WrenchForms_.byId_(ev[0]).close()
      } else if (kind == "block") {
        block_(ev[0], ev[2], ev[3], ev[4])
      } else if (kind == "host") {
        Host.callJSON("wrench.hostStep", ev[2])
      }
    }
  }
  // Put a control on a form (or in its container), from this.add / group1.add.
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
    control.listOp_("items.replace", [list])
  }
  op_(name, args) { _c.listOp_(name, args) }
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
  // The designer's controls and menu items by id: a form's run class
  // answers each one's getter from here.
  static keep_(id, object) {
    if (__own == null) __own = {}
    __own[id] = object
  }
  static own_(id) { __own[id] }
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
}
// One drag's state, by its serial: what it carries (the dragged control,
// unless DragStart set other data), the targets whose DragOver did not
// accept it, and where it was dropped. A Drop on such a target never runs;
// DragEnd reads whether (and where) a Drop ran.
class WrenchDrag_ {
  static types_ { {"start": "DragStart", "over": "DragOver", "drop": "Drop", "end": "DragEnd"} }
  static event_(m) {
    if (m["serial"] != __serial) {
      __serial = m["serial"]
      __data = Refs_.maybe(m["source"])
      __refused = {}
      __dropped = false
      __target = null
    }
    var kind = m["drag_"]
    var on = kind == "start" || kind == "end" ? m["source"] : m["target"]
    var e = DragEvent.fromMap_({"type": types_[kind], "sender": on, "x": m["x"], "y": m["y"], "state": m["state"], "paths": m["paths"]}).bind_()
    e.data = m["paths"] != null ? m["paths"] : __data
    if (kind == "end") {
      e.dropped_ = __dropped
      e.target_ = __target
    }
    if (kind == "drop") e.target_ = e.sender
    return e
  }
  static key_(e) { e.sender is Form ? "form " + e.sender.fid_ : e.sender.id_ }
  static before_(e) { e.type != "Drop" || __refused[key_(e)] != true }
  static after_(e) {
    if (e.type == "DragStart") {
      __data = e.data
      if (e.defaultPrevented) Host.callJSON("wrench.dragCancel", [__serial])
    } else if (e.type == "DragOver" && e.state != "leave") {
      __refused[key_(e)] = !e.accepted_
      Host.callJSON("wrench.dragAccept", [__serial, e.accepted_])
    } else if (e.type == "Drop") {
      __dropped = true
      __target = e.sender
    }
  }
}`;

/** `Forms.<Name>` — each form of the project, by its class name. */
function formsClass(forms: readonly PreludeForm[]): string {
  return [
    "class Forms {",
    ...forms.map((f) => `  static ${f.name} { WrenchForms_.byId_(${wrenString(f.id)}) }`),
    "}",
  ].join("\n");
}

/** The Wren the descriptors emit: the same for every project. */
let descriptorSource: string | null = null;

/** The whole prelude for a project's forms. Every registry type gets its
 *  class, used or not, so `is TextBox` checks work whatever is on a form. */
export function preludeSource(forms: readonly PreludeForm[]): string {
  descriptorSource ??= emitWren(WRENCH_DESCRIPTORS);
  const parts = [
    "// Wrench run-time object model (generated).",
    descriptorSource,
    HOST_SOURCE,
    formsClass(forms),
    ...forms.flatMap((f) =>
      f.controls.map(
        (c) =>
          `WrenchForms_.keep_(${wrenString(c.id)}, ${controlType(c.type).label}.new_(${wrenString(c.id)}).bind_(${wrenString(c.name)}, ${wrenString(f.id)}))`,
      ),
    ),
    ...forms.flatMap((f) =>
      menuObjects(f.menus).map(
        (m) =>
          `WrenchForms_.keep_(${wrenString(m.id)}, Menu.new_(${wrenString(m.id)}, ${wrenString(m.name)}, ${wrenString(f.id)}))`,
      ),
    ),
  ];
  return parts.join("\n") + "\n";
}

/** Every class the prelude declares: reserved, so no control is named one. */
export const PRELUDE_CLASS_NAMES: readonly string[] = [
  ...WRENCH_DESCRIPTORS.map((d) => d.name),
  "WrenchHost_",
  "WrenchItems_",
  "WrenchItemsWalk_",
  "WrenchForms_",
  "WrenchListeners_",
  "WrenchDrag_",
  "Forms",
];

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
  /** The form's controls and named menu items: one getter each. */
  readonly objects: readonly { readonly id: string; readonly name: string }[];
}

/** A form's controls and named menu items, as its run class's getters. */
export function formObjects(form: {
  readonly controls: readonly { readonly id: string; readonly name: string }[];
  readonly menus?: readonly MenuItemSpec[];
}): { id: string; name: string }[] {
  return [
    ...form.controls.map((c) => ({ id: c.id, name: c.name })),
    ...menuObjects(form.menus).map((m) => ({ id: m.id, name: m.name })),
  ];
}

/** The boot subclass's name. */
export function runClassName(formName: string): string {
  return `${formName}__Run_`;
}

/** One form's run class, declared AFTER the user's text so the text runs as
 *  written; `super()` runs the user's own `construct new()` when there is
 *  one. It has a getter per control and menu item (`button1`), so the form's
 *  code reaches them as members of `this`. `raise_` dispatches by name to
 *  the handlers that exist, passing the first `arity` arguments (null past
 *  the event's own). Edit and Continue re-swaps it (WrenVM.hotSwap) when the
 *  form's handler set changes, with `alwaysRaise` so a later swap with no
 *  handlers never removes raise_. */
export function bootClassSource(form: BootForm, alwaysRaise = false): string {
  const runClass = runClassName(form.name);
  const lines = [
    `class ${runClass} is ${form.name} {`,
    `  construct new() {${form.userConstructor ? " super() " : ""}}`,
    ...form.objects.map((o) => `  ${o.name} { WrenchForms_.own_(${wrenString(o.id)}) }`),
  ];
  if (form.handlers.length || alwaysRaise) {
    lines.push("  raise_(method, args) {");
    for (const h of form.handlers) {
      const args = Array.from(
        { length: h.arity },
        (_, i) => `args.count > ${i} ? args[${i}] : null`,
      );
      // `this.` is required: a capitalised bare name (`Form_Load`) is a
      // module variable.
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
  readonly sender?: ObjectRef;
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
  readonly sender?: ObjectRef;
}

/** Any other event: its type; a Click or DblClick names the press that
 *  made it, so a MouseDown's preventDefault() can stop it. */
export interface PlainEventData {
  readonly type: string;
  readonly press?: number;
  /** Who it happened to (eventSource adds it from the route). */
  readonly sender?: ObjectRef;
}

/** One event as the host hands it to the Wren side. */
export type EventData = PlainEventData | KeyEventData | MouseEventData | DragArg;

/** The data the Wren side makes the Event of: what the host measured, and
 *  the sender (a drag names its own). */
function withSender(formId: string, route: EventRoute, data: EventData): EventData {
  if ("drag_" in data) return data;
  return { ...data, sender: route.sender === null ? formArg(formId) : controlArg(route.sender) };
}

/** A dialog's message-loop entry for one event: [form, "event", method,
 *  listen, data] (the prelude's loop_). */
export function eventTuple(
  formId: string,
  route: EventRoute,
  data: EventData,
): [string, "event", string | null, boolean, EventData] {
  return [formId, "event", route.method, route.listen, withSender(formId, route, data)];
}

/** One event through its route, on its own form. */
export function eventSource(formId: string, route: EventRoute, data: EventData): string {
  const method = route.method === null ? "null" : wrenString(route.method);
  return `WrenchHost_.run_(${wrenString(formId)}, ${method}, ${route.listen}, ${wrenLiteral(withSender(formId, route, data))})`;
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

// ── Completion scope (the same descriptors, as editor data) ────────────────

/** One of the user's own members on the form class, for `this.`. */
export interface UserMember {
  readonly name: string;
  readonly kind: "method" | "getter" | "setter" | "static" | "constructor";
  readonly params: readonly string[];
}

const isControlClass = (name: string) => CONTROL_TYPES.some((t) => t.desc.name === name);

/** The form being edited, as completion needs it. */
export interface CompletionForm {
  readonly controls: readonly PreludeControl[];
  readonly menus?: readonly MenuItemSpec[];
}

/** A form's controls and menu items as members of the form (`this.button1`,
 *  `Forms.Main.button1`). */
function objectMembers(form: CompletionForm): CodeEditorCompletionMember[] {
  return [
    ...form.controls.map((c) => {
      const desc = controlType(c.type).desc;
      return {
        name: c.name,
        kind: "property" as const,
        detail: `${c.name}: ${desc.name}`,
        info: desc.description,
      };
    }),
    ...menuObjects(form.menus).map((m) => ({
      name: m.name,
      kind: "property" as const,
      detail: `${m.name}: Menu`,
      info: `A menu item of the form's titlebar menu (${m.text.replace(/&/g, "")}).`,
    })),
  ];
}

/** Completion for one file. `here` is the form being edited (null: a
 *  module): `this` is it — the form's members, its controls and menu items
 *  (M2: they are the form's), and the user's own — and each of its controls
 *  and items is a bare word too, with a handler-name row per event. Every
 *  form is `Forms.<Name>`, and `<Name>.` lists that form's members and
 *  controls (so `Forms.Main.button1` completes). Then the library classes.
 *  The caller merges the stdlib scope in. */
export function completionSymbols(
  here: CompletionForm | null,
  userMembers: readonly UserMember[] = [],
  forms: readonly PreludeForm[] = [],
): CodeEditorCompletionScope["symbols"] {
  const own = userMembers
    .filter((m) => m.kind === "method" || m.kind === "getter")
    .map((m) => ({
      name: m.name,
      kind: m.kind === "method" ? ("method" as const) : ("property" as const),
      detail: m.kind === "method" ? `${m.name}(${m.params.join(", ")})` : m.name,
      info: "Declared in this form's code.",
    }));
  const form = completionMembers(inheritedSignatures(Form));
  const merged = (...lists: (readonly CodeEditorCompletionMember[])[]) => {
    const seen = new Set<string>();
    return lists.flat().filter((m) => !seen.has(m.name) && seen.add(m.name));
  };
  const handlers = (here ? eventObjects(here.controls, here.menus) : []).flatMap((o) =>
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
  const instance = (desc: Parameters<typeof inheritedSignatures>[0]) =>
    completionMembers(inheritedSignatures(desc).filter((s) => s.kind !== "constructor"));
  // The library: every class a program names itself (not Form, the control
  // bases or the control types, which have rows of their own).
  const library = WRENCH_DESCRIPTORS.filter(
    (d) =>
      d !== Form && d.name !== "Control" && d.name !== "VisualControl" && !isControlClass(d.name),
  );
  return [
    ...(here
      ? [
          {
            name: "this",
            kind: "object" as const,
            detail: "this form",
            info: "The form whose code this is: its properties, methods, controls, and the members your code declares.",
            members: merged(objectMembers(here), form, own),
          },
        ]
      : []),
    ...(forms.length
      ? [
          {
            name: "Forms",
            kind: "class" as const,
            detail: "Forms",
            info: "Every form of the project by name: Forms.Detail.show(), Forms.Detail.button1.",
            members: forms.map((f) => ({
              name: f.name,
              kind: "property" as const,
              detail: f.name,
              info: `The form ${f.name}. Reading it (or anything on it) loads the form.`,
            })),
          },
          ...forms.map((f) => ({
            name: f.name,
            kind: "object" as const,
            detail: `Forms.${f.name}`,
            info: `The form ${f.name}: its properties, methods, controls and menu items.`,
            members: merged(objectMembers(f), form),
          })),
        ]
      : []),
    ...(here?.controls ?? []).map((c) => {
      const desc = controlType(c.type).desc;
      return {
        name: c.name,
        kind: "object" as const,
        detail: desc.name,
        info: desc.description,
        members: instance(desc),
      };
    }),
    ...menuObjects(here?.menus).map((m) => ({
      name: m.name,
      kind: "object" as const,
      detail: "Menu",
      info: `A menu item of the form's titlebar menu. Its Click handler is ${m.name}_Click(e) — e.sender is the item — or the method named in its Handler property.`,
      members: instance(Menu),
    })),
    ...library.map((desc) => ({
      name: desc.name,
      kind: "class" as const,
      detail: desc.name,
      info: desc.description,
      members: completionMembers(
        desc.kind === "service" ? bindingSignatures(desc) : inheritedSignatures(desc),
      ),
    })),
    ...handlers,
    // Button.new() — every control type makes controls at run time.
    ...CONTROL_TYPES.map((t) => ({
      name: t.label,
      kind: "class" as const,
      detail: t.label,
      info: `The ${t.label} class: ${t.label}.new() makes one at run time; this.add(it) puts it on the form.`,
      members: completionMembers(bindingSignatures(t.desc).filter((s) => s.kind === "constructor")),
    })),
  ];
}

/** The form's events as handler rows (Form_Load(), Form_KeyDown(e)). */
export const FORM_EVENTS = eventSpecs(Form);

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
  return [
    ...unknownHandlers(form.code, form.name, objects, EVENT_NAMES, assigned),
    ...hiddenMembers(form),
    ...unknownSends(
      form.code,
      form.name,
      new Set([
        ...FORM_MEMBER_NAMES,
        ...formObjects(form).map((o) => o.name),
        ...(findClass(outline(form.code), form.name)?.members ?? []).map((m) =>
          m.name.replace(/=$/, ""),
        ),
      ]),
    ),
  ].sort((a, b) => a.line - b.line);
}

/** What every form answers on `this`: Form's members and Object's. A
 *  control named one would hide it (the run class's getter wins). */
export const FORM_MEMBER_NAMES: ReadonlySet<string> = new Set([
  ...completionMembers(inheritedSignatures(Form)).map((m) => m.name),
  "type",
  "toString",
]);

/** Members of the form's class named like one of its controls or menu items:
 *  the run class's getter for the control wins, so the member never runs. */
function hiddenMembers(form: {
  readonly name: string;
  readonly code: string;
  readonly controls: readonly PreludeControl[];
  readonly menus?: readonly MenuItemSpec[];
}): HandlerWarning[] {
  const cls = findClass(outline(form.code), form.name);
  if (!cls) return [];
  const controls = new Set(form.controls.map((c) => c.name));
  const items = new Set(menuObjects(form.menus).map((m) => m.name));
  return cls.members.flatMap((m) => {
    if (m.kind === "static" || m.kind === "constructor") return [];
    const name = m.name.replace(/=$/, "");
    const what = controls.has(name) ? "a control" : items.has(name) ? "a menu item" : null;
    if (!what) return [];
    return [
      {
        line: m.startLine,
        message: `${name} is ${what} on ${form.name}; this member is hidden by it and never runs.`,
      },
    ];
  });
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
      .map((m) => ({ name: m.name, events: ["Click"], params: { Click: ["e"] } })),
  ];
}
