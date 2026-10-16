// Public window actions use the exact desktop-owned policy instance.
import { desktopWindowSystem } from "./windows/internal/desktop-window-binding.ts";
import { createWindowActions, type RevealOptions } from "./windows/internal/window-actions.ts";
function desktopWindowActions() {
  return createWindowActions(desktopWindowSystem());
}
import type { Window } from "../gui/toolkit.ts";
import type { WindowEffectRect } from "../platform/renderer/window-effects.ts";
import { workingArea } from "./windows/internal/index.ts";
import { onViewportResize } from "../platform/viewport.ts";

/** Screen area available to application windows, excluding the taskbar. */
export function windowWorkArea() {
  return workingArea();
}

export function onWindowViewportResize(listener: () => void): () => void {
  return onViewportResize(listener);
}
export {
  TOPIC_BEFORE_CLOSE,
  TOPIC_BEFORE_MINIMIZE,
  TOPIC_WINDOW_RESTORED,
  TOPIC_WINDOW_REVEALED,
} from "./windows/internal/window-system-events.ts";
export { TOPIC_WINDOW_CLOSED } from "./windows/internal/window-close-events.ts";
export const SHOW_HIDE_MS = 500;

export function showWindowGroup(
  value: Window,
  { bringToFront: shouldBringToFront = true } = {},
): void {
  return desktopWindowActions().showWindowGroup(value, { bringToFront: shouldBringToFront });
}

/**
 * The arrival animation — the close fade's tilt in reverse, or the
 * interlaced bands when selected in Appearance — for windows that just became
 * visible (a fresh mount, or a re-show). Under hosts the effects host plays
 * it from a snapshot; elsewhere the frame's own `.fade-in` transition
 * already draws the plain arrival. `arrivals` are the windows arriving fresh
 * (a mount, or a reopen after close): with the interlaced look their
 * controls flicker on one by one after the frame lands.
 * Sheets and genie restores own their own arrival and must not call this.
 */
export function playRevealEffect(values: readonly Window[], options: RevealOptions = {}): void {
  return desktopWindowActions().playRevealEffect(values, options);
}

export function requestAttention(value: Window): void {
  return desktopWindowActions().requestAttention(value);
}

export function setWindowDirty(value: Window, dirty = true): void {
  return desktopWindowActions().setWindowDirty(value, dirty);
}

export function hideWindowGroup(value: Window, opts: { skipDirtyCheck?: boolean } = {}): void {
  return desktopWindowActions().hideWindowGroup(value, opts);
}

export function destroyWindowGroup(
  value: Window,
  opts: { origin?: WindowEffectRect | null } = {},
): void {
  return desktopWindowActions().destroyWindowGroup(value, opts);
}

/**
 * Close a window through its close policy. `origin` is the control that asked
 * for the close (viewport px) — the close effect starts from it.
 */
export function closeWindow(
  value: Window,
  opts: { origin?: WindowEffectRect | null } = {},
): Promise<boolean> {
  return desktopWindowActions().closeWindow(value, opts);
}

export function hideSingleWindow(value: Window): void {
  return desktopWindowActions().hideSingleWindow(value);
}

export function showSingleWindow(value: Window): void {
  return desktopWindowActions().showSingleWindow(value);
}

export function minimizeWindow(value: Window): void {
  return desktopWindowActions().minimizeWindow(value);
}

/** Minimize every currently visible desktop window for the Show Desktop verb. */
export function minimizeAllWindows(): void {
  return desktopWindowActions().minimizeAllWindows();
}

export function restoreWindow(value: string | Window): void {
  return desktopWindowActions().restoreWindow(value);
}

/** Rolls a window up to its titlebar, or (false) down again. */
export function setWindowCollapsed(value: Window, collapsed: boolean): void {
  return desktopWindowActions().setWindowCollapsed(value, collapsed);
}

export function toggleMaximize(value: Window): void {
  return desktopWindowActions().toggleMaximize(value);
}

export function maximizeWindow(value: Window, forceMobile = false): void {
  return desktopWindowActions().maximizeWindow(value, forceMobile);
}

export function unmaximizeWindow(value: Window): void {
  return desktopWindowActions().unmaximizeWindow(value);
}

export function snapWindow(value: Window, region: string): void {
  return desktopWindowActions().snapWindow(value, region);
}

export function bindWindowFrameActions(windowView: Window): () => void {
  return desktopWindowActions().bindWindowFrameActions(windowView);
}
