import { createModuleWorker } from "./make-worker.ts";
import type { PixelEncodingHost } from "./pixel-encoding.ts";

/** Each browser request owns a short-lived worker, so a failed codec cannot
 * strand pending jobs or retain a camera-sized pixel buffer. */
export const browserPixelEncoding: PixelEncodingHost = {
  encodePixels(pixels, encoding) {
    return new Promise((resolve, reject) => {
      const worker = createModuleWorker(
        new URL("./browser-pixel-encoding-worker.ts", import.meta.url),
      );
      const finish = () => worker.terminate();
      worker.onerror = (event) => {
        finish();
        reject(new Error(event.message || "Image encoding worker failed"));
      };
      worker.onmessageerror = () => {
        finish();
        reject(new Error("Image encoding worker returned an unreadable response"));
      };
      worker.onmessage = ({ data }: MessageEvent<{ blob?: Blob; error?: string }>) => {
        finish();
        if (data.blob) resolve(data.blob);
        else reject(new Error(data.error || "Image encoding failed"));
      };
      try {
        // Preserve the caller's pixels while transferring our owned copy.
        const data = new Uint8ClampedArray(pixels.data);
        worker.postMessage({ pixels: { ...pixels, data }, encoding }, [data.buffer]);
      } catch (error) {
        finish();
        reject(error);
      }
    });
  },
};
