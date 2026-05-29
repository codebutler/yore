// Canvas theme — single source of truth for styling. No CSS, no DOM
// probe; widget paint pulls colors / fonts / borders from theme.json.
// Apps extend with their own widget variants via defineApp's `theme`
// config; the extension deep-merges into the library theme.

import libraryTheme from "./theme.json" with { type: "json" };

let theme = clone(libraryTheme);

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

// Deep-merge an app theme extension into the library theme.
//   * tokens.light / tokens.dark — token additions / overrides per palette.
//   * widgets.<name>.base       — merged into base.
//   * widgets.<name>.variants   — merged per variant; states merged within.
export function extendTheme(extension) {
  if (!extension) return;
  if (extension.tokens) {
    for (const palette of ["light", "dark"]) {
      const t = extension.tokens[palette];
      if (t) theme.tokens[palette] = { ...theme.tokens[palette], ...t };
    }
  }
  if (extension.widgets) {
    for (const [name, w] of Object.entries(extension.widgets)) {
      const existing = theme.widgets[name] || { base: {}, variants: {} };
      theme.widgets[name] = {
        base: { ...existing.base, ...w.base },
        variants: mergeVariants(existing.variants || {}, w.variants || {}),
      };
    }
  }
}

function mergeVariants(a, b) {
  const out = { ...a };
  for (const [name, def] of Object.entries(b)) {
    const merged = { ...out[name], ...def };
    if ((out[name] && out[name].states) || def.states) {
      merged.states = { ...(out[name] && out[name].states), ...def.states };
    }
    out[name] = merged;
  }
  return out;
}

export function activePalette() {
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  return theme.tokens[dark ? "dark" : "light"] || theme.tokens.light || {};
}

// Resolve a color value:
//   `"$accent/0.4"` → `"rgb(120 180 255 / 0.4)"` (palette-aware triplet)
//   `"$bg-button"`  → `"#070e1a"`                (palette-aware solid)
//   `"#fff"` / `"rgb(...)"` → pass-through literal
//   any other string → returned unchanged (caller handles fallback)
export function resolveColor(value) {
  if (!value || typeof value !== "string") return value;
  if (!value.startsWith("$")) return value;
  const palette = activePalette();
  const ref = value.slice(1);
  const slash = ref.indexOf("/");
  const name = slash === -1 ? ref : ref.slice(0, slash);
  const alpha = slash === -1 ? null : ref.slice(slash + 1);
  const v = palette[name];
  if (!v) return null;
  if (v.startsWith("#") || v.startsWith("rgb")) return v; // solid, alpha ignored
  return alpha ? `rgb(${v} / ${alpha})` : `rgb(${v})`;
}

// Walk: base → variant → state. Plain object spreads; structured props
// (border, padding) overwrite wholesale.
export function resolveStyle(widget, variant, state) {
  const w = theme.widgets[widget];
  if (!w) return {};
  let merged = { ...w.base };
  if (variant && w.variants && w.variants[variant]) {
    const v = w.variants[variant];
    merged = { ...merged, ...v };
    if (state && v.states && v.states[state]) {
      merged = { ...merged, ...v.states[state] };
    }
  }
  return merged;
}
