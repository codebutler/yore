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

import type { WindowKeySample } from "./internal/widgets/window.ts";
import { signal, root as ownerRoot, untrack, type Dispose } from "../std/signal.ts";
import type { Window } from "./internal/widgets/window.ts";
import type { Command } from "./commands.ts";
import { formatShortcut, parseChord, type Chord } from "./shortcuts.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { declareWindowKeymap } from "./internal/window-keymap.ts";

export { formatShortcut } from "./shortcuts.ts";

// Re-exported for apps building under a View's ownership scope: register a
// cleanup (a store subscription, a timer) that runs when the View disposes.
export { onCleanup } from "../std/signal.ts";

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
/** What a palette shows for an action (`cx.action`'s third argument). */
export interface ActionMeta {
  readonly label: string;
  readonly icon?: string;
  /** The key hint, when the keys are not bound through `bindKeys`. */
  readonly shortcut?: string | null;
}

export interface ViewCx {
  /** The owning semantic application window. */
  readonly window: Window;
  /** Create an owned model/entity — GPUI's `cx.new(...)`. */
  new: <T>(value: T) => Entity<T>;
  /** Register a named action handler — GPUI's `on_action`. A `label` makes
   *  it a command a palette lists (`commands()`); give one to commands no
   *  menu row carries — a menu's rows are listed from the menu. */
  action(name: string, run: () => void, meta?: ActionMeta): void;
  /** The labeled actions as palette commands, their key hints from
   *  `bindKeys` (or the label's own `shortcut` for an app key table). */
  commands(): Command[];
  /** Run a registered action by name; false if none. Buttons dispatch on click,
   *  the keymap dispatches on keydown, scripting can dispatch programmatically. */
  dispatch(name: string): boolean;
  /** Bind key chords to action names and route the window's key events through
   *  them — GPUI's keymap. A chord is `[modifier+]key` with lowercased `e.key`:
   *  `"7"`, `"enter"`, `"arrowdown"`, `"mod+f"` (mod = ctrl OR meta), `"ctrl+k"`.
   *  A string with no recognized modifier prefix is a literal key, so `"+"` and
   *  `"-"` bind fine. Context rules (GPUI's `when`, specialized to the common
   *  case): plain bindings do NOT fire while a text input has focus — typing
   *  wins — while modifier chords do; special plain keys (arrows, home/end)
   *  additionally require shift-free presses so shift-selection stays native. */
  bindKeys(map: Record<string, string>): void;
  /** The first chord bound to `action` through `bindKeys`, as display text
   *  ("Ctrl+F", "F5") — a toolbar tooltip's or menu row's hint, derived from
   *  the keymap instead of written twice. Null when nothing is bound. */
  shortcut(action: string): string | null;
  /** Wrap a handler as a view listener — GPUI's `cx.listener(|this, e, cx|)`.
   *  `this` is the view via the enclosing closure; the handler additionally gets
   *  the event and cx. A single seam for cross-cutting handler behavior. */
  listener<E = void>(fn: (event: E, cx: ViewCx) => void): (event: E) => void;
}

// A view setup: runs once, wires the retained tree, and returns its root widget
// plus any app-facing handle (an engine, a focusInput, …). Mirrors a Solid
// component — a function, not a class with render().
export type ViewRoot = Window;
export type ViewSetup<H extends { root: ViewRoot }> = (cx: ViewCx) => H;

/** Whether a parsed chord matches a window key sample: the keymap's rule,
 *  shared with the main-thread shadow of a worker app's window, which answers
 *  a declared chord before the worker hears the key (#1973 § 5.3). */
export function chordMatches(
  c: Chord,
  e: Pick<WindowKeySample, "key" | "ctrl" | "meta" | "alt" | "shift" | "inText" | "inLocalControl">,
): boolean {
  if (c.key !== e.key.toLowerCase()) return false;
  const hasModifier = c.ctrl || c.meta || c.mod;
  // Typing wins: plain bindings step aside while a text input has focus.
  if (!hasModifier && e.inText) return false;
  // Focused retained controls (splitters, listboxes, trees, etc.) get the
  // same first refusal for their unmodified navigation keys.
  if (!hasModifier && e.inLocalControl) return false;
  if (c.mod ? !(e.ctrl || e.meta) : c.ctrl !== e.ctrl || c.meta !== e.meta) return false;
  if (c.alt !== e.alt) return false;
  // Shift is part of the produced character for printable keys ("+" is
  // shift+"=") — only enforce it for special keys (arrows, home/end, enter…),
  // where a shifted press usually means selection and must pass through.
  if (c.key.length > 1 && c.shift !== e.shift) return false;
  if (c.key.length === 1 && c.shift && !e.shift) return false;
  return true;
}

// Build `setup` against `window` under a Solid ownership root, so all of its
// bindings/effects/entities auto-dispose together when `dispose` is called.
// Returns the setup's handle plus that disposer.
export function mountView<H extends { root: ViewRoot }>(
  window: Window,
  setup: ViewSetup<H>,
): H & { dispose: Dispose } {
  const actions = new Map<string, () => void>();
  const labels = new Map<string, ActionMeta>();
  const bindings: Array<{ chord: Chord; action: string; source: string }> = [];
  let keysBound = false;

  const cx: ViewCx = {
    window,
    new: <T>(value: T) => entity<T>(value),
    action: (name, run, meta) => {
      actions.set(name, run);
      if (meta) labels.set(name, meta);
      else labels.delete(name);
    },
    commands: () =>
      [...labels].map(([name, meta]) => {
        const shortcut = meta.shortcut ?? cx.shortcut(name);
        return {
          label: meta.label,
          path: "",
          ...(shortcut ? { shortcut } : {}),
          ...(meta.icon ? { icon: meta.icon } : {}),
          run: () => void cx.dispatch(name),
        };
      }),
    dispatch: (name) => {
      const run = actions.get(name);
      if (!run) return false;
      // An action's writes drive signals; run untracked so a dispatching effect
      // (should one ever call it) doesn't subscribe to those writes.
      untrack(run);
      return true;
    },
    bindKeys: (map) => {
      for (const [chord, action] of Object.entries(map)) {
        bindings.push({ chord: parseChord(chord), action, source: chord });
      }
      declareWindowKeymap(window, Object.keys(map));
      if (keysBound) return;
      keysBound = true;
      window.onKey((e) => {
        for (const b of bindings) {
          if (chordMatches(b.chord, e)) {
            if (cx.dispatch(b.action)) e.consume();
            return;
          }
        }
      });
    },
    shortcut: (action) => {
      const binding = bindings.find((b) => b.action === action);
      return binding ? formatShortcut(binding.source) : null;
    },
    listener:
      <E>(fn: (event: E, cx: ViewCx) => void) =>
      (event: E) =>
        fn(event, cx),
  };

  // The view is one content generation of the window: `dispose` discards the
  // widgets, bindings, and key handler this setup produced while the window
  // itself — frame, geometry, visibility — stays mounted. Production callers
  // dispose from onQuit/onClose, where the registry removes the window anyway;
  // the dev-loop hot rebuild (sdk/system/windows/toolkit-app.ts) builds the next view into the
  // same live window.
  const disposeGeneration = widgetKernel(window).beginContentGeneration();
  let handle!: H;
  let disposeOwner!: Dispose;
  ownerRoot((d) => {
    disposeOwner = d;
    handle = setup(cx);
  });
  if (handle.root !== window) {
    disposeOwner();
    disposeGeneration();
    throw new Error("a mounted view must return its owning Window root");
  }
  handle.root.own(disposeOwner);
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    disposeGeneration();
  };
  return { ...handle, dispose };
}
