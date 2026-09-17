// Semantic shell-state capabilities. Browser document state stays here;
// callers express shell policy rather than manipulating global DOM directly.

import { setScreenHostSaverMode } from "./compositor.ts";

/** Toggle the shell's full-screen saver presentation state. */
export function setSaverShellState(active: boolean): void {
  if (typeof document === "undefined") return;
  document.body.classList.toggle("saver-active", active);
  setScreenHostSaverMode(active);
}

export type Dispose = () => void;

const startMenuCloseHandlers = new Set<() => void>();

/** Ask the taskbar's start-menu owner to close its transient surface. */
export function requestStartMenuClose(): void {
  for (const handler of startMenuCloseHandlers) handler();
}

/** Observe semantic requests to close the start menu. */
export function onStartMenuCloseRequest(handler: () => void): Dispose {
  startMenuCloseHandlers.add(handler);
  return () => startMenuCloseHandlers.delete(handler);
}

/** Whether dialog chrome currently owns a modal layer above ordinary windows. */
export function hasOpenModalLayer(): boolean {
  if (typeof document === "undefined") return false;
  return !!document.querySelector(".yore-dialog, .yore-modal-host, .yore-dialog-sheet-dim");
}
