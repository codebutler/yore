import type {
  DesktopArea,
  DesktopIconPosition,
} from "../../sdk/platform/renderer/desktop-icon-contract.ts";

/** Whether `path` is an entry sitting directly in `desktop` (the
 *  filesystem's desktop folder, `folder("desktop")`). */
export function isDesktopVfsPath(path: string, desktop: string): boolean {
  const slash = path.lastIndexOf("/");
  return slash > 0 && path.slice(0, slash) === desktop;
}

// Furniture carries its real item identity. Files already on the desktop
// move their icon; a path arriving from another folder is a file import.
export function shouldRepositionUncaughtDesktopDrop(
  paths: readonly string[],
  desktop: string,
  itemId?: string,
): boolean {
  return (
    Boolean(itemId) || (paths.length > 0 && paths.every((path) => isDesktopVfsPath(path, desktop)))
  );
}

export function desktopIconPositionFromDrop(
  drop: DesktopIconPosition,
  grab: DesktopIconPosition,
  area: Pick<DesktopArea, "right" | "top">,
  width: number,
): DesktopIconPosition {
  return {
    x: Math.max(0, area.right - drop.x + grab.x - width),
    y: Math.max(0, drop.y - grab.y - area.top),
  };
}

export function desktopIconDropSlots(
  next: DesktopIconPosition,
  source: DesktopIconPosition,
  starts: readonly DesktopIconPosition[],
  clamp: (position: DesktopIconPosition) => DesktopIconPosition,
): DesktopIconPosition[] {
  if (!starts.length) return [clamp(next)];
  const dx = next.x - source.x;
  const dy = next.y - source.y;
  return starts.map((start) => clamp({ x: start.x + dx, y: start.y + dy }));
}
