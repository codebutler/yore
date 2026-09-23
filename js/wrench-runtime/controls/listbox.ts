// ListBox — a scrolling list of items, on the toolkit `SelectList`.

import {
  SelectList,
  foregroundColor,
  inputColor,
  signal,
  type SelectListItem,
} from "../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance, listItems, dimmed } from "./instance.ts";
import {
  COMMON_PROPS,
  INPUT_EVENTS,
  LIST_SPECS,
  commonDefaults,
  type ControlType,
  type PropValue,
} from "./types.ts";

export const listbox: ControlType = {
  type: "listbox",
  label: "ListBox",
  icon: "list-box",
  namePrefix: "List",
  defaultSize: { width: 120, height: 90 },
  minSize: { width: 30, height: 24 },
  props: [...COMMON_PROPS, ...LIST_SPECS],
  events: [
    {
      name: "Click",
      params: [],
      description: "The user picked an item (e.sender.selected is it).",
    },
    { name: "DblClick", params: [], description: "The user double-clicked an item." },
    ...INPUT_EVENTS,
  ],
  list: "items",
  visual: true,
  defaultProps: (name) => ({ ...commonDefaults(name), items: "", sorted: false }),
  build: (mode, props) => {
    const items = signal<readonly SelectListItem[]>([]);
    const current = signal<string | null>(null);
    let fire: ((event: string, changes?: Record<string, PropValue>) => void) | null = null;
    // Picking a row (pressing it, or the arrow keys) selects it and is VB6's Click;
    // the picked index is written back as the live selectedIndex.
    const widget = new SelectList(items, current, {
      empty: "",
      // Picked on the press, as a desktop list box is (and VB6's Click is):
      // a drag that starts on a row carries that row (F17).
      selectOnPress: true,
      onChange: (id) => {
        if (mode !== "run") return;
        current.set(id);
        fire?.("Click", { selectedIndex: Number(id) });
      },
      // Same press as Click when clickCount > 1, so a Click that rewrites
      // the selection cannot drop the DblClick the dropdown advertises.
      onDblClick: (id) => {
        if (mode !== "run") return;
        fire?.("DblClick", { selectedIndex: Number(id) });
      },
    })
      .fill()
      .scrollY()
      .boxBorder()
      .border(foregroundColor(0.35));
    const look = appearance(widget, { foreground: foregroundColor(), background: inputColor() });
    return controlInstance(
      widget,
      props,
      (values) => {
        const list = listItems(values.items ?? "", values.sorted ?? false);
        items.set(list.map((label, index) => ({ id: String(index), label })));
        const index = typeof values.selectedIndex === "number" ? values.selectedIndex : -1;
        current.set(index >= 0 && index < list.length ? String(index) : null);
        widget.opacity(dimmed(values));
        if (mode === "run") widget.inert(values.enabled === false);
        look(values);
      },
      (emit) => {
        fire = (event, changes) => emit(event, [], changes);
      },
    );
  },
};
