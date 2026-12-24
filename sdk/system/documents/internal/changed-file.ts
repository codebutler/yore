// A document window whose file another program has changed while it held edits
// of its own: whose version stays, and how the window takes the other one
// (save-queue.ts). It runs where the app does: its document, history and
// sharing are there.
import { messageDialog } from "../../dialog.ts";
import { getWindowHistory, getWindowRevert } from "../../windows/internal/window-policy-state.ts";
import type { DocWin } from "../model.ts";
import { askForSave, endDocumentSharing, isDocumentShared } from "./last-save.ts";
import type { ChangedFile } from "./save-queue.ts";

const KEEP = "Keep Mine";
const TAKE = "Use Theirs";

/** The step a window's history gets for it: one for a file that goes on
 *  changing. */
const STEP = { label: "File changed", joins: true } as const;

/** `isBusy`: whether the user is in the middle of something in `win` that is not
 *  in its document yet. */
export function changedFile(win: DocWin, isBusy: () => boolean): ChangedFile {
  return {
    isShared: () => isDocumentShared(win),
    async flush() {
      await getWindowRevert(win)?.flush?.();
    },
    async ask() {
      // Nobody is there to answer, so nothing is replaced: what the window
      // held goes to the file's history.
      if (win.isClosed()) return "theirs";
      const answer = await askForSave(win, () =>
        messageDialog(
          `Another program changed “${win.label()}”. Keep your version?`,
          // (A dialog that is open there may hold what the user has typed.)
          { title: "File Changed", buttons: [KEEP, TAKE], parent: win, over: true },
        ),
      );
      if (answer === KEEP) return "mine";
      return answer === TAKE || win.isClosed() ? "theirs" : null;
    },
    async release() {
      if (win.isClosed()) return;
      // It may still bring in what the others wrote.
      await endDocumentSharing(win);
      void Promise.resolve(getWindowRevert(win)?.flush?.()).catch(() => {});
    },
    async reload({ ifUnedited = false } = {}) {
      if (win.isClosed()) return;
      const replacing = () => {
        if (ifUnedited && isBusy()) return false;
        getWindowHistory(win)?.record?.(STEP);
        return true;
      };
      await getWindowRevert(win)?.apply?.({ ifUnedited, replacing });
    },
  };
}
