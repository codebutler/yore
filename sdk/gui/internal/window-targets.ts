// The editors a window command acts on, the one that last had the focus
// first: Find Next in a window with several code editors acts on the one the
// user was in. One recipe for every per-window command set over editors —
// the find commands (../code-editor-commands.ts) and the Wren editors'
// code.* commands (sdk/wren/language/editor.ts) — so they cannot disagree
// about which editor is current.

import { untrack, type Signal } from "../../std/signal.ts";
import type { Command } from "../commands.ts";
import type { Widget } from "./widgets/widget.ts";
import type { Window } from "./widgets/window.ts";

/**
 * Queues `target` at the back of `targets`. It moves to the front whenever
 * `widget` (or anything inside it) takes the focus, and leaves when `widget`
 * is disposed.
 */
export function trackFocusOrder<T>(targets: Signal<readonly T[]>, target: T, widget: Widget): void {
  targets.set([...untrack(() => targets.get()), target]);
  widget.onFocusChange((focused) => {
    if (!focused) return;
    const rest = untrack(() => targets.get()).filter((t) => t !== target);
    targets.set([target, ...rest]);
  });
  widget.own(() => {
    targets.set(untrack(() => targets.get()).filter((t) => t !== target));
  });
}

/**
 * A window's command set, made on first use and kept per window in `cache`;
 * each call adds whichever of its commands the window lacks — again after a
 * view's hot rebuild took them off with its content generation.
 */
export function windowCommandSet<S extends { readonly commands: readonly Command[] }>(
  cache: WeakMap<Window, S>,
  win: Window,
  make: () => S,
): S {
  let set = cache.get(win);
  if (!set) {
    set = make();
    cache.set(win, set);
  }
  for (const command of set.commands)
    if (!untrack(() => win.command(command.id))) win.addCommand(command);
  return set;
}
