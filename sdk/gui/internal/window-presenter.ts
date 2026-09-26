// The seam a window built in code goes through to reach the desktop.
// `Window.show()` lives in sdk/gui, which cannot mount a window (the window
// system is sdk/system's); the system installs the presenter at load
// (sdk/system/windows/mount.ts), the way a DockLayout's float host is
// supplied by the shell. One per desktop, like the window system itself.

import type { Window } from "./widgets/window.ts";

/** What a window asks for when it is shown the first time. */
export interface WindowShowRequest {
  /** The window of the program it belongs to (a script's own); null: none. */
  readonly owner: Window | null;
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
}

export interface WindowPresenter {
  /** Put `win` on the desktop (asynchronously) and show it. */
  present(win: Window, request: WindowShowRequest): void;
}

let presenter: WindowPresenter | null = null;

/** Install the desktop's presenter (the window system does, once). */
export function setWindowPresenter(value: WindowPresenter): void {
  presenter = value;
}

/** The desktop's presenter, or null where there is no desktop (a test). */
export function windowPresenter(): WindowPresenter | null {
  return presenter;
}
