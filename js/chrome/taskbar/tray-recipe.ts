// Tray container + icon + dot + EQ-bar recipes — pure StyleObject data.
import type { StyleObject } from "pc-ui";
import { defineRecipe } from "pc-ui";

// ── Tray container recipe ─────────────────────────────────────────────────────
// v1 .cb-tray: inline-flex, gap:4px, padding:0 8px, border-left, overflow:hidden.
// Empty-state collapse (padding/border/opacity→0) applied via BoxController.
export const trayRecipe = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    flex: "0 0 auto",
    gap: "4px",
    padding: "0 8px",
    borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
    overflow: "hidden",
    transition: [
      "padding-left 180ms ease-out",
      "padding-right 180ms ease-out",
      "border-left-width 180ms ease-out",
      "opacity 180ms ease-out",
    ].join(", "),
  } satisfies StyleObject,
});

// ── Tray icon recipe ──────────────────────────────────────────────────────────
// v1 .cb-tray-icon: 18×18px, relative, fg/0.85, pointer, overflow:hidden.
// Hover is color-only — NO background (v1 cb-taskbar.css:255-257).
export const trayIconRecipe = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    width: "18px",
    height: "18px",
    cursor: "var(--cursor-pointer)",
    color: "rgb(var(--c-fg) / 0.85)",
    overflow: "hidden",
    flex: "0 0 auto",
    transition: [
      "width 180ms ease-out",
      "opacity 180ms ease-out",
      "margin-right 180ms ease-out",
    ].join(", "),
    // Enter/leave width-collapse (v1: cb-tray-icon.entering/.leaving).
    '&[data-state="entering"], &[data-state="leaving"]': {
      width: "0",
      opacity: 0,
      marginRight: "-4px",
    },
    "&:hover": { color: "rgb(var(--c-accent) / 0.95)" },
    // Attention dot: show + pulse when parent carries data-attention (v1: cb-tray-icon[attention] .cb-tray-dot).
    "&[data-attention] [data-tray-dot]": { opacity: 1, animation: "cb-tray-pulse 1.4s ease-in-out infinite" },
    // EQ overlay: show when data-playing (v1: cb-tray-icon[playing] .cb-tray-eq).
    "&[data-playing] [data-tray-glyph]": { opacity: 0 },
    "&[data-playing] [data-tray-eq]": { opacity: 1 },
  } satisfies StyleObject,
});

// ── Attention dot style ───────────────────────────────────────────────────────
// v1 .cb-tray-dot: 6px red circle, absolute top-right, opacity:0 by default.
export const trayDotStyle: StyleObject = {
  position: "absolute",
  top: "1px",
  right: "1px",
  width: "6px",
  height: "6px",
  borderRadius: "50%",
  background: "#f44",
  boxShadow: "0 0 4px rgba(255,80,80,0.7)",
  opacity: "0",
  pointerEvents: "none",
};

// ── EQ bars container style ───────────────────────────────────────────────────
// v1 .cb-tray-eq: absolute inset, opacity:0, flex-end bars.
export const trayEqStyle: StyleObject = {
  position: "absolute",
  inset: "0",
  display: "flex",
  alignItems: "flex-end",
  justifyContent: "center",
  gap: "2px",
  padding: "2px 1px",
  boxSizing: "border-box",
  opacity: "0",
  pointerEvents: "none",
  transition: "opacity 120ms ease-out",
};

// ── EQ bar style factory (per-bar) ───────────────────────────────────────────
// v1 cb-taskbar.css:336-344: each bar reads --eq-N (0–1 set by setStyleVars).
// [playing] state: scaleY(calc(var(--eq-N, 0.2) * 0.85 + 0.15)).
// Idle (no [playing]): scaleY(0.15) as a static floor.
export function trayEqBarStyle(n: 1 | 2 | 3): StyleObject {
  return {
    display: "block",
    width: "4px",
    height: "100%",
    background: "rgb(var(--c-accent) / 0.95)",
    transformOrigin: "bottom",
    transform: "scaleY(0.15)",
    // Overridden when parent carries [data-playing] via the EQ container's CSS.
    // The per-bar var (--eq-1, --eq-2, --eq-3) is set by setStyleVars from the host.
    [`[data-playing] &`]: {
      transform: `scaleY(calc(var(--eq-${n}, 0.2) * 0.85 + 0.15))`,
      transition: "transform 80ms ease-out",
    },
  };
}

// ── Glyph wrapper style ───────────────────────────────────────────────────────
// v1 .cb-tray-glyph: 16×16, inline-block, opacity transition.
export const trayGlyphStyle: StyleObject = {
  display: "inline-block",
  width: "16px",
  height: "16px",
  transition: "opacity 120ms ease-out",
};
