// The screens the desktop is shown on, in its own coordinates — a late-bound
// slot (the `shellViewport.install` pattern).
//
// A desktop in a browser or in one OS window has one screen, its viewport:
// that is the default. A host whose desktop covers several monitors installs
// them, the primary first. Their union is the viewport, but need not fill it
// (monitors of two heights side by side), so what must be seen whole — the
// taskbar, the icons, a window, a menu — is placed on a screen, never in the
// viewport.
import type { DesktopRect } from "./desktop-area.ts";
import { onViewportResize, viewport } from "./viewport.ts";

export interface ScreenSource {
  /** Each screen, the primary first; none: the viewport is the one screen. */
  read(): readonly DesktopRect[];
  subscribe(listener: () => void): () => void;
}

let installed: ScreenSource | null = null;
let stopInstalled: (() => void) | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of Array.from(listeners)) listener();
};

/** Install the host's screens; the returned function removes them again. */
export function installScreens(source: ScreenSource): () => void {
  stopInstalled?.();
  installed = source;
  stopInstalled = source.subscribe(changed);
  return () => {
    if (installed !== source) return;
    stopInstalled?.();
    stopInstalled = null;
    installed = null;
  };
}

/** The screens, the primary first. There is always one. */
export function screens(): readonly DesktopRect[] {
  const found = installed?.read() ?? [];
  return found.length > 0 ? found : [{ left: 0, top: 0, ...viewport() }];
}

/** The screen the taskbar and the desktop's icons are on. */
export function primaryScreen(): DesktopRect {
  const [first] = screens();
  return first ?? { left: 0, top: 0, ...viewport() };
}

/** The screen a rectangle is on: the one that shows the most of it, else the
 *  nearest. */
export function screenOf(at: DesktopRect, among: readonly DesktopRect[] = screens()): DesktopRect {
  const right = at.left + at.width;
  const bottom = at.top + at.height;
  let best = among[0] ?? primaryScreen();
  let most = -1;
  let nearest = Infinity;
  for (const screen of among) {
    const w = Math.min(right, screen.left + screen.width) - Math.max(at.left, screen.left);
    const h = Math.min(bottom, screen.top + screen.height) - Math.max(at.top, screen.top);
    const shown = w > 0 && h > 0 ? w * h : 0;
    const far = Math.max(0, -w) ** 2 + Math.max(0, -h) ** 2;
    if (shown > most || (shown === most && far < nearest)) {
      best = screen;
      most = shown;
      nearest = far;
    }
  }
  return best;
}

/** Whether any screen shows some of a rectangle. */
export function isOnScreen(at: DesktopRect): boolean {
  const screen = screenOf(at);
  return (
    at.left < screen.left + screen.width &&
    at.left + at.width > screen.left &&
    at.top < screen.top + screen.height &&
    at.top + at.height > screen.top
  );
}

/** Hears every change of the screens, a lone viewport's included. */
export function onScreensChange(listener: () => void): () => void {
  listeners.add(listener);
  const stop = onViewportResize(listener);
  return () => {
    listeners.delete(listener);
    stop();
  };
}
