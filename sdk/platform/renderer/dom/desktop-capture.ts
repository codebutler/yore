import type { DesktopCaptureFrame, DesktopCaptureSource } from "../../desktop-capture.ts";
import {
  hostsEnabled,
  onDesktopCompositeChanged,
  screenHost,
  snapshotDesktopComposite,
} from "./compositor.ts";
import { encodeCanvasPng, readCanvasPixels } from "./canvas-capture.ts";

export function createDomDesktopCapture(): DesktopCaptureSource {
  return {
    backend: "dom-html-canvas",
    supportsScale: true,
    available: () => hostsEnabled() && !!screenHost()?.isConnected,
    onChanged: onDesktopCompositeChanged,
    async snapshot(options): Promise<DesktopCaptureFrame | null> {
      if (!hostsEnabled()) return null;
      const full = await snapshotDesktopComposite();
      if (!full || !screenHost()?.isConnected || !full.width || !full.height) return null;
      const scale = options?.scale === 0.75 || options?.scale === 0.5 ? options.scale : 1;
      const width = Math.max(1, Math.round(full.width * scale));
      const height = Math.max(1, Math.round(full.height * scale));
      const logicalWidth = window.innerWidth;
      const logicalHeight = window.innerHeight;
      if (options?.preferPixels) {
        const readback = readCanvasPixels(full, width, height);
        if (!screenHost()?.isConnected) return null;
        if (readback)
          return {
            width,
            height,
            logicalWidth,
            logicalHeight,
            pixels: readback.pixels,
            encodePng: () => encodeCanvasPng(readback.canvas),
          };
      }
      let canvas = full;
      if (scale < 1) {
        canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
      }
      if (typeof createImageBitmap === "function") {
        try {
          const bitmap = await createImageBitmap(canvas);
          if (!screenHost()?.isConnected) {
            bitmap.close();
            return null;
          }
          return {
            width,
            height,
            logicalWidth,
            logicalHeight,
            bitmap,
            encodePng: () => encodeCanvasPng(canvas),
          };
        } catch (error) {
          console.warn("[remote-desktop] bitmap capture unavailable", error);
        }
      }
      const data = canvas.getContext("2d")?.getImageData(0, 0, width, height).data;
      if (!screenHost()?.isConnected) return null;
      if (data)
        return {
          width,
          height,
          logicalWidth,
          logicalHeight,
          pixels: { width, height, data },
          encodePng: () => encodeCanvasPng(canvas),
        };
      return { width, height, logicalWidth, logicalHeight, png: await encodeCanvasPng(canvas) };
    },
  };
}
