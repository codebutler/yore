// Which DOM element realizes which widget. Native identity stays inside the
// DOM renderer: this lookup is for its own modules (input routing, the window
// effects that realize a value-only plan such as the panel build), never
// handed upward.

import type { WidgetId } from "../../../gui/widget-kernel.ts";

const ids = new WeakMap<Element, WidgetId>();
const elements = new Map<WidgetId, WeakRef<Element>>();

/** Record that `element` realizes widget `id`. */
export function realizeWidget(element: Element, id: WidgetId): void {
  ids.set(element, id);
  elements.set(id, new WeakRef(element));
}

/** Forget `element` (its widget was detached). */
export function unrealizeWidget(element: Element): void {
  const id = ids.get(element);
  ids.delete(element);
  if (id !== undefined && elements.get(id)?.deref() === element) elements.delete(id);
}

/** The widget `element` realizes, if any. */
export function realizedWidgetId(element: Element): WidgetId | undefined {
  return ids.get(element);
}

/** The element realizing widget `id`, while it is connected. */
export function realizedElement(id: WidgetId): Element | null {
  const element = elements.get(id)?.deref() ?? null;
  if (element && element.isConnected) return element;
  if (!element) elements.delete(id);
  return null;
}
