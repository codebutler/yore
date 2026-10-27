import type { ImageScalingHost } from "../blob.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";

/** Decode, bound and re-encode application images through the native desktop's
 * Skia instance. No browser canvas or image bitmap reaches application code. */
export function createNativeImageScaling(kit: SkiaApi): ImageScalingHost {
  return {
    async sampleImage(source, maxDim) {
      if (!Number.isFinite(maxDim) || maxDim <= 0)
        throw new Error("Image sampling requires a positive maximum dimension");
      const image = kit.MakeImageFromEncoded(new Uint8Array(await source.arrayBuffer()));
      if (!image) throw new Error("Native image sampling could not decode the source");
      try {
        const scale = Math.min(1, maxDim / Math.max(image.width(), image.height()));
        const width = Math.max(1, Math.round(image.width() * scale));
        const height = Math.max(1, Math.round(image.height() * scale));
        const surface = kit.MakeSurface(width, height);
        if (!surface) throw new Error("Native image sampling could not make a surface");
        try {
          const canvas = surface.getCanvas();
          canvas.clear(kit.TRANSPARENT);
          canvas.drawImageRectOptions(
            image,
            kit.XYWHRect(0, 0, image.width(), image.height()),
            kit.XYWHRect(0, 0, width, height),
            kit.FilterMode.Linear,
            kit.MipmapMode.None,
          );
          surface.flush();
          const pixels = canvas.readPixels(0, 0, {
            width,
            height,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          });
          if (!pixels) throw new Error("Native image sampling could not read pixels");
          return { width, height, data: new Uint8ClampedArray(pixels) };
        } finally {
          surface.dispose();
        }
      } finally {
        image.delete();
      }
    },
    async scaleImage(source, { maxDim, type = "image/jpeg", quality = 0.85 }) {
      if (type !== "image/png" && type !== "image/jpeg")
        throw new Error(`Native image scaling does not support ${type}`);
      if (!Number.isFinite(maxDim) || maxDim <= 0)
        throw new Error("Image scaling requires a positive maximum dimension");
      const image = kit.MakeImageFromEncoded(new Uint8Array(await source.arrayBuffer()));
      if (!image) throw new Error("Native image scaling could not decode the source");
      try {
        const sourceWidth = image.width();
        const sourceHeight = image.height();
        const scale = Math.min(1, maxDim / Math.max(sourceWidth, sourceHeight));
        const width = Math.max(1, Math.round(sourceWidth * scale));
        const height = Math.max(1, Math.round(sourceHeight * scale));
        const surface = kit.MakeSurface(width, height);
        if (!surface) throw new Error("Native image scaling could not make a surface");
        try {
          const canvas = surface.getCanvas();
          canvas.clear(kit.TRANSPARENT);
          canvas.drawImageRectOptions(
            image,
            kit.XYWHRect(0, 0, sourceWidth, sourceHeight),
            kit.XYWHRect(0, 0, width, height),
            kit.FilterMode.Linear,
            kit.MipmapMode.None,
          );
          surface.flush();
          const output = surface.makeImageSnapshot();
          try {
            const bytes = output.encodeToBytes(
              type === "image/jpeg" ? kit.ImageFormat.JPEG : kit.ImageFormat.PNG,
              Math.round(quality * 100),
            );
            if (!bytes) throw new Error("Native image scaling could not encode the result");
            return { blob: new Blob([new Uint8Array(bytes)], { type }), width, height };
          } finally {
            output.delete();
          }
        } finally {
          surface.dispose();
        }
      } finally {
        image.delete();
      }
    },
  };
}
