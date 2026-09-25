// Retained ListDetail widget (#950).

import type { ThemeColor } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { SplitView, type SplitViewOptions } from "./split-view.ts";
import { Widget } from "./widget.ts";

export interface ListDetailOptions extends SplitViewOptions {
  readonly listHeader?: Widget;
  readonly detailHeader?: Widget;
  /** Tint the detail pane. Untinted by default — every caller was porting a
   *  classic detail pane that painted no background of its own, so the tint
   *  is opt-in rather than something to switch off. */
  readonly detailBg?: ThemeColor;
}

export type ListDetailOpts = ListDetailOptions;

/** Resizable master/detail composition with optional pane headers. Both
 *  caller widgets retain identity inside stable pane wrappers.
 *
 *  Defaults follow the five callers: a pixel-width detail rail, untinted.
 *  `mode: "ratio"` still works and is the right choice when neither pane is
 *  a rail. */
export class ListDetail extends SplitView {
  constructor(list: Widget, detail: Widget, opts: ListDetailOptions = {}) {
    const { listHeader, detailHeader, detailBg, ...splitOptions } = opts;
    const listPane = new Box().flexCol().minW(0).minH(0).grow();
    if (listHeader) listPane.child(listHeader);
    listPane.child(list.grow().minH(0));

    const detailPane = new Box().flexCol().minW(0).minH(0).grow();
    if (detailBg) detailPane.bg(detailBg);
    if (detailHeader) detailPane.child(detailHeader);
    detailPane.child(detail.grow().minH(0));

    super(listPane, detailPane, { mode: "px", ...splitOptions });
  }
}
