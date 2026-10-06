// Which drawing thread a window's canvases paint in: the program's that
// showed it (a Wren program's VM worker). Set by whoever puts a program's
// window up — `Window.show` from a script (its caller's thread, supplied by
// the bindings), the Wrench runtime for a form (or the box a made visual's
// form fills on the desktop, G5) — and found by a Canvas or a PictureBox by
// walking up to it. Not a script's to set.

import type { DrawingThread } from "../../platform/drawing/thread.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import type { Window } from "./widgets/window.ts";

const threads = new WeakMap<WidgetNode, DrawingThread>();

export function setWindowDrawing(
  win: Window | WidgetNode,
  thread: DrawingThread | null | undefined,
): void {
  if (thread) threads.set(win, thread);
  else threads.delete(win);
}

/** The drawing thread of the window `node` is in, if its program has one. */
export function windowDrawing(node: WidgetNode): DrawingThread | null {
  for (let n: WidgetNode | null = node; n; n = n.parent) {
    const thread = threads.get(n);
    if (thread) return thread;
  }
  return null;
}
