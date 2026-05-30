// Yoga binding for the pc-ui-canvas backend — CSS-shaped, not
// widget-shaped.
//
// Every reachable widget-tree node is a `box`. A box has:
//   * a `style` prop (CSS-like: width, height, padding, gap,
//     flexDirection, gridTemplateColumns, &:hover, ... — see paint.js
//     for the consumer side).
//   * optional content (a `text` string or an `icon` name, mutually
//     exclusive with `children`).
//
// This module's only job is mapping the LAYOUT-AFFECTING properties of
// `style` onto its Yoga node, and installing a Yoga measure function
// for leaf boxes whose content is text or an icon (so their natural
// size flows up into the parent's layout the way CSS replaced-element
// + text-line sizing does). Paint properties (background, border,
// color, fontWeight, &:hover branches, ...) are ignored here — paint.js
// reads them at draw time.
//
// We use the GRID-enabled Yoga fork (vendor/yoga-grid). The grid track
// helpers + per-axis placement props come through unchanged from
// pc-ui-recipes/grid.js.

import Yoga from "../../../vendor/yoga-grid/yoga-grid.mjs";
import { FR, PX, PERCENT, MINMAX, AUTO, normalizeGap } from "../pc-ui-recipes/grid.js";
import {
  parseTracksString,
  parsePlacementString,
  parseGapString,
  parseBorderShorthand,
  fontFamilyFirst,
  fontSizePx,
  lineHeightValue,
} from "./css-parse.js";
import { getFont } from "./skia.js";
import { getIcon, loadIcon } from "./icon-cache.js";
import { resolveIconUrl } from "../pc-ui-recipes/icon.js";
import { schedulePaint } from "./scheduler.js";

export { Yoga };

// ── style → yoga ──────────────────────────────────────────────────────

// One structured track → Yoga's {type, value} shape.
function trackToYoga(track) {
  if (typeof track === "number") return { type: Yoga.GRID_TRACK_TYPE_FR, value: track };
  if (track == null) return { type: Yoga.GRID_TRACK_TYPE_AUTO };
  switch (track.kind) {
    case FR:
      return { type: Yoga.GRID_TRACK_TYPE_FR, value: track.value };
    case PX:
      return { type: Yoga.GRID_TRACK_TYPE_POINTS, value: track.value };
    case PERCENT:
      return { type: Yoga.GRID_TRACK_TYPE_PERCENT, value: track.value };
    case AUTO:
      return { type: Yoga.GRID_TRACK_TYPE_AUTO };
    case MINMAX:
      return {
        type: Yoga.GRID_TRACK_TYPE_MINMAX,
        min: trackToYoga(track.min),
        max: trackToYoga(track.max),
      };
  }
  return { type: Yoga.GRID_TRACK_TYPE_AUTO };
}

function tracksToYoga(tracks, propName) {
  if (typeof tracks === "number") {
    return Array.from({ length: tracks }, () => ({ type: Yoga.GRID_TRACK_TYPE_FR, value: 1 }));
  }
  if (typeof tracks === "string") {
    const parsed = parseTracksString(tracks, propName);
    return parsed ? parsed.map(trackToYoga) : [];
  }
  if (Array.isArray(tracks)) return tracks.map(trackToYoga);
  return [];
}

function applyPlacement(yoga, axis, value) {
  if (value == null) return;
  const start = yoga[`setGrid${axis}Start`].bind(yoga);
  const startSpan = yoga[`setGrid${axis}StartSpan`].bind(yoga);
  const end = yoga[`setGrid${axis}End`].bind(yoga);
  if (typeof value === "number") {
    start(value);
    return;
  }
  if (typeof value === "string") {
    const parsed = parsePlacementString(value, `grid${axis}`);
    if (!parsed) return;
    if (parsed.start != null) start(parsed.start);
    if (parsed.span != null) startSpan(parsed.span);
    if (parsed.end != null) end(parsed.end);
    return;
  }
  if (value.start != null) start(value.start);
  if (value.span != null) startSpan(value.span);
  if (value.end != null) end(value.end);
}

