import { desktopObstacleRects, punchDesktopObstacle } from "./renderer/dom/desktop-obstacles.ts";

export type DesktopObstacleKind = "window" | "taskbar" | "icon";
export interface DesktopObstacleRect {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
export const DEFAULT_DESKTOP_OBSTACLES: readonly DesktopObstacleKind[] = [
  "window",
  "taskbar",
  "icon",
];
export interface DesktopObstacleHost {
  read(kinds: readonly DesktopObstacleKind[]): DesktopObstacleRect[];
  punch(id: string, dx: number, dy: number): void;
}
let owner: { host: DesktopObstacleHost } | null = null;
export function bindDesktopObstacleHost(next: DesktopObstacleHost): () => void {
  if (owner) throw new Error("Desktop obstacle host is already bound");
  const receipt = { host: next };
  owner = receipt;
  return () => {
    if (owner === receipt) owner = null;
  };
}
export function readDesktopObstacles(kinds = DEFAULT_DESKTOP_OBSTACLES): DesktopObstacleRect[] {
  return owner ? owner.host.read(kinds) : desktopObstacleRects(kinds);
}
export function punchObstacle(id: string, dx: number, dy: number): void {
  if (owner) owner.host.punch(id, dx, dy);
  else punchDesktopObstacle(id, dx, dy);
}
