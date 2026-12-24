// The files of the user's keyrings, and a copy of each as it last was whole.
//
// oo7 0.7.1 does not notice when a keyring cannot be written: on a full disk it
// puts an empty file, or the beginning of one, in the place of the old, and
// tells the program that its password is saved. Every other password is only in
// its memory then, and it does not start with such a file. So Yore keeps a copy
// beside each keyring, whoever changed it: the encrypted file as it is, for the
// user alone, in the same folder. When a keyring is broken the copy goes back,
// and the broken file is kept under another name.
//
// Its place is taken by linking the copy there, which needs no room on the
// disk. It gets the time of the broken file, to the nanosecond: a running oo7
// writes again only to a file of the time it knows, and has all that the copy
// has not.
//
// Several of Yore's programs look after the files, each for itself: what one
// has mended is whole to the next.
import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { YoreError } from "../../../std/errors.ts";
import { bootClock, type BootTime } from "./boot-clock.ts";
import { exchangeFiles, setFileTime } from "./file-calls.ts";
import { isSealed, opensKeyring, readKeyring, type KeyringContent } from "./keyring-format.ts";

/** None of the names may end in this: oo7 would take the file for a keyring. */
const ENDING = ".keyring";
const COPY = ".yore-copy";
/** The one before that: a file may be damaged where only its password tells. */
const OLDER = ".yore-copy-2";
const BROKEN = ".broken";
/** When a copy was put back: a link that leads nowhere, since a file with
 *  something in it may find no room then. */
const NOTE = ".yore-put-back";
/** A file of ours that is not finished. */
const NEXT = ".yore-next-";

/** One that somebody is writing, a copy of the user's own say, looks broken
 *  meanwhile: it has to stay as it is for so long. */
const STAYS_MS = 300;
const LOOKS = 5;
/** Room for what else is written at that moment. */
const SPARE_BYTES = 64 * 1024;

const FULL = "The disk is full. Make space, then try again.";
const NOT_SAVED = "This wasn’t saved. Try again.";
const NO_WRITING = "Nothing can be saved on this disk.";

/** oo7's keyrings, below the user's data folder. */
export const keyringFolder = (data: string): string => join(data, "keyrings/v1");

const codeOf = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : undefined;
const isFull = (error: unknown): boolean => ["ENOSPC", "EDQUOT"].includes(String(codeOf(error)));

interface Look {
  readonly file: bigint;
  /** When it was written, in nanoseconds. */
  readonly time: bigint;
  /** When it came to be there, or was last given another name. */
  readonly placed: bigint;
  readonly bytes: Buffer;
  readonly content: ReturnType<typeof readKeyring>;
}

