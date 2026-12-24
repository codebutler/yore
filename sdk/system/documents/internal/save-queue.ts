// The order a document's saves keep: one at a time, nothing written that is
// already there, and each knowing what the one before it left in the file
// (`FileBase`, sdk/system/files.ts). A save that another program's change
// refuses waits for the user's answer, and the saves behind it with it; what
// they are to write is kept meanwhile (answered-save.ts). It has no window and
// shows nothing.
import { YoreError } from "../../../std/errors.ts";
import type { FileBase } from "../../files.ts";
import type { AskedSave, SaveAnswer } from "../../files/internal/answered-save.ts";
import { isSameFile } from "./file-watch.ts";

export interface DocumentSaves<T = string> {
  /** The window shows the file as `file` was when it was read, which it would
   *  write back as `content`: until that differs, there is nothing to save. A
   *  window that can't say what it would write leaves it out, and gives nothing
   *  in its place, which could be written. */
  loaded(file: FileBase | null | undefined, content?: T): void;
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
  /** Another program may have changed the file; `look` says how it is now. The
   *  window shows it when it holds nothing unsaved. Otherwise its save asks the
   *  user whose version stays, and in a shared document the user is asked
   *  anyway: the others would see it change too. */
  fileChanged(look: () => Promise<FileBase | null | undefined>): Promise<void>;
}

/** What a document window does when another program has changed its file. */
export interface ChangedFile {
  /** Whether others work on the document too. */
  isShared(): boolean;
  /** Saves what the window holds, if that is not in the file yet. */
  flush(): Promise<void>;
  /** Whose version stays; null: not decided, and nothing is written. */
  ask(): Promise<SaveAnswer | null>;
  /** Before the file's version is taken: ends the window's sharing, and saves
   *  (without waiting for it) what the window holds then. */
  release(): Promise<void>;
  /** Shows the file as it is now, and says so (`loaded`). `ifUnedited`: not
   *  when the user has gone on by the time it is read. */
  reload(options?: { ifUnedited?: boolean }): Promise<void>;
}

const UNDECIDED = "EUNDECIDED";

/** Whether a save failed only because the user has not said whose version
 *  stays. The next one asks again. */
export function isUndecidedSave(error: unknown): boolean {
  return codeOf(error) === UNDECIDED;
}

export function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

export interface SaveTold {
  /** A save begins, or the window shows the file. What it answers goes to that
   *  one's `saved`. */
  saving?(): number | undefined;
  saved(changes?: number): void;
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
  holds: () => T | undefined = () => undefined,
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
  let writes = 0;
  /** The user has left the question open: the next save asks it again, and
   *  nothing else does. */
  let isOpen = false;
  /** The window is being given the file: in place of what it holds, or only if
   *  the user does not go on typing meanwhile. */
  let reloading: "instead" | "if-unedited" | null = null;
  /** While the user is asked: what the window came to hold since is being
   *  kept, one after the other. */
  let keeping: Promise<void> | null = null;
  const written = (file: FileBase | null | undefined) => {
    isOpen = false;
    writes++;
    base = file
      ? { modifiedAt: file.modifiedAt, size: file.size, generation: file.generation }
      : null;
  };
  const isBase = (file: FileBase) => base !== null && isSameFile(file, base);

  /** What the window holds now, or else what it last wanted to save. */
  async function latest(): Promise<T | undefined> {
    let now: T | undefined;
    try {
      now = holds();
    } catch (error) {
      console.warn("[document] the window can't say what it holds:", error);
    }
    return now ?? (await Promise.resolve(newest).catch(() => undefined));
  }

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
    return asked(asker, content);
  }

  /** The same, once it is known that the file is another. */
  async function asked(asker: ChangedFile, content: T): Promise<boolean> {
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
      isOpen = true;
      // (The next save asks also when the text is again what it was.)
      saved = undefined;
      throw new YoreError("Another program changed the file", UNDECIDED);
    }
    if (answer === "mine") {
      written(await write(content, base, answer));
      saved = content;
      return true;
    }
    await asker.release();
    // The window goes on until now: its latest is the version that is kept.
    const mine = (await latest()) ?? content;
    await write(mine, base, answer);
    reads++;
    reloading = "instead";
    try {
      await asker.reload();
    } finally {
      reloading = null;
    }
    return false;
  }

  /** Shows the file in a window that holds nothing unsaved. */
  async function reload(asker: ChangedFile): Promise<void> {
    reloading = "if-unedited";
    try {
      await asker.reload({ ifUnedited: true });
    } catch (error) {
      console.warn("[document] the file as it is now is not shown:", error);
    } finally {
      reloading = null;
    }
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

  /** Runs `run` after every save before it. With nothing before it it starts at
   *  once: a page that is going away gives no later turn. */
  function next(run: () => Promise<void>): Promise<void> {
    const last = async () => {
      try {
        await run();
      } finally {
        waiting--;
      }
    };
    const pending = waiting++ ? tail.catch(() => {}).then(last) : last();
    tail = pending;
    return pending;
  }

  /** Whether the window and the file are to each other as they are now. */
  function unmoved(): () => boolean {
    const then = [reads, writes, undecided];
    return () => [reads, writes, undecided].every((count, i) => count === then[i]);
  }

  return {
    loaded(file, content) {
      refused = false;
      reloading = null;
      reads++;
      saved = content;
      newest = content;
      written(file);
      told.saved(told.saving?.());
    },
    unreadable(content, error) {
      saved = content;
      newest = content;
      if (refused) return;
      refused = true;
      told.unreadable?.(error);
    },
    save(snapshot) {
      // The window is about to show the file: what it holds is kept already.
      if (reloading === "instead") return Promise.resolve();
      // Observe a rejected snapshot at once, even while an earlier write is
      // pending. Awaiting it inside the queue keeps the order; the rejection
      // still reaches this save's caller.
      if (snapshot instanceof Promise) void snapshot.catch(() => {});
      newest = snapshot;
      const changes = told.saving?.();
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
        }
        // (A window that shows the file has said so: `loaded`.)
        if (mine) told.saved(changes);
      };
      return next(run);
    },
    async fileChanged(look) {
      // One question is asked at a time, and its answer goes for the newest.
      if (keeping || isOpen) return;
      await tail.catch(() => {});
      const isUnmoved = unmoved();
      const file = await look();
      const asker = changed();
      if (!file || !asker || isBase(file) || !isUnmoved()) return;
      try {
        // What it has not saved yet it asks about in its own way.
        if (!asker.isShared()) await asker.flush();
      } catch {
        return;
      }
      // Between two saves, and only if none of them had anything to write.
      return next(async () => {
        if (!isUnmoved()) return;
        const held = newest === undefined ? saved : await Promise.resolve(newest).catch(() => {});
        // (A window whose save failed holds what is nowhere else.)
        if (!asker.isShared()) return held === saved ? reload(asker) : undefined;
        const changes = told.saving?.();
        const shown = (await latest()) ?? saved;
        if (shown === undefined) return;
        try {
          if (await asked(asker, shown)) told.saved(changes);
        } catch (error) {
          told.failed(error);
        }
      });
    },
    // (What reloads may wait for the saves, and is itself part of the last.)
    settled: () => (reloading ? Promise.resolve() : tail),
  };
}
