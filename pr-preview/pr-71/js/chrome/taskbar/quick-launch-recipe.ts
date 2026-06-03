// Quick-launch strip + icon recipes — pure StyleObject data.
import type { StyleObject } from "pc-ui";
import { defineRecipe } from "pc-ui";

// ── Strip recipe ──────────────────────────────────────────────────────────────
// v1 .cb-quick-launch: inline-flex, gap:2px, padding:0 6px, border-right,
// overflow:hidden, flex-shrink:0.
// Empty-state collapse (padding/border/opacity→0) is applied imperatively via
// BoxController when no pins are present.
export const quickLaunchStripRecipe = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    flex: "0 0 auto",
    flexShrink: "0",
    gap: "2px",
    padding: "0 6px",
    borderRight: "1px solid rgb(var(--c-accent) / 0.35)",
    overflow: "hidden",
    transition: [
      "padding-left 180ms ease-out",
      "padding-right 180ms ease-out",
      "border-right-width 180ms ease-out",
      "opacity 180ms ease-out",
    ].join(", "),
  } satisfies StyleObject,
});

// ── Icon recipe ───────────────────────────────────────────────────────────────
// v1 cb-quick-launch-icon: 18×18px, inline-flex, pointer, box-sizing:border-box,
// overflow:hidden, enter/leave width transitions.
export const quickLaunchIconRecipe = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "18px",
    boxSizing: "border-box",
    overflow: "hidden",
    cursor: "var(--cursor-pointer)",
    color: "rgb(var(--c-fg) / 0.85)",
    flex: "0 0 auto",
    transition: [
      "width 180ms ease-out",
      "opacity 180ms ease-out",
      "margin-right 180ms ease-out",
    ].join(", "),
    '&[data-state="entering"], &[data-state="leaving"]': {
      width: "0",
      opacity: 0,
      // Negative margin collapses the strip's gap during enter/leave so
      // surrounding icons close ranks without leaving a vestigial gap (v1).
      marginRight: "-2px",
    },
    "&:hover": {
      background: "rgb(var(--c-accent) / 0.08)",
      color: "rgb(var(--c-accent) / 0.95)",
    },
    // Drag feedback (v1: cb-quick-launch-icon.dragging { opacity: 0.4 }).
    "&[data-dragging]": { opacity: 0.4 },
    // Broken pin: whole icon dims + border (v1: .is-broken { opacity: 0.5 }).
    "&[data-broken]": { opacity: 0.5 },
  } satisfies StyleObject,
});

// ── Broken-pin placeholder style ──────────────────────────────────────────────
// v1 .cb-ql-broken: 12×12 dashed box, border rgb(var(--c-fg) / 0.45).
export const brokenPinStyle: StyleObject = {
  width: "12px",
  height: "12px",
  border: "1px dashed rgb(var(--c-fg) / 0.45)",
};
