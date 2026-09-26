// Wrench run-time object model — pure Wren source generation, bun-tested as
// strings and executed against the real VM. No DOM/VFS at load.
//
// What the program sees is described once, as binding descriptors
// (model/*.ts): the Event family, Form, Menu, Program, Screen,
// PrintDocument and Printer. A control is not described here: it is its
// toolkit widget, a generated class (`import "gui/toolkit" for Button`), and
// the prelude only records which form each designer control belongs to
// (`WrenchForms_.control_`). `emitWren` turns the descriptors into Wren;
// runtime.ts and test-run.ts answer their host members through the
// generated dispatcher; completion and Help read the same descriptors
// (object-model.ts). What is left here is the glue no descriptor describes:
// the event loop's Wren side, the modal loop, one drag's state, the
// project's forms, and every control and menu item the designer drew.
//
// The prelude is LIBRARY code (createVM's `library` option): it compiles with
// the stdlib bootstrap, so a failure inside a generated setter is attributed
// to the library, never to a line of the user's code. It declares:
//
//   the descriptors' classes   emitted by sdk/wren/bindings/emit-wren.ts
//   class WrenchHost_          which form's event is running, the event and
//                              menu dispatchers, a block's delivery, the
//                              dialog message loop, placing a control
//   class WrenchForms_         every form instance by id, which are loaded,
//                              and the designer's controls and menu items
//   class WrenchForm_          Wrench's lifecycle around each form's toolkit
//                              Form (Form_Load / Form_Unload in the VM)
//   class WrenchDrag_          one drag's state (F17)
//   class Forms                one static getter per form: `Forms.Detail`
//   WrenchForms_.control_("c_9f2", "f_1")
//   WrenchForms_.keep_("m_3", Menu.new_("m_3", "fileOpen", "f_1"))
//
// Every form and menu item is registered with the bindings' `Refs_` under
// its host id, and a control is its widget's handle, so a ref the host
// sends back (an event's sender, `this.controls`, a Menu's items) is the
// same object code holds.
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
// modally and waits INSIDE the calling handler on one parked host call
// (wrench.modalWait, the bindings' park). While it waits the host answers
// that call early with each event for the dialog, as a run of the one held
// dispatcher block (WrenchHost_.dispatch_), which Callbacks_.resume_ runs in
// place before waiting again — the mechanism a script parked in any host
// call gets its widgets' blocks through. The event queue stays blocked
// behind the caller. It returns when the dialog unloads — with what it
// passed to close(result), or null when the user closed its window.

