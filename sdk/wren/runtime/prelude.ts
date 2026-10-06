// Wrench run-time object model — pure Wren source generation, bun-tested as
// strings and executed against the real VM. No DOM/VFS at load.
//
// What the program sees is described once, as binding descriptors
// (model/*.ts): the Event family. A control or a menu item is not described
// here: it is its toolkit widget or Menu, a generated class (`import
// "gui/toolkit" for Button, Menu`), and the prelude only records which form
// each designer control and menu item belongs to (`WrenchForms_.control_`). `emitWren` turns the descriptors into Wren;
// runtime.ts and test-run.ts answer their host members through the
// generated dispatcher; completion and Help read the same descriptors
// (Help's API Reference). What is left here is the glue no descriptor describes:
// the event loop's Wren side, the modal loop, one drag's state, the
// project's forms, and every control and menu item the designer drew.
//
// The prelude is LIBRARY code (createVM's `library` option): it compiles with
// the stdlib bootstrap, so a failure inside a generated setter is attributed
// to the library, never to a line of the user's code. It declares:
//
//   the descriptors' classes   emitted by sdk/wren/bindings/emit-wren.ts
//   class WrenchHost_          which form's event is running, the event
//                              dispatcher, a block's delivery, the dialog
//                              message loop, placing a control
//   class WrenchForms_         every form instance by id, which are loaded,
//                              and the designer's controls and menu items
//   class WrenchForm_          Wrench's lifecycle around each form's toolkit
//                              Form (its Load / Unload in the VM)
//   class Forms                one static getter per form: `Forms.Detail`
//   WrenchForms_.control_("c_9f2", "f_1")   (a menu item's id too)
//
// Every form is registered with the bindings' `Refs_` under its host id, and
// a control or menu item is its widget's or Menu's handle, so a ref the host
// sends back (an event's source, `this.controls`, a Menu's items) is the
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
// Events (M1): every handler gets ONE argument, the event's sample value
// (`e.source`, the object it happened to, and for key and mouse events
// `e.key`, `e.button`, `e.x`, the modifiers and `e.preventDefault()`); a
// handler that declares no parameter just ignores it. An event runs the
// method the project file wires it to (Properties ▸ Events; nothing when
// none is) and then a block code gave with `b.onClick {|e| … }`: both, in
// that order. The
// host decides which exist; the prelude only calls them. Events come from the
// user only: code setting a property raises nothing.
//
// `this` is the form inside its own code; there is no `Me`. The form whose
// event is running is tracked here (WrenchHost_.current_) for what needs an
// owner — a timer, a dialog's parent window.
//
// Dialogs: showDialog(arg) loads the form fresh (its Load, e.arg), shows it
// modally and waits INSIDE the calling handler on one parked host call
// (wrench.modalWait, the bindings' park). While it waits the host answers
// that call early with each event for the dialog, as a run of the one held
// dispatcher block (WrenchHost_.dispatch_), which Callbacks_.resume_ runs in
// place before waiting again — the mechanism a script parked in any host
// call gets its widgets' blocks through. The event queue stays blocked
// behind the caller. It returns when the dialog unloads — with what it
// passed to close(result), or null when the user closed its window.

import type { FormDoc, MenuItemSpec, RaisedEvent } from "./form-model.ts";
import { recordSource, type RecordUnit } from "./record-model.ts";
import { trayKind, trayMakerSource, type TrayItemSpec } from "./tray-model.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { codeProperties } from "./controls/code-properties.ts";
import type { ControlRegistry } from "./controls/registry.ts";
import type { EventSpec } from "./controls/types.ts";
import { Form as FormDesc } from "../generated/gui/form/Form.ts";
import { FORM_OBJECT, findClass, outline, tokenize, type EventObject } from "./code-model.ts";
import { completionMembers, inheritedSignatures } from "../bindings/model.ts";

/** A control as the prelude needs it. */
export interface PreludeControl {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  /** Its bound rows (F16 § 5); absent: none. */
  readonly binds?: Readonly<Record<string, { readonly formula: string; readonly twoWay?: true }>>;
}

/** One binding as the form's base class makes it in `bindings_()`. */
export interface BootBinding {
  /** The control's name (a getter on the form). */
  readonly control: string;
  /** The widget's setter (`text`) and the row's label for errors (`status.Text`). */
  readonly setter: string;
  readonly label: string;
  readonly formula: string;
  readonly twoWay: boolean;
}

/** A form's bindings, from its controls' `binds`: a row whose widget has a
 *  setter of that name (a UserControl's rows, which have none here, are
 *  left out — the designer reports them). */
export function formBindings(controls: readonly PreludeControl[]): BootBinding[] {
  const out: BootBinding[] = [];
  for (const c of controls) {
    const design = DESIGNER_CONTROLS.find((d) => d.widget === c.type);
    for (const [key, bind] of Object.entries(c.binds ?? {})) {
      const row = design?.rows.find((r) => r.key === key);
      if (!row?.setter) continue;
      out.push({
        control: c.name,
        setter: row.setter,
        label: `${c.name}.${row.label}`,
        formula: bind.formula,
        twoWay: bind.twoWay === true,
      });
    }
  }
  return out;
}

/** A form as the prelude needs it: its id, class name, controls, and its
 *  titlebar menu (flat; separators are skipped). */
