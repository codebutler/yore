import { itemAt } from "../std/array.ts";
// Which window frame is frontmost at a point — a late-bound slot.
//
// A drag that crosses windows (DocumentLayout's tabs) has to know which
// window the pointer is over, and the stacking order lives in the window
// system, two tiers above the toolkit. The UI environment is built before
// that window system exists, so the shell installs the answer here once it
// does (the `shellViewport.install` pattern). The contract is closed: a point
// in client pixels in, a `Window.frameId()` (or null over the bare desktop)
// out — never a window or a native node.

export type FrontmostWindowAt = (x: number, y: number, excludeFrameId?: string) => string | null;

const sources: FrontmostWindowAt[] = [];

/** Install the desktop's answer; the returned function removes it again (the
 *  previous source, if any, takes over). */
export function installWindowStack(source: FrontmostWindowAt): () => void {
  sources.push(source);
  return () => {
    const index = sources.lastIndexOf(source);
    if (index >= 0) sources.splice(index, 1);
  };
}

/** Whether a desktop window stack is installed (false in headless tests). */
export function hasWindowStack(): boolean {
  return sources.length > 0;
}

/** The frame id of the frontmost shown window containing (x, y), or null —
 *  also null when no desktop is installed (a headless host). Pass
 *  `excludeFrameId` to look beneath a window being dragged (e.g. a floating
 *  dock tool window). */
export function frontmostWindowAt(x: number, y: number, excludeFrameId?: string): string | null {
  const source = itemAt(sources, sources.length - 1);
  return source ? source(x, y, excludeFrameId) : null;
}
