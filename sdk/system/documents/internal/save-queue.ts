// The order a document's saves keep: one at a time, nothing written that is
// already there, and each knowing what the one before it left in the file
// (`FileBase`, sdk/system/files.ts). It has no window and shows nothing.
import type { FileBase } from "../../files.ts";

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
