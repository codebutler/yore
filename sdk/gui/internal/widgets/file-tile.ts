// The file tile of an icon view (#950): a file's glyph over its name, with
// the alias, shared-folder and syncing badges. The file manager's icon mode
// and Wrench's New Project dialog (Existing tab) both draw it, made and
// placed by `IconGrid.fileTile`. Resolving the glyph and the badges from a file is the
// caller's (it needs the file system); the tile only draws them.

import { Icon, type IconSpec } from "./icon.ts";
import { IconGridLabel, commitIconGridLabelRename, type RenameOptions } from "./icon-grid-label.ts";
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

let make: (title: string, spec: IconSpec | null, badges: FileTileBadges) => FileTile;
/** Internal (IconGrid): makes a tile. */
export function makeFileTile(
  title: string,
  spec: IconSpec | null,
  badges: FileTileBadges,
): FileTile {
  return make(title, spec, badges);
}

let commitRename: (
  tile: FileTile,
  commit: (name: string) => void | Promise<void>,
  options?: RenameOptions,
) => Promise<string | null>;
/** Internal file-manager commit with rollback on failure. */
export function commitFileTileRename(
  tile: FileTile,
  commit: (name: string) => void | Promise<void>,
  options?: RenameOptions,
): Promise<string | null> {
  return commitRename(tile, commit, options);
}

/** A file tile's picture size by default, in pixels. */
const FILE_TILE_ICON = 24;

/** The glyph metrics of a tile whose picture is `icon` pixels: the box
 *  around it, its type mark and badge growing with it. At 24 these are the
 *  classic 28/24/12/9. */
function fileTileMetrics(icon: number) {
  return {
    box: icon + 4,
    icon,
    overlay: Math.max(12, Math.round(icon / 2)),
    overlayOffset: -2,
    badge: Math.max(9, Math.round(icon * 0.375)),
  };
}

/** The widest a tile's name may be under an `icon`-pixel picture. */
function fileTileLabelWidth(icon: number): number {
  return Math.max(76, icon + 52);
}

/** The tile width an icon grid of `icon`-pixel file tiles needs. */
export function fileTileWidth(icon: number): number {
  return fileTileLabelWidth(Math.max(16, Math.round(icon))) + 4;
}

const SYNC_TOOLTIP = { up: "Uploading…", down: "Downloading…" } as const;

/**
 * A file in an icon view: its glyph over its name, with the alias, shared
 * and syncing badges. `IconGrid.fileTile` makes one in a tile.
 *
 * @example
 * ```wren
 * import "gui/lists" for IconGrid
 * var tile = IconGrid.new().fileTile({"id": "notes", "title": "Notes.txt"})
 * System.print(tile.getTitle()) //> Notes.txt
 * ```
 */
export class FileTile extends Text {
  static {
    make = (title, spec, badges) => new FileTile(title, spec, badges);
    commitRename = (tile, commit, options) =>
      commitIconGridLabelRename(tile.#label, commit, options);
  }
  readonly #glyph: Icon;
  readonly #label: IconGridLabel;
  #iconSize = FILE_TILE_ICON;
  #spec: IconSpec | null;
  #syncing: FileTileSync = null;

  /** A tile named `title`, with the glyph `spec` (a plain file's when null). */
  private constructor(title: string, spec: IconSpec | null, badges: FileTileBadges) {
    super();
    this.#spec = spec ?? "px-file";
    this.style("inline");
    this.#glyph = new Icon(spec ?? "px-file", {
      ...fileTileMetrics(FILE_TILE_ICON),
      isAlias: badges.isAlias ?? false,
      isShared: badges.isShared ?? false,
    });
    this.#label = new IconGridLabel(title)
      .maxW(fileTileLabelWidth(FILE_TILE_ICON))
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

  /** The file's name, under its glyph. */
  title(text: string): this {
    this.#label.text(text);
    return this;
  }

  /** The file's name. */
  getTitle(): string {
    return this.#label.getText();
  }

  /** A better glyph, once the file's content type is known. */
  spec(value: IconSpec | null): this {
    this.#spec = value;
    this.#glyph.spec(value);
    return this;
  }

  /**
   * The file's glyph (`spec`): a plain file's unless a better one was given.
   *
   * @wren-after-release Reading the glyph back comes to Wren after the release: a Wren result cannot yet be either a glyph name or a composite glyph.
   */
  getSpec(): IconSpec | null {
    return this.#spec;
  }

  /** The size of the file's picture, in pixels (24 by default): its glyph
   *  or thumbnail, and the room its name has under it. */
  iconSize(px: number): this {
    const icon = Math.max(16, Math.round(px));
    this.#iconSize = icon;
    this.#glyph.metrics(fileTileMetrics(icon));
    this.#label.maxW(fileTileLabelWidth(icon));
    return this;
  }

  /** The size of the file's picture, in pixels. */
  getIconSize(): number {
    return this.#iconSize;
  }

  /** The syncing badge, and the tooltip naming its direction. */
  syncing(value: FileTileSync): this {
    this.#syncing = value;
    this.#glyph.syncing(value !== null);
    if (value) this.#glyph.tooltip(SYNC_TOOLTIP[value]);
    return this;
  }

  /** The direction the file is syncing in, or null where it is not. */
  getSyncing(): FileTileSync {
    return this.#syncing;
  }

  /** Edits the name in place: the new name, or null when the edit was
   *  cancelled or changed nothing. */
  beginRename(): Promise<string | null> {
    return this.#label.beginRename();
  }
}
