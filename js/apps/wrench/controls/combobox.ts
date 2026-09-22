// ComboBox — a drop-down list, on the toolkit `Select`. VB6's editable style
// (type your own text) waits for a combo widget; this is its "Dropdown List"
// style.

import { Select, foregroundColor, inputColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, listItems } from "./instance.ts";
import { COMMON_PROPS, LIST_SPECS, commonDefaults, type ControlType } from "./types.ts";

export const combobox: ControlType = {
  type: "combobox",
  label: "ComboBox",
  icon: "wrench-combobox",
  namePrefix: "Combo",
  defaultSize: { width: 120, height: 26 },
  minSize: { width: 40, height: 20 },
  props: [...COMMON_PROPS, ...LIST_SPECS],
  events: [
    { name: "Change", params: [] },
    { name: "Click", params: [] },
  ],
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), list: "", listIndex: -1, sorted: false }),
  build: (mode, props) => {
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
          .disabled(values.enabled === false)
          .opacity(mode === "run" && values.visible === false ? 0 : 1);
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
