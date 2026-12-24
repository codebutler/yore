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

/** Whether `inner` lies in `outer`, edges and all. */
export const holdsRect = (outer: DesktopRect, inner: DesktopRect): boolean =>
  inner.left >= outer.left &&
  inner.top >= outer.top &&
  inner.left + inner.width <= outer.left + outer.width &&
  inner.top + inner.height <= outer.top + outer.height;

/** The screens that show what no other does: of those that show the same part
 *  of the desktop, the largest, or the first. */
export function ownScreens(among: readonly DesktopRect[] = screens()): readonly DesktopRect[] {
  return among.filter(
    (screen, at) =>
      !among.some(
        (other, its) =>
          its !== at && holdsRect(other, screen) && (its < at || !holdsRect(screen, other)),
      ),
  );
}

/** How far a screen is from each side of the desktop. */
export interface ScreenInset {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export function insetOf({ left, top, width, height }: DesktopRect): ScreenInset {
  if (screens().length < 2) return { top: 0, right: 0, bottom: 0, left: 0 };
  const all = viewport();
  return { top, right: all.width - left - width, bottom: all.height - top - height, left };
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

/** Keeps something on the one screen it belongs to: the one that shows the most
 *  of `at`, as it was asked for, or the primary one, where there is no such
 *  place. `place` is told of that screen now and at every change, until the
 *  answer is run. */
export function followScreen(
  place: (screen: DesktopRect, inset: ScreenInset) => void,
  at?: () => DesktopRect | null,
): () => void {
  // One screen needs no measuring.
  let own = screens().length > 1 ? (at?.() ?? null) : null;
  const look = () => {
    if (own) own = screenOf(own);
    const screen = own ?? primaryScreen();
    place(screen, insetOf(screen));
  };
  look();
  return onScreensChange(look);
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
