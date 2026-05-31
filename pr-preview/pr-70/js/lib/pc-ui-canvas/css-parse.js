// Canvas-side CSS parser. Thin wrapper around lightningcss-wasm: the
// adapter and paint pipeline consume lightningcss's typed Property
// values DIRECTLY (no intermediate string-shape mapping), so this
// file is essentially the init + parse entry point.
//
// Async init (loads + instantiates the wasm) goes through ensureCss();
// callers must await it before invoking parseDeclaration. defineApp +
// the test harness prime CSS in parallel with Skia.
//
// var(--*) pre-resolution: lightningcss treats var() as an unparsed
// escape hatch. Recipe values frequently use var() against the pc-ui
// token palette, so we resolve var() refs against the active palette
// before passing to lightningcss — that way our recipe consumers see
// fully typed values like every other consumer.

import { init, transform } from "../../../vendor/lightningcss/lightningcss.mjs";
import { FR, PX, PERCENT, MINMAX, AUTO } from "../pc-ui-recipes/grid.js";
import { resolveVarRefs, activeTokens } from "../pc-ui-recipes/tokens.js";

const warned = new Set();
function warnOnce(propName, feature, detail) {
  const key = `${propName}:${feature}`;
  if (warned.has(key)) return;
  warned.add(key);
  // eslint-disable-next-line no-console
  console.warn(
    `[pc-ui-canvas] '${propName}' — '${feature}' is not honored on the canvas backend (${detail}). Falling back to a default.`,
  );
}

let _initPromise = null;
export function ensureCss() {
  if (_initPromise) return _initPromise;
  _initPromise = init();
  return _initPromise;
}

