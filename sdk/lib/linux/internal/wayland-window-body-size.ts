import type { WindowHandle } from "../../../platform/renderer/dom/window.ts";
import {
  semanticWindowForHandle,
  semanticWindowHandle,
} from "../../../system/windows/internal/semantic-window.ts";

/** Route Wayland sizing through the current semantic owner of a native frame. */
export function setWaylandWindowBodySize(
  handle: WindowHandle,
  width: number,
  height: number,
): boolean {
  if (!handle.isConnected()) return false;
  const semanticWindow = semanticWindowForHandle(handle);
  if (
    !semanticWindow ||
    semanticWindow.lifecycle !== "mounted" ||
    semanticWindowHandle(semanticWindow) !== handle
  )
    return false;
  semanticWindow.setBodySize(width, height);
  return (
    handle.isConnected() &&
    semanticWindow.lifecycle === "mounted" &&
    semanticWindowForHandle(handle) === semanticWindow &&
    semanticWindowHandle(semanticWindow) === handle
  );
}