const ALIGN_VALUES = {
  auto: () => Yoga.ALIGN_AUTO,
  start: () => Yoga.ALIGN_FLEX_START,
  "flex-start": () => Yoga.ALIGN_FLEX_START,
  center: () => Yoga.ALIGN_CENTER,
  end: () => Yoga.ALIGN_FLEX_END,
  "flex-end": () => Yoga.ALIGN_FLEX_END,
  stretch: () => Yoga.ALIGN_STRETCH,
  baseline: () => Yoga.ALIGN_BASELINE,
};

const JUSTIFY_VALUES = {
  start: () => Yoga.JUSTIFY_FLEX_START,
  "flex-start": () => Yoga.JUSTIFY_FLEX_START,
  center: () => Yoga.JUSTIFY_CENTER,
  end: () => Yoga.JUSTIFY_FLEX_END,
  "flex-end": () => Yoga.JUSTIFY_FLEX_END,
  "space-between": () => Yoga.JUSTIFY_SPACE_BETWEEN,
  "space-around": () => Yoga.JUSTIFY_SPACE_AROUND,
  "space-evenly": () => Yoga.JUSTIFY_SPACE_EVENLY,
};

const FLEX_DIRECTION = {
  row: () => Yoga.FLEX_DIRECTION_ROW,
  column: () => Yoga.FLEX_DIRECTION_COLUMN,
  "row-reverse": () => Yoga.FLEX_DIRECTION_ROW_REVERSE,
  "column-reverse": () => Yoga.FLEX_DIRECTION_COLUMN_REVERSE,
};

// Normalize a padding/margin-shape value to a 4-tuple of px numbers
// `[top, right, bottom, left]`. Accepts:
//   - "8px 0" / "8px 10px 4px 12px" / "8" / 8 (recipe path)
//   - { top, right, bottom, left } with numbers (legacy js-object path)
//   - lightningcss-typed padding ({ top, right, bottom, left } each a
//     length-percentage), from the adapter
function parsePaddingShorthand(value) {
  if (value == null) return null;
  if (typeof value === "number") return [value, value, value, value];
  if (typeof value === "object") {
    if (value.top != null && typeof value.top === "object") {
      // Typed lightningcss padding — each side is a length-percentage.
      const tt = toYogaDimension(value.top);
      const rr = toYogaDimension(value.right);
      const bb = toYogaDimension(value.bottom);
      const ll = toYogaDimension(value.left);
      return [tt ?? 0, rr ?? 0, bb ?? 0, ll ?? 0];
    }
    return [value.top ?? 0, value.right ?? 0, value.bottom ?? 0, value.left ?? 0];
  }
  if (typeof value !== "string") return null;
  const parts = value
    .trim()
    .split(/\s+/)
    .map((p) => parseFloat(p));
  if (parts.some((n) => isNaN(n))) return null;
  if (parts.length === 1) return [parts[0], parts[0], parts[0], parts[0]];
  if (parts.length === 2) return [parts[0], parts[1], parts[0], parts[1]];
  if (parts.length === 3) return [parts[0], parts[1], parts[2], parts[1]];
  return [parts[0], parts[1], parts[2], parts[3]];
}

// Normalize a width/height/etc. value to what Yoga's dimension
// setters accept: a px number, a "%-string", or "auto". Accepts:
//   number (already px), "100px" / "50%" / "auto" strings, OR
//   lightningcss-typed length-percentage values from the adapter
//   ({ type: "length-percentage", value }, { type: "auto" }, etc.)
// Returns undefined for unparseable input so the caller skips the
// setter rather than passing NaN.
// Pull a px number out of a lightningcss typed Gap side.
function gapTypedValueToPx(g) {
  if (g == null) return 0;
  if (typeof g === "number") return g;
  if (typeof g !== "object") return 0;
  if (g.type === "normal") return 0;
  if (g.type === "length-percentage") {
    const d = toYogaDimension(g);
    return typeof d === "number" ? d : 0;
  }
  return 0;
}

