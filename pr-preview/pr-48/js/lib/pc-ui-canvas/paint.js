// Paint pass — generic box renderer modeled on the CSS painting order.
//
// For each box, in order:
//   1. resolve state branches against the box's current input state
//      (hover, press, active) → final flat style
//   2. cascade inherited properties (color, fontFamily, fontSize,
//      lineHeight, textAlign) from the parent
//   3. paint background
//   4. paint border
//   5. paint content — which depends ONLY on box.props.text /
//      box.props.icon / box.children, never on widget identity
//
// No `paintLabel` / `paintButton` / `paintIcon`. The same `paintBox`
// renders every node. Widgets contribute by producing a `box` node
// with a recipe-resolved style + a content prop; they don't customize
// painting.
//
// References:
//   * CSS Backgrounds and Borders Level 3 — background then border
//     then content
//   * CSS Display Level 3 — replaced elements (svg here) take the
//     surrounding text color via currentColor
//   * CSS Cascade Level 5 — color / font-family / font-size /
//     line-height / text-align are inherited by default

import { resolveIconUrl } from "../pc-ui-recipes/icon.js";
import { activeTokens, resolveVarRefs } from "../pc-ui-recipes/tokens.js";
import { getCanvasKit, parseRgbColor, getTypeface } from "./skia.js";
import { getIcon, loadIcon } from "./icon-cache.js";
import { getImage, loadImage } from "./image-cache.js";
import { fitContain } from "./svg-icon.js";
import { schedulePaint } from "./scheduler.js";
import {
  parseDeclaration,
  lengthValueToPx,
  dimPctToValue,
  cssColorToString,
  fontFamilyFirst,
  fontSizePx,
} from "./css-parse.js";

// ── style resolution ──────────────────────────────────────────────────

// Merge `&:hover`/`&:active`/`&.is-active` branches into the base
// style based on current input state. Order matches CSS specificity:
// hover, then active (press), then is-active class.
function resolveStateBranches(style, state) {
  if (!style) return {};
  let merged = { ...style };
  if (state.hover && style["&:hover"]) merged = { ...merged, ...style["&:hover"] };
  if (state.press && style["&:active"]) merged = { ...merged, ...style["&:active"] };
  if (state.active && style["&.is-active"]) merged = { ...merged, ...style["&.is-active"] };
  // Drop branch keys from the final style so downstream code doesn't
  // accidentally read them.
  for (const k of Object.keys(merged)) if (k.startsWith("&")) delete merged[k];
  return merged;
}

// Properties that inherit by default per CSS Cascade. We propagate
// these from each box to its content + children before applying
// child-specific style overrides.
const INHERITED = [
  "color",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "textAlign",
  "letterSpacing",
];

function cascade(parent, own) {
  const out = {};
  for (const k of INHERITED) {
    if (parent && parent[k] != null) out[k] = parent[k];
  }
  if (own) {
    for (const k of Object.keys(own)) out[k] = own[k];
  }
  return out;
}

// When a property value is the literal `currentcolor` (either as a
// CSS string or the lightningcss-typed `{type: "currentcolor"}` form),
// substitute it with the node's resolved `color` value before color
// parsing kicks in. Without this, currentcolor paints fall back to the
// black/transparent defaults.
function resolveCurrentColor(value, style) {
  if (value == null) return value;
  const isCurrent =
    value === "currentcolor" ||
    value === "currentColor" ||
    (typeof value === "object" && !Array.isArray(value) && value.type === "currentcolor");
  if (!isCurrent) return value;
  return style?.color ?? "rgb(0, 0, 0)";
}

function resolveColor(value, palette, fallback) {
  if (value == null) return fallback;
  // Accept lightningcss-typed CssColor (from the WPT adapter) by
  // round-tripping to a CSS string before parseRgbColor.
  let asStr;
  if (typeof value === "object") {
    asStr = cssColorToString(value);
    if (asStr == null) return fallback;
  } else {
    asStr = String(value);
  }
  const resolved = resolveVarRefs(asStr, palette);
  const rgba = parseRgbColor(resolved);
  return rgba || fallback;
}

// Resolve `style.backgroundClip` / `backgroundOrigin` / `backgroundAttachment`
// — paint reads a single-layer keyword. The adapter stores these as
// per-layer arrays (lightningcss); recipes store a single string.
function firstKeyword(value, fallback) {
  if (Array.isArray(value)) return value[0] ?? fallback;
  return value ?? fallback;
}

// ── lightningcss typed-value extractors ──────────────────────────────
// Paint reads lightningcss-typed values straight off the style object
// when the adapter pre-parsed them, OR triggers parseDeclaration() on
// demand when the style holds a recipe string. Either way the helpers
// below take "the value at style.X" and return the concrete primitives
// paint needs (px widths, color tuples, resolved corner radii, etc.).

function normalizeProp(value, prop, palette) {
  // Already typed (object the adapter parsed via lightningcss).
  if (value && typeof value === "object") return value;
  // Recipe string — parse on demand. (Cache result on the style object
  // if we ever need the perf — current paint is once per repaint.)
  return parseDeclaration(prop, value, palette);
}

// Resolve `style.border` into the bits paint needs: width (px), style
// keyword (paint draws `solid` only), and an [r,g,b,a] color. Returns
// null when border doesn't paint anything (no width, style=none, or
// non-solid + color resolution failure).
function parseBorder(value, palette) {
  const v = normalizeProp(value, "border", palette);
  if (!v) return null;
  const ws = v.width;
  let widthPx = 3; // medium UA default
  if (ws?.type === "length") widthPx = lengthValueToPx(ws.value);
  else if (ws?.type === "thin") widthPx = 1;
  else if (ws?.type === "thick") widthPx = 5;
  if (v.style === "none" || v.style === "hidden") return null;
  if (widthPx <= 0) return null;
  if (!RENDERABLE_BORDER_STYLES.has(v.style)) return null;
  const renderStyle = SOLID_FALLBACK_STYLES.has(v.style) ? "solid" : v.style;
  const colorStr = cssColorToString(v.color);
  const color = resolveColor(colorStr, palette, null);
  if (!color) return null;
  return { width: widthPx, color, style: renderStyle };
}

// Border line-styles we render verbatim — anything else falls back to
// solid (double/groove/ridge/inset/outset) so the border ring is
// visible even if the texture isn't exact. CSS spec mandates the
// fallback when a UA "doesn't support" a style.
const RENDERABLE_BORDER_STYLES = new Set([
  "solid",
  "dashed",
  "dotted",
  "double",
  "groove",
  "ridge",
  "inset",
  "outset",
]);
const SOLID_FALLBACK_STYLES = new Set(["double", "groove", "ridge", "inset", "outset"]);

// Parse all four border sides into { top, right, bottom, left },
// each one a { width, color } pair or null when the side has style
// none/hidden / zero width / unsupported style. Combines the shorthand
// `border` (defaults) with the side-specific longhands `border-X-style`
// / `border-X-width` / `border-X-color`. Order: longhand wins over
// shorthand for the matching field on each side.
function parseBorderSides(style, palette) {
  const base = parseBorder(style.border, palette);
  const baseColor = base?.color || resolveColor("currentcolor", palette, [0, 0, 0, 1]);
  // The shorthand `border-color` / `border-style` / `border-width` may
  // be emitted as typed objects with per-side fields {top,right,bottom,
  // left} (lightningcss). Per-side colors from those shorthands beat
  // the `border` shorthand color but lose to a per-side longhand.
  const shColor = expandSideShorthand(style.borderColor);
  const shStyle = expandSideShorthand(style.borderStyle);
  const shWidth = expandSideShorthand(style.borderWidth);
  // Per-side SHORTHANDS — `border-top: <width> <style> <color>` is
  // emitted as a single typed Border object; it sits between the
  // 4-side shorthands above and the truly atomic longhands below.
  const stTop = style.borderTop;
  const stRight = style.borderRight;
  const stBottom = style.borderBottom;
  const stLeft = style.borderLeft;
  function resolveSide(side) {
    const styleKey = `border${side}Style`;
    const widthKey = `border${side}Width`;
    const colorKey = `border${side}Color`;
    const sideKey = side.toLowerCase();
    const sideShorthand = { Top: stTop, Right: stRight, Bottom: stBottom, Left: stLeft }[side];
    const sideStyle =
      sideKeyword(style[styleKey]) ??
      sideKeyword(sideShorthand?.style) ??
      sideKeyword(shStyle?.[sideKey]);
    const sideWidth =
      sideWidthPx(style[widthKey]) ??
      sideWidthPx(sideShorthand?.width) ??
      sideWidthPx(shWidth?.[sideKey]);
    const sideColorRaw = style[colorKey] ?? sideShorthand?.color ?? shColor?.[sideKey];
    const styleSet = sideStyle != null;
    const widthSet = sideWidth != null;
    const colorSet = sideColorRaw != null;

    // If no longhand AND no shorthand → no border on this side.
    if (!styleSet && !widthSet && !colorSet && !base) return null;

    // Resolved style: longhand > shorthand > base shorthand > "none"
    const finalStyle = styleSet ? sideStyle : base?.style || (base ? "solid" : "none");
    if (finalStyle === "none" || finalStyle === "hidden") return null;
    // We render solid + dashed + dotted; the other line-styles
    // (double, groove, ridge, inset, outset) fall back to solid for
    // visual approximation (they'd take meaningful work to match
    // pixel-exact and a flat-colored ring beats blank).
    if (!RENDERABLE_BORDER_STYLES.has(finalStyle)) return null;
    const renderStyle = SOLID_FALLBACK_STYLES.has(finalStyle) ? "solid" : finalStyle;

    // Resolved width: longhand > shorthand > UA default (medium = 3)
    const finalWidth = widthSet ? sideWidth : base ? base.width : 3;
    if (finalWidth <= 0) return null;

    // Resolved color: longhand > shorthand > currentcolor.
    let finalColor = baseColor;
    if (colorSet) {
      const concrete = resolveCurrentColor(sideColorRaw, style);
      const colorStr = typeof concrete === "string" ? concrete : cssColorToString(concrete);
      const c = resolveColor(colorStr, palette, null);
      if (c) finalColor = c;
    }
    if (!finalColor || finalColor[3] === 0) return null;
    return { width: finalWidth, color: finalColor, style: renderStyle };
  }
  return {
    top: resolveSide("Top"),
    right: resolveSide("Right"),
    bottom: resolveSide("Bottom"),
    left: resolveSide("Left"),
  };
}

// border-{side}-style is a single keyword (solid/dashed/none/...);
// lightningcss emits it as a plain string.
function sideKeyword(v) {
  if (v == null) return null;
  return typeof v === "string" ? v : null;
}

// `border-color` / `border-style` / `border-width` (the four-side
// shorthands) are emitted by lightningcss as { top, right, bottom,
// left } objects. Return them as-is; parseBorderSides reads each side
// off and applies the same per-field resolution it would for a single
// longhand. Returns null when value is unset or in a shape we don't
// recognize (e.g. a single-keyword string from recipes that we let
// fall through to the shorthand parse).
function expandSideShorthand(v) {
  if (v == null || typeof v !== "object") return null;
  if (Array.isArray(v)) return null;
  if (
    v.top !== undefined ||
    v.right !== undefined ||
    v.bottom !== undefined ||
    v.left !== undefined
  ) {
    return v;
  }
  return null;
}

// border-{side}-width can be a typed BorderSideWidth (thin/medium/
// thick keyword OR a length wrapper), or a plain length-percentage,
// or a string from recipes. Returns px or null when unset.
function sideWidthPx(v) {
  if (v == null) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string") return parseFloat(v) || 0;
  if (typeof v === "object") {
    if (v.type === "thin") return 1;
    if (v.type === "medium") return 3;
    if (v.type === "thick") return 5;
    if (v.type === "length") return lengthValueToPx(v.value);
    // Plain length-percentage from longhand (no width wrapper).
    return lengthValueToPx(v);
  }
  return null;
}

// Reads `style.border` to recover JUST the width — paint code that
// needs to inset the background-clip area or reserve space in layout
// uses this even when the border style is dashed/etc. (paint skips the
// stroke but layout still costs the same).
function borderWidth(value, palette) {
  const v = normalizeProp(value, "border", palette);
  if (!v) return 0;
  const ws = v.width;
  let widthPx = 3;
  if (ws?.type === "length") widthPx = lengthValueToPx(ws.value);
  else if (ws?.type === "thin") widthPx = 1;
  else if (ws?.type === "thick") widthPx = 5;
  if (v.style === "none" || v.style === "hidden") return 0;
  return widthPx;
}

