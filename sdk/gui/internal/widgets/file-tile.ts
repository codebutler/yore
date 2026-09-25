// The file tile of an icon view (#950): a file's glyph over its name, with
// the alias, shared-folder and syncing badges. The file manager's icon mode
// and Wrench's New Project dialog (Existing tab) both draw it, inside an
// IconGrid tile. Resolving the glyph and the badges from a file is the
// caller's (it needs the file system); the tile only draws them.

import { Glyph, type GlyphSpec } from "./glyph.ts";
import { IconGridLabel } from "./icon-grid-label.ts";
import { Span } from "./span.ts";
import { foregroundColor } from "./widget.ts";

export interface FileTileBadges {
  readonly isAlias?: boolean;
  readonly isShared?: boolean;
  /** Mid-transfer in a synced folder: which way, or null when idle. */
  readonly syncing?: FileTileSync;
}

export type FileTileSync = "up" | "down" | null;

const SYNC_TOOLTIP = { up: "Uploading…", down: "Downloading…" } as const;

export class FileTile extends Span {
  readonly #glyph: Glyph;
  readonly #label: IconGridLabel;

  constructor(spec: GlyphSpec | null, title: string, badges: FileTileBadges = {}) {
    super();
    this.#glyph = new Glyph(spec, {
      box: 28,
      icon: 24,
      overlay: 12,
      overlayOffset: -2,
      badge: 9,
      isAlias: badges.isAlias ?? false,
      isShared: badges.isShared ?? false,
    });
    this.#label = new IconGridLabel(title)
      .maxW(76)
      .lineHeight(1.1)
      .textAlign("center")
      .wordBreak("break-word");
    this.flexCol()
      .items("center")
      .gap(2)
      .uiFont()
      .size(13)
      .color(foregroundColor(0.85))
      .child(this.#glyph)
      .child(this.#label);
    if (badges.syncing) this.syncing(badges.syncing);
  }

  /** A better glyph, once the file's content type is known. */
  spec(value: GlyphSpec | null): this {
    this.#glyph.spec(value);
    return this;
  }

  /** The syncing badge, and the tooltip naming its direction. */
  syncing(value: FileTileSync): this {
    this.#glyph.syncing(value !== null);
    if (value) this.#glyph.tooltip(SYNC_TOOLTIP[value]);
    return this;
  }

  /** Edit the name in place (the file manager's rename). */
  beginRename(options: { onCommit?: (next: string) => void | Promise<void> } = {}): void {
    this.#label.beginRename(options);
  }
}
