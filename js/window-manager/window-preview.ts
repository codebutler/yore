// Semantic preview API; bitmap capture is renderer-owned.
import type { Window } from "../../sdk/gui/toolkit.ts";
import { semanticWindowHandle } from "./semantic-window.ts";
import {
  captureWindowPreview as capture,
  previewCaptureEnabled,
  type WindowPreviewCapture,
} from "../../sdk/platform/renderer/window-preview.ts";

export type { WindowPreviewCapture } from "../../sdk/platform/renderer/window-preview.ts";
export { previewCaptureEnabled };
export function captureWindowPreview(
  win: Window,
  fresh = true,
): Promise<WindowPreviewCapture | null> {
  const frame = semanticWindowHandle(win);
  return frame ? capture(frame, fresh) : Promise.resolve(null);
}
