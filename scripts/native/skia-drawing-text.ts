import type { DrawingText } from "../../sdk/platform/drawing/skia-surface.ts";
import type { FontSpec } from "../../sdk/platform/drawing/surfaces.ts";
import type {
  SkiaApi,
  SkiaPaint,
  SkiaParagraph,
  SkiaTypefaceFontProvider,
} from "../../sdk/platform/renderer/skia-api.ts";
import { CORE_FONT_FACES } from "../../sdk/platform/font-assets.ts";

/** Native paragraphs preserve the Painter's foreground paint (including
 * shaders/strokes). Every transient builder, paragraph and background is owned
 * by one synchronous operation; the caller owns the registered font provider. */
export function createSkiaDrawingText(kit: SkiaApi, fonts: SkiaTypefaceFontProvider): DrawingText {
  function paragraph(value: string, font: FontSpec | null, paint: SkiaPaint | null): SkiaParagraph {
    const name = font?.name ?? "";
    const family =
      name === "display"
        ? CORE_FONT_FACES.bitcount.family
        : name === "code" || name === "classic-mono" || name === "technical"
          ? CORE_FONT_FACES.krypton.family
          : CORE_FONT_FACES.vt323.family;
    const style = {
      fontFamilies: [family],
      fontSize: font?.size ?? 14,
      fontStyle: {
        weight: font?.bold ? kit.FontWeight.Bold : kit.FontWeight.Normal,
        slant: font?.italic ? kit.FontSlant.Italic : kit.FontSlant.Upright,
      },
    };
    const builder = kit.ParagraphBuilder.MakeFromFontProvider(
      new kit.ParagraphStyle({ textStyle: style }),
      fonts,
    );
    let background: SkiaPaint | null = null;
    let result: SkiaParagraph | null = null;
    try {
      if (paint) {
        background = new kit.Paint();
        background.setColor(kit.Color4f(0, 0, 0, 0));
        builder.pushPaintStyle(new kit.TextStyle(style), paint, background);
      }
      builder.addText(value);
      result = builder.build();
      result.layout(1e9);
      return result;
    } catch (error) {
      result?.delete();
      throw error;
    } finally {
      builder.delete();
      background?.delete();
    }
  }
  return {
    measure(value, font) {
      const p = paragraph(value, font, null);
      try {
        return p.getMaxIntrinsicWidth();
      } finally {
        p.delete();
      }
    },
    ascent(font) {
      const p = paragraph("M", font, null);
      try {
        return p.getAlphabeticBaseline();
      } finally {
        p.delete();
      }
    },
    draw(canvas, value, x, y, paint, font) {
      const p = paragraph(value, font, paint);
      try {
        canvas.drawParagraph(p, x, y - p.getAlphabeticBaseline());
      } finally {
        p.delete();
      }
    },
  };
}
