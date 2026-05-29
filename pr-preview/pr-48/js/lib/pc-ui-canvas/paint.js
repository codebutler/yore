// Paint pass — emits Skia draw commands per widget.
//
// Drawing goes through CanvasKit (Skia in wasm in the browser; the
// same API runs natively on a future non-browser backend). All canvas
// command emission lives here; the surface + font caches are owned
// by skia.js, the recipe → style resolution lives in pc-ui-recipes,
// the layout in yoga-bind.
//
// Per-frame contract: defineApp.repaint runs root.yoga.calculateLayout,
// then applyComputedLayout copies positions into each widget node,
// then this module walks the tree and pushes commands at the Skia
// canvas. Style values come from the same recipes the DOM backend uses.

import { buttonRecipe } from "../pc-ui-recipes/button.js";
import { labelRecipe } from "../pc-ui-recipes/label.js";
import { resolveIconUrl } from "../pc-ui-recipes/icon.js";
import { activeTokens, resolveVarRefs } from "../pc-ui-recipes/tokens.js";
import { getCanvasKit, parseRgbColor, resolveFontFamily } from "./skia.js";
import { getIcon, loadIcon } from "./icon-cache.js";
import { fitContain } from "./svg-icon.js";
import { schedulePaint } from "./renderer.js";

// ── style helpers ────────────────────────────────────────────────────

// Apply Emotion-style state branches in order: hover, press, active.
function applyState(style, { hover, press, active }) {
  let merged = { ...style };
  if (hover && style["&:hover"]) merged = { ...merged, ...style["&:hover"] };
  if (press && style["&:active"]) merged = { ...merged, ...style["&:active"] };
  if (active && style["&.is-active"]) merged = { ...merged, ...style["&.is-active"] };
  return merged;
}

function resolveColor(value, palette, fallback) {
  if (value == null) return fallback;
  const resolved = resolveVarRefs(String(value), palette);
  const rgba = parseRgbColor(resolved);
  return rgba || fallback;
}

// Recipe values come through with hex shortcuts (#f2f6fa) and rgb
// triplets pre-resolved by tokens.js. The fallback for an unparseable
// color is opaque black — we'd rather a missing color stand out than
// silently skip the draw.
const BLACK = [0, 0, 0, 1];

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

