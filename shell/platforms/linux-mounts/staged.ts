// Files that are written to, for a side that takes whole ones only (WebDAV, a
// phone): each is a file of this computer until its program closes it, or asks
// for it to be on the disk. That is when it is sent, and when the program hears
// whether it was taken.
//
// Until the other side has it as it is, a note lies beside it with its path
// there: what is found with one after this process was killed is not thrown away.
// Both are soon on the disk, for a computer that goes off.
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import {
  copyFile,
  constants,
  link,
  mkdir,
  open as openFile,
  readFile,
  rename,
  rm,
  stat,
  type FileHandle,
} from "node:fs/promises";
import { join, parse } from "node:path";
import type { OpenedFile } from "../../../sdk/platform/native/linux/fuse/files.ts";
import { writeAll } from "../../../sdk/platform/native/write-all.ts";

/** All who have one file open have the same. */
interface Held {
  path: string;
  users: number;
  /** Its name here. */
  readonly name: string;
  readonly file: FileHandle;
  /** Null: the other side's bytes are not here yet. */
  loaded: Promise<void> | null;
  /** Null: the other side did not say, and it is not here yet. */
  size: number | null;
  changes: number;
  sent: number;
  sending: Promise<void>;
  /** The time a program gave it. */
  time: number | null;
  isGone: boolean;
  /** Writes that have begun. */
  writing: number;
  /** What the note beside it says; null when there is none. */
  noted: string | null;
  noting: Promise<void>;
  /** Runs while something written is not on the disk here. */
  saving: ReturnType<typeof setTimeout> | null;
  /** All that was written before the last `save` is on the disk here, or could
   *  not be put there. */
  saved: Promise<void>;
  /** A write went wrong here: it is not what the program meant, and is not sent. */
  spoilt: Error | null;
}

export interface ToSend {
  /** The file here with all of it. */
  readonly name: string;
  readonly length: number;
  /** Null: when it is sent. */
  readonly modifiedAt: number | null;
}

/** Keeps what the other side did not take: `name` is the file here, and goes
 *  after this, unless it could not be kept. */
export type KeepUnsent = (path: string, name: string, error: unknown) => Promise<void>;

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/** Has the names in `folder` on the disk, too: a file's own flush does not
 *  promise that. */
async function saveNames(folder: string): Promise<void> {
  const names = await openFile(folder, "r");
  try {
    await names.sync();
  } finally {
    await names.close();
  }
}

/** Puts the file `from`, which nobody writes to any more, into `folder` too, as
 *  `name` or the next name that is free there; resolves with its path. All of
 *  it is there, or nothing. */
export async function copyInto(folder: string, name: string, from: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  const { name: stem, ext } = parse(name);
  for (let nth = 1; ; nth++) {
    const path = join(folder, nth === 1 ? name : `${stem} ${String(nth)}${ext}`);
    // On the same disk it needs no room.
    const isLinked = await link(from, path).then(
      () => true,
      () => false,
    );
    let file: FileHandle;
    try {
      file = await openFile(path, isLinked ? "r" : "wx", 0o600);
    } catch (error) {
      if ((error as { code?: string }).code === "EEXIST" && nth <= 999) continue;
      throw error;
    }
    try {
      if (!isLinked) await copyFile(from, path, constants.COPYFILE_FICLONE);
      // On the disk before the other goes.
      await file.sync();
    } catch (error) {
      // The disk is full, say. A part of it would pass for the whole.
      await rm(path, { force: true }).catch(() => {});
      throw error;
    } finally {
      await file.close();
    }
    await saveNames(folder).catch((error: unknown) => {
      // It is there. Not every disk can be asked for this.
      console.warn("[yore-mounts] the name of a kept file:", String(error));
    });
    return path;
  }
}

const NOTE = ".unsent";
/** How long what was written may be in memory only: the system waits half a
 *  minute, and what the computer had not written by then is empty. */
const SAFE_MS = 2000;

/** What is in `scratch` now, for `keepLeft`. */
export const leftIn = (scratch: string): readonly string[] => readdirSync(scratch);

/** Hands to `keep` what `left` has that was not sent, and clears the rest away.
 *  What cannot be kept, which `keep` tells the user, stays for the next time. */
