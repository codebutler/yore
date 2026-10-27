// palette.ts — the Command Palette's searches and the quick-open list, a
// Wren module of their own ("gui/palette") so a program that does not use
// them does not compile them, and gui/toolkit stays within its budget.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Palette searches and the quick-open list: `PaletteSearch`, `QuickOpen`.
 *
 * A `PaletteSearch` is a search the window's Command Palette offers beside
 * its commands (`Window.addPaletteSearch`); `QuickOpen` is the list
 * `Toolkit.openQuickOpen` shows. This module only groups them.
 *
 * @example
 * ```wren
 * import "gui/palette" for PaletteSearch
 * var notes = PaletteSearch.new("@", "Go to a note")
 * ```
 *
 * @example
 * ```ts
 * import { PaletteSearch } from "../../sdk/gui/toolkit.ts";
 * const notes = new PaletteSearch("@", "Go to a note");
 * ```
 *
 * @wren-service
 */
export { PaletteSearch } from "./internal/palette-search.ts";
export {
  QuickOpen,
  type QuickOpenPick,
  type QuickOpenItem,
  type QuickOpenMode,
  type QuickOpenOptions,
} from "./internal/widgets/quick-open.ts";
