// ListView styles — the INERT StyleObjects for the virtualized list/grid widget
// (the DOM widget lives in js/platform/dom; these styles are pure data, so they
// live here in js/ui where the inert scene vocabulary belongs). Token-only colors
// that flip with the theme through the CSS vars. Faithful to v1 css/cb-table.css
// (list rows + header) + css/cb-folder-view.css (grid background).
import type { StyleObject } from "../types.ts";

// Grid-mode geometry defaults (v1 .cb-folder-view-grid: 10px padding, 8px gap).
export const GRID_PADDING = 10;
export const GRID_GAP = 8;

// List-row chrome — replicates v1's cb-table tbody row look (css/cb-table.css):
//   tbody tr               { border-bottom: 1px solid rgb(var(--c-accent) / 0.12); }
//   tbody tr:nth-child(odd){ background:     rgb(var(--c-accent) / 0.04); }
//   tbody tr:hover         { background:     rgb(var(--c-accent) / 0.1); cursor: pointer; }
// Striping keys off the ITEM index (not :nth-child — rows are virtualized, so DOM
// order ≠ item order): index 0 is v1's first tbody row, which is 1-indexed `odd`
// → tinted. The selected wash lives on the item the caller renders (ListTile's
// [data-selected] 0.18), not on this wrapper.
//
// A selected row gets v1's full-row accent wash (cb-table.css:
// `tbody tr.is-selected { background: rgb(var(--c-accent) / 0.22); }`), overriding
// the odd-stripe; unselected rows keep the odd/even stripe. `backgroundClip:
// padding-box` clips every row's fill to the padding box so it does NOT paint
// under the 1px bottom divider — v1's border-collapsed `tbody tr` divider reads as
// `accent/0.12 over bg`. Use the `backgroundColor` LONGHAND (not the `background`
// shorthand) for the fills: the shorthand resets `background-clip` to `border-box`,
// silently undoing the padding-box clip.
export function listRowStyle(index: number, selected: boolean): StyleObject {
  return {
    borderBottom: "1px solid rgb(var(--c-accent) / 0.12)",
    backgroundClip: "padding-box",
    ...(selected
      ? { backgroundColor: "rgb(var(--c-accent) / 0.22)" }
      : index % 2 === 0
        ? { backgroundColor: "rgb(var(--c-accent) / 0.04)" }
        : {}),
    "&:hover": {
      ...(selected ? {} : { backgroundColor: "rgb(var(--c-accent) / 0.1)" }),
      cursor: "var(--cursor-pointer)",
    },
  };
}

// Grid-mode scroller chrome — v1's faint 10px graph-paper background
// (css/cb-folder-view.css: two 1px accent-tinted gradients at 0.02).
export const GRID_BACKGROUND: StyleObject = {
  backgroundImage:
    "linear-gradient(to right, rgb(var(--c-accent) / 0.02) 1px, transparent 1px), " +
    "linear-gradient(to bottom, rgb(var(--c-accent) / 0.02) 1px, transparent 1px)",
  backgroundSize: "10px 10px",
};

// List-mode column header — replicates v1's cb-table `thead th` (css/cb-table.css):
// VT323 15px/600, 2px 10px padding, fg/0.95, var(--bg-window) + a flat
// accent/0.12 overlay, 1px accent/0.4 bottom border. The vertical padding is
// 4px-top / 2px-bottom (not v1's nominal 2px/2px): a real `<thead><tr><th>` in a
// collapsed table reserves ~2px of extra leading ABOVE the label, so the
// asymmetric padding reproduces the measured 22px v1 band as a static strip.
// `backgroundClip: padding-box` clips the band fill so the 0.4 border-bottom
// composites over the window bg below, not over the tinted band (matching v1's
// between-row hairline).
export const LIST_HEADER_STYLE: StyleObject = {
  flex: "0 0 auto",
  boxSizing: "border-box",
  padding: "4px 10px 2px",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  fontWeight: 600,
  textAlign: "left",
  color: "rgb(var(--c-fg) / 0.95)",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  backgroundColor: "var(--bg-window)",
  backgroundImage:
    "linear-gradient(rgb(var(--c-accent) / 0.12), rgb(var(--c-accent) / 0.12))",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
  backgroundClip: "padding-box",
  userSelect: "none",
};
