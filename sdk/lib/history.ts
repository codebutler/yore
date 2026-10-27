// Reusable snapshot-based undo/redo history for the document apps
// (Page, Sheet, Slide, Text, Paint). Pure logic — no DOM, no storage —
// so it imports cleanly under `bun test`. The caller owns the document
// model and supplies two functions:
//
//   snapshot() => S   capture the current state as an opaque value
//   restore(s: S)     apply a previously captured value
//
// Two recording styles — pick whichever matches how the app mutates:
//
//   record()  — call IMMEDIATELY BEFORE a discrete mutation. Snapshots
//               the (pre-mutation) state and pushes it as one undo step.
//               Used by Sheet (cell/format edits) and Paint (each draw op).
//
//   commit()  — call from the app's existing "something changed" funnel
//               (e.g. scheduleSave), where the mutation has ALREADY
//               happened. Records the PRIOR state lazily, coalescing
//               rapid commits within `coalesceMs` into a single step.
//               Used by Page / Text (coarse, time-coalesced typing) and
//               Slide (per-edit, with an `equals` that ignores card
//               navigation). Call sync() once after load so the helper
//               adopts the loaded content as its baseline.
//
// Any record()/commit() clears the redo stack — standard editor
// semantics. undo()/redo() restore around the live state and return a
// boolean for whether they did anything.
//
// `enabled()` (optional) gates the whole thing: while it returns false
// (e.g. a live collaborative Share session, where restoring a
// whole-document snapshot would clobber peers' concurrent edits)
// record/commit/undo/redo are no-ops and canUndo/canRedo report false —
// historyKeydown then falls through so the platform's native undo (a
// Yjs binding, a textarea's built-in stack) can take over.
//
// Named steps (the History panel). record(label) / commit(label) name the
// step they create — a string, or `{ label, icon }` — and the name travels
// with the step across undo/redo. Unlabeled steps show as "Edit", so a
// caller that passes nothing behaves exactly as before. labelNext(label)
// names the next step a commit() funnel records, for apps whose funnel is far
// from the code that knows what changed. A commit() with a DIFFERENT label
// ends a coalescing burst, so "Typing" and "Bold" stay separate steps.
// timeline() is the value the panel renders, subscribe() reports changes,
// jumpTo(n) applies exactly n steps (one restore, however far it moves), and
// clear(reason) records why the steps start over.

import {
  HISTORY_START_LABEL,
  UNLABELED_HISTORY_STEP,
  historyLabelParts,
  type HistoryLabel,
  type HistoryTimeline,
  type HistoryTimelineStep,
} from "../gui/internal/history-timeline.ts";

export type { HistoryLabel, HistoryTimeline } from "../gui/internal/history-timeline.ts";

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return !!v && typeof v === "object" && typeof (v as { then?: unknown }).then === "function";
}

// One recorded step. `state` is the snapshot on the far side of the step:
// on the undo stack the state BEFORE it, on the redo stack the state AFTER
// it. The label names the edit either way, so it moves with the step when
// undo/redo carry it across.
interface Entry<S> {
  readonly id: number;
  state: S;
  readonly label: string | null;
  readonly icon: string | null;
}

// Step ids are global so two histories never hand the panel the same id.
let nextStepId = 1;

function makeEntry<S>(state: S, label: HistoryLabel | null | undefined): Entry<S> {
  const parts = historyLabelParts(label);
  return { id: nextStepId++, state, label: parts?.label ?? null, icon: parts?.icon ?? null };
}

function timelineStep<S>(entry: Entry<S>): HistoryTimelineStep {
  const step = { id: entry.id, label: entry.label ?? UNLABELED_HISTORY_STEP };
  return entry.icon ? { ...step, icon: entry.icon } : step;
}

/**
 * @template S
 * @param {{
 *   snapshot?: () => S,
 *   restore?: (s: S) => unknown,
 *   max?: number,
 *   enabled?: () => boolean,
 *   equals?: (a: S, b: S) => boolean,
 *   coalesceMs?: number,
 * }} [opts]
 */
