// Browser hit projection for shared input routing.
export function overInteractiveChrome(event: Event): boolean {
  return event.composedPath().some((node) => {
    if (!(node instanceof Element)) return false;
    const tag = node.tagName.toLowerCase();
    return (
      node.classList.contains("yore-window") ||
      node.id === "yore-taskbar" ||
      node.classList.contains("yore-desktop-icon") ||
      tag === "a" ||
      tag === "button" ||
      tag === "input" ||
      tag === "textarea" ||
      tag === "select" ||
      tag === "label"
    );
  });
}

/** Chrome that owns its own pointer stream. Empty-desktop gestures (context
 *  menu, rubber-band) listen on `document` because permanent html-canvas
 *  hosts punch `pointer-events: none` through `.yore-desktop` so window hosts
 *  stay clickable — the wallpaper canvas or screen host is the actual target. */
export const DESKTOP_BACKGROUND_CHROME =
  ".yore-window, #yore-taskbar, #yore-start-menu, .yore-desktop-icon, .yore-surface, " +
  ".yore-context-menu, .yore-popup, a, button, input, textarea, select, label, " +
  "dialog.yore-dialog-sheet, .yore-dialog-sheet-dim";

export function isDesktopBackgroundTarget(target: EventTarget | null): boolean {
  if (target == null || typeof target !== "object" || !("closest" in target)) return true;
  const closest = (target as { closest: (selector: string) => unknown }).closest;
  return typeof closest !== "function" || !closest.call(target, DESKTOP_BACKGROUND_CHROME);
}
