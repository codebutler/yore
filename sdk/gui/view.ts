// view.ts — a GPUI-shaped View layer over the fine-grained fluent toolkit.
//
// GPUI shape kept intact: a View owns state and builds its tree in render(cx),
// with a ViewContext (cx) carrying entities (cx.new / entity.update), named
// actions + a keymap, and cx.listener handlers. What differs is the redraw
// model: GPUI re-runs render() on cx.notify(); here the widget tree is RETAINED
// and Solid signals update it in place — so hover, focus, caret, and scroll
// survive an update. render(cx) therefore runs ONCE, under the View's ownership
// scope (a Solid root), and wires fine-grained bindings; there is no notify()
// redraw. This is the deliberate DOM adaptation — GPUI's authoring structure
// (state + render + cx + actions + entities + cx.listener + .id) without the
// immediate-mode redraw that would blow away live DOM state.

import { type Widget, type WindowChrome, type KeyInfo } from "./toolkit.ts";
import { signal, root as ownerRoot, untrack, type Dispose } from "./reactive.ts";

// Re-exported for apps building under a View's ownership scope: register a
// cleanup (a store subscription, a timer) that runs when the View disposes.
export { onCleanup } from "./reactive.ts";

// ── Entity — GPUI's model (cx.new + entity.update) ──
// Owned reactive state. `read()` subscribes the surrounding effect/computed;
// `update(fn)` mutates the model IN PLACE (GPUI's style) then notifies, backed
// by a version tick so in-place mutation still wakes dependents; `set` replaces
// the value. `peek()` reads without subscribing (for event handlers).
export class Entity<T> {
  #value: T;
  #tick = signal(0);
  #n = 0;
  constructor(value: T) {
    this.#value = value;
  }
  /** Reactive read — subscribes the caller to this model's changes. */
  read(): T {
    this.#tick.get();
    return this.#value;
  }
  /** Non-reactive peek — read without subscribing (event handlers, methods). */
  peek(): T {
    return this.#value;
  }
  /** Mutate the model in place and notify observers (GPUI `model.update`). */
  update(fn: (value: T) => void): void {
    fn(this.#value);
    this.#tick.set(++this.#n);
  }
  /** Replace the model value and notify. */
  set(value: T): void {
    this.#value = value;
    this.#tick.set(++this.#n);
  }
}

// ── ViewContext (cx) ──
// The seam handed to render() and, via cx.listener, to handlers.
export interface ViewCx {
  /** The host window seam (title + key routing). */
  readonly chrome: WindowChrome;
  /** Create an owned model/entity — GPUI's `cx.new(...)`. (Property form, not a
   *  construct signature — `new<T>(...)` in an interface would mean the latter.) */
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
   *  `this` is the View via the method closure; the handler additionally gets
   *  the event and cx. A single seam for cross-cutting handler behavior. */
  listener<E = void>(fn: (event: E, cx: ViewCx) => void): (event: E) => void;
}

// ── View base ──
// Subclass, hold state as fields (plain signals or cx.new entities), and build
// the retained tree in render(cx). The returned widget is the view's root.
export abstract class View<Root extends Widget = Widget> {
  abstract render(cx: ViewCx): Root;
}

// A mounted view: its root widget + a disposer that tears down the whole
// ownership scope (every binding, effect, and entity render created) at once.
export interface MountedView<R extends Widget> {
  readonly root: R;
  dispose: Dispose;
}

// Build `view` against `chrome` under a Solid ownership root, so all of render's
// bindings/effects/entities auto-dispose together when `dispose` is called.
export function mountView<R extends Widget>(chrome: WindowChrome, view: View<R>): MountedView<R> {
  const actions = new Map<string, () => void>();
  let keymap: Record<string, string> = {};
  let keysBound = false;

  const cx: ViewCx = {
    chrome,
    new: <T>(value: T) => new Entity<T>(value),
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

  let mounted!: R;
  let dispose!: Dispose;
  ownerRoot((d) => {
    dispose = d;
    mounted = view.render(cx);
  });
  return { root: mounted, dispose };
}
