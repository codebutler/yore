// Transitional browser composition. The exact browser clock is captured once
// for this policy generation. Constructing it is headless-import safe because
// DomUiScheduler stores its host without touching browser APIs until work is
// scheduled; ordinary headless imports never schedule browser policy work.
// This scheduler is owned by the window-policy generation, separately from
// UiEnvironment; bootstrap-ui coordinates disposal of both owners.

import { DomUiScheduler } from "../../../platform/renderer/dom-ui-scheduler.ts";
import { emit as busEmit } from "../../bus.ts";
import { TOPIC_WINDOW_CLOSED } from "./window-close-events.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { semanticWindowHandle } from "./semantic-window.ts";
import {
  TOPIC_BEFORE_CLOSE,
  TOPIC_WINDOWS_CHANGED,
  TOPIC_WINDOW_OPENED,
} from "./window-system-events.ts";

const scheduler = new DomUiScheduler(globalThis as unknown as Window);

export const desktopWindows = new DesktopWindowSystem(scheduler, {
  windowsChanged: () => busEmit(TOPIC_WINDOWS_CHANGED),
  windowOpened: (win) => busEmit(TOPIC_WINDOW_OPENED, win),
  windowClosing: (win) => {
    const handle = semanticWindowHandle(win);
    if (!handle) throw new Error("Closing browser window has no mounted presentation");
    busEmit(TOPIC_BEFORE_CLOSE, handle);
  },
  windowClosed: (settlement) => busEmit(TOPIC_WINDOW_CLOSED, settlement),
});

export function disposeBrowserDesktopWindows(): void {
  try {
    desktopWindows.dispose();
  } finally {
    scheduler.dispose();
  }
}
