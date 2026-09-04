// Renderer-neutral glyph vocabulary (#950).

/** A named icon mask from the renderer's `px-*` icon vocabulary. */
export type GlyphIcon = `px-${string}`;

export interface GlyphComposite {
  readonly img?: string;
  readonly avatarImg?: string;
  readonly fileImg?: string;
  readonly base?: GlyphIcon;
  readonly inside?: GlyphIcon;
  readonly overlay?: GlyphIcon;
}

export type GlyphSpec = GlyphIcon | GlyphComposite;
