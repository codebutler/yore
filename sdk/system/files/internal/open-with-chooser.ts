// Who asks the user which app opens a file nothing claims: the desktop's
// "Open With…" dialog (shell/file-manager/open-with-dialog.ts). That dialog is
// shell chrome, so the file opener does not import it: the YoreOS shell
// provides it at boot (shell/boot.ts), and a host that provides none (a
// standalone app) carries no file manager. Asking with nothing provided says
// so to the user instead of doing nothing.

import type { DialogParent } from "../../dialog.ts";
import type { OpenableEntry } from "./open-with-app.ts";

/** Asks which app opens `entry`, and opens it with the one chosen. */
export type OpenWithChooser = (entry: OpenableEntry, parent: DialogParent) => Promise<void>;

let provider: (() => Promise<OpenWithChooser>) | null = null;

/** Install the Open With chooser. The shell calls this once at boot; `load`
 *  runs the first time a file needs one. */
export function provideOpenWithChooser(load: () => Promise<OpenWithChooser>): () => void {
  provider = load;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (provider === load) provider = null;
  };
}

/** The installed chooser, or null when the host provides none. */
export function loadOpenWithChooser(): Promise<OpenWithChooser> | null {
  return provider ? provider() : null;
}
