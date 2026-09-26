// Retained ListDetail widget (#950).

import type { ThemeColor } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { SplitView, type SplitViewOptions } from "./split-view.ts";
import { Widget, accentColor } from "./widget.ts";

export interface ListDetailOptions extends SplitViewOptions {
  readonly listHeader?: Widget;
  readonly detailHeader?: Widget;
  readonly detailBg?: ThemeColor | "none";
}

export type ListDetailOpts = ListDetailOptions;

/** Resizable master/detail composition with optional pane headers and the
 *  standard detail tint. Both caller widgets retain identity inside stable
 *  pane wrappers. */
export class ListDetail extends SplitView {
  constructor(list: Widget, detail: Widget, opts: ListDetailOptions = {}) {
    const { listHeader, detailHeader, detailBg, ...splitOptions } = opts;
    const listPane = new Box().flexCol().minW(0).minH(0).grow();
    if (listHeader) listPane.child(listHeader);
    listPane.child(list.grow().minH(0));

    const detailPane = new Box().flexCol().minW(0).minH(0).grow();
    if (detailBg !== "none") detailPane.bg(detailBg ?? accentColor(0.04));
    if (detailHeader) detailPane.child(detailHeader);
    detailPane.child(detail.grow().minH(0));

    super(listPane, detailPane, { mode: "ratio", defaultRatio: 0.35, ...splitOptions });
  }
}
