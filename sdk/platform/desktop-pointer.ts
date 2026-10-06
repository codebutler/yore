// The pointer anywhere on the desktop, as plain values: what a game playing
// over the desktop with its layer pointer-transparent watches (B4 of the
// game-rewrite readiness plan; sdk/system/screen.ts's onPointer). Window
// listeners in the capture phase, passive: nothing is taken from the
// windows, icons and taskbar beneath. A right click on the bare desktop is
// the one thing a watcher may take (`onDesktopRightClick`): the desktop's
// menu then does not open.

import { overInteractiveChrome } from "./input.ts";
import type { Dispose } from "./scheduling.ts";

/** One pointer press, release or move on the desktop. */
export interface DesktopPointerSample {
  readonly phase: "down" | "move" | "up";
  /** The button that went down or up (0 left, 1 middle, 2 right); -1 for a move. */
  readonly button: number;
  /** The buttons held, as the DOM's bits (1 left, 2 right, 4 middle). */
  readonly buttons: number;
  readonly x: number;
  readonly y: number;
  /** Over a window, the taskbar, an icon or a control, not the bare desktop. */
  readonly overChrome: boolean;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export function onDesktopPointer(fn: (sample: DesktopPointerSample) => void): Dispose {
  // No page (a headless test): nothing moves.
  if (typeof window === "undefined") return () => {};
  const listen = (type: string, phase: DesktopPointerSample["phase"]) => {
    const listener = (event: Event) => {
      const e = event as PointerEvent;
      fn({
        phase,
        button: phase === "move" ? -1 : e.button,
        buttons: e.buttons,
        x: e.clientX,
        y: e.clientY,
        overChrome: overInteractiveChrome(e),
        shift: e.shiftKey,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        meta: e.metaKey,
      });
    };
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener(type, listener, opts);
    return () => window.removeEventListener(type, listener, opts);
  };
  const disposers = [
    listen("pointerdown", "down"),
    listen("pointermove", "move"),
    listen("pointerup", "up"),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** A right click on the bare desktop (not over a window, the taskbar, an
 *  icon or a control). */
export interface DesktopRightClickSample {
  readonly x: number;
  readonly y: number;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** Takes right clicks on the bare desktop: fn hears each, and the
 *  desktop's menu does not open for it. Right clicks on windows, the
 *  taskbar and icons are left alone. */
export function onDesktopRightClick(fn: (sample: DesktopRightClickSample) => void): Dispose {
  if (typeof document === "undefined") return () => {};
  const menu = (event: Event) => {
    if (overInteractiveChrome(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const e = event as MouseEvent;
    fn({
      x: e.clientX,
      y: e.clientY,
      shift: e.shiftKey,
      ctrl: e.ctrlKey,
      alt: e.altKey,
      meta: e.metaKey,
    });
  };
  document.addEventListener("contextmenu", menu, true);
  return () => document.removeEventListener("contextmenu", menu, true);
}