export function createHistory<S>(
  opts: {
    snapshot?: () => S;
    // Usually synchronous (void); may return a thenable when the app's
    // restore triggers async side effects (see runRestore below) — the
    // restoringDepth guard stays up until it settles.
    restore?: (s: S) => unknown;
    max?: number;
    enabled?: () => boolean;
    equals?: (a: S, b: S) => boolean;
    coalesceMs?: number;
  } = {},
) {
  const {
    snapshot: snapshotOpt,
    restore: restoreOpt,
    max = 50,
    enabled,
    equals,
    coalesceMs = 0,
  } = opts;
  if (typeof snapshotOpt !== "function" || typeof restoreOpt !== "function") {
    throw new TypeError("createHistory: snapshot() and restore() are required");
  }
  const snapshot: () => S = snapshotOpt;
  const restore: (s: S) => unknown = restoreOpt;
  const isEnabled = typeof enabled === "function" ? () => !!enabled() : () => true;
  const eq = typeof equals === "function" ? equals : Object.is;

  let undoStack: Entry<S>[] = [];
  let redoStack: Entry<S>[] = [];
  // Baseline for commit(): the last state we've "seen". Primed lazily so
  // a not-yet-ready model (canvas/state still loading) doesn't throw at
  // construction; sync() re-primes it once content is loaded.
  let last: S | undefined;
  let primed = false;
  let lastAt = 0;
  // The label of the commit() burst in progress. A commit carrying a
  // different label ends the burst even inside `coalesceMs`, so "Typing"
  // and "Bold" stay separate steps.
  let burstLabel: string | null = null;
  // Label for the next step commit() records (see labelNext).
  let pendingLabel: HistoryLabel | null = null;
  // Set by record(): the step for the mutation that follows is already on
  // the stack, so a commit() the same mutation causes only moves the
  // baseline. Lets a commit()-style app take a discrete record() (the
  // document menu's Restore) without the save funnel recording it twice.
  let recorded = false;
  let reset: HistoryTimelineStep | null = null;
  let dropped = 0;
  let startedAt = Date.now();
  const listeners = new Set<() => void>();
  let lastEnabled: boolean | null = null;

  function notify() {
    lastEnabled = isEnabled();
    for (const fn of Array.from(listeners)) {
      try {
        fn();
      } catch (e) {
        console.error("[undo-history] listener:", e);
      }
    }
  }
  // record()/commit() run on every edit, so they notice a flip of enabled()
  // (a share session starting or ending) and tell the panel.
  function noticeEnabled() {
    if (listeners.size && lastEnabled !== isEnabled()) notify();
  }

  // > 0 while applying an undo/redo. Restores often run through the app's
  // save funnel (commit()), so without this guard a restore would re-enter
  // and record a bogus step / nuke redo. restore() may be ASYNC (Slide
  // applies state synchronously, then re-renders + re-saves on a later
  // microtask, looping back to commit()) — runRestore keeps the guard up
  // until the returned promise settles. A depth counter (not a bool) so
  // overlapping restores can't clear it early. Contract: restore() applies
  // the authoritative state synchronously; only side effects may be deferred.
  let restoringDepth = 0;
  function runRestore(value: S) {
    restoringDepth++;
    let result: unknown;
    try {
      result = restore(value);
    } catch (e) {
      restoringDepth--;
      throw e;
    }
    if (isThenable(result)) {
      const release = () => {
        restoringDepth--;
      };
      result.then(release, release);
    } else {
      restoringDepth--;
    }
  }

  function prime() {
    if (primed) return;
    try {
      last = snapshot();
    } catch {
      last = undefined;
    }
    primed = true;
  }
  function pushUndo(entry: Entry<S>) {
    undoStack.push(entry);
    if (undoStack.length > max) {
      undoStack.shift();
      dropped++;
    }
    redoStack.length = 0;
  }
  // After undo/redo/jump the live state is the new commit() baseline.
  function rebaseline() {
    last = snapshot();
    primed = true;
    lastAt = 0;
    burstLabel = null;
    pendingLabel = null;
    recorded = false;
  }

  // Move to `position` applied steps: shuttle entries between the stacks
  // WITHOUT restoring each intermediate state, then restore the target once.
  // Each hop swaps the entry's state for the live one on the far side, which
  // is exactly what a single undo()/redo() leaves behind.
  function jump(position: number): boolean {
    const target = Math.max(0, Math.min(position, undoStack.length + redoStack.length));
    if (target === undoStack.length) return false;
    let live = snapshot();
    while (undoStack.length > target) {
      const entry = undoStack.pop() as Entry<S>;
      const before = entry.state;
      entry.state = live;
      redoStack.push(entry);
      live = before;
    }
    while (undoStack.length < target) {
      const entry = redoStack.pop() as Entry<S>;
      const after = entry.state;
      entry.state = live;
      undoStack.push(entry);
      live = after;
    }
    runRestore(live);
    rebaseline();
    notify();
    return true;
  }

  return {
    // Snapshot the current state and push it as one undo step. Call
    // IMMEDIATELY BEFORE a discrete mutation (so the snapshot is the
    // pre-mutation state). `label` names the step in the History panel.
    record(label?: HistoryLabel) {
      noticeEnabled();
      if (!isEnabled() || restoringDepth) return;
      const state = snapshot();
      pushUndo(makeEntry(state, label));
      // A commit() funnel the mutation reaches next must not push the same
      // pre-state again.
      last = state;
      primed = true;
      recorded = true;
      burstLabel = null;
      lastAt = 0;
      notify();
    },

    // Lazy "record the prior state" funnel — see header. `label` names the
    // step when this commit starts one.
    commit(label?: HistoryLabel) {
      noticeEnabled();
      if (!isEnabled() || restoringDepth) return;
      prime();
      const cur = snapshot();
      if (last === undefined) {
        last = cur;
        lastAt = Date.now();
        recorded = false;
        return;
      }
      // Nothing changed: keep any pending record() for the real mutation.
      if (eq(cur, last)) {
        last = cur;
        return;
      }
      if (recorded) {
        recorded = false;
        last = cur;
        return;
      }
      const wanted = label ?? pendingLabel;
      pendingLabel = null;
      const parts = historyLabelParts(wanted);
      const sameBurst = !parts || burstLabel === null || parts.label === burstLabel;
      const coalesce = coalesceMs > 0 && Date.now() - lastAt < coalesceMs && sameBurst;
      if (!coalesce) {
        pushUndo(makeEntry(last, wanted));
        lastAt = Date.now();
        burstLabel = parts?.label ?? null;
        notify();
      }
      last = cur;
    },

    // Name the step the next commit() records, for apps whose commit()
    // funnel sits far from the code that knows what the edit was.
    labelNext(label: HistoryLabel) {
      pendingLabel = label;
    },

    // Tell subscribers to read this history again when `enabled()` has
    // changed since they last did (Slide's Play and Present turn it off).
    refresh() {
      noticeEnabled();
    },

    // Adopt the current state as the commit() baseline without recording.
    // Call after load and any time the model is replaced wholesale.
    sync() {
      last = snapshot();
      primed = true;
      lastAt = 0;
      burstLabel = null;
      pendingLabel = null;
      recorded = false;
    },

    undo() {
      if (!isEnabled() || !undoStack.length) return false;
      return jump(undoStack.length - 1);
    },
    redo() {
      if (!isEnabled() || !redoStack.length) return false;
      return jump(undoStack.length + 1);
    },
    // Apply exactly `position` steps — undoing or redoing as many as it
    // takes, restoring the document once. Used by the History panel.
    jumpTo(position: number) {
      if (!isEnabled()) return false;
      return jump(position);
    },

    canUndo() {
      return isEnabled() && undoStack.length > 0;
    },
    canRedo() {
      return isEnabled() && redoStack.length > 0;
    },
    isEnabled() {
      return isEnabled();
    },

    // The steps as the History panel shows them.
    timeline(): HistoryTimeline {
      return {
        steps: [...undoStack, ...[...redoStack].reverse()].map(timelineStep),
        position: undoStack.length,
        enabled: isEnabled(),
        reset,
        dropped,
        startedAt,
      };
    },
    subscribe(fn: () => void) {
      if (!listeners.size) lastEnabled = isEnabled();
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    // Drop every step. `reason` names why (a reload, a canvas resize); the
    // History panel shows it where the steps now start.
    clear(reason?: HistoryLabel) {
      const hadSteps = undoStack.length > 0 || redoStack.length > 0;
      undoStack = [];
      redoStack = [];
      primed = false;
      lastAt = 0;
      burstLabel = null;
      pendingLabel = null;
      recorded = false;
      dropped = 0;
      if (hadSteps || reason) startedAt = Date.now();
      // The reason stays where the steps now start until the next clear. A
      // bare clear of real steps still says the history started over.
      const parts = historyLabelParts(reason) ?? (hadSteps ? { label: HISTORY_START_LABEL } : null);
      if (parts) reset = timelineStep(makeEntry(null, parts));
      if (hadSteps || parts) notify();
    },
  };
}

/**
 * Standard Undo/Redo keyboard routing for a document window. Apps call
 * this from their existing keydown path; returns true (and prevents
 * default) when it handled the event so the caller can stop.
 *   Ctrl/Cmd+Z        → undo
 *   Ctrl/Cmd+Shift+Z  → redo
 *   Ctrl/Cmd+Y        → redo
 * When the history is disabled (Share session) it does nothing and
 * returns false, leaving the platform's native undo intact.
 * @param {ReturnType<typeof createHistory>} history
 * @param {HistoryKeySample} e
 */
export interface HistoryKeySample {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  preventDefault(): void;
}

export function historyKeydown(
  history: ReturnType<typeof createHistory>,
  e: HistoryKeySample,
): boolean {
  if (!history) return false;

  if (!e.ctrl && !e.meta) return false;

  const k = (e.key || "").toLowerCase();
  if (k !== "z" && k !== "y") return false;
  if (!history.isEnabled()) return false;

  e.preventDefault();
  if (k === "y" || (k === "z" && e.shift)) history.redo();
  else history.undo();
  return true;
}

/** The editor surface `editorHistory` drives — CodeEditor's history API. */
export interface EditorHistorySource {
  history(): {
    readonly undo: readonly { readonly id: number; readonly label: string }[];
    readonly redo: readonly { readonly id: number; readonly label: string }[];
  };
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): unknown;
  redo(): unknown;
  labelNextEdit(label: string): unknown;
}

