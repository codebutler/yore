// Renderer-neutral glyph vocabulary (#950).

import type { CanvasPixels } from "./canvas-values-contract.ts";

/** A named icon mask from the renderer's `px-*` icon vocabulary. */
export type GlyphIcon = `px-${string}`;

export interface GlyphComposite {
  readonly img?: string;
  readonly avatarImg?: string;
  readonly fileImg?: string;
  /**
   * An icon given as pixels (a guest program's own window icon), drawn like `avatarImg`.
   *
   * @wren-ts-only An icon given as raw pixels is for programs that produce pixels themselves
   * (an emulator's guest windows); a Wren program names its glyph.
   */
  readonly pixels?: CanvasPixels;
  readonly base?: GlyphIcon;
  readonly inside?: GlyphIcon;
  readonly overlay?: GlyphIcon;
}

export type GlyphSpec = GlyphIcon | GlyphComposite;
