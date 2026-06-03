// Taskbar emotion recipes — bar + start-button + show-desktop.
// Pure StyleObject data. No JSX, no DOM. .ts (not .tsx).
import type { StyleObject } from "pc-ui";
import { defineRecipe } from "pc-ui";

// ── Scanline gradient helper ──────────────────────────────────────────────────
// Repeating 2px scanline used on the bar and task buttons.
// Alpha is the gradient opacity (0–1).
export function SCANLINE(alpha: number): string {
  return `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / ${alpha}) 1px, rgb(var(--c-accent) / ${alpha}) 2px)`;
}

// ── Bar recipe ────────────────────────────────────────────────────────────────
// v1 cb-taskbar:  28px fixed bottom bar, full width, z-index var(--z-taskbar),
// bg-window, border-top accent/0.55, VT323 15px, display:flex align:stretch.
export const taskbarRecipe = defineRecipe({
  baseStyle: {
    position: "fixed",
    left: "0",
    right: "0",
    bottom: "0",
    height: "28px",
    zIndex: "var(--z-taskbar)",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "stretch",
    background: "var(--bg-window)",
    borderTop: "1px solid rgb(var(--c-accent) / 0.55)",
    fontFamily: '"VT323", monospace',
    fontSize: "15px",
    letterSpacing: "0.05em",
    color: "rgb(var(--c-fg) / 0.85)",
    backgroundImage: SCANLINE(0.05),
  } satisfies StyleObject,
});

// ── Start button recipe ───────────────────────────────────────────────────────
// v1 css/cb-taskbar.css `.cb-start-button`:
//   padding:0 28px, oklch-lifted bg, dark-mode chroma bump, border-right,
//   hover:accent/0.12, active/.open:accent/0.18.
export const startButtonRecipe = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    flex: "0 0 auto",
    padding: "0 28px",
    cursor: "var(--cursor-pointer)",
    background: "oklch(from var(--bg-window) calc(l + 0.12) c h)",
    "@media (prefers-color-scheme: dark)": {
      background: "oklch(from var(--bg-window) calc(l + 0.12) calc(c + 0.06) h)",
    },
    borderRight: "1px solid rgb(var(--c-accent) / 0.35)",
    color: "rgb(var(--c-fg) / 0.85)",
    userSelect: "none",
    "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
    "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
    '&[data-state="open"]': { background: "rgb(var(--c-accent) / 0.18)" },
  } satisfies StyleObject,
});

// ── Show Desktop recipe ───────────────────────────────────────────────────────
// v1 .cb-show-desktop: padding:0 8px, border-left, hover + active bg.
export const showDesktopRecipe = defineRecipe({
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flex: "0 0 auto",
    padding: "0 8px",
    borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
    color: "rgb(var(--c-fg) / 0.85)",
    cursor: "var(--cursor-pointer)",
    userSelect: "none",
    "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
    "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
  } satisfies StyleObject,
});

// ── Clock slot recipe ─────────────────────────────────────────────────────────
// Empty inline-flex slot — the compartment replaces it with the realized clock.
export const clockSlotStyle: StyleObject = {
  display: "inline-flex",
  flex: "0 0 auto",
};
