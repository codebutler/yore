/** A lazy CanvasKit owner: no paragraph handle crosses the worker boundary. */
import { loadDrawingKit } from "../drawing/canvaskit-surface.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import { SkiaParagraphText } from "./skia-paragraph.ts";
import type { MeasureRequest, MeasureWorkerInit } from "./skia-measure-thread.ts";

const scope = self;
let ready: Promise<SkiaParagraphText>;
scope.onmessage = ({ data }: MessageEvent<MeasureWorkerInit | MeasureRequest>) => {
  if (data.type === "init") {
    ready = loadDrawingKit({ root: data.root }).then(
      (kit) =>
        new SkiaParagraphText(kit, new NativeFontCollection(kit, data.fonts), {
          missingGlyphs: () => {},
        }),
    );
    return;
  }
  void ready
    .then((text) => {
      const metrics = text.measure(data.text, data.style, data.width, data.styled, data.wrap);
      scope.postMessage({ id: data.id, metrics });
    })
    .catch((error: unknown) => scope.postMessage({ id: data.id, error: String(error) }));
};
