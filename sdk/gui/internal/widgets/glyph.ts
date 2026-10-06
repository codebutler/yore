// Retained host-painted Glyph widget (#950).

import type { GlyphSpec, GlyphState } from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type { GlyphComposite, GlyphIcon, GlyphSpec } from "../../../platform/renderer/types.ts";

/** A glyph's sizes, in pixels. */
export interface GlyphMetrics {
  /** The square the glyph occupies. */
  readonly box: number;
  /** The icon drawn in it. */
  readonly icon: number;
  /** An overlay drawn over the icon (a file type's mark). */
  readonly overlay?: number;
  /** How far the overlay sits from the corner. */
  readonly overlayOffset?: number;
  /** An icon drawn inside another (a folder's contents). */
  readonly inside?: number;
  /** The alias, shared and syncing badges. */
  readonly badge?: number;
  /** An accent mark. */
  readonly accent?: number;
}

/** A glyph's sizes and badges. */
export interface GlyphOptions extends GlyphMetrics {
  /** Shows the alias badge. */
  readonly isAlias?: boolean;
  /** Shows the shared badge. */
  readonly isShared?: boolean;
  /** Shows the syncing badge. */
  readonly isSyncing?: boolean;
}

/**
 * A file's or an app's picture, drawn by the host from a spec (an icon, an
 * image, a composite) at explicit sizes, with its alias, shared and syncing
 * badges. Filer's and the desktop's icons are Glyphs.
 *
 * @wren-control icon=folder size=32x32 min=16x16 event=Click
 * @wren-category Pictures
 */
export class Glyph extends Widget {
  #glyph: GlyphState;

  /** A glyph of `spec` (null: none yet) at the sizes `options` gives
   *  (a 32px box, a 24px icon by default). */
  constructor(spec: GlyphSpec | null = null, options: GlyphOptions = { box: 32, icon: 24 }) {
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

  /** Sets the glyph's sizes. */
  glyphMetrics(metrics: GlyphMetrics): this {
    this.#glyph = { ...this.#glyph, metrics };
    return this.content({ glyph: this.#glyph });
  }

  /**
   * Shows a `px-` icon by its name ("folder", "file"; "" for none) — the
   * simple picture `spec` also takes.
   *
   * @wren-design label=Icon
   * @wren-default "file"
   */
  iconName(name: string): this {
    return this.spec(name ? (`px-${name.replace(/^px-/, "")}` as GlyphSpec) : null);
  }

  /** The icon's name when the picture is a plain `px-` icon, else "". */
  getIconName(): string {
    const spec = this.#glyph.spec;
    return typeof spec === "string" ? spec.replace(/^px-/, "") : "";
  }

  /** Shows another picture (null: none). */
  spec(value: GlyphSpec | null): this {
    this.#glyph = { ...this.#glyph, spec: value };
    return this.content({ glyph: this.#glyph });
  }

  /** Tints a monochrome icon in the text colour around it. */
  inheritForeground(value = true): this {
    this.#glyph = { ...this.#glyph, inheritForeground: value };
    return this.content({ glyph: this.#glyph });
  }

  /** Shows or hides the syncing badge. */
  syncing(value: boolean): this {
    this.#glyph = { ...this.#glyph, isSyncing: value };
    return this.content({ glyph: this.#glyph });
  }
}
