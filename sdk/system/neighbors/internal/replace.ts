// How a file is written on a computer that has no whole-file write (a Windows
// share, a classic Mac): a new one at its place, and one that takes the place
// of another beside it, until it is there whole. The file that was there is
// not touched before that, so whatever fails on the way leaves it as it was.

import { YoreError } from "../../../std/errors.ts";
import type { PieceWriter } from "../../files/internal/piece-writer.ts";

/** A file open for writing there. */
export interface OpenedFile {
  /** Resolves when all of `bytes` is kept. */
  write(at: number, bytes: Uint8Array): Promise<void>;
  /** Cuts the file; absent where that cannot be done. */
  setLength?(size: number): Promise<void>;
  /** The errors of a close are heard: a server may say only then that it had
   *  no room. */
  close(): Promise<void>;
}

/** What is done there with files, by path. */
export interface FilesThere {
  /** How long the file is, or null when there is none. A folder is an error. */
  size(path: string): Promise<number | null>;
  /** Opens a file that is there, or makes one that must not be. */
  open(path: string, how: "there" | "new"): Promise<OpenedFile>;
  remove(path: string): Promise<void>;
  /** What a file gets when its bytes are there, before it takes its place: its
   *  type, say. Not asked for a file that is added to. */
  dress?(path: string): Promise<void>;
  /** Puts `made`, which is whole, at the place of the file at `path`. When it
   *  fails, that one is there as it was. */
  replace(made: string, path: string): Promise<void>;
}

/** A name for a file that is not whole yet, or no longer needed: short and
 *  plain, so that every computer can have it. */
export const passingName = (): string => `~yore-${crypto.randomUUID().slice(0, 8)}.tmp`;

/** Where `name` is in the folder of `path`; `mark` parts folders. */
export const besidePath = (path: string, mark: string, name: string): string =>
  path.slice(0, path.lastIndexOf(mark) + 1) + name;

/** `FilesThere.replace` where a rename never takes another file's place: the
 *  old file is put at `aside`, and back when the new one does not get there. */
export async function swapFiles(
  files: Pick<FilesThere, "size" | "remove"> & {
    rename(from: string, to: string): Promise<void>;
  },
  made: string,
  path: string,
  aside: string,
): Promise<void> {
  try {
    await files.rename(path, aside);
    await files.rename(made, path);
  } catch (error) {
    try {
      // An answer may have been lost, so what is there decides.
      if ((await files.size(path)) === null && (await files.size(aside)) !== null)
        await files.rename(aside, path);
    } catch {
      throw new YoreError(
        `The file at ${path} could not be replaced, and may be at ${aside} now`,
        "EIO",
      );
    }
    throw error;
  }
  // The new one is there: an old one that cannot be removed is only left over.
  await files.remove(aside).catch(() => {});
}

/** Writes the file at `path`. One that takes another's place is at `beside`
 *  until it is whole; `at` tells which. */
export async function writeThere(
  files: FilesThere,
  path: string,
  beside: string,
  append: boolean,
): Promise<PieceWriter & { readonly at: string }> {
  const there = await files.size(path);
  // An empty file has nothing to lose, and one that is added to stays itself.
  const replaces = there !== null && there !== 0 && !append;
  const at = replaces ? beside : path;
  const isNew = replaces || there === null;
  let file: OpenedFile;
  try {
    file = await files.open(at, isNew ? "new" : "there");
  } catch (error) {
    // Nobody else has this name: it may be there though the answer got lost.
    if (replaces) await files.remove(at).catch(() => {});
    throw error;
  }
  const from = append ? (there ?? 0) : 0;
  let size = from;
  let open = true;
  let done = false;
  const close = async () => {
    if (!open) return;
    open = false;
    await file.close();
  };
  return {
    at,
    get size() {
      return size;
    },
    async write(bytes) {
      await file.write(size, bytes);
      size += bytes.length;
    },
    ...(file.setLength
      ? {
          async truncate(to: number) {
            await file.setLength?.(to);
            size = to;
          },
        }
      : {}),
    async finish() {
      await close();
      if (isNew || !append) await files.dress?.(at);
      const now = await files.size(at);
      if (now !== size)
        throw new YoreError(
          `Only ${String(now ?? 0)} of ${String(size)} bytes of ${path} arrived`,
          "EIO",
        );
      if (replaces) await files.replace(at, path);
      done = true;
      return {};
    },
    async drop() {
      if (done) return;
      done = true;
      // What was added to a file goes again, where that can be done.
      if (!isNew && open) await file.setLength?.(from).catch(() => {});
      await close().catch(() => {});
      if (isNew) await files.remove(at).catch(() => {});
    },
  };
}