// Per-side border widths in px for inset/reserve. Returns
// { top, right, bottom, left } honoring both `border` shorthand and
// the side longhands `border-X-{style,width}` — same precedence rules
// as parseBorderSides but width-only (style:none → 0).
function borderWidths(style, palette) {
  const base = borderWidth(style.border, palette);
  const shWidth = expandSideShorthand(style.borderWidth);
  const shStyle = expandSideShorthand(style.borderStyle);
  function side(s) {
    const styleKey = `border${s}Style`;
    const widthKey = `border${s}Width`;
    const sideKey = s.toLowerCase();
    const sideShorthand = {
      Top: style.borderTop,
      Right: style.borderRight,
      Bottom: style.borderBottom,
      Left: style.borderLeft,
    }[s];
    const sStyle =
      sideKeyword(style[styleKey]) ??
      sideKeyword(sideShorthand?.style) ??
      sideKeyword(shStyle?.[sideKey]);
    const sWidth =
      sideWidthPx(style[widthKey]) ??
      sideWidthPx(sideShorthand?.width) ??
      sideWidthPx(shWidth?.[sideKey]);
    const styleSet = sStyle != null;
    const widthSet = sWidth != null;
    if (!styleSet && !widthSet) return base; // shorthand only
    const finalStyle = styleSet ? sStyle : "solid";
    if (finalStyle === "none" || finalStyle === "hidden") return 0;
    return widthSet ? sWidth : base || 3;
  }
  return {
    top: side("Top"),
    right: side("Right"),
    bottom: side("Bottom"),
    left: side("Left"),
  };
}

function parsePaddingShorthand(value) {
  if (value == null) return { top: 0, right: 0, bottom: 0, left: 0 };
  if (typeof value === "number") return { top: value, right: value, bottom: value, left: value };
  if (typeof value === "object" && !Array.isArray(value)) {
    // lightningcss-typed padding: {top, right, bottom, left} where
    // each side is a length-percentage object. Coerce each to px.
    return {
      top: padSidePx(value.top),
      right: padSidePx(value.right),
      bottom: padSidePx(value.bottom),
      left: padSidePx(value.left),
    };
  }
  const parts = String(value)
    .split(/\s+/)
    .map((p) => parseFloat(p) || 0);
  if (parts.length === 1)
    return { top: parts[0], right: parts[0], bottom: parts[0], left: parts[0] };
  if (parts.length === 2)
    return { top: parts[0], right: parts[1], bottom: parts[0], left: parts[1] };
  if (parts.length === 3)
    return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[1] };
  return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] };
}

function padSidePx(v) {
  if (v == null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "object") {
    if (v.type === "length-percentage") {
      const inner = v.value;
      if (inner?.type === "dimension" && inner.value?.unit === "px") return inner.value.value;
      if (inner?.type === "value" && inner.value?.unit === "px") return inner.value.value;
      // Percentages can't be resolved without knowing the basis;
      // 0 fallback (will be visually wrong but won't break math).
      return 0;
    }
    if (v.type === "dimension" && v.value?.unit === "px") return v.value.value;
    if (v.type === "value" && v.value?.unit === "px") return v.value.value;
    if (v.unit === "px") return v.value;
  }
  return 0;
}

// Resolve `border-radius` into the corner-pair radii Skia's RRect
// expects. lightningcss models corners as Size2D = [horizontal,
// vertical] of DimensionPercentage. Percentage radii resolve against
// the box's width (x) / height (y) at paint time via resolveRadii().
// Returns null when every corner is statically zero.
function parseBorderRadius(style, palette) {
  // Start from the `border-radius` shorthand, then let per-corner
  // longhands override. lightningcss emits each longhand as a 2-tuple
  // [H, V] of length-percentage; an omitted second value gets filled
  // by lightningcss to match the first (so `border-top-left-radius:
  // 50px` arrives as [50px, 50px]).
  const sh = normalizeProp(style.borderRadius, "border-radius", palette);
  let tl = sh?.topLeft;
  let tr = sh?.topRight;
  let br = sh?.bottomRight;
  let bl = sh?.bottomLeft;
  if (style.borderTopLeftRadius != null) tl = style.borderTopLeftRadius;
  if (style.borderTopRightRadius != null) tr = style.borderTopRightRadius;
  if (style.borderBottomRightRadius != null) br = style.borderBottomRightRadius;
  if (style.borderBottomLeftRadius != null) bl = style.borderBottomLeftRadius;
  if (!tl && !tr && !br && !bl) return null;
  const corners = [tl, tr, br, bl];
  const x = corners.map((c) => dimPctToValue(c?.[0]) ?? { kind: "px", value: 0 });
  const y = corners.map((c) => dimPctToValue(c?.[1]) ?? { kind: "px", value: 0 });
  const isZero = (d) => d.kind === "px" && d.value <= 0;
  if (x.every(isZero) && y.every(isZero)) return null;
  return { x, y };
}

// Resolve {kind, value}-style radii into pixel-numeric per-corner
// arrays against the box's width (for x-radii) and height (for
// y-radii). Per CSS-backgrounds-3 §5.5.1.
function resolveRadii(radii, w, h) {
  if (!radii) return null;
  const px = (dim, basis) => (dim.kind === "pct" ? (dim.value / 100) * basis : dim.value);
  return {
    x: radii.x.map((d) => px(d, w)),
    y: radii.y.map((d) => px(d, h)),
  };
}

// Clamp per-corner radii so adjacent radii on the same edge don't
// exceed the edge length. Per CSS-backgrounds spec section 5.5.
function clampRadiiToBox(radii, w, h) {
  if (!radii) return null;
  const x = radii.x.slice();
  const y = radii.y.slice();
  const factors = [
    w / Math.max(1e-9, x[0] + x[1]), // top edge
    h / Math.max(1e-9, y[1] + y[2]), // right edge
    w / Math.max(1e-9, x[3] + x[2]), // bottom edge
    h / Math.max(1e-9, y[0] + y[3]), // left edge
  ];
  const f = Math.min(1, ...factors);
  if (f < 1) {
    for (let i = 0; i < 4; i++) {
      x[i] *= f;
      y[i] *= f;
    }
  }
  return { x, y };
}

// Build a Skia RRect (Float32Array of 12 floats) from an LTRB rect +
// per-corner radii. Order: [L, T, R, B, RX_TL, RY_TL, RX_TR, RY_TR,
// RX_BR, RY_BR, RX_BL, RY_BL].
function makeRRect(ck, l, t, r, b, radii) {
  // CanvasKit accepts a typed array; we hand it raw numbers here.
  return Float32Array.of(
    l,
    t,
    r,
    b,
    radii.x[0],
    radii.y[0],
    radii.x[1],
    radii.y[1],
    radii.x[2],
    radii.y[2],
    radii.x[3],
    radii.y[3],
  );
}

// ── Skia paint factories ─────────────────────────────────────────────

const BLACK = [0, 0, 0, 1];

function makeFillPaint(ck, color) {
  const paint = new ck.Paint();
  paint.setColor(ck.Color4f(color[0], color[1], color[2], color[3]));
  paint.setStyle(ck.PaintStyle.Fill);
  paint.setAntiAlias(true);
  return paint;
}

// ── tree walk ────────────────────────────────────────────────────────

// Paint the widget tree into the surface. The caller is responsible
// for clearing/filling the viewport background BEFORE calling paintTree;
// pc-ui-canvas apps paint the chrome's `bg-window` token, the WPT
// harness paints white, etc. This matches CSS's separation between
// the viewport (initial-containing-block) background and the document
// box tree.
// `baseUrl` resolves CSS `url(...)` references in declarations like
// `background-image: url(support/foo.png)`. Browser callers (defineApp)
// pass `location.href`; test callers (render-headless) pass the WPT
// case's `file://` URL. Optional — when omitted, paint skips images.
export function paintTree(skCanvas, root, logicalW, logicalH, baseUrl = null) {
  const ck = getCanvasKit();
  if (!ck) return;
  void logicalW;
  void logicalH;
  const palette = activeTokens();

  // Root is a synthetic container with no style; cascade from a
  // bare-bones initial style (CSS's "user agent" defaults).
  const initialStyle = {
    color: `rgb(var(--c-fg))`,
    fontFamily: '"VT323", monospace',
    fontSize: 14,
  };
  const ctx = { palette, baseUrl };
  for (const c of root.children) paintNode(ck, skCanvas, c, initialStyle, ctx);
}

function paintNode(ck, skCanvas, node, inheritedStyle, ctx) {
  if (!node || node.x == null) return;
  if (node.type === "#text") return; // primitive #text nodes carry the parent's text via props
  // Zero-sized boxes have nothing for us to draw (and zero-size
  // strokes produce stray pixel artifacts in Skia) — but children
  // might be absolutely positioned and still visible. Recurse into
  // children with the inherited style before bailing.
  if (node.w <= 0 || node.h <= 0) {
    if (node.children && node.children.length) {
      for (const c of node.children) paintNode(ck, skCanvas, c, inheritedStyle, ctx);
    }
    return;
  }
  const base = node.props.style || {};
  const resolved = resolveStateBranches(base, {
    hover: !!node.props._hover,
    press: !!node.props._press,
    active: !!node.props.active,
  });
  const style = cascade(inheritedStyle, resolved);

  // CSS paint order: outset box-shadows BEHIND background, then
  // background-color, background-image, INSET shadows (over the
  // background but clipped to the padding-box), then border, then
  // content.
  paintBoxShadowsOutset(ck, skCanvas, node, style, ctx.palette);
  paintBackground(ck, skCanvas, node, style, ctx.palette);
  paintBackgroundImage(ck, skCanvas, node, style, ctx);
  paintBoxShadowsInset(ck, skCanvas, node, style, ctx.palette);
  paintBorder(ck, skCanvas, node, style, ctx.palette, ctx);
  // `overflow: hidden | clip | scroll | auto` clips descendants to the
  // padding-box (per CSS overflow §3) — useful for tests using oversized
  // children inside fixed-size parents. We clip just `paintContent`
  // so the node's own border/background still extend to the border-box.
  const overflowKind = readOverflow(style.overflow);
  if (overflowKind && overflowKind !== "visible") {
    const padBox = namedBox(node, style, "padding-box", ctx.palette);
    const padRadii = namedBoxRadii(node, style, "padding-box", ctx.palette);
    skCanvas.save();
    clipToNamedBox(ck, skCanvas, padBox, padRadii);
    paintContent(ck, skCanvas, node, style, ctx);
    skCanvas.restore();
  } else {
    paintContent(ck, skCanvas, node, style, ctx);
  }
}

function readOverflow(v) {
  if (v == null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "object") {
    if (v.type === "keyword") return v.value;
    // lightningcss may emit overflow as { x, y } pair for shorthand.
    if (v.x != null || v.y != null) {
      // Worst-case clipping: if either axis says non-visible, clip.
      const ox = typeof v.x === "string" ? v.x : v.x?.value;
      const oy = typeof v.y === "string" ? v.y : v.y?.value;
      if (ox && ox !== "visible") return ox;
      if (oy && oy !== "visible") return oy;
    }
  }
  return null;
}

function paintBackground(ck, skCanvas, node, style, palette) {
  // Accept the CSS-canonical `backgroundColor` (what the WPT adapter +
  // CSS-camelCased styles emit) as well as our legacy `background`
  // (which our recipes currently use as a color-only shorthand).
  const bgValue = resolveCurrentColor(style.backgroundColor ?? style.background, style);
  if (!bgValue) return;
  const c = resolveColor(bgValue, palette, null);
  if (!c || c[3] === 0) return;

  // `background-clip` controls which box-edge the background paints
  // out to. Per CSS-backgrounds-3 §4.2:
  //   border-box (default) — paints to the outer border edge.
  //   padding-box          — clipped to the inside of the border.
  //   content-box          — clipped to the inside of border+padding.
  // The current box's geometry IS its border-box (Yoga lays out
  // border-box dimensions); we inset by border-width and/or padding
  // to derive the other clips.
  const clip = firstKeyword(style.backgroundClip, "border-box");
  // For the clip-rect inset we need the border WIDTH even when we
  // don't paint the border itself (style=dashed/dotted/etc. — paint
  // skips, but layout still reserves the space).
  const bw = borderWidths(style, palette);
  let insetL = 0,
    insetT = 0,
    insetR = 0,
    insetB = 0;
  if (clip === "padding-box" || clip === "content-box") {
    insetT = bw.top;
    insetR = bw.right;
    insetB = bw.bottom;
    insetL = bw.left;
  }
  if (clip === "content-box") {
    const pad = parsePaddingShorthand(style.padding);
    insetT += pad.top;
    insetR += pad.right;
    insetB += pad.bottom;
    insetL += pad.left;
  }
  const w = node.w - insetL - insetR;
  const h = node.h - insetT - insetB;
  if (w <= 0 || h <= 0) return; // clip rectangle vanished → no fill

  const l = node.x + insetL;
  const t = node.y + insetT;
  const r = l + w;
  const b = t + h;

  const paint = makeFillPaint(ck, c);
  // Per CSS-backgrounds §5.5, when the box has a border-radius the
  // background clip's corners are inset by the same amount on each
  // side. Approximation: shrink each corner radius by the per-side
  // inset (clamped to 0). Border-radius is resolved against the
  // border-box dimensions (node.w, node.h) per spec, NOT the clipped
  // dimensions — the % radii refer to the outer box.
  const baseRadii = resolveRadii(parseBorderRadius(style, palette), node.w, node.h);
  let radii = null;
  if (baseRadii) {
    radii = {
      x: [
        Math.max(0, baseRadii.x[0] - Math.max(insetL, insetT)),
        Math.max(0, baseRadii.x[1] - Math.max(insetR, insetT)),
        Math.max(0, baseRadii.x[2] - Math.max(insetR, insetB)),
        Math.max(0, baseRadii.x[3] - Math.max(insetL, insetB)),
      ],
      y: [
        Math.max(0, baseRadii.y[0] - Math.max(insetL, insetT)),
        Math.max(0, baseRadii.y[1] - Math.max(insetR, insetT)),
        Math.max(0, baseRadii.y[2] - Math.max(insetR, insetB)),
        Math.max(0, baseRadii.y[3] - Math.max(insetL, insetB)),
      ],
    };
    radii = clampRadiiToBox(radii, w, h);
  }
  if (radii) {
    skCanvas.drawRRect(makeRRect(ck, l, t, r, b, radii), paint);
  } else {
    skCanvas.drawRect(ck.LTRBRect(l, t, r, b), paint);
  }
  paint.delete();
}

