// sdk/platform/renderer/dom/vendors/terminal-theme.ts — the terminal theme, derived from
// the desktop theme tokens (sdk/platform/renderer/dom/styles/tokens.css) so terminals follow the OS
// light/dark flip like every other app (§6.1 of docs/terminal.md). Both
// renderer vendor wrappers (xterm-terminal.ts / ghostty-terminal.ts) build
// their startup theme from `currentTheme()` and re-apply on
// `onThemeChange()`; a program's own OSC 10/11/12/4 overrides
// (./term/term-colors.ts) are layered on top and survive the flip.
//
// fg / bg / cursor / selection come straight from the tokens (--c-fg,
// --bg-input, --c-accent), so token edits propagate; the 16 ANSI slots are
// hand-tuned per scheme (there are no ANSI tokens — these are picked to read
// well on the token backgrounds and stay close to the classic palette).
//
// Relocated from apps/terminal/term-theme.ts (#627 Phase 3 §5): reading
// `matchMedia`/`getComputedStyle`/`document.documentElement` is real DOM
// work, so it moved here alongside the two renderer wrappers it serves —
// `sdk/platform/` is the only layer allowed to touch the DOM. Only those two
// wrappers import this file.

const ANSI_DARK = {
  black: "#14161a",
  red: "#e06c75",
  green: "#98c379",
  yellow: "#e5c07b",
  blue: "#61afef",
  magenta: "#c678dd",
  cyan: "#56b6c2",
  white: "#d6dae0",
  brightBlack: "#5a626e",
  brightRed: "#ef8a93",
  brightGreen: "#b2d49a",
  brightYellow: "#eed3a0",
  brightBlue: "#8cc4f4",
  brightMagenta: "#d8a1e8",
  brightCyan: "#7ecbd4",
  brightWhite: "#f0f3f7",
};

const ANSI_LIGHT = {
  black: "#1c2330",
  red: "#b3303c",
  green: "#3d7a2e",
  yellow: "#9a6a00",
  blue: "#1f5fbf",
  magenta: "#8a3fa6",
  cyan: "#0f7e8c",
  white: "#c8d2e0",
  brightBlack: "#5d6b80",
  brightRed: "#d8525e",
  brightGreen: "#55984a",
  brightYellow: "#b4861e",
  brightBlue: "#4480d8",
  brightMagenta: "#a661c0",
  brightCyan: "#2d99a8",
  brightWhite: "#f2f6fa",
};

const hex2 = (n: number) =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");

// "40 70 140" (an rgb-triplet token) -> [40, 70, 140]
function triplet(cs: CSSStyleDeclaration, name: string): number[] {
  return cs.getPropertyValue(name).trim().split(/\s+/).map(Number);
}

function hexFromTriplet([r, g, b]: number[]) {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

// alpha-blend `top` (triplet) over `bottom` (#rrggbb) — selection tint.
function blend(top: number[], bottom: string, alpha: number) {
  const b = [1, 3, 5].map((i) => parseInt(bottom.slice(i, i + 2), 16));
  return hexFromTriplet(top.map((t, i) => t * alpha + b[i] * (1 - alpha)));
}

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

/**
 * The token-derived terminal theme for the current OS scheme, in the shape
 * both renderers' `theme` option takes (hex strings).
 */
export function currentTheme(): Record<string, string> {
  const dark = darkQuery().matches;
  const cs = getComputedStyle(document.documentElement);
  const background = cs.getPropertyValue("--bg-input").trim() || (dark ? "#0c1422" : "#ffffff");
  const fg = triplet(cs, "--c-fg");
  const accent = triplet(cs, "--c-accent");
  return {
    background,
    foreground: hexFromTriplet(fg),
    cursor: hexFromTriplet(accent),
    selectionBackground: blend(accent, background, 0.3),
    ...(dark ? ANSI_DARK : ANSI_LIGHT),
  };
}

/**
 * Subscribe to OS light/dark flips and to `data-accent` changes on <html>
 * (Appearance → Color). Both rewrite --c-accent/--c-fg; currentTheme()
 * re-reads computed style. Returns the unsubscribe.
 */
export function onThemeChange(cb: () => void): () => void {
  const mq = darkQuery();
  const handler = () => cb();
  mq.addEventListener("change", handler);
  const mo = new MutationObserver(handler);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-accent"] });
  return () => {
    mq.removeEventListener("change", handler);
    mo.disconnect();
  };
}
