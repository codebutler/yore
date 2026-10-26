import { loadDrawingKit } from "../drawing/canvaskit-surface.ts";
import { SkiaTextRaster } from "./skia-text-raster.ts";
import type { MeasureWorkerInit } from "./skia-measure-thread.ts";
import type { TextRasterRequest } from "./skia-text-raster-thread.ts";

const scope = self as unknown as {
  postMessage(value: unknown, transfer?: Transferable[]): void;
  onmessage: (event: MessageEvent<MeasureWorkerInit | TextRasterRequest>) => void;
};
let ready: Promise<SkiaTextRaster>;
scope.onmessage = ({ data }) => {
  if (data.type === "init") {
    ready = loadDrawingKit({ root: data.root }).then((kit) => new SkiaTextRaster(kit, data.fonts));
    return;
  }
  void ready
    .then((raster) => {
      if (data.type === "drop") {
        raster.drop(data.input);
        return;
      }
      if (data.type === "measure") {
        scope.postMessage({ id: data.id, result: raster.measure(data.request, data.input) });
        return;
      }
      if (data.type === "editing-query") {
        scope.postMessage({
          id: data.id,
          result: raster.query(data.input, data.method, data.args),
        });
        return;
      }
      const result = raster.raster(data.input, data.tile, data.selection);
      const pixels = new Uint8Array(result.pixels);
      scope.postMessage({ id: data.id, result: { ...result, pixels } }, [pixels.buffer]);
    })
    .catch((error: unknown) => {
      if (data.type !== "drop") scope.postMessage({ id: data.id, error: String(error) });
    });
};
