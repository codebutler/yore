// Retained ListDetail widget (#950).

import type { Color } from "../../../std/color.ts";
import { Box } from "./box.ts";
import { SplitView, type SplitViewOptions } from "./split-view.ts";
import { Widget } from "./widget.ts";

/** A master/detail split's options: the split's, plus pane headers and a tint. */
export interface ListDetailOptions extends SplitViewOptions {
  /** A header band over the list pane. */
  readonly listHeader?: Widget;
  /** A header band over the detail pane. */
  readonly detailHeader?: Widget;
  /** Tint the detail pane. Untinted by default — every caller was porting a
   *  classic detail pane that painted no background of its own, so the tint
   *  is opt-in rather than something to switch off. */
  readonly detailBg?: Color;
}

export type ListDetailOpts = ListDetailOptions;

/**
 * A master/detail split: a list pane and a detail pane with a draggable divider, each with an optional header band.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for ListDetail, Text
 * var md = ListDetail.new(Text.new("list"), Text.new("detail"), {"defaultPx": 200})
 * ```
 *
 * @wren-control icon=library size=320x200 min=60x40 omit=flow,gridColumns
 * @wren-category Layout
 */
export class ListDetail extends SplitView {
  /** The list (under its header, if it has one). */
  readonly list: Widget;
  /** The detail (under its header, if it has one). */
  readonly detail: Widget;

  /**
   * Makes the split of `list` beside `detail`.
   *
   * @wren-slot list list List
   * @wren-slot detail detail Detail
   */
  constructor(list: Widget = new Box(), detail: Widget = new Box(), opts: ListDetailOptions = {}) {
    const { listHeader, detailHeader, detailBg, ...splitOptions } = opts;
    const listPane = new Box().flexCol().minW(0).minH(0).grow();
    if (listHeader) listPane.child(listHeader);
    listPane.child(list.grow().minH(0));

    const detailPane = new Box().flexCol().minW(0).minH(0).grow();
    if (detailBg) detailPane.background(detailBg);
    if (detailHeader) detailPane.child(detailHeader);
    detailPane.child(detail.grow().minH(0));

    super(listPane, detailPane, { mode: "px", ...splitOptions });
    this.list = list;
    this.detail = detail;
  }
}
