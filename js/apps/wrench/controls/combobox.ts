// ComboBox — a drop-down list, on the toolkit `Select`. VB6's editable style
// (type your own text) waits for a combo widget; this is its "Dropdown List"
// style.

import { Select, foregroundColor, inputColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, listItems } from "./instance.ts";
import {
  COMMON_PROPS,
  INPUT_EVENTS,
  LIST_METHODS,
  LIST_SPECS,
  commonDefaults,
  type ControlType,
} from "./types.ts";

export const combobox: ControlType = {
  type: "combobox",
  label: "ComboBox",
  icon: "wrench-combobox",
  namePrefix: "Combo",
  defaultSize: { width: 120, height: 26 },
  minSize: { width: 40, height: 20 },
  props: [...COMMON_PROPS, ...LIST_SPECS],
  events: [
    { name: "Change", params: [], description: "The user picked an item." },
    {
      name: "Click",
      params: [],
      description: "An item was picked (by the user, or by setting ListIndex in code).",
    },
    ...INPUT_EVENTS,
  ],
  methods: LIST_METHODS,
  firesOnSet: [{ prop: "listIndex", event: "Click" }],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), list: "", listIndex: -1, sorted: false }),
  build: (_mode, props) => {
    const widget = new Select([]).fill().minW(0);
    const look = appearance(widget, { foreground: foregroundColor(), background: inputColor() });
    return controlInstance(
      widget,
      props,
      (values) => {
        const list = listItems(values.list ?? "", values.sorted ?? false);
        const index = Number(values.listIndex);
        widget
          .options(list.map((label, i) => ({ value: String(i), label })))
          .value(index >= 0 && index < list.length ? String(index) : "")
          .disabled(values.enabled === false);
        look(values);
      },
      (fire) =>
        widget.onChange((value) => {
          const changes = { listIndex: value === "" ? -1 : Number(value) };
          fire("Change", [], changes);
          fire("Click");
        }),
    );
  },
};