export async function keepLeft(
  scratch: string,
  left: readonly string[],
  keep: (path: string, name: string) => Promise<void>,
): Promise<void> {
  const stays = new Set<string>();
  for (const each of left) {
    const file = each.slice(0, -NOTE.length);
    if (!each.endsWith(NOTE) || !left.includes(file)) continue;
    try {
      const path = await readFile(join(scratch, each), "utf8");
      // The computer went off before its place was on the disk.
      const isKnown = path !== "" && !path.includes("\0");
      if (isKnown || (await stat(join(scratch, file))).size > 0)
        await keep(isKnown ? path : "A file", join(scratch, file));
      // At once: stopped before the last one, the next start would keep it again.
      for (const done of [file, each]) await rm(join(scratch, done), { force: true });
    } catch (error) {
      console.warn("[yore-mounts] an unsent file waits in", join(scratch, file), String(error));
      stays.add(each).add(file);
    }
  }
  for (const each of left) if (!stays.has(each)) await rm(join(scratch, each), { force: true });
}

export interface StagedFiles {
  /** Opens the file at `path`, which is `size` long on the other side. "made":
   *  it was made there just now, and is empty. "new": it is not there, and is
   *  sent also when nothing is written to it. */
  open(path: string, size: number | null, is: "there" | "made" | "new"): Promise<OpenedFile>;
  /** Whether a program writes to it. */
  has(path: string): boolean;
  /** All of those, by their paths. */
  paths(): string[];
  /** Before it goes from the other side: whoever has it open keeps it. */
  keep(path: string): Promise<void>;
  /** What was at `path`, and in it, is no more. */
  lost(path: string): void;
  moved(from: string, to: string): void;
}

