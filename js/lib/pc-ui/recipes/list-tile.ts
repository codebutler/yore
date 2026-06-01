// ListTile recipe — the grid/list layout axis for the icon+label cell that
// FolderView / ListView render for files (spec §Widget catalog; Phase-2 plan
// Task 8). Declarative recipe, NOT a hand-rolled variant→style map
// (widget-variants-via-recipes).
//
// The `layout` variant is the orientation:
//   grid — vertical: icon stacked above a centered, wrapping label. Matches v1's
//          `.cb-folder-view-tile` / `cb-desktop-icon` (flex column, centered,
//          gap 2px, 80px-wide cell, centered word-break label).
//   list — horizontal: icon left of a single-line ellipsized label. Matches v1's
//          `.cb-folder-view-list-name` row (inline-flex, gap 6px).
//
// Token-only colors that flip with light/dark automatically — NO per-app
// @media (prefers-color-scheme) override (css-model rule). Values replicate
// css/cb-folder-view.css + css/cb-desktop-icon.css exactly (do NOT invent a
// new look). The accent-tinted SELECTED state is layered by the widget off the
// `selected` prop (a data-selected hook), not baked into the layout variant.
import { defineRecipe } from "../recipe.ts";

export const listTileRecipe = defineRecipe({
  // Shared across both layouts: the VT323 UI font at the tile size, the dim-fg
  // resting color, the default arrow cursor, and NO hover fill. v1 file tiles
  // are NOT pointer and have NO hover wash — css/cb-folder-view.css sets only
  // cursor:var(--cursor-default) on hover and paints just the selected state
  // (do NOT invent a hover affordance). Orientation geometry lives in variants.
  baseStyle: {
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    fontFamily: '"VT323", monospace',
    fontSize: "13px",
    color: "rgb(var(--c-fg) / 0.85)",
    cursor: "var(--cursor-default)",
    userSelect: "none",
  },
  variants: {
    // Vertical cell: icon above a centered, wrapping label. The 80px width +
    // 6px/4px padding + 2px gap match v1's `.cb-folder-view-tile`.
    grid: {
      flexDirection: "column",
      alignItems: "center",
      gap: "2px",
      padding: "6px 4px",
      width: "80px",
      textAlign: "center",
    },
    // Horizontal row: icon left of a single-line ellipsized label. v1's
    // `.cb-folder-view-list-name` is `inline-flex; align-items:center; gap:6px`
    // with NO padding — a list ROW's horizontal inset comes from the cb-table
    // cell, NOT this name wrapper. So carry only the 6px glyph↔label gap; an
    // own `padding: 2px 4px` was invented (it double-insets the row) — drop it.
    list: {
      flexDirection: "row",
      alignItems: "center",
      gap: "6px",
      width: "100%",
      minWidth: 0,
    },
  },
  defaultProps: { variant: "grid" },
});
