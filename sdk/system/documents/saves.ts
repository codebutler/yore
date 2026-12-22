// How a document window writes its file: one save at a time, nothing written
// that is already there, and never over what another program wrote since this
// window last read or saved it (`FileBase`, sdk/system/files.ts).
import { documentSaved, documentSaveFailed } from "../documents.ts";
import type { FileBase, WriteOptions } from "../files.ts";
import type { Window } from "../../gui/toolkit.ts";

export interface DocumentSaves {
  /** The window shows the file as `file` was when it was read, which it would
   *  write back as `content`: until that differs, there is nothing to save. */
  loaded(file: FileBase | null | undefined, content: string): void;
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
  });
}

export function saveQueue(
  write: (content: string, base: FileBase | null) => Promise<FileBase>,
  told: { saved(): void; failed(error: unknown): void } = { saved: () => {}, failed: () => {} },
): DocumentSaves {
  let tail: Promise<void> = Promise.resolve();
  let waiting = 0;
  let saved: string | undefined;
  let base: FileBase | null = null;
  const written = (file: FileBase | null | undefined) => {
    base = file ? { modifiedAt: file.modifiedAt, size: file.size } : null;
  };
  return {
    loaded(file, content) {
      saved = content;
      written(file);
      told.saved();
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