// Paint outset box-shadows BEHIND the box's background. CSS spec:
// each outset shadow's shape is the border-box expanded by `spread`
// in all directions, translated by (xOffset, yOffset), then blurred
// by `blur`. Multiple shadows: the FIRST in the comma-separated list
// paints ON TOP of the rest — so we iterate in reverse.
function paintBoxShadowsOutset(ck, skCanvas, node, style, palette) {
  const shadows = parseBoxShadows(style.boxShadow, palette);
  if (!shadows) return;
  const outerRadii = clampRadiiToBox(
    resolveRadii(parseBorderRadius(style, palette), node.w, node.h),
    node.w,
    node.h,
  );
  const ol = node.x;
  const ot = node.y;
  const or = node.x + node.w;
  const ob = node.y + node.h;
  const zero = { x: [0, 0, 0, 0], y: [0, 0, 0, 0] };
  // Reverse iteration: shadow[0] is topmost → paint last.
  for (let i = shadows.length - 1; i >= 0; i--) {
    const s = shadows[i];
    if (s.inset) continue;
    if (s.color[3] === 0) continue;
    const sx = ol + s.xOffset - s.spread;
    const sy = ot + s.yOffset - s.spread;
    const ex = or + s.xOffset + s.spread;
    const ey = ob + s.yOffset + s.spread;
    if (ex <= sx || ey <= sy) continue;
    const shadowRadii = expandRadii(outerRadii, s.spread);
    const paint = new ck.Paint();
    paint.setColor(ck.Color4f(s.color[0], s.color[1], s.color[2], s.color[3]));
    paint.setStyle(ck.PaintStyle.Fill);
    // CSS blur radius ≈ 2 × Gaussian sigma; Skia's MaskFilter takes sigma.
    if (s.blur > 0) {
      const blur = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, s.blur / 2, true);
      paint.setMaskFilter(blur);
    }
    // Clip out the original box's interior so the shadow doesn't show
    // THROUGH a transparent background. Use diff clip with the outer
    // box's RRect (border-box, full radius).
    skCanvas.save();
    skCanvas.clipRRect(
      makeRRect(ck, ol, ot, or, ob, outerRadii || zero),
      ck.ClipOp.Difference,
      true,
    );
    skCanvas.drawRRect(makeRRect(ck, sx, sy, ex, ey, shadowRadii || zero), paint);
    skCanvas.restore();
    paint.delete();
  }
}

// Paint inset box-shadows OVER the background but inside the padding-
// box. CSS spec: each inset shadow's shape is the padding-box
// contracted by `spread`, translated by (xOffset, yOffset). Visually
// we want the shadow's "void" — the un-shadowed area — to occupy the
// shifted shape, with the rest of the padding-box being shadow color.
// Skia trick: drawDRRect (paddingBoxRRect minus shadowShapeRRect),
// blurred, clipped to padding-box.
function paintBoxShadowsInset(ck, skCanvas, node, style, palette) {
  const shadows = parseBoxShadows(style.boxShadow, palette);
  if (!shadows) return;
  // Inset shadows are clipped to the PADDING-box (inside any border).
  const bw = borderWidths(style, palette);
  const pl = node.x + bw.left;
  const pt = node.y + bw.top;
  const pr = node.x + node.w - bw.right;
  const pb = node.y + node.h - bw.bottom;
  if (pr <= pl || pb <= pt) return;
  const outerRadii = clampRadiiToBox(
    resolveRadii(parseBorderRadius(style, palette), node.w, node.h),
    node.w,
    node.h,
  );
  // Padding-box radii = outer radii minus border-width on each side
  // (clamped to zero), per CSS-backgrounds §5.5.1.
  const padRadii = outerRadii && {
    x: [
      Math.max(0, outerRadii.x[0] - bw.left),
      Math.max(0, outerRadii.x[1] - bw.right),
      Math.max(0, outerRadii.x[2] - bw.right),
      Math.max(0, outerRadii.x[3] - bw.left),
    ],
    y: [
      Math.max(0, outerRadii.y[0] - bw.top),
      Math.max(0, outerRadii.y[1] - bw.top),
      Math.max(0, outerRadii.y[2] - bw.bottom),
      Math.max(0, outerRadii.y[3] - bw.bottom),
    ],
  };
  const zero = { x: [0, 0, 0, 0], y: [0, 0, 0, 0] };
  for (let i = shadows.length - 1; i >= 0; i--) {
    const s = shadows[i];
    if (!s.inset) continue;
    if (s.color[3] === 0) continue;
    // Shadow void: padding-box contracted by spread, translated by
    // (xOffset, yOffset). Wherever the void doesn't cover, the
    // padding-box is filled with the shadow color (blurred).
    const vx = pl + s.xOffset + s.spread;
    const vy = pt + s.yOffset + s.spread;
    const vr = pr + s.xOffset - s.spread;
    const vb = pb + s.yOffset - s.spread;
    const voidRadii = expandRadii(padRadii, -s.spread);
    const paint = new ck.Paint();
    paint.setColor(ck.Color4f(s.color[0], s.color[1], s.color[2], s.color[3]));
    paint.setStyle(ck.PaintStyle.Fill);
    if (s.blur > 0) {
      const blur = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, s.blur / 2, true);
      paint.setMaskFilter(blur);
    }
    skCanvas.save();
    skCanvas.clipRRect(makeRRect(ck, pl, pt, pr, pb, padRadii || zero), ck.ClipOp.Intersect, true);
    // Skia's drawDRRect requires the inner rrect to be CONTAINED in
    // the outer; if the void rect doesn't intersect the padding-box at
    // all (e.g. the shadow is offset so far it leaves the box entirely)
    // the inner is outside the outer and Skia draws nothing. In that
    // case the CSS-correct result is "shadow fills the whole padding-
    // box" — no void to subtract.
    const voidIntersectsPad = vx < pr && vy < pb && vr > pl && vb > pt;
    if (vr > vx && vb > vy && voidIntersectsPad) {
      // Clamp the void to the padding-box so drawDRRect sees a
      // contained inner. Beyond the clamp, the void contribution is
      // 0 anyway (those areas are outside the clip).
      const cvx = Math.max(vx, pl);
      const cvy = Math.max(vy, pt);
      const cvr = Math.min(vr, pr);
      const cvb = Math.min(vb, pb);
      skCanvas.drawDRRect(
        makeRRect(ck, pl, pt, pr, pb, padRadii || zero),
        makeRRect(ck, cvx, cvy, cvr, cvb, voidRadii || zero),
        paint,
      );
    } else {
      // Void collapsed → shadow fills the entire padding-box.
      skCanvas.drawRRect(makeRRect(ck, pl, pt, pr, pb, padRadii || zero), paint);
    }
    skCanvas.restore();
    paint.delete();
  }
}

// Adjust per-corner radii by `delta` in both x and y. Positive delta
// expands (outset shadow rect), negative contracts (inset void).
// Each corner is clamped to zero — radii can't go negative.
function expandRadii(r, delta) {
  if (!r) return null;
  if (delta === 0) return r;
  return {
    x: r.x.map((v) => Math.max(0, v + delta)),
    y: r.y.map((v) => Math.max(0, v + delta)),
  };
}

// Parse the CSS `box-shadow` property — single value or comma-separated
// list. Returns an array of resolved shadows: { color: [r,g,b,a],
// xOffset, yOffset, blur, spread, inset } in px, or null when the
// property is unset / explicitly `none`.
function parseBoxShadows(value, palette) {
  if (value == null || value === "none") return null;
  const raw = normalizeProp(value, "box-shadow", palette);
  if (!raw) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) return null;
  const out = [];
  for (const s of list) {
    if (!s) continue;
    // Per CSS Backgrounds 3 §7.2: negative blur is INVALID; the whole
    // shadow is ignored (not clamped to zero). Same logic applies to
    // any unparseable length.
    const blurPx = lengthValueToPx(s.blur);
    if (blurPx != null && blurPx < 0) continue;
    const colorStr = cssColorToString(s.color);
    const color = resolveColor(colorStr, palette, [0, 0, 0, 1]);
    out.push({
      color,
      xOffset: lengthValueToPx(s.xOffset) || 0,
      yOffset: lengthValueToPx(s.yOffset) || 0,
      blur: blurPx || 0,
      spread: lengthValueToPx(s.spread) || 0,
      inset: !!s.inset,
    });
  }
  return out.length > 0 ? out : null;
}

function paintBorder(ck, skCanvas, node, style, palette, ctx) {
  // When `border-image-source` is set and resolvable, it REPLACES the
  // border color/style rendering per CSS Backgrounds 3 §6. The plain
  // border still reserves layout space (handled at yoga-bind), but
  // the paint draws the image instead.
  if (paintBorderImage(ck, skCanvas, node, style, palette, ctx)) return;
  const sides = parseBorderSides(style, palette);
  const hasAny = sides.top || sides.right || sides.bottom || sides.left;
  if (!hasAny) return;

  const ol = node.x;
  const ot = node.y;
  const or = node.x + node.w;
  const ob = node.y + node.h;

  // Same-color same-width all-four-sides fast path: drawDRRect paints
  // the ring in one shot (and honors border-radius without per-corner
  // arc math). The slow path below draws each side as a trapezoid
  // mitered diagonally to the outer corners — correct for differing
  // widths/colors but a rect-rect difference for the uniform case.
  // Dashed / dotted handler — per-side stroked centerline with a
  // dash PathEffect. Per CSS, the dash pattern is implementation-
  // defined; we use 2× the border width for dashes (with equal gap)
  // and ~1× for dots, matching Chrome's approximation.
  if (anyDashedOrDotted(sides)) {
    paintBorderDashedDotted(ck, skCanvas, node, style, sides, palette);
    return;
  }
  if (uniformSolidBorder(sides)) {
    const b = sides.top; // representative; all four sides identical
    const fill = makeFillPaint(ck, b.color);
    const outerRadii = clampRadiiToBox(
      resolveRadii(parseBorderRadius(style, palette), node.w, node.h),
      node.w,
      node.h,
    );
    const innerRadii = outerRadii && {
      x: outerRadii.x.map((v) => Math.max(0, v - b.width)),
      y: outerRadii.y.map((v) => Math.max(0, v - b.width)),
    };
    const zero = { x: [0, 0, 0, 0], y: [0, 0, 0, 0] };
    skCanvas.drawDRRect(
      makeRRect(ck, ol, ot, or, ob, outerRadii || zero),
      makeRRect(ck, ol + b.width, ot + b.width, or - b.width, ob - b.width, innerRadii || zero),
      fill,
    );
    fill.delete();
    return;
  }

  // Per-side painter: each side is a trapezoid from the outer corner
  // pair to the inner corner pair, mitered along the box diagonals.
  // Border-radius is currently ignored in this slow path — the few
  // tests that mix per-side widths with rounded corners are rare and
  // would need per-corner arc tessellation.
  //
  // IMPORTANT: the inset positions use EVERY side's RESOLVED WIDTH —
  // including sides that we don't paint (e.g. transparent borders, or
  // style:none with non-zero width). Otherwise the trapezoids degrade
  // to rectangles when one side is omitted, and the classic
  // "CSS triangle" pattern (`border: 50px solid X; border-color:
  // transparent transparent X transparent`) renders as a rectangle
  // instead of an upward triangle.
  const bw = borderWidths(style, palette);
  const il = ol + bw.left;
  const it = ot + bw.top;
  const ir = or - bw.right;
  const ib = ob - bw.bottom;

  if (sides.top) paintBorderSide(ck, skCanvas, [ol, ot, or, ot, ir, it, il, it], sides.top.color);
  if (sides.right)
    paintBorderSide(ck, skCanvas, [or, ot, or, ob, ir, ib, ir, it], sides.right.color);
  if (sides.bottom)
    paintBorderSide(ck, skCanvas, [or, ob, ol, ob, il, ib, ir, ib], sides.bottom.color);
  if (sides.left) paintBorderSide(ck, skCanvas, [ol, ob, ol, ot, il, it, il, ib], sides.left.color);
}