function parsePadding(value) {
  if (value == null) return { top: 0, right: 0, bottom: 0, left: 0 };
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

// ── Skia paint factories ─────────────────────────────────────────────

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

// Style.fontFamily ('"Bitcount Single Ink", "VT323", monospace') →
// concrete typeface from the registered cache. Falls back to whatever
// the surface considers the default if no requested family is loaded.
function pickFont(ck, style, fontRegistry) {
  const family = resolveFontFamily(style.fontFamily || "");
  const tf = family ? fontRegistry.get(family) : null;
  const size = parseLen(style.fontSize, 14);
  const font = new ck.Font(tf || null, size);
  return font;
}

// ── tree walk ────────────────────────────────────────────────────────

export function paintTree(skCanvas, root, logicalW, logicalH, fontRegistry) {
  const ck = getCanvasKit();
  if (!ck) return;
  const palette = activeTokens();

  // Window background.
  const bgHex = palette["bg-window"] || "#ffffff";
  const bg = parseRgbColor(bgHex) || [1, 1, 1, 1];
  const bgPaint = makeFillPaint(ck, bg);
  skCanvas.drawRect(ck.LTRBRect(0, 0, logicalW, logicalH), bgPaint);
  bgPaint.delete();

  for (const c of root.children) paintNode(ck, skCanvas, c, palette, fontRegistry);
}

function paintNode(ck, skCanvas, node, palette, fontRegistry) {
  switch (node.type) {
    case "vstack":
    case "hstack":
    case "grid":
      for (const c of node.children) paintNode(ck, skCanvas, c, palette, fontRegistry);
      break;
    case "label":
      paintLabel(ck, skCanvas, node, palette, fontRegistry);
      break;
    case "button":
      paintButton(ck, skCanvas, node, palette, fontRegistry);
      break;
    case "icon":
      paintIcon(ck, skCanvas, node, palette);
      break;
  }
}

function paintFillRect(ck, skCanvas, color, x, y, w, h) {
  if (!color || color[3] === 0) return;
  const paint = makeFillPaint(ck, color);
  skCanvas.drawRect(ck.LTRBRect(x, y, x + w, y + h), paint);
  paint.delete();
}

function paintStrokeRect(ck, skCanvas, color, width, x, y, w, h) {
  if (!color || color[3] === 0 || width <= 0) return;
  const paint = makeStrokePaint(ck, color, width);
  // Inset by half a pixel so the stroke lands on-pixel — Skia centers
  // strokes on the path by default, matching canvas2d behavior.
  skCanvas.drawRect(ck.LTRBRect(x + 0.5, y + 0.5, x + w - 0.5, y + h - 0.5), paint);
  paint.delete();
}

function paintBg(ck, skCanvas, style, palette, x, y, w, h) {
  if (!style.background) return;
  const c = resolveColor(style.background, palette, null);
  paintFillRect(ck, skCanvas, c, x, y, w, h);
}

function paintBorder(ck, skCanvas, style, palette, x, y, w, h) {
  const b = parseBorder(style.border, palette);
  if (!b) return;
  paintStrokeRect(ck, skCanvas, b.color, b.width, x, y, w, h);
}

function paintLabel(ck, skCanvas, node, palette, fontRegistry) {
  const { x, y, w, h, props } = node;
  const text = props.text == null ? "" : String(props.text);
  const style = labelRecipe({ variant: props.variant });

  paintBg(ck, skCanvas, style, palette, x, y, w, h);
  paintBorder(ck, skCanvas, style, palette, x, y, w, h);

  const color = resolveColor(style.color, palette, BLACK);
  const fillPaint = makeFillPaint(ck, color);
  const font = pickFont(ck, style, fontRegistry);

  const pad = parsePadding(style.padding);
  const align = style.textAlign || "left";
  const metrics = font.getMetrics();
  // Skia text baseline is the alphabetic baseline; center y by adding
  // (h + cap height) / 2 — approximation, good enough for our UI.
  const textY = y + h / 2 + Math.abs(metrics.ascent + metrics.descent) / 2;

  // Skia doesn't auto-align text; we measure width and offset.
  // ctx.measureText equivalent — Font.getGlyphWidths or measureText
  // both work; the convenience method is on the Font.
  const ids = font.getGlyphIDs(text);
  const widths = font.getGlyphWidths(ids);
  let textW = 0;
  for (const wd of widths) textW += wd;

  let textX;
  if (align === "right") textX = x + w - (pad.right || 0) - textW;
  else if (align === "center") textX = x + (w - textW) / 2;
  else textX = x + (pad.left || 0);

  skCanvas.drawText(text, textX, textY, fillPaint, font);

  font.delete();
  fillPaint.delete();
}

function paintButton(ck, skCanvas, node, palette, fontRegistry) {
  const { x, y, w, h, props } = node;
  const label = props.label == null ? "" : String(props.label);
  const baseStyle = buttonRecipe({ variant: props.variant });
  const style = applyState(baseStyle, {
    hover: !!props._hover,
    press: !!props._press,
    active: !!props.active,
  });

  paintBg(ck, skCanvas, style, palette, x, y, w, h);
  paintBorder(ck, skCanvas, style, palette, x, y, w, h);

  const color = resolveColor(style.color, palette, BLACK);

  // Icon-only button: drop an SVG glyph in the center, no font work.
  // (Icon + label combos can layer on top later — the calc app uses
  // icon-only buttons for the math symbols.)
  if (props.icon) {
    const size = parseLen(props.iconSize, Math.min(w, h) * 0.5);
    const iconX = x + (w - size) / 2;
    const iconY = y + (h - size) / 2;
    drawIconAt(ck, skCanvas, props.icon, color, iconX, iconY, size, size);
    return;
  }

  const fillPaint = makeFillPaint(ck, color);
  const font = pickFont(ck, style, fontRegistry);

  const metrics = font.getMetrics();
  const textY = y + h / 2 + Math.abs(metrics.ascent + metrics.descent) / 2;
  const ids = font.getGlyphIDs(label);
  const widths = font.getGlyphWidths(ids);
  let textW = 0;
  for (const wd of widths) textW += wd;
  const textX = x + (w - textW) / 2;

  skCanvas.drawText(label, textX, textY, fillPaint, font);

  font.delete();
  fillPaint.delete();
}

// ── icon paint ───────────────────────────────────────────────────────

function paintIcon(ck, skCanvas, node, palette) {
  const { x, y, w, h, props } = node;
  // The widget's own color prop wins; otherwise inherit the document
  // foreground token. This matches the CSS pipeline where `.px-icon`
  // sets `background-color: currentColor`.
  const color =
    resolveColor(props.color, palette, null) ||
    resolveColor(`rgb(var(--c-fg))`, palette, BLACK);
  drawIconAt(ck, skCanvas, props.name, color, x, y, w, h);
}

// Fetch (lazily) → cache → draw. Both paintIcon and the icon-on-button
// path land here. If the icon isn't cached yet, kick the async load and
// schedule a repaint when it lands.
function drawIconAt(ck, skCanvas, name, color, x, y, w, h) {
  const url = resolveIconUrl(name);
  if (!url || w <= 0 || h <= 0) return;
  const entry = getIcon(url);
  if (!entry) {
    loadIcon(url)
      .then(() => schedulePaint())
      .catch((e) => console.warn("[pc-ui-canvas] icon load failed:", url, e.message));
    return;
  }
  const fit = fitContain(entry.viewBox, w, h);
  const paint = makeFillPaint(ck, color);
  skCanvas.save();
  skCanvas.translate(x + fit.dx, y + fit.dy);
  skCanvas.scale(fit.scale, fit.scale);
  for (const p of entry.paths) skCanvas.drawPath(p, paint);
  skCanvas.restore();
  paint.delete();
}
