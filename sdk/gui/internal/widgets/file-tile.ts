// The file tile of an icon view (#950): a file's glyph over its name, with
// the alias, shared-folder and syncing badges. The file manager's icon mode
// and Wrench's New Project dialog (Existing tab) both draw it, inside an
// IconGrid tile. Resolving the glyph and the badges from a file is the
// caller's (it needs the file system); the tile only draws them.

import { Glyph, type GlyphSpec } from "./glyph.ts";
import { IconGridLabel, commitIconGridLabelRename } from "./icon-grid-label.ts";
import { Text } from "./text.ts";
import { foregroundColor } from "./widget.ts";

/** The badges a file tile shows on its glyph. */
export interface FileTileBadges {
  /** An alias (shortcut) arrow. */
  readonly isAlias?: boolean;
  /** A shared-folder mark. */
  readonly isShared?: boolean;
  /** Mid-transfer in a synced folder: which way, or null when idle. */
  readonly syncing?: FileTileSync;
}

export type FileTileSync = "up" | "down" | null;

let commitRename: (
  tile: FileTile,
  commit: (name: string) => void | Promise<void>,
) => Promise<string | null>;
/** Internal file-manager commit with rollback on failure. */
export function commitFileTileRename(
  tile: FileTile,
  commit: (name: string) => void | Promise<void>,
): Promise<string | null> {
  return commitRename(tile, commit);
}

const SYNC_TOOLTIP = { up: "Uploading…", down: "Downloading…" } as const;

/**
 * A file in an icon view: its glyph over its name, with the alias, shared
 * and syncing badges. Place it in an `IconGrid` tile.
 *
 * @example
 * ```wren
 * import "gui/lists" for FileTile
 * var tile = FileTile.new("Notes.txt")
 * ```
 *
 * @wren-control icon=file size=80x64 min=40x40
 * @wren-category Lists
 */
export class FileTile extends Text {
  static {
    commitRename = (tile, commit) => commitIconGridLabelRename(tile.#label, commit);
  }
  readonly #glyph: Glyph;
  readonly #label: IconGridLabel;

  /** A tile named `title`, with the glyph `spec` (a plain file's when null). */
  constructor(title = "", spec: GlyphSpec | null = null, badges: FileTileBadges = {}) {
    super();
    this.style("inline");
    this.#glyph = new Glyph(spec ?? "px-file", {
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
      .paintForeground(foregroundColor(0.85))
      .child(this.#glyph)
      .child(this.#label);
    if (badges.syncing) this.syncing(badges.syncing);
  }

  /**
   * The file's name, under its glyph.
   *
   * @wren-design label=Text
   * @wren-default NAME
   */
  title(text: string): this {
    this.#label.text(text);
    return this;
  }

  /** The file's name. */
  getTitle(): string {
    return this.#label.getText();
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

  /** Edits the name in place (see `IconGridLabel.beginRename`): the new
   *  name, or null when the edit was cancelled or changed nothing. */
  beginRename(): Promise<string | null> {
    return this.#label.beginRename();
  }
}
