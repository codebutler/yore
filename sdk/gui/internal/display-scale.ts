// The density of the display a widget is shown on: its window's display (a
// standalone app's windows may each be on a display of their own scale,
// `geometry.scaleOf`), else the environment's one display.
import type { WidgetNode } from "../widget-kernel.ts";
import { mountedEnvironmentOf } from "../environment.ts";

/** Device pixels per point where `widget` is shown; 1 while unmounted. */
export function displayScale(widget: WidgetNode): number {
  const environment = mountedEnvironmentOf(widget);
  if (!environment) return 1;
  const { geometry } = environment.services;
  const root = widget._root?.node;
  const own = root ? geometry.scaleOf?.(root) : null;
  return own ?? (geometry.read().scale || 1);
}
