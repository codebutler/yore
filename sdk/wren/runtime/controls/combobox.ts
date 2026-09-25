// ComboBox — a drop-down list, on the toolkit `Select`. VB6's editable style
// (type your own text) waits for a combo widget; this is its "Dropdown List"
// style.

import { Select, foregroundColor, inputColor } from "../../../sdk/gui/toolkit.ts";
import { defineClass } from "../../wren/bindings/define.ts";
import {
  INPUT_EVENTS,
  LIST_METHODS,
  LIST_PROPS,
  VisualControl,
  made,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, listItems } from "./instance.ts";
import { listMembers } from "./list-ops.ts";
import { control } from "./types.ts";

export const ComboBox = defineClass("ComboBox", {
  description: "A drop-down list of items the user picks one from.",
  extends: VisualControl,
  constructors: { new: made("combobox", "ComboBox") },
  props: LIST_PROPS,
  methods: LIST_METHODS,
  events: {
    Change: wrenchEvent(Event, "The user picked an item."),
    Click: wrenchEvent(Event, "The user picked an item (e.sender.selected is it)."),
    ...INPUT_EVENTS,
  },
});

export const combobox = control(ComboBox, {
  type: "combobox",
  icon: "wrench-combobox",
  namePrefix: "Combo",
  defaultSize: { width: 120, height: 26 },
  minSize: { width: 40, height: 20 },
  list: "items",
  build: (_mode, props, context) => {
    const widget = new Select([]).fill().minW(0);
    const look = appearance(widget, { foreground: foregroundColor(), background: inputColor() });
    return controlInstance<typeof ComboBox>(
      widget,
      props,
      (values) => {
        const list = listItems(values.items ?? "", values.sorted ?? false);
        const index = typeof values.selectedIndex === "number" ? values.selectedIndex : -1;
        widget
          .options(list.map((label, i) => ({ value: String(i), label })))
          .value(index >= 0 && index < list.length ? String(index) : "")
          .disabled(values.enabled === false);
        look(values);
      },
      (fire, store) => {
        widget.onChange((value) => {
          const changes = { selectedIndex: value === "" ? null : Number(value) };
          fire("Change", changes);
          fire("Click");
        });
        return { members: listMembers(store, () => context?.name || "ComboBox") };
      },
    );
  },
});
