// Pick sources: the widgets whose picks open something (#2924 follow-ups).
//
// On a phone, a pane shows at a time: a ListDetail's list, a DockLayout's
// panel. Picking something there should show what it opens, so the layout
// listens to each pick source it holds. Which widgets are pick sources, and
// which of their presses are picks, is each widget's own declaration, made
// once in its constructor: a list's row, a sidebar's row, a tool palette's
// tool, a tree's row that opens (not one whose check box is a setting).
// The layouts never name a widget.

import type { WidgetNode } from "../widget-kernel.ts";

/** One pick: `branch` when it opens in place (a tree's folder), which a
 *  layout that browses before it opens (a dock panel) does not follow. */
export interface OpeningPick {
  readonly branch: boolean;
}

/** Subscribes `listener` to the widget's picks. */
export type PickSubscribe = (listener: (pick: OpeningPick) => void) => void;

const sources = new WeakMap<WidgetNode, PickSubscribe>();

/** Declares `widget` a pick source: `subscribe` adds a listener that runs
 *  after each pick the user makes there. */
export function declarePickSource(widget: WidgetNode, subscribe: PickSubscribe): void {
  sources.set(widget, subscribe);
}

/** The pick sources at or under `root`, outermost first (a pick source's own
 *  children are not searched: its rows are its own). */
export function pickSourcesUnder(
  root: WidgetNode,
  out: Array<[WidgetNode, PickSubscribe]> = [],
): Array<[WidgetNode, PickSubscribe]> {
  const subscribe = sources.get(root);
  if (subscribe) {
    out.push([root, subscribe]);
    return out;
  }
  for (const child of root.childNodes) pickSourcesUnder(child, out);
  return out;
}