export interface PreludeForm {
  readonly id: string;
  readonly name: string;
  readonly controls: readonly PreludeControl[];
  /** Absent: none (test fixtures). */
  readonly menus?: readonly MenuItemSpec[];
  /** The handlers its base class raises (formHandlers); absent: none. */
  readonly handlers?: readonly BootHandler[];
  /** A UserControl's own face (F15.3); absent for a form. */
  readonly surface?: PreludeSurface;
  /** The form's component tray (F16 § 4); absent: none. */
  readonly tray?: readonly TrayItemSpec[];
}

/** What a UserControl's base class adds for the form that places it: a
 *  getter/setter per forwarded property, the stored values of its code
 *  properties, and one event class per event it raises. */
export interface PreludeSurface {
  readonly forwarded: readonly string[];
  readonly codeProps: readonly string[];
  readonly raises: readonly RaisedEvent[];
}

/** A project's forms as the prelude needs them. */
export function preludeForms(forms: readonly { readonly id: string; readonly doc: FormDoc }[]) {
  return forms.map(
    (f): PreludeForm => ({
      id: f.id,
      name: f.doc.form.name,
      controls: f.doc.controls,
      menus: f.doc.menus,
      handlers: formHandlers(f.doc),
      ...(f.doc.tray?.length ? { tray: f.doc.tray } : {}),
      ...(f.doc.form.userControl
        ? {
            surface: {
              forwarded: (f.doc.form.exposed ?? []).map((e) => e.name),
              codeProps: codeProperties(f.doc).rows.map((r) => r.key),
              raises: f.doc.form.raises ?? [],
            },
          }
        : {}),
    }),
  );
}

/** Every instance method of a form's class, as the handlers its base class
 *  raises by name (runtime.ts's handler table). */
