// Menu — a menu item (F6), as a binding descriptor. Pure. One from the Menu
// Editor is a module variable like a control (its host id is the designer's);
// one code makes with Menu.new(text) gets an id from the host. Its state
// lives with the host (run-menus.ts), which builds the titlebar menu and
// popups from it; its Click block stays in the VM (listeners "vm").

import { classRef, ctor, defineClass, method, prop } from "../../wren/bindings/define.ts";
import { t } from "../../wren/bindings/types.ts";
import { wrenchEvent } from "./control.ts";
import { Event } from "./events.ts";

const MENU = t.handle(classRef("Menu"));

export const Menu = defineClass("Menu", {
  description:
    "A menu item: one from the Menu Editor (a variable by its name, like a control), or one made in code with Menu.new(text) — Menu.new(text) {|e| … } handles its Click. Add made items to a submenu, or pass them to popup.",
  listeners: "vm",
  construct: false,
  constructors: {
    new: ctor(
      { text: t.text, fn: t.optional(t.fn({ e: t.value(Event) })) },
      'A new item made in code (Menu.new("Open") {|e| … } handles its Click).',
      {
        wren: `
          init_(Host.callJSON("wrench.makeMenu", text.toString), null, null)
          _onClick = fn
        `,
      },
    ),
  },
  props: {
    name: prop(t.optional(t.string), "The item's name (null if made in code).", {
      readOnly: true,
      wren: { get: "return _name" },
    }),
    text: prop(t.text, "What the menu shows."),
    checked: prop(t.bool, "Whether the item shows a check mark."),
    enabled: prop(
      t.bool,
      "Whether the item can be clicked (a disabled item is greyed, its shortcut ignored).",
    ),
    visible: prop(
      t.bool,
      "Whether the item is in the menu. popup still shows a hidden item's own items.",
    ),
    shortcut: prop(
      t.optional(t.string),
      'The key that clicks it while the form is focused: "Ctrl+S", "F5"; null for none.',
    ),
    tag: prop(
      t.any,
      "Any value your code keeps with the item; it starts as the Menu Editor's text.",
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
      },
    ),
    tagText_: prop(t.string, "The Tag the Menu Editor gave it (tag's first value).", {
      readOnly: true,
      internal: true,
    }),
    items: prop(t.list(MENU), "The item's own items (its submenu), as a List of Menus.", {
      readOnly: true,
    }),
  },
  methods: {
    add: method(
      { item: MENU, index: t.optional(t.int) },
      MENU,
      "Adds a Menu to this item's submenu — at the end, or at index — and returns it.",
    ),
    remove: method({ item: MENU }, t.void, "Takes a Menu out of this item's submenu."),
    clear: method({}, t.void, "Empties this item's submenu."),
  },
  events: {
    Click: wrenchEvent(
      Event,
      "The user picked the item (or pressed its shortcut). e.sender is the item, so one handler can serve several. Item.onClick {|e| … } runs after the item's named handler, if it has one; null takes it off.",
    ),
  },
  wren: `
    construct new_(id, name, fid) { init_(id, name, fid) }
    init_(id, name, fid) {
      _id = id
      _name = name
      _fid = fid
      Refs_.add(id, this)
    }
    id_ { _id }
    on_(event, fn) {
      if (fn != null && !(fn is Fn)) Fiber.abort("on%(event) takes a function: on%(event) {|e| … }.")
      _onClick = fn
      return fn
    }
    onClick_ { _onClick }
    toString { _name == null ? text : _name }
  `,
});
