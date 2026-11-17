// Drag and drop as pure rules — bun-tested, no DOM. drag-drop.ts keeps the
// one live drag and asks these what each pointer report means and which
// events it raises.
//
// The model: a draggable widget drags once it is pressed and moved a few
// pixels; DragStart tells it so (and may stop it). The innermost widget
// under the pointer that allows drops of this kind is the target: it hears
// DragOver ("enter" as the drag arrives, "over" as it moves, "leave" as it
// goes) and Drop when the button comes up over it. DragEnd tells the source
// how it went. Acceptance is declarative (allowDrop + dropFilter): nothing
// waits for a handler to answer, so a script's handler may run later.

import { requiredItem } from "../../std/array.ts";

/** What a widget that allows drops takes: anything, dragged widgets, or
 *  files dragged in from Filer or the desktop. */
export type DropFilter = "any" | "widgets" | "files";

/** What a drag carries: a dragged widget (with its data), or files. */
export type DragKind = "widgets" | "files";

export type DragState = "enter" | "over" | "leave";

/** How far (px) a press on a draggable widget moves before it drags — so a
 *  plain click stays a click (the renderer suppresses that click the same
 *  distance on). */
export const DRAG_THRESHOLD = 4;

export function pastThreshold(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) >= DRAG_THRESHOLD;
}

/** Whether a target with `filter` takes a drag of `kind`. */
export function takes(filter: DropFilter, kind: DragKind): boolean {
  return filter === "any" || filter === kind;
}

/** A widget that could take the drop: its box, and where it sits in the
 *  tree (the child index at each level from the window down). */
export interface DropCandidate<T> {
  readonly target: T;
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly path: readonly number[];
}

function inside(rect: DropCandidate<unknown>["rect"], x: number, y: number): boolean {
  return (
    x >= rect.left && y >= rect.top && x < rect.left + rect.width && y < rect.top + rect.height
  );
}

/** Tree order: a later sibling (and so its subtree) paints over an earlier
 *  one; a descendant is deeper than its ancestor. */
function comparePaths(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const left = requiredItem(a, i);
    const right = requiredItem(b, i);
    if (left !== right) return left - right;
  }
  return a.length - b.length;
}

/** The target under a point: of the candidates whose box holds it, the
 *  innermost — the one latest in tree order, which is the deepest of nested
 *  ones and the topmost of overlapping siblings. */
export function targetAt<T>(
  candidates: readonly DropCandidate<T>[],
  x: number,
  y: number,
): T | null {
  let best: DropCandidate<T> | null = null;
  for (const c of candidates)
    if (inside(c.rect, x, y) && (!best || comparePaths(c.path, best.path) > 0)) best = c;
  return best ? best.target : null;
}

/** One event a drag raises on a target. */
export type DragStep<T> =
  | { readonly event: "DragOver"; readonly target: T; readonly state: DragState }
  | { readonly event: "Drop"; readonly target: T };

/** The pointer moved from over `from` to over `to`. */
export function dragMoveSteps<T>(from: T | null, to: T | null): DragStep<T>[] {
  if (from === to) return to === null ? [] : [{ event: "DragOver", target: to, state: "over" }];
  const steps: DragStep<T>[] = [];
  if (from !== null) steps.push({ event: "DragOver", target: from, state: "leave" });
  if (to !== null) steps.push({ event: "DragOver", target: to, state: "enter" });
  return steps;
}

/** The drag ends over `target`: dropped there (Drop), or cancelled (it
 *  leaves). DragEnd on the source follows either way. */
export function dragEndSteps<T>(target: T | null, drop: boolean): DragStep<T>[] {
  if (target === null) return [];
  return drop ? [{ event: "Drop", target }] : [{ event: "DragOver", target, state: "leave" }];
}
