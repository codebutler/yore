// A Row's or Column's flow box, and a flowed control's host in it — the
// toolkit's row/column layout (layout.ts decides the sizes). Shared by the
// run window (run-view.ts) and the printed form image (print-view.ts); the
// designer gets the same layout from DesignSurface's flow mode.

import { Box } from "../../../sdk/gui/toolkit.ts";
import type { PropValue } from "./controls/types.ts";
import { flexOf, type FlowProps } from "./layout.ts";

/** Put `flow` onto a box (a new layer, or one already on screen). */
export function applyFlow(layer: Box, flow: FlowProps): Box {
  return (flow.direction === "row" ? layer.flexRow() : layer.flexCol())
    .items(flow.align)
    .justify(flow.justify)
    .gap(flow.gap)
    .p(flow.padding);
}

/** The box a Row/Column's controls flow in, filling it. */
export function flowLayer(flow: FlowProps): Box {
  return applyFlow(new Box().absolute().inset(0).boxBorder(), flow);
}

/** A flowed control's host: in the flow, sized by its Sizing. */
export function flowHost(
  host: Box,
  rect: { readonly width: number; readonly height: number },
  props: Readonly<Record<string, PropValue>>,
  flow: FlowProps,
): Box {
  const { grow, stretch } = flexOf(props, flow);
  const row = flow.direction === "row";
  host.relative().left("auto").top("auto").minW(0).minH(0);
  if (grow > 0) host.grow(grow);
  else host.flexNone();
  host.alignSelf(stretch ? "stretch" : "auto");
  const main = grow > 0 ? "auto" : row ? rect.width : rect.height;
  const cross = stretch ? "auto" : row ? rect.height : rect.width;
  return row ? host.w(main).h(cross) : host.w(cross).h(main);
}
