// How a document window writes its file: one save at a time, nothing written
// that is already there, and never over what another program wrote since this
// window last read or saved it (`FileBase`, sdk/system/files.ts).
import { alertDialog } from "../dialog.ts";
import { documentSaved, documentSaveFailed } from "../documents.ts";
import type { FileBase, WriteOptions } from "../files.ts";
import type { Window } from "../../gui/toolkit.ts";

export interface DocumentSaves {
  /** The window shows the file as `file` was when it was read, which it would
   *  write back as `content`: until that differs, there is nothing to save. */
  loaded(file: FileBase | null | undefined, content: string): void;
  /** The file could not be read, or is not what this app writes: the window
   *  shows an empty document, `content`, and the user is told. Until a load
   *  succeeds, saving anything else fails rather than write over the file. */
  unreadable(content: string, error?: unknown): void;
  /** Writes `content` after every save before it. A failure is told to the
   *  user, and rejects; nothing at all is written when it is what the file
   *  was last read or written as. */
  save(content: string | Promise<string>): Promise<void>;
  settled(): Promise<void>;
}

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
      documentUnreadable(
        win,
        `“${win.label()}” could not be read. An empty document is shown instead, and the file is left as it is.`,
        error,
      );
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

/** Whether a stored body is the JSON object a document app keeps, or a new
 *  file's nothing. */
export function isDocumentBody(body: unknown): boolean {
  if (body === undefined || body === null) return true;
  if (typeof body !== "string") return false;
  if (!body.trim()) return true;
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

export function saveQueue(
  write: (content: string, base: FileBase | null) => Promise<FileBase>,
  told: { saved(): void; failed(error: unknown): void; unreadable?(error: unknown): void } = {
    saved: () => {},
    failed: () => {},
  },
): DocumentSaves {
  let tail: Promise<void> = Promise.resolve();
  let waiting = 0;
  let saved: string | undefined;
  let base: FileBase | null = null;
  let refused = false;
  const written = (file: FileBase | null | undefined) => {
    base = file ? { modifiedAt: file.modifiedAt, size: file.size } : null;
  };
  return {
    loaded(file, content) {
      refused = false;
      saved = content;
      written(file);
      told.saved();
    },
    unreadable(content, error) {
      saved = content;
      if (refused) return;
      refused = true;
      told.unreadable?.(error);
    },
    save(snapshot) {
      // Observe a rejected snapshot at once, even while an earlier write is
      // pending. Awaiting it inside the queue keeps the order; the rejection
      // still reaches this save's caller.
      if (typeof snapshot !== "string") void snapshot.catch(() => {});
      const run = async () => {
        try {
          const content = typeof snapshot === "string" ? snapshot : await snapshot;
          if (content !== saved) {
            if (refused)
              throw new Error(
                "The file could not be read when it was opened, so it is not replaced.",
              );
            written(await write(content, base));
            saved = content;
          }
        } catch (error) {
          told.failed(error);
          throw error;
        } finally {
          waiting--;
        }
        told.saved();
      };
      // With nothing before it a save starts at once: a page that is going
      // away gives no later turn.
      const pending = waiting++ ? tail.catch(() => {}).then(run) : run();
      tail = pending;
      return pending;
    },
    settled: () => tail,
  };
}