export function stageFiles(options: {
  /** Where they are meanwhile. */
  readonly scratch: string;
  /** Writes the other side's bytes into `file`, all of them or an error;
   *  resolves with their length. `size`: how many it said there are. */
  load(path: string, file: FileHandle, size: number | null): Promise<number>;
  send(path: string, file: ToSend): Promise<void>;
  /** Of one that is there already. */
  setModified?(path: string, at: number): Promise<void>;
  readonly keepUnsent: KeepUnsent;
}): StagedFiles {
  const all = new Map<string, Held>();

  const load = (held: Held): Promise<void> => {
    const loaded = (held.loaded ??= options.load(held.path, held.file, held.size).then((size) => {
      held.size = size;
    }));
    loaded.catch(() => {
      if (held.loaded === loaded) held.loaded = null;
    });
    return loaded;
  };

  /** Has the note beside it say what is so by now. */
  const note = (held: Held): Promise<void> => {
    const noting = held.noting.then(async () => {
      const isUnsent = held.writing > 0 || held.sent !== held.changes;
      const says = isUnsent && !held.isGone && !held.spoilt ? held.path : null;
      if (says === held.noted) return;
      const at = held.name + NOTE;
      if (says === null) await rm(at, { force: true });
      else {
        const file = await openFile(`${at}~`, "w", 0o600);
        try {
          await file.writeFile(says);
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(`${at}~`, at);
        // Or a power cut leaves only the other one.
        await saveNames(options.scratch);
      }
      held.noted = says;
    });
    held.noting = noting.catch(() => {});
    return noting;
  };
  /** One that says too much is only a copy too many. */
  const noteSafely = (held: Held) =>
    note(held).catch((error: unknown) => {
      console.warn("[yore-mounts] a note on an unsent file:", String(error));
    });

  /** Has it on the disk here, unless it was sent. */
  const save = (held: Held): Promise<void> => {
    clearTimeout(held.saving ?? undefined);
    held.saving = null;
    if (held.sent === held.changes) return held.saved;
    return (held.saved = Promise.all([held.saved, held.file.datasync()]).then(
      () => {},
      (error: unknown) => {
        console.warn("[yore-mounts] an unsent file is not on the disk:", String(error));
      },
    ));
  };
  const saveSoon = (held: Held) => {
    held.saving ??= setTimeout(() => void save(held), SAFE_MS);
  };

  /** Changes the file here by `work`, with a note of it first. */
  const change = async (held: Held, work: () => Promise<void>): Promise<void> => {
    held.writing++;
    try {
      try {
        await note(held);
      } catch (error) {
        held.spoilt = asError(error);
        throw error;
      }
      await work();
      held.time = null;
      held.changes++;
      saveSoon(held);
    } finally {
      held.writing--;
      void noteSafely(held);
    }
  };

  /** Sends it, unless the other side has it as it is. */
  const send = (held: Held): Promise<void> => {
    const sending = held.sending.then(async () => {
      while (held.sent !== held.changes && !held.isGone) {
        if (held.spoilt) throw held.spoilt;
        const { changes, name, time: modifiedAt } = held;
        const length = held.size ?? 0;
        // On the disk here meanwhile. The program waits for that only when the
        // other side does not take it: then this is all there is of it.
        const saved = save(held);
        try {
          await options.send(held.path, { name, length, modifiedAt });
        } catch (error) {
          await saved;
          throw error;
        }
        held.sent = changes;
      }
      // Before the program goes on: the next start would say it was not sent.
      await noteSafely(held);
    });
    held.sending = sending.catch(() => {});
    return sending;
  };

  const within = (path: string) =>
    [...all.values()].filter((each) => each.path === path || each.path.startsWith(`${path}/`));
  const drop = (held: Held) => {
    if (all.get(held.path) === held) all.delete(held.path);
  };

  return {
    async open(path, size, is) {
      let held = all.get(path);
      if (!held) {
        const name = join(options.scratch, randomUUID());
        const file = await openFile(name, "wx+", 0o600);
        held = all.get(path);
        if (held) {
          await file.close();
          await rm(name, { force: true });
        } else {
          held = {
            path,
            users: 0,
            name,
            file,
            loaded: is !== "there" || size === 0 ? Promise.resolve() : null,
            size,
            changes: is === "new" ? 1 : 0,
            sent: 0,
            sending: Promise.resolve(),
            time: null,
            isGone: false,
            writing: 0,
            noted: null,
            noting: Promise.resolve(),
            saving: null,
            saved: Promise.resolve(),
            spoilt: null,
          };
          all.set(path, held);
        }
      }
      const mine = held;
      mine.users++;
      return {
        size: mine.size,
        async read(at, count) {
          await load(mine);
          const bytes = new Uint8Array(count);
          const { bytesRead } = await mine.file.read(bytes, 0, count, at);
          return bytes.subarray(0, bytesRead);
        },
        async write(at, bytes) {
          await load(mine);
          await change(mine, async () => {
            try {
              await writeAll(mine.file, bytes, at);
            } catch (error) {
              mine.spoilt = asError(error);
              throw error;
            }
            mine.size = Math.max(mine.size ?? 0, at + bytes.length);
          });
        },
        async resize(length) {
          // What is being sent has the length it began with.
          await mine.sending;
          if (length === 0) mine.loaded ??= Promise.resolve();
          else await load(mine);
          await change(mine, async () => {
            await mine.file.truncate(length);
            mine.size = length;
            // With nothing left of it, it begins anew.
            if (length === 0) mine.spoilt = null;
          });
        },
        settle: () => send(mine),
        async setModified(at) {
          mine.time = at;
          if (mine.sent === mine.changes && !mine.isGone)
            await options.setModified?.(mine.path, at);
        },
        async close() {
          let waits = false;
          try {
            await send(mine);
          } catch (error) {
            // Few programs hear what closing a file says, and some have deleted
            // their own by now.
            if (mine.users === 1 && !mine.spoilt)
              waits = await options.keepUnsent(mine.path, mine.name, error).then(
                () => false,
                (why: unknown) => {
                  void noteSafely(mine);
                  console.warn("[yore-mounts] an unsent file waits in", mine.name, String(why));
                  return true;
                },
              );
            throw error;
          } finally {
            if (--mine.users === 0) {
              drop(mine);
              clearTimeout(mine.saving ?? undefined);
              await mine.saved;
              await mine.file.close();
              await mine.noting;
              if (!waits)
                for (const each of [mine.name, mine.name + NOTE])
                  await rm(each, { force: true }).catch(() => {});
            }
          }
        },
      };
    },
    has: (path) => all.has(path),
    paths: () => [...all.keys()],
    async keep(path) {
      const held = all.get(path);
      if (held) await load(held);
    },
    lost(path) {
      for (const held of within(path)) {
        held.isGone = true;
        drop(held);
        void noteSafely(held);
      }
    },
    moved(from, to) {
      for (const held of within(from)) {
        drop(held);
        held.path = to + held.path.slice(from.length);
        all.set(held.path, held);
        void noteSafely(held);
      }
    },
  };
}
