// What a DockLayout asks of its environment to float a panel (D2): `sdk/gui`
// cannot mount a window, so the host supplies the tool windows as its
// `dockFloat` service (sdk/gui/internal/host-services.ts) — the desktop's
// mounts them with sdk/system/windows/toolkit-app.ts's `floatDockPanel`. A
// DockLayout with `floating()` uses the one of the environment it is mounted
// in; where there is none (a test, a sandbox), panels do not float.

import type { DockFloatRect } from "./dock-layout-model.ts";
import type { Window } from "./widgets/window.ts";

/** What a DockLayout asks of its shell to float a panel. */
export interface DockFloatRequest {
  /** The window the DockLayout lives in. The tool window stays above it,
   *  hides while it is minimized or hidden, and closes with it. */
  readonly owner: Window;
  readonly panel: string;
  readonly title: string;
  readonly icon?: string;
  /** The tool window's frame, in desktop pixels. */
  readonly rect: DockFloatRect;
  /** The tool window's close button was pressed: the DockLayout docks the
   *  panel back where it floated from, then closes the window. */
  readonly onClose: () => void;
  /** False for a float reopened from a saved layout: its first show must
   *  leave focus with the owner. A float the user just asked for omits this. */
  readonly focus?: boolean;
  /** The owner window is closing. Drop the float without docking it, so the
   *  persisted arrangement stays floating. */
  readonly onOwnerClose?: () => void;
}

/** Mounts and closes floating tool windows. `sdk/gui` cannot mount a window,
 *  so the host supplies one — on the desktop, over `floatDockPanel` in
 *  sdk/system/windows/toolkit-app.ts. */
export interface DockFloatHost {
  /** Whether it can float a panel now. A DockLayout offers Float (and
   *  floats) only while it can. */
  available(): boolean;
  /** Mount an empty tool window; the DockLayout fills it. */
  open(request: DockFloatRequest): Promise<Window>;
  /** Close a tool window the DockLayout no longer needs. Its content has
   *  already moved out. */
  close(window: Window): void;
}