function toYogaDimension(v) {
  if (v == null) return undefined;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.endsWith("%")) return trimmed;
    if (trimmed === "auto") return "auto";
    const m = trimmed.match(/^(-?\d+(?:\.\d+)?)(px)?$/);
    if (m) return parseFloat(m[1]);
    return undefined;
  }
  if (typeof v === "object") {
    // lightningcss typed dimensions.
    if (v.type === "auto") return "auto";
    if (v.type === "length-percentage") {
      const inner = v.value;
      if (inner?.type === "percentage") return `${inner.value * 100}%`;
      if (inner?.type === "dimension") return absoluteUnitToPx(inner.value);
      if (inner?.type === "value") return absoluteUnitToPx(inner.value);
    }
    if (v.type === "percentage") return `${v.value * 100}%`;
    if (v.type === "dimension") return absoluteUnitToPx(v.value);
    if (v.type === "length") {
      // length wraps an inner LengthValue: either { type: "value", value: {unit, value} }
      // or { type: "dimension", value: {unit, value} }.
      const inner = v.value;
      if (inner?.type === "value") return absoluteUnitToPx(inner.value);
      if (inner?.type === "dimension") return absoluteUnitToPx(inner.value);
      if (inner?.unit) return absoluteUnitToPx(inner);
    }
    if (v.type === "value") return absoluteUnitToPx(v.value);
    if (v.unit) return absoluteUnitToPx(v);
  }
  return undefined;
}

// CSS absolute-unit conversions, plus a coarse fallback for the
// relative units we can't resolve here (no cascading font-size /
// viewport metrics at yoga-bind time). Coarse falls = browser-default
// font-size of 16px — close enough for most tests that don't override
// `font-size`. Tests that DO override font-size will diff at the
// element using em until we plumb cascaded font-size through.
function absoluteUnitToPx(d) {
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
    // Relative units — coarse, no cascading font-size yet.
    case "em":
      return v * 16;
    case "rem":
      return v * 16;
    case "ch":
      return v * 8; // ≈ width of '0' at default font
    case "ex":
      return v * 8; // ≈ x-height at default font
    case "vw":
      return v * 8; // 1% of viewport width (default 800px → 8)
    case "vh":
      return v * 6; // 1% of viewport height (default 600px → 6)
    case "vmin":
      return v * 6;
    case "vmax":
      return v * 8;
  }
  return undefined;
}

