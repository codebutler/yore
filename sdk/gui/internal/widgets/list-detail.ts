// Retained ListDetail widget (#950).

import type { Color } from "../../../std/color.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Box } from "./box.ts";
import { ListView } from "./list-view.ts";
import { Sidebar } from "./sidebar.ts";
import { SplitView, type SplitViewOptions } from "./split-view.ts";
import { Tree } from "./tree.ts";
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

function findSelectionWidgets(
  root: WidgetNode,
  out: Array<ListView | Tree | Sidebar> = [],
): Array<ListView | Tree | Sidebar> {
  if (root instanceof ListView || root instanceof Tree || root instanceof Sidebar) {
    out.push(root);
    return out;
  }
  for (const child of root.childNodes) findSelectionWidgets(child, out);
  return out;
}

/**
 * Calls `pick` whenever the user picks a row in a list, tree or sidebar
 * under `root` (a sidebar's pick of the row already picked included): on a
 * phone, a pick goes to what it opens. `wired` keeps a control from being
 * wired twice when its tree is scanned again. With `leavesOnly`, a tree's
 * branch is not a pick (it opens in place): a navigation tree in a dock
 * panel (Help's Contents) is browsed before anything is opened, where a
 * list split's master tree (a registry's keys) shows each branch's detail.
 */
export function wirePicks(
  root: WidgetNode,
  wired: WeakSet<WidgetNode>,
  pick: () => void,
  leavesOnly = false,
): number {
  let count = 0;
  for (const control of findSelectionWidgets(root)) {
    if (wired.has(control)) continue;
    wired.add(control);
    count++;
    if (control instanceof ListView || control instanceof Sidebar) control.onChange(pick);
    else
      control.onSelect((_id, kind) => {
        if (!leavesOnly || kind === "leaf") pick();
      });
  }
  return count;
}

// On narrow viewports (`compactBelowPx`, default 520px), defaults to single-pane
// master → detail drill-down (`mobileBehavior: "drill"`): choosing an entry
// opens the detail pane at full width with a `‹ Back` touch header bar.
/**
 * A master/detail split: a list pane and a detail pane with a draggable divider, each with an optional header band.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Text
 * import "gui/layout" for ListDetail
 * var md = ListDetail.new(Text.new("list"), Text.new("detail"), {"defaultPx": 200})
 * ```
 *
 * @wren-control icon=library size=320x200 min=60x40
 * @wren-category Layout
 */
export class ListDetail extends SplitView {
  /** The list (under its header, if it has one). */
  readonly list: Widget;
  /** The detail (under its header, if it has one). */
  readonly detail: Widget;
  readonly #wired = new WeakSet<WidgetNode>();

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

    super(listPane, detailPane, { mode: "px", mobileBehavior: "drill", ...splitOptions });
    this.list = list;
    this.detail = detail;
    this.#wireDrill(list);
    this.afterMount(() => {
      this.#wireDrill(list);
    });
  }

  /** @internal Shows the list pane in compact drill-down mode. */
  _showList(): this {
    this._setCompactPane("a");
    return this;
  }

  /** @internal Shows the detail pane in compact drill-down mode (with its `‹ Back` bar). */
  _showDetail(): this {
    this._setCompactPane("b");
    return this;
  }

  /** @internal Which pane is active in compact drill-down mode (`"list"` or `"detail"`). */
  _activeCompactPane(): "list" | "detail" {
    return this._getCompactPane() === "b" ? "detail" : "list";
  }

  #wireDrill(list: Widget): void {
    const drill = () => {
      if (this._isCompact()) this._showDetail();
    };
    wirePicks(list, this.#wired, drill);
    // A press inside the list drills too: picking the row already picked
    // changes nothing, and a designed form places its list after this runs.
    if (!this.#wired.has(list)) {
      this.#wired.add(list);
      widgetKernel(list).onPressEvent((event) => {
        if (event.button === 0 && event.id !== list.id) drill();
      });
    }
  }
}
