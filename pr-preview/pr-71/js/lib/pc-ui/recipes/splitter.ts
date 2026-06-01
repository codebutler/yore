// Splitter recipe — the orientation variant matrix for the draggable pane
// divider (spec §Layout/chrome; matches v1 .mail-splitter / .mail-splitter-v /
// .mail-splitter-h, js/apps/mail/style.css:100-118). Declarative recipe (NOT a
// hand-rolled lookup map), the single source of the divider's per-orientation
// box model + resize cursor.
//
// Shape note: ORIENTATION is the variant axis. The shared base carries the
// transparent thin gutter (`flex: 0 0 4px`, z-index above the panes) and the
// hover / dragging accent tint as emotion nested selectors — &:hover and the
// [data-dragging] branch resolve to the SAME accent-tinted fill v1 applied via
// `:hover, .is-dragging`. The vertical variant adds the col-resize cursor + the
// -1px left margin v1 used to overlap the folder border; the horizontal variant
// adds the row-resize cursor. Token-only colors throughout.
import { defineRecipe } from "../recipe.ts";

export const splitterRecipe = defineRecipe({
  // Thin transparent gutter that sits between two flex siblings; it never grows
  // or shrinks (flex 0 0 4px) and stacks above the panes so its hit area + tint
  // win. The accent tint is shared by hover and the active-drag state — the
  // latter keyed off [data-dragging] (the v2 state-as-data-attr rule, replacing
  // v1's `.is-dragging` class).
  baseStyle: {
    background: "transparent",
    flex: "0 0 4px",
    zIndex: 1,
    "&:hover": { background: "rgb(var(--c-accent) / 0.4)" },
    "&[data-dragging]": { background: "rgb(var(--c-accent) / 0.4)" },
  },
  variants: {
    // A vertical bar that moves horizontally (between left/right panes). The
    // -1px left margin reserves a narrow gutter alongside a pane border, exactly
    // as v1's .mail-splitter-v did.
    vertical: {
      cursor: "var(--cursor-col-resize)",
      marginLeft: "-1px",
    },
    // A horizontal bar that moves vertically (between top/bottom panes).
    horizontal: {
      cursor: "var(--cursor-row-resize)",
    },
  },
  defaultProps: { variant: "vertical" },
});
