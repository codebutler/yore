// DOM theme sampling. Shared ANSI colors and VT color state live outside
// the renderer; only reading CSS tokens and OS preferences belongs here.
import { ANSI_DARK, ANSI_LIGHT } from "../../terminal/palette.ts";

const hex2 = (n: number) =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");

// "40 70 140" (an rgb-triplet token) -> [40, 70, 140]
function triplet(cs: CSSStyleDeclaration, name: string): [number, number, number] {
  const values = cs.getPropertyValue(name).trim().split(/\s+/).map(Number);
  const [red, green, blue] = values;
  if (red === undefined || green === undefined || blue === undefined || values.length !== 3)
    throw new Error(`Invalid terminal color token ${name}`);
  return [red, green, blue];
}

function hexFromTriplet([r, g, b]: readonly [number, number, number]) {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

// alpha-blend `top` (triplet) over `bottom` (#rrggbb) — selection tint.
function blend(top: number[], bottom: string, alpha: number) {
  const [topRed, topGreen, topBlue] = top;
  const background: [number, number, number] = [
    parseInt(bottom.slice(1, 3), 16),
    parseInt(bottom.slice(3, 5), 16),
    parseInt(bottom.slice(5, 7), 16),
  ];
  if (topRed === undefined || topGreen === undefined || topBlue === undefined)
    throw new Error("Terminal selection color must have three channels");
  const [backgroundRed, backgroundGreen, backgroundBlue] = background;
  return hexFromTriplet([
    topRed * alpha + backgroundRed * (1 - alpha),
    topGreen * alpha + backgroundGreen * (1 - alpha),
    topBlue * alpha + backgroundBlue * (1 - alpha),
  ]);
}

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

/**
 * The token-derived terminal theme for the current OS scheme, in the shape
 * both renderers' `theme` option takes (hex strings).
 */
export function currentTheme(): Record<string, string> {
  const dark = document.documentElement.getAttribute("data-color-scheme") === "dark";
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
  const handler = () => {
    cb();
  };
  mq.addEventListener("change", handler);
  const mo = new MutationObserver(handler);
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-accent", "data-color-scheme"],
  });
  return () => {
    mq.removeEventListener("change", handler);
    mo.disconnect();
  };
}
