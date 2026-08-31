// Retained ListDetail widget (#950).

import type { ThemeColor } from "../../platform/renderer/types.ts";
import { RBox } from "./box.ts";
import { RSplitView, type RSplitViewOptions } from "./split-view.ts";
import { RWidget, rAccent } from "./widget.ts";

export interface RListDetailOptions extends RSplitViewOptions {
  readonly listHeader?: RWidget;
  readonly detailHeader?: RWidget;
  readonly detailBg?: ThemeColor | "none";
}

export type ListDetailOpts = RListDetailOptions;

/** Resizable master/detail composition with optional pane headers and the
 *  standard detail tint. Both caller widgets retain identity inside stable
 *  pane wrappers. */
export class RListDetail extends RSplitView {
  constructor(list: RWidget, detail: RWidget, opts: RListDetailOptions = {}) {
    const { listHeader, detailHeader, detailBg, ...splitOptions } = opts;
    const listPane = new RBox().flexCol().minW(0).minH(0).grow();
    if (listHeader) listPane.child(listHeader);
    listPane.child(list.grow().minH(0));

    const detailPane = new RBox().flexCol().minW(0).minH(0).grow();
    if (detailBg !== "none") detailPane.bg(detailBg ?? rAccent(0.04));
    if (detailHeader) detailPane.child(detailHeader);
    detailPane.child(detail.grow().minH(0));

    super(listPane, detailPane, { mode: "ratio", defaultRatio: 0.35, ...splitOptions });
  }
}