// One CSS-like property → the corresponding Yoga call (or no-op for
// paint-only properties). Centralized so adding a property only
// touches this switch. Yoga's dimension setters take a number for
// pixels, a string "N%" for percentages, or "auto".
function applyStyleProperty(y, name, value) {
  switch (name) {
    case "width": {
      const d = toYogaDimension(value);
      if (d !== undefined) y.setWidth(d);
      break;
    }
    case "minWidth": {
      const d = toYogaDimension(value);
      if (d !== undefined) y.setMinWidth(d);
      break;
    }
    case "maxWidth": {
      const d = toYogaDimension(value);
      if (d !== undefined) y.setMaxWidth(d);
      break;
    }
    case "height": {
      const d = toYogaDimension(value);
      if (d !== undefined) y.setHeight(d);
      break;
    }
    case "minHeight": {
      const d = toYogaDimension(value);
      if (d !== undefined) y.setMinHeight(d);
      break;
    }
    case "maxHeight": {
      const d = toYogaDimension(value);
      if (d !== undefined) y.setMaxHeight(d);
      break;
    }
    case "padding": {
      const p = parsePaddingShorthand(value);
      if (p) {
        y.setPadding(Yoga.EDGE_TOP, p[0]);
        y.setPadding(Yoga.EDGE_RIGHT, p[1]);
        y.setPadding(Yoga.EDGE_BOTTOM, p[2]);
        y.setPadding(Yoga.EDGE_LEFT, p[3]);
      }
      break;
    }
    case "paddingTop":
      y.setPadding(Yoga.EDGE_TOP, toYogaDimension(value) || 0);
      break;
    case "paddingRight":
      y.setPadding(Yoga.EDGE_RIGHT, toYogaDimension(value) || 0);
      break;
    case "paddingBottom":
      y.setPadding(Yoga.EDGE_BOTTOM, toYogaDimension(value) || 0);
      break;
    case "paddingLeft":
      y.setPadding(Yoga.EDGE_LEFT, toYogaDimension(value) || 0);
      break;
    case "margin": {
      // Same 4-tuple shape as padding. Yoga's setMargin honors negative
      // values for pulling siblings — we just hand them through.
      const m = parsePaddingShorthand(value);
      if (m) {
        y.setMargin(Yoga.EDGE_TOP, m[0]);
        y.setMargin(Yoga.EDGE_RIGHT, m[1]);
        y.setMargin(Yoga.EDGE_BOTTOM, m[2]);
        y.setMargin(Yoga.EDGE_LEFT, m[3]);
      }
      break;
    }
    case "marginTop":
      y.setMargin(Yoga.EDGE_TOP, toYogaDimension(value) || 0);
      break;
    case "marginRight":
      y.setMargin(Yoga.EDGE_RIGHT, toYogaDimension(value) || 0);
      break;
    case "marginBottom":
      y.setMargin(Yoga.EDGE_BOTTOM, toYogaDimension(value) || 0);
      break;
    case "marginLeft":
      y.setMargin(Yoga.EDGE_LEFT, toYogaDimension(value) || 0);
      break;
    case "border": {
      // Reserve border space in layout. The actual border paint
      // happens in paint.js; here we just need the WIDTH so the box's
      // dimensions include the border edges (per CSS border-box
      // layout). Width comes through even for non-solid styles
      // (dashed/etc.) since the layout cost is the same.
      let widthPx = 0;
      if (typeof value === "string") {
        const sh = parseBorderShorthand(value, "border");
        widthPx = sh ? sh.width : 0;
      } else if (value && typeof value === "object" && value.width) {
        // typed lightningcss Border from the WPT adapter.
        const ws = value.width;
        if (ws.type === "length") widthPx = toYogaDimension(ws.value) || 0;
        else if (ws.type === "thin") widthPx = 1;
        else if (ws.type === "medium") widthPx = 3;
        else if (ws.type === "thick") widthPx = 5;
        if (value.style === "none" || value.style === "hidden") widthPx = 0;
      }
      y.setBorder(Yoga.EDGE_ALL, widthPx);
      break;
    }
    case "borderWidth": {
      // border-width shorthand (1-4 values, same expansion as padding).
      const w = typeof value === "number" ? value : parseFloat(String(value)) || 0;
      y.setBorder(Yoga.EDGE_ALL, w);
      break;
    }
    case "borderTopWidth":
      y.setBorder(Yoga.EDGE_TOP, toYogaDimension(value) || 0);
      break;
    case "borderRightWidth":
      y.setBorder(Yoga.EDGE_RIGHT, toYogaDimension(value) || 0);
      break;
    case "borderBottomWidth":
      y.setBorder(Yoga.EDGE_BOTTOM, toYogaDimension(value) || 0);
      break;
    case "borderLeftWidth":
      y.setBorder(Yoga.EDGE_LEFT, toYogaDimension(value) || 0);
      break;
    case "position": {
      // CSS positioning kinds:
      //   static    — no positioning; in normal flow (yoga STATIC).
      //   relative  — in flow but offset by top/left/etc. (yoga RELATIVE).
      //   absolute  — removed from flow, offset from containing block
      //               (yoga ABSOLUTE).
      //   fixed     — absolute relative to viewport; we approximate with
      //               yoga ABSOLUTE (close enough for our render scope).
      //   sticky    — falls back to relative.
      const kind = typeof value === "string" ? value : value?.value || value?.type;
      if (kind === "absolute" || kind === "fixed") {
        y.setPositionType(Yoga.POSITION_TYPE_ABSOLUTE);
      } else if (kind === "relative" || kind === "sticky") {
        y.setPositionType(Yoga.POSITION_TYPE_RELATIVE);
      } else {
        y.setPositionType(Yoga.POSITION_TYPE_STATIC);
      }
      break;
    }
    case "top":
      y.setPosition(Yoga.EDGE_TOP, toYogaDimension(value) ?? 0);
      break;
    case "right":
      y.setPosition(Yoga.EDGE_RIGHT, toYogaDimension(value) ?? 0);
      break;
    case "bottom":
      y.setPosition(Yoga.EDGE_BOTTOM, toYogaDimension(value) ?? 0);
      break;
    case "left":
      y.setPosition(Yoga.EDGE_LEFT, toYogaDimension(value) ?? 0);
      break;
    case "borderTop":
      y.setBorder(Yoga.EDGE_TOP, sideShorthandWidth(value) || 0);
      break;
    case "borderRight":
      y.setBorder(Yoga.EDGE_RIGHT, sideShorthandWidth(value) || 0);
      break;
    case "borderBottom":
      y.setBorder(Yoga.EDGE_BOTTOM, sideShorthandWidth(value) || 0);
      break;
    case "borderLeft":
      y.setBorder(Yoga.EDGE_LEFT, sideShorthandWidth(value) || 0);
      break;
    case "gap": {
      // Accept string ("8" / "8px 10px") from recipes, number, or
      // lightningcss typed { row, column } from the adapter.
      let parsed = value;
      if (typeof value === "string") parsed = parseGapString(value, "gap");
      else if (value && typeof value === "object" && (value.row || value.column)) {
        const rowPx = gapTypedValueToPx(value.row);
        const colPx = gapTypedValueToPx(value.column);
        parsed = rowPx === colPx ? rowPx : { x: colPx, y: rowPx };
      }
      const gap = normalizeGap(parsed);
      if (gap == null) {
        y.setGap(Yoga.GUTTER_ALL, 0);
      } else if (gap.column === gap.row) {
        y.setGap(Yoga.GUTTER_ALL, gap.column);
      } else {
        y.setGap(Yoga.GUTTER_COLUMN, gap.column);
        y.setGap(Yoga.GUTTER_ROW, gap.row);
      }
      break;
    }
    case "boxSizing": {
      // `border-box` → setWidth/setHeight cover content+padding+border
      // (Yoga's native default). `content-box` (CSS default) → those
      // dimensions are content-area only, padding/border add outward.
      // Apps using the canvas backend get content-box from createYogaNode;
      // tests that explicitly want border-box flip back here.
      const kind = typeof value === "string" ? value : value?.value || value?.type;
      if (Yoga.BOX_SIZING_BORDER_BOX != null && y.setBoxSizing) {
        if (kind === "border-box") y.setBoxSizing(Yoga.BOX_SIZING_BORDER_BOX);
        else y.setBoxSizing(Yoga.BOX_SIZING_CONTENT_BOX);
      }
      break;
    }
    case "display": {
      // String form (recipe) or typed lightningcss Display:
      //   { type: "keyword", value: "none" } / "flow" / etc.
      //   { type: "pair", outside, inside: { type: "flex"|"grid"|... } }
      let kind = value;
      if (value && typeof value === "object") {
        if (value.type === "keyword") kind = value.value;
        else if (value.type === "pair") kind = value.inside?.type ?? "flex";
      }
      if (kind === "none") y.setDisplay(Yoga.DISPLAY_NONE);
      else if (kind === "grid") y.setDisplay(Yoga.DISPLAY_GRID);
      else y.setDisplay(Yoga.DISPLAY_FLEX);
      break;
    }
    case "flexDirection": {
      const fn = FLEX_DIRECTION[value];
      if (fn) y.setFlexDirection(fn());
      break;
    }
    case "flexGrow":
      y.setFlexGrow(value ?? 0);
      break;
    case "flexShrink":
      y.setFlexShrink(value ?? 1);
      break;
    case "flexBasis": {
      const d = toYogaDimension(value);
      if (d !== undefined) y.setFlexBasis(d);
      break;
    }
    case "_flexBasis_legacy_unused":
      // (deleted)
      break;
    case "flexWrap": {
      if (value === "wrap") y.setFlexWrap(Yoga.WRAP_WRAP);
      else if (value === "wrap-reverse") y.setFlexWrap(Yoga.WRAP_WRAP_REVERSE);
      else y.setFlexWrap(Yoga.WRAP_NO_WRAP);
      break;
    }
    case "alignContent": {
      const fn = ALIGN_VALUES[value];
      if (fn) y.setAlignContent(fn());
      break;
    }
    case "alignItems": {
      const fn = ALIGN_VALUES[value];
      if (fn) y.setAlignItems(fn());
      break;
    }
    case "alignSelf": {
      const fn = ALIGN_VALUES[value];
      if (fn) y.setAlignSelf(fn());
      break;
    }
    case "justifyContent": {
      const fn = JUSTIFY_VALUES[value];
      if (fn) y.setJustifyContent(fn());
      break;
    }
    case "gridTemplateColumns":
    case "cols":
      y.setGridTemplateColumns(tracksToYoga(value, "gridTemplateColumns"));
      break;
    case "gridTemplateRows":
    case "rows":
      y.setGridTemplateRows(tracksToYoga(value, "gridTemplateRows"));
      break;
    case "gridColumn":
      applyPlacement(y, "Column", value);
      break;
    case "gridRow":
      applyPlacement(y, "Row", value);
      break;
    // Paint-only properties — ignored at layout time.
    case "background":
    case "color":
    case "fontFamily":
    case "fontSize":
    case "fontWeight":
    case "lineHeight":
    case "textAlign":
    case "letterSpacing":
    case "opacity":
    case "cursor":
    case "userSelect":
    case "whiteSpace":
    case "overflow":
      break;
    default:
      // Unknown property — silently ignore. Recipes may carry
      // emotion-style keys we don't (yet) lay out.
      break;
  }
}

