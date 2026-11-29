import type { CanvasPixels } from "../canvas-values-contract.ts";

/** Read a frozen browser frame through a CPU-friendly canvas. Some software GL
 * drivers make worker ImageBitmap readback far slower than this path. */
export function readCanvasPixels(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; pixels: CanvasPixels } | null {
  const readback = canvas.ownerDocument.createElement("canvas");
  readback.width = width;
  readback.height = height;
  const context = readback.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(canvas, 0, 0, width, height);
  return {
    canvas: readback,
    pixels: { width, height, data: context.getImageData(0, 0, width, height).data },
  };
}

/** Browser canvas encoding, kept below the renderer boundary. */
export function encodeCanvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const encoded = async (blob: Blob | null): Promise<void> => {
      if (!blob) {
        reject(new Error("Desktop canvas could not be encoded"));
        return;
      }
      try {
        resolve(new Uint8Array(await blob.arrayBuffer()));
      } catch (error) {
        // Propagate the original host/operation rejection identity, including nullable or non-Error reasons.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(error);
      }
    };
    // Native callbacks are void; this operation reports every outcome through the enclosing promise.
    canvas.toBlob((blob) => {
      void encoded(blob);
    }, "image/png");
  });
}
