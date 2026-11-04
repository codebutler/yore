// What a window built in code asks for when it is shown, and the windows a
// lifetime keeps open. `Window.show()` lives in sdk/gui, which cannot mount a
// window (the window system is sdk/system's): it hands the request to the
// window host of the environment it is shown in (`WindowHost`,
// sdk/gui/internal/host-services.ts) — the desktop's on the desktop, a
// sandbox's in a test run.

import type { Window } from "./widgets/window.ts";
import type { ProgramContext } from "../../std/program-context.ts";
import { onAbort } from "../../std/internal/abort.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";

/** What a window asks for when it is shown the first time. */
export interface WindowShowRequest {
  /** The window of the program it belongs to (a script's own); null: none. */
  readonly owner: Window | null;
  /** The program that created an ownerless window, if it runs as an app. */
  readonly program?: ProgramContext;
  /** Its title, as set before it was shown. */
  readonly title: string;
  /** Its body's size, as set before it was shown; null: the default. */
  readonly bodySize: { readonly width: number; readonly height: number } | null;
  /** Where its frame goes on the desktop, as set before it was shown; null: the default. */
  readonly position: { readonly left: number; readonly top: number } | null;
  /** Shown as a modal sheet on `owner` (a dialog), which it blocks until
   *  it closes. */
  readonly sheet?: boolean;
  /** Shown as a modal on the whole desktop (a dialog with no owner), which
   *  blocks every other window until it closes. */
  readonly modal?: boolean;
  /** Centred on the desktop when no position was given (else the cascade). */
  readonly center?: boolean;
  /** What the close box does instead of closing the window
   *  (`Window.onCloseRequest`). */
  readonly closeRequest?: (() => void) | null;
}

// ── The windows a lifetime keeps open ────────────────────────────────────
// A window shown with a signal (`Window.show(owner, signal)` — a script's
// lifetime, supplied for it) belongs to that lifetime: it closes when the
// lifetime ends, and whoever owns the lifetime can tell whether any of its
// windows is still open (a program started from code runs while one is).

interface Kept {
  readonly windows: Set<Window>;
  readonly listeners: Set<() => void>;
}
const kept = new WeakMap<AbortSignal, Kept>();

function keptBy(signal: AbortSignal): Kept {
  let entry = kept.get(signal);
  if (!entry) kept.set(signal, (entry = { windows: new Set(), listeners: new Set() }));
  return entry;
}

/** `win` belongs to `signal`'s lifetime until it closes. */
export function keepWindow(signal: AbortSignal, win: Window, close: () => void): void {
  const entry = keptBy(signal);
  if (entry.windows.has(win)) return;
  entry.windows.add(win);
  const unwatch = onAbort(signal, close);
  win.own(() => {
    unwatch();
    if (!entry.windows.delete(win)) return;
    for (const fn of entry.listeners) fn();
  });
}

/** How many windows `signal`'s lifetime keeps open. */
export function windowsKeptOpen(signal: AbortSignal): number {
  return kept.get(signal)?.windows.size ?? 0;
}

/** The windows `signal`'s lifetime keeps open, oldest first. */
export function windowsKeptBy(signal: AbortSignal): readonly Window[] {
  return [...(kept.get(signal)?.windows ?? [])];
}

/** Run `fn` each time one of `signal`'s windows closes. */
export function onKeptWindowClosed(signal: AbortSignal, fn: () => void): () => void {
  const entry = keptBy(signal);
  entry.listeners.add(fn);
  return () => void entry.listeners.delete(fn);
}

// ── The windows opening in an environment ────────────────────────────────
// A window handed to an environment's window host is that environment's from
// then on, though the host may mount it later (the desktop's does, after it
// has prepared the frame). Until it is mounted, what is inside it belongs to
// no environment yet; the environment it is opening in is the one it will
// join. A DocumentLayout hands a tab's live pane only to a layout in its own
// environment — one mounted there, or inside a window opening there.

const opening = new WeakMap<UiEnvironment, Set<Window>>();

/** `win` was handed to `environment`'s window host and is not mounted yet.
 *  The window takes itself off (`windowSettled`) when it mounts, closes, or
 *  its host's answer settles without mounting it. */
export function markWindowOpening(environment: UiEnvironment, win: Window): void {
  let set = opening.get(environment);
  if (!set) opening.set(environment, (set = new Set()));
  set.add(win);
}

/** `win` is no longer opening in `environment`. */
export function windowSettled(environment: UiEnvironment, win: Window): void {
  opening.get(environment)?.delete(win);
}

/** The windows handed to `environment`'s window host that have not mounted,
 *  closed or failed yet. */
export function windowsOpeningIn(environment: UiEnvironment): readonly Window[] {
  return [...(opening.get(environment) ?? [])];
}
