// Wrench run-time commands — pure, no DOM. A form's Commands-panel commands,
// toolbar slot, title list and popups are Wren over the generated toolkit
// (the prelude's commands_(), R4), and so are its tray's: a Store's history
// is the window's UndoHistory (R6), a Share's Share… a Command (R5). What is
// left here: the title list a shared document appends to.

import type { Window } from "../../gui/toolkit.ts";

/** A shared document's YoreLink… / Stop YoreLink command's id. Not the
 *  `<app>.share` the desktop's apps use: a made app's id is no command
 *  namespace of its own (its form's commands are bare names), and `doc.*`
 *  is the document system's, so the run window names it for what it shares. */
export const DOCUMENT_SHARE_COMMAND = "document.share";

/** Puts system commands at the end of the window's title list, after a
 *  rule when the form listed its own. */
export function appendTitleCommands(window: Window, ids: readonly string[]): void {
  if (!ids.length) return;
  const own = window.getTitleCommands();
  window.titleCommands([...own, ...(own.length ? ["separator"] : []), ...ids]);
}