// Paint a CSS `border-image`. Returns true when an image-source was
// present AND we attempted to draw it (whether or not the image is
// loaded yet — pending loads schedule a repaint). When this returns
// true, the regular border paint is suppressed for the node.
//
// Spec: CSS Backgrounds 3 §6 — "border-image". Pipeline:
//   1. source: load the image (or fall through for `none`/gradient
//      sources, which we don't yet handle).
//   2. slice: cut the source into 9 regions — 4 corners, 4 edges, center.
//   3. width: compute per-side widths of the destination border-area.
//   4. outset: extend the destination outward.
//   5. repeat: pick TileMode for the 4 edges + center per axis
//      (stretch | repeat | round | space).
//   6. Draw corners (always stretched), edges + center per tile mode.
function paintBorderImage(ck, skCanvas, node, style, palette, ctx) {
  // Read either the longhand `border-image-source` or unpack the
  // shorthand `border-image` (lightningcss emits one or the other).
  const sh = style.borderImage;
  const src = style.borderImageSource || sh?.source;
  if (!src || src === "none" || src?.type === "none") return false;
  let img;
  let ownImage = false;
  if (src.type === "url") {
    const rawUrl = src.value?.url;
    if (!rawUrl || !ctx?.baseUrl) return false;
    let absUrl;
    try {
      absUrl = new URL(rawUrl, ctx.baseUrl).href;
    } catch {
      return false;
    }
    img = getImage(absUrl);
    if (!img) {
      loadImage(absUrl)
        .then(() => schedulePaint())
        .catch((e) => console.warn("[pc-ui-canvas] border-image load failed:", absUrl, e.message));
      // Returning true suppresses the fallback border paint while we
      // wait for the image — matches CSS spec ("if the image is not
      // yet available, the border-image area is left transparent").
      return true;
    }
  } else if (src.type === "gradient") {
    // Render the gradient into a temp surface sized to the border-area,
    // then use that as the source image. Slice percentages still work
    // (resolve against the rendered surface), and `number` slices map
    // to source pixels (which we control). Choose a generous source
    // size so slices stay above 1 px even when the border-area is
    // small.
    img = renderGradientToImage(ck, src.value, node, style, palette, ctx);
    if (!img) return false;
    ownImage = true;
  } else {
    return false;
  }

  const iw = img.width();
  const ih = img.height();
  if (iw <= 0 || ih <= 0) return true;

  // Slice offsets — `number` is image-pixels for raster, `percentage`
  // is fraction of source dimension. Order: [top, right, bottom, left].
  // CSS default for border-image-slice is 100% (the whole image, no
  // splitting). When the longhand is unset we synthesize that default
  // so a test with just `border-image-source: url(...)` renders the
  // 4 corners as expected.
  const slice = style.borderImageSlice ||
    sh?.slice || {
      offsets: [
        { type: "percentage", value: 1 },
        { type: "percentage", value: 1 },
        { type: "percentage", value: 1 },
        { type: "percentage", value: 1 },
      ],
      fill: false,
    };
  const offsets = slice?.offsets;
  if (!offsets || offsets.length < 4) return true;
  function sliceLen(o, basis) {
    if (!o) return 0;
    if (o.type === "number") return o.value;
    if (o.type === "percentage") return o.value * basis;
    return 0;
  }
  const sT = clamp(sliceLen(offsets[0], ih), 0, ih);
  const sR = clamp(sliceLen(offsets[1], iw), 0, iw);
  const sB = clamp(sliceLen(offsets[2], ih), 0, ih);
  const sL = clamp(sliceLen(offsets[3], iw), 0, iw);
  const fill = !!slice?.fill;
  // Adjust for over-large slices: per spec, if T+B >= H or L+R >= W,
  // the affected edge collapses (no edges drawn, only corners + maybe
  // a stretched center).
  const sHorizFits = sL + sR < iw;
  const sVertFits = sT + sB < ih;

  // Destination border-area = border-box, extended OUTWARD by the
  // outset on each side. Per spec, outset values are independent of
  // border-width: number = multiplier of border-width, length = px.
  const bw = borderWidths(style, palette);
  const outset = readSideLengths(style.borderImageOutset || sh?.outset, bw);
  const dl = node.x - outset[3];
  const dt = node.y - outset[0];
  const dr = node.x + node.w + outset[1];
  const db = node.y + node.h + outset[2];

  // Border-image-width: number = multiplier of border-width, length-
  // percentage = length or % of border-box (NOT image). Defaults to 1.
  const widthArr = style.borderImageWidth || sh?.width;
  const wTop = sideToBorderWidth(widthArr?.[0], bw.top, node.h, 1);
  const wRight = sideToBorderWidth(widthArr?.[1], bw.right, node.w, 1);
  const wBottom = sideToBorderWidth(widthArr?.[2], bw.bottom, node.h, 1);
  const wLeft = sideToBorderWidth(widthArr?.[3], bw.left, node.w, 1);

  const repeat = style.borderImageRepeat ||
    sh?.repeat || { horizontal: "stretch", vertical: "stretch" };
  const hRep = repeat.horizontal || "stretch";
  const vRep = repeat.vertical || "stretch";

  // Corner destinations clip to the side widths. Corners ALWAYS draw
  // (CSS spec). Edges draw between corner pairs if the inner span is
  // positive (otherwise the edge collapses).
  const innerW = dr - dl - wLeft - wRight;
  const innerH = db - dt - wTop - wBottom;
  const ddR = dr - wRight;
  const ddB = db - wBottom;
  const ddL = dl + wLeft;
  const ddT = dt + wTop;
  const srcW = iw - sL - sR;
  const srcH = ih - sT - sB;

  // Helper: draw a source region into a destination region, with the
  // appropriate tile mode for the axis. For stretch (the common
  // simplest case), Skia's drawImageRect with FilterMode.Linear gives
  // a smooth resize. For repeat/round, we tile the source region.
  function drawRegion(srcL, srcT, srcR, srcB, dstL, dstT, dstR, dstB, axisH, axisV) {
    if (dstR <= dstL || dstB <= dstT) return;
    if (srcR <= srcL || srcB <= srcT) return;
    if (axisH === "stretch" && axisV === "stretch") {
      skCanvas.drawImageRect(
        img,
        ck.LTRBRect(srcL, srcT, srcR, srcB),
        ck.LTRBRect(dstL, dstT, dstR, dstB),
        null,
      );
      return;
    }
    // For non-stretch, build an ImageShader of the source region.
    // Skia's makeShaderOptions doesn't support sub-region shaders
    // directly, so emit drawImageRect per tile.
    const srcRect = ck.LTRBRect(srcL, srcT, srcR, srcB);
    const tileW = srcR - srcL;
    const tileH = srcB - srcT;
    // "round" mode: scale tile so an integer number fits exactly.
    // "repeat" mode: tile at natural size from the center, clipped.
    // "space" mode: tile naturally, leftover distributed between tiles.
    function tilesAlong(mode, span, baseTile) {
      if (baseTile <= 0) return [{ off: 0, size: span }];
      if (mode === "stretch") return [{ off: 0, size: span }];
      if (mode === "round") {
        const n = Math.max(1, Math.round(span / baseTile));
        const sized = span / n;
        return Array.from({ length: n }, (_, i) => ({ off: i * sized, size: sized }));
      }
      if (mode === "space") {
        const n = Math.max(1, Math.floor(span / baseTile));
        if (n === 1) return [{ off: (span - baseTile) / 2, size: baseTile }];
        const gap = (span - n * baseTile) / (n - 1);
        return Array.from({ length: n }, (_, i) => ({ off: i * (baseTile + gap), size: baseTile }));
      }
      // repeat — center-anchored, tiles spill into the span.
      const n = Math.ceil(span / baseTile);
      const startOff = (span - n * baseTile) / 2;
      return Array.from({ length: n }, (_, i) => ({
        off: startOff + i * baseTile,
        size: baseTile,
      }));
    }
    const tilesH = tilesAlong(axisH, dstR - dstL, tileW);
    const tilesV = tilesAlong(axisV, dstB - dstT, tileH);
    skCanvas.save();
    skCanvas.clipRect(ck.LTRBRect(dstL, dstT, dstR, dstB), ck.ClipOp.Intersect, true);
    for (const tv of tilesV) {
      for (const th of tilesH) {
        skCanvas.drawImageRect(
          img,
          srcRect,
          ck.LTRBRect(
            dstL + th.off,
            dstT + tv.off,
            dstL + th.off + th.size,
            dstT + tv.off + tv.size,
          ),
          null,
        );
      }
    }
    skCanvas.restore();
  }

  // 4 corners — always stretched per spec.
  if (wTop > 0 && wLeft > 0) drawRegion(0, 0, sL, sT, dl, dt, ddL, ddT, "stretch", "stretch");
  if (wTop > 0 && wRight > 0)
    drawRegion(iw - sR, 0, iw, sT, ddR, dt, dr, ddT, "stretch", "stretch");
  if (wBottom > 0 && wLeft > 0)
    drawRegion(0, ih - sB, sL, ih, dl, ddB, ddL, db, "stretch", "stretch");
  if (wBottom > 0 && wRight > 0)
    drawRegion(iw - sR, ih - sB, iw, ih, ddR, ddB, dr, db, "stretch", "stretch");

  // 4 edges — tile per the requested repeat per axis.
  if (sHorizFits && innerW > 0) {
    if (wTop > 0) drawRegion(sL, 0, iw - sR, sT, ddL, dt, ddR, ddT, hRep, "stretch");
    if (wBottom > 0) drawRegion(sL, ih - sB, iw - sR, ih, ddL, ddB, ddR, db, hRep, "stretch");
  }
  if (sVertFits && innerH > 0) {
    if (wLeft > 0) drawRegion(0, sT, sL, ih - sB, dl, ddT, ddL, ddB, "stretch", vRep);
    if (wRight > 0) drawRegion(iw - sR, sT, iw, ih - sB, ddR, ddT, dr, ddB, "stretch", vRep);
  }

  // Center — only drawn when slice has `fill` keyword.
  if (fill && srcW > 0 && srcH > 0 && innerW > 0 && innerH > 0) {
    drawRegion(sL, sT, iw - sR, ih - sB, ddL, ddT, ddR, ddB, hRep, vRep);
  }
  if (ownImage && img.delete) img.delete();
  return true;
}

// Render a typed lightningcss gradient value into an SkImage. The
// gradient is painted via the same paint{Linear,Radial,Conic}Gradient
// shaders into an offscreen surface, then snapshotted. The surface
// matches the border-area size so slicing percentages line up; for
// border-image purposes the gradient covers the entire surface.
function renderGradientToImage(ck, g, node, style, palette, ctx) {
  if (!g) return null;
  // Source surface size: the same outset-expanded border area the rest
  // of the paint code uses; this keeps slice percentages meaningful.
  const bw = borderWidths(style, palette);
  const sh = style.borderImage;
  const outset = readSideLengths(style.borderImageOutset || sh?.outset, bw);
  const w = Math.max(1, Math.round(node.w + outset[1] + outset[3]));
  const h = Math.max(1, Math.round(node.h + outset[0] + outset[2]));
  const surface = ck.MakeSurface(w, h);
  if (!surface) return null;
  const c = surface.getCanvas();
  // Synthesize a node + style for the gradient paint so it renders into
  // (0, 0) - (w, h) regardless of where the actual border lives. We
  // reuse the existing gradient functions to keep one source of truth.
  const fakeNode = { x: 0, y: 0, w, h };
  const fakeStyle = { backgroundOrigin: "padding-box", backgroundClip: "border-box" };
  const repeating = g?.type?.startsWith("repeating-") || false;
  const fakeCtx = { palette, baseUrl: ctx?.baseUrl || null };
  if (g.type === "linear" || g.type === "repeating-linear") {
    paintLinearGradient(ck, c, fakeNode, fakeStyle, fakeCtx, g, repeating);
  } else if (g.type === "radial" || g.type === "repeating-radial") {
    paintRadialGradient(ck, c, fakeNode, fakeStyle, fakeCtx, g, repeating);
  } else if (g.type === "conic" || g.type === "repeating-conic") {
    paintConicGradient(ck, c, fakeNode, fakeStyle, fakeCtx, g, repeating);
  } else {
    surface.delete();
    return null;
  }
  surface.flush();
  const img = surface.makeImageSnapshot();
  surface.delete();
  return img;
}

function clamp(v, lo, hi) {
  return Math.min(Math.max(v, lo), hi);
}

