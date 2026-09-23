// Form — the base of the user's `class Form1 is Form`, as a binding
// descriptor. Pure. Its properties are the Properties window's form rows
// (the design-only ones — BorderStyle, StartUpPosition… — have no Wren
// member) and the Wren class's accessors; its lifecycle is written in Wren
// (VM members), so Form_Load and Form_Unload run in place inside show(),
// showDialog() and close(), as VB6's Show and Unload do.
//
// A form's host id is its designer id (`f_1`); its `id_` loads it first, so
// reading `Forms.Detail.text` runs Detail's Form_Load, as the first touch of
// a VB6 form does. The user's subclass constructs it (construct: false):
// the boot source registers each instance with WrenchForms_.add_.

import { classRef, defineClass, method, prop } from "../../wren/bindings/define.ts";
import { t } from "../../wren/bindings/types.ts";
import { dragEvents, wrenchEvent } from "./control.ts";
import { Event, KeyEvent, MouseEvent } from "./events.ts";

const MENU_OR_LIST = t.oneOf(t.handle(classRef("Menu")), t.list(t.handle(classRef("Menu"))));

const option = (value: string, label: string) => ({ value, label });

export const Form = defineClass("Form", {
  description:
    "The base of your form's class (`class Form1 is Form`). Inside it, `this` is the form (or just its members: text, width); another form is Forms.<Name>. Its handlers are named Form_Load, Form_Click, …",
  listeners: "vm",
  construct: false,
  props: {
    name: prop(t.string, "The form's class name.", {
      readOnly: true,
      design: {
        label: "(Name)",
        description:
          "The form's class name in code (`class Form1 is Form`). Renaming it renames the class.",
      },
    }),
    text: prop(t.text, "The window's title.", {
      design: { label: "Text", description: "The text in the form's title bar at run time." },
    }),
    width: prop(t.num, "Client width, in pixels.", {
      design: {
        label: "Width",
        min: 100,
        description: "Width of the form's client area, in pixels.",
      },
    }),
    height: prop(t.num, "Client height, in pixels.", {
      design: {
        label: "Height",
        min: 60,
        description: "Height of the form's client area, in pixels.",
      },
    }),
    borderStyle: prop(
      t.enum(["none", "fixed", "sizable", "dialog", "tool"]),
      "The form's window frame: whether it has a titlebar, can be resized, and which buttons it may show.",
      {
        designOnly: true,
        design: {
          label: "BorderStyle",
          options: [
            option("none", "0 - None"),
            option("fixed", "1 - Fixed Single"),
            option("sizable", "2 - Sizable"),
            option("dialog", "3 - Fixed Dialog"),
            option("tool", "4 - Fixed ToolWindow"),
          ],
        },
      },
    ),
    controlBox: prop(
      t.bool,
      "Whether the form's titlebar has its close, minimize, maximize and roll-up buttons.",
      { designOnly: true, design: { label: "ControlBox" } },
    ),
    minButton: prop(t.bool, "Whether the form has a Minimize button.", {
      designOnly: true,
      design: { label: "MinButton" },
    }),
    maxButton: prop(
      t.bool,
      "Whether the form has a Maximize button. A fixed frame never shows one.",
      { designOnly: true, design: { label: "MaxButton" } },
    ),
    backColor: prop(t.optional(t.color), "Background colour.", {
      design: {
        label: "BackColor",
        description:
          "Background colour of the form. Theme follows the desktop's light/dark palette.",
      },
    }),
    startPosition: prop(
      t.enum(["manual", "center", "default"]),
      "Where the form's window opens when it is shown: at Left/Top (Manual — drag it in Form Layout), centred on the screen, or where the desktop puts new windows.",
      {
        designOnly: true,
        design: {
          label: "StartUpPosition",
          options: [
            option("manual", "0 - Manual"),
            option("center", "2 - Center Screen"),
            option("default", "3 - Windows Default"),
          ],
        },
      },
    ),
    visible: prop(
      t.bool,
      "Whether the form's window is showing. Setting it shows or hides the form.",
      {
        wren: {
          get: 'return WrenchForms_.loaded_(_fid) && WrenchHost_.form_(_fid, "visible")',
          set: `
            if (value == true) {
              show()
            } else {
              hide()
            }
          `,
        },
      },
    ),
    allowDrop: prop(
      t.bool,
      "Whether things can be dropped on the form: dragged controls and files from Filer (Form_Drop).",
      {
        design: {
          label: "AllowDrop",
          description:
            "Whether things can be dropped on the running form: dragged controls and files from Filer raise Form_DragOver and Form_Drop. A control with its own AllowDrop on takes what lands on it.",
        },
      },
    ),
    left: prop(
      t.num,
      "Where the window's left edge opens on the desktop, in pixels. Setting it makes StartUpPosition Manual.",
      { designOnly: true, design: { label: "Left", min: 0 } },
    ),
    top: prop(
      t.num,
      "Where the window's top edge opens on the desktop, in pixels. Setting it makes StartUpPosition Manual.",
      { designOnly: true, design: { label: "Top", min: 0 } },
    ),
    controls: prop(
      t.list(t.handle(classRef("Control"))),
      "Every control on the form, in Tab order (run-time ones included), as a List.",
      { readOnly: true },
    ),
  },
  methods: {
    show: method(
      {},
      t.void,
      "Shows the form, loading it first (Form_Load runs). The code after it runs at once.",
      {
        wren: `
          load()
          WrenchHost_.form_(_fid, "show", [false, WrenchHost_.current_])
        `,
      },
    ),
    showDialog: method(
      { arg: t.optional(t.any) },
      t.any,
      "Loads the form fresh and shows it as a dialog: the code after it waits, and the program's other windows with it, until the dialog closes. Returns what the dialog passed to close(result) — null when the user closed its window. showDialog(arg) hands arg to the dialog's Form_Load(arg): var contact = Forms.Card.showDialog(blank).",
      {
        wren: `
          if (WrenchForms_.loaded_(_fid)) {
            Fiber.abort("%(name) is already loaded: close() it before showDialog(), which loads it fresh.")
          }
          _result = null
          load_(arg)
          // A dialog that closed itself in Form_Load never shows.
          if (WrenchForms_.loaded_(_fid)) {
            WrenchHost_.form_(_fid, "show", [true, WrenchHost_.current_])
            WrenchHost_.loop_(this)
          }
          var result = _result
          _result = null
          return result
        `,
      },
    ),
    hide: method(
      {},
      t.void,
      "Hides the form. It stays loaded: its controls keep their values. (A dialog ends with close(result) instead.)",
      {
        wren: `
          load()
          WrenchHost_.form_(_fid, "hide")
        `,
      },
    ),
    load: method({}, t.void, "Loads the form without showing it (Form_Load runs once).", {
      wren: "load_(null)",
    }),
    close: method(
      { result: t.optional(t.any) },
      t.void,
      'Unloads the form: Form_Unload runs, then its window closes. When no form is left loaded the program ends. A dialog\'s showDialog returns result: close({"name": NameText.text}) (null when none is given).',
      {
        wren: `
          if (!WrenchForms_.loaded_(_fid)) return
          _result = result
          var e = Event.on_(this, "Unload")
          var outer = WrenchHost_.enter_(_fid)
          raise_("Form_Unload", [e])
          var fn = listener_("Unload")
          if (fn != null) fn.call(e)
          WrenchHost_.leave_(outer)
          WrenchForms_.loaded_(_fid, false)
          WrenchHost_.form_(_fid, "unload")
        `,
      },
    ),
    add: method(
      { control: t.handle(classRef("Control")) },
      t.handle(classRef("Control")),
      "Puts a control made at run time (Button.new()) on the form, at its Left/Top. A GroupBox, PictureBox, Row or Column has add(control) too.",
      { wren: "return WrenchHost_.place_(control, _fid, null)" },
    ),
    group: method(
      { name: t.text },
      t.list(t.handle(classRef("Control"))),
      'Every control on the form whose Group is name, in Tab order, as a List: for (key in this.group("digits")) …',
    ),
    printForm: method(
      {},
      t.void,
      "Prints the form's client area as it looks now — typed text, moved controls and all — using Print Setup's page.",
    ),
    popup: method(
      { menu: MENU_OR_LIST, x: t.optional(t.num), y: t.optional(t.num) },
      t.void,
      "Pops up a menu — a Menu (its items) or a List of Menus — at the mouse, or at x, y in the form's client area (pixels). A click runs the item's Click as the next event; popup itself returns at once.",
    ),
  },
  events: {
    Load: wrenchEvent(
      Event,
      "The form is loading; set it up here. A dialog's Form_Load(arg) gets what showDialog(arg) was given.",
      // It has run by the time code could give it a block.
      { subscribable: false },
    ),
    Unload: wrenchEvent(Event, "The form is closing (close(), or the user closed its window)."),
    Resize: wrenchEvent(
      Event,
      "The form's client area changed size: when it first shows, when the user resizes its window, or when code sets Width/Height. Anchored controls have already moved.",
    ),
    Click: wrenchEvent(Event, "The user clicked the form (not a control)."),
    DblClick: wrenchEvent(Event, "The user double-clicked the form."),
    KeyDown: wrenchEvent(
      KeyEvent,
      'A key went down anywhere in the form\'s window (after the focused control heard it): e.key, e.ctrl … A shortcut: if (e.ctrl && e.key == "s") { e.preventDefault() … }.',
    ),
    KeyUp: wrenchEvent(KeyEvent, "A key came up anywhere in the form's window."),
    MouseDown: wrenchEvent(
      MouseEvent,
      "A mouse button went down over the form: e.button, e.x, e.y.",
    ),
    MouseUp: wrenchEvent(MouseEvent, "A mouse button came up over the form."),
    MouseMove: wrenchEvent(MouseEvent, "The pointer moved over the form: e.x, e.y, e.buttons."),
    ...dragEvents("form"),
  },
  wren: `
    construct new() {}
    bind_(fid) {
      _fid = fid
      Refs_.add(fid, this)
    }
    fid_ { _fid }
    // The receiver every host member sends: the form loads first.
    id_ {
      WrenchForms_.ensure_(_fid)
      return _fid
    }
    // Form_Load(arg) gets showDialog's argument; Form_Load() ignores it.
    load_(arg) {
      if (WrenchForms_.loaded_(_fid)) return
      WrenchForms_.loaded_(_fid, true)
      WrenchHost_.form_(_fid, "load")
      var outer = WrenchHost_.enter_(_fid)
      raise_("Form_Load", [arg])
      WrenchHost_.leave_(outer)
    }
    listener_(event) { WrenchListeners_.get_(_listeners, event) }
    on_(event, fn) {
      _listeners = WrenchListeners_.set_(_listeners, _fid, event, fn)
      return fn
    }
    raise_(method, args) { null }
    toString { name }
  `,
});
