// Canvases whose frames are pictures something else in this process has made
// already (a web engine's), as images the native library keeps: nothing draws
// in them and nothing is copied. The widget is handed over as one an engine
// draws (`transferCanvasToWorker`), inside `claim`.
import type { SkiaImage } from "../../renderer/skia-api.ts";
import type { SkiaWorkerSurfaces } from "../../renderer/skia-renderer.ts";

export interface MadePictures {
  /** Runs `handOver`, which transfers one Canvas; its frames are what `take`
   *  then answers: the newest picture, as the handle of an image of the native
   *  library, or null when there is nothing newer. The returned function says
   *  there is one. */
  claim(take: () => number | null, handOver: () => void): () => void;
  /** `rest`, with the claimed canvases beside its own. */
  over(rest: SkiaWorkerSurfaces, adopt: (image: number) => SkiaImage): SkiaWorkerSurfaces;
}

export function createMadePictures(): MadePictures {
  let claimed: { take: () => number | null; announce: (() => void) | null } | null = null;
  return {
    claim(take, handOver) {
      const mine = { take, announce: null as (() => void) | null };
      claimed = mine;
      try {
        handOver();
      } finally {
        claimed = null;
      }
      return () => mine.announce?.();
    },
    over: (rest, adopt) => ({
      ...rest,
      open(width, height, context, onFrame) {
        const mine = claimed;
        if (!mine) return rest.open(width, height, context, onFrame);
        claimed = null;
        mine.announce = onFrame;
        return {
          transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
          take() {
            const image = mine.announce ? mine.take() : null;
            return image === null ? null : adopt(image);
          },
          close() {
            mine.announce = null;
          },
        };
      },
    }),
  };
}