// Parse a single CSS declaration via lightningcss. Returns the typed
// Declaration's `value` (the lightningcss spec-typed value for `prop`),
// or null on parse failure / unparsed-token-list result.
//
// `prop` is the CSS property name (hyphen-cased).
// `value` is the right-hand side of the declaration (string).
// If `palette` is supplied, var(--*) refs are pre-resolved against it.
//
// SYNCHRONOUS after ensureCss() has resolved.
export function parseDeclaration(prop, value, palette = null) {
  if (typeof value !== "string" || !value.trim()) return null;
  const resolved = palette ? resolveVarRefs(value, palette) : value;
  let captured = null;
  try {
    transform({
      filename: "x.css",
      code: new TextEncoder().encode(`x{${prop}:${resolved}}`),
      visitor: {
        Declaration(d) {
          // d.value with `propertyId` is the "unparsed" fallback —
          // happens when the value can't fully resolve (a var() got
          // through, a calc() chain we can't statically pre-evaluate,
          // etc.). Returning null tells the caller to fall back to a
          // sensible default.
          if (d.property === prop && !d.value?.propertyId) captured = d.value;
          return d;
        },
      },
    });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[pc-ui-canvas] '${prop}' — invalid CSS value: ${value}. ${e.message}`);
    return null;
  }
  return captured;
}

// Convenience: resolve the active palette if available (window-side or
// the test harness's stash), else null. Callers in paint and yoga-bind
// use this to be palette-aware without each spelling out the import.
export function paletteIfAvailable() {
  if (typeof window === "undefined" && !globalThis.__pcuiActiveTokens) return null;
  try {
    return activeTokens();
  } catch {
    return null;
  }
}

// ── lightningcss value helpers ────────────────────────────────────────
// Small, generic helpers for consumers that need to extract concrete
// numbers / strings from lightningcss typed values. Each works on the
// raw typed tree (no rewrapping).

// Normalize "the value at style.X" → lightningcss typed value. If `v`
// is already a typed object, returned as-is; if it's a string, parsed
// via parseDeclaration. Mirrors paint.js's `normalizeProp` for callers
// outside paint.js.
function asTyped(prop, v, palette) {
  if (v && typeof v === "object") return v;
  return parseDeclaration(prop, v, palette);
}

// Resolve a font-family value → the first non-quoted family token.
// Accepts the lightningcss-typed array (from a parsed stylesheet) AND
// the JS string form (`'"VT323", monospace'`) used by widget code.
// Returns null when no family is set.
export function fontFamilyFirst(value, palette = null) {
  const v = asTyped("font-family", value, palette);
  if (!Array.isArray(v) || v.length === 0) return null;
  return String(v[0]).replace(/^['"]|['"]$/g, "");
}

// Resolve a font-size value → px number, or `fallback` when the input
// is missing / unparseable / a non-px unit (em/%, etc.). Accepts the
// lightningcss-typed Length AND the JS string ("16px") / number forms.
export function fontSizePx(value, fallback, palette = null) {
  const v = asTyped("font-size", value, palette);
  if (!v) return fallback;
  if (typeof v === "number") return v;
  if (v.type === "length") return lengthValueToPx(v.value) || fallback;
  if (v.type === "dimension") return lengthValueToPx(v) || fallback;
  return fallback;
}

// Resolve line-height to a unitless multiplier, or `fallback` when the
// input is missing / unparseable. lightningcss types it as { type:
// "number", value } for unitless `1.2`; string form ("1.2") and number
// also accepted from widget code.
export function lineHeightValue(value, fallback, palette = null) {
  const v = asTyped("line-height", value, palette);
  if (v == null) return fallback;
  if (typeof v === "number") return v || fallback;
  if (v.type === "number") return v.value || fallback;
  if (v.type === "normal") return fallback;
  return fallback;
}

// Padding shorthand → `{ top, right, bottom, left }` in px. Accepts:
//   * number                                — uniform on all 4 sides
//   * string "10px 20px"                    — CSS 1/2/3/4-value form,
//     parsed via lightningcss for spec-correct unit handling
//   * lightningcss-typed { top, right, ... } — each side a length-pct
//
// Single source of truth for both yoga-bind (uses array form) and
// paint.js (uses object form). Returns the object form; callers map
// to an array if they need the positional shape.
export function paddingSides(value, palette = null) {
  const zero = { top: 0, right: 0, bottom: 0, left: 0 };
  if (value == null) return zero;
  if (typeof value === "number") return { top: value, right: value, bottom: value, left: value };
  // Typed object — either lightningcss-shaped (each side is a
  // length-percentage) or a pre-built {top, right, bottom, left}
  // with numeric sides.
  if (typeof value === "object" && !Array.isArray(value)) {
    return {
      top: paddingSidePx(value.top),
      right: paddingSidePx(value.right),
      bottom: paddingSidePx(value.bottom),
      left: paddingSidePx(value.left),
    };
  }
  // String — delegate to lightningcss for the 1-/2-/3-/4-value
  // shorthand expansion + unit handling.
  const typed = parseDeclaration("padding", String(value), palette);
  if (typed) {
    return {
      top: paddingSidePx(typed.top),
      right: paddingSidePx(typed.right),
      bottom: paddingSidePx(typed.bottom),
      left: paddingSidePx(typed.left),
    };
  }
  return zero;
}

function paddingSidePx(v) {
  if (v == null) return 0;
  if (typeof v === "number") return v;
  if (typeof v !== "object") return 0;
  if (v.type === "length-percentage") {
    const inner = v.value;
    if (inner?.type === "dimension") return absoluteUnitToPx(inner.value) || 0;
    if (inner?.type === "value") return absoluteUnitToPx(inner.value) || 0;
    return 0; // percentages need a basis we don't have here
  }
  if (v.type === "dimension") return absoluteUnitToPx(v.value) || 0;
  if (v.type === "value") return absoluteUnitToPx(v.value) || 0;
  if (v.unit) return absoluteUnitToPx(v) || 0;
  return 0;
}

// {unit, value} → px number. Shared by paddingSides + yoga-bind's
// dimension setters; both need the same conversion table (em→16,
// vw→8, etc.) so a typed `1em` resolves consistently whether it's
// applied as padding or as a width.
//
// Relative units (em/rem) approximate against a default 16px font;
// vw/vh approximate against the standard 800×600 viewport. None of
// the current call sites need cascaded font-size or actual viewport
// dims — when they do, this helper sprouts an explicit `basis` arg.
export function absoluteUnitToPx(d) {
  if (!d || typeof d !== "object") return undefined;
  const v = d.value;
  switch (d.unit) {
    case "px":
      return v;
    case "in":
      return v * 96;
    case "cm":
      return (v * 96) / 2.54;
    case "mm":
      return (v * 96) / 25.4;
    case "q":
      return (v * 96) / (2.54 * 40);
    case "pt":
      return (v * 96) / 72;
    case "pc":
      return (v * 96) / 6;
    case "em":
      return v * 16;
    case "rem":
      return v * 16;
    case "ch":
      return v * 8;
    case "ex":
      return v * 8;
    case "vw":
      return v * 8;
    case "vh":
      return v * 6;
    case "vmin":
      return v * 6;
    case "vmax":
      return v * 8;
  }
  return undefined;
}

// LengthValue → px. lightningcss models a length under a few wrapping
// shapes depending on the parent — `{ type: "value", value: {unit, value} }`
// for some properties, `{ type: "dimension", value: {unit, value} }` for
// others (track-size, length-percentage). Any non-px unit → 0.
export function lengthValueToPx(lenVal) {
  if (!lenVal) return 0;
  if ((lenVal.type === "value" || lenVal.type === "dimension") && lenVal.value) {
    const dim = lenVal.value;
    if (dim.unit === "px") return dim.value;
  }
  if (typeof lenVal === "object" && lenVal.unit === "px") return lenVal.value;
  return 0;
}

// DimensionPercentage → either px number or a { pct } discriminator.
// Returns null if the value type isn't recognized.
export function dimPctToValue(dp) {
  if (!dp) return null;
  if (dp.type === "dimension" && dp.value?.unit === "px") {
    return { kind: "px", value: dp.value.value };
  }
  if (dp.type === "percentage") {
    return { kind: "pct", value: dp.value * 100 };
  }
  return null;
}

// ── adapter wrappers ─────────────────────────────────────────────────
// These keep the existing consumer signatures (yoga-bind for layout,
// the WPT adapter for shorthand expansion). They map lightningcss's
// typed values to the small internal shapes those consumers expect.

// "1fr 120px auto" / "minmax(100px, 1fr)" / "repeat(3, 1fr)"
// → [{ kind, value? }] using the FR / PX / PERCENT / AUTO / MINMAX
// markers from pc-ui-recipes/grid.js. Backed by lightningcss's typed
// track-list (TrackSize / TrackRepeat).
export function parseTracksString(value, propName = "cols") {
  if (typeof value !== "string") return null;
  const v = parseDeclaration("grid-template-columns", value, paletteIfAvailable());
  if (!v) return [{ kind: AUTO }];
  return flattenTrackList(v, propName);
}

function flattenTrackList(node, propName) {
  if (!node) return [{ kind: AUTO }];
  if (node.type !== "track-list") {
    if (node.type === "none") return [{ kind: AUTO }];
    return [trackSizeToYoga(node, propName)];
  }
  const out = [];
  for (const item of node.items || []) {
    if (item.type === "track-size") {
      out.push(trackSizeToYoga(item.value, propName));
    } else if (item.type === "track-repeat") {
      const count = item.value?.count;
      if (typeof count !== "object" || count?.type !== "number") {
        warnOnce(propName, "auto-fill/fit repeat", "only fixed repeat counts are honored");
        out.push({ kind: AUTO });
        continue;
      }
      const inner = [];
      for (const sub of item.value.trackSizes || []) inner.push(trackSizeToYoga(sub, propName));
      for (let i = 0; i < count.value; i++) for (const t of inner) out.push(t);
    }
  }
  return out.length > 0 ? out : [{ kind: AUTO }];
}

function trackSizeToYoga(ts, propName) {
  if (!ts) return { kind: AUTO };
  switch (ts.type) {
    case "track-breadth":
    case "breadth":
      return trackBreadthToYoga(ts.value, propName);
    case "min-max":
    case "minmax":
      return {
        kind: MINMAX,
        min: trackBreadthToYoga(ts.value?.[0] || ts.min, propName),
        max: trackBreadthToYoga(ts.value?.[1] || ts.max, propName),
      };
    case "length":
      return { kind: PX, value: lengthValueToPx(ts.value) };
    case "percentage":
      return { kind: PERCENT, value: ts.value * 100 };
    case "flex":
      return { kind: FR, value: ts.value };
    case "auto":
      return { kind: AUTO };
    case "fit-content":
      warnOnce(propName, "fit-content()", "Yoga has no fit-content equivalent");
      return { kind: AUTO };
    default:
      return { kind: AUTO };
  }
}

function trackBreadthToYoga(b, propName) {
  if (!b) return { kind: AUTO };
  switch (b.type) {
    case "length": {
      // length is a length-percentage union under the hood — inner
      // value can be dimension (px) or percentage.
      const inner = b.value;
      if (inner?.type === "percentage") return { kind: PERCENT, value: inner.value * 100 };
      return { kind: PX, value: lengthValueToPx(b.value) };
    }
    case "percentage":
      return { kind: PERCENT, value: b.value * 100 };
    case "flex":
      return { kind: FR, value: b.value };
    case "auto":
      return { kind: AUTO };
    case "min-content":
    case "max-content":
      warnOnce(propName, b.type, "Yoga has no <intrinsic-size> equivalent");
      return { kind: AUTO };
    default:
      return { kind: AUTO };
  }
}

// "2 / span 3" → { start: 2, span: 3 }
// "span 2"     → { span: 2 }
// "1"          → { start: 1 }
export function parsePlacementString(value, propName = "gridCol") {
  if (typeof value !== "string") return null;
  const v = parseDeclaration("grid-column", value, paletteIfAvailable());
  if (!v) return null;
  const out = {};
  applyGridSide(v.start, out, "start");
  applyGridSide(v.end, out, "end");
  void propName;
  return Object.keys(out).length > 0 ? out : null;
}

function applyGridSide(line, out, side) {
  if (!line) return;
  switch (line.type) {
    case "auto":
      return;
    case "line":
      out[side === "start" ? "start" : "end"] = line.index;
      return;
    case "span":
      out.span = line.index ?? 1;
      return;
    default:
      return;
  }
}

// "8" / "8px" / "8px 12px" → number or {x, y}
export function parseGapString(value, propName = "gap") {
  if (typeof value !== "string") return null;
  const v = parseDeclaration("gap", value, paletteIfAvailable());
  if (!v) return null;
  const rowPx = gapValueToPx(v.row, propName);
  const colPx = gapValueToPx(v.column, propName);
  if (rowPx == null && colPx == null) return null;
  if (rowPx === colPx) return rowPx ?? 0;
  return { x: colPx ?? 0, y: rowPx ?? 0 };
}

function gapValueToPx(g, propName) {
  if (!g) return null;
  if (g.type === "normal") return 0;
  if (g.type === "length-percentage") {
    const lp = dimPctToValue(g.value);
    if (lp?.kind === "px") return lp.value;
    if (lp?.kind === "pct") {
      warnOnce(propName, "%", "% gap is not supported (use px)");
      return null;
    }
    // length but neither px nor %.
    warnOnce(propName, "non-px length", "non-px gap is not supported");
    return null;
  }
  return null;
}

// `border: <line-width> || <line-style> || <color>`
// → { width: px, style, color: string }. paint.js has its own typed
// helper (parseBorder); yoga-bind uses this version because it needs
// the width regardless of style (layout still reserves space).
export function parseBorderShorthand(value, propName = "border") {
  if (typeof value !== "string") return null;
  const v = parseDeclaration("border", value, paletteIfAvailable());
  if (!v) return null;
  let widthPx = 3;
  if (v.width?.type === "length") widthPx = lengthValueToPx(v.width.value);
  else if (v.width?.type === "thin") widthPx = 1;
  else if (v.width?.type === "thick") widthPx = 5;
  void propName;
  return { width: widthPx, style: v.style, color: cssColorToString(v.color) };
}

// Expand the `background` shorthand to its longhand declarations,
// preserving typed lightningcss values where downstream (paint)
// consumers accept them. Accepts a typed Background[] (from a parsed
// style rule) OR a string (from an inline style attribute), so both
// adapter code paths funnel through this one expander.
//
// Output is a hyphen-cased map. Multi-layer is preserved in the longhand
// arrays (image / position / size / repeat); attachment / origin / clip
// take the first layer's value; color is the last layer's color (color
// is only valid on the final layer per CSS-backgrounds-3 §3.1).
export function expandBackgroundShorthand(value, propName = "background") {
  let layers;
  if (Array.isArray(value)) {
    layers = value;
  } else if (typeof value === "string") {
    layers = parseDeclaration("background", value, paletteIfAvailable());
    if (!Array.isArray(layers)) return null;
  } else {
    return null;
  }
  if (layers.length === 0) return null;
  void propName;
  const out = {};
  out["background-image"] = layers.map((l) => l.image);
  out["background-position"] = layers.map((l) => l.position);
  out["background-size"] = layers.map((l) => l.size);
  out["background-repeat"] = layers.map((l) => l.repeat);
  out["background-attachment"] = layers[0].attachment ?? "scroll";
  out["background-origin"] = layers[0].origin ?? "padding-box";
  out["background-clip"] = layers[0].clip ?? "border-box";
  const lastColor = layers[layers.length - 1].color;
  if (lastColor) out["background-color"] = cssColorToString(lastColor);
  return out;
}

// `font: 16px/1.2 "Family"` shorthand. lightningcss types it as one
// declaration with split keys (family / size / lineHeight / weight /
// style / stretch / variantCaps). The adapter pre-parsed the value;
// here we fan it back out into the longhands paint reads, since the
// paint pipeline doesn't look at `style.font`.
export function expandFontShorthand(value) {
  if (!value || typeof value !== "object") return null;
  const out = {};
  if (value.family != null) out["font-family"] = value.family;
  if (value.size != null) out["font-size"] = value.size;
  if (value.lineHeight != null) out["line-height"] = value.lineHeight;
  if (value.weight != null) out["font-weight"] = value.weight;
  if (value.style != null) out["font-style"] = value.style;
  if (value.stretch != null) out["font-stretch"] = value.stretch;
  return Object.keys(out).length ? out : null;
}

// lightningcss CSS color → a string in the format our existing
// parseRgbColor (in skia.js) understands. parseRgbColor handles named,
// rgb(), rgba(), hex, etc. — so we just round-trip lightningcss's
// typed color to that string form.
export function cssColorToString(c) {
  if (!c) return null;
  switch (c.type) {
    case "rgb": {
      const r = Math.round(c.r);
      const g = Math.round(c.g);
      const b = Math.round(c.b);
      return c.alpha < 1 ? `rgb(${r} ${g} ${b} / ${c.alpha})` : `rgb(${r} ${g} ${b})`;
    }
    case "hsl":
      return c.alpha < 1
        ? `hsl(${c.h} ${c.s * 100}% ${c.l * 100}% / ${c.alpha})`
        : `hsl(${c.h} ${c.s * 100}% ${c.l * 100}%)`;
    case "currentcolor":
      return "currentColor";
    case "named":
      return c.name;
    case "hex":
      return `#${c.value}`;
    default:
      // hwb / lab / oklch / color() — parseRgbColor can't read those
      // yet; null lets the caller fall through to its default.
      return null;
  }
}
