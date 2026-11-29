import type { NativeFontAssets } from "../font-assets.ts";
import type { TypographyState } from "./types.ts";
import type { ParagraphTypography, StyledParagraph } from "./skia-paragraph.ts";
import type { WrapBand } from "./float-wrap.ts";

export interface MeasureWorkerInit {
  readonly type: "init";
  readonly root: string;
  readonly fonts: NativeFontAssets<NonNullable<TypographyState["family"]>>;
}
export interface MeasureRequest {
  readonly type: "measure";
  readonly id: number;
  readonly text: string;
  readonly style: ParagraphTypography;
  readonly width?: number;
  readonly styled: StyledParagraph | null;
  readonly wrap: readonly WrapBand[] | null;
}

/** Cold WASM/font loading gets a minute; shaping gets another millisecond
 * per UTF-16 unit (118K: ~3 minutes, 3MB: ~50 minutes). A stalled worker still
 * retires eventually, without a fixed 60s cutoff for large valid requests. */
export function measureTimeoutMs(length: number): number {
  return 60_000 + length;
}
