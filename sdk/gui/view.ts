// view.ts — a GPUI-shaped View layer over the fine-grained fluent toolkit.
//
// GPUI shape kept intact: a View owns state and builds its tree with a
// ViewContext (cx) carrying entities (cx.new / entity.update), named actions +
// a keymap, and cx.listener handlers. What differs from GPUI is the redraw
// model: GPUI re-runs render() on cx.notify(); here the widget tree is RETAINED
// and Solid signals update it in place — so hover, focus, caret, and scroll
// survive an update. A View is therefore a SETUP FUNCTION `(cx) => { root, … }`
// (like a Solid component: a function that runs once and wires reactivity),
// NOT a class with a render() method — mountView runs it once under a Solid
// ownership root, so every binding/effect/entity it creates auto-disposes
// together. This is the deliberate DOM adaptation: GPUI's authoring structure
// without the immediate-mode redraw that would blow away live DOM state.

import { type Widget, type WindowChrome, type KeyInfo } from "./toolkit.ts";
import { signal, root as ownerRoot, untrack, type Dispose } from "./reactive.ts";

// Re-exported for apps building under a View's ownership scope: register a
// cleanup (a store subscription, a timer) that runs when the View disposes.
export { onCleanup } from "./reactive.ts";

// ── Entity — GPUI's model (cx.new + entity.update) ──
// Owned reactive state. `read()` subscribes the surrounding effect/computed;
// `update(fn)` mutates the model IN PLACE (GPUI's style) then notifies;
// `set` replaces the value; `peek()` reads without subscribing (event handlers).
export interface Entity<T> {
  /** Reactive read — subscribes the caller to this model's changes. */
  read(): T;
  /** Non-reactive peek — read without subscribing (event handlers, methods). */
  peek(): T;
  /** Mutate the model in place and notify observers (GPUI `model.update`). */
  update(fn: (value: T) => void): void;
  /** Replace the model value and notify. */
  set(value: T): void;
}

// Create an owned entity. Notification rides a version tick so in-place mutation
// (GPUI's style) still wakes dependents even though the value reference is kept.
export function entity<T>(value: T): Entity<T> {
  let current = value;
  const tick = signal(0);
  let n = 0;
  return {
    read() {
      tick.get();
      return current;
    },
    peek() {
      return current;
    },
    update(fn) {
      fn(current);
      tick.set(++n);
    },
    set(next) {
      current = next;
      tick.set(++n);
    },
  };
}

// ── ViewContext (cx) ──
// The seam handed to a view setup and, via cx.listener, to handlers.
export interface ViewCx {
  /** The host window seam (title + key routing). */
  readonly chrome: WindowChrome;
  /** Create an owned model/entity — GPUI's `cx.new(...)`. */
  new: <T>(value: T) => Entity<T>;
  /** Register a named action handler — GPUI's `on_action`. */
  action(name: string, run: () => void): void;
  /** Run a registered action by name; false if none. Buttons dispatch on click,
   *  the keymap dispatches on keydown, scripting can dispatch programmatically. */
  dispatch(name: string): boolean;
  /** Bind keyboard keys (lowercased `e.key`) to action names and route the
   *  window's key events through them — GPUI's keymap. Modifier chords
   *  (ctrl/meta/alt) pass through untouched. */
  bindKeys(map: Record<string, string>): void;
  /** Wrap a handler as a view listener — GPUI's `cx.listener(|this, e, cx|)`.
   *  `this` is the view via the enclosing closure; the handler additionally gets
   *  the event and cx. A single seam for cross-cutting handler behavior. */
  listener<E = void>(fn: (event: E, cx: ViewCx) => void): (event: E) => void;
}

// A view setup: runs once, wires the retained tree, and returns its root widget
// plus any app-facing handle (an engine, a focusInput, …). Mirrors a Solid
// component — a function, not a class with render().
export type ViewSetup<H extends { root: Widget }> = (cx: ViewCx) => H;

// Build `setup` against `chrome` under a Solid ownership root, so all of its
// bindings/effects/entities auto-dispose together when `dispose` is called.
// Returns the setup's handle plus that disposer.
export function mountView<H extends { root: Widget }>(
  chrome: WindowChrome,
  setup: ViewSetup<H>,
): H & { dispose: Dispose } {
  const actions = new Map<string, () => void>();
  let keymap: Record<string, string> = {};
  let keysBound = false;

  const cx: ViewCx = {
    chrome,
    new: <T>(value: T) => entity<T>(value),
    action: (name, run) => void actions.set(name, run),
    dispatch: (name) => {
      const run = actions.get(name);
      if (!run) return false;
      // An action's writes drive signals; run untracked so a dispatching effect
      // (should one ever call it) doesn't subscribe to those writes.
      untrack(run);
      return true;
    },
    bindKeys: (map) => {
      keymap = { ...keymap, ...map };
      if (keysBound) return;
      keysBound = true;
      chrome.onKey((e: KeyInfo) => {
        if (e.ctrl || e.meta || e.alt) return false;
        const action = keymap[e.key.toLowerCase()];
        return action ? cx.dispatch(action) : false;
      });
    },
    listener:
      <E>(fn: (event: E, cx: ViewCx) => void) =>
      (event: E) =>
        fn(event, cx),
  };

  let handle!: H;
  let dispose!: Dispose;
  ownerRoot((d) => {
    dispose = d;
    handle = setup(cx);
  });
  return { ...handle, dispose };
}
