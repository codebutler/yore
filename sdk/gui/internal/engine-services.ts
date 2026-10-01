// The desktop services an EngineSurface needs and a program does not supply:
// the Gecko browser's disc, sockets, dialogs and context menu
// (sdk/lib/gecko/controller.ts). sdk/gui cannot import sdk/lib, so the shell
// installs them at boot, the way it installs the painter-worker spawner. A
// Gecko surface on a desktop without them reports an error when it loads.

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
