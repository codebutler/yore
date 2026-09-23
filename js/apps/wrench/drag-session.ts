// Drag and drop (F17) as pure rules — bun-tested, no DOM. runtime.ts keeps
// the one live session and asks these what each pointer report means and
// which DragOver / DragDrop events it raises.
//
// VB6's model: a control drags (DragMode Automatic, or its Drag method in
// Manual) and an outline of it — or its DragIcon — follows the pointer. The
// control under the pointer hears DragOver with a state (enter as the drag
// arrives, over as it moves, leave as it goes); the one under the release
// hears DragDrop. A target is a control id, "" for the form's own
// background, or null when the pointer is off the form.

export type DragTarget = string | null;
export type DragState = "enter" | "over" | "leave";
export type DragAction = "begin" | "end" | "cancel";

/** One event a drag raises, on `target` (a control id, or "" = the form). */
export type DragStep =
  | { readonly event: "DragOver"; readonly target: string; readonly state: DragState }
  | { readonly event: "DragDrop"; readonly target: string };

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

/** The drag ends over `target`: dropped (DragDrop) or cancelled (it leaves). */
export function dragEndSteps(target: DragTarget, drop: boolean): DragStep[] {
  if (target === null) return [];
  return drop ? [{ event: "DragDrop", target }] : [{ event: "DragOver", target, state: "leave" }];
}

/** What a pointer report means to a drag that the pointer reports drive (a
 *  Manual drag(); an Automatic one has the kernel's captured stream).
 *  `held`: a button was down when it began, so letting go drops it; else
 *  the next click's release does. */
export function pointerDragAction(
  held: boolean,
  phase: "down" | "move" | "up",
  buttons: number,
): "move" | "drop" | "cancel" | "none" {
  if (phase === "up") return "drop";
  if (phase === "down") return "none";
  // The button came up somewhere the form could not see (off its window).
  return held && buttons === 0 ? "cancel" : "move";
}

/** drag(action)'s argument: none means begin. Throws a readable error. */
export function dragActionOf(name: string, value: unknown): DragAction {
  if (value === undefined || value === null) return "begin";
  if (value === "begin" || value === "end" || value === "cancel") return value;
  throw new Error(`${name}.drag takes Drag.begin, Drag.end or Drag.cancel.`);
}

/** Where the ghost goes for a pointer at `at`: an outline keeps the spot the
 *  control was held by; a DragIcon is centred on the pointer. */
export function ghostOrigin(
  at: { readonly x: number; readonly y: number },
  grab: { readonly x: number; readonly y: number },
  size: { readonly width: number; readonly height: number },
  icon: boolean,
): { left: number; top: number } {
  return icon
    ? { left: at.x - size.width / 2, top: at.y - size.height / 2 }
    : { left: at.x - grab.x, top: at.y - grab.y };
}
