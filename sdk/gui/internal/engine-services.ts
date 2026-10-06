// The desktop services an EngineSurface needs and a program does not supply:
// the Gecko browser's disc, sockets, dialogs and context menu
// (sdk/lib/gecko/controller.ts), and the alert that says an engine cannot
// start while another holds the emscripten slot. sdk/gui cannot import
// sdk/lib or show a dialog, so the shell installs them at boot, the way it
// installs the painter-worker spawner. A Gecko surface on a desktop without
// them reports an error when it loads; a busy surface without them says so
// only on itself.

import type { GeckoSurfaceController } from "../../platform/renderer/engine-surface-contract.ts";
import type { Window } from "./widgets/window.ts";

/** Makes the Gecko services for one surface. `owner` answers the window the
 *  surface is in when it is asked (its prompts are sheets on that window). */
export type GeckoServices = (owner: () => Window | null) => GeckoSurfaceController;

let gecko: GeckoServices | null = null;

/** Install the desktop's Gecko services (the shell does, once). */
export function provideGeckoServices(services: GeckoServices | null): void {
  gecko = services;
}

/** The Gecko services for one surface, or null where none are installed. */
export function geckoServices(owner: () => Window | null): GeckoSurfaceController | null {
  return gecko ? gecko(owner) : null;
}

/** An engine could not start because another holds the emscripten slot. */
export interface EngineBusyNotice {
  /** The engine that could not start ("DOOM"). */
  readonly engine: string;
  /** The engine holding the slot ("ClassiCube"). */
  readonly holder: string;
  /** Aborts when the surface goes away (its window closed, its app quit). */
  readonly signal: AbortSignal;
}

let busy: ((notice: EngineBusyNotice) => void) | null = null;

/** Install the desktop's "quit X first" alert (the shell does, once). */
export function provideEngineBusyNotice(show: ((notice: EngineBusyNotice) => void) | null): void {
  busy = show;
}

/** Tells the user an engine could not start, where a desktop can. */
export function noticeEngineBusy(notice: EngineBusyNotice): void {
  busy?.(notice);
}
