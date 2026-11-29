// Public window actions use the exact desktop-owned policy instance.
import { desktopWindowSystem } from "./windows/internal/desktop-window-binding.ts";
export { hasOpenTransientWindow } from "./windows/internal/desktop-window-binding.ts";
import { createWindowActions } from "./windows/internal/window-actions.ts";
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
  {
    desktopWindowActions().showWindowGroup(value, { bringToFront: shouldBringToFront });
    return;
  }
}

/**
 * The arrival animation — the close fade's tilt in reverse, or the
 * interlaced bands when selected in Appearance — for windows that just became
 * visible (a fresh mount, or a re-show). Under hosts the effects host plays
 * it from a snapshot; elsewhere the frame's own `.fade-in` transition
 * already draws the plain arrival, so this is a no-op.
 * Sheets and genie restores own their own arrival and must not call this.
 */
export function playRevealEffect(values: readonly Window[]): void {
  {
    desktopWindowActions().playRevealEffect(values);
    return;
  }
}

export function requestAttention(value: Window): void {
  {
    desktopWindowActions().requestAttention(value);
    return;
  }
}

export function setWindowDirty(value: Window, dirty = true): void {
  {
    desktopWindowActions().setWindowDirty(value, dirty);
    return;
  }
}

export function hideWindowGroup(value: Window, opts: { skipDirtyCheck?: boolean } = {}): void {
  {
    desktopWindowActions().hideWindowGroup(value, opts);
    return;
  }
}

export function destroyWindowGroup(
  value: Window,
  opts: { origin?: WindowEffectRect | null } = {},
): void {
  {
    desktopWindowActions().destroyWindowGroup(value, opts);
    return;
  }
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
  {
    desktopWindowActions().hideSingleWindow(value);
    return;
  }
}

export function showSingleWindow(value: Window): void {
  {
    desktopWindowActions().showSingleWindow(value);
    return;
  }
}

export function minimizeWindow(value: Window): void {
  {
    desktopWindowActions().minimizeWindow(value);
    return;
  }
}

/** Minimize every currently visible desktop window for the Show Desktop verb. */
export function minimizeAllWindows(): void {
  {
    desktopWindowActions().minimizeAllWindows();
    return;
  }
}

export function restoreWindow(value: string | Window): void {
  {
    desktopWindowActions().restoreWindow(value);
    return;
  }
}

/** Rolls a window up to its titlebar, or (false) down again. */
export function setWindowCollapsed(value: Window, collapsed: boolean): void {
  {
    desktopWindowActions().setWindowCollapsed(value, collapsed);
    return;
  }
}

export function toggleMaximize(value: Window): void {
  {
    desktopWindowActions().toggleMaximize(value);
    return;
  }
}

export function maximizeWindow(value: Window, forceMobile = false): void {
  {
    desktopWindowActions().maximizeWindow(value, forceMobile);
    return;
  }
}

export function unmaximizeWindow(value: Window): void {
  {
    desktopWindowActions().unmaximizeWindow(value);
    return;
  }
}

export function snapWindow(value: Window, region: string): void {
  {
    desktopWindowActions().snapWindow(value, region);
    return;
  }
}

export function bindWindowFrameActions(windowView: Window): () => void {
  return desktopWindowActions().bindWindowFrameActions(windowView);
}
