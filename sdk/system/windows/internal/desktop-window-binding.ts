import type { UiScheduler } from "../../../platform/ui-environment.ts";
import { bindWindowOwnerPolicy, windowSystem } from "../../../gui/internal/widgets/window.ts";
import { emit as busEmit } from "../../bus.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { TOPIC_WINDOW_CLOSED } from "./window-close-events.ts";
import {
  TOPIC_BEFORE_CLOSE,
  TOPIC_WINDOWS_CHANGED,
  TOPIC_WINDOW_OPENED,
} from "./window-system-events.ts";

let selected: DesktopWindowSystem | null = null;
/** The public window API uses the exact system owned by the desktop boot. */
export function desktopWindowSystem(): DesktopWindowSystem {
  if (!selected || selected.disposed) throw new Error("Desktop window system is not initialized");
  return selected;
}

/** Whether the desktop's window system is up (bound and not disposed). */
export function hasDesktopWindowSystem(): boolean {
  return !!selected && !selected.disposed;
}

/** Accepted modal and sheet lifetimes, independent of either renderer's chrome. */
export function hasOpenTransientWindow(): boolean {
  if (!selected || selected.disposed) return false;
  const state = selected.modalityState();
  return state.modalOpen || state.sheetOpen;
}

export function bindDesktopWindowSystem(system: DesktopWindowSystem): () => void {
  if (selected) throw new Error("Desktop window system is already initialized");
  if (system.disposed) throw new Error("Cannot bind a disposed desktop window system");
  const unbindOwner = bindWindowOwnerPolicy((child, owner) => {
    system.setOwner(child, owner);
  });
  selected = system;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    unbindOwner();
    if (selected === system) {
      selected = null;
    }
  };
}

/** Keep the existing public notifications on the shared semantic identity. */
export function createDesktopWindowSystem(scheduler: UiScheduler): DesktopWindowSystem {
  return new DesktopWindowSystem(scheduler, {
    windowsChanged: () => {
      busEmit(TOPIC_WINDOWS_CHANGED);
    },
    windowOpened: (win) => {
      busEmit(TOPIC_WINDOW_OPENED, win);
    },
    windowClosing: (win) => {
      busEmit(TOPIC_BEFORE_CLOSE, win);
      windowSystem(win).fireUnload();
    },
    windowClosed: (settlement) => {
      busEmit(TOPIC_WINDOW_CLOSED, settlement);
    },
  });
}
