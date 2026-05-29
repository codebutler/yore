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
// so column spans (calc's "0" button) work natively.

import Yoga from "yoga-grid";

export { Yoga };

const FR = (v) => ({ type: Yoga.GRID_TRACK_TYPE_FR, value: v });
const trackList = (cols) => Array.from({ length: cols }, () => FR(1));

// Intrinsic heights for leaf widgets. Same numbers our hand-rolled
// layout.js used — text measurement via ctx.measureText is a follow-up.
const INTRINSIC_HEIGHT = {
  label: { display: 45, default: 18 },
  button: 36,
};

// Called for each new widget node by the renderer's createElement.
// Allocates a Yoga.Node and applies tag-specific defaults.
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
  }
  return y;
}

// Called by renderer.setProperty for every property change. Updates the
// Yoga node based on the widget's type + the property being set.
//
// Properties we honor:
//   universal:  padding, gap
//   grid only:  cols, rows
//   label only: variant (changes intrinsic height — display=45, else=18)
//   button:     span (on the grid child — sets grid-column-span)
//   any:        width, height (explicit sizing)
//   container:  flexGrow (pass-through)
export function applyYogaProp(node, name, value) {
  const y = node.yoga;
  if (!y) return;
  switch (name) {
    case "padding":
      y.setPadding(Yoga.EDGE_ALL, value ?? 0);
      break;
    case "gap":
      y.setGap(Yoga.GUTTER_ALL, value ?? 0);
      break;
    case "cols":
      if (node.type === "grid") y.setGridTemplateColumns(trackList(value || 1));
      break;
    case "rows":
      if (node.type === "grid") y.setGridTemplateRows(trackList(value || 1));
      break;
    case "variant":
      if (node.type === "label") {
        const h = INTRINSIC_HEIGHT.label[value] ?? INTRINSIC_HEIGHT.label.default;
        y.setHeight(h);
      }
      break;
    case "span":
      if (node.type === "button" && value > 1) y.setGridColumnStartSpan(value);
      break;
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
// to "auto" sizing which collapses them. For now we look at the
// parent's children count and derive row count when the user didn't
// pass `rows`. Called from renderer.insertNode after each child append.
export function inferGridRows(node) {
  if (node.type !== "grid") return;
  if (node.props.rows) return; // user-set, leave alone
  const cols = node.props.cols || 1;
  let totalSpan = 0;
  for (const c of node.children) totalSpan += c.props.span || 1;
  const rows = Math.max(1, Math.ceil(totalSpan / cols));
  node.yoga.setGridTemplateRows(trackList(rows));
}

// Insert + remove keep the Yoga tree in lockstep with the widget tree.
// The `idx` parameter is the position in the parent's children array
// (Yoga also accepts indexed insertion).
export function attachYogaChild(parent, child, idx) {
  if (parent.yoga && child.yoga) parent.yoga.insertChild(child.yoga, idx);
}

export function detachYogaChild(parent, child) {
  if (parent.yoga && child.yoga) parent.yoga.removeChild(child.yoga);
}

// Recursively free a Yoga node and its descendants. Called when the
// renderer removes a subtree. Wasm memory must be returned to avoid
// leaks across app open/close cycles.
export function freeYogaTree(node) {
  if (!node.yoga) return;
  for (const c of node.children) freeYogaTree(c);
  // Wrapper's freeRecursive() handles child detachment + free.
  node.yoga.freeRecursive();
  node.yoga = null;
}

// Apply computed layout (after root.yoga.calculateLayout) to widget
// nodes. Walks the tree converting Yoga's relative coords into the
// absolute coords paint.js expects.
export function applyComputedLayout(node, ox = 0, oy = 0) {
  if (!node.yoga) {
    // Root has no yoga — propagate to children with zero offset.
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
