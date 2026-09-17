import type { CanvasKit, Canvas, Paint } from "../../../vendor/canvaskit/canvaskit.cjs";
import { SkiaParagraphText } from "./skia-paragraph.ts";
import { singleFaceFontAssets, type NativeFontAssets } from "../font-assets.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import type { TypographyState } from "./types.ts";

export interface TextMetrics {
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
}

/** Owned native shaping and line layout shared by measurement and paint. */
export class SkiaText {
  readonly #paragraph: SkiaParagraphText;
  readonly #fonts: NativeFontCollection;
  #disposed = false;

  constructor(
    readonly kit: CanvasKit,
    faces:
      | NativeFontAssets<NonNullable<TypographyState["family"]>>
      | Readonly<Partial<Record<NonNullable<TypographyState["family"]>, ArrayBuffer>>>,
  ) {
    this.#fonts = new NativeFontCollection(
      kit,
      "stacks" in faces ? faces : singleFaceFontAssets(faces),
    );
    try {
      this.#paragraph = new SkiaParagraphText(kit, this.#fonts);
    } catch (error) {
      this.#fonts.dispose();
      throw error;
    }
  }

  get resourceCount(): number {
    return this.#disposed ? 0 : 1 + this.#paragraph.resourceCount;
  }

  /** Intrinsic text contributions for layout engines, measured with native shaping. */
  intrinsic(value: string, style: TypographyState): { minWidth: number; maxWidth: number } {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    const metrics = this.#paragraph.measure(value, style);
    return { minWidth: metrics.minContentWidth, maxWidth: metrics.maxContentWidth };
  }

  measure(text: string, style: TypographyState, availableWidth?: number): TextMetrics {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    const { width, height, baseline } = this.#paragraph.measure(text, style, availableWidth);
    return { width, height, baseline };
  }

  draw(
    canvas: Canvas,
    text: string,
    style: TypographyState,
    x: number,
    top: number,
    width: number,
    paint: Paint,
  ): TextMetrics {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    const metrics = this.#paragraph.draw(canvas, text, style, x, top, width, paint.getColor());
    return { width: metrics.width, height: metrics.height, baseline: metrics.baseline };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#paragraph.dispose();
    this.#fonts.dispose();
  }
}
