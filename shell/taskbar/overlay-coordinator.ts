// Coordinates mutual exclusion among taskbar-owned floating overlays
// (Start menu, mobile switcher drawer, mobile tray popup, and volume flyout).
// Scoped per UiEnvironment so headless tests and independent sessions stay isolated.

import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import type { Dispose } from "../../sdk/std/signal.ts";

export type TaskbarOverlayId = "start-menu" | "switcher" | "tray-popup" | "volume";

interface OverlayEntry {
  readonly id: TaskbarOverlayId;
  readonly close: () => void;
}

const registry = new WeakMap<UiEnvironment, Set<OverlayEntry>>();

function entriesFor(environment: UiEnvironment): Set<OverlayEntry> {
  let set = registry.get(environment);
  if (!set) {
    set = new Set();
    registry.set(environment, set);
  }
  return set;
}

/** Register an open taskbar overlay so sibling overlays can dismiss it on open. */
export function registerTaskbarOverlay(
  environment: UiEnvironment,
  id: TaskbarOverlayId,
  close: () => void,
): Dispose {
  const set = entriesFor(environment);
  const entry: OverlayEntry = { id, close };
  set.add(entry);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    set.delete(entry);
  };
}

/** Dismiss all currently registered taskbar overlays other than `except`. */
export function closeOtherTaskbarOverlays(
  environment: UiEnvironment,
  except: TaskbarOverlayId,
): void {
  const set = registry.get(environment);
  if (!set || set.size === 0) return;
  for (const entry of Array.from(set)) {
    if (entry.id === except) continue;
    entry.close();
  }
}

/** Dismiss every currently registered taskbar overlay in `environment`. */
export function closeAllTaskbarOverlays(environment: UiEnvironment): void {
  const set = registry.get(environment);
  if (!set || set.size === 0) return;
  for (const entry of Array.from(set)) {
    entry.close();
  }
}
