// Start button — the ⌘-glyph launcher toggle at the far left of the taskbar.
//
// Renders the <Box data-start-button> with v1-exact style (28px h-padding,
// oklch lifted bg, dark-mode chroma bump, accent right-border, hover/active/
// open states). Exports a pure JSX factory; the owner (taskbar.tsx) wires the
// toggle logic and sets data-state="open" on the realized element when the
// Start menu is visible.
//
// Does NOT own the Start menu — that stays in desktop-shell.ts
// (openStartMenu) per the design directive; this file only renders the button
// spec + accepts an onClick prop.
import { Box } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";

// v1 css/cb-taskbar.css `.cb-start-button`:
//   padding: 0 28px; border-right: 1px solid …; background: oklch(lifted);
//   :hover → rgb(c-accent/0.12); :active/.open → rgb(c-accent/0.18).
// Dark-mode bumps chroma so the lifted bg reads saturated rather than gray.
const START_STYLE: StyleObject = {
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
  // .open state (menu is visible) — applied by taskbar.tsx via data-state="open"
  // on the realized element, matching v1's .cb-start-button.open rule.
  '&[data-state="open"]': { background: "rgb(var(--c-accent) / 0.18)" },
};

export interface StartButtonProps {
  onClick: () => void;
}

/**
 * Start button spec. The 16×16 ⌘ glyph is the sole visual content — no text.
 * taskbar.tsx realizes this and calls wireStartButton(el) to set data-state
 * when the Start menu opens/closes.
 */
export function StartButton({ onClick }: StartButtonProps): ElementSpec {
  return (
    <Box
      role="button"
      style={START_STYLE}
      onClick={onClick}
      data-start-button=""
    >
      <Icon name="command" size={16} />
    </Box>
  );
}

/**
 * Set the realized start-button element's open/closed visual state.
 * Called by taskbar.tsx each time openStartMenu/closePopup fires.
 */
export function setStartButtonOpen(el: HTMLElement | null, open: boolean): void {
  if (!el) return;
  if (open) el.setAttribute("data-state", "open");
  else el.removeAttribute("data-state");
}
