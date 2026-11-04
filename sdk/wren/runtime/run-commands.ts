// Wrench run-time commands — pure, no DOM. A form's Commands-panel commands,
// toolbar slot, title list and popups are Wren over the generated toolkit
// (the prelude's commands_(), R4), and so are its tray's: a Store's history
// is the window's UndoHistory (R6), a Share's Share… a Command (R5). What is
// left here: the title list a shared document appends to, and how a desktop
// visual's form takes keys.

import type { Command, Window } from "../../gui/toolkit.ts";
import type { ChordSample } from "../../gui/shortcuts.ts";
import { matchesLiveCommandKey } from "../../gui/internal/key-hold-policy.ts";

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

/** How a desktop visual's form (a wallpaper) takes a key from the desktop:
 *  "all" — its KeyDown/KeyUp handlers, its Default/Cancel buttons and its
 *  commands' keys, while no window is active (the desktop has the focus);
 *  "form" — while a window is active, only what its own KeyDown/KeyUp
 *  handlers opted it into (its buttons too, as before), never its
 *  commands; "none" — nothing: a window is active and the form only has
 *  command keys, which are never taken from inside a window. */
export type DesktopKeyRoute = "all" | "form" | "none";

/** The route a key takes to a desktop visual's form now. */
export function desktopKeyRoute(handlesKeys: boolean, windowActive: boolean): DesktopKeyRoute {
  if (!windowActive) return "all";
  return handlesKeys ? "form" : "none";
}

/** A wallpaper leaves desktop icons' Enter and Escape alone unless its form
 *  handles keys or a live command claims this exact chord. */
export function desktopVisualTakesKey(
  handlesKeys: boolean,
  windowActive: boolean,
  commands: readonly Command[],
  sample: ChordSample,
): boolean {
  return (
    desktopKeyRoute(handlesKeys, windowActive) !== "none" &&
    (handlesKeys || matchesLiveCommandKey(commands, sample))
  );
}
