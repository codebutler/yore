// The document a window built in code shows, for the desktop that mounts it.
// `Window.show()` is sdk/gui, which cannot name a DocumentCfg; a program that
// makes a document window (a Wrench made app's document form) declares it on
// the window here before showing it, and the desktop's window host
// (shell/desktop-host-services.ts) mounts the window with the document
// chrome — commands, drafts, rename-follow and the close prompt — as a
// manifest's `document:` would.

import type { Window } from "../../../gui/toolkit.ts";
import type { DocumentCfg } from "../model.ts";

const configs = new WeakMap<Window, DocumentCfg>();

/** `win` shows a document: mount it with `cfg`'s document chrome. Set before
 *  the window is shown; null takes it back. */
export function setDocumentWindowConfig(win: Window, cfg: DocumentCfg | null): void {
  if (cfg) configs.set(win, cfg);
  else configs.delete(win);
}

/** The manifest fields a document window built in code mounts with. */
export function documentWindowConfig(win: Window): { document?: DocumentCfg } {
  const cfg = configs.get(win);
  return cfg ? { document: cfg } : {};
}
