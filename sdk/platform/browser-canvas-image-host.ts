// Browser canvas encoding and image dimensions for both web renderers.
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";
import type { CanvasImageHost } from "./canvas.ts";

function dataUrlFromPixels(data: CanvasPixels): string {
  const scratch = document.createElement("canvas");
  scratch.width = data.width;
  scratch.height = data.height;
  const ctx = scratch.getContext("2d");
  if (!ctx) return "";
  ctx.putImageData(new ImageData(new Uint8ClampedArray(data.data), data.width, data.height), 0, 0);
  return scratch.toDataURL();
}

function measureImage(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      reject(new Error("measureImage: image failed to load"));
    };
    img.src = src;
  });
}

export const browserCanvasImageHost: CanvasImageHost = { dataUrlFromPixels, measureImage };
