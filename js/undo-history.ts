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

import type { KeySample } from "../sdk/platform/dom.ts";
import type { WindowKeySample } from "../sdk/platform/window.ts";

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return !!v && typeof v === "object" && typeof (v as { then?: unknown }).then === "function";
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

  /** @type {S[]} */ let undoStack: S[] = [];
  /** @type {S[]} */ let redoStack: S[] = [];
  // Baseline for commit(): the last state we've "seen". Primed lazily so
  // a not-yet-ready model (canvas/state still loading) doesn't throw at
  // construction; sync() re-primes it once content is loaded.
  /** @type {S | undefined} */ let last: S | undefined;
  let primed = false;
  let lastAt = 0;
  // > 0 while applying an undo/redo. Restores often run through the app's
  // save funnel (commit()), so without this guard a restore would re-enter
  // and record a bogus step / nuke redo. restore() may be ASYNC (Slide
  // applies state synchronously, then re-renders + re-saves on a later
  // microtask, looping back to commit()) — runRestore keeps the guard up
  // until the returned promise settles. A depth counter (not a bool) so
  // overlapping restores can't clear it early. Contract: restore() applies
  // the authoritative state synchronously; only side effects may be deferred.
  let restoringDepth = 0;
  function runRestore(/** @type {S} */ value: S) {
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
  function pushUndo(/** @type {S} */ snap: S) {
    undoStack.push(snap);
    if (undoStack.length > max) undoStack.shift();
    redoStack.length = 0;
  }

  return {
    // Snapshot the current state and push it as one undo step. Call
    // IMMEDIATELY BEFORE a discrete mutation (so the snapshot is the
    // pre-mutation state).
    record() {
      if (!isEnabled() || restoringDepth) return;
      pushUndo(snapshot());
    },

    // Lazy "record the prior state" funnel — see header.
    commit() {
      if (!isEnabled() || restoringDepth) return;
      prime();
      const cur = snapshot();
      if (last === undefined) {
        last = cur;
        lastAt = Date.now();
        return;
      }
      if (eq(cur, last)) {
        last = cur;
        return;
      }
      const coalesce = coalesceMs > 0 && Date.now() - lastAt < coalesceMs;
      if (!coalesce) {
        pushUndo(last);
        lastAt = Date.now();
      }
      last = cur;
    },

    // Adopt the current state as the commit() baseline without recording.
    // Call after load and any time the model is replaced wholesale.
    sync() {
      last = snapshot();
      primed = true;
      lastAt = 0;
    },

    undo() {
      if (!isEnabled() || !undoStack.length) return false;
      redoStack.push(snapshot());
      runRestore(undoStack.pop() as S);
      last = snapshot();
      primed = true;
      lastAt = 0;
      return true;
    },
    redo() {
      if (!isEnabled() || !redoStack.length) return false;
      undoStack.push(snapshot());
      runRestore(redoStack.pop() as S);
      last = snapshot();
      primed = true;
      lastAt = 0;
      return true;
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

    clear() {
      undoStack = [];
      redoStack = [];
      primed = false;
      lastAt = 0;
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
 * @param {KeyboardEvent} e
 */
export function historyKeydown(
  history: ReturnType<typeof createHistory>,
  e: KeyboardEvent,
): boolean;
export function historyKeydown(history: ReturnType<typeof createHistory>, e: KeySample): boolean;
export function historyKeydown(
  history: ReturnType<typeof createHistory>,
  e: WindowKeySample,
): boolean;
export function historyKeydown(
  history: ReturnType<typeof createHistory>,
  e: KeyboardEvent | KeySample | WindowKeySample,
) {
  if (!history) return false;

  // Check for Ctrl/Cmd key: KeyboardEvent has ctrlKey/metaKey, KeySample has ctrl/meta
  const isMeta =
    "ctrl" in e
      ? (e as KeySample).ctrl || (e as KeySample).meta
      : (e as KeyboardEvent).ctrlKey || (e as KeyboardEvent).metaKey;
  if (!isMeta) return false;

  const k = (e.key || "").toLowerCase();
  if (k !== "z" && k !== "y") return false;
  if (!history.isEnabled()) return false;

  e.preventDefault?.();
  const isShift = "shift" in e ? (e as KeySample).shift : (e as KeyboardEvent).shiftKey;
  if (k === "y" || (k === "z" && isShift)) history.redo();
  else history.undo();
  return true;
}
