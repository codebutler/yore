import { viewport, onViewportResize } from "../../sdk/platform/viewport.ts";

export const NARROW_DESKTOP_WIDTH = 640;
export function isNarrowViewport(): boolean {
  return viewport().width <= NARROW_DESKTOP_WIDTH;
}
export function onNarrowViewportChange(handler: (narrow: boolean) => void): () => void {
  let previous = isNarrowViewport();
  return onViewportResize(() => {
    const next = isNarrowViewport();
    if (previous === next) return;
    previous = next;
    handler(next);
  });
}
