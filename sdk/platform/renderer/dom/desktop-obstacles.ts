// Native desktop obstacle realization. Callers receive only stable geometry,
// ids, kinds and window frame ids; selector and window mechanics stay inside
// the browser renderer.
import type { DesktopObstacleKind, DesktopObstacleRect } from "../../desktop-obstacles.ts";
import { windowFrameIdOf } from "./window-frame-ids.ts";

const SELECTORS: Record<DesktopObstacleKind, string> = {
  window: ".yore-window:not(.minimized)",
  taskbar: "#yore-taskbar",
  icon: ".yore-desktop-icon",
};
const ids = new WeakMap<Element, string>();
let nextId = 1;
function idFor(element: Element): string {
  const existing = ids.get(element);
  if (existing) return existing;
  const id = `obs${nextId++}`;
  ids.set(element, id);
  return id;
}
export function desktopObstacleRects(kinds: readonly DesktopObstacleKind[]): DesktopObstacleRect[] {
  const result: DesktopObstacleRect[] = [];
  // Headless (a test, a worker): there is no desktop in front of anything.
  if (typeof document === "undefined") return result;
  for (const kind of kinds)
    for (const element of document.querySelectorAll(SELECTORS[kind])) {
      const bounds = element.getBoundingClientRect();
      if (bounds.width && bounds.height)
        result.push({
          id: idFor(element),
          kind,
          frame: kind === "window" ? windowFrameIdOf(element) : null,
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
