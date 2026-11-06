// An embedder may give a window an independent lifetime before its first
// presentation. Showing it from another window then changes neither its
// lifetime nor the asking window used as a dialog's parent. Ordinary code-
// built windows without an established lifetime still use their caller's.
import type { Window } from "./widgets/window.ts";

const lifetimes = new WeakMap<Window, AbortSignal>();

/** Establish ownership once, before a window is shown. Repeating the same
 *  lifetime is harmless; replacing it would leave resources with two owners. */
export function establishWindowLifetime(window: Window, signal: AbortSignal): void {
  const existing = lifetimes.get(window);
  if (existing === signal) return;
  if (existing) throw new Error("The window already has an established lifetime.");
  if (window.lifecycle !== "detached")
    throw new Error("Establish a window's lifetime before showing it.");
  lifetimes.set(window, signal);
}

/** The window's independent lifetime, or undefined to use its caller's. */
export function windowLifetime(window: Window): AbortSignal | undefined {
  return lifetimes.get(window);
}
