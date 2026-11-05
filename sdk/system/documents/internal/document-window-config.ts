// The document a window built in code shows, for the desktop that mounts it.
// `Window.show()` is sdk/gui, which cannot name a DocumentCfg; a program that
// makes a document window (a Wrench made app's document form) declares it on
// the window here before showing it, and the desktop's window host
// (shell/desktop-host-services.ts) mounts the window with the document
// chrome — commands, drafts, rename-follow and the close prompt — as a
// manifest's `document:` would.
//
// The file comes with it: a document window's instance key is its file's
// inode, and the chrome finds the file through it (`currentPath`). Without
// one a made app's draft was never a draft to the chrome — it closed with no
// "Delete this draft?", its title never showed it unsaved, and it never
// joined the recents.

import type { Window } from "../../../gui/toolkit.ts";
import type { DocumentCfg } from "../model.ts";

/** The document a built window shows: the app's cfg and the file's inode. */
export interface DocumentWindowDocument {
  readonly cfg: DocumentCfg;
  readonly file: string;
}

const configs = new WeakMap<Window, DocumentWindowDocument>();

/** `win` shows the document `file` (an inode): mount it with `cfg`'s
 *  document chrome. Set before the window is shown; null takes it back. */
export function setDocumentWindowConfig(win: Window, doc: DocumentWindowDocument | null): void {
  if (doc) configs.set(win, doc);
  else configs.delete(win);
}

/** The manifest fields a document window built in code mounts with. */
export function documentWindowConfig(win: Window): {
  document?: DocumentCfg;
  instanceKey?: string;
} {
  const doc = configs.get(win);
  return doc ? { document: doc.cfg, instanceKey: doc.file } : {};
}
