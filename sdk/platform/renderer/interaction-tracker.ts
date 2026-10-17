// Which widgets the pointer and focus are on: the observations
// `widgetPaintContext` turns into hover, pressed and focus looks. Both
// renderers decide them by the same rules:
//
// - hovered: the widget under the pointer and every ancestor;
// - pressed: the press target (`isPressTarget`, the nearest such widget to
//   the pointer) from a primary press until its release, and a button held
//   down with Space;
// - focused: the focused widget; focusWithin: it and its ancestors;
// - focusVisible: the focused widget when focus came by keyboard (or was
//   asked for visibly), or it takes text — a caret is always worth showing.
//
// The DOM renderer feeds an `InteractionTracker` browser events; the Skia
// renderer hit-tests its own scene and asks `isPressTarget` the same way.
// Pure: paths are lists of keys from the target outwards, so it runs headless.

import type { InteractionState, WidgetKind } from "./types.ts";

export interface InteractionObservation {
  readonly hovered: boolean;
  readonly pressed: boolean;
  readonly focused: boolean;
  readonly focusVisible: boolean;
  readonly focusWithin: boolean;
}

export const NO_INTERACTION: InteractionObservation = Object.freeze({
  hovered: false,
  pressed: false,
  focused: false,
  focusVisible: false,
  focusWithin: false,
});

const PRESS_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "button",
  "checkbox",
  "radio",
  "slider",
  "window-close",
  "window-minimize",
  "window-maximize",
  "window-collapse",
]);

/** Whether a press on this widget (or inside it, with no nearer target) is
 *  its press: a control, a window caption button, or a widget with a press
 *  or pointer handler. */
export function isPressTarget(
  kind: WidgetKind,
  interactions: Partial<Pick<InteractionState, "press" | "pointer">>,
): boolean {
  return PRESS_KINDS.has(kind) || Boolean(interactions.press) || Boolean(interactions.pointer);
}

export class InteractionTracker<K> {
  #hover: readonly K[] = [];
  #press: K | null = null;
  #focus: readonly K[] = [];
  /** The innermost focus path key has focus itself (not only a part of it
   *  that is no widget, such as a compound control's native input). */
  #focusSelf = false;
  #focusVisible = false;
  /** Keyboard was the last way the user acted. True before any input, as a
   *  browser shows a ring on focus a page moves at load. */
  #keyboard = true;

  observe(key: K): InteractionObservation {
    const hovered = this.#hover.includes(key);
    const pressed = this.#press === key;
    const focused = this.#focusSelf && this.#focus[0] === key;
    const focusWithin = this.#focus.includes(key);
    if (!hovered && !pressed && !focusWithin) return NO_INTERACTION;
    return { hovered, pressed, focused, focusVisible: focused && this.#focusVisible, focusWithin };
  }

  /** The pointer is over `path` (empty: over nothing of ours). Returns the
   *  keys whose observation changed. */
  hover(path: readonly K[]): Set<K> {
    const changed = difference(this.#hover, path);
    this.#hover = path;
    return changed;
  }

  /** A primary press began; `target` is its press target (or null). */
  press(target: K | null): Set<K> {
    this.#keyboard = false;
    return this.#pressed(target);
  }

  /** Every press ended (a release or cancel anywhere, or the key up). */
  release(): Set<K> {
    return this.#pressed(null);
  }

  /** A key went down. Space on a button presses it until the key comes up. */
  key(spaceOn: K | null): Set<K> {
    this.#keyboard = true;
    const changed = new Set<K>();
    if (!this.#focusVisible && this.#focusSelf && this.#focus.length) {
      this.#focusVisible = true;
      changed.add(this.#focus[0]);
    }
    if (spaceOn !== null) for (const key of this.#pressed(spaceOn)) changed.add(key);
    return changed;
  }

  /** Focus moved into `path` (empty: nothing of ours is focused). `self`:
   *  its first key has focus itself; `textField`: what has focus takes text;
   *  `visible`: the focus was asked for with (true) or without (false) a
   *  ring, overriding how it came. */
  focus(
    path: readonly K[],
    { self, textField, visible }: { self: boolean; textField: boolean; visible?: boolean },
  ): Set<K> {
    const changed = difference(this.#focus, path);
    const wasFocused = this.#focusSelf ? this.#focus[0] : undefined;
    const nowFocused = self ? path[0] : undefined;
    const ring = nowFocused !== undefined && (visible ?? (this.#keyboard || textField));
    if (wasFocused !== nowFocused || ring !== this.#focusVisible) {
      if (wasFocused !== undefined) changed.add(wasFocused);
      if (nowFocused !== undefined) changed.add(nowFocused);
    }
    this.#focus = path;
    this.#focusSelf = self;
    this.#focusVisible = ring;
    return changed;
  }

  /** Forget a key that no longer exists. */
  forget(key: K): void {
    const drop = (path: readonly K[]) =>
      path.includes(key) ? path.filter((other) => other !== key) : path;
    this.#hover = drop(this.#hover);
    if (this.#press === key) this.#press = null;
    if (this.#focus[0] === key) this.#focusSelf = false;
    this.#focus = drop(this.#focus);
  }

  #pressed(target: K | null): Set<K> {
    const changed = new Set<K>();
    if (this.#press === target) return changed;
    if (this.#press !== null) changed.add(this.#press);
    if (target !== null) changed.add(target);
    this.#press = target;
    return changed;
  }
}

function difference<K>(before: readonly K[], after: readonly K[]): Set<K> {
  const changed = new Set<K>();
  for (const key of before) if (!after.includes(key)) changed.add(key);
  for (const key of after) if (!before.includes(key)) changed.add(key);
  return changed;
}
