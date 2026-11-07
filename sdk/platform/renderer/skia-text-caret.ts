import type { InputColor, SkiaApi, SkiaCanvas, SkiaPaint } from "./skia-api.ts";
import type { Rect } from "./types.ts";
import type { TextCaretStyle } from "./text-caret.ts";

/** A block uses the text's ink and reverses the covered glyph into the surface colour. */
export function drawTextCaret(
  kit: SkiaApi,
  canvas: SkiaCanvas,
  paint: SkiaPaint,
  rect: Rect,
  style: TextCaretStyle,
  foreground: InputColor,
  background: InputColor,
  drawGlyphs: () => void,
): void {
  const box = kit.LTRBRect(rect.left, rect.top, rect.right, rect.bottom);
  paint.setColor(foreground);
  canvas.drawRect(box, paint);
  if (style !== "block") return;
  const filter = kit.ColorFilter.MakeBlend(background, kit.BlendMode.SrcIn);
  const layer = new kit.Paint();
  canvas.save();
  try {
    canvas.clipRect(box, kit.ClipOp.Intersect, false);
    layer.setColorFilter(filter);
    canvas.saveLayer(layer);
    try {
      drawGlyphs();
    } finally {
      canvas.restore();
    }
  } finally {
    canvas.restore();
    layer.delete();
    filter.delete();
  }
}
