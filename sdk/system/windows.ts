// Public window actions use the exact desktop-owned policy instance.
import { desktopWindowSystem } from "./windows/internal/desktop-window-binding.ts";
import { createWindowActions } from "./windows/internal/window-actions.ts";
function desktopWindowActions() {
  return createWindowActions(desktopWindowSystem());
}
import type { WindowHandle } from "../platform/window.ts";
import type { Window } from "../gui/toolkit.ts";
import type { WindowEffectRect } from "../platform/renderer/window-effects.ts";
export {
  TOPIC_BEFORE_CLOSE,
  TOPIC_BEFORE_MINIMIZE,
  TOPIC_WINDOW_RESTORED,
  TOPIC_WINDOW_REVEALED,
} from "./windows/internal/window-system-events.ts";
export { TOPIC_WINDOW_CLOSED } from "./windows/internal/window-close-events.ts";
export const SHOW_HIDE_MS = 500;

type WindowIdentity = WindowHandle | Window;

export function showWindowGroup(
  value: WindowIdentity,
  { bringToFront: shouldBringToFront = true } = {},
): void {
  return desktopWindowActions().showWindowGroup(value, { bringToFront: shouldBringToFront });
}

/**
 * The arrival animation — the close fade's tilt in reverse, or the
 * interlaced bands while Cyber FX is on — for windows that just became
 * visible (a fresh mount, or a re-show). Under hosts the effects host plays
 * it from a snapshot; elsewhere the frame's own `.fade-in` transition
 * already draws the plain arrival, so this is a no-op.
 * Sheets and genie restores own their own arrival and must not call this.
 */
export function playRevealEffect(values: readonly WindowIdentity[]): void {
  return desktopWindowActions().playRevealEffect(values);
}

export function requestAttention(value: WindowIdentity): void {
  return desktopWindowActions().requestAttention(value);
}

export function setWindowDirty(value: WindowIdentity, dirty = true): void {
  return desktopWindowActions().setWindowDirty(value, dirty);
}

export function hideWindowGroup(
  value: WindowIdentity,
  opts: { skipDirtyCheck?: boolean } = {},
): void {
  return desktopWindowActions().hideWindowGroup(value, opts);
}

export function destroyWindowGroup(
  value: WindowIdentity,
  opts: { origin?: WindowEffectRect | null } = {},
): void {
  return desktopWindowActions().destroyWindowGroup(value, opts);
}

/**
 * Close a window through its close policy. `origin` is the control that asked
 * for the close (viewport px) — the close effect starts from it.
 */
export function closeWindow(
  value: WindowIdentity,
  opts: { origin?: WindowEffectRect | null } = {},
): Promise<boolean> {
  return desktopWindowActions().closeWindow(value, opts);
}

export function hideSingleWindow(value: WindowIdentity): void {
  return desktopWindowActions().hideSingleWindow(value);
}

export function showSingleWindow(value: WindowIdentity): void {
  return desktopWindowActions().showSingleWindow(value);
}

export function minimizeWindow(value: WindowIdentity): void {
  return desktopWindowActions().minimizeWindow(value);
}

/** Minimize every currently visible desktop window for the Show Desktop verb. */
export function minimizeAllWindows(): void {
  return desktopWindowActions().minimizeAllWindows();
}

export function restoreWindow(value: string | WindowIdentity): void {
  return desktopWindowActions().restoreWindow(value);
}

export function toggleMaximize(value: WindowIdentity): void {
  return desktopWindowActions().toggleMaximize(value);
}

export function maximizeWindow(value: WindowIdentity): void {
  return desktopWindowActions().maximizeWindow(value);
}

export function unmaximizeWindow(value: WindowIdentity): void {
  return desktopWindowActions().unmaximizeWindow(value);
}

export function snapWindow(value: WindowIdentity, region: string): void {
  return desktopWindowActions().snapWindow(value, region);
}

export function bindWindowFrameActions(windowView: Window): () => void {
  return desktopWindowActions().bindWindowFrameActions(windowView);
}
