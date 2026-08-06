// sdk/platform/pointer-lock.ts — the Pointer Lock capability (#627 Phase 3 §1).
//
// One of the primitives the driver-survey flagged (5 files: chopper/doom-
// adjacent) — an engine or a mouse-look game needs to confine + hide the
// cursor and read raw relative motion (`movementX`/`movementY`) instead of
// absolute position. Small enough to be its own module rather than another
// export off `dom.ts`, but it's the same idiom: an opaque `El` in, a typed,
// DOM-free capability out — nothing above this file ever names
// `Document.pointerLockElement`/`MouseEvent.movementX` directly.

import { El, type Dispose } from "./dom.ts";

/** A pointer-lock capability bound to one element. Construct via
 *  `pointerLock(el)`; the returned handle owns nothing until `request()` is
 *  called — a caller may hold one indefinitely and never engage it. */
export interface PointerLock {
  /** Request the lock on this element. MUST be called synchronously inside a
   *  user-gesture handler (a click/pointerdown), same as the underlying
   *  `Element.requestPointerLock()` — calling it any other way silently fails
   *  in every browser. No-ops if this element already holds the lock. */
  request(): void;
  /** Release the lock, wherever it's currently held (a no-op if nothing is
   *  locked, or if a DIFFERENT element holds it). */
  exit(): void;
  /** Whether THIS element currently holds the lock — a live DOM read, not a
   *  cached flag, so it's always correct even if the lock was dropped by the
   *  browser itself (Escape, tab switch) rather than through `exit()`.
   *  Shadow-root-aware: an element mounted inside a shadow root reads
   *  `pointerLockElement` off its OWN root, since the document-level property
   *  retargets to the shadow HOST once the element is inside one (the same
   *  retargeting `document.activeElement` does — see the shadow-selection
   *  helpers' header comment). */
  locked(): boolean;
  /** Raw relative motion (`movementX`/`movementY`) while locked — the whole
   *  reason to request a lock instead of just hiding the cursor. Filters out
   *  motion samples from BEFORE the lock actually engages (a `mousemove` can
   *  land between the `request()` call and the browser granting it) so a
   *  caller never sees a spurious first delta. Caller owns the returned
   *  disposer. */
  onDelta(fn: (dx: number, dy: number) => void): Dispose;
  /** Fires on every `pointerlockchange` (lock engaged OR released, by
   *  `request()`/`exit()` OR the browser itself — Escape, tab switch), with
   *  the freshly-read `locked()` state. Document-scoped like `onDelta` (the
   *  event target retargets unpredictably across shadow boundaries), so a
   *  caller with several locked elements filters on its own element's
   *  `locked()` inside the callback if it needs to tell them apart. */
  onChange(fn: (locked: boolean) => void): Dispose;
}

/** Build a `PointerLock` over `el` — see `PointerLock` for the contract. */
export function pointerLock(el: El): PointerLock {
  const node = el.raw;

  function isLocked(): boolean {
    const root = node.getRootNode() as Document | ShadowRoot;
    return (root.pointerLockElement ?? document.pointerLockElement) === node;
  }

  return {
    request(): void {
      if (isLocked()) return;
      node.requestPointerLock?.();
    },
    exit(): void {
      document.exitPointerLock?.();
    },
    locked: isLocked,
    onDelta(fn: (dx: number, dy: number) => void): Dispose {
      const onMove = (ev: Event) => {
        if (!isLocked()) return;
        const me = ev as MouseEvent;
        fn(me.movementX, me.movementY);
      };
      // Motion while locked is delivered as ordinary `mousemove` events (the
      // cursor position itself is meaningless/frozen — only movementX/Y is
      // live), so a document-level listener catches it regardless of which
      // element the browser happens to target them at.
      document.addEventListener("mousemove", onMove);
      return () => document.removeEventListener("mousemove", onMove);
    },
    onChange(fn: (locked: boolean) => void): Dispose {
      const onChange = () => fn(isLocked());
      document.addEventListener("pointerlockchange", onChange);
      return () => document.removeEventListener("pointerlockchange", onChange);
    },
  };
}