// border-image-width / border-image-outset are 4-tuples of typed
// values. Each entry is { type: "number"/"length"/"length-percentage"/
// "auto", value }. `numberBasis` is what `number` multiplies (border-
// width for width, border-width for outset). `pctBasis` is the basis
// for percentage values.
function sideToBorderWidth(v, numberBasis, pctBasis, defaultMul) {
  if (v == null) return numberBasis * (defaultMul ?? 1);
  if (v.type === "auto") return numberBasis;
  if (v.type === "number") return v.value * numberBasis;
  if (v.type === "length") return lengthValueToPx(v.value) || 0;
  if (v.type === "length-percentage") {
    const inner = v.value;
    if (inner?.type === "percentage") return inner.value * pctBasis;
    if (inner?.type === "dimension") return lengthValueToPx(inner) || 0;
  }
  return numberBasis * (defaultMul ?? 1);
}

function readSideLengths(arr, bw) {
  if (!arr || arr.length < 4) {
    return [0, 0, 0, 0];
  }
  return [
    sideToBorderWidth(arr[0], bw.top, bw.top, 0),
    sideToBorderWidth(arr[1], bw.right, bw.right, 0),
    sideToBorderWidth(arr[2], bw.bottom, bw.bottom, 0),
    sideToBorderWidth(arr[3], bw.left, bw.left, 0),
  ];
}

function anyDashedOrDotted(sides) {
  for (const s of [sides.top, sides.right, sides.bottom, sides.left]) {
    if (s && (s.style === "dashed" || s.style === "dotted")) return true;
  }
  return false;
}

// Paint per-side dashed/dotted (or mixed with solid sides). Each side
// is a stroked centerline within the border ring, dashed via Skia's
// PathEffect.MakeDash. Solid sides on the same node fall through to
// drawDRRect-style fills inset by the OTHER sides' widths.
function paintBorderDashedDotted(ck, skCanvas, node, style, sides, palette) {
  const bw = borderWidths(style, palette);
  const ol = node.x;
  const ot = node.y;
  const or = node.x + node.w;
  const ob = node.y + node.h;
  // Side centerlines run along the middle of the border ring.
  function drawSide(side, x0, y0, x1, y1) {
    if (!side) return;
    const w = side.width;
    if (w <= 0) return;
    const paint = new ck.Paint();
    paint.setColor(ck.Color4f(side.color[0], side.color[1], side.color[2], side.color[3]));
    paint.setStyle(ck.PaintStyle.Stroke);
    paint.setStrokeWidth(w);
    if (side.style === "dashed") {
      // CSS spec doesn't fix the pattern; Chrome uses ~2w on / ~2w off
      // for dashes. Match that.
      const dash = ck.PathEffect.MakeDash([w * 2, w * 2], 0);
      paint.setPathEffect(dash);
      dash.delete();
    } else if (side.style === "dotted") {
      // Round caps + 0-length dashes draws a row of dots, spaced ~2w.
      paint.setStrokeCap(ck.StrokeCap.Round);
      const dash = ck.PathEffect.MakeDash([0, w * 2], 0);
      paint.setPathEffect(dash);
      dash.delete();
    }
    const path = new ck.Path();
    path.moveTo(x0, y0);
    path.lineTo(x1, y1);
    skCanvas.drawPath(path, paint);
    path.delete();
    paint.delete();
  }
  // Centerlines: half the border-width inset from the outer edge,
  // and the OTHER axis's centerline endpoints sit at the inner
  // corner extents so adjacent sides don't double-paint their corners.
  drawSide(sides.top, ol + bw.left, ot + bw.top / 2, or - bw.right, ot + bw.top / 2);
  drawSide(sides.bottom, ol + bw.left, ob - bw.bottom / 2, or - bw.right, ob - bw.bottom / 2);
  drawSide(sides.left, ol + bw.left / 2, ot + bw.top, ol + bw.left / 2, ob - bw.bottom);
  drawSide(sides.right, or - bw.right / 2, ot + bw.top, or - bw.right / 2, ob - bw.bottom);
}

function uniformSolidBorder(sides) {
  const t = sides.top,
    r = sides.right,
    b = sides.bottom,
    l = sides.left;
  if (!t || !r || !b || !l) return false;
  if (t.width !== r.width || t.width !== b.width || t.width !== l.width) return false;
  return (
    colorsEqual(t.color, r.color) && colorsEqual(t.color, b.color) && colorsEqual(t.color, l.color)
  );
}

