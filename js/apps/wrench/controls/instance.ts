// The ControlInstance every control module returns: a values record, event
// handlers by name, and one `paint` that re-applies the values to the
// widget. A control module supplies the widget and its paint; this supplies
// the bookkeeping.

import type { Widget } from "../../../../sdk/gui/toolkit.ts";
import type { ControlInstance, PropValue } from "./types.ts";

export function controlInstance(
  widget: Widget,
  props: Readonly<Record<string, PropValue>>,
  paint: (values: Readonly<Record<string, PropValue>>) => void,
  wire?: (fire: (event: string, args?: PropValue[]) => void) => void,
): ControlInstance {
  const values: Record<string, PropValue> = { ...props };
  const handlers = new Map<string, (args: PropValue[]) => void>();
  wire?.((event, args = []) => handlers.get(event)?.(args));
  paint(values);
  return {
    widget,
    set: (key, value) => {
      if (values[key] === value) return;
      values[key] = value;
      paint(values);
    },
    get: (key) => values[key] ?? null,
    on: (event, fire) => {
      handlers.set(event, fire);
    },
    dispose: () => widget.dispose(),
  };
}

/** A `list` prop's items: one per non-final line, sorted when asked. */
export function listItems(value: PropValue, sorted: PropValue): string[] {
  const text = typeof value === "string" ? value : "";
  const items = text === "" ? [] : text.split("\n");
  return sorted === true ? [...items].sort((a, b) => a.localeCompare(b)) : items;
}
