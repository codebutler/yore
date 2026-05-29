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
import { fitContain } from "./svg-icon.js";
import { schedulePaint } from "./scheduler.js";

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
const INHERITED = ["color", "fontFamily", "fontSize", "fontWeight", "lineHeight", "textAlign", "letterSpacing"];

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

function resolveColor(value, palette, fallback) {
  if (value == null) return fallback;
  const resolved = resolveVarRefs(String(value), palette);
  const rgba = parseRgbColor(resolved);
  return rgba || fallback;
}

function parseLen(v, fallback) {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = parseFloat(v);
    return isNaN(n) ? fallback : n;
  }
  return fallback;
}

function parseBorder(value, palette) {
  if (!value || typeof value !== "string") return null;
  const m = value.match(/^(\d+(?:\.\d+)?)px\s+(\w+)\s+(.+)$/);
  if (!m) return null;
  const color = resolveColor(m[3], palette, null);
  if (!color) return null;
  return { width: parseFloat(m[1]), color };
}

function parsePaddingShorthand(value) {
  if (value == null) return { top: 0, right: 0, bottom: 0, left: 0 };
  if (typeof value === "number") return { top: value, right: value, bottom: value, left: value };
  if (typeof value === "object") {
    return {
      top: value.top ?? 0,
      right: value.right ?? 0,
      bottom: value.bottom ?? 0,
      left: value.left ?? 0,
    };
  }
  const parts = String(value)
    .split(/\s+/)
    .map((p) => parseFloat(p) || 0);
  if (parts.length === 1) return { top: parts[0], right: parts[0], bottom: parts[0], left: parts[0] };
  if (parts.length === 2) return { top: parts[0], right: parts[1], bottom: parts[0], left: parts[1] };
  if (parts.length === 3) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[1] };
  return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] };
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

function makeStrokePaint(ck, color, width) {
  const paint = new ck.Paint();
  paint.setColor(ck.Color4f(color[0], color[1], color[2], color[3]));
  paint.setStyle(ck.PaintStyle.Stroke);
  paint.setStrokeWidth(width);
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
export function paintTree(skCanvas, root, logicalW, logicalH) {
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
  for (const c of root.children) paintNode(ck, skCanvas, c, initialStyle, palette);
}

function paintNode(ck, skCanvas, node, inheritedStyle, palette) {
  if (!node || node.x == null) return;
  if (node.type === "#text") return; // primitive #text nodes carry the parent's text via props
  const base = node.props.style || {};
  const resolved = resolveStateBranches(base, {
    hover: !!node.props._hover,
    press: !!node.props._press,
    active: !!node.props.active,
  });
  const style = cascade(inheritedStyle, resolved);

  paintBackground(ck, skCanvas, node, style, palette);
  paintBorder(ck, skCanvas, node, style, palette);
  paintContent(ck, skCanvas, node, style, palette);
}

function paintBackground(ck, skCanvas, node, style, palette) {
  // Accept the CSS-canonical `backgroundColor` (what the WPT adapter +
  // CSS-camelCased styles emit) as well as our legacy `background`
  // (which our recipes currently use as a color-only shorthand).
  const bgValue = style.backgroundColor ?? style.background;
  if (!bgValue) return;
  const c = resolveColor(bgValue, palette, null);
  if (!c || c[3] === 0) return;
  const paint = makeFillPaint(ck, c);
  skCanvas.drawRect(ck.LTRBRect(node.x, node.y, node.x + node.w, node.y + node.h), paint);
  paint.delete();
}

function paintBorder(ck, skCanvas, node, style, palette) {
  const b = parseBorder(style.border, palette);
  if (!b || b.color[3] === 0 || b.width <= 0) return;
  const paint = makeStrokePaint(ck, b.color, b.width);
  // Inset by half a pixel — Skia centers strokes on the path.
  skCanvas.drawRect(
    ck.LTRBRect(node.x + 0.5, node.y + 0.5, node.x + node.w - 0.5, node.y + node.h - 0.5),
    paint,
  );
  paint.delete();
}

// Content: one of text, icon, or recurse into children. Mutually
// exclusive in the widget API — but if a node specifies both, text
// wins (matches the "first applicable" pattern).
function paintContent(ck, skCanvas, node, style, palette) {
  if (node.props.text != null && node.props.text !== "") {
    paintTextContent(ck, skCanvas, node, style, palette);
    return;
  }
  if (node.props.icon) {
    paintIconContent(ck, skCanvas, node, style, palette);
    return;
  }
  for (const c of node.children) paintNode(ck, skCanvas, c, style, palette);
}

function paintTextContent(ck, skCanvas, node, style, palette) {
  const text = String(node.props.text);
  const fontFamily = style.fontFamily;
  const fontSize = parseLen(style.fontSize, 14);
  const color = resolveColor(style.color, palette, BLACK);
  const pad = parsePaddingShorthand(style.padding);
  const align = style.textAlign || "left";

  // Skia Font built from the family token if registered, else fallback.
  const tf = getTypeface(stripQuotes(firstFamily(fontFamily)));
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

function paintIconContent(ck, skCanvas, node, style, palette) {
  const url = resolveIconUrl(node.props.icon);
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

// "VT323, monospace" / "'Bitcount Single Ink', 'VT323', monospace"
//   → first family token. Quote-stripping handled separately so
//   stripQuotes works on already-split tokens.
function firstFamily(fontFamily) {
  if (typeof fontFamily !== "string") return null;
  const first = fontFamily.split(",")[0]?.trim();
  return first || null;
}

function stripQuotes(s) {
  if (!s) return s;
  return s.replace(/^['"]|['"]$/g, "");
}
