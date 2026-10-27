// A window's declared key chords (#1973 § 5.3). `mountView`'s `bindKeys`
// declares the chords it bound so a program running in a worker can ship
// them as data: main consumes a matching key synchronously (the declared
// policy) and relays it; the worker then dispatches the action itself.
// On main this is observable state nothing needs to read, so it costs a
// WeakMap write.

import type { Window } from "./widgets/window.ts";

type Listener = (chords: readonly string[]) => void;

const declared = new WeakMap<Window, string[]>();
const listeners = new WeakMap<Window, Set<Listener>>();

/** Declare the chords `bindKeys` bound on `window` (accumulates). */
export function declareWindowKeymap(window: Window, chords: readonly string[]): void {
  const current = declared.get(window) ?? [];
  current.push(...chords);
  declared.set(window, current);
  const subscribed = listeners.get(window);
  if (subscribed) for (const listener of subscribed) listener(current);
}

/** The chords declared on `window` so far. */
export function windowKeymap(window: Window): readonly string[] {
  return declared.get(window) ?? [];
}

/** Hear every later declaration on `window`. */
export function onWindowKeymap(window: Window, listener: Listener): () => void {
  let set = listeners.get(window);
  if (!set) listeners.set(window, (set = new Set()));
  set.add(listener);
  return () => set.delete(listener);
}
