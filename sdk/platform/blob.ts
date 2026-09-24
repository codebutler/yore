// Blob encoding capability. Native FileReader and image-decode/canvas
// mechanics stay below the app boundary; callers hand in a Blob and receive
// closed values (a data URL, a re-encoded image and its size).

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("blobToDataUrl: reader returned no data URL"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("blobToDataUrl: failed to read blob"));
    reader.readAsDataURL(blob);
  });
}

/** A re-encoded image and its pixel size. */
export interface ScaledImage {
  blob: Blob;
  width: number;
  height: number;
}

/** Decode an image Blob, downscale it so its longest edge is at most `maxDim`
 *  (never upscaled), and re-encode it as `type` at `quality`. */
export async function scaleImage(
  source: Blob,
  {
    maxDim,
    type = "image/jpeg",
    quality = 0.85,
  }: { maxDim: number; type?: string; quality?: number },
): Promise<ScaledImage> {
  const bitmap = await createImageBitmap(source);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("scaleImage: 2d canvas context unavailable");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const blob = await canvas.convertToBlob({ type, quality });
  return { blob, width, height };
}
