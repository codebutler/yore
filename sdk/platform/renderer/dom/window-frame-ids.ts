// Which application-window frame a native element is: the DOM renderer
// notes each frame it builds, so code that finds frames by their geometry
// (the desktop's obstacles) can name the window. Never resolves anything:
// the id is the frame widget's, which the window system already knows.
//
// A leaf: no renderer import, loads headless.

import type { WidgetId } from "../types.ts";

const frames = new WeakMap<Element, WidgetId>();

/** The renderer built `element` as the frame of window widget `id`. */
export function noteWindowFrame(element: Element, id: WidgetId): void {
  frames.set(element, id);
}

/** The frame widget's id of a window element, or null for any other element. */
export function windowFrameIdOf(element: Element): WidgetId | null {
  return frames.get(element) ?? null;
}
