// The order a document's saves keep: one at a time, nothing written that is
// already there, and each knowing what the one before it left in the file
// (`FileBase`, sdk/system/files.ts). A save that another program's change
// refuses waits for the user's answer, and the saves behind it with it; what
// they are to write is kept meanwhile (answered-save.ts). It has no window and
// shows nothing.
import { YoreError } from "../../../std/errors.ts";
import type { FileBase } from "../../files.ts";
import type { AskedSave, SaveAnswer } from "../../files/internal/answered-save.ts";

export interface DocumentSaves<T = string> {
  /** The window shows the file as `file` was when it was read, which it would
   *  write back as `content`: until that differs, there is nothing to save. */
  loaded(file: FileBase | null | undefined, content: T): void;
  /** The file could not be read, or is not what this app writes: the window
   *  shows an empty document, `content`, and the user is told. Until a load
   *  succeeds, saving anything else fails rather than write over the file. */
  unreadable(content: T, error?: unknown): void;
  /** Writes `content` after every save before it. A failure is told to the
   *  user, and rejects; nothing at all is written when it is what the file
   *  was last read or written as, or when the window has read the file anew
   *  by the time it is due. */
  save(content: T | Promise<T>): Promise<void>;
  settled(): Promise<void>;
}

/** What a document window does when another program has changed its file. */
export interface ChangedFile {
  /** Whose version stays; null: not decided, and nothing is written. */
  ask(): Promise<SaveAnswer | null>;
  /** Before the file's version is taken: ends the window's sharing, and saves
   *  (without waiting for it) what the window holds then. */
  release(): Promise<void>;
  /** Shows the file as it is now, and says so (`loaded`). */
  reload(): Promise<void>;
}

const UNDECIDED = "EUNDECIDED";

/** Whether a save failed only because the user has not said whose version
 *  stays. The next one asks again. */
export function isUndecidedSave(error: unknown): boolean {
  return codeOf(error) === UNDECIDED;
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

export interface SaveTold {
  saved(): void;
  failed(error: unknown): void;
  unreadable?(error: unknown): void;
}

export function saveQueue<T = string>(
  write: (content: T, base: FileBase | null, answer?: AskedSave) => Promise<FileBase>,
  told: SaveTold = {
    saved: () => {},
    failed: () => {},
  },
  changed: () => ChangedFile | null | undefined = () => null,
): DocumentSaves<T> {
  let tail: Promise<void> = Promise.resolve();
  let waiting = 0;
  let saved: T | undefined;
  let base: FileBase | null = null;
  let refused = false;
  /** What the window last wanted to save. */
  let newest: T | Promise<T> | undefined;
  /** How often the window has read the file, and how often the user has left
   *  the question open: a save from before either is not made any more. */
  let reads = 0;
  let undecided = 0;
  let reloading = false;
  /** While the user is asked: what the window came to hold since is being
   *  kept, one after the other. */
  let keeping: Promise<void> | null = null;
  const written = (file: FileBase | null | undefined) => {
    base = file ? { modifiedAt: file.modifiedAt, size: file.size } : null;
  };

  /** Writes `content`, or does what the user says when another program has
   *  changed the file. False: the window shows the file instead. */
  async function writeOrAsk(content: T): Promise<boolean> {
    let asker: ChangedFile | null | undefined;
    try {
      written(await write(content, base));
      saved = content;
      return true;
    } catch (error) {
      asker = codeOf(error) === "ECHANGED" ? changed() : null;
      if (!asker) throw error;
    }
    keeping = Promise.resolve();
    let answer: SaveAnswer | null;
    try {
      answer = await asker.ask();
    } finally {
      const kept: Promise<void> = keeping;
      keeping = null;
      await kept;
    }
    if (answer === null) {
      undecided++;
      throw new YoreError("Another program changed the file", UNDECIDED);
    }
    if (answer === "mine") {
      written(await write(content, base, answer));
      saved = content;
      return true;
    }
    await asker.release();
    // The window goes on until now: its latest is the version that is kept.
    const mine = (await Promise.resolve(newest).catch(() => undefined)) ?? content;
    await write(mine, base, answer);
    reads++;
    reloading = true;
    try {
      await asker.reload();
    } finally {
      reloading = false;
    }
    return false;
  }

  async function keepMeanwhile(before: Promise<void>, snapshot: T | Promise<T>): Promise<void> {
    await before;
    try {
      await write(await snapshot, base, "open");
    } catch (error) {
      // What the window held as it asked is kept, and it holds this still.
      console.warn("[document] not kept while asking:", error);
    }
  }

  return {
    loaded(file, content) {
      refused = false;
      reloading = false;
      reads++;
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
      // The window is about to show the file: what it holds is kept already.
      if (reloading) return Promise.resolve();
      // Observe a rejected snapshot at once, even while an earlier write is
      // pending. Awaiting it inside the queue keeps the order; the rejection
      // still reaches this save's caller.
      if (snapshot instanceof Promise) void snapshot.catch(() => {});
      newest = snapshot;
      if (keeping) keeping = keepMeanwhile(keeping, snapshot);
      const since = { reads, undecided };
      const run = async () => {
        let mine = true;
        try {
          const content = snapshot instanceof Promise ? await snapshot : snapshot;
          if (since.reads !== reads) return;
          if (content !== saved) {
            if (refused) throw new Error("The file couldn’t be read, so it is not replaced.");
            // One question is asked for all the saves that were waiting.
            if (since.undecided !== undecided)
              throw new YoreError("Another program changed the file", UNDECIDED);
            mine = await writeOrAsk(content);
          }
        } catch (error) {
          told.failed(error);
          throw error;
        } finally {
          waiting--;
        }
        // (A window that shows the file has said so: `loaded`.)
        if (mine) told.saved();
      };
      // With nothing before it a save starts at once: a page that is going
      // away gives no later turn.
      const pending = waiting++ ? tail.catch(() => {}).then(run) : run();
      tail = pending;
      return pending;
    },
    // (What reloads may wait for the saves, and is itself part of the last.)
    settled: () => (reloading ? Promise.resolve() : tail),
  };
}