export function formHandlers(doc: FormDoc): BootHandler[] {
  const out = new Map<string, number>();
  for (const m of findClass(outline(doc.code), doc.form.name)?.members ?? [])
    if (m.kind === "method" && !out.has(m.name)) out.set(m.name, m.params.length);
  return [...out].map(([method, arity]) => ({ method, arity }));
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
  // One event on form fid: the method it is wired to, with ONE argument, e. A control's, the form's or a
  // menu item's event is its object's sample value (what an on<Event> block
  // on it gets — the bindings deliver those blocks); e.source is the
  // object, so one handler serves several.
  // preventDefault() on a sample is recorded in the VM (@wren-local) and
  // reported here, after the handler.
  static run_(fid, method, arity, data) {
    var form = WrenchForms_.byId_(fid)
    if (data["press"] != null && pressPrevented_(data["press"])) return
    var sample = data["sample_"]
    var e = sample != null && data["fields_"] != null ? Refs_.value(sample, data["fields_"]) : null
    var outer = enter_(fid)
    form.raise_(method, [e])
    leave_(outer)
    if (sample != null && data["serial"] != null && e != null && e.preventDefaultCalled_) {
      prevent_(data["serial"], data["type"])
    }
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
  // dialog unloads. Each is [form, kind, …]: "event" [method, arity, data];
  // "close" (a window's close button: that form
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
  // event, a window's close, a held block or a host step.
  static listen_() {
    var id = Callbacks_.add(Fn.new {|ev| WrenchHost_.dispatch_(ev) }, null)
    Host.callJSON("wrench.dispatcher", id)
  }
  static dispatch_(ev) {
    var kind = ev[1]
    if (kind == "event") {
      run_(ev[0], ev[2], ev[3], ev[4])
    } else if (kind == "close") {
      WrenchForms_.byId_(ev[0]).close()
    } else if (kind == "block") {
      block_(ev[0], ev[2], ev[3], ev[4])
    } else if (kind == "host") {
      Host.callJSON("wrench.hostStep", ev[2])
    }
  }
  // Put a control (a widget) on a form, in a container on it or — fid
  // null — on no form: this.add(c), this.add(c, box), this.add(c, split,
  // "b") (a slot of the container), this.remove(c).
  static place_(control, fid, container) { place_(control, fid, container, null) }
  static place_(control, fid, container, slot) {
    if (fid != null) WrenchForms_.ensure_(fid)
    Host.callJSON("wrench.place", [Refs_.ref(control), fid, Refs_.ref(container), slot])
    return control
  }
}
class WrenchForms_ {
  // A form's designed control or menu item (its id in the designer): a
  // control is its widget and a menu item its Menu, which the host builds
  // when the form loads. A copy of a form (Note.new(path)) has controls of
  // its own, so they are kept per form.
  static own_(form, id) {
    var fid = form.fid_
    ensure_(fid)
    if (__own == null) __own = {}
    var mine = __own[fid]
    if (mine == null) {
      mine = {}
      __own[fid] = mine
    }
    if (mine[id] == null) {
      var ref = Host.callJSON("wrench.control", [fid, id])
      // A UserControl on the form is its object (F15), not a widget.
      mine[id] = ref is Map && ref.containsKey("part_") ? byId_(ref["part_"]) : Refs_.get(ref)
    }
    return mine[id]
  }
  // A UserControl's object on a loaded form (F15): its run id is its own.
  static addPart_(fid, part) {
    if (__byId == null) __byId = {}
    if (__loaded == null) __loaded = {}
    __byId[fid] = part
    part.bind_(fid)
    __loaded[fid] = true
  }
  // A form's run instance, by its id; it adopts the toolkit Form the host
  // made for it (a fresh one after every unload).
  static add_(fid, form) {
    if (__byId == null) __byId = {}
    if (__loaded == null) __loaded = {}
    __byId[fid] = form
    form.bind_(fid)
    form.init_(Host.callJSON("wrench.formRef", fid))
  }
  // A copy of form docId made with its class's constructor: the host gives
  // it an id of its own (and its own controls) the first time it is used.
  static adopt_(form, docId) {
    add_(Host.callJSON("wrench.newInstance", docId), form)
  }
  static byId_(fid) { __byId[fid] }
  // The loaded form of class cls whose key is key (Forms.find).
  static find_(cls, key) {
    if (__byId == null) return null
    for (form in __byId.values) {
      if (form is cls && form.key == key && loaded_(form.fid_)) return form
    }
    return null
  }
  static loaded_(fid) { __loaded != null && __loaded.containsKey(fid) }
  static loaded_(fid, on) {
    if (on) {
      __loaded[fid] = true
    } else {
      __loaded.remove(fid)
      // Loaded again, the form builds new widgets.
      if (__own != null) __own.remove(fid)
    }
  }
  static ensure_(fid) {
    // A control made with new() and not yet added belongs to no form.
    if (fid != null && !loaded_(fid)) byId_(fid).load()
  }
}
// The project's UserControls' makers (F15): boot registers one per
// UserControl (its run class is declared after the project's text).
// A form's component tray (F16 § 4): its items by id, per form copy, made
// by the form's generated tray_() when it loads.
class WrenchTray_ {
  static make_(form, id, fn) {
    if (__items == null) __items = {}
    var key = form.fid_
    if (!__items.containsKey(key)) __items[key] = {}
    __items[key][id] = fn.call()
  }
  static own_(form, id) {
    var items = __items == null ? null : __items[form.fid_]
    if (items == null || !items.containsKey(id)) Fiber.abort("The form's components exist once it has loaded.")
    return items[id]
  }
  // Unload: a Timer is cancelled; the rest are let go with the form.
  static drop_(form, timers) {
    if (__items == null) return
    var items = __items[form.fid_]
    if (items == null) return
    for (id in timers) if (items.containsKey(id)) items[id].cancel()
    __items.remove(form.fid_)
  }
}
// A form's bound rows (F16 § 5): bindings_() runs inside one reactive root
// per form copy, so every computed and effect it makes ends with the form.
class WrenchBind_ {
  static start_(form, fn) {
    if (__roots == null) __roots = {}
    drop_(form)
    __roots[form.fid_] = Signal.root {|dispose|
      fn.call()
      return dispose
    }
  }
  static drop_(form) {
    if (__roots == null) return
    var dispose = __roots[form.fid_]
    if (dispose == null) return
    __roots.remove(form.fid_)
    dispose.call()
  }
  // A one-way row reads through a cell or computed the formula gives.
  static read_(v) { (v is Signal || v is Computed) ? v.value : v }
  // A two-way row needs a cell: what the formula gives must be a Signal.
  static cell_(v, label) {
    if (v is Signal) return v
    Fiber.abort("%(label): the formula is not a cell, so it cannot be written back. Link a Signal (a tray Signal, a record field).")
  }
}
class WrenchParts_ {
  static maker_(docId, fn) {
    if (__makers == null) __makers = {}
    __makers[docId] = fn
  }
  static make_(docId) { __makers[docId].call() }
  // A forwarded property of UserControl fid: its control's value (F15.3).
  static forward_(fid, name) { decode_(Host.callJSON("wrench.forward", [fid, name])) }
  static forward_(fid, name, value) {
    Host.callJSON("wrench.forward", [fid, name, encode_(value)])
    return value
  }
  // A colour or font crosses as its text (what its row stores), tagged with
  // its class so it comes back as one.
  static encode_(v) {
    if (v == null || v is Num || v is String || v is Bool || v is List || v is Map) return v
    return v.toString
  }
  static decode_(v) {
    if (v is Map && v.containsKey("kind_")) return Refs_.cls(v["kind_"]).parse(v["text"])
    return v
  }
  // An event UserControl fid raises, to the form that placed it. While the
  // form's stored values are applied (before any Load) nothing is raised:
  // no handler could have run yet.
  static raise_(fid, event, fields) {
    if (__applying == true) return
    if (!(fields is Map)) Fiber.abort("raise(event, fields): fields must be a Map.")
    Host.callJSON("wrench.raise", [fid, event, fields])
  }
  static apply_(part, m) {
    __applying = true
    var fiber = Fiber.new { part.applyProps_(m) }
    var error = fiber.try()
    __applying = false
    if (error != null) Fiber.abort(error)
  }
}
// Wrench's lifecycle around the toolkit Form each designed form is (its run
// class's show, showDialog, load, hide and close call these): the form's
// Load runs here, in the VM, before the host shows the window (its event's
// arg is what showDialog(arg) was given); its Unload before it goes. Each
// runs the method the form's handlers: wire it to. A dialog waits on the
// parked call (WrenchHost_.wait_).
class WrenchForm_ {
  static load_(form, arg) {
    var fid = form.fid_
    if (WrenchForms_.loaded_(fid)) return
    WrenchForms_.loaded_(fid, true)
    // The load builds the form's UserControls (F15): each is an object of
    // its class, made here before anything can raise an event on it, and
    // its own Load runs before the form's.
    var parts = WrenchHost_.form_(fid, "load")
    if (parts != null) {
      for (p in parts) WrenchForms_.addPart_(p[0], WrenchParts_.make_(p[1]))
      // The form's stored values for each one's code properties (F15.3).
      for (p in parts) {
        if (p.count > 2 && p[2] != null) WrenchParts_.apply_(WrenchForms_.byId_(p[0]), p[2])
      }
      for (p in parts) {
        var part = WrenchForms_.byId_(p[0])
        var was = WrenchHost_.enter_(p[0])
        lifecycle_(part, "Load", {"arg": null})
        WrenchHost_.leave_(was)
      }
    }
    var outer = WrenchHost_.enter_(fid)
    // The form's components (F16 § 4) and its bound rows (§ 5) exist before
    // its Load runs.
    form.tray_()
    form.bindings_()
    lifecycle_(form, "Load", {"arg": arg})
    WrenchHost_.leave_(outer)
  }
  // The form's Load or Unload, through its wiring, with its event value.
  static lifecycle_(form, event, fields) {
    var method = Host.callJSON("wrench.form", [form.fid_, "route", event])
    if (method != null) form.raise_(method, [Refs_.value("Form%(event)Event", fields)])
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
    // A dialog that closed itself in its Load never shows.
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
    lifecycle_(form, "Unload", {})
    WrenchBind_.drop_(form)
    form.trayDrop_()
    WrenchHost_.leave_(outer)
    // Its UserControls go with it: their Unload, then they are let go.
    var parts = WrenchHost_.form_(fid, "parts")
    for (p in parts) {
      var was = WrenchHost_.enter_(p)
      lifecycle_(WrenchForms_.byId_(p), "Unload", {})
      WrenchHost_.leave_(was)
    }
    WrenchForms_.loaded_(fid, false)
    for (p in parts) WrenchForms_.loaded_(p, false)
    WrenchHost_.form_(fid, "unload")
    // Its window is gone; a later load shows a fresh one.
    form.init_(Host.callJSON("wrench.formRef", fid))
  }
  // this.controls (name null) and this.group(name): refs, in Tab order.
  static group_(fid, name) {
    WrenchForms_.ensure_(fid)
    return Host.callJSON("wrench.group", [fid, name]).map {|r| Refs_.get(r) }.toList
  }
}`;

/** `Forms.<Name>` — each form of the project, by its class name. */
function formsClass(forms: readonly PreludeForm[]): string {
  return [
    "class Forms {",
    ...forms.map((f) => `  static ${f.name} { WrenchForms_.byId_(${wrenString(f.id)}) }`),
    "  static find(formClass, key) { WrenchForms_.find_(formClass, key) }",
    "}",
  ].join("\n");
}

/** The whole prelude for a project's forms. Every registry type gets its
 *  class, used or not, so `is TextBox` checks work whatever is on a form. */
export function preludeSource(
  forms: readonly PreludeForm[],
  userControls: readonly PreludeForm[] = [],
  records: readonly RecordUnit[] = [],
): string {
  const parts = [
    HOST_SOURCE,
    // `live { … }` on a form or a UserControl, a Record's cells and a bound
    // row's computed are std/signal values (F16 § 2.1, § 3, § 5); the
    // prelude's own WrenchBind_ names both classes, so the import is
    // unconditional.
    'import "std/signal" for Signal, Computed',
    // A tray Timer is std/timers' Timer (F16 § 4.4).
    ...([...forms, ...userControls].some((f) => f.tray?.some((t) => t.kind === "Timer"))
      ? ['import "std/timers" for Timer']
      : []),
    // The project's Records (F16 § 3): their classes before anything that
    // names them.
    ...records.map(recordSource),
    formsClass(forms),
    // Each form's base class, before the project's text declares the form
    // on it (runnableFormCode).
    ...(forms.length ? ['import "gui/form" for Form'] : []),
    // `live { … }` on a form or a UserControl is a Computed (F16 § 2.1).
    ...(forms.length || userControls.length ? ['import "std/signal" for Signal'] : []),
    ...forms.map((f) =>
      formBaseSource({
        id: f.id,
        name: f.name,
        handlers: f.handlers ?? [],
        objects: formObjects(f),
        ...(f.tray?.length ? { tray: f.tray } : {}),
        ...(formBindings(f.controls).length ? { bindings: formBindings(f.controls) } : {}),
      }),
    ),
    // What a UserControl's class says it is: the live check compiles it as
    // written; a run reads it as its base class (runnableUserControlCode).
    ...(userControls.length ? ["class UserControl {}"] : []),
    ...userControls.map((u) =>
      userControlBaseSource({
        id: u.id,
        name: u.name,
        handlers: u.handlers ?? [],
        objects: formObjects(u),
        surface: u.surface ?? { forwarded: [], codeProps: [], raises: [] },
      }),
    ),
  ];
  return parts.join("\n") + "\n";
}

/** Every class the prelude declares: reserved, so no control is named one.
 *  (Each form's base class, `<Name>__Form_`, is reserved by its suffix.) */
export const PRELUDE_CLASS_NAMES: readonly string[] = [
  "WrenchHost_",
  "WrenchForms_",
  "WrenchForm_",
  "WrenchParts_",
  "WrenchTray_",
  "WrenchBind_",
  "Forms",
  "UserControl",
];

/** A handler the boot subclass can raise: its method name and arity. */
export interface BootHandler {
  readonly method: string;
  readonly arity: number;
}

/** A form as its base and run classes need it. */
export interface BootForm {
  readonly id: string;
  readonly name: string;
  /** The user's class declares `construct new()`: the run class calls it. */
  readonly userConstructor: boolean;
  readonly handlers: readonly BootHandler[];
  /** The form's controls and named menu items: one getter each. */
  readonly objects: readonly { readonly id: string; readonly name: string }[];
  /** Its component tray (F16 § 4): one getter each, made in `tray_()`. */
  readonly tray?: readonly TrayItemSpec[];
  /** Its bound rows (F16 § 5); absent: none. */
  readonly bindings?: readonly BootBinding[];
}

/** A form's controls and named menu items, as its base class's getters. */
export function formObjects(form: {
  readonly controls: readonly { readonly id: string; readonly name: string }[];
  readonly menus?: readonly MenuItemSpec[];
}): { id: string; name: string }[] {
  return [
    ...form.controls.map((c) => ({ id: c.id, name: c.name })),
    ...menuObjects(form.menus).map((m) => ({ id: m.id, name: m.name })),
  ];
}

/** A form's base class: what its `is Form` compiles against at run time. */
export function formBaseName(formName: string): string {
  return `${formName}__Form_`;
}

/** The run class that makes a form's default copy (`Forms.Detail`). */
export function runClassName(formName: string): string {
  return `${formName}__Run_`;
}

/**
 * A form's code as the run compiles it: exactly the text the editor has,
 * with the form class's superclass `Form` read as its base class
 * (`class Note is Note__Form_`), which gives every copy of the form — the
 * default one and each `Note.new(…)` — its controls, its lifecycle and its
 * handlers. Only that one token changes, so every line is where the editor
 * has it. Null when the form's class does not say `is Form`.
 */
export function runnableFormCode(code: string, formName: string): string | null {
  const tokens = tokenize(code);
  for (let i = 0; i + 3 < tokens.length; i++) {
    const [c, n, is, sup] = [tokens[i]!, tokens[i + 1]!, tokens[i + 2]!, tokens[i + 3]!];
    if (c.text !== "class" || n.text !== formName || is.text !== "is") continue;
    if (sup.text !== "Form") return null;
    return code.slice(0, sup.start) + formBaseName(formName) + code.slice(sup.end);
  }
  return null;
}

/** One form's base class, declared in the prelude before the project's text.
 *  It has a getter per control and menu item (`button1`), so the form's code
 *  reaches them as members of `this`, and every copy of the form has its
 *  own. `raise_` dispatches by name to the handlers that exist, passing the
 *  first `arity` arguments (null past the event's own). Edit and Continue
 *  re-swaps it (WrenVM.hotSwap) when the form's handler set changes. It also
 *  carries Wrench's lifecycle around the toolkit Form it adopts
 *  (FORM_RUN_MEMBERS). A copy made with the form's own constructor is
 *  adopted the first time anything on it is used (`id_`, `fid_`). */
export function formBaseSource(form: Omit<BootForm, "userConstructor">): string {
  const docId = wrenString(form.id);
  const lines = [
    `class ${formBaseName(form.name)} is Form {`,
    `  fid_ {`,
    `    if (_fid == null) WrenchForms_.adopt_(this, ${docId})`,
    `    return _fid`,
    `  }`,
    // Every host member of the toolkit Form reads id_: a copy is adopted
    // before the first one runs.
    `  id_ {`,
    `    if (_fid == null) WrenchForms_.adopt_(this, ${docId})`,
    `    return super.id_`,
    `  }`,
    ...FORM_RUN_MEMBERS.map((m) => `  ${m.replace("NAME", wrenString(form.name))}`),
    ...form.objects.map((o) => `  ${o.name} { WrenchForms_.own_(this, ${wrenString(o.id)}) }`),
    // The component tray (F16 § 4): a getter per item, and tray_() making
    // them in order when the form loads (a Computed may name a Signal
    // before it), before any Load. trayDrop_() lets them go at unload.
    ...(form.tray ?? []).map((t) => `  ${t.name} { WrenchTray_.own_(this, ${wrenString(t.id)}) }`),
    "  tray_() {",
    ...(form.tray ?? []).flatMap((t) => [
      `    WrenchTray_.make_(this, ${wrenString(t.id)}, Fn.new { ${trayMakerSource(t)} })`,
      ...Object.entries(t.handlers ?? {}).map(
        ([event, method]) =>
          `    WrenchTray_.own_(this, ${wrenString(t.id)}).on${event}(Fn.new {|e| this.${method}(e) })`,
      ),
    ]),
    "  }",
    `  trayDrop_() { WrenchTray_.drop_(this, [${(form.tray ?? [])
      .filter((t) => t.kind === "Timer")
      .map((t) => wrenString(t.id))
      .join(", ")}]) }`,
    // The bound rows (F16 § 5): bindings_() makes them after tray_() and
    // before Load, inside one reactive root the form disposes at unload. A
    // one-way row is a computed over the formula (a cell or computed the
    // formula gives is read through); a two-way row links the cell.
    "  bindings_() {",
    "    WrenchBind_.start_(this, Fn.new {",
    ...(form.bindings ?? []).map((b) =>
      b.twoWay
        ? `      this.${b.control}.link${b.setter[0]!.toUpperCase()}${b.setter.slice(1)}(WrenchBind_.cell_(${b.formula}, ${wrenString(b.label)}))`
        : `      this.${b.control}.${b.setter} = Signal.computed(Fn.new { WrenchBind_.read_(${b.formula}) }, ${wrenString(b.label)})`,
    ),
    "    })",
    "  }",
  ];
  // The form's handlers by name (the toolkit Form has none of its own).
  lines.push("  raise_(method, args) {");
  for (const h of form.handlers) {
    const args = Array.from({ length: h.arity }, (_, i) => `args.count > ${i} ? args[${i}] : null`);
    // `this.` is required: a capitalised bare name (`Loaded`) is a
    // module variable.
    lines.push(
      `    if (method == ${wrenString(h.method)}) return this.${h.method}(${args.join(", ")})`,
    );
  }
  lines.push("    return null", "  }");
  lines.push("}");
  return lines.join("\n");
}

/** The members a placed UserControl's object has whatever it exposes: the
 *  placing control's own (the form's say over it), read and set from code
 *  as on any control (controls/user-control.ts placedMember). */
export const PLACED_MEMBERS: readonly string[] = ["visible", "enabled", "width", "height", "tag"];

/** A UserControl's base class (F15): what its `is UserControl` compiles
 *  against at run time (`class Rating is Rating__UserControl_`). */
export function userControlBaseName(name: string): string {
  return `${name}__UserControl_`;
}

/** A UserControl's code as the run compiles it: its class's superclass
 *  `UserControl` read as its base class; null when it does not say so. */
export function runnableUserControlCode(code: string, name: string): string | null {
  const tokens = tokenize(code);
  for (let i = 0; i + 3 < tokens.length; i++) {
    const [c, n, is, sup] = [tokens[i]!, tokens[i + 1]!, tokens[i + 2]!, tokens[i + 3]!];
    if (c.text !== "class" || n.text !== name || is.text !== "is") continue;
    if (sup.text !== "UserControl") return null;
    return code.slice(0, sup.start) + userControlBaseName(name) + code.slice(sup.end);
  }
  return null;
}

/** One UserControl's base class, declared in the prelude (F15). Like a
 *  form's, it has a getter per control on its surface and dispatches its
 *  handlers by name, but it is no window: each instance is embedded in the
 *  form that places it, and gets its run id there (WrenchForms_.addPart_). */
export function userControlBaseSource(
  u: Omit<BootForm, "userConstructor"> & { readonly surface: PreludeSurface },
): string {
  const { forwarded, codeProps, raises } = u.surface;
  const lines = [
    `class ${userControlBaseName(u.name)} {`,
    `  bind_(fid) { _fid = fid }`,
    `  fid_ { _fid }`,
    `  toString { ${wrenString(u.name)} }`,
    // WrenchForms_.ensure_ loads a form on its first use; a UserControl
    // loads only with the form that places it.
    `  load() { Fiber.abort(${wrenString(`A ${u.name} loads with the form it is on, and that form is not loaded.`)}) }`,
    `  controls { WrenchForm_.group_(fid_, null) }`,
    `  group(name) { WrenchForm_.group_(fid_, name) }`,
    ...u.objects.map((o) => `  ${o.name} { WrenchForms_.own_(this, ${wrenString(o.id)}) }`),
    // Shown, enabled, its size and its tag: the placing control's (F15).
    ...PLACED_MEMBERS.flatMap((n) => [
      `  ${n} { WrenchParts_.forward_(fid_, ${wrenString(n)}) }`,
      `  ${n}=(value) { WrenchParts_.forward_(fid_, ${wrenString(n)}, value) }`,
    ]),
    // Its forwarded properties read and write one of its controls' (F15.3).
    ...forwarded.flatMap((n) => [
      `  ${n} { WrenchParts_.forward_(fid_, ${wrenString(n)}) }`,
      `  ${n}=(value) { WrenchParts_.forward_(fid_, ${wrenString(n)}, value) }`,
    ]),
    // One of the events it declares, to the form that placed it.
    `  raise(event, fields) { WrenchParts_.raise_(fid_, event, fields) }`,
    `  raise(event) { WrenchParts_.raise_(fid_, event, {}) }`,
    // A live formula, as on a form (F16 § 2.1).
    `  live(fn) { Signal.computed(fn) }`,
    // The form's stored values for its code properties, through its setters.
    "  applyProps_(m) {",
    ...codeProps.map(
      (n) =>
        `    if (m.containsKey(${wrenString(n)})) this.${n} = WrenchParts_.decode_(m[${wrenString(n)}])`,
    ),
    "  }",
    "  raise_(method, args) {",
  ];
  for (const h of u.handlers) {
    const args = Array.from({ length: h.arity }, (_, i) => `args.count > ${i} ? args[${i}] : null`);
    lines.push(
      `    if (method == ${wrenString(h.method)}) return this.${h.method}(${args.join(", ")})`,
    );
  }
  lines.push("    return null", "  }", "}");
  // Each event's e: its source (the UserControl) and the fields it carries.
  for (const e of raises) {
    const cls = `${u.name}${e.name}Event`;
    lines.push(
      `class ${cls} {`,
      `  static fromMap_(m) { new_(m) }`,
      `  construct new_(m) { _m = m }`,
      `  source { WrenchForms_.byId_(_m["source"]["part_"]) }`,
      ...e.params.map((p) => `  ${p.name} { _m[${wrenString(p.name)}] }`),
      `  preventDefaultCalled_ { false }`,
      `  toString { ${wrenString(cls)} }`,
      `}`,
      `Refs_.registerClass(${wrenString(cls)}, ${cls})`,
    );
  }
  return lines.join("\n");
}

/** One form's run class, declared AFTER the user's text: it makes the
 *  form's default copy, `super()` running the user's own `construct new()`
 *  when there is one. */
export function bootClassSource(form: Pick<BootForm, "name" | "userConstructor">): string {
  return [
    `class ${runClassName(form.name)} is ${form.name} {`,
    `  construct new() {${form.userConstructor ? " super() " : ""}}`,
    `}`,
  ].join("\n");
}

/** Every form's run class, and its default copy, registered by id. No form
 *  is loaded yet: that is the startup's (or code's) show(). */
export function bootSource(
  forms: readonly Pick<BootForm, "id" | "name" | "userConstructor">[],
  userControls: readonly Pick<BootForm, "id" | "name" | "userConstructor">[] = [],
): string {
  return [
    ...forms.map((f) => bootClassSource(f)),
    // A UserControl's instances are made when a form that places it loads.
    ...userControls.map((u) => bootClassSource(u)),
    ...userControls.map(
      (u) => `WrenchParts_.maker_(${wrenString(u.id)}, Fn.new { ${runClassName(u.name)}.new() })`,
    ),
    ...forms.map((f) => `WrenchForms_.add_(${wrenString(f.id)}, ${runClassName(f.name)}.new())`),
    "WrenchHost_.listen_()",
  ].join("\n");
}

/** A verb the program's `Verbs` class answers (G3.4): its static method's
 *  name and whether it takes the `args` Map. */
export interface VerbMethod {
  readonly name: string;
  readonly takesArgs: boolean;
}

/** The static methods of every `class <className>` (`Verbs`, or a document
 *  app's `Exports`) in the project's forms and modules: what
 *  `Apps.tell(app, verb, args)` and the document menu's Export can reach. */
export function verbMethods(
  units: readonly { readonly code: string }[],
  className = "Verbs",
): Map<string, VerbMethod> {
  const out = new Map<string, VerbMethod>();
  for (const unit of units) {
    const cls = findClass(outline(unit.code), className);
    for (const m of cls?.members ?? [])
      if (m.kind === "static" && m.params.length <= 1 && !out.has(m.name))
        out.set(m.name, { name: m.name, takesArgs: m.params.length === 1 });
  }
  return out;
}

/** The dispatcher a verb call runs through, declared after the project's
 *  text: one branch per `Verbs` static method, and the answer handed back
 *  to the host (`wrench.verbResult`) with the call's serial. A document
 *  app's `Exports.<format>(value)` (G7.2) answers through it the same way. */
export function verbsSource(
  verbs: Iterable<VerbMethod>,
  exports: Iterable<VerbMethod> = [],
): string {
  const lines = [
    "class WrenchVerbs_ {",
    "  static call_(serial, name, args) {",
    "    var result = null",
  ];
  for (const v of verbs)
    lines.push(
      `    if (name == ${wrenString(v.name)}) result = Verbs.${v.name}(${v.takesArgs ? "args" : ""})`,
    );
  lines.push('    Host.callJSON("wrench.verbResult", [serial, result])', "  }");
  const formats = [...exports].filter((e) => e.takesArgs);
  if (formats.length) {
    lines.push("  static export_(serial, name, value) {", "    var result = null");
    for (const e of formats)
      lines.push(`    if (name == ${wrenString(e.name)}) result = Exports.${e.name}(value)`);
    lines.push('    Host.callJSON("wrench.verbResult", [serial, result])', "  }");
  }
  lines.push("}");
  return lines.join("\n");
}

/** One verb call, as the run's glue. */
export function verbCallSource(serial: number, verb: string, args: unknown): string {
  return `WrenchVerbs_.call_(${serial}, ${wrenString(verb)}, ${wrenLiteral(args ?? {})})`;
}

/** One export (`Exports.<format>(value)`), as the run's glue. */
export function exportCallSource(serial: number, format: string, value: unknown): string {
  return `WrenchVerbs_.export_(${serial}, ${wrenString(format)}, ${wrenLiteral(value ?? null)})`;
}

/** The startup object: show a form (by id), or run `Main.run()`. */
export function startSource(startup: { readonly form: string } | "main"): string {
  return startup === "main"
    ? "Main.run()"
    : `WrenchForms_.byId_(${wrenString(startup.form)}).show()`;
}

/** A new copy of a form, shown (a made app launched again with Launch set
 *  to "new window"): its run class makes it, as the default copy was made. */
export function newCopySource(formName: string): string {
  return `${runClassName(formName)}.new().show()`;
}

/** How one event is handled at run time (runtime.ts decides): the form's
 *  method for it. (An on<Event> block is the widget's own, delivered by the
 *  bindings, so it needs no route.) */
export interface EventRoute {
  /** The method the event is wired to (Properties ▸ Events). */
  readonly method: string;
  /** How many parameters the method declares (none or one: `e`). */
  readonly arity: number;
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
}

/** An event that carries nothing but its type (a press may be named, so a
 *  MouseDown's preventDefault() can stop its Click). */
export interface PlainEventData {
  readonly type: string;
  readonly press?: number;
}

/** One event as the host hands it to the Wren side. */
export type EventData = PlainEventData | SampleEventData;

/** A waiting dialog's entry for one event: [form, "event", method, arity,
 *  data] (the prelude's dispatch_). */
export function eventTuple(
  formId: string,
  route: EventRoute,
  data: EventData,
): [string, "event", string, number, EventData] {
  return [formId, "event", route.method, route.arity, data];
}

/** One event through its route, on its own form. */
export function eventSource(formId: string, route: EventRoute, data: EventData): string {
  return `WrenchHost_.run_(${wrenString(formId)}, ${wrenString(route.method)}, ${route.arity}, ${wrenLiteral(data)})`;
}

/** A click on a form window's close button while the program is idle:
 *  its Unload, then the window goes. */
export function closeFormSource(formId: string): string {
  return `WrenchForms_.byId_(${wrenString(formId)}).close()`;
}

/** A form's own events and the value each passes its handler (its
 *  window's, as a control's is its widget's). Load and Unload are Wrench's
 *  lifecycle: Load's `e.arg` is what showDialog(arg) was given. */
export const FORM_EVENTS: readonly (EventSpec & { readonly sample: string | null })[] = [
  {
    name: "Load",
    params: [],
    sample: "FormLoadEvent",
    description:
      "The form is loading; set it up here. A dialog's Load handler gets what showDialog(arg) was given as e.arg.",
  },
  {
    name: "Unload",
    params: [],
    sample: "FormUnloadEvent",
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
  {
    name: "DragOver",
    params: ["e"],
    sample: "DragOverSample",
    description:
      'A dragged control is over the form (AllowDrop): e.state is "enter", "over" or "leave".',
  },
  {
    name: "Drop",
    params: ["e"],
    sample: "DropSample",
    description:
      "Something was dropped on the form (AllowDrop): e.data is what a dragged control carried (e.dragSource is the control), or e.paths the files from Filer; e.x and e.y say where.",
  },
];

/** What every form's run class adds to the toolkit Form it adopts: its
 *  designer id, Wrench's lifecycle (WrenchForm_), and the form-level members
 *  that are Wrench's until they are toolkit API — the controls and Groups
 *  (the designer's). */
const FORM_RUN_MEMBERS = [
  "bind_(fid) {",
  "    _fid = fid",
  "    Refs_.add(fid, this)",
  "  }",
  "result_ { _result }",
  "result_=(value) { _result = value }",
  "toString { NAME }",
  // Which copy this is, as the program names it (a note's path): Forms.find
  // finds it by its key, and Remember Position keeps its place per key.
  "key { _key }",
  'key=(value) {\n    _key = value\n    WrenchHost_.form_(fid_, "key", value)\n  }',
  "isLoaded() { WrenchForms_.loaded_(fid_) }",
  // Whether its window is showing; setting it shows or hides the form.
  'visible { WrenchForms_.loaded_(fid_) && WrenchHost_.form_(fid_, "visible") }',
  "visible=(value) { value ? show() : hide() }",
  "load() { WrenchForm_.load_(this, null) }",
  "show() { WrenchForm_.show_(this) }",
  "showDialog() { WrenchForm_.showDialog_(this, null) }",
  "showDialog(arg) { WrenchForm_.showDialog_(this, arg) }",
  "hide() { WrenchForm_.hide_(this) }",
  "close() { WrenchForm_.close_(this, null) }",
  "close(result) { WrenchForm_.close_(this, result) }",
  "controls { WrenchForm_.group_(fid_, null) }",
  "group(name) { WrenchForm_.group_(fid_, name) }",
  "add(control) { WrenchHost_.place_(control, fid_, null) }",
  "add(control, container) { WrenchHost_.place_(control, fid_, container) }",
  "add(control, container, slot) { WrenchHost_.place_(control, fid_, container, slot) }",
  "remove(control) { WrenchHost_.place_(control, null, null) }",
  // A live formula: `status.text = live { "%(left.value) left" }` (F16 § 2.1).
  // A property given a Computed binds to it (the generated setter rule).
  "live(fn) { Signal.computed(fn) }",
];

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

/** A surface's events: its own lifecycle, which runs with the form it is on. */
export const USER_CONTROL_EVENTS = FORM_EVENTS.flatMap((e) =>
  e.name === "Load"
    ? [
        {
          ...e,
          description:
            "The form it is on is loading: set it up here, before the form's own Load runs.",
        },
      ]
    : e.name === "Unload"
      ? [
          {
            ...e,
            description: "The form it is on is closing: this runs after the form's own Unload.",
          },
        ]
      : [],
);

/** Every object on a form whose events code can handle — the form itself,
 *  each named control, each named menu item — with its events, what each is
 *  wired to, and the type a handler's parameter takes. */
export function eventObjects(
  types: ControlRegistry,
  doc: {
    readonly form?: {
      readonly handlers?: Readonly<Record<string, string>>;
      readonly userControl?: true;
    };
    readonly controls: readonly (PreludeControl & {
      readonly handlers?: Readonly<Record<string, string>>;
    })[];
    readonly menus?: readonly MenuItemSpec[];
    readonly tray?: readonly TrayItemSpec[];
  },
): EventObject[] {
  // A UserControl's surface has its lifecycle only; a form, its window's events too.
  const own = doc.form?.userControl ? USER_CONTROL_EVENTS : FORM_EVENTS;
  return [
    {
      name: FORM_OBJECT,
      own: true,
      events: own.map((e) => e.name),
      wired: doc.form?.handlers ?? {},
      samples: Object.fromEntries(own.map((e) => [e.name, e.sample])),
    },
    ...doc.controls
      .filter((c) => c.name)
      .map((c): EventObject => {
        const type = types.type(c.type);
        return {
          name: c.name,
          events: type.events.map((e) => e.name),
          wired: c.handlers ?? {},
          samples: Object.fromEntries(
            type.events.map((e) => {
              const sample = type.sampleOf(e.name);
              return [e.name, sample && !type.exactSample ? `${sample}(of ${c.type})` : sample];
            }),
          ),
        };
      }),
    ...menuObjects(doc.menus).map(
      (m): EventObject => ({
        name: m.name,
        events: ["Click"],
        wired: m.handler ? { Click: m.handler } : {},
        samples: { Click: "MenuClickEvent" },
      }),
    ),
    // The component tray (F16 § 4): a kind with events (a Timer's Tick).
    ...(doc.tray ?? []).flatMap((t): EventObject[] => {
      const events = trayKind(t.kind)?.events ?? [];
      if (!events.length) return [];
      return [
        {
          name: t.name,
          events: events.map((e) => e.name),
          wired: t.handlers ?? {},
          samples: Object.fromEntries(events.map((e) => [e.name, e.sample])),
        },
      ];
    }),
  ];
}