// Walk a resolved style object and apply each layout-affecting
// property to the yoga node. State branches (&:hover etc.) are NOT
// applied here — they're a paint-time concern; we want layout stable
// across hover/press transitions to avoid jitter.
function applyStyle(y, style) {
  if (!style || typeof style !== "object") return;
  for (const key of Object.keys(style)) {
    if (key.startsWith("&")) continue; // state branches: paint-time
    applyStyleProperty(y, key, style[key]);
  }
}

// Walk up node._parent looking for a non-null style[prop]. CSS
// inheritance for the font + color props the measure func needs;
// paint.js does the same cascade at paint time via cascade(parent,
// own) on the inheritable list.
function inheritedStyleProp(node, prop) {
  for (let n = node; n; n = n._parent) {
    const v = n.props?.style?.[prop];
    if (v != null) return v;
  }
  return null;
}

// ── leaf measure functions ────────────────────────────────────────────

// Text leaf: one Yoga measure function that uses the active font for
// (fontFamily, fontSize) and the node's `text` content. Padding is
// handled by Yoga (it adds it around the measured content). Returns
// {width, height} in content-box coords.
//
// We don't do soft-wrap. Long text would clip in its container today;
// adding word-break is a future improvement.
function makeTextMeasure(node) {
  return () => {
    // CSS-inherited font props can live on this node's own style OR
    // on any ancestor — text leaves wrapped in a recipe-styled Box
    // (e.g. universal Button → Box(recipe, Text(null, label))) only
    // see the font on the parent. paint.js cascades these at paint
    // time; measure time needs the same walk-up so the leaf sizes
    // with the right glyph metrics, not the 16px fallback.
    const family = fontFamilyFirst(inheritedStyleProp(node, "fontFamily"));
    const fontSize = fontSizePx(inheritedStyleProp(node, "fontSize"), 16);
    const lineHeight = lineHeightValue(inheritedStyleProp(node, "lineHeight"), 1.2);
    const text = node.props.text == null ? "" : String(node.props.text);
    const font = getFont(family, fontSize);
    if (!font) return { width: 0, height: fontSize * lineHeight };
    const ids = font.getGlyphIDs(text);
    const widths = font.getGlyphWidths(ids);
    let w = 0;
    for (const wd of widths) w += wd;
    font.delete();
    return { width: w, height: fontSize * lineHeight };
  };
}