function colorsEqual(a, b) {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

// Paint a four-point border trapezoid (outer1, outer2, inner2, inner1).
function paintBorderSide(ck, skCanvas, pts, color) {
  const path = new ck.Path();
  path.moveTo(pts[0], pts[1]);
  path.lineTo(pts[2], pts[3]);
  path.lineTo(pts[4], pts[5]);
  path.lineTo(pts[6], pts[7]);
  path.close();
  const fill = makeFillPaint(ck, color);
  skCanvas.drawPath(path, fill);
  path.delete();
  fill.delete();
}

// Content: one of text, icon, or recurse into children. Mutually
// exclusive in the widget API — but if a node specifies both, text
// wins (matches the "first applicable" pattern).
function paintContent(ck, skCanvas, node, style, ctx) {
  if (node.props.text != null && node.props.text !== "") {
    paintTextContent(ck, skCanvas, node, style, ctx.palette);
    return;
  }
  if (node.props.icon) {
    paintIconContent(ck, skCanvas, node, style, ctx.palette);
    return;
  }
  for (const c of node.children) paintNode(ck, skCanvas, c, style, ctx);
}

// Compute one of CSS background's three named boxes against the
// node geometry. `node.{x,y,w,h}` is the border-box; padding-box
// insets by border-width; content-box insets further by padding.
// background-origin chooses the area for image POSITION;
// background-clip chooses the area for image VISIBILITY.
function namedBox(node, style, kind, palette) {
  const bw = borderWidths(style, palette);
  let il = 0,
    it = 0,
    ir = 0,
    ib = 0;
  if (kind === "padding-box" || kind === "content-box") {
    it = bw.top;
    ir = bw.right;
    ib = bw.bottom;
    il = bw.left;
  }
  if (kind === "content-box") {
    const pad = parsePaddingShorthand(style.padding);
    it += pad.top;
    ir += pad.right;
    ib += pad.bottom;
    il += pad.left;
  }
  return { x: node.x + il, y: node.y + it, w: node.w - il - ir, h: node.h - it - ib };
}

// Compute the per-corner radii for a named-box (border/padding/content)
// when the box has border-radius. Border-radius is resolved against the
// OUTER border-box dimensions (node.w, node.h) per CSS-backgrounds-3
// §5.5, then each corner is shrunk by the max of the two insets that
// touch that corner — the standard "border-radius shrinks inward as
// you move from border-box → padding-box → content-box" approximation
// already used by paintBackground.
function namedBoxRadii(node, style, kind, palette) {
  const baseRadii = resolveRadii(parseBorderRadius(style, palette), node.w, node.h);
  if (!baseRadii) return null;
  const bw = borderWidths(style, palette);
  let il = 0,
    it = 0,
    ir = 0,
    ib = 0;
  if (kind === "padding-box" || kind === "content-box") {
    it = bw.top;
    ir = bw.right;
    ib = bw.bottom;
    il = bw.left;
  }
  if (kind === "content-box") {
    const pad = parsePaddingShorthand(style.padding);
    it += pad.top;
    ir += pad.right;
    ib += pad.bottom;
    il += pad.left;
  }
  if (il === 0 && it === 0 && ir === 0 && ib === 0) return baseRadii;
  const radii = {
    x: [
      Math.max(0, baseRadii.x[0] - Math.max(il, it)),
      Math.max(0, baseRadii.x[1] - Math.max(ir, it)),
      Math.max(0, baseRadii.x[2] - Math.max(ir, ib)),
      Math.max(0, baseRadii.x[3] - Math.max(il, ib)),
    ],
    y: [
      Math.max(0, baseRadii.y[0] - Math.max(il, it)),
      Math.max(0, baseRadii.y[1] - Math.max(ir, it)),
      Math.max(0, baseRadii.y[2] - Math.max(ir, ib)),
      Math.max(0, baseRadii.y[3] - Math.max(il, ib)),
    ],
  };
  const w = node.w - il - ir;
  const h = node.h - it - ib;
  return clampRadiiToBox(radii, w, h);
}

// Clip the canvas to a named box, honoring border-radius if present.
// All four background-image / -gradient paints share this — without it
// a rounded box paints its image past the corner curve, bleeding
// through the rounded edge.
function clipToNamedBox(ck, skCanvas, clipRect, radii) {
  if (radii) {
    skCanvas.clipRRect(
      makeRRect(
        ck,
        clipRect.x,
        clipRect.y,
        clipRect.x + clipRect.w,
        clipRect.y + clipRect.h,
        radii,
      ),
      ck.ClipOp.Intersect,
      true,
    );
  } else {
    skCanvas.clipRect(
      ck.LTRBRect(clipRect.x, clipRect.y, clipRect.x + clipRect.w, clipRect.y + clipRect.h),
      ck.ClipOp.Intersect,
      true,
    );
  }
}

function resolveLen(dim, basis) {
  if (!dim) return 0;
  if (dim.kind === "px") return dim.value;
  if (dim.kind === "pct") return (dim.value / 100) * basis;
  return 0;
}

// Compute the rendered image dimensions per background-size.
function computeImageSize(sizeSpec, img, originW, originH) {
  const iw = img.width();
  const ih = img.height();
  if (!sizeSpec || sizeSpec.kind === "auto") return { w: iw, h: ih };
  if (sizeSpec.kind === "cover") {
    const s = Math.max(originW / iw, originH / ih);
    return { w: iw * s, h: ih * s };
  }
  if (sizeSpec.kind === "contain") {
    const s = Math.min(originW / iw, originH / ih);
    return { w: iw * s, h: ih * s };
  }
  // Per-axis. Auto-fill missing axis preserving aspect ratio.
  const { w: ws, h: hs } = sizeSpec;
  let w = ws.kind === "auto" ? null : resolveLen(ws, originW);
  let h = hs.kind === "auto" ? null : resolveLen(hs, originH);
  if (w == null && h == null) return { w: iw, h: ih };
  if (w == null) w = (h / ih) * iw;
  if (h == null) h = (w / iw) * ih;
  return { w, h };
}

// CSS background-position: lengths are pixel offsets; percentages
// resolve against (originSize - imageSize). "50%" → centered.
function computePosOffset(pos, originSize, imageSize) {
  if (pos.kind === "px") return pos.value;
  if (pos.kind === "pct") return (pos.value / 100) * (originSize - imageSize);
  if (pos.kind === "side") {
    // `side+offset`: position is measured from the named edge (left/top
    // → start, right/bottom → end). Offset units (px or %) follow the
    // same resolution as a plain background-position value.
    const offsetPx =
      pos.offset.kind === "px"
        ? pos.offset.value
        : (pos.offset.value / 100) * (originSize - imageSize);
    return pos.base === "end" ? originSize - imageSize - offsetPx : offsetPx;
  }
  return 0;
}

// Resolve the first layer of the typed lightningcss background-image
// (Image[]) — paint reads single-layer for now.
function getBackgroundImageLayer(value, palette) {
  const v = normalizeProp(value, "background-image", palette);
  if (!v || !v[0]) return null;
  return v[0]; // typed Image: { type: "none"|"url"|"gradient"|"image-set", value? }
}

// First-layer typed BackgroundPosition → our internal { x, y } with
// {kind, value} per axis. Position keywords lift to %ages
// (left/top = 0, center = 50, right/bottom = 100). 0% defaults match
// CSS-backgrounds-3 §3.6.
function getBackgroundPosition(value, palette) {
  const dflt = { x: { kind: "pct", value: 0 }, y: { kind: "pct", value: 0 } };
  const v = normalizeProp(value, "background-position", palette);
  if (!v || !v[0]) return dflt;
  return { x: typedPosSideToKind(v[0].x, "x"), y: typedPosSideToKind(v[0].y, "y") };
}

function typedPosSideToKind(side, axis) {
  if (!side) return { kind: "pct", value: 0 };
  if (side.type === "center") return { kind: "pct", value: 50 };
  if (side.type === "length") return dimPctToValue(side.value) || { kind: "pct", value: 0 };
  if (side.type === "side") {
    const endNames = axis === "x" ? { right: true } : { bottom: true };
    const startNames = axis === "x" ? { left: true } : { top: true };
    if (side.offset) {
      const off = dimPctToValue(side.offset);
      if (off) {
        return {
          kind: "side",
          base: endNames[side.side] ? "end" : "start",
          offset: off,
        };
      }
    }
    if (endNames[side.side]) return { kind: "pct", value: 100 };
    if (startNames[side.side]) return { kind: "pct", value: 0 };
    return { kind: "pct", value: 50 };
  }
  return { kind: "pct", value: 0 };
}

function getBackgroundSize(value, palette) {
  const v = normalizeProp(value, "background-size", palette);
  if (!v || !v[0]) return { w: { kind: "auto" }, h: { kind: "auto" } };
  const s = v[0];
  if (s.type === "cover") return { kind: "cover" };
  if (s.type === "contain") return { kind: "contain" };
  return {
    w: typedSizeAxisToKind(s.width),
    h: typedSizeAxisToKind(s.height),
  };
}

function typedSizeAxisToKind(side) {
  if (!side || side.type === "auto") return { kind: "auto" };
  if (side.type === "length-percentage") return dimPctToValue(side.value) || { kind: "auto" };
  return { kind: "auto" };
}

function getBackgroundRepeat(value, palette) {
  const v = normalizeProp(value, "background-repeat", palette);
  if (!v || !v[0]) return { x: "repeat", y: "repeat" };
  return { x: v[0].x, y: v[0].y };
}

// CSS `background-image`. Honors background-image / -position / -size /
// -repeat / -origin / -clip longhands. Single-layer only — multi-layer
// (comma-separated) is a follow-up. Supports url() images and
// linear-gradient(...) (radial / conic come from the same typed Image
// shape and would dispatch here too).
// Tile a gradient (or other "paint into a rect" layer) across the
// background-origin box per CSS background-size + background-repeat.
// For each computed tile rect, `paintOne(rect)` is invoked — the
// callback owns clipping to bg-clip and drawing the gradient sized to
// that tile. Default case (size: auto auto; repeat: repeat) gives a
// single tile = the full origin box, which is what the old non-tiled
// gradient code did, so this is backward-compatible for unsized
// gradients (the default fallback when no explicit bg-size is set).
function paintTiledLayer(ck, skCanvas, node, style, ctx, paintOne) {
  const origin = namedBox(
    node,
    style,
    firstKeyword(style.backgroundOrigin, "padding-box"),
    ctx.palette,
  );
  if (origin.w <= 0 || origin.h <= 0) return;
  const sizeSpec = getBackgroundSize(style.backgroundSize, ctx.palette);
  const sized = sizedFromSpec(sizeSpec, origin);
  const posSpec = getBackgroundPosition(style.backgroundPosition, ctx.palette);
  const repeat = getBackgroundRepeat(style.backgroundRepeat, ctx.palette);
  // Round adjustment per CSS-backgrounds-3 §3.4 — same logic as
  // paintBackgroundImage's round handling.
  if (repeat.x === "round") {
    const n = Math.max(1, Math.round(origin.w / sized.w));
    sized.w = origin.w / n;
  }
  if (repeat.y === "round") {
    const n = Math.max(1, Math.round(origin.h / sized.h));
    sized.h = origin.h / n;
  }
  const finalX = origin.x + computePosOffset(posSpec.x, origin.w, sized.w);
  const finalY = origin.y + computePosOffset(posSpec.y, origin.h, sized.h);
  const xs = computeAxisPositions(repeat.x, origin.x, origin.w, sized.w, finalX);
  const ys = computeAxisPositions(repeat.y, origin.y, origin.h, sized.h, finalY);
  for (const ty of ys) {
    for (const tx of xs) {
      paintOne({ x: tx, y: ty, w: sized.w, h: sized.h });
    }
  }
}

// Resolve background-size into px dims for a gradient layer. Gradients
// have no intrinsic ratio, so `cover`/`contain` fall back to the
// origin's full extent. `auto/auto` (the default) yields the full
// origin too, which matches the historical "gradient covers the box"
// behavior — single-tile callers see no change.
function sizedFromSpec(spec, origin) {
  if (!spec) return { w: origin.w, h: origin.h };
  if (spec.kind === "cover" || spec.kind === "contain") {
    return { w: origin.w, h: origin.h };
  }
  function dim(s, basis) {
    if (!s) return basis;
    if (s.kind === "auto") return basis;
    if (s.kind === "px") return s.value;
    if (s.kind === "pct") return (s.value / 100) * basis;
    return basis;
  }
  const wAuto = !spec.w || spec.w.kind === "auto";
  const hAuto = !spec.h || spec.h.kind === "auto";
  let w = dim(spec.w, origin.w);
  let h = dim(spec.h, origin.h);
  // Gradients have no intrinsic ratio: a single explicit axis with the
  // other `auto` makes the auto axis match the explicit one (a square).
  if (wAuto && !hAuto) w = h;
  if (hAuto && !wAuto) h = w;
  if (w <= 0) w = origin.w;
  if (h <= 0) h = origin.h;
  return { w, h };
}

function paintBackgroundImage(ck, skCanvas, node, style, ctx) {
  const layer = getBackgroundImageLayer(style.backgroundImage, ctx.palette);
  if (!layer || layer.type === "none") return;

  // Gradient — Skia handles the shader; no async load needed.
  if (layer.type === "gradient") {
    const g = layer.value;
    // Repeating variants carry a distinct type name; the shape is
    // identical to the non-repeating one, just with TileMode.Repeat.
    const repeating = g?.type?.startsWith("repeating-") || false;
    function paintOne(rect) {
      if (g?.type === "linear" || g?.type === "repeating-linear") {
        paintLinearGradient(ck, skCanvas, node, style, ctx, g, repeating, rect);
      } else if (g?.type === "radial" || g?.type === "repeating-radial") {
        paintRadialGradient(ck, skCanvas, node, style, ctx, g, repeating, rect);
      } else if (g?.type === "conic" || g?.type === "repeating-conic") {
        paintConicGradient(ck, skCanvas, node, style, ctx, g, repeating, rect);
      }
    }
    paintTiledLayer(ck, skCanvas, node, style, ctx, paintOne);
    return;
  }

  if (layer.type !== "url") return; // radial/conic/image-set — not yet wired
  const rawUrl = layer.value?.url;
  if (!rawUrl || !ctx.baseUrl) return;

  let absUrl;
  try {
    absUrl = new URL(rawUrl, ctx.baseUrl).href;
  } catch {
    return;
  }

  const img = getImage(absUrl);
  if (!img) {
    loadImage(absUrl)
      .then(() => schedulePaint())
      .catch((e) => console.warn("[pc-ui-canvas] image load failed:", absUrl, e.message));
    return;
  }

  const iw = img.width();
  const ih = img.height();
  if (iw <= 0 || ih <= 0) return;

  // background-origin: area for image POSITION (default padding-box).
  // background-clip: area for image VISIBILITY (default border-box).
  const origin = namedBox(
    node,
    style,
    firstKeyword(style.backgroundOrigin, "padding-box"),
    ctx.palette,
  );
  if (origin.w <= 0 || origin.h <= 0) return;
  const clip = namedBox(node, style, firstKeyword(style.backgroundClip, "border-box"), ctx.palette);
  if (clip.w <= 0 || clip.h <= 0) return;

  const sizeSpec = getBackgroundSize(style.backgroundSize, ctx.palette);
  const sized = computeImageSize(sizeSpec, img, origin.w, origin.h);

  const posSpec = getBackgroundPosition(style.backgroundPosition, ctx.palette);
  const repeat = getBackgroundRepeat(style.backgroundRepeat, ctx.palette);

  // CSS background-repeat: round — adjust the image's drawn size on
  // each round axis so an integer number of tiles fits the origin area
  // exactly. n = round(originSize/imageSize), then adjustedSize =
  // originSize/n.  (Per CSS-backgrounds-3 §3.4 step 3.) Per spec, an
  // `auto` axis whose neighbor was round-adjusted inherits the new
  // size via the intrinsic ratio.
  const sizeKindW = sizeSpec?.w?.kind;
  const sizeKindH = sizeSpec?.h?.kind;
  if (repeat.x === "round") {
    const n = Math.max(1, Math.round(origin.w / sized.w));
    sized.w = origin.w / n;
    if (sizeKindH === "auto" && iw > 0) sized.h = (sized.w / iw) * ih;
  }
  if (repeat.y === "round") {
    const n = Math.max(1, Math.round(origin.h / sized.h));
    sized.h = origin.h / n;
    if (sizeKindW === "auto" && ih > 0) sized.w = (sized.h / ih) * iw;
  }
  // Re-evaluate the position offset against the possibly-adjusted size.
  const finalX = origin.x + computePosOffset(posSpec.x, origin.w, sized.w);
  const finalY = origin.y + computePosOffset(posSpec.y, origin.h, sized.h);

  skCanvas.save();
  clipToNamedBox(
    ck,
    skCanvas,
    clip,
    namedBoxRadii(node, style, firstKeyword(style.backgroundClip, "border-box"), ctx.palette),
  );

  if (repeat.x === "no-repeat" && repeat.y === "no-repeat") {
    skCanvas.drawImageRect(
      img,
      ck.LTRBRect(0, 0, iw, ih),
      ck.LTRBRect(finalX, finalY, finalX + sized.w, finalY + sized.h),
      null,
    );
  } else if (repeat.x === "space" || repeat.y === "space") {
    // CSS background-repeat: space — natural tiles, pinned to the
    // edges of the origin area, with leftover space distributed
    // evenly between adjacent tiles. Per CSS-backgrounds-3 §3.4
    // step 2. Skia has no native TileMode for this, so emit one
    // drawImageRect per tile; the per-axis helper handles whatever
    // mode the OTHER axis is (repeat / round / no-repeat).
    const tilesX = computeAxisPositions(repeat.x, origin.x, origin.w, sized.w, finalX);
    const tilesY = computeAxisPositions(repeat.y, origin.y, origin.h, sized.h, finalY);
    const srcRect = ck.LTRBRect(0, 0, iw, ih);
    for (const ty of tilesY) {
      for (const tx of tilesX) {
        skCanvas.drawImageRect(img, srcRect, ck.LTRBRect(tx, ty, tx + sized.w, ty + sized.h), null);
      }
    }
  } else {
    // Repeat / round / no-repeat in axes that aren't space-handled.
    // ImageShader handles tile vs decal cleanly via TileMode.
    const tileMode = (mode) => (mode === "no-repeat" ? ck.TileMode.Decal : ck.TileMode.Repeat);
    // localMatrix maps shader (image) space → canvas space:
    //   scale image to `sized`, then translate to (finalX, finalY).
    const localMatrix = Float32Array.of(sized.w / iw, 0, finalX, 0, sized.h / ih, finalY, 0, 0, 1);
    const shader = img.makeShaderOptions(
      tileMode(repeat.x),
      tileMode(repeat.y),
      ck.FilterMode.Linear,
      ck.MipmapMode.None,
      localMatrix,
    );
    const paint = new ck.Paint();
    paint.setShader(shader);
    skCanvas.drawRect(ck.LTRBRect(clip.x, clip.y, clip.x + clip.w, clip.y + clip.h), paint);
    paint.delete();
    shader.delete();
  }

  skCanvas.restore();
}

// Paint a CSS linear-gradient via Skia.Shader.MakeLinearGradient.
//
// `lcg` is a lightningcss-typed linear Gradient:
//   { type: "linear", direction, items: [...], vendorPrefix }
// We compute CSS-spec gradient-line geometry then hand Skia the colors
// + positions arrays.
//
// Gradient line geometry (per CSS-images-3 §3.1): the line passes
// through the box center at the given angle. Its length L is the sum
// of the box's projections on the line, |w·sin θ| + |h·cos θ|, so it
// touches the two corner lines perpendicular to it. Start at -L/2
// from center; end at +L/2. CSS 0° = "to top" (upward).
function paintLinearGradient(ck, skCanvas, node, style, ctx, lcg, repeating, tileRect) {
  // tileRect (optional) overrides the default origin computation —
  // used when paintTiledLayer is tiling a sized gradient. Without it,
  // the gradient spans the background-origin box.
  const origin =
    tileRect ||
    namedBox(node, style, firstKeyword(style.backgroundOrigin, "padding-box"), ctx.palette);
  if (origin.w <= 0 || origin.h <= 0) return;
  const clip = namedBox(node, style, firstKeyword(style.backgroundClip, "border-box"), ctx.palette);
  if (clip.w <= 0 || clip.h <= 0) return;

  const angleDeg = linearDirectionToDeg(lcg.direction);
  const rad = (angleDeg * Math.PI) / 180;
  const sinT = Math.sin(rad);
  const cosT = Math.cos(rad);
  const cx = origin.x + origin.w / 2;
  const cy = origin.y + origin.h / 2;
  const L = Math.abs(origin.w * sinT) + Math.abs(origin.h * cosT);
  const dx = sinT;
  const dy = -cosT; // CSS y-up vs screen y-down

  // For repeating gradients, the gradient line spans first stop's px
  // position → last stop's px position; Skia's Repeat tile mode then
  // tiles that segment along the line. For non-repeating, the line
  // spans the full box extent (line pos 0 → L) with stops normalized.
  // Working coord: "line pos" — 0 at the box edge where the gradient
  // STARTS, L at the box edge where it ENDS; screen = center + (linePos - L/2) * dir.
  const firstLinePos = repeating ? stopPxOrDefault(lcg.items[0]?.position, L, 0) : 0;
  const lastLinePos = repeating
    ? stopPxOrDefault(lcg.items[lcg.items.length - 1]?.position, L, L)
    : L;
  const span = lastLinePos - firstLinePos;
  const startX = cx + (firstLinePos - L / 2) * dx;
  const startY = cy + (firstLinePos - L / 2) * dy;
  const endX = cx + (lastLinePos - L / 2) * dx;
  const endY = cy + (lastLinePos - L / 2) * dy;

  // For non-repeating: stops normalize to [0,1] of L → first/last anchor
  // at the line ends, just as before. For repeating: stops normalize to
  // [0,1] of the span (last - first), with first → 0 and last → 1 by
  // construction of the line endpoints above.
  const stops = repeating
    ? resolveRepeatingStops(lcg.items, firstLinePos, span)
    : resolveGradientStops(lcg.items, L);
  const palette = ctx.palette;
  const colors = [];
  const positions = [];
  for (const s of stops) {
    const colorStr = cssColorToString(s.color);
    const c = resolveColor(colorStr, palette, [0, 0, 0, 1]);
    colors.push(ck.Color4f(c[0], c[1], c[2], c[3]));
    positions.push(s.position);
  }

  const tileMode = repeating ? ck.TileMode.Repeat : ck.TileMode.Clamp;
  const shader = ck.Shader.MakeLinearGradient(
    [startX, startY],
    [endX, endY],
    colors,
    positions,
    tileMode,
  );
  const paint = new ck.Paint();
  paint.setShader(shader);
  skCanvas.save();
  clipToNamedBox(
    ck,
    skCanvas,
    clip,
    namedBoxRadii(node, style, firstKeyword(style.backgroundClip, "border-box"), ctx.palette),
  );
  // When tiled, clip further to the tile rect so the gradient draws
  // only inside its tile and TileMode.Clamp doesn't bleed past.
  if (tileRect) {
    skCanvas.clipRect(
      ck.LTRBRect(tileRect.x, tileRect.y, tileRect.x + tileRect.w, tileRect.y + tileRect.h),
      ck.ClipOp.Intersect,
      true,
    );
  }
  skCanvas.drawRect(ck.LTRBRect(clip.x, clip.y, clip.x + clip.w, clip.y + clip.h), paint);
  skCanvas.restore();
  paint.delete();
  shader.delete();
}

// Paint a CSS radial-gradient. Lightningcss-typed `lcg`:
//   { type: "radial", shape: { type: "circle"|"ellipse", value },
//     position: { x, y }, items }
//
// Skia's MakeRadialGradient draws a CIRCULAR gradient. For ellipses we
// pre-scale via a localMatrix that maps the unit circle to the ellipse's
// (rx, ry) — Skia's gradient then renders as the right ellipse.
function paintRadialGradient(ck, skCanvas, node, style, ctx, lcg, repeating, tileRect) {
  const origin =
    tileRect ||
    namedBox(node, style, firstKeyword(style.backgroundOrigin, "padding-box"), ctx.palette);
  if (origin.w <= 0 || origin.h <= 0) return;
  const clip = namedBox(node, style, firstKeyword(style.backgroundClip, "border-box"), ctx.palette);
  if (clip.w <= 0 || clip.h <= 0) return;

  const { cx, cy } = resolveTypedPosition(lcg.position, origin);
  const { rx, ry } = resolveRadialExtent(lcg.shape, cx, cy, origin);
  if (rx <= 0 || ry <= 0) return;

  // For repeating-radial, the gradient extent for Skia is the LAST
  // stop's px position (relative to the shape's extent), not the shape
  // extent itself. The shape extent still defines the ellipse aspect
  // ratio (rx:ry) — we just shrink to the period and let TileMode.Repeat
  // ring outward from the center.
  const rShape = Math.min(rx, ry);
  let r = rShape;
  let stops;
  if (repeating) {
    const lastPx = stopPxOrDefault(lcg.items[lcg.items.length - 1]?.position, rShape, rShape);
    r = lastPx > 0 ? lastPx : rShape;
    // Repeating stops normalize within [first_px, last_px]. For the
    // common "blue, green 20px" pattern the first stop defaults to 0,
    // span = r, and stops collapse to [0, 1].
    const firstPx = stopPxOrDefault(lcg.items[0]?.position, rShape, 0);
    stops = resolveRepeatingStops(lcg.items, firstPx, r - firstPx);
  } else {
    stops = resolveGradientStops(lcg.items, rShape);
  }
  // Scale the Skia circle (radius r) to the ellipse aspect ratio of
  // (rx, ry). For repeating, the localMatrix still uses the shape's
  // rx/ry ratio so the rings stay properly elliptical — they just tile
  // every r-radius step instead of stopping at rShape.
  const sx = rx / rShape;
  const sy = ry / rShape;

  const palette = ctx.palette;
  const colors = [];
  const positions = [];
  for (const s of stops) {
    const c = resolveColor(cssColorToString(s.color), palette, [0, 0, 0, 1]);
    colors.push(ck.Color4f(c[0], c[1], c[2], c[3]));
    positions.push(s.position);
  }

  // Skia local-matrix is 3×3 column-major in Float32Array; CanvasKit
  // accepts a row-major 9-float array per its TS types.
  // [sx, 0, cx*(1-sx),  0, sy, cy*(1-sy),  0, 0, 1] scales around (cx, cy).
  const localMatrix = Float32Array.of(sx, 0, cx * (1 - sx), 0, sy, cy * (1 - sy), 0, 0, 1);
  const shader = ck.Shader.MakeRadialGradient(
    [cx, cy],
    r,
    colors,
    positions,
    repeating ? ck.TileMode.Repeat : ck.TileMode.Clamp,
    localMatrix,
  );
  const paint = new ck.Paint();
  paint.setShader(shader);
  skCanvas.save();
  clipToNamedBox(
    ck,
    skCanvas,
    clip,
    namedBoxRadii(node, style, firstKeyword(style.backgroundClip, "border-box"), ctx.palette),
  );
  if (tileRect) {
    skCanvas.clipRect(
      ck.LTRBRect(tileRect.x, tileRect.y, tileRect.x + tileRect.w, tileRect.y + tileRect.h),
      ck.ClipOp.Intersect,
      true,
    );
  }
  skCanvas.drawRect(ck.LTRBRect(clip.x, clip.y, clip.x + clip.w, clip.y + clip.h), paint);
  skCanvas.restore();
  paint.delete();
  shader.delete();
}

// Paint a CSS conic-gradient. Lightningcss-typed `lcg`:
//   { type: "conic", angle: { type: "deg"|..., value },
//     position: { x, y }, items }
//
// Skia's MakeSweepGradient sweeps clockwise starting at 3 o'clock
// (Skia 0° = +x axis). CSS's `from <angle>` measures from 12 o'clock
// (CSS 0° = up). We offset by -90° to translate.
function paintConicGradient(ck, skCanvas, node, style, ctx, lcg, repeating, tileRect) {
  const origin =
    tileRect ||
    namedBox(node, style, firstKeyword(style.backgroundOrigin, "padding-box"), ctx.palette);
  if (origin.w <= 0 || origin.h <= 0) return;
  const clip = namedBox(node, style, firstKeyword(style.backgroundClip, "border-box"), ctx.palette);
  if (clip.w <= 0 || clip.h <= 0) return;

  const { cx, cy } = resolveTypedPosition(lcg.position, origin);
  const fromDeg = lcg.angle ? angleToDeg(lcg.angle) : 0;
  // CSS conic positions are angles. resolveConicStops converts each
  // stop's angle (deg/rad/turn/grad) or percentage to a fraction of
  // the full circle (0..1). For repeating, the sweep spans the first
  // and last stop's fractions; non-repeating uses [0, 1] (full turn).
  const items = lcg.items || [];
  const firstFrac = repeating ? conicStopFrac(items[0]?.position, 0) : 0;
  const lastFrac = repeating ? conicStopFrac(items[items.length - 1]?.position, 1) : 1;
  const stops = repeating
    ? resolveConicRepeatingStops(items, firstFrac, lastFrac - firstFrac)
    : resolveConicStopsClamped(items);
  const palette = ctx.palette;
  const colors = [];
  const positions = [];
  for (const s of stops) {
    const c = resolveColor(cssColorToString(s.color), palette, [0, 0, 0, 1]);
    colors.push(ck.Color4f(c[0], c[1], c[2], c[3]));
    positions.push(s.position);
  }
  // Pre-rotate the shader by (fromDeg - 90) so CSS 0° (up) lands on
  // Skia's effective 0° (right after subtract). A localMatrix rotation
  // around (cx, cy) does it.
  const phiRad = ((fromDeg - 90) * Math.PI) / 180;
  const cosP = Math.cos(phiRad);
  const sinP = Math.sin(phiRad);
  const localMatrix = Float32Array.of(
    cosP,
    -sinP,
    cx - cx * cosP + cy * sinP,
    sinP,
    cosP,
    cy - cx * sinP - cy * cosP,
    0,
    0,
    1,
  );
  // For repeating-conic, MakeSweepGradient's startAngle/endAngle define
  // the sweep range that the positions [0,1] map across. We set them
  // to (firstFrac * 360, lastFrac * 360) so Skia tiles the [first,
  // last] arc around the remaining circle.
  const tileMode = repeating ? ck.TileMode.Repeat : ck.TileMode.Clamp;
  const startAngle = repeating ? firstFrac * 360 : 0;
  const endAngle = repeating ? lastFrac * 360 : 360;
  const shader = ck.Shader.MakeSweepGradient(
    cx,
    cy,
    colors,
    positions,
    tileMode,
    localMatrix,
    0,
    startAngle,
    endAngle,
  );
  const paint = new ck.Paint();
  paint.setShader(shader);
  skCanvas.save();
  clipToNamedBox(
    ck,
    skCanvas,
    clip,
    namedBoxRadii(node, style, firstKeyword(style.backgroundClip, "border-box"), ctx.palette),
  );
  if (tileRect) {
    skCanvas.clipRect(
      ck.LTRBRect(tileRect.x, tileRect.y, tileRect.x + tileRect.w, tileRect.y + tileRect.h),
      ck.ClipOp.Intersect,
      true,
    );
  }
  skCanvas.drawRect(ck.LTRBRect(clip.x, clip.y, clip.x + clip.w, clip.y + clip.h), paint);
  skCanvas.restore();
  paint.delete();
  shader.delete();
}

// Resolve a lightningcss-typed CSS position ({ x, y }) into absolute
// canvas coords inside an origin rect. Reuses the same logic background-
// position uses: keywords → 0%/50%/100%, length-percentage with %
// resolving against origin.size, side+offset for the "right 20px" form.
function resolveTypedPosition(pos, origin) {
  const xVal = typedPosSideToKind(pos?.x, "x");
  const yVal = typedPosSideToKind(pos?.y, "y");
  // For a gradient CENTER, % resolves against origin.size (not
  // origin.size - imageSize like for url() bg-image).
  const xPx = xVal.kind === "px" ? xVal.value : (xVal.value / 100) * origin.w;
  const yPx = yVal.kind === "px" ? yVal.value : (yVal.value / 100) * origin.h;
  return { cx: origin.x + xPx, cy: origin.y + yPx };
}

// Resolve a radial-gradient's shape (`circle`/`ellipse` + sizing) to
// (rx, ry) in px. Per CSS-images-3 §3.5.
function resolveRadialExtent(shape, cx, cy, origin) {
  if (!shape) return { rx: origin.w / 2, ry: origin.h / 2 };
  const isCircle = shape.type === "circle";
  // distances from the center to the box edges
  const dl = cx - origin.x;
  const dr = origin.x + origin.w - cx;
  const dt = cy - origin.y;
  const db = origin.y + origin.h - cy;
  const hMin = Math.min(dl, dr);
  const hMax = Math.max(dl, dr);
  const vMin = Math.min(dt, db);
  const vMax = Math.max(dt, db);

  const sv = shape.value;
  if (sv?.type === "extent") {
    switch (sv.value) {
      case "closest-side":
        return isCircle
          ? { rx: Math.min(hMin, vMin), ry: Math.min(hMin, vMin) }
          : { rx: hMin, ry: vMin };
      case "farthest-side":
        return isCircle
          ? { rx: Math.max(hMax, vMax), ry: Math.max(hMax, vMax) }
          : { rx: hMax, ry: vMax };
      case "closest-corner":
        return cornerExtent(hMin, vMin, isCircle);
      case "farthest-corner":
      default:
        return cornerExtent(hMax, vMax, isCircle);
    }
  }
  if (sv?.type === "radius") {
    // Circle with explicit radius (length).
    const px = lengthValueToPx(sv.value);
    return { rx: px, ry: px };
  }
  if (sv?.type === "size") {
    // Ellipse with explicit (width, height).
    const wPx = lengthValueToPx(sv.value?.width) || origin.w / 2;
    const hPx = lengthValueToPx(sv.value?.height) || origin.h / 2;
    return { rx: wPx, ry: hPx };
  }
  return { rx: origin.w / 2, ry: origin.h / 2 };
}

function cornerExtent(hr, vr, isCircle) {
  if (isCircle) {
    const r = Math.sqrt(hr * hr + vr * vr);
    return { rx: r, ry: r };
  }
  // Ellipse-through-corner: rx/ry maintain hr/vr ratio with the curve
  // passing through (hr, vr). Per spec, this means scale by sqrt(2)
  // relative to the (hr, vr) bounding box.
  const s = Math.SQRT2;
  return { rx: hr * s, ry: vr * s };
}

function angleToDeg(a) {
  if (!a) return 0;
  switch (a.type) {
    case "deg":
      return a.value;
    case "rad":
      return (a.value * 180) / Math.PI;
    case "turn":
      return a.value * 360;
    case "grad":
      return a.value * 0.9;
  }
  return 0;
}

// lightningcss LinearGradientDirection → CSS degrees (0 = "to top",
// clockwise). Matches the convention paintLinearGradient assumes.
function linearDirectionToDeg(dir) {
  if (!dir) return 180; // CSS default for linear-gradient = "to bottom"
  if (dir.type === "angle") {
    const a = dir.value;
    switch (a.type) {
      case "deg":
        return a.value;
      case "rad":
        return (a.value * 180) / Math.PI;
      case "turn":
        return a.value * 360;
      case "grad":
        return a.value * 0.9;
    }
  }
  if (dir.type === "horizontal") return dir.value === "right" ? 90 : 270;
  if (dir.type === "vertical") return dir.value === "top" ? 0 : 180;
  if (dir.type === "corner") {
    const h = dir.horizontal;
    const v = dir.vertical;
    if (v === "top" && h === "right") return 45;
    if (v === "bottom" && h === "right") return 135;
    if (v === "bottom" && h === "left") return 225;
    if (v === "top" && h === "left") return 315;
  }
  return 180;
}

// Resolve a conic stop's position (angle in deg/rad/turn/grad, or a
// percentage of the full circle) to a fraction of one revolution
// (0..1). Falls back to `defaultFrac` for null positions or unknown
// units. Angles are normalized by dividing by 360 deg / 2π rad / 1 turn
// / 400 grad as appropriate.
function conicStopFrac(position, defaultFrac) {
  if (!position) return defaultFrac;
  if (position.type === "percentage") return position.value;
  if (position.type === "dimension") {
    const a = position.value;
    if (!a) return defaultFrac;
    switch (a.type) {
      case "deg":
        return a.value / 360;
      case "rad":
        return a.value / (2 * Math.PI);
      case "turn":
        return a.value;
      case "grad":
        return a.value / 400;
    }
  }
  return defaultFrac;
}

// Non-repeating conic: stops resolve to [0, 1] of the full circle.
// First defaults to 0, last to 1, middle stops auto-distributed.
function resolveConicStopsClamped(items) {
  const stops = (items || [])
    .filter((it) => it.type === "color-stop")
    .map((it) => ({ color: it.color, position: conicStopFrac(it.position, null) }));
  return distributeStops(stops, 0, 1);
}

// Repeating conic: like resolveRepeatingStops but works in fraction-
// of-circle units (0..1) instead of pixels.
function resolveConicRepeatingStops(items, firstFrac, spanFrac) {
  if (spanFrac <= 0) return resolveConicStopsClamped(items);
  const stops = (items || [])
    .filter((it) => it.type === "color-stop")
    .map((it) => ({ color: it.color, position: conicStopFrac(it.position, null) }));
  const distributed = distributeStops(stops, firstFrac, firstFrac + spanFrac);
  return distributed.map((s) => ({
    color: s.color,
    position: (s.position - firstFrac) / spanFrac,
  }));
}

// Shared anchor/clamp/auto-distribute logic for stop arrays.
// Mutates `stops` in place AND returns it. Stops with `position == null`
// get filled in: first defaults to `firstAnchor`, last to `lastAnchor`,
// middles linearly interpolated between known neighbors.
function distributeStops(stops, firstAnchor, lastAnchor) {
  if (stops.length === 0) return stops;
  if (stops[0].position == null) stops[0].position = firstAnchor;
  if (stops[stops.length - 1].position == null) {
    stops[stops.length - 1].position = lastAnchor;
  }
  let prev = firstAnchor;
  for (const s of stops) {
    if (s.position != null) {
      if (s.position < prev) s.position = prev;
      prev = s.position;
    }
  }
  let i = 0;
  while (i < stops.length) {
    if (stops[i].position != null) {
      i++;
      continue;
    }
    let j = i;
    while (j < stops.length && stops[j].position == null) j++;
    const left = stops[i - 1].position;
    const right = stops[j].position;
    const denom = j - (i - 1);
    for (let k = i; k < j; k++) {
      stops[k].position = left + ((k - (i - 1)) / denom) * (right - left);
    }
    i = j;
  }
  return stops;
}

// Resolve a single stop's position to an absolute px on the gradient
// line. `defaultPx` is returned when position is null (first stop
// defaults to 0, last to L). Percentage stops resolve against `L`.
function stopPxOrDefault(position, L, defaultPx) {
  if (!position) return defaultPx;
  if (position.type === "percentage") return position.value * L;
  if (position.type === "dimension" && position.value?.unit === "px") {
    return position.value.value;
  }
  return defaultPx;
}

// Like resolveGradientStops, but for repeating-* gradients. The caller
// has already picked the gradient-line endpoints to span [firstPx,
// firstPx + span]; this returns stops normalized to [0, 1] WITHIN that
// span. Skia's TileMode.Repeat then tiles the segment outward.
//   first stop defaults to firstPx (→ position 0)
//   last  stop defaults to firstPx + span (→ position 1)
//   middle stops are auto-distributed if unset
function resolveRepeatingStops(items, firstPx, span) {
  if (span <= 0) return resolveGradientStops(items, 1);
  const totalPx = firstPx + span;
  const stops = (items || [])
    .filter((it) => it.type === "color-stop")
    .map((it) => {
      let px = null;
      const p = it.position;
      if (p) {
        if (p.type === "percentage") px = p.value * totalPx;
        else if (p.type === "dimension" && p.value?.unit === "px") {
          px = p.value.value;
        }
      }
      return { color: it.color, px };
    });
  if (stops.length === 0) return stops;
  if (stops[0].px == null) stops[0].px = firstPx;
  if (stops[stops.length - 1].px == null) stops[stops.length - 1].px = totalPx;
  let prev = firstPx;
  for (const s of stops) {
    if (s.px != null) {
      if (s.px < prev) s.px = prev;
      prev = s.px;
    }
  }
  let i = 0;
  while (i < stops.length) {
    if (stops[i].px != null) {
      i++;
      continue;
    }
    let j = i;
    while (j < stops.length && stops[j].px == null) j++;
    const left = stops[i - 1].px;
    const right = stops[j].px;
    const denom = j - (i - 1);
    for (let k = i; k < j; k++) {
      stops[k].px = left + ((k - (i - 1)) / denom) * (right - left);
    }
    i = j;
  }
  return stops.map((s) => ({
    color: s.color,
    position: (s.px - firstPx) / span,
  }));
}

// Resolve CSS gradient stop positions to a non-decreasing 0..1 array.
// Input is the lightningcss GradientItem[] array (color-stop variants
// only — hints not yet honored). Pixel stops are converted using the
// gradient line length L. Missing positions are auto-distributed per
// CSS-images-3 §3.5.
function resolveGradientStops(items, L) {
  const stops = (items || [])
    .filter((it) => it.type === "color-stop")
    .map((it) => {
      let pos = null;
      const p = it.position;
      if (p) {
        if (p.type === "percentage") pos = p.value;
        else if (p.type === "dimension" && p.value?.unit === "px" && L > 0) {
          pos = p.value.value / L;
        }
      }
      return { color: it.color, position: pos };
    });
  if (stops.length === 0) return stops;
  // Anchor the first and last stop if unset.
  if (stops[0].position == null) stops[0].position = 0;
  if (stops[stops.length - 1].position == null) stops[stops.length - 1].position = 1;
  // Ensure non-decreasing — clamp each known position to be >= the
  // previous known position.
  let prev = 0;
  for (const s of stops) {
    if (s.position != null) {
      if (s.position < prev) s.position = prev;
      prev = s.position;
    }
  }
  // Linearly distribute unset positions between known anchors.
  let i = 0;
  while (i < stops.length) {
    if (stops[i].position != null) {
      i++;
      continue;
    }
    let j = i;
    while (j < stops.length && stops[j].position == null) j++;
    // stops[i-1].position .. stops[j].position
    const left = stops[i - 1].position;
    const right = stops[j].position;
    const span = j - (i - 1);
    for (let k = i; k < j; k++) {
      stops[k].position = left + ((k - (i - 1)) / span) * (right - left);
    }
    i = j;
  }
  return stops;
}

// Compute per-tile top-left coordinates for one axis under each
// background-repeat mode. Skia handles tile vs decal via TileMode, but
// the `space` mode needs per-tile placement (no Skia equivalent), so
// when ANY axis is `space` we route through this for both axes.
//   no-repeat → [posStart]                            single tile
//   space     → pinned to origin edges, even gaps     n tiles
//   round     → already adjusted earlier; tile across n
//   repeat    → tile across origin, anchored at posStart
function computeAxisPositions(mode, origStart, origSize, tileSize, posStart) {
  if (tileSize <= 0 || origSize <= 0) return [posStart];
  if (mode === "no-repeat") return [posStart];
  if (mode === "space") {
    const n = Math.floor(origSize / tileSize);
    if (n <= 1) return [origStart];
    const gap = (origSize - n * tileSize) / (n - 1);
    const out = Array.from({ length: n });
    for (let i = 0; i < n; i++) out[i] = origStart + i * (tileSize + gap);
    return out;
  }
  // repeat (and round, which had its tileSize pre-adjusted). Tile
  // backward and forward from posStart until the entire origin is
  // covered. We expand by one tile on either side for safety so the
  // clipRect handles the visible edges.
  const before = Math.max(0, Math.ceil((posStart - origStart) / tileSize));
  const after = Math.max(1, Math.ceil((origStart + origSize - posStart) / tileSize));
  const total = before + after;
  const out = Array.from({ length: total });
  for (let i = 0; i < total; i++) out[i] = posStart + (i - before) * tileSize;
  return out;
}

function paintTextContent(ck, skCanvas, node, style, palette) {
  const text = String(node.props.text);
  const family = fontFamilyFirst(style.fontFamily, palette);
  const fontSize = fontSizePx(style.fontSize, 14, palette);
  const color = resolveColor(style.color, palette, BLACK);
  const pad = parsePaddingShorthand(style.padding);
  const align = style.textAlign || "left";

  // Skia Font built from the family token if registered, else fallback.
  const tf = getTypeface(family);
  const font = new ck.Font(tf || null, fontSize);
  const fill = makeFillPaint(ck, color);

  const metrics = font.getMetrics();
  const ids = font.getGlyphIDs(text);
  const widths = font.getGlyphWidths(ids);
  let textW = 0;
  for (const wd of widths) textW += wd;

  // Vertical center inside the content box (after padding).
  const contentY = node.y + pad.top;
  const contentH = node.h - pad.top - pad.bottom;
  const baselineY = contentY + contentH / 2 + Math.abs(metrics.ascent + metrics.descent) / 2;

  let x;
  if (align === "right") x = node.x + node.w - pad.right - textW;
  else if (align === "center") x = node.x + (node.w - textW) / 2;
  else x = node.x + pad.left;

  skCanvas.drawText(text, x, baselineY, fill, font);

  font.delete();
  fill.delete();
}

// `node.props.icon` may be a registry NAME ("pixelarticons:close",
// "minus") OR a pre-resolved URL/path (the universal Image primitive
// carries an already-resolved src). resolveIconUrl is idempotent for
// absolute URLs (http:, data:, /foo, ./foo) but DOUBLE-resolves bare
// paths like `img/icons/foo.svg` — it doesn't recognize them as urlish.
// Detect a leading path segment + image extension and pass it through.
function looksLikeIconPath(s) {
  if (typeof s !== "string" || !s) return false;
  return /^(\.{1,2}\/|\/|https?:|data:)/.test(s) || /^[a-z]+\/.*\.(svg|png|jpe?g|webp)$/i.test(s);
}

function paintIconContent(ck, skCanvas, node, style, palette) {
  const raw = node.props.icon;
  const url = looksLikeIconPath(raw) ? raw : resolveIconUrl(raw);
  if (!url) return;
  const pad = parsePaddingShorthand(style.padding);
  const innerX = node.x + pad.left;
  const innerY = node.y + pad.top;
  const innerW = node.w - pad.left - pad.right;
  const innerH = node.h - pad.top - pad.bottom;
  if (innerW <= 0 || innerH <= 0) return;

  const entry = getIcon(url);
  if (!entry) {
    loadIcon(url)
      .then(() => schedulePaint())
      .catch((e) => console.warn("[pc-ui-canvas] icon load failed:", url, e.message));
    return;
  }

  const color = resolveColor(style.color, palette, BLACK);
  const fit = fitContain(entry.viewBox, innerW, innerH);
  const paint = makeFillPaint(ck, color);
  skCanvas.save();
  skCanvas.translate(innerX + fit.dx, innerY + fit.dy);
  skCanvas.scale(fit.scale, fit.scale);
  for (const p of entry.paths) skCanvas.drawPath(p, paint);
  skCanvas.restore();
  paint.delete();
}

// ── helpers ──────────────────────────────────────────────────────────
