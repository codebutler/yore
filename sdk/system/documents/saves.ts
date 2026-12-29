// How a document window writes its file: one save at a time, nothing written
// that is already there, and never over what another program wrote since this
// window last read or saved it (`FileBase`, sdk/system/files.ts).
import { alertDialog } from "../dialog.ts";
import { documentSaved, documentSaveFailed } from "../documents.ts";
import { saveQueue, type DocumentSaves } from "./internal/save-queue.ts";
import type { FileBase, WriteOptions } from "../files.ts";
import type { Window } from "../../gui/toolkit.ts";

export { saveBeforeClose, type DocumentClosing } from "./internal/document-close-lifecycle.ts";
export { saveQueue, type DocumentSaves } from "./internal/save-queue.ts";

export function documentSaves(
  win: Window,
  write: (content: string, options: WriteOptions) => Promise<FileBase>,
): DocumentSaves {
  return saveQueue((content, base) => write(content, { window: win, ...(base ? { base } : {}) }), {
    saved: () => {
      documentSaved(win);
    },
    failed: (error) => {
      documentSaveFailed(win, error);
    },
    unreadable: (error) => {
      documentUnreadable(win, `Can’t read “${win.label()}”. The file was not changed.`, error);
    },
  });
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