// Icon leaf: natural size from the SVG's viewBox. If the cache doesn't
// have the icon yet, we kick the load and return a fallback square so
// layout doesn't collapse — the repaint after load gets the real size.
function makeIconMeasure(node) {
  return () => {
    const style = node.props.style || {};
    const fontSize = parsePx(style.fontSize, 16);
    const url = resolveIconUrl(node.props.icon);
    const entry = url ? getIcon(url) : null;
    if (entry) {
      const aspect = entry.viewBox.w / entry.viewBox.h;
      return { width: fontSize * aspect, height: fontSize };
    }
    if (url) {
      loadIcon(url)
        .then(() => schedulePaint())
        .catch(() => {});
    }
    return { width: fontSize, height: fontSize };
  };
}

// Extract the width from a per-side `border-X` shorthand value (typed
// lightningcss Border object). Same shape paint.js consumes via
// sideWidthPx — width can be thin/medium/thick/length, with
// style:none/hidden zeroing out.
function sideShorthandWidth(value) {
  if (value == null || typeof value !== "object") return 0;
  if (value.style === "none" || value.style === "hidden") return 0;
  const ws = value.width;
  if (!ws) return 0;
  if (ws.type === "thin") return 1;
  if (ws.type === "medium") return 3;
  if (ws.type === "thick") return 5;
  if (ws.type === "length") return toYogaDimension(ws.value) || 0;
  return toYogaDimension(ws) || 0;
}

