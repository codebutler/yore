// The seam a window built in code goes through to reach the desktop.
// `Window.show()` lives in sdk/gui, which cannot mount a window (the window
// system is sdk/system's); the system installs the presenter at load
// (sdk/system/windows/mount.ts), the way a DockLayout's float host is
// supplied by the shell. One per desktop, like the window system itself.

import type { Window } from "./widgets/window.ts";
import type { Menu } from "./menu-tree.ts";
import type { ProgramContext } from "../../std/program-context.ts";
import { onAbort } from "../../std/internal/abort.ts";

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
  /** Centred on the desktop when no position was given (else the cascade). */
  readonly center?: boolean;
  /** What the close box does instead of closing the window
   *  (`Window.onCloseRequest`). */
  readonly closeRequest?: (() => void) | null;
  /** Its titlebar menu (`Window.menu`), set before it was shown; null: none. */
  readonly menu?: Menu | null;
}

export interface WindowPresenter {
  /** Put `win` on the desktop (asynchronously) and show it. */
  present(win: Window, request: WindowShowRequest): void;
  /** Make `menu` the shown window's titlebar menu (its title opens it);
   *  null takes it away. The titlebar is the window system's. */
  titleMenu?(win: Window, menu: Menu | null): void;
}

let presenter: WindowPresenter | null = null;

/** Install the desktop's presenter (the window system does, once). */
export function setWindowPresenter(value: WindowPresenter): () => void {
  presenter = value;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (presenter === value) presenter = null;
  };
}

/** The desktop's presenter, or null where there is no desktop (a test). */
export function windowPresenter(): WindowPresenter | null {
  return presenter;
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

/** Run `fn` each time one of `signal`'s windows closes. */
export function onKeptWindowClosed(signal: AbortSignal, fn: () => void): () => void {
  const entry = keptBy(signal);
  entry.listeners.add(fn);
  return () => void entry.listeners.delete(fn);
}
