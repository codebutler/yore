// The worker side of svg-raster-thread.ts on a native host: its own Skia
// (the library keeps each thread's objects apart), an SVG document drawn on
// a raster surface at the size the drawing thread would give it, and the
// pixels read back and transferred.

import type { WorkerScope } from "../../worker-scope.ts";
import type { SvgRasterReply, SvgRasterRequest } from "../../svg-raster-thread.ts";
import { svgImageSize } from "../../renderer/svg-image-size.ts";
import { createNativeSkia } from "./ffi.ts";

export function serveSvgRaster(scope: WorkerScope<SvgRasterRequest, SvgRasterReply>): void {
  let skia: ReturnType<typeof open> | null = null;
  scope.onMessage((message) => {
    if (message.type === "open") {
      skia = open(message.library);
      return;
    }
    try {
      if (!skia) throw new Error("SVG raster worker has no Skia library");
      const started = performance.now();
      const pixels = skia.draw(new Uint8Array(message.bytes));
      const data = pixels.data.buffer as ArrayBuffer;
      scope.postMessage(
        {
          id: message.id,
          width: pixels.width,
          height: pixels.height,
          data,
          ms: performance.now() - started,
        },
        [data],
      );
    } catch (error) {
      scope.postMessage({
        id: message.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

function open(library: string) {
  const { kit } = createNativeSkia(library);
  if (!kit.MakeSVG) throw new Error("This Skia library does not draw SVG documents");
  const makeSvg = kit.MakeSVG.bind(kit);
  const fonts = kit.TypefaceFontProvider.Make();
  return {
    draw(bytes: Uint8Array) {
      const document = makeSvg(fonts, bytes);
      if (!document) throw new Error("Invalid SVG image");
      try {
        const { width, height } = svgImageSize(bytes, document.width, document.height);
        const surface = kit.MakeSurface(width, height);
        if (!surface) throw new Error("Could not create an SVG image surface");
        try {
          const canvas = surface.getCanvas();
          canvas.clear(kit.TRANSPARENT);
          document.render(canvas, 0, 0, width, height);
          const data = canvas.readPixels(0, 0, {
            width,
            height,
            alphaType: kit.AlphaType.Unpremul,
            colorType: kit.ColorType.RGBA_8888,
            colorSpace: kit.ColorSpace.SRGB,
          });
          if (!data) throw new Error("Could not read an SVG image's pixels");
          return { width, height, data };
        } finally {
          surface.dispose();
        }
      } finally {
        document.delete();
      }
    },
  };
}