function parsePx(v, fallback) {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = parseFloat(v);
    return isNaN(n) ? fallback : n;
  }
  return fallback;
}

// Reinstall the measure function whenever content or font-affecting
// style changes. Called from setProperty so the right measure func
// is in place by the time Yoga calls calculateLayout.
function updateMeasure(node) {
  const y = node.yoga;
  if (!y) return;
  // A leaf with text → text measure. A leaf with icon → icon measure.
  // A box with children gets its size from its children, no measure.
  const hasText = node.props.text != null && node.props.text !== "";
  const hasIcon = node.props.icon != null && node.props.icon !== "";
  if (hasText) {
    y.setMeasureFunc(makeTextMeasure(node));
  } else if (hasIcon) {
    y.setMeasureFunc(makeIconMeasure(node));
  } else {
    y.unsetMeasureFunc();
  }
}

// ── renderer-facing API ───────────────────────────────────────────────

export function createYogaNode(type) {
  if (type === "root" || type === "#text") return null;
  // Every non-root node is a box backed by one Yoga node. The node's
  // `type` (`box`, `svg`, etc.) is used by paint dispatch but doesn't
  // drive layout — that's entirely style-driven.
  const n = Yoga.Node.create();
  // CSS default is `box-sizing: content-box` — setWidth/setHeight
  // refer to the CONTENT area, with padding+border added outward.
  // Yoga's default is border-box (everything fits inside setWidth).
  // We flip to match CSS so layouts match Chrome's reference renders.
  if (Yoga.BOX_SIZING_CONTENT_BOX != null && n.setBoxSizing) {
    n.setBoxSizing(Yoga.BOX_SIZING_CONTENT_BOX);
  }
  // CSS default is `position: static`; yoga defaults to RELATIVE,
  // which honors top/right/bottom/left edges. Without flipping to
  // STATIC, tests that set `top/left` without `position: relative`
  // (which the CSS spec says ignores those edges) shift in our
  // render. Yoga's STATIC is exactly the right behavior — no offset
  // from in-flow position.
  if (Yoga.POSITION_TYPE_STATIC != null && n.setPositionType) {
    n.setPositionType(Yoga.POSITION_TYPE_STATIC);
  }
  return n;
}

