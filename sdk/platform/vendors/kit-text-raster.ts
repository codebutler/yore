import { requiredValue as checkedInvariant } from "../required-value.ts";
// Text for worker engines whose software Canvas2D draws with fillText. A
// browser worker's OffscreenCanvas has its own text; a native worker has none,
// so this rasterizes CSS-font text with CanvasKit and the bundled Liberation
// faces (metric-compatible with Arial, Times New Roman and Courier New).
import type { CanvasKit, Font, Typeface } from "../../../vendor/canvaskit/canvaskit.cjs";
import { loadDrawingKit } from "../drawing/canvaskit-surface.ts";
import type { SoftwareTextImage, SoftwareTextRaster } from "../../std/software-canvas2d.ts";

type Family = "sans" | "serif" | "mono";
const FACES: Record<Family, { regular: string; bold: string }> = {
  sans: { regular: "LiberationSans-Regular.ttf", bold: "LiberationSans-Bold.ttf" },
  serif: { regular: "LiberationSerif-Regular.ttf", bold: "LiberationSerif-Bold.ttf" },
  mono: { regular: "LiberationMono-Regular.ttf", bold: "LiberationMono-Bold.ttf" },
};

interface ParsedFont {
  readonly family: Family;
  readonly bold: boolean;
  readonly size: number;
}

/** The parts of a CSS font shorthand this raster honours: weight, pixel size
 *  and a generic family. */
export function parseCssFont(font: string): ParsedFont {
  const size = /(\d+(?:\.\d+)?)px/i.exec(font);
  const family = font.slice(size ? size.index + size[0].length : 0).toLowerCase();
  return {
    bold: /\b(bold|[6-9]00)\b/i.test(font),
    size: size ? Number(size[1]) : 10,
    family: /mono|courier|consol/.test(family)
      ? "mono"
      : /serif|times|georgia/.test(family) && !/sans/.test(family)
        ? "serif"
        : "sans",
  };
}

/** Loads CanvasKit and the faces from under `root`, then answers synchronously. */
export async function loadKitTextRaster(root: string): Promise<SoftwareTextRaster> {
  const kit: CanvasKit = await loadDrawingKit({ root, software: true });
  const typefaces = new Map<string, Typeface>();
  for (const pair of Object.values(FACES))
    for (const file of [pair.regular, pair.bold]) {
      const bytes = await (await fetch(new URL(`fonts/${file}`, root))).arrayBuffer();
      const face = kit.Typeface.MakeTypefaceFromData(bytes);
      if (!face) throw new Error(`text raster: cannot read fonts/${file}`);
      typefaces.set(file, face);
    }
  const fonts = new Map<string, Font>();
  const fontFor = (css: string): Font => {
    let font = fonts.get(css);
    if (!font) {
      const parsed = parseCssFont(css);
      const file = parsed.bold ? FACES[parsed.family].bold : FACES[parsed.family].regular;
      const typeface = typefaces.get(file);
      if (!typeface) throw new Error(`text raster: missing loaded face ${file}`);
      font = new kit.Font(typeface, parsed.size);
      font.setEdging(kit.FontEdging.AntiAlias);
      fonts.set(css, font);
    }
    return font;
  };
  const measure = (css: string, text: string): number => {
    if (!text) return 0;
    const font = fontFor(css);
    let width = 0;
    for (const advance of font.getGlyphWidths(font.getGlyphIDs(text))) width += advance;
    return width;
  };
  return {
    measure,
    draw(css, text, baseline): SoftwareTextImage {
      const font = fontFor(css);
      const metrics = font.getMetrics();
      const ascent = -metrics.ascent;
      const descent = metrics.descent;
      const width = Math.max(1, Math.ceil(measure(css, text)) + 2);
      const height = Math.max(1, Math.ceil(ascent + descent) + 2);
      // The baseline's distance below the image's top edge.
      const below = 1 + ascent;
      const top =
        baseline === "top" || baseline === "hanging"
          ? 0
          : baseline === "middle"
            ? -Math.round((ascent + descent) / 2)
            : baseline === "bottom" || baseline === "ideographic"
              ? -Math.round(ascent + descent)
              : -Math.round(ascent);
      const surface = kit.MakeSurface(width, height);
      if (!surface) throw new Error("text raster: no surface");
      const paint = new kit.Paint();
      try {
        paint.setColor(kit.WHITE);
        paint.setAntiAlias(true);
        const canvas = surface.getCanvas();
        canvas.clear(kit.TRANSPARENT);
        canvas.drawText(text, 1, below, paint, font);
        const pixels = canvas.readPixels(0, 0, {
          width,
          height,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        });
        const coverage = new Uint8Array(width * height);
        if (pixels)
          for (let i = 0; i < coverage.length; i++)
            coverage[i] = checkedInvariant(pixels[i * 4 + 3], "required pixels[i * 4 + 3]");
        return { left: -1, top: top - 1, width, height, coverage };
      } finally {
        paint.delete();
        surface.delete();
      }
    },
  };
}