import type { FormDoc, MenuItemSpec } from "./form-model.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import type { EventSpec } from "./controls/types.ts";
import { dragEvents } from "./model/events.ts";
import { Form as FormDesc } from "../generated/gui/form/Form.ts";
import {
  FORM_OBJECT,
  unknownHandlers,
  type EventObject,
  type HandlerWarning,
} from "./code-model.ts";
import { emitWrenModule } from "../bindings/emit-wren.ts";
import { completionMembers, inheritedSignatures } from "../bindings/model.ts";
import { WRENCH_DESCRIPTORS } from "./model/index.ts";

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
  // default Name_Event). A control's or the form's event is its widget's
  // sample value (what an on<Event> block on the widget gets — the bindings
  // deliver those blocks), and a handler that takes two parameters gets
  // (sender, e) — one handler shared by several controls. A drag's is
  // Wrench's DragEvent. preventDefault() on a sample is recorded in the VM
  // (@wren-local) and reported here, after the handler.
  static run_(fid, method, arity, data) {
    var form = WrenchForms_.byId_(fid)
    if (data["press"] != null && pressPrevented_(data["press"])) return
    var sample = data["sample_"]
    var e = data.containsKey("drag_") ? WrenchDrag_.event_(data) : (sample != null && data["fields_"] != null ? Refs_.value(sample, data["fields_"]) : null)
    if (e is DragEvent && !WrenchDrag_.before_(e)) return
    var outer = enter_(fid)
    // (sender, e): a drag names its own sender (the target of a Drop).
    var sender = e is DragEvent ? e.sender : Refs_.get(data["sender"])
    form.raise_(method, arity >= 2 ? [sender, e] : [e])
    leave_(outer)
    if (e is DragEvent) WrenchDrag_.after_(e)
    if (sample != null && data["serial"] != null && e != null && e.preventDefaultCalled_) {
      prevent_(data["serial"], data["type"])
    }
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
  // dialog unloads. Each is [form, kind, …]: "event" [method, arity, listen, data];
  // "menu" [item, method]; "close" (a window's close button: that form
  // unloads); "block" ["fire", id, json] / ["release", id] (a block the host
  // calls back — a timer's tick — on its own form); "host" [step] (the
  // host's own work, kept in order with the events around it).
  // A dialog's wait: one host call (wrench.modalWait) parked until the
  // dialog unloads. While it waits the host answers it early with its
  // events — each a run of the dispatcher block below — so they run here,
  // inside the handler that called showDialog, and it waits again.
  static wait_(form) {
    Callbacks_.resume_(Host.callJSON("wrench.modalWait", form.fid_))
  }
  // The block the host hands a waiting dialog its entries through: an
  // event, a menu pick, a window's close, a held block or a host step.
  static listen_() {
    var id = Callbacks_.add(Fn.new {|ev| WrenchHost_.dispatch_(ev) }, null)
    Host.callJSON("wrench.dispatcher", id)
  }
  static dispatch_(ev) {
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
  // Put a control (a widget) on a form, in a container on it or — fid
  // null — on no form: this.add(c), this.add(c, box), this.remove(c).
  static place_(control, fid, container) {
    if (fid != null) WrenchForms_.ensure_(fid)
    Host.callJSON("wrench.place", [Refs_.ref(control), fid, Refs_.ref(container)])
    return control
  }
}
class WrenchForms_ {
  // The designer's menu items by id, and each designed control's form: a
  // form's run class answers each one's getter from here. A control is its
  // widget, which the host builds when the form loads: the getter loads the
  // form, then asks for it once per load.
  static keep_(id, object) {
    if (__own == null) __own = {}
    __own[id] = object
  }
  static control_(id, fid) {
    if (__formOf == null) __formOf = {}
    __formOf[id] = fid
  }
  static own_(id) {
    if (__own == null) __own = {}
    var fid = __formOf == null ? null : __formOf[id]
    if (fid == null) return __own[id]
    ensure_(fid)
    if (__own[id] == null) __own[id] = Refs_.get(Host.callJSON("wrench.control", id))
    return __own[id]
  }
  // A form's run instance, by its designer id; it adopts the toolkit Form
  // the host made for it (a fresh one after every unload).
  static add_(fid, form) {
    if (__byId == null) __byId = {}
    if (__loaded == null) __loaded = {}
    __byId[fid] = form
    form.bind_(fid)
    form.init_(Host.callJSON("wrench.formRef", fid))
  }
  static byId_(fid) { __byId[fid] }
  static loaded_(fid) { __loaded != null && __loaded.containsKey(fid) }
  static loaded_(fid, on) {
    if (on) {
      __loaded[fid] = true
    } else {
      __loaded.remove(fid)
      // Loaded again, the form builds new widgets.
      if (__formOf != null) {
        for (id in __formOf.keys) {
          if (__formOf[id] == fid && __own != null) __own.remove(id)
        }
      }
    }
  }
  static ensure_(fid) {
    // A control made with new() and not yet added belongs to no form.
    if (fid != null && !loaded_(fid)) byId_(fid).load()
  }
}
// Wrench's lifecycle around the toolkit Form each designed form is (its run
// class's show, showDialog, load, hide and close call these): Form_Load(arg)
// runs here, in the VM, before the host shows the window; Form_Unload before
// it goes. A dialog waits on the parked call (WrenchHost_.wait_).
class WrenchForm_ {
  static load_(form, arg) {
    var fid = form.fid_
    if (WrenchForms_.loaded_(fid)) return
    WrenchForms_.loaded_(fid, true)
    WrenchHost_.form_(fid, "load")
    var outer = WrenchHost_.enter_(fid)
    form.raise_("Form_Load", [arg])
    WrenchHost_.leave_(outer)
  }
  static show_(form) {
    load_(form, null)
    WrenchHost_.form_(form.fid_, "show", [false, WrenchHost_.current_])
  }
  static showDialog_(form, arg) {
    var fid = form.fid_
    if (WrenchForms_.loaded_(fid)) {
      Fiber.abort("%(form) is already loaded: close() it before showDialog(), which loads it fresh.")
    }
    form.result_ = null
    load_(form, arg)
    // A dialog that closed itself in Form_Load never shows.
    if (WrenchForms_.loaded_(fid)) {
      WrenchHost_.form_(fid, "show", [true, WrenchHost_.current_])
      WrenchHost_.wait_(form)
    }
    var result = form.result_
    form.result_ = null
    return result
  }
  static hide_(form) {
    load_(form, null)
    WrenchHost_.form_(form.fid_, "hide")
  }
  static close_(form, result) {
    var fid = form.fid_
    if (!WrenchForms_.loaded_(fid)) return
    form.result_ = result
    var outer = WrenchHost_.enter_(fid)
    form.raise_("Form_Unload", [null])
    WrenchHost_.leave_(outer)
    WrenchForms_.loaded_(fid, false)
    WrenchHost_.form_(fid, "unload")
    // Its window is gone; a later load shows a fresh one.
    form.init_(Host.callJSON("wrench.formRef", fid))
  }
  // this.controls (name null) and this.group(name): refs, in Tab order.
  static group_(fid, name) {
    WrenchForms_.ensure_(fid)
    return Host.callJSON("wrench.group", [fid, name]).map {|r| Refs_.get(r) }.toList
  }
  static popup_(fid, menu, x, y) {
    var refs = menu is List ? menu.map {|m| Refs_.ref(m) }.toList : Refs_.ref(menu)
    Host.callJSON("wrench.popup", [fid, refs, x, y])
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
  static key_(e) { e.sender is Refs_.cls("Form") ? "form " + e.sender.fid_ : e.sender.id_ }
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
  // The program's own module ("main"): the Wren classes of other modules
  // its descriptors name (Font) are loaded by a plain `import`, never bound
  // into the program's scope.
  descriptorSource ??= emitWrenModule(WRENCH_DESCRIPTORS, "main");
  const parts = [
    "// Wrench run-time object model (generated).",
    descriptorSource,
    HOST_SOURCE,
    formsClass(forms),
    ...forms.flatMap((f) =>
      f.controls.map((c) => `WrenchForms_.control_(${wrenString(c.id)}, ${wrenString(f.id)})`),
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
  "WrenchForms_",
  "WrenchForm_",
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
 *  form's handler set changes. It also carries Wrench's lifecycle around the
 *  toolkit Form it adopts (FORM_RUN_MEMBERS). */
export function bootClassSource(form: BootForm): string {
  const runClass = runClassName(form.name);
  const lines = [
    `class ${runClass} is ${form.name} {`,
    `  construct new() {${form.userConstructor ? " super() " : ""}}`,
    ...FORM_RUN_MEMBERS.map((m) => `  ${m.replace("NAME", wrenString(form.name))}`),
    ...form.objects.map((o) => `  ${o.name} { WrenchForms_.own_(${wrenString(o.id)}) }`),
  ];
  // The form's handlers by name (the toolkit Form has none of its own).
  lines.push("  raise_(method, args) {");
  for (const h of form.handlers) {
    const args = Array.from({ length: h.arity }, (_, i) => `args.count > ${i} ? args[${i}] : null`);
    // `this.` is required: a capitalised bare name (`Form_Load`) is a
    // module variable.
    lines.push(
      `    if (method == ${wrenString(h.method)}) return this.${h.method}(${args.join(", ")})`,
    );
  }
  lines.push("    return null", "  }");
  lines.push("}");
  return lines.join("\n");
}

/** Every form's run class, and one instance of each, registered by id. No
 *  form is loaded yet: that is the startup's (or code's) show(). */
export function bootSource(forms: readonly BootForm[]): string {
  return [
    ...forms.map((f) => bootClassSource(f)),
    ...forms.map((f) => `WrenchForms_.add_(${wrenString(f.id)}, ${f.name}__Run_.new())`),
    "WrenchHost_.listen_()",
  ].join("\n");
}

/** The startup object: show a form (by id), or run `Main.run()`. */
export function startSource(startup: { readonly form: string } | "main"): string {
  return startup === "main"
    ? "Main.run()"
    : `WrenchForms_.byId_(${wrenString(startup.form)}).show()`;
}

/** How one event is handled at run time (runtime.ts decides): the form's
 *  method for it. (An on<Event> block is the widget's own, delivered by the
 *  bindings, so it needs no route.) */
export interface EventRoute {
  /** The designer's handler (Properties ▸ Events), else the default
   *  `<Name>_<Event>`. */
  readonly method: string;
  /** How many parameters the method declares: two get (sender, e). */
  readonly arity: number;
  /** The control it happened to — its widget's handle ref (plain data, so
   *  it survives the JSON a waiting dialog receives its events through);
   *  null for the form itself. */
  readonly sender: ObjectRef | null;
}

export type MouseButtonName = "left" | "right" | "middle";

/** A pointer report's fields, as a MouseSample carries them. `serial`
 *  names a press whose preventDefault() stops its click. */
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

/** A control's event: its widget's sample value class and fields (what an
 *  on<Event> block on the widget gets), null fields for an event that
 *  carries nothing. `serial` names a held key or a press whose
 *  preventDefault() the host must hear; `press` ties a Click to its press. */
export interface SampleEventData {
  readonly type: string;
  readonly sample_: string;
  readonly fields_: unknown;
  readonly serial?: number;
  readonly press?: number;
  readonly sender?: ObjectRef;
}

/** An event that carries nothing but its type (a press may be named, so a
 *  MouseDown's preventDefault() can stop its Click). */
export interface PlainEventData {
  readonly type: string;
  readonly press?: number;
  /** Who it happened to (eventSource adds it from the route). */
  readonly sender?: ObjectRef;
}

/** One event as the host hands it to the Wren side. */
export type EventData = PlainEventData | SampleEventData | DragArg;

/** The data the Wren side makes the Event of: what the host measured, and
 *  the sender (a drag names its own). */
function withSender(formId: string, route: EventRoute, data: EventData): EventData {
  if ("drag_" in data) return data;
  return { ...data, sender: route.sender ?? formArg(formId) };
}

/** A waiting dialog's entry for one event: [form, "event", method, arity,
 *  data] (the prelude's dispatch_). */
export function eventTuple(
  formId: string,
  route: EventRoute,
  data: EventData,
): [string, "event", string, number, EventData] {
  return [formId, "event", route.method, route.arity, withSender(formId, route, data)];
}

/** One event through its route, on its own form. */
export function eventSource(formId: string, route: EventRoute, data: EventData): string {
  return `WrenchHost_.run_(${wrenString(formId)}, ${wrenString(route.method)}, ${route.arity}, ${wrenLiteral(withSender(formId, route, data))})`;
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

/** The form's events as handler rows (Form_Load(), Form_KeyDown(e)). */
/** A form's events: what its handlers are named for (Form_Load …), the
 *  sample value its `e` is (its window's, as a control's is its widget's;
 *  null: none), and what a stub declares. Load and Unload are Wrench's
 *  lifecycle: Form_Load(arg) gets showDialog's argument. */
export const FORM_EVENTS: readonly (EventSpec & { readonly sample: string | null })[] = [
  {
    name: "Load",
    params: [],
    sample: null,
    description:
      "The form is loading; set it up here. A dialog's Form_Load(arg) gets what showDialog(arg) was given.",
  },
  {
    name: "Unload",
    params: [],
    sample: null,
    description: "The form is closing (close(), or the user closed its window).",
  },
  {
    name: "Resize",
    params: [],
    sample: "WidgetResizeEvent",
    description:
      "The form's client area changed size: when it first shows, when the user resizes its window, or when code sets its width or height. Anchored controls have already moved.",
  },
  {
    name: "Click",
    params: [],
    sample: "PressSample",
    description: "The user clicked the form (not a control).",
  },
  {
    name: "DoubleClick",
    params: [],
    sample: "PressSample",
    description: "The user double-clicked the form.",
  },
  {
    name: "KeyDown",
    params: ["e"],
    sample: "KeySample",
    description:
      'A key went down anywhere in the form\'s window (after the focused control heard it): e.key, e.ctrl … A shortcut: if (e.ctrl && e.key == "s") { e.preventDefault() … }.',
  },
  {
    name: "KeyUp",
    params: ["e"],
    sample: "KeySample",
    description: "A key came up anywhere in the form's window.",
  },
  {
    name: "MouseDown",
    params: ["e"],
    sample: "MouseSample",
    description: "A mouse button went down over the form: e.button, e.x, e.y.",
  },
  {
    name: "MouseUp",
    params: ["e"],
    sample: "MouseSample",
    description: "A mouse button came up over the form.",
  },
  {
    name: "MouseMove",
    params: ["e"],
    sample: "MouseSample",
    description: "The pointer moved over the form: e.x, e.y, e.buttons.",
  },
  ...Object.entries(dragEvents("form")).map(([name, e]) => ({
    name,
    params: Object.keys(e.args),
    description: e.description,
    sample: null,
  })),
];

/** What every form's run class adds to the toolkit Form it adopts: its
 *  designer id, Wrench's lifecycle (WrenchForm_), and the form-level members
 *  that are Wrench's until they are toolkit API — the controls and Groups
 *  (the designer's), popup (Menu) and printForm (Print Setup's page). */
const FORM_RUN_MEMBERS = [
  "bind_(fid) {",
  "    _fid = fid",
  "    Refs_.add(fid, this)",
  "  }",
  "fid_ { _fid }",
  "result_ { _result }",
  "result_=(value) { _result = value }",
  "toString { NAME }",
  "isLoaded() { WrenchForms_.loaded_(_fid) }",
  // Whether its window is showing; setting it shows or hides the form.
  'visible { WrenchForms_.loaded_(_fid) && WrenchHost_.form_(_fid, "visible") }',
  "visible=(value) { value ? show() : hide() }",
  "load() { WrenchForm_.load_(this, null) }",
  "show() { WrenchForm_.show_(this) }",
  "showDialog() { WrenchForm_.showDialog_(this, null) }",
  "showDialog(arg) { WrenchForm_.showDialog_(this, arg) }",
  "hide() { WrenchForm_.hide_(this) }",
  "close() { WrenchForm_.close_(this, null) }",
  "close(result) { WrenchForm_.close_(this, result) }",
  "controls { WrenchForm_.group_(_fid, null) }",
  "group(name) { WrenchForm_.group_(_fid, name) }",
  "add(control) { WrenchHost_.place_(control, _fid, null) }",
  "add(control, container) { WrenchHost_.place_(control, _fid, container) }",
  "remove(control) { WrenchHost_.place_(control, null, null) }",
  'printForm() { Host.callJSON("wrench.printForm", _fid) }',
  "popup(menu) { WrenchForm_.popup_(_fid, menu, null, null) }",
  "popup(menu, x) { WrenchForm_.popup_(_fid, menu, x, null) }",
  "popup(menu, x, y) { WrenchForm_.popup_(_fid, menu, x, y) }",
];

/** Every event name any object has (the form's, every control type's, a
 *  menu item's Click). */
const EVENT_NAMES: ReadonlySet<string> = new Set([
  ...FORM_EVENTS.map((e) => e.name),
  ...CONTROL_TYPES.flatMap((t) => t.events.map((e) => e.name)),
  "Click",
]);

/** One form's handler-shaped methods that never run (M1.1's live warning),
 *  at places in its own code. Methods a control's Events row or a menu
 *  item's Handler names are in use, whatever they are called. The language
 *  service reports them (Wrench's provider hands them in); its own rules
 *  catch a misspelt control and a member a control hides. */
export function unreachableHandlers(form: {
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

/** What every form answers on `this`: Form's members and Object's. A
 *  control named one would hide it (the run class's getter wins). */
export const FORM_MEMBER_NAMES: ReadonlySet<string> = new Set([
  ...completionMembers(inheritedSignatures(FormDesc)).map((m) => m.name),
  ...FORM_RUN_MEMBERS.map((m) => /^[a-z]\w*/i.exec(m)?.[0] ?? "").filter(
    (n) => n && !n.endsWith("_"),
  ),
  "type",
  "toString",
]);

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
