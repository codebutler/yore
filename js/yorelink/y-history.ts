// Named undo steps over a Y.UndoManager — the history a document window uses
// while a YoreLink session is live. A snapshot history (js/undo-history.ts)
// cannot run then: restoring a whole-document snapshot would clobber what the
// other peers did since. A Y.UndoManager undoes only this peer's own
// transactions (its tracked origins), leaving everyone else's edits in place.
//
// The surface matches the labeled snapshot history the History panel reads:
// record(label) names the step the next tracked transaction creates, the
// label travels with the step across undo and redo (on the stack item's
// `meta`), and timeline() / jumpTo(n) / subscribe() / clear(reason) behave
// as they do there. `sync()` is a no-op: the shared document is the baseline.
//
// Pure over the Yjs bundle (no DOM), so it runs under `bun test`.

import type { Y } from "../../vendor/yjs/yjs.mjs";

/** A step's name: a label, or a label with an icon. */
export type YHistoryLabel = string | { readonly label: string; readonly icon?: string };

export interface YHistoryStep {
  /** Stable while the step moves between the undo and redo sides. */
  readonly id: number;
  readonly label: string;
  readonly icon?: string;
}

/** The value the History panel renders — the same shape as the snapshot
 *  history's timeline(). */
export interface YHistoryTimeline {
  readonly steps: readonly YHistoryStep[];
  readonly position: number;
  readonly enabled: boolean;
  readonly reset: YHistoryStep | null;
  readonly dropped: number;
  readonly startedAt?: number;
}

/** Shown for a step recorded without a name (the snapshot history's too). */
export const UNLABELED_STEP = "Edit";

const META = "yore.history.step";
let nextStepId = 1;

function parts(label: YHistoryLabel | null | undefined): { label: string; icon?: string } | null {
  if (label == null) return null;
  if (typeof label === "string") return label ? { label } : null;
  return label.label ? label : null;
}

function stepOf(item: { meta: Map<unknown, unknown> }): YHistoryStep {
  const step = item.meta.get(META) as YHistoryStep | undefined;
  return step ?? { id: 0, label: UNLABELED_STEP };
}

export interface YHistory {
  /** Name the step the next tracked transaction records. */
  record(label?: YHistoryLabel): void;
  undo(): boolean;
  redo(): boolean;
  jumpTo(position: number): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  timeline(): YHistoryTimeline;
  subscribe(fn: () => void): () => void;
  /** Drop every step; `reason` says why where they now start. */
  clear(reason?: YHistoryLabel): void;
  sync(): void;
  /** Detach from the manager (the owner destroys the manager itself). */
  dispose(): void;
}

export function createYHistory(um: Y.UndoManager): YHistory {
  let pending: { label: string; icon?: string } | null = null;
  let reset: YHistoryStep | null = null;
  let startedAt = Date.now();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const fn of listeners) fn();
  };

  const onAdded = (event: { stackItem: { meta: Map<unknown, unknown> } }) => {
    // An undo/redo moves a step to the other stack as a NEW stack item: give
    // it the popped item's step so its name and id survive the move.
    if (um.undoing || um.redoing) {
      const from = um.currStackItem;
      if (from) event.stackItem.meta.set(META, stepOf(from));
    } else {
      event.stackItem.meta.set(META, {
        id: nextStepId++,
        label: pending?.label ?? UNLABELED_STEP,
        ...(pending?.icon ? { icon: pending.icon } : {}),
      });
      pending = null;
    }
    notify();
  };
  um.on("stack-item-added", onAdded);
  um.on("stack-item-popped", notify);
  um.on("stack-cleared", notify);

  function jump(position: number): boolean {
    const target = Math.max(0, Math.min(position, um.undoStack.length + um.redoStack.length));
    let moved = false;
    while (um.undoStack.length > target && um.undo()) moved = true;
    while (um.undoStack.length < target && um.redo()) moved = true;
    return moved;
  }

  return {
    record(label) {
      pending = parts(label);
    },
    undo: () => um.undo() !== null,
    redo: () => um.redo() !== null,
    jumpTo: jump,
    canUndo: () => um.canUndo(),
    canRedo: () => um.canRedo(),
    timeline: () => ({
      steps: [...um.undoStack, ...[...um.redoStack].reverse()].map(stepOf),
      position: um.undoStack.length,
      enabled: true,
      reset,
      dropped: 0,
      startedAt,
    }),
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    clear(reason) {
      um.clear();
      pending = null;
      startedAt = Date.now();
      const why = parts(reason);
      if (why) reset = { id: nextStepId++, ...why };
      notify();
    },
    sync() {},
    dispose() {
      um.off("stack-item-added", onAdded);
      um.off("stack-item-popped", notify);
      um.off("stack-cleared", notify);
      listeners.clear();
    },
  };
}
