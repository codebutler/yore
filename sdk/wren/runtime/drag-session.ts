// Drag and drop (F17) as pure rules — bun-tested, no DOM. runtime.ts keeps
// the one live drag and asks these what each pointer report means and which
// events it raises.
//
// The model: a `draggable` control drags once it is pressed and moved a few
// pixels; its DragStart says what the drag carries (e.data). The control
// under the pointer whose `allowDrop` is on — else the form, when its own
// is — is the target: it hears DragOver ("enter" as the drag arrives, "over"
// as it moves, "leave" as it goes) and can refuse, and Drop when the button
// comes up over it. DragEnd tells the source how it went. A target is a
// control id, "" for the form, or null for nothing that takes drops.

export type DragTarget = string | null;
export type DragState = "enter" | "over" | "leave";

/** One event a drag raises on a target (a control id, or "" = the form). */
export type DragStep =
  | { readonly event: "DragOver"; readonly target: string; readonly state: DragState }
  | { readonly event: "Drop"; readonly target: string };

/** How far (px) a press on a draggable control moves before it drags — so a
 *  plain click stays a click. */
export const DRAG_THRESHOLD = 4;

export function pastThreshold(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) >= DRAG_THRESHOLD;
}

/** The target under the pointer: the first of `chain` (the controls under
 *  it, innermost first, then "" for the form) that allows drops. */
export function dropTargetOf(
  chain: readonly string[],
  allows: (id: string) => boolean,
): DragTarget {
  return chain.find(allows) ?? null;
}

/** The control a press drags: the one pressed, or the nearest container
 *  around it that is draggable. */
export function dragSourceOf(
  pressed: string,
  parentOf: (id: string) => string | null,
  draggable: (id: string) => boolean,
): string | null {
  for (let id: string | null = pressed; id !== null; id = parentOf(id))
    if (draggable(id)) return id;
  return null;
}

/** The pointer moved from over `from` to over `to`. */
export function dragMoveSteps(from: DragTarget, to: DragTarget): DragStep[] {
  if (from === to) return to === null ? [] : [{ event: "DragOver", target: to, state: "over" }];
  const steps: DragStep[] = [];
  if (from !== null) steps.push({ event: "DragOver", target: from, state: "leave" });
  if (to !== null) steps.push({ event: "DragOver", target: to, state: "enter" });
  return steps;
}

/** The drag starts over `target`. */
export function dragBeginSteps(target: DragTarget): DragStep[] {
  return target === null ? [] : [{ event: "DragOver", target, state: "enter" }];
}

/** The drag ends over `target`: dropped there (Drop), or cancelled (it
 *  leaves). DragEnd on the source follows either way. */
export function dragEndSteps(target: DragTarget, drop: boolean): DragStep[] {
  if (target === null) return [];
  return drop ? [{ event: "Drop", target }] : [{ event: "DragOver", target, state: "leave" }];
}

/** A pointer report while a drag runs: letting go drops; a move with no
 *  button down means it was let go where the form could not see (off its
 *  window), which cancels. */
export function pointerDragAction(
  phase: "down" | "move" | "up",
  buttons: number,
): "move" | "drop" | "cancel" | "none" {
  if (phase === "up") return "drop";
  if (phase === "down") return "none";
  return buttons === 0 ? "cancel" : "move";
}

/** Where the drag outline goes for a pointer at `at`: it keeps the spot the
 *  control was held by. */
export function ghostOrigin(
  at: { readonly x: number; readonly y: number },
  grab: { readonly x: number; readonly y: number },
): { left: number; top: number } {
  return { left: at.x - grab.x, top: at.y - grab.y };
}
