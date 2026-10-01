// Renderer-neutral glyph vocabulary (#950).

import type { CanvasPixels } from "./canvas-values-contract.ts";

/** A named icon mask from the renderer's `px-*` icon vocabulary. */
export type GlyphIcon = `px-${string}`;

export interface GlyphComposite {
  readonly img?: string;
  readonly avatarImg?: string;
  readonly fileImg?: string;
  /** An icon given as pixels (a guest program's own window icon), drawn like `avatarImg`. */
  readonly pixels?: CanvasPixels;
  readonly base?: GlyphIcon;
  readonly inside?: GlyphIcon;
  readonly overlay?: GlyphIcon;
}

export type GlyphSpec = GlyphIcon | GlyphComposite;
