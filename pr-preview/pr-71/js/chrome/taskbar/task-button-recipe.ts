// Task button recipe — pure StyleObject data. No JSX, no DOM. .ts.
import type { StyleObject } from "pc-ui";
import { defineRecipe } from "pc-ui";
import { SCANLINE } from "./taskbar-recipe.ts";

// ── Task button base recipe ───────────────────────────────────────────────────
// v1 cb-task-button rest: transparent bg + scanline, accent border, max-width
// 160px, flex:1 1 auto. Enter/leave slide 180ms on all collapsing props.
export const taskButtonRecipe = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    flex: "1 1 auto",
    minWidth: "0",
    maxWidth: "160px",
    padding: "0 8px",
    cursor: "var(--cursor-pointer)",
    border: "1px solid rgb(var(--c-accent) / 0.35)",
    background: "transparent",
    color: "rgb(var(--c-fg) / 0.85)",
    overflow: "hidden",
    backgroundImage: SCANLINE(0.04),
    transition: [
      "max-width 180ms ease-out",
      "min-width 180ms ease-out",
      "opacity 180ms ease-out",
      "padding-left 180ms ease-out",
      "padding-right 180ms ease-out",
      "border-width 180ms ease-out",
      "margin-right 180ms ease-out",
    ].join(", "),
    '&[data-state="entering"], &[data-state="leaving"]': {
      maxWidth: "0",
      minWidth: "0",
      opacity: 0,
      paddingLeft: "0",
      paddingRight: "0",
      borderWidth: "0",
      marginRight: "0",
    },
    "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
    // Drag-reorder feedback (v1: cb-task-button.dragging / .drop-before / .drop-after).
    "&[data-dragging]": { opacity: 0.4 },
    "&[data-drop-before]": { boxShadow: "inset 2px 0 0 0 rgb(var(--c-accent) / 0.95)" },
    "&[data-drop-after]": { boxShadow: "inset -2px 0 0 0 rgb(var(--c-accent) / 0.95)" },
  } satisfies StyleObject,
});

// ── Glyph style ───────────────────────────────────────────────────────────────
// v1 .cb-task-glyph: 14×14px, accent-tinted, 6px right gap.
export const taskGlyphStyle: StyleObject = {
  flex: "0 0 auto",
  width: "14px",
  height: "14px",
  marginRight: "6px",
  color: "rgb(var(--c-accent) / 0.95)",
};

// ── Avatar style ──────────────────────────────────────────────────────────────
// Raster avatar (Buddies IM windows via data-icon-img).
export const taskAvatarStyle: StyleObject = {
  flex: "0 0 auto",
  width: "14px",
  height: "14px",
  marginRight: "6px",
  borderRadius: "2px",
  objectFit: "cover",
  display: "block",
};

// ── Label style ───────────────────────────────────────────────────────────────
// v1 .cb-task-label: uppercase, ellipsis, flex:1.
export const taskLabelStyle: StyleObject = {
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  flex: "1 1 auto",
  minWidth: "0",
  textTransform: "uppercase",
};
