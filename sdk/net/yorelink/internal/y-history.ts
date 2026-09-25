// Named undo steps over a Y.UndoManager — the history a document window uses
// while a YoreLink session is live. A snapshot history (sdk/lib/history.ts)
// cannot run then: restoring a whole-document snapshot would clobber what the
// other peers did since. A Y.UndoManager undoes only this peer's own
// transactions (its tracked origins), leaving everyone else's edits in place.
//
// The surface matches sdk/lib/history.ts's labeled history, which the History
// panel (sdk/system/documents/internal/document-history.ts) reads through setWindowHistory:
// record(label) names the step the next tracked transaction creates, the
// label travels with the step across undo and redo (on the stack item's
// `meta`), and timeline() / jumpTo(n) / subscribe() / clear(reason) behave
// as they do there. `sync()` is a no-op: the shared document is the baseline.
//
// Pure over the Yjs bundle (no DOM), so it runs under `bun test`.

import type { Y } from "../../../../vendor/yjs/yjs.mjs";
import {
  UNLABELED_HISTORY_STEP,
  historyLabelParts,
  type HistoryLabel,
  type HistoryTimeline,
  type HistoryTimelineStep,
} from "../../../gui/internal/history-timeline.ts";

const META = "yore.history.step";
// Step ids never collide with the snapshot history's (both only grow; this
// counter starts far above anything a session reaches there).
let nextStepId = 1_000_000_000;

function stepOf(item: { meta: Map<unknown, unknown> }): HistoryTimelineStep {
  const step = item.meta.get(META) as HistoryTimelineStep | undefined;
  return step ?? { id: 0, label: UNLABELED_HISTORY_STEP };
}

export interface YHistory {
  /** Name the step the next tracked transaction records. */
  record(label?: HistoryLabel): void;
  undo(): boolean;
  redo(): boolean;
  jumpTo(position: number): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  timeline(): HistoryTimeline;
  subscribe(fn: () => void): () => void;
  /** Drop every step; `reason` says why where they now start. */
  clear(reason?: HistoryLabel): void;
  sync(): void;
  /** Detach from the manager (the owner destroys the manager itself). */
  dispose(): void;
}

export function createYHistory(
  um: Y.UndoManager,
  opts: {
    /** What an unnamed step is called (a code editor's keystrokes: "Typing"). */
    readonly defaultLabel?: string;
  } = {},
): YHistory {
  const unnamed = opts.defaultLabel ?? UNLABELED_HISTORY_STEP;
  let pending: { readonly label: string; readonly icon?: string } | null = null;
  let reset: HistoryTimelineStep | null = null;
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
        label: pending?.label ?? unnamed,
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
      pending = historyLabelParts(label);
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
      const why = historyLabelParts(reason);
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