export function applyYogaProp(node, name, value) {
  const y = node.yoga;
  if (!y) return;
  if (name === "style") {
    // Reset layout-relevant properties to defaults before re-applying;
    // a recipe swap (variant change) shouldn't leave stale padding etc.
    // Yoga reset is per-property — applyStyle covers the ones we touch.
    applyStyle(y, value);
    updateMeasure(node);
    return;
  }
  if (name === "text" || name === "icon") {
    updateMeasure(node);
    return;
  }
  // Non-style, non-content props (onClick, active, span legacy, etc.)
  // don't touch yoga.
}

// Grid auto-row generation. Yoga's grid layout collapses any rows
// without an explicit track, so we derive an implicit row count from
// the children's column spans (mirroring CSS Grid's implicit-grid
// behavior: rows are added as needed to host the children).
//
// Called by the renderer when a grid's child set changes.
export function inferGridRows(node) {
  if (!node.yoga) return;
  const style = node.props.style;
  if (!style || style.display !== "grid") return;
  if (style.gridTemplateRows || style.rows) return; // explicit, leave alone
  const colsSpec = style.gridTemplateColumns ?? style.cols;
  const cols =
    typeof colsSpec === "number"
      ? colsSpec
      : Array.isArray(colsSpec)
        ? colsSpec.length
        : typeof colsSpec === "string"
          ? colsSpec.split(/\s+/).length
          : 1;
  let totalSpan = 0;
  for (const c of node.children) {
    const cs = c.props.style;
    const colSpan =
      (cs?.gridColumn && cs.gridColumn.span) ||
      (typeof cs?.gridColumn === "string" && cs.gridColumn.match(/span\s+(\d+)/)?.[1]) ||
      1;
    totalSpan += Number(colSpan) || 1;
  }
  const rows = Math.max(1, Math.ceil(totalSpan / cols));
  node.yoga.setGridTemplateRows(
    Array.from({ length: rows }, () => ({ type: Yoga.GRID_TRACK_TYPE_FR, value: 1 })),
  );
}

export function attachYogaChild(parent, child, idx) {
  if (parent.yoga && child.yoga) parent.yoga.insertChild(child.yoga, idx);
}

export function detachYogaChild(parent, child) {
  if (parent.yoga && child.yoga) parent.yoga.removeChild(child.yoga);
}

export function freeYogaTree(node) {
  if (!node.yoga) return;
  for (const c of node.children) freeYogaTree(c);
  node.yoga.freeRecursive();
  node.yoga = null;
}

export function applyComputedLayout(node, ox = 0, oy = 0) {
  if (!node.yoga) {
    for (const c of node.children) applyComputedLayout(c, ox, oy);
    return;
  }
  const x = ox + node.yoga.getComputedLeft();
  const y = oy + node.yoga.getComputedTop();
  node.x = x;
  node.y = y;
  node.w = node.yoga.getComputedWidth();
  node.h = node.yoga.getComputedHeight();
  for (const c of node.children) applyComputedLayout(c, x, y);
}
