// History (`edit.history`) on any window whose history is labeled (has a
// timeline): the document windows' History panel, for a window that shows
// no document — a program's form with an undoable model. It is there while
// the window has such a history. A document window has the same row as
// `doc.history` and gets none of its own.

import { Command } from "../../../gui/commands.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { getWindowHistory, onWindowHistoryChange } from "./window-policy-state.ts";

export const WINDOW_HISTORY_COMMAND = "edit.history";

/** Give `win` its History command while its history has a timeline. */
export function addHistoryCommand(win: Window): () => void {
  if (frameSystem(win).isDocument()) return () => {};
  const command = new Command(WINDOW_HISTORY_COMMAND, "History")
    .icon("clock")
    .group("Edit")
    .onRun(() => {
      // documents.ts mounts the panel; loaded on first use (it imports the
      // window system).
      void import("../../documents.ts").then(({ showDocumentHistory }) => {
        showDocumentHistory(win);
      });
    });
  const sync = () => {
    const labeled = !!getWindowHistory(win)?.timeline;
    const present = win.command(WINDOW_HISTORY_COMMAND) === command;
    if (labeled && !present && !win.command(WINDOW_HISTORY_COMMAND))
      frameSystem(win).addCommand(command);
    else if (!labeled && present) win.removeCommand(WINDOW_HISTORY_COMMAND);
  };
  const stop = onWindowHistoryChange(win, sync);
  sync();
  return () => {
    stop();
    if (win.command(WINDOW_HISTORY_COMMAND) === command) win.removeCommand(WINDOW_HISTORY_COMMAND);
  };
}
