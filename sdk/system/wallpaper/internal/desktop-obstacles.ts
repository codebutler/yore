// What a wallpaper toy must not draw over, and the window
// "punch" a ball game lands on one. The window system's windows are read
// from the window system; the shell publishes the taskbar and the desktop
// icons. Every rectangle is a measurement of a widget, so the same code
// answers on every renderer — no selector, no element id, no recipe match.
import {
  DEFAULT_DESKTOP_OBSTACLES,
  desktopObstacleHost,
  type DesktopObstacleKind,
  type DesktopObstacleRect,
} from "../../../platform/desktop-obstacles.ts";
import { viewport } from "../../../platform/viewport.ts";
import type { Widget, Window } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { desktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";

type PublishedKind = Exclude<DesktopObstacleKind, "window">;
const published = new Map<Widget, PublishedKind>();

/** The shell: `widget` (the taskbar, a desktop icon) is an obstacle until the
 *  returned release. */
export function publishDesktopObstacle(kind: PublishedKind, widget: Widget): () => void {
  published.set(widget, kind);
  return () => {
    if (published.get(widget) === kind) published.delete(widget);
  };
}

/** The windows a desktop visual sees: on screen, not minimized or closed. */
function obstacleWindows(): Window[] {
  let windows: readonly Window[];
  try {
    windows = desktopWindowSystem().windows();
  } catch {
    return []; // No desktop (a test, a worker): nothing is in front of anything.
  }
  return windows.filter((win) => {
    if (win.lifecycle !== "mounted") return false;
    const state = frameSystem(win).frameState();
    return state.visible && !state.minimized && !state.closed && !state.offDesktop;
  });
}

/** The visible windows, taskbar and desktop icons a visual can avoid, in desktop pixels. */
export function getObstacleRects(kinds = DEFAULT_DESKTOP_OBSTACLES): DesktopObstacleRect[] {
  const host = desktopObstacleHost();
  if (host) return host.read().filter((each) => kinds.includes(each.kind));
  const result: DesktopObstacleRect[] = [];
  if (kinds.includes("window"))
    for (const win of obstacleWindows()) {
      const rect = win.rect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const frame = frameSystem(win).frameId();
      result.push({ id: `window:${String(frame)}`, kind: "window", frame, ...edges(rect) });
    }
  for (const [widget, kind] of published) {
    if (!kinds.includes(kind) || widget.lifecycle !== "mounted") continue;
    const rect = widget.measure();
    if (rect.width <= 0 || rect.height <= 0) continue;
    result.push({ id: `${kind}:${String(widget.id)}`, kind, frame: null, ...edges(rect) });
  }
  return result;
}

function edges(rect: { left: number; top: number; width: number; height: number }) {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
  };
}

export function getObstacleCellSet(
  cellSize: number,
  kinds = DEFAULT_DESKTOP_OBSTACLES,
): Set<string> {
  const cells = new Set<string>();
  for (const rect of getObstacleRects(kinds)) {
    const left = Math.floor(rect.left / cellSize),
      right = Math.ceil(rect.right / cellSize);
    const top = Math.floor(rect.top / cellSize),
      bottom = Math.ceil(rect.bottom / cellSize);
    for (let x = left; x < right; x += 1)
      for (let y = top; y < bottom; y += 1) cells.add(`${String(x)},${String(y)}`);
  }
  return cells;
}
export function fillObstacleMask(
  buffer: number[] | Uint8Array,
  cellSize: number,
  cols: number,
  rows: number,
  kinds = DEFAULT_DESKTOP_OBSTACLES,
): void {
  buffer.fill(0);
  for (const rect of getObstacleRects(kinds)) {
    const left = Math.max(0, Math.floor(rect.left / cellSize)),
      right = Math.min(cols, Math.ceil(rect.right / cellSize));
    const top = Math.max(0, Math.floor(rect.top / cellSize)),
      bottom = Math.min(rows, Math.ceil(rect.bottom / cellSize));
    for (let y = top; y < bottom; y += 1)
      for (let x = left; x < right; x += 1) buffer[y * cols + x] = 1;
  }
}

/** A ball hit window obstacle `id`: roll it up (or down) and nudge its
 *  cluster by dx, dy, kept on screen. Anything else is not punchable. */
export function punchObstacle(id: string, dx: number, dy: number): void {
  if (!id.startsWith("window:")) return;
  const hit = obstacleWindows().find(
    (win) => `window:${String(frameSystem(win).frameId())}` === id,
  );
  if (!hit) return;
  frameSystem(hit).toggleCollapse();
  const { width, height } = viewport();
  for (const member of desktopWindowSystem().members(hit)) {
    const rect = member.rect();
    member.setGeometry({
      left: Math.max(-rect.width + 30, Math.min(width - 30, rect.left + dx)),
      top: Math.max(0, Math.min(height - 30, rect.top + dy)),
    });
  }
}
