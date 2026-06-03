// Shared chrome emotion recipe utilities — used by taskbar + start-menu.
// Pure data helpers. No JSX, no DOM. .ts (not .tsx).

// ── Scanline gradient helper ──────────────────────────────────────────────────
// Repeating 2px scanline used on the taskbar bar, task buttons, start-menu list,
// and flyout panel. Alpha is the gradient opacity (0–1).
export function SCANLINE(alpha: number): string {
  return `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / ${alpha}) 1px, rgb(var(--c-accent) / ${alpha}) 2px)`;
}
