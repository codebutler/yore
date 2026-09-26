// The Event family — what every Wrench handler and on<Event> closure
// receives (M1.7): one Event (`e.sender`, `e.type`, `e.preventDefault()`);
// key events a KeyEvent, mouse events a MouseEvent, drags a DragEvent. Pure
// descriptors.
//
// The host sends an event's data as a Map (the runtime's EventData, with the
// sender as a handle ref); `Event.of_` makes the right class of it. Nothing
// crosses back: preventDefault() and a drag's answers reach the host through
// the prelude's WrenchHost_ glue, which these VM members call.

import {
  classRef,
  defineValue,
  event,
  method,
  prop,
  type EventDesc,
} from "../../bindings/define.ts";
import { t, type Params } from "../../bindings/types.ts";
import { Widget } from "../../generated/gui/toolkit/Widget.ts";

/** What an event can happen to: a control (a toolkit widget), a form or a
 *  menu item. */
export const SENDER = t.oneOf(
  t.handle(Widget),
  t.handle(classRef("Form")),
  t.handle(classRef("Menu")),
);

const MODIFIERS = { ctrl: t.bool, shift: t.bool, alt: t.bool, meta: t.bool } as const;
const MODIFIER_DOCS = {
  ctrl: "Whether Ctrl was held.",
  shift: "Whether Shift was held.",
  alt: "Whether Alt (Option) was held.",
  meta: "Whether ⌘ (or the Windows key) was held.",
} as const;

const BUTTON = t.enum(["left", "right", "middle"]);

export const Event = defineValue("Event", {
  description:
    "What every event handler and on<Event> closure receives: button1_Click(e), digitClick(e) { display.text = display.text + e.sender.text }, text1.onKeyDown {|e| … }. Key events are a KeyEvent, mouse events a MouseEvent, drags a DragEvent — each is an Event. A handler that declares no parameter just ignores it.",
  fields: { sender: SENDER, type: t.string },
  fieldDocs: {
    sender: "The control, form or menu item the event happened to.",
    type: 'The event\'s name: "Click", "KeyDown", "MouseMove" …',
  },
  props: {
    defaultPrevented: prop(t.bool, "Whether preventDefault() was called.", {
      readOnly: true,
      wren: { get: "return _defaultPrevented == true" },
    }),
    toString: prop(t.string, "The event and its sender, as text.", {
      readOnly: true,
      wren: { get: 'return "%(type) from %(sender)"' },
    }),
  },
  methods: {
    preventDefault: method(
      {},
      t.void,
      "KeyDown: the key's default does not happen — the character is not typed, Enter does not press the Default button, a menu shortcut does not run. MouseDown: the click this press makes does not run. Other events have no default.",
      {
        wren: `
          if (_defaultPrevented) return
          _defaultPrevented = true
          var serial = toMap_["serial"]
          if (serial != null) WrenchHost_.prevent_(serial, type)
        `,
      },
    ),
  },
  wren: `
    // The right class for what the host sent.
    static of_(m) {
      var type = m["type"]
      if (type == "KeyDown" || type == "KeyUp") return KeyEvent.fromMap_(m).bind_()
      if (type == "MouseDown" || type == "MouseUp" || type == "MouseMove") return MouseEvent.fromMap_(m).bind_()
      return Event.fromMap_(m).bind_()
    }
    // An event code raises itself (a form's Unload, a menu item's Click).
    static on_(sender, type) { Event.fromMap_({"type": type, "sender": Refs_.ref(sender)}).bind_() }
    // Its sender as the object, and its state, in fields: what the
    // debugger's Locals shows of an event.
    bind_() {
      _sender = sender
      _defaultPrevented = false
      return this
    }
  `,
});

export const KeyEvent = defineValue("KeyEvent", {
  description:
    'What KeyDown and KeyUp handlers receive — an Event with the key: if (e.ctrl && e.key == "s") { e.preventDefault() … }. The caret keys (arrows, Home, End, Tab) and the clipboard chords are the browser\'s and cannot be stopped.',
  extends: Event,
  fields: { key: t.string, repeat: t.bool, ...MODIFIERS },
  fieldDocs: {
    key: 'The key as the browser names it: "a", "A", "7", " " (Space), "Enter", "Escape", "Backspace", "ArrowUp", "F5".',
    repeat: "Whether the key is held down and repeating.",
    ...MODIFIER_DOCS,
  },
});

