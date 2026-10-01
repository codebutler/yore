// Native desktop obstacle realization. Callers receive only stable geometry
// and ids; selector and window mechanics stay inside the browser renderer.
import type { WidgetId } from "./types.ts";
import { windowFrameIdOf } from "./window-frame-ids.ts";

/** What an obstacle is: a window, the taskbar, or a desktop icon. */
export type ObstacleKind = "window" | "taskbar" | "icon";

export interface ObstacleRect {
  readonly id: string;
  readonly kind: ObstacleKind;
  /** A window's frame widget (null for anything else, and for a window the
   *  renderer did not build as an application frame). */
  readonly frame: WidgetId | null;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
const DEFAULT_SELECTORS = [".yore-window:not(.minimized)", "#yore-taskbar", ".yore-desktop-icon"];
const ids = new WeakMap<Element, string>();
let nextId = 1;
function idFor(element: Element): string {
  const existing = ids.get(element);
  if (existing) return existing;
  const id = `obs${nextId++}`;
  ids.set(element, id);
  return id;
}
export function desktopObstacleRects(
  selectors: readonly string[] = DEFAULT_SELECTORS,
): ObstacleRect[] {
  const result: ObstacleRect[] = [];
  // Headless (a test, a worker): there is no desktop in front of anything.
  if (typeof document === "undefined") return result;
  for (const selector of selectors)
    for (const element of document.querySelectorAll(selector)) {
      const bounds = element.getBoundingClientRect();
      if (bounds.width && bounds.height)
        result.push({
          id: idFor(element),
          kind: element.classList.contains("yore-window")
            ? "window"
            : element.id === "yore-taskbar"
              ? "taskbar"
              : "icon",
          frame: windowFrameIdOf(element),
          left: bounds.left,
          top: bounds.top,
          right: bounds.right,
          bottom: bounds.bottom,
        });
    }
  return result;
}
export function punchDesktopObstacle(id: string, dx: number, dy: number): void {
  const hit = [...document.querySelectorAll<HTMLElement>(".yore-window:not(.minimized)")].find(
    (element) => idFor(element) === id,
  );
  if (!hit) return;
  (hit as HTMLElement & { toggleCollapse?: () => void }).toggleCollapse?.();
  const group = hit.getAttribute("group");
  const members = group
    ? [...document.querySelectorAll<HTMLElement>(`.yore-window[group="${CSS.escape(group)}"]`)]
    : [hit];
  for (const member of members) {
    const left = Number.parseFloat(member.style.left) || 0;
    const top = Number.parseFloat(member.style.top) || 0;
    member.style.left = `${Math.max(-member.offsetWidth + 30, Math.min(window.innerWidth - 30, left + dx))}px`;
    member.style.top = `${Math.max(0, Math.min(window.innerHeight - 30, top + dy))}px`;
  }
}
