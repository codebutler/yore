// How a document window writes its file: one save at a time, nothing written
// that is already there, and never over what another program wrote since this
// window last read or saved it (`FileBase`, sdk/system/files.ts) unless the
// user says so.
import { alertDialog } from "../dialog.ts";
import { documentSaved, documentSaveFailed } from "../documents.ts";
import { answered } from "../files/internal/answered-save.ts";
import { changedFile } from "./internal/changed-file.ts";
import { composingIn, watchFile } from "./internal/file-watch.ts";
import { saveQueue, type DocumentSaves, type SaveTold } from "./internal/save-queue.ts";
import { statById, watch, type FileBase, type WriteOptions } from "../files.ts";
import type { Window } from "../../gui/toolkit.ts";

export { isUndecidedSave, saveQueue, type DocumentSaves } from "./internal/save-queue.ts";

/** The saves of the document that a window shows (a function: an app that
 *  reads the file before it has the window). `write` hands its `options` to
 *  the file system as they are. When another program has changed the file the
 *  user is asked whose version stays; the window's `setWindowRevert` shows the
 *  other one. `file` is the file's id: a window that holds nothing unsaved
 *  shows then what others write to it, and waits with that while `isBusy`: the
 *  user is in the middle of something that is not in the document yet (a stroke,
 *  a cell being typed in). */
export function documentSaves<T = string>(
  shown: Window | (() => Window | null | undefined),
  write: (content: T, options: WriteOptions) => Promise<FileBase>,
  {
    file,
    isBusy = () => false,
    ...also
  }: Partial<Pick<SaveTold, "saved" | "failed">> & {
    file?: string | null | undefined;
    isBusy?: () => boolean;
  } = {},
): DocumentSaves<T> {
  const windowOf = typeof shown === "function" ? shown : () => shown;
  let isComposing = () => false;
  const isInTheMiddle = () => isComposing() || isBusy();
  const saves = saveQueue<T>(
    (content, base, answer) => {
      const win = windowOf();
      const options = { ...(win ? { window: win } : {}), ...(base ? { base } : {}) };
      return write(content, answer ? answered(options, answer) : options);
    },
    {
      saved: () => {
        const win = windowOf();
        if (win) documentSaved(win);
        also.saved?.();
      },
      failed: (error) => {
        const win = windowOf();
        if (win) documentSaveFailed(win, error);
        also.failed?.(error);
      },
      unreadable: (error) => {
        const win = windowOf();
        if (win)
          documentUnreadable(win, `Can’t read “${win.label()}”. The file was not changed.`, error);
      },
    },
    () => {
      const win = windowOf();
      return win ? changedFile(win, isInTheMiddle) : null;
    },
  );
  const win = windowOf();
  if (file && win) {
    isComposing = composingIn(win);
    watchFile(win, file, saves.fileChanged, { statById, watch }, isInTheMiddle);
  }
  return saves;
}

/** Tells the user what is wrong with the file of `win`, on the window: a
 *  document is read before its window shows, so once it does. */
export function documentUnreadable(win: Window, message: string, error?: unknown): void {
  if (error !== undefined) console.error("[document] read failed:", error);
  let told = false;
  const tell = () => {
    if (told) return;
    told = true;
    void alertDialog(message, { title: "Can't Open Document", parent: win }).catch(
      (failure: unknown) => {
        console.error("[document] alert failed:", failure);
      },
    );
  };
  if (!win.isSuspended()) tell();
  else
    win.onSuspendedChange((suspended) => {
      if (!suspended) tell();
    });
}

/** Whether a file holds the JSON object a document app keeps, or a new
 *  file's nothing. One with content and no `body` was not read as text (its
 *  bytes are not UTF-8, or too many): it is no new file. */
export function holdsDocument(file: { readonly body?: unknown; readonly size?: unknown }): boolean {
  const { body, size } = file;
  if (body === undefined || body === null) return !(typeof size === "number" && size > 0);
  if (typeof body !== "string") return false;
  if (!body.trim()) return true;
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}
