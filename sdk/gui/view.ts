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

import type { WindowFrameKeyInfo } from "../platform/renderer/window-frame-contract.ts";
import { signal, root as ownerRoot, untrack, type Dispose } from "./reactive.ts";
import type { Window } from "./widgets/window.ts";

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
  /** The owning semantic application window. */
  readonly window: Window;
  /** Create an owned model/entity — GPUI's `cx.new(...)`. */
  new: <T>(value: T) => Entity<T>;
  /** Register a named action handler — GPUI's `on_action`. */
  action(name: string, run: () => void): void;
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

// One parsed keymap chord. `mod` means ctrl-or-meta (the cross-platform
// accelerator); a chord with any of ctrl/meta/mod set is a "modifier chord".
interface Chord {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  mod: boolean;
}
const MODIFIER_NAMES = new Set(["ctrl", "meta", "alt", "shift", "mod"]);

// Parse `[modifier+]*key`. If any `+`-separated prefix is NOT a known modifier,
// the whole string is a literal key — so bindings for "+" or "-" themselves work.
function parseChord(chord: string): Chord {
  const out: Chord = { key: chord, ctrl: false, meta: false, alt: false, shift: false, mod: false };
  const parts = chord.toLowerCase().split("+");
  if (parts.length > 1 && parts.slice(0, -1).every((p) => MODIFIER_NAMES.has(p))) {
    for (const p of parts.slice(0, -1)) out[p as "ctrl" | "meta" | "alt" | "shift" | "mod"] = true;
    out.key = parts[parts.length - 1] || "+"; // trailing "+" ("mod++") is the plus key
  }
  return out;
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  escape: "Esc",
  " ": "Space",
  pause: "Break",
  cancel: "Break",
  pageup: "PgUp",
  pagedown: "PgDn",
};

/** A keymap chord (`bindKeys` syntax — `"mod+shift+z"`, `"f5"`) as display
 *  text: `"Ctrl+Shift+Z"`, `"F5"`. `mod` reads Ctrl, as the desktop's menus
 *  write it. */
export function formatShortcut(chord: string): string {
  const c = parseChord(chord);
  const parts: string[] = [];
  if (c.ctrl || c.mod) parts.push("Ctrl");
  if (c.meta) parts.push("Meta");
  if (c.alt) parts.push("Alt");
  if (c.shift) parts.push("Shift");
  const key = c.key.toLowerCase();
  parts.push(
    KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1)),
  );
  return parts.join("+");
}

function chordMatches(c: Chord, e: WindowFrameKeyInfo): boolean {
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
  const bindings: Array<{ chord: Chord; action: string; source: string }> = [];
  let keysBound = false;

  const cx: ViewCx = {
    window,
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
      for (const [chord, action] of Object.entries(map)) {
        bindings.push({ chord: parseChord(chord), action, source: chord });
      }
      if (keysBound) return;
      keysBound = true;
      window.onKey((e: WindowFrameKeyInfo) => {
        for (const b of bindings) {
          if (chordMatches(b.chord, e)) return cx.dispatch(b.action);
        }
        return false;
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
  // the dev-loop hot rebuild (js/gui-app.ts) builds the next view into the
  // same live window.
  const disposeGeneration = window.beginContentGeneration();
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