/** The file as it is now; null where there is none. */
function look(path: string): Look | null {
  let file: number;
  try {
    file = openSync(path, "r");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
  try {
    const { ino, mtimeNs, ctimeNs } = fstatSync(file, { bigint: true });
    const bytes = readFileSync(file);
    return { file: ino, time: mtimeNs, placed: ctimeNs, bytes, content: readKeyring(bytes) };
  } finally {
    closeSync(file);
  }
}

const isWhole = (seen: Look | null): seen is Look & { readonly content: KeyringContent } =>
  seen !== null && typeof seen.content !== "string";

const isStill = (path: string, { file, time }: Look): boolean => {
  const now = statSync(path, { bigint: true, throwIfNoEntry: false });
  return now?.ino === file && now.mtimeNs === time;
};

/** Writes a new file to its end, or rejects as the disk does. */
export type WriteWhole = (path: string, bytes: Uint8Array) => void;

const writeWhole: WriteWhole = (path, bytes) => {
  const file = openSync(path, "wx", 0o600);
  try {
    for (let at = 0; at < bytes.length; ) {
      const wrote = writeSync(file, bytes, at);
      if (!wrote) throw new YoreError(FULL, "ENOSPC");
      at += wrote;
    }
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  if (!readFileSync(path).equals(bytes)) throw new YoreError(NOT_SAVED, "EIO");
};

/** The same file once more, under another name; a copy where the disk has no
 *  such thing. */
function linkOrCopy(from: string, to: string): void {
  try {
    linkSync(from, to);
  } catch (error) {
    if (isFull(error) || codeOf(error) === "EEXIST") throw error;
    copyFileSync(from, to, constants.COPYFILE_EXCL);
  }
}

/** Has the disk know the folder's names, as it knows the files. */
function syncFolder(folder: string): void {
  try {
    const file = openSync(folder, "r");
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  } catch (error) {
    // What was done is done; it is only not known to outlast a power cut.
    console.warn("[keyring] the disk was not waited for:", String(error));
  }
}

/** Puts what `make` makes at `path`, in one step. */
function replace(path: string, make: (next: string) => boolean): boolean {
  const next = join(dirname(path), `${NEXT}${randomUUID()}`);
  try {
    if (!make(next)) return false;
    renameSync(next, path);
  } finally {
    rmSync(next, { force: true });
  }
  syncFolder(dirname(path));
  return true;
}

/** The last copy that is whole. */
function lastCopy(
  path: string,
): (Look & { readonly content: KeyringContent; readonly from: string }) | null {
  for (const from of [path + COPY, path + OLDER]) {
    const seen = look(from);
    if (isWhole(seen)) return { ...seen, from };
  }
  return null;
}

/** Keeps a whole keyring's copy, and the one before; whether it had something
 *  new. */
function keepCopy(path: string, seen: Look, write: WriteWhole): boolean {
  const kept = look(path + COPY);
  const isKept = kept?.bytes.equals(seen.bytes) === true;
  if (isKept && kept.file !== seen.file) return false;
  if (!isKept && isWhole(kept))
    replace(path + OLDER, (next) => {
      linkOrCopy(path + COPY, next);
      return true;
    });
  const made = replace(path + COPY, (next) => {
    try {
      write(next, seen.bytes);
    } catch (error) {
      if (!isFull(error)) throw error;
      if (isKept) return false;
      // The next one to be written may come out empty: this file is as good a
      // copy, since nobody writes into it again.
      rmSync(next, { force: true });
      linkSync(path, next);
      return look(next)?.bytes.equals(seen.bytes) === true;
    }
    return true;
  });
  return made && !isKept;
}

/** Keeps the broken file under another name. What a save has just left there is
 *  a part of what the keyring has in memory: one of those is enough. */
function setAside(path: string, isOnlyOne: boolean): void {
  if (!isOnlyOne) {
    replace(path + BROKEN, (next) => {
      linkOrCopy(path, next);
      return true;
    });
    return;
  }
  for (let number = 1; ; number++)
    try {
      linkOrCopy(path, `${path}${BROKEN}-${String(number)}`);
      return;
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
}

/** What tells the time nobody can set. */
export type Clock = () => BootTime | null;

/** Notes that the file with that time was put back now. The computer's start is
 *  cut short: so long a target needs no block of its own on the disk. */
function notePutBack(path: string, time: bigint, clock: Clock): void {
  const now = clock();
  if (!now) return;
  try {
    replace(path + NOTE, (next) => {
      symlinkSync(`${now.boot.slice(0, 18)}:${String(now.since)}:${String(time)}`, next);
      return true;
    });
  } catch (error) {
    // The date tells it too, unless that is set meanwhile.
    console.warn("[keyring] it is not noted when the copy was put back:", String(error));
  }
}

/** When the file with that time was put back: "before" when the computer has
 *  started since; null when there is no such note. */
function notedPutBack(path: string, time: bigint, now: BootTime | null): number | "before" | null {
  let note: string;
  try {
    note = readlinkSync(path + NOTE);
  } catch {
    return null;
  }
  const [boot, since, of] = note.split(":");
  if (!now || of !== String(time)) return null;
  return boot === now.boot.slice(0, 18) ? Number(since) : "before";
}

/** Puts the copy in the place of `broken`; false when that is not there any
 *  more. */
function putBack(
  path: string,
  broken: Look,
  copy: string,
  isOnlyOne: boolean,
  clock: Clock,
): boolean {
  try {
    setAside(path, isOnlyOne);
  } catch (error) {
    if (isOnlyOne) throw error;
    console.warn("[keyring] what a save left is not kept:", String(error));
  }
  // Or the keyring would look like one that has something new.
  if (copy !== path + COPY)
    replace(path + COPY, (next) => {
      linkOrCopy(copy, next);
      return true;
    });
  const next = join(dirname(path), `${NEXT}${randomUUID()}`);
  try {
    linkOrCopy(copy, next);
    setFileTime(next, broken.time);
    // The keyring may have been written since, up to the last moment.
    if (!isStill(path, broken)) return false;
    if (!exchangeFiles(next, path)) renameSync(next, path);
    else if (!isStill(next, broken)) {
      exchangeFiles(next, path);
      return false;
    }
  } finally {
    rmSync(next, { force: true });
  }
  syncFolder(dirname(path));
  notePutBack(path, broken.time, clock);
  return true;
}

/** Whether what is there now was put there in the place of a broken file, and
 *  not written since. A keyring that started later, at `started`, has read it. */
function wasPutBack(path: string, { time, placed }: Look, started: number, clock: Clock): boolean {
  const now = clock();
  const noted = notedPutBack(path, time, now);
  if (noted === "before") return false;
  if (noted !== null) return noted > started;
  // By the date then, which is right as long as nobody has set it since.
  const booted = now ? Date.now() - now.since : 0;
  return (
    statSync(path + BROKEN, { bigint: true, throwIfNoEntry: false })?.mtimeNs === time &&
    Number(placed / 1_000_000n) - booted > started
  );
}

/** The keyrings that hold less than one that runs since `started` has of them
 *  in memory: what was put back, and not written since. One that cannot be
 *  looked at now, and was put back once, may be such a one. */
export const notWrittenSince = (folder: string, started: number, clock = bootClock): string[] =>
  namesIn(folder).filter((name) => {
    if (!name.endsWith(ENDING)) return false;
    const path = join(folder, name);
    try {
      const seen = look(path);
      return isWhole(seen) && wasPutBack(path, seen, started, clock);
    } catch (error) {
      console.warn(`[keyring] ${name} cannot be looked at:`, String(error));
      return existsSync(path + BROKEN);
    }
  });

export interface Mended {
  /** The keyring's file. */
  readonly name: string;
  /** When what it holds now was saved, in milliseconds since 1970. */
  readonly savedAt: number;
}

const mendedBy = (name: string, { modified }: KeyringContent): Mended => ({
  name,
  savedAt: modified * 1000,
});

export interface Tended {
  /** Those that were broken and are as their copies were. */
  readonly mended: readonly Mended[];
  /** Those that are broken still: there is no copy, or it cannot be put back. */
  readonly lost: readonly string[];
  /** Those that had something new in them, all of it on the disk. */
  readonly renewed: readonly string[];
  /** Those that were empty, with no copy, and are out of the way: only when
   *  that was asked for. */
  readonly emptied: readonly string[];
}

const isBroken = (path: string): boolean => {
  try {
    return look(path)?.content === "broken";
  } catch {
    return false;
  }
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const namesIn = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return [];
    throw error;
  }
};

/** Mends what is broken in `folder`. With `copies` it keeps the copies too,
 *  which is the desktop's to do; there it notes when each keyring was written,
 *  and so finds out what another of Yore's programs has mended. `atRest` is for
 *  before the keyring starts: a broken file may be all there is then, so each is
 *  kept, and an empty one that has no copy goes out of the keyring's way. */
export async function tendKeyrings(
  folder: string,
  options: {
    readonly copies?: Map<string, bigint>;
    readonly atRest?: boolean;
    /** When the keyring started that runs now (`processStart`). */
    readonly started?: number;
    readonly write?: WriteWhole;
    readonly clock?: Clock;
  } = {},
): Promise<Tended> {
  const { copies, write = writeWhole, clock = bootClock } = options;
  const mended: Mended[] = [];
  const lost: string[] = [];
  const renewed: string[] = [];
  const emptied: string[] = [];

  const tend = async (name: string) => {
    const path = join(folder, name);
    for (let looks = 0; looks < LOOKS; looks++) {
      const seen = look(path);
      if (!seen) {
        // The user deleted the keyring: nothing of it is to stay. One that was
        // gone before the desktop came keeps its copies.
        if (copies?.delete(name))
          for (const each of [COPY, OLDER, NOTE]) rmSync(path + each, { force: true });
        return;
      }
      if (seen.content === "unknown") return;
      if (isWhole(seen)) {
        // One without a password has everything in the clear: once is enough.
        if (!copies) return;
        const last = copies.get(name);
        copies.set(name, seen.time);
        if (!isSealed(seen.content) || keepCopy(path, seen, write)) renewed.push(name);
        else if (
          last === undefined
            ? wasPutBack(path, seen, options.started ?? Infinity, clock)
            : last !== seen.time
        )
          mended.push(mendedBy(name, seen.content));
        return;
      }
      await wait(STAYS_MS);
      if (!isStill(path, seen)) continue;
      const kept = lastCopy(path);
      if (kept) {
        const isOnlyOne = options.atRest === true && seen.bytes.length > 0;
        if (!putBack(path, seen, kept.from, isOnlyOne, clock)) continue;
        copies?.set(name, seen.time);
        mended.push(mendedBy(name, kept.content));
      } else if (options.atRest && !seen.bytes.length) {
        renameSync(path, path + BROKEN);
        emptied.push(name);
      } else lost.push(name);
      return;
    }
  };

  const names = namesIn(folder);
  // What a fault left unfinished.
  if (options.atRest)
    for (const name of names)
      if (name.startsWith(NEXT)) rmSync(join(folder, name), { force: true });
  const keyrings = names.flatMap((name) => {
    const ending = ["", COPY, OLDER].find((each) => name.endsWith(ENDING + each));
    return ending === undefined ? [] : [name.slice(0, name.length - ending.length)];
  });
  for (const name of new Set(keyrings))
    try {
      await tend(name);
    } catch (error) {
      // The others have a right to theirs.
      console.warn(`[keyring] ${name} is not looked after:`, String(error));
      if (isBroken(join(folder, name))) lost.push(name);
    }
  return { mended, lost, renewed, emptied };
}

/** Puts what is broken out of the keyring's way, for a new start. */
export function setBrokenAside(folder: string, names: readonly string[]): void {
  for (const path of names.map((name) => join(folder, name))) {
    if (!isBroken(path)) continue;
    setAside(path, true);
    rmSync(path);
  }
}

/** Rejects, in words for the user, when a keyring of that folder could not be
 *  written now: as much as that needs is written there and taken away again.
 *  The free space alone does not say it, where the user has a share of it. */
export function requireRoom(folder: string, write = writeWhole): void {
  const place = [folder, dirname(folder), dirname(dirname(folder))].find(existsSync);
  if (!place) return;
  const sizes = namesIn(folder)
    .filter((name) => name.endsWith(ENDING))
    .map((name) => statSync(join(folder, name), { throwIfNoEntry: false })?.size ?? 0);
  const trial = join(place, `${NEXT}${randomUUID()}`);
  try {
    // The keyring and its copy. Bytes that no disk can make smaller.
    write(trial, randomBytes(2 * Math.max(0, ...sizes) + SPARE_BYTES));
  } catch (error) {
    if (isFull(error)) throw new YoreError(FULL, "ENOSPC", { cause: error });
    throw new YoreError(NO_WRITING, "EIO", { cause: error });
  } finally {
    rmSync(trial, { force: true });
  }
}

/** What a collection's file is called; oo7 makes its path of that. */
const pathName = (name: string) =>
  basename(name, ENDING)
    .toLowerCase()
    .replace(/[^a-z0-9_]/gu, "_");

/** Whether that file is the one of the collection at `path`. */
export const isFileOf = (name: string, path: string): boolean =>
  pathName(name) === path.slice(path.lastIndexOf("/") + 1);

/** For those that have a keyring changed: whether the disk has the change. */
export interface KeyringGuard {
  /** Rejects, in words for the user, when nothing can be saved now. */
  room(): void;
  /** For what may have the keyring started again, before it begins: whether all
   *  that the keyring that runs since `started` has of the collection at `path`
   *  is on the disk. What is in its memory alone it writes now, by `again`,
   *  which gets the file's name; false when it is locked. Rejects, in words for
   *  the user, when nothing can be saved, or this could not, or when it cannot
   *  be found out. */
  settle(
    path: string,
    started: number,
    again: (name: string) => Promise<"asked" | "locked" | "nothing">,
  ): Promise<boolean>;
  /** What would be lost if `password` were given to the keyring that runs since
   *  `started`, for the collection at `path`, which is locked: after a wrong one
   *  oo7 goes on with what the file has. "nothing" also when that is all it has;
   *  "wrong" when something is in its memory alone, and that is no password of
   *  the file; "unknown" when there is such a thing and the file does not tell. */
  wouldLose(
    path: string,
    started: number,
    password: Uint8Array,
  ): Promise<"nothing" | "wrong" | "unknown">;
  /** Does `work`, which changes a keyring, and rejects in words for the user
   *  when its file is not whole after that. It has been mended then. */
  readonly saving: <T>(work: () => Promise<T>) => Promise<T>;
  /** Mends what is broken; whether the keyring that runs since `started` can be
   *  started again after a change to the collection at `path`, which was
   *  settled before. It holds the only copy of what cannot be read, and of what
   *  it could not write in the others. */
  mend(path: string, started: number): Promise<boolean>;
  /** Whether `password` opens the file of the collection at `path`; null when
   *  it is not known which that is. */
  opens(path: string, password: Uint8Array): Promise<boolean | null>;
  /** Lets go of what an older password opens, once `opens` has said that the
   *  file is all right. */
  forgetOlder(path: string): void;
}

export function guardKeyrings(
  folder: string,
  write = writeWhole,
  clock: Clock = bootClock,
): KeyringGuard {
  const lookAll = () => {
    const all = new Map<string, Look | null>();
    for (const name of namesIn(folder).filter((each) => each.endsWith(ENDING)))
      try {
        all.set(name, look(join(folder, name)));
      } catch (error) {
        // The others can be saved all the same.
        console.warn(`[keyring] ${name} cannot be looked at:`, String(error));
      }
    return all;
  };
  const room = () => {
    requireRoom(folder, write);
  };
  /** The file of the collection at `path`, when a keyring that runs since
   *  `started` has more of it in memory. A broken one has no copy by then. */
  const inMemory = async (path: string, started: number): Promise<string | undefined> => {
    const { lost } = await tendKeyrings(folder, { clock });
    return [...lost, ...notWrittenSince(folder, started, clock)].find((name) =>
      isFileOf(name, path),
    );
  };
  return {
    room,
    async settle(path, started, again) {
      room();
      const name = await inMemory(path, started);
      if (name === undefined) return true;
      const answer = await again(name).catch((error: unknown) => {
        console.warn(`[keyring] ${name} cannot be saved again:`, String(error));
        return "failed" as const;
      });
      if (answer === "locked") return false;
      if (answer === "nothing" || (await inMemory(path, started)) === undefined) return true;
      room();
      throw new YoreError(NOT_SAVED, "EIO");
    },
    async wouldLose(path, started, password) {
      const name = await inMemory(path, started);
      if (name === undefined) return "nothing";
      let seen: Look | null = null;
      try {
        seen = look(join(folder, name));
      } catch (error) {
        console.warn(`[keyring] ${name} cannot be read:`, String(error));
      }
      // Any opens one that holds nothing.
      if (!isWhole(seen) || !seen.content.items.length) return "unknown";
      return (await opensKeyring(seen.content, password)) ? "nothing" : "wrong";
    },
    async saving(work) {
      room();
      const before = lookAll();
      const copies = new Map(
        [...before.keys()].map((name) => [name, lastCopy(join(folder, name))]),
      );
      const result = await work();
      await tendKeyrings(folder, { clock });
      for (const [name, now] of lookAll()) {
        const was = before.get(name);
        if (!now || now.time === was?.time) continue;
        // Written, and it is what it was: somebody has put the copy back.
        const same = [was, copies.get(name)].some((each) => each?.bytes.equals(now.bytes));
        if (now.content !== "broken" && !same) continue;
        room();
        throw new YoreError(NOT_SAVED, "EIO");
      }
      return result;
    },
    async mend(path, started) {
      if ((await tendKeyrings(folder, { clock })).lost.length) return false;
      return notWrittenSince(folder, started, clock).every((name) => isFileOf(name, path));
    },
    async opens(path, password) {
      const files = [...lookAll()].filter(([name]) => isFileOf(name, path));
      const [file] = files;
      if (!file || files.length > 1) return null;
      return isWhole(file[1]) && (await opensKeyring(file[1].content, password));
    },
    forgetOlder(path) {
      for (const [name, seen] of lookAll()) {
        if (!isFileOf(name, path) || !isWhole(seen) || !isSealed(seen.content)) continue;
        const file = join(folder, name);
        keepCopy(file, seen, write);
        for (const each of [OLDER, BROKEN]) rmSync(file + each, { force: true });
      }
    },
  };
}
