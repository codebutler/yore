import { EditingCapacity, EditingSelectionOverflow } from "./skia-editing-proxy.ts";
import { loadDrawingKit } from "../drawing/canvaskit-surface.ts";
import type { RasterParagraphInput } from "./skia-text-raster.ts";
import { SkiaTextRaster } from "./skia-text-raster.ts";
import type { MeasureWorkerInit } from "./skia-measure-thread.ts";
import type { TextRasterRequest } from "./skia-text-raster-thread.ts";

const scope = self as unknown as {
  postMessage(value: unknown, transfer?: Transferable[]): void;
  onmessage: (event: MessageEvent<MeasureWorkerInit | TextRasterRequest>) => void;
};
const layouts = new Map<number, RasterParagraphInput>();
let ready: Promise<SkiaTextRaster>;
scope.onmessage = ({ data }) => {
  if (data.type === "init") {
    ready = loadDrawingKit({ root: data.root }).then((kit) => new SkiaTextRaster(kit, data.fonts));
    return;
  }
  void ready
    .catch((error: unknown) => {
      if (data.type !== "drop")
        scope.postMessage({ id: data.id, error: String(error), fatal: true });
      return null;
    })
    .then((raster) => {
      if (!raster) return;
      if (data.type === "drop") {
        raster.drop(data.input);
        if (data.layoutId !== undefined) layouts.delete(data.layoutId);
        return;
      }
      if (data.type === "measure") {
        scope.postMessage({
          id: data.id,
          result: raster.measure(data.request, data.input),
        });
        return;
      }
      if (data.type === "editing-query") {
        if (data.input) layouts.set(data.layoutId, data.input);
        const input = layouts.get(data.layoutId);
        if (!input) throw new Error("Unknown editor layout");
        scope.postMessage({
          id: data.id,
          result: raster.queryBatch(input, data.calls),
        });
        return;
      }
      const result = raster.raster(data.input, data.tile, data.selection);
      const pixels = new Uint8Array(result.pixels);
      scope.postMessage({ id: data.id, result: { ...result, pixels } }, [pixels.buffer]);
    })
    .catch((error: unknown) => {
      if (data.type !== "drop")
        scope.postMessage({
          id: data.id,
          error: String(error),
          capacity: error instanceof EditingCapacity,
          selection: error instanceof EditingSelectionOverflow,
        });
    });
};
