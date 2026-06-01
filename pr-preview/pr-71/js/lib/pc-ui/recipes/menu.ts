// Menu recipe — the generic context-menu surface (v1 css/cb-menu.css
// `.cb-context-menu` + its row classes). The Menu widget composes the four
// named blocks below; the single visual axis is `state` on a menu ITEM
// (default | highlighted | current | disabled | open), which keys off v1's
// `.is-highlighted` / `.is-current` / `.is-disabled` / `.has-submenu.is-open`
// row states. The panel / header / separator have no variants v1 exercises.
//
// Token-only colors at the exact accent/fg alphas the v1 sheet uses (so the
// surface flips with light/dark through the tokens — NO per-widget
// prefers-color-scheme override, per the css-model rule). The widget renders
// the panel in its settled open state, so the scale/opacity .open transition
// is omitted (positioning + the grow-in animation are a pc-os floating
// concern, not the panel widget).
import { defineRecipe } from "../recipe.ts";
import type { StyleObject } from "../types.ts";

// .cb-context-menu — the floating panel surface (settled open state).
export const menuPanelRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    minWidth: "120px",
    border: "1px solid rgb(var(--c-accent) / 0.55)",
    background: "var(--bg-window)",
    boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
    boxSizing: "border-box",
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    // The panel lays its rows out as a column; v1 stacks the plain
    // block-level rows the same way.
    display: "flex",
    flexDirection: "column",
  },
});

// .cb-context-menu-header — a dim, bordered section caption.
export const menuHeaderRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    padding: "4px 10px",
    borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
    fontSize: "11px",
    letterSpacing: "0.05em",
    color: "rgb(var(--c-fg) / 0.55)",
    // v1: a header that isn't the first child also carries a top border.
    "&:not(:first-child)": {
      borderTop: "1px solid rgb(var(--c-accent) / 0.4)",
    },
  },
});

// .cb-context-menu-separator — a 1px accent rule.
export const menuSeparatorRecipe: () => StyleObject = defineRecipe({
  baseStyle: {
    height: "1px",
    margin: "2px 0",
    background: "rgb(var(--c-accent) / 0.35)",
  },
});

// .cb-context-menu-item (+ .is-highlighted / .is-current / .is-disabled /
// .has-submenu.is-open) — one selectable row. The base row is the v1 6px 10px
// padded fg/0.85 line with the accent/0.1 hover tint; the `state` variants
// layer v1's row states on top.
export const menuItemRecipe = defineRecipe({
  baseStyle: {
    padding: "6px 10px",
    cursor: "var(--cursor-pointer)",
    color: "rgb(var(--c-fg) / 0.85)",
    "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  },
  variants: {
    default: {},
    // .is-current — the checked-row accent tint.
    current: { background: "rgb(var(--c-accent) / 0.18)" },
    // .is-highlighted — the keyboard-focused row (accent fill + inset outline).
    highlighted: {
      background: "rgb(var(--c-accent) / 0.32)",
      outline: "1px solid rgb(var(--c-accent) / 0.7)",
      outlineOffset: "-1px",
    },
    // .has-submenu.is-open — a submenu parent held open.
    open: { background: "rgb(var(--c-accent) / 0.18)" },
    // .is-disabled — dimmed + inert (no hover tint).
    disabled: {
      cursor: "var(--cursor-default)",
      color: "rgb(var(--c-fg) / 0.35)",
      pointerEvents: "none",
      "&:hover": { background: "transparent" },
    },
  },
  defaultProps: { variant: "default" },
});
