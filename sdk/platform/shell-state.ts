import { setScreenHostSaverMode } from "./renderer/dom/compositor.ts";
// Semantic shell-state capabilities. Browser document state stays here;
// callers express shell policy rather than manipulating global DOM directly.

import { setDocumentSaverState, documentHasModalLayer } from "./renderer/dom/document-state.ts";

/** Toggle the shell's full-screen saver presentation state. */
export function setSaverShellState(active: boolean): void {
  if (typeof document === "undefined") return;
  setDocumentSaverState(active);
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
  return documentHasModalLayer();
}
