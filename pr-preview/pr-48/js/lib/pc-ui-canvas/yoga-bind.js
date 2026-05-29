// Yoga binding for the pc-ui-canvas backend.
//
// Each widget node owns one Yoga.Node (`node.yoga`). The Solid universal
// renderer (renderer.js) calls into here at element create / insert /
// remove / setProperty time so the Yoga tree stays in lockstep with the
// widget tree. On every reactive change, defineApp's repaint runs:
//
//   1. root.yoga.calculateLayout(width, height, LTR)
//   2. paintTree walks the widget tree, reading each node's x/y/w/h
//      from its yoga node, and emits canvas commands
//
// We use the GRID-enabled Yoga fork (intergalacticspacehighway/yoga
// @css-grid; vendored at vendor/yoga-grid/). For pc-ui's Grid widget
// we set DISPLAY_GRID + setGridTemplateColumns + setGridTemplateRows
// so column spans (calc's "0" button) work natively, and child
// `gridCol` / `gridRow` props translate to the per-axis start / span /
// end setters.

import Yoga from "yoga-grid";
import { FR, PX, PERCENT, MINMAX, AUTO, normalizeGap } from "../pc-ui-recipes/grid.js";
import { parseTracksString, parsePlacementString, parseGapString } from "./css-parse.js";

export { Yoga };

// Intrinsic heights for leaf widgets. Same numbers our hand-rolled
// layout.js used — text measurement via ctx.measureText is a follow-up.
const INTRINSIC_HEIGHT = {
  label: { display: 45, default: 18 },
  button: 36,
  icon: 16,
};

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

// Track list value → Yoga track array.
//   number N        → N × FR(1)  (the cols: 4 shorthand)
//   string          → css-tree-parsed → structured → mapped
//   array of specs  → directly mapped (helpers or structured)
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

// One axis placement → calls into Yoga's setGrid<Column|Row>{Start,StartSpan,End,EndSpan}.
// Accepts the same shapes as placementToCss for the DOM side, minus
// the bare CSS string (parsing arbitrary "2 / span 3" is skipped here —
// authors using the canvas backend pass structured objects).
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

const ALIGN_SELF = {
  auto: () => Yoga.ALIGN_AUTO,
  start: () => Yoga.ALIGN_FLEX_START,
  "flex-start": () => Yoga.ALIGN_FLEX_START,
  center: () => Yoga.ALIGN_CENTER,
  end: () => Yoga.ALIGN_FLEX_END,
  "flex-end": () => Yoga.ALIGN_FLEX_END,
  stretch: () => Yoga.ALIGN_STRETCH,
  baseline: () => Yoga.ALIGN_BASELINE,
};

export function createYogaNode(type) {
  if (type === "root" || type === "#text") return null;
  const y = Yoga.Node.create();
  switch (type) {
    case "vstack":
      y.setFlexDirection(Yoga.FLEX_DIRECTION_COLUMN);
      break;
    case "hstack":
      y.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
      break;
    case "grid":
      y.setDisplay(Yoga.DISPLAY_GRID);
      break;
    case "label":
      y.setHeight(INTRINSIC_HEIGHT.label.default);
      y.setFlexShrink(0);
      break;
    case "button":
      y.setHeight(INTRINSIC_HEIGHT.button);
      break;
    case "icon":
      y.setWidth(INTRINSIC_HEIGHT.icon);
      y.setHeight(INTRINSIC_HEIGHT.icon);
      y.setFlexShrink(0);
      break;
  }
  return y;
}

export function applyYogaProp(node, name, value) {
  const y = node.yoga;
  if (!y) return;
  switch (name) {
    case "padding":
      y.setPadding(Yoga.EDGE_ALL, value ?? 0);
      break;
    case "gap": {
      const v = typeof value === "string" ? parseGapString(value, "gap") : value;
      const gap = normalizeGap(v);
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
    case "cols":
      if (node.type === "grid") y.setGridTemplateColumns(tracksToYoga(value, "cols"));
      break;
    case "rows":
      if (node.type === "grid") y.setGridTemplateRows(tracksToYoga(value, "rows"));
      break;
    case "variant":
      if (node.type === "label") {
        const h = INTRINSIC_HEIGHT.label[value] ?? INTRINSIC_HEIGHT.label.default;
        y.setHeight(h);
      }
      break;
    case "size":
      if (node.type === "icon" && typeof value === "number") {
        y.setWidth(value);
        y.setHeight(value);
      }
      break;
    case "span":
      // Legacy: `span: N` → grid-column-start-span N. New code should
      // use `gridCol: { span: N }`.
      if (value > 1) y.setGridColumnStartSpan(value);
      break;
    case "gridCol":
      applyPlacement(y, "Column", value);
      break;
    case "gridRow":
      applyPlacement(y, "Row", value);
      break;
    case "alignSelf": {
      const lookup = ALIGN_SELF[value];
      if (lookup) y.setAlignSelf(lookup());
      break;
    }
    case "width":
      if (typeof value === "number") y.setWidth(value);
      break;
    case "height":
      if (typeof value === "number") y.setHeight(value);
      break;
    case "flexGrow":
      y.setFlexGrow(value ?? 0);
      break;
  }
}

// Grid auto-generates rows when not specified. Calc has Grid(cols: 4)
// with 19 buttons (5 rows). Without explicit rows the cells fall back
// to "auto" sizing which collapses them. We derive an implicit row
// count from the children's total grid-column span.
export function inferGridRows(node) {
  if (node.type !== "grid") return;
  if (node.props.rows) return; // user-set, leave alone
  // Use the *declared* cols width (number, array, or string-tracks).
  const cols =
    typeof node.props.cols === "number"
      ? node.props.cols
      : Array.isArray(node.props.cols)
        ? node.props.cols.length
        : typeof node.props.cols === "string"
          ? node.props.cols.split(/\s+/).length
          : 1;
  let totalSpan = 0;
  for (const c of node.children) {
    const span = c.props.span || (c.props.gridCol && c.props.gridCol.span) || 1;
    totalSpan += span;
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
