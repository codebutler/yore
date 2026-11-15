import type { Window } from "../../../gui/toolkit.ts";

/** Sizes a guest window's content area while the window is still mounted;
 *  false when it is not (closed or replaced while a guest frame was in flight). */
export function setWaylandWindowBodySize(frame: Window, width: number, height: number): boolean {
  const isMounted = () => frame.lifecycle === "mounted";
  if (!isMounted()) return false;
  frame.setBodySize(width, height);
  return isMounted();
}
