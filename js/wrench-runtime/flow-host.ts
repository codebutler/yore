// A Row's or Column's flow box, and how a control's host is sized — the
// toolkit's row/column layout and per-axis sizing (layout.ts decides the
// modes). Shared by the run window (run-view.ts) and the printed form image
// (print-view.ts); the designer gets the same layout from DesignSurface.

import { Box } from "../../sdk/gui/toolkit.ts";
import { hostSizing, placedSizing, type ControlModes, type FlowProps } from "./layout.ts";

/** Put `flow` onto a box (a new layer, or one already on screen). */
export function applyFlow(layer: Box, flow: FlowProps): Box {
  return (flow.direction === "row" ? layer.flexRow() : layer.flexCol())
    .items(flow.align)
    .justify(flow.justify)
    .gap(flow.gap)
    .p(flow.padding);
}

/** The box a Row's or Column's controls flow in. It is in flow inside the
 *  container's host (a column), filling it — or, when the container Hugs,
 *  sizing it to the controls (the toolkit turns Fill into Hug there). The
 *  container's own face is drawn behind it. */
export function flowLayer(flow: FlowProps): Box {
  return applyFlow(new Box().relative().boxBorder().widthSizing("fill").heightSizing("fill"), flow);
}

/** A flowed control's host: in the flow, sized per axis. */
export function flowHost(
  host: Box,
  size: { readonly width: number; readonly height: number },
  modes: ControlModes,
): Box {
  return host.relative().left("auto").top("auto").sizing(hostSizing(modes, size));
}

/** A placed control's host at its rectangle: Fixed and Fill axes at the
 *  rectangle's size (anchors stretch a Fill one), Hug to its content. */
export function placedHost(
  host: Box,
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  modes: ControlModes,
): Box {
  return host.absolute().left(rect.x).top(rect.y).sizing(placedSizing(modes, rect));
}
