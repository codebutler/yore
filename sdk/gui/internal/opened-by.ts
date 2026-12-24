// Who opened a popup. A popup that a question about permission opened itself (a
// list in it, a hint on its button) lies over that question; every other one
// stays under it (Z_LAYERS.asked). Only toolkit widgets say so, and each names
// itself: a popup nobody is named for lies under the question.

import type { WidgetNode } from "../widget-kernel.ts";
import { Z_LAYERS } from "../../platform/z-bands.ts";
import { systemLayer } from "./system-layer.ts";

interface OpenPopup {
  readonly opener: WidgetNode;
  /** Where it lies when no question opened it. */
  readonly z: number;
}

const popups = new Map<WidgetNode, OpenPopup>();
/** The question that can be answered now, in each environment. */
const asked = new WeakSet<WidgetNode>();

/** Whether `node` is in the question that is asked now, or in a popup that
 *  leads back to it. */
export function isInAsked(node: WidgetNode): boolean {
  for (let at: WidgetNode | null | undefined = node; at; at = at.parent ?? popups.get(at)?.opener)
    if (asked.has(at)) return true;
  return false;
}

/** The popups' own order, from the lowest of their bands up. */
const overAsked = (z: number) => Z_LAYERS.asked + 10 + Math.max(0, z - Z_LAYERS.dialog);

function lay(popup: WidgetNode, { z }: OpenPopup): void {
  systemLayer(popup, isInAsked(popup) ? overAsked(z) : z);
}

/** `popup`, which lies at `z`, was opened by `opener`. Said before it mounts. */
export function openedBy(popup: WidgetNode, opener: WidgetNode, z: number): void {
  const opened = { opener, z };
  popups.set(popup, opened);
  popup.own(() => popups.delete(popup));
  lay(popup, opened);
}

/** `question` can be answered now, or no longer: its popups go along. */
export function setAsked(question: WidgetNode, on: boolean): void {
  if (asked.has(question) === on) return;
  if (on) asked.add(question);
  else asked.delete(question);
  for (const [popup, opened] of popups) lay(popup, opened);
}
