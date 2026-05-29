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
import { getImage, loadImage, extractUrl } from "./image-cache.js";
import { fitContain } from "./svg-icon.js";
import { schedulePaint } from "./scheduler.js";
import {
  parseBorderShorthand,
  parseBorderRadiusShorthand,
  parseBackgroundRepeat,
  parseBackgroundPosition,
  parseBackgroundSize,
  parseLinearGradient,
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

// Resolve `style.border` into the bits paint needs: width (px), style
// keyword (we only paint `solid`), and an [r,g,b,a] color. css-tree
// handles the value-grammar via parseBorderShorthand; we layer on the
// palette/var resolution + style filter here.
function parseBorder(value, palette) {
  const sh = parseBorderShorthand(value, "border");
  if (!sh) return null;
  if (sh.width <= 0 || sh.style === "none" || sh.style === "hidden") return null;
  // We only paint `solid`. Dashed/dotted/double/etc. would need
  // PathEffect — skip silently for now (the layout still happens).
  if (sh.style !== "solid") return null;
  const color = resolveColor(sh.color, palette, null);
  if (!color) return null;
  return { width: sh.width, color };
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

// Resolve `border-radius` (shorthand) or the four per-corner longhands
// into the corner-pair-radii Skia's RRect expects. css-tree parses the
// shorthand grammar; per-corner longhands (rarely used but valid CSS)
// override the shorthand.
//
// Output: { x: [TL, TR, BR, BL], y: [TL, TR, BR, BL] } in mixed
// {kind:"px"|"pct", value} form (percentages resolve against the
// box's width for x-radii and height for y-radii — that happens in
// resolveRadii() at paint time). Returns null when every corner is
// statically known-zero (caller paints sharp via drawRect).
function parseBorderRadius(style) {
  const tl = style.borderTopLeftRadius;
  const tr = style.borderTopRightRadius;
  const br = style.borderBottomRightRadius;
  const bl = style.borderBottomLeftRadius;
  if (tl != null || tr != null || br != null || bl != null) {
    // Per-corner longhands — each is itself a 1- or 2-value group
    // ("H" for circular or "H V" for elliptical, no slash).
    const ZERO = { kind: "px", value: 0 };
    const parse1or2 = (v) => {
      if (v == null) return [ZERO, ZERO];
      const sh = parseBorderRadiusShorthand(String(v), "border-radius-corner");
      if (!sh) return [ZERO, ZERO];
      return [sh.x[0], sh.y[0]];
    };
    const [tlx, tly] = parse1or2(tl);
    const [trx, try_] = parse1or2(tr);
    const [brx, bry] = parse1or2(br);
    const [blx, bly] = parse1or2(bl);
    const x = [tlx, trx, brx, blx];
    const y = [tly, try_, bry, bly];
    const isZero = (v) => v.kind === "px" && v.value <= 0;
    if (x.every(isZero) && y.every(isZero)) return null;
    return { x, y };
  }
  return parseBorderRadiusShorthand(style.borderRadius, "border-radius");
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
    l, t, r, b,
    radii.x[0], radii.y[0],
    radii.x[1], radii.y[1],
    radii.x[2], radii.y[2],
    radii.x[3], radii.y[3],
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
  // display: none and any zero-sized box: nothing to paint and nothing
  // for our drawRRect/drawRect to do (zero-size strokes produce stray
  // pixel artifacts in Skia).
  if (node.w <= 0 || node.h <= 0) return;
  const base = node.props.style || {};
  const resolved = resolveStateBranches(base, {
    hover: !!node.props._hover,
    press: !!node.props._press,
    active: !!node.props.active,
  });
  const style = cascade(inheritedStyle, resolved);

  // CSS paint order: background-color, then background-image (over color),
  // then border, then content.
  paintBackground(ck, skCanvas, node, style, ctx.palette);
  paintBackgroundImage(ck, skCanvas, node, style, ctx);
  paintBorder(ck, skCanvas, node, style, ctx.palette);
  paintContent(ck, skCanvas, node, style, ctx);
}

function paintBackground(ck, skCanvas, node, style, palette) {
  // Accept the CSS-canonical `backgroundColor` (what the WPT adapter +
  // CSS-camelCased styles emit) as well as our legacy `background`
  // (which our recipes currently use as a color-only shorthand).
  const bgValue = style.backgroundColor ?? style.background;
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
  const clip = style.backgroundClip || "border-box";
  // For the clip-rect inset we need the border WIDTH even when we
  // don't paint the border itself (style=dashed/dotted/etc. — paint
  // skips, but layout still reserves the space).
  const borderShorthand = parseBorderShorthand(style.border, "border");
  const bw = borderShorthand ? borderShorthand.width : 0;
  let insetL = 0, insetT = 0, insetR = 0, insetB = 0;
  if (clip === "padding-box" || clip === "content-box") {
    insetL = insetT = insetR = insetB = bw;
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
  const baseRadii = resolveRadii(parseBorderRadius(style), node.w, node.h);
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

function paintBorder(ck, skCanvas, node, style, palette) {
  const b = parseBorder(style.border, palette);
  if (!b || b.color[3] === 0 || b.width <= 0) return;
  // CSS border fills the ring between the border-box (outer) and
  // padding-box (inner). Skia's drawDRRect paints exactly that —
  // outer rrect minus inner rrect. The Stroke approach we used
  // before centers a stroke on the path, which for thick borders
  // bleeds half the width outside the box and only draws the other
  // half inside — visually a thin outline, not a CSS border.
  const fill = makeFillPaint(ck, b.color);
  const outerRadii = clampRadiiToBox(
    resolveRadii(parseBorderRadius(style), node.w, node.h),
    node.w,
    node.h,
  );
  const bw = b.width;
  const ol = node.x;
  const ot = node.y;
  const or = node.x + node.w;
  const ob = node.y + node.h;
  const il = node.x + bw;
  const it = node.y + bw;
  const ir = node.x + node.w - bw;
  const ib = node.y + node.h - bw;

  // Per CSS-backgrounds §5.5.1, the padding-box (inner) corner radii
  // are the outer radii minus the border-width on each side, clamped
  // to zero.
  const innerRadii = outerRadii && {
    x: outerRadii.x.map((v) => Math.max(0, v - bw)),
    y: outerRadii.y.map((v) => Math.max(0, v - bw)),
  };

  if (outerRadii) {
    skCanvas.drawDRRect(
      makeRRect(ck, ol, ot, or, ob, outerRadii),
      makeRRect(ck, il, it, ir, ib, innerRadii || { x: [0, 0, 0, 0], y: [0, 0, 0, 0] }),
      fill,
    );
  } else {
    // No corners — fast path: outer rect filled, inner rect cleared.
    // drawDRRect with zero radii does the same thing in one call.
    const zero = { x: [0, 0, 0, 0], y: [0, 0, 0, 0] };
    skCanvas.drawDRRect(
      makeRRect(ck, ol, ot, or, ob, zero),
      makeRRect(ck, il, it, ir, ib, zero),
      fill,
    );
  }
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
function namedBox(node, style, kind) {
  const sh = parseBorderShorthand(style.border, "border");
  const bw = sh ? sh.width : 0;
  let il = 0, it = 0, ir = 0, ib = 0;
  if (kind === "padding-box" || kind === "content-box") il = it = ir = ib = bw;
  if (kind === "content-box") {
    const pad = parsePaddingShorthand(style.padding);
    it += pad.top;
    ir += pad.right;
    ib += pad.bottom;
    il += pad.left;
  }
  return { x: node.x + il, y: node.y + it, w: node.w - il - ir, h: node.h - it - ib };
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
  return (pos.value / 100) * (originSize - imageSize);
}

// CSS `background-image`. Honors background-image / -position / -size /
// -repeat / -origin / -clip longhands (the shorthand was already
// expanded by the adapter). Single-layer only — multi-layer (comma-
// separated) is a follow-up. Supports url() images and
// linear-gradient(...) (radial / conic are not yet wired through).
function paintBackgroundImage(ck, skCanvas, node, style, ctx) {
  const bgi = style.backgroundImage;
  if (!bgi || bgi === "none") return;

  // Gradient — Skia handles the shader; no async load needed.
  const gradient = parseLinearGradient(bgi);
  if (gradient) {
    paintLinearGradient(ck, skCanvas, node, style, ctx, gradient);
    return;
  }

  if (!ctx.baseUrl) return;
  const rawUrl = extractUrl(bgi);
  if (!rawUrl) return; // radial/conic-gradient / image-set / element() — not yet supported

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
  const origin = namedBox(node, style, style.backgroundOrigin || "padding-box");
  if (origin.w <= 0 || origin.h <= 0) return;
  const clip = namedBox(node, style, style.backgroundClip || "border-box");
  if (clip.w <= 0 || clip.h <= 0) return;

  const sizeSpec = style.backgroundSize ? parseBackgroundSize(style.backgroundSize) : null;
  const sized = computeImageSize(sizeSpec, img, origin.w, origin.h);

  const posSpec = style.backgroundPosition
    ? parseBackgroundPosition(style.backgroundPosition)
    : { x: { kind: "pct", value: 0 }, y: { kind: "pct", value: 0 } };

  const repeat = style.backgroundRepeat
    ? parseBackgroundRepeat(style.backgroundRepeat)
    : { x: "repeat", y: "repeat" };

  // CSS background-repeat: round — adjust the image's drawn size on
  // each round axis so an integer number of tiles fits the origin area
  // exactly. n = round(originSize/imageSize), then adjustedSize =
  // originSize/n.  (Per CSS-backgrounds-3 §3.4 step 3.)
  if (repeat.x === "round") {
    const n = Math.max(1, Math.round(origin.w / sized.w));
    sized.w = origin.w / n;
  }
  if (repeat.y === "round") {
    const n = Math.max(1, Math.round(origin.h / sized.h));
    sized.h = origin.h / n;
  }
  // Re-evaluate the position offset against the possibly-adjusted size.
  const finalX = origin.x + computePosOffset(posSpec.x, origin.w, sized.w);
  const finalY = origin.y + computePosOffset(posSpec.y, origin.h, sized.h);

  skCanvas.save();
  skCanvas.clipRect(
    ck.LTRBRect(clip.x, clip.y, clip.x + clip.w, clip.y + clip.h),
    ck.ClipOp.Intersect,
    true,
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
        skCanvas.drawImageRect(
          img,
          srcRect,
          ck.LTRBRect(tx, ty, tx + sized.w, ty + sized.h),
          null,
        );
      }
    }
  } else {
    // Repeat / round / no-repeat in axes that aren't space-handled.
    // ImageShader handles tile vs decal cleanly via TileMode.
    const tileMode = (mode) =>
      mode === "no-repeat" ? ck.TileMode.Decal : ck.TileMode.Repeat;
    // localMatrix maps shader (image) space → canvas space:
    //   scale image to `sized`, then translate to (finalX, finalY).
    const localMatrix = Float32Array.of(
      sized.w / iw, 0, finalX,
      0, sized.h / ih, finalY,
      0, 0, 1,
    );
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
// CSS gradient line geometry (per CSS-images-3 §3.1):
//   The gradient line passes through the box center at the given
//   angle. Its length L is chosen so the line touches the two
//   parallel "corner lines" perpendicular to it that pass through
//   the box's furthest corners. For a box of width w, height h
//   and angle θ (0 = "to top"):
//       L = |w · sin(θ)| + |h · cos(θ)|
//   The start point is at -L/2 from center; end at +L/2 from center.
//
// We honor background-origin/clip so the gradient is painted into
// the same area a url() background would be. Repeating is via
// TileMode.Repeat; non-repeating uses TileMode.Clamp.
function paintLinearGradient(ck, skCanvas, node, style, ctx, gradient) {
  const origin = namedBox(node, style, style.backgroundOrigin || "padding-box");
  if (origin.w <= 0 || origin.h <= 0) return;
  const clip = namedBox(node, style, style.backgroundClip || "border-box");
  if (clip.w <= 0 || clip.h <= 0) return;

  // Convert CSS angle (0 = top, clockwise) to a unit direction vector.
  // CSS "0deg" points up (negative y in screen coords).
  const rad = (gradient.angle * Math.PI) / 180;
  const sinT = Math.sin(rad);
  const cosT = Math.cos(rad);
  const cx = origin.x + origin.w / 2;
  const cy = origin.y + origin.h / 2;
  const L = Math.abs(origin.w * sinT) + Math.abs(origin.h * cosT);
  // Direction vector (sin θ, -cos θ) — y inverted because CSS 0deg = up.
  const dx = sinT;
  const dy = -cosT;
  // Endpoints: start at center - L/2 * direction, end at center + L/2 * direction.
  const startX = cx - (L / 2) * dx;
  const startY = cy - (L / 2) * dy;
  const endX = cx + (L / 2) * dx;
  const endY = cy + (L / 2) * dy;

  // Distribute stop positions per CSS-images-3 §3.5:
  // Any stop without a declared position gets one auto-computed
  // so positions are non-decreasing across the list. The first
  // unset position becomes 0, the last unset becomes 1, intermediate
  // unset positions are linearly interpolated between known stops.
  const stops = resolveGradientStops(gradient.stops, L);
  const palette = ctx.palette;
  const colors = [];
  const positions = [];
  for (const s of stops) {
    const c = resolveColor(s.color, palette, [0, 0, 0, 1]);
    colors.push(ck.Color4f(c[0], c[1], c[2], c[3]));
    positions.push(s.position);
  }

  const tileMode = gradient.repeating ? ck.TileMode.Repeat : ck.TileMode.Clamp;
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
  skCanvas.clipRect(
    ck.LTRBRect(clip.x, clip.y, clip.x + clip.w, clip.y + clip.h),
    ck.ClipOp.Intersect,
    true,
  );
  skCanvas.drawRect(ck.LTRBRect(clip.x, clip.y, clip.x + clip.w, clip.y + clip.h), paint);
  skCanvas.restore();
  paint.delete();
  shader.delete();
}

// Resolve CSS gradient stop positions to a non-decreasing 0..1 array.
// Pixel stops are converted using the gradient line length L. Missing
// positions are auto-distributed per CSS-images-3 §3.5.
function resolveGradientStops(rawStops, L) {
  const stops = rawStops.map((s) => {
    let pos = null;
    if (typeof s.position === "number") pos = s.position;
    else if (s.position && typeof s.position === "object" && "px" in s.position) {
      pos = L > 0 ? s.position.px / L : 0;
    }
    return { color: s.color, position: pos };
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
    if (stops[i].position != null) { i++; continue; }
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
