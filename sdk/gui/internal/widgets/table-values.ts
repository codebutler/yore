import { plainEqual } from "../../../platform/renderer/plain-equal.ts";
// Authored table preferences stay in the toolkit. Renderers see only grids,
// padding, and edge strokes; these maps never cross the boundary.
import type { Length, LayoutState, PaintState } from "../../../platform/renderer/types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
export const cellWidths = new WeakMap<WidgetNode, Length | undefined>();
export const tableLayouts = new WeakMap<WidgetNode, Partial<LayoutState>>();
export const tablePaints = new WeakMap<WidgetNode, Partial<PaintState>>();
const projecting = new WeakSet<WidgetNode>();
export function projectTable(
  node: WidgetNode,
  layout: Partial<LayoutState>,
  paint?: Partial<PaintState>,
): void {
  projecting.add(node);
  try {
    const state = widgetKernel(node).state;
    if (
      Object.entries(layout).some(
        ([key, value]) => !plainEqual(state.layout[key as keyof LayoutState], value),
      )
    )
      widgetKernel(node).layout(layout);
    if (
      paint &&
      Object.entries(paint).some(
        ([key, value]) => !plainEqual(state.paint[key as keyof PaintState], value),
      )
    )
      widgetKernel(node).paint(paint);
  } finally {
    projecting.delete(node);
  }
}
export function cellLayout(node: WidgetNode, changes: Partial<LayoutState>): Partial<LayoutState> {
  if (projecting.has(node)) return changes;
  tableLayouts.set(node, { ...tableLayouts.get(node), ...changes });
  if ("width" in changes) {
    cellWidths.set(node, changes.width);
    return { ...changes, width: { unit: "auto" } };
  }
  if (
    changes.lineAlign === "top" ||
    changes.lineAlign === "middle" ||
    changes.lineAlign === "bottom"
  )
    return { ...changes, verticalAlignment: changes.lineAlign };
  return changes;
}
export function tablePaint(node: WidgetNode, changes: Partial<PaintState>): Partial<PaintState> {
  if (projecting.has(node)) return changes;
  tablePaints.set(node, { ...tablePaints.get(node), ...changes });
  const {
    border: _border,
    borderTop: _top,
    borderRight: _right,
    borderBottom: _bottom,
    borderLeft: _left,
    ...rest
  } = changes;
  return rest;
}
