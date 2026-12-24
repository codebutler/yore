import { onScreensChange, primaryScreen } from "../../sdk/platform/screens.ts";

export const NARROW_DESKTOP_WIDTH = 640;
export function isNarrowViewport(): boolean {
  return primaryScreen().width <= NARROW_DESKTOP_WIDTH;
}
export function onNarrowViewportChange(handler: (narrow: boolean) => void): () => void {
  let previous = isNarrowViewport();
  return onScreensChange(() => {
    const next = isNarrowViewport();
    if (previous === next) return;
    previous = next;
    handler(next);
  });
}
