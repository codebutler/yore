import { createModuleWorker } from "./make-worker.ts";
import type { PixelEncodingHost } from "./pixel-encoding.ts";

type EncodingOutcome = { readonly blob: Blob } | { readonly failure: unknown };

/** Each browser request owns a short-lived worker, so a failed codec cannot
 * strand pending jobs or retain a camera-sized pixel buffer. */
export const browserPixelEncoding: PixelEncodingHost = {
  encodePixels(pixels, encoding) {
    return new Promise((resolve, reject) => {
      const worker = createModuleWorker(
        new URL("./browser-pixel-encoding-worker.ts", import.meta.url),
      );
      let finishing = false;
      const fail = (reason: unknown) => {
        // Preserve the codec/host's original rejection identity, including non-Error reasons.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(reason);
      };
      const finish = (outcome: EncodingOutcome) => {
        if (finishing) return;
        finishing = true;
        const completed = () => {
          if ("failure" in outcome) fail(outcome.failure);
          else resolve(outcome.blob);
        };
        const cleanupFailed = (reason: unknown) => {
          fail(
            "failure" in outcome
              ? new AggregateError(
                  [outcome.failure, reason],
                  "Image encoding and worker cleanup failed",
                )
              : reason,
          );
        };
        try {
          const terminated = worker.terminate();
          // Browser termination is synchronous: retain its existing settlement
          // timing. Hosts with asynchronous retirement own that completion too.
          if (terminated) void terminated.then(completed, cleanupFailed);
          else completed();
        } catch (error) {
          cleanupFailed(error);
        }
      };
      worker.onerror = (event) => {
        finish({ failure: new Error(event.message || "Image encoding worker failed") });
      };
      worker.onmessageerror = () => {
        finish({ failure: new Error("Image encoding worker returned an unreadable response") });
      };
      worker.onmessage = ({ data }: MessageEvent<{ blob?: Blob; error?: string }>) => {
        finish(
          data.blob
            ? { blob: data.blob }
            : { failure: new Error(data.error || "Image encoding failed") },
        );
      };
      try {
        // Preserve the caller's pixels while transferring our owned copy.
        const data = new Uint8ClampedArray(pixels.data);
        worker.postMessage({ pixels: { ...pixels, data }, encoding }, [data.buffer]);
      } catch (error) {
        finish({ failure: error });
      }
    });
  },
};