export const MouseEvent = defineValue("MouseEvent", {
  description:
    "What MouseDown, MouseUp and MouseMove handlers receive — an Event with the pointer: e.button, e.x, e.y.",
  extends: Event,
  fields: {
    button: t.optional(BUTTON),
    buttons: t.list(BUTTON),
    x: t.num,
    y: t.num,
    ...MODIFIERS,
  },
  fieldDocs: {
    button: 'MouseDown/MouseUp: "left", "right" or "middle" (null for MouseMove).',
    buttons: 'The buttons held, as a List ("left", "right", "middle").',
    x: "Pixels from the sender's left edge.",
    y: "Pixels from the sender's top edge.",
    ...MODIFIER_DOCS,
  },
});

export const DragEvent = defineValue("DragEvent", {
  description:
    "The one event object every drag and drop handler receives — an Event (sender, type) with the drag's own members. `Fruit_DragStart(e) { e.data = Fruit.selected }`, `Basket_DragOver(e) { e.accept() }`, `Basket_Drop(e) { Basket.items.add(e.data) }`; a shared handler or `Basket.onDrop {|e| … }` gets the same object.",
  extends: Event,
  fields: {
    x: t.num,
    y: t.num,
    state: t.optional(t.enum(["enter", "over", "leave"])),
    paths: t.optional(t.list(t.path)),
  },
  fieldDocs: {
    x: "Where the pointer is, in pixels from the left of the sender.",
    y: "Where the pointer is, in pixels from the top of the sender.",
    state: 'DragOver: "enter" as the drag arrives, "over" as it moves, "leave" as it goes.',
    paths: "Files from Filer: the list of their full paths. Null for a control's drag.",
  },
  props: {
    data: prop(
      t.any,
      "What the drag carries: the dragged control, unless DragStart set something else (any value). For files from Filer, their paths.",
      { wren: { get: "return _data", set: "_data = value" } },
    ),
    dropped: prop(t.bool, "DragEnd: whether a Drop handler took the drag.", {
      readOnly: true,
      wren: { get: "return _dropped == true" },
    }),
    target: prop(
      t.optional(SENDER),
      "DragEnd: the control or form it was dropped on (null when nothing took it).",
      { readOnly: true, wren: { get: "return _target" } },
    ),
  },
  methods: {
    accept: method(
      {},
      t.void,
      "DragOver: take the drop here (the outline lights up). A target with a DragOver handler takes nothing it does not accept; one with none takes whatever AllowDrop lets in.",
      { wren: "_accepted = true" },
    ),
    preventDefault: method(
      {},
      t.void,
      "DragStart: do not drag after all. DragOver: the same as accept(), as in a browser.",
      {
        wren: `
          _prevented = true
          if (type == "DragOver") _accepted = true
        `,
      },
    ),
  },
  wren: `
    defaultPrevented { _prevented == true }
    accepted_ { _accepted == true }
    dropped_=(value) { _dropped = value }
    target_=(value) { _target = value }
  `,
});

type EventClass = typeof Event | typeof KeyEvent | typeof MouseEvent | typeof DragEvent;

/** A form's or menu item's event: its handler (and on<Event> block) gets one
 *  `e` of `cls`. */
export function wrenchEvent(
  cls: EventClass,
  description: string,
  options?: { readonly subscribable?: boolean },
): EventDesc<Params> {
  return event({ e: t.value(cls) }, description, options);
}

/** The drag and drop events of the form (F17). */
export function dragEvents(what: "control" | "form") {
  return {
    DragOver: wrenchEvent(
      DragEvent,
      `A drag is over the ${what} (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.`,
    ),
    Drop: wrenchEvent(
      DragEvent,
      `Something was dropped on the ${what} (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.`,
    ),
  };
}

/** The Event family, parents first. */
export const EVENT_VALUES = [Event, KeyEvent, MouseEvent, DragEvent] as const;
