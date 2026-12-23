// A thumbnail drawn with Skia: the picture is decoded and scaled down, a page
// or a text's lines are drawn on paper, and the pixels are read back. The
// looks and sizes are the browser engine's (thumbnail-layout.ts).

import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import { MAX_PICTURE_PIXELS } from "../renderer/picture-limit.ts";
import type { SkiaApi, SkiaCanvas, SkiaImage } from "../renderer/skia-api.ts";
import { fitInside, greekBars, pageSize, THUMBNAIL_COLORS } from "../thumbnail-layout.ts";

export type NativeThumbnailSource =
  | { readonly kind: "image"; readonly bytes: Uint8Array }
  | { readonly kind: "page"; readonly pixels: CanvasPixels }
  | { readonly kind: "text"; readonly lines: readonly string[] };

type Size = { readonly width: number; readonly height: number };

/** The thumbnail of `source` in a `size` square; null when it is no picture
 *  Skia decodes, or too large a one. */
export function drawThumbnail(
  kit: SkiaApi,
  source: NativeThumbnailSource,
  size: number,
): CanvasPixels | null {
  switch (source.kind) {
    case "image": {
      const image = kit.MakeImageFromEncoded(source.bytes);
      if (!image) return null;
      try {
        if (image.width() * image.height() > MAX_PICTURE_PIXELS) return null;
        const area = fitInside(image.width(), image.height(), size);
        return drawn(kit, area, (canvas) => {
          scaled(kit, canvas, image, area);
        });
      } finally {
        image.delete();
      }
    }
    case "page": {
      const { width, height, data } = source.pixels;
      const image = kit.MakeImage(pixelInfo(kit, { width, height }), data, width * 4);
      if (!image) throw new Error("Could not make an image of a page");
      try {
        const area = fitInside(width, height, size);
        return drawn(kit, area, (canvas) => {
          canvas.clear(kit.parseColorString(THUMBNAIL_COLORS.paper));
          scaled(kit, canvas, image, area);
        });
      } finally {
        image.delete();
      }
    }
    case "text": {
      const area = pageSize(size);
      return drawn(kit, area, (canvas) => {
        canvas.clear(kit.parseColorString(THUMBNAIL_COLORS.paper));
        for (const bar of greekBars(source.lines, area.width, area.height))
          fill(
            kit,
            canvas,
            bar.heading ? THUMBNAIL_COLORS.heading : THUMBNAIL_COLORS.ink,
            kit.XYWHRect(bar.x, bar.y, bar.width, bar.height),
          );
      });
    }
  }
}

const pixelInfo = (kit: SkiaApi, { width, height }: Size) => ({
  width,
  height,
  colorType: kit.ColorType.RGBA_8888,
  alphaType: kit.AlphaType.Unpremul,
  colorSpace: kit.ColorSpace.SRGB,
});

/** What `draw` draws at `area`, with the thin frame every thumbnail has. */
function drawn(kit: SkiaApi, area: Size, draw: (canvas: SkiaCanvas) => void): CanvasPixels {
  const { width, height } = area;
  const surface = kit.MakeSurface(width, height);
  if (!surface) throw new Error("Could not make a thumbnail's surface");
  try {
    const canvas = surface.getCanvas();
    canvas.clear(kit.TRANSPARENT);
    draw(canvas);
    for (const edge of [
      kit.XYWHRect(0, 0, width, 1),
      kit.XYWHRect(0, height - 1, width, 1),
      kit.XYWHRect(0, 1, 1, height - 2),
      kit.XYWHRect(width - 1, 1, 1, height - 2),
    ])
      fill(kit, canvas, THUMBNAIL_COLORS.frame, edge);
    surface.flush();
    const pixels = canvas.readPixels(0, 0, pixelInfo(kit, area));
    if (!pixels) throw new Error("Could not read a thumbnail's pixels");
    return { width, height, data: new Uint8ClampedArray(pixels) };
  } finally {
    surface.dispose();
  }
}

function fill(kit: SkiaApi, canvas: SkiaCanvas, color: string, rect: Float32Array): void {
  const paint = new kit.Paint();
  try {
    paint.setColor(kit.parseColorString(color));
    paint.setAntiAlias(false);
    canvas.drawRect(rect, paint);
  } finally {
    paint.delete();
  }
}

/** Draws `image` over the whole of `area`. One smaller than
 *  its square (an icon, pixel art) is enlarged block by block. A larger one
 *  is halved until it is near its size, so every pixel of it counts. */
function scaled(kit: SkiaApi, canvas: SkiaCanvas, image: SkiaImage, area: Size): void {
  let from = image;
  try {
    while (from.width() >= area.width * 2 && from.height() >= area.height * 2) {
      const half = {
        width: Math.max(area.width, Math.floor(from.width() / 2)),
        height: Math.max(area.height, Math.floor(from.height() / 2)),
      };
      const surface = kit.MakeSurface(half.width, half.height);
      if (!surface) throw new Error("Could not make a surface to scale a picture on");
      try {
        const smaller = surface.getCanvas();
        smaller.clear(kit.TRANSPARENT);
        stretch(kit, smaller, from, half, kit.FilterMode.Linear);
        surface.flush();
        const next = surface.makeImageSnapshot();
        if (from !== image) from.delete();
        from = next;
      } finally {
        surface.dispose();
      }
    }
    const enlarged = from.width() < area.width;
    stretch(kit, canvas, from, area, enlarged ? kit.FilterMode.Nearest : kit.FilterMode.Linear);
  } finally {
    if (from !== image) from.delete();
  }
}

function stretch(
  kit: SkiaApi,
  canvas: SkiaCanvas,
  image: SkiaImage,
  to: Size,
  filter: SkiaApi["FilterMode"]["Linear"],
): void {
  canvas.drawImageRectOptions(
    image,
    kit.XYWHRect(0, 0, image.width(), image.height()),
    kit.XYWHRect(0, 0, to.width, to.height),
    filter,
    kit.MipmapMode.None,
  );
}
