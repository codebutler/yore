// A flowing Box's flow box, and how a placed control is sized — the
// toolkit's row/column layout and per-axis sizing (layout.ts decides the
// modes). Shared by the run window (run-view.ts) and the printed form image
// (print-view.ts); the designer gets the same layout from DesignSurface.

import { Box, type Widget } from "../../gui/toolkit.ts";
import type { PropValue } from "./controls/types.ts";
import { hostSizing, placedSizing, type ControlModes, type FlowProps } from "./layout.ts";
import { frTracksOrNone } from "../../gui/internal/grid-tracks.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";

/** Put `flow` onto a box (a new layer, or one already on screen). */
export function applyFlow<W extends Widget>(layer: W, flow: FlowProps): W {
  const flowed =
    flow.direction === "grid"
      ? layer.gridCols(flow.columns)
      : flow.direction === "row"
        ? layer.flexRow()
        : layer.flexCol();
  return flowed
    .gridRows(flow.direction === "grid" && flow.rowSizes ? frTracksOrNone(flow.rowSizes) : [])
    .items(flow.align)
    .justify(flow.justify)
    .gap(flow.gap)
    .p(flow.padding);
}

/** The box a flowing Box's controls flow in (the control's `content`).
 *  It is in flow inside the control (a column), filling it — or, when the
 *  control Hugs, sizing it to the controls (the toolkit turns Fill into Hug
 *  there). The control's own face is drawn behind it. */
export function flowLayer(): Box {
  return new Box().relative().boxBorder().widthSizing("fill").heightSizing("fill");
}

/** A control in a Row or Box: in the flow, sized per axis. */
export function flowHost(
  widget: Widget,
  size: { readonly width: number; readonly height: number },
  modes: ControlModes,
): Widget {
  return widgetKernel(
    widget.relative().left("auto").top("auto").right("auto").bottom("auto"),
  ).sizing(hostSizing(modes, size));
}

/** A control in a grid Box: the columns it spans (a stored Column Span). Yoga
 *  refuses anything but a whole number of at least one, so that is one. */
export function gridSpan(widget: Widget, span: PropValue): Widget {
  const n = typeof span === "number" && Number.isInteger(span) && span > 1 ? span : 1;
  return widget.colSpan(n);
}

/** A placed control at its rectangle: Fixed and Fill axes at the
 *  rectangle's size (anchors stretch a Fill one), Hug to its content. */
export function placedHost(
  widget: Widget,
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  modes: ControlModes,
): Widget {
  return widgetKernel(widget.absolute().right("auto").bottom("auto").move(rect.x, rect.y)).sizing(
    placedSizing(modes, rect),
  );
}
