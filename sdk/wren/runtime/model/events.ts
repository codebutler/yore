// Wrench's own events, until the toolkit has them: a drag is a DragEvent,
// an Event (`e.source`, `e.type`) with the drag's own members (the toolkit's
// drag slice replaces both). A control's, a form's other and a menu item's events
// are their toolkit object's samples. Pure descriptors.
//
// The host sends an event's data as a Map (the runtime's EventData, with the
// sender as a handle ref); `Event.of_` makes the right class of it. Nothing
// crosses back: preventDefault() and a drag's answers reach the host through
// the prelude's WrenchHost_ glue, which these VM members call.

import { defineValue, event, method, prop, type EventDesc } from "../../bindings/define.ts";
import { t, type Params } from "../../bindings/types.ts";
import { Widget } from "../../generated/gui/toolkit/Widget.ts";
import { Form as FormDesc } from "../../generated/gui/form/Form.ts";

/** What an event can happen to: a control (a toolkit widget) or a form. */
export const SENDER = t.oneOf(t.handle(Widget), t.handle(FormDesc));

export const Event = defineValue("Event", {
  description:
    "What a DragEvent is: e.source (the control or form) and e.type. Every other event is its toolkit object's sample instead (a PressSample, a KeySample, a MenuClickEvent …), whose e.source is that object too.",
  fields: { sender: SENDER, type: t.string },
  fieldDocs: {
    sender: "The control or form the event happened to.",
    type: 'The event\'s name: "Click", "KeyDown", "MouseMove" …',
  },
  props: {
    source: prop(SENDER, "The control or form the event happened to (every event's e.source).", {
      readOnly: true,
      wren: { get: "return sender" },
    }),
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

type EventClass = typeof Event | typeof DragEvent;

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
export const EVENT_VALUES = [Event, DragEvent] as const;
