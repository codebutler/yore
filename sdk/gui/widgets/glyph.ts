// Retained host-painted Glyph widget (#950).

import type { GlyphState } from "../../platform/renderer/types.ts";
import { RWidget } from "./widget.ts";

export interface RGlyphMetrics {
  readonly box: number;
  readonly icon: number;
  readonly overlay?: number;
  readonly overlayOffset?: number;
  readonly badge?: number;
  readonly accent?: number;
}

export interface RGlyphOptions extends RGlyphMetrics {
  readonly isAlias?: boolean;
  readonly isShared?: boolean;
  readonly isSyncing?: boolean;
}

/** An opaque host glyph with explicit metrics; there is no inherited size. */
export class RGlyph extends RWidget {
  #glyph: GlyphState;

  constructor(spec: unknown, options: RGlyphOptions) {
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

  glyphMetrics(metrics: RGlyphMetrics): this {
    this.#glyph = { ...this.#glyph, metrics };
    return this.content({ glyph: this.#glyph });
  }

  spec(value: unknown): this {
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
