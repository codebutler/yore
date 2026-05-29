// Light/dark palette values mirroring css/tokens.css. Used by the
// canvas backend to resolve `var(--c-X)` / `var(--bg-X)` references in
// recipe style strings — the DOM backend doesn't need this; the browser
// resolves CSS custom properties natively through the shadow boundary.
//
// Keep in sync with css/tokens.css. (Sync helper / generator TBD.)

export const tokens = {
  light: {
    "c-accent": "40 70 140",
    "c-fg": "40 60 120",
    "c-warn": "184 78 20",
    "c-share": "16 138 96",
    "bg-window": "#f2f6fa",
    "bg-button": "#e4ecf5",
    "bg-input": "#ffffff",
  },
  dark: {
    "c-accent": "120 180 255",
    "c-fg": "180 215 255",
    "c-warn": "255 176 84",
    "c-share": "80 214 162",
    "bg-window": "#151e2c",
    "bg-button": "#070e1a",
    "bg-input": "#0c1422",
  },
};

export function activeTokens() {
  // Headless runtimes (bun tests, build tools) have no `window` —
  // default to the light palette.
  const dark =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  return tokens[dark ? "dark" : "light"];
}

// Substitute `var(--<name>)` refs in a CSS value with the current
// palette. Triplet tokens stay as bare strings ("40 70 140"); the
// surrounding `rgb(... / α)` from the source recipe stays intact.
export function resolveVarRefs(value, palette) {
  if (typeof value !== "string" || !value.includes("var(")) return value;
  return value.replace(/var\(--([a-z-]+)\)/g, (m, name) => palette[name] ?? m);
}
