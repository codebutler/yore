import { imageFromCanvasElement } from "../canvas.ts";
import type { CanvasImage } from "./canvas-values-contract.ts";
import { captureWindow, hostsEnabled } from "../compositor.ts";
import type { WindowHandle } from "../window.ts";

export interface WindowPreviewCapture {
  readonly image: CanvasImage;
  readonly rect: { readonly width: number; readonly height: number };
  readonly dpr: number;
}
export function previewCaptureEnabled(): boolean {
  return hostsEnabled();
}
export async function captureWindowPreview(
  frame: WindowHandle,
  fresh = true,
): Promise<WindowPreviewCapture | null> {
  const shot = await captureWindow(frame._platformElement(), { fresh });
  if (!shot) return null;
  return { image: await imageFromCanvasElement(shot.canvas), rect: shot.rect, dpr: shot.dpr };
}
