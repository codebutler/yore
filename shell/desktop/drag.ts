import type {
  DesktopArea,
  DesktopIconPosition,
} from "../../sdk/platform/renderer/desktop-icon-contract.ts";

export function isDesktopVfsPath(path: string): boolean {
  const slash = path.lastIndexOf("/");
  return slash > 0 && path.slice(0, slash) === "/Home/Desktop";
}

// Furniture carries its real item identity. Files already on the desktop
// move their icon; a path arriving from another folder is a file import.
export function shouldRepositionUncaughtDesktopDrop(
  paths: readonly string[],
  itemId?: string,
): boolean {
  return Boolean(itemId) || (paths.length > 0 && paths.every(isDesktopVfsPath));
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
