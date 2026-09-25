// Retained host-painted Glyph widget (#950).

import type { GlyphSpec, GlyphState } from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type { GlyphComposite, GlyphIcon, GlyphSpec } from "../../../platform/renderer/types.ts";

export interface GlyphMetrics {
  readonly box: number;
  readonly icon: number;
  readonly overlay?: number;
  readonly overlayOffset?: number;
  readonly inside?: number;
  readonly badge?: number;
  readonly accent?: number;
}

export interface GlyphOptions extends GlyphMetrics {
  readonly isAlias?: boolean;
  readonly isShared?: boolean;
  readonly isSyncing?: boolean;
}

/** An opaque host glyph with explicit metrics; there is no inherited size. */
export class Glyph extends Widget {
  #glyph: GlyphState;

  constructor(spec: GlyphSpec | null, options: GlyphOptions) {
    super("glyph");
    this.#glyph = {
      spec,
      metrics: options,
      isAlias: options.isAlias ?? false,
      isShared: options.isShared ?? false,
      isSyncing: options.isSyncing ?? false,
    };
    this.content({ glyph: this.#glyph });
  }

  glyphMetrics(metrics: GlyphMetrics): this {
    this.#glyph = { ...this.#glyph, metrics };
    return this.content({ glyph: this.#glyph });
  }

  spec(value: GlyphSpec | null): this {
    this.#glyph = { ...this.#glyph, spec: value };
    return this.content({ glyph: this.#glyph });
  }

  inheritForeground(value = true): this {
    this.#glyph = { ...this.#glyph, inheritForeground: value };
    return this.content({ glyph: this.#glyph });
  }

  syncing(value: boolean): this {
    this.#glyph = { ...this.#glyph, isSyncing: value };
    return this.content({ glyph: this.#glyph });
  }
}
