// A flowing container's layout — the one rule Wrench's designer
// (DesignSurface's flow layers) and its run window (the runtime's flow host)
// both apply, so a Box's rows, columns and Row Sizes cannot be laid out one
// way on the canvas and another way when the form runs.
//
// Row Sizes are explicit `fr` tracks; rows past them are the grid's
// implicit rows, sized by their content (CSS grid's `grid-auto-rows: auto`,
// which both renderers realize).

import type { DesignFlow } from "../design-surface-geom.ts";
import { frTracksOrNone } from "./grid-tracks.ts";
import type { Widget } from "./widgets/widget.ts";

/** Lays `layer`'s children out as `flow` says: a row, a column, or a grid of
 *  `columns` columns whose first rows take the Row Sizes' shares. */
export function applyFlowLayout<W extends Widget>(layer: W, flow: DesignFlow): W {
  const flowed =
    flow.direction === "grid"
      ? layer.gridCols(flow.columns ?? 1)
      : flow.direction === "row"
        ? layer.flexRow()
        : layer.flexCol();
  return flowed
    .gridRows(flowRowTracks(flow))
    .items(flow.align)
    .justify(flow.justify)
    .gap(flow.gap)
    .p(flow.padding);
}

/** The explicit row tracks of `flow`: its Row Sizes in a grid, none
 *  otherwise (and none for a value that is not a Row Sizes value). */
export function flowRowTracks(flow: DesignFlow) {
  return flow.direction === "grid" && flow.rowSizes ? frTracksOrNone(flow.rowSizes) : [];
}