/**
 * A window history over an editor that keeps its own undo stack (Text's
 * CodeEditor), in the shape createHistory() returns — so the document menu
 * and the History panel treat it like any other. The editor names its steps;
 * the app calls `changed()` from its change funnel so the panel hears edits.
 */
export function editorHistory(source: EditorHistorySource, enabled: () => boolean = () => true) {
  const listeners = new Set<() => void>();
  const startedAt = Date.now();
  const changed = () => {
    for (const fn of Array.from(listeners)) fn();
  };
  const step = (s: { readonly id: number; readonly label: string }) => ({
    id: s.id,
    label: s.label,
  });
  return {
    changed,
    canUndo: () => enabled() && source.canUndo(),
    canRedo: () => enabled() && source.canRedo(),
    undo: () => {
      if (enabled()) source.undo();
    },
    redo: () => {
      if (enabled()) source.redo();
    },
    isEnabled: () => enabled(),
    timeline(): HistoryTimeline {
      const { undo, redo } = source.history();
      return {
        steps: [...undo.map(step), ...redo.map(step)],
        position: undo.length,
        enabled: enabled(),
        reset: null,
        dropped: 0,
        startedAt,
      };
    },
    // The editor has no jump, so walk it: each undo()/redo() is one of its
    // own events, exactly what the keyboard would do.
    jumpTo(position: number) {
      if (!enabled()) return;
      const { undo, redo } = source.history();
      const target = Math.max(0, Math.min(position, undo.length + redo.length));
      for (let i = undo.length; i > target; i--) source.undo();
      for (let i = undo.length; i < target; i++) source.redo();
      changed();
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    // The editor records its own steps; a record() here only names the
    // next one (the whole-document replace a Restore makes).
    record(label?: HistoryLabel) {
      const parts = historyLabelParts(label);
      if (parts && enabled()) source.labelNextEdit(parts.label);
    },
  };
}
