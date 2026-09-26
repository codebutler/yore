import type { CanvasKit, Canvas, Paint } from "../../../vendor/canvaskit/canvaskit.cjs";
import {
  SkiaParagraphText,
  type StyledParagraph,
  type StyledParagraphPaint,
} from "./skia-paragraph.ts";
import { singleFaceFontAssets, type NativeFontAssets } from "../font-assets.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import type { TypographyState } from "./types.ts";
import type { WrapBand } from "./float-wrap.ts";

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

  measure(
    text: string,
    style: TypographyState,
    availableWidth?: number,
    styled: StyledParagraph | null = null,
    wrap: readonly WrapBand[] | null = null,
  ): TextMetrics {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    const { width, height, baseline } = this.#paragraph.measure(
      text,
      style,
      availableWidth,
      styled,
      wrap,
    );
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
    styled: StyledParagraph | null = null,
    styledPaint: StyledParagraphPaint | null = null,
    wrap: readonly WrapBand[] | null = null,
  ): TextMetrics {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    const metrics = this.#paragraph.draw(
      canvas,
      text,
      style,
      x,
      top,
      width,
      paint.getColor(),
      styled,
      styledPaint,
      wrap,
    );
    return { width: metrics.width, height: metrics.height, baseline: metrics.baseline };
  }

  /** The index of the styled-text link under (x, y), relative to the text
   *  box's top-left, or null. */
  linkAt(
    text: string,
    style: TypographyState,
    width: number,
    styled: StyledParagraph,
    x: number,
    y: number,
    wrap: readonly WrapBand[] | null = null,
  ): number | null {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    return this.#paragraph.linkAt(text, style, width, styled, x, y, wrap);
  }

  /** The word under (x, y), relative to the text box's top-left, or "". */
  wordAt(
    text: string,
    style: TypographyState,
    width: number,
    styled: StyledParagraph | null,
    x: number,
    y: number,
    wrap: readonly WrapBand[] | null = null,
  ): string {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    return this.#paragraph.wordAt(text, style, width, styled, x, y, wrap);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#paragraph.dispose();
    this.#fonts.dispose();
  }
}
