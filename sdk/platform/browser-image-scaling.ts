import type { ImageScalingHost } from "./blob.ts";

export const browserImageScaling: ImageScalingHost = {
  async sampleImage(source, maxDim) {
    if (!Number.isFinite(maxDim) || maxDim <= 0)
      throw new Error("Image sampling requires a positive maximum dimension");
    const bitmap = await createImageBitmap(source);
    try {
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("sampleImage: 2d canvas context unavailable");
      ctx.drawImage(bitmap, 0, 0, width, height);
      return { width, height, data: ctx.getImageData(0, 0, width, height).data };
    } finally {
      const closable: Partial<ImageBitmap> = bitmap;
      closable.close?.();
    }
  },
  async scaleImage(source, { maxDim, type = "image/jpeg", quality = 0.85 }) {
    const bitmap = await createImageBitmap(source);
    try {
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("scaleImage: 2d canvas context unavailable");
      ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type, quality });
      return { blob, width, height };
    } finally {
      const closable: Partial<ImageBitmap> = bitmap;
      closable.close?.();
    }
  },
};
