// A thumbnail drawn with Skia: the picture is decoded and scaled down, a page
// or a text's lines are drawn on paper, and the pixels are read back. The
// looks and sizes are the browser engine's (thumbnail-layout.ts).

import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import { pageLines } from "../page-text.ts";
import type { SkiaApi, SkiaCanvas, SkiaImage } from "../renderer/skia-api.ts";
import type { FilmPicture } from "./film.ts";
import {
  fitInside,
  GREEK_LINES,
  greekBars,
  openingLines,
  pageSize,
  sprocketHoles,
  THUMBNAIL_COLORS,
} from "../thumbnail-layout.ts";

export type NativeThumbnailSource =
  | { readonly kind: "image"; readonly bytes: Uint8Array<ArrayBuffer>; readonly finished?: boolean }
  | { readonly kind: "page"; readonly pixels: CanvasPixels }
  | { readonly kind: "text"; readonly bytes: Uint8Array; readonly page?: boolean }
  | { readonly kind: "film"; readonly picture: FilmPicture };

type Size = { readonly width: number; readonly height: number };

/** The thumbnail of `source` in a `size` square; null when it is no picture
 *  Skia decodes. (How large a picture may be is unpacks-small.ts's, asked
 *  before.) */
export function drawThumbnail(
  kit: SkiaApi,
  source: NativeThumbnailSource,
  size: number,
): CanvasPixels | null {
  switch (source.kind) {
    case "film":
      return drawFilm(kit, source.picture, size);
    case "image": {
      const image = kit.MakeImageFromEncoded(source.bytes);
      if (!image) return null;
      try {
        const area = fitInside(image.width(), image.height(), size);
        return drawn(
          kit,
          area,
          (canvas) => {
            scaled(kit, canvas, image, area, source.finished);
          },
          !source.finished,
        );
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
      const words = new TextDecoder().decode(source.bytes);
      const lines = source.page ? pageLines(words, GREEK_LINES) : openingLines(words);
      return drawn(kit, area, (canvas) => {
        canvas.clear(kit.parseColorString(THUMBNAIL_COLORS.paper));
        for (const bar of greekBars(lines, area.width, area.height))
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

/** A picture of a film in a `size` square, between the edges of a strip. */
function drawFilm(kit: SkiaApi, picture: FilmPicture, size: number): CanvasPixels {
  const image = kit.MakeImage(pixelInfo(kit, picture), picture.pixels, picture.stride);
  if (!image) throw new Error("Could not make an image of a film");
  try {
    const area = fitInside(picture.width, picture.height, size);
    const { width, height } = area;
    return drawn(
      kit,
      area,
      (canvas) => {
        scaled(kit, canvas, image, area, true);
        const band = Math.max(2, Math.round(height * 0.13));
        const { xs, size: hole } = sprocketHoles(width, band);
        const inset = Math.round((band - hole) / 2);
        for (const top of [0, height - band]) {
          fill(kit, canvas, THUMBNAIL_COLORS.film, kit.XYWHRect(0, top, width, band));
          for (const x of xs)
            fill(
              kit,
              canvas,
              THUMBNAIL_COLORS.sprocket,
              kit.XYWHRect(x, top + inset, hole, hole),
            );
        }
      },
      false,
    );
  } finally {
    image.delete();
  }
}

const pixelInfo = (kit: SkiaApi, { width, height }: Size) => ({
  width,
  height,
  colorType: kit.ColorType.RGBA_8888,
  alphaType: kit.AlphaType.Unpremul,
  colorSpace: kit.ColorSpace.SRGB,
});

/** What `draw` draws at `area`, with the thin frame every thumbnail has, or
 *  without where it has one already. */
function drawn(
  kit: SkiaApi,
  area: Size,
  draw: (canvas: SkiaCanvas) => void,
  framed = true,
): CanvasPixels {
  const { width, height } = area;
  const surface = kit.MakeSurface(width, height);
  if (!surface) throw new Error("Could not make a thumbnail's surface");
  try {
    const canvas = surface.getCanvas();
    canvas.clear(kit.TRANSPARENT);
    draw(canvas);
    const edges = [
      kit.XYWHRect(0, 0, width, 1),
      kit.XYWHRect(0, height - 1, width, 1),
      kit.XYWHRect(0, 1, 1, height - 2),
      kit.XYWHRect(width - 1, 1, 1, height - 2),
    ];
    for (const edge of framed ? edges : []) fill(kit, canvas, THUMBNAIL_COLORS.frame, edge);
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
 *  is halved until it is near its size, so every pixel of it counts. `smooth`:
 *  a thumbnail made already is never enlarged by blocks. */
function scaled(
  kit: SkiaApi,
  canvas: SkiaCanvas,
  image: SkiaImage,
  area: Size,
  smooth = false,
): void {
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
    const enlarged = !smooth && from.width() < area.width;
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
