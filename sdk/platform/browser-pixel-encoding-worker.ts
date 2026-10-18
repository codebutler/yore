import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";
import type { PixelEncoding } from "./pixel-encoding.ts";

self.onmessage = async ({
  data,
}: MessageEvent<{ pixels: CanvasPixels; encoding: PixelEncoding }>) => {
  try {
    const { pixels, encoding } = data;
    const canvas = new OffscreenCanvas(pixels.width, pixels.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image encoder has no pixel context");
    context.putImageData(
      new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height),
      0,
      0,
    );
    const blob = await canvas.convertToBlob(encoding);
    self.postMessage({ blob });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
