// The Linux guest's 9P server reads the desktop's files through this view. The
// server's records always name their entry (`path` and `name`); the desktop's
// FileEntry types both as optional, so a record missing either takes it from
// where it was found: the path it was asked for, or its folder and name.

import { YoreError } from "../../../std/errors.ts";
import type {
  NinePVfs,
  VfsOpenWriteOptions,
  VfsReader,
  VfsRecord,
  VfsWriter,
} from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import type { FileEntry } from "./entries.ts";
import { moveOne, removeOne } from "../../emulated/internal/folder.ts";
import { isOver } from "./piece-writer.ts";

/** The desktop's growing-file writer (Files.openWrite). */
interface FileWriter {
  readonly size: number;
  write(data: Blob | BufferSource): Promise<void>;
  truncate(size: number): Promise<void>;
  writeAt?(offset: number, data: Blob | BufferSource): Promise<void>;
  flush(): Promise<void>;
  /** Waits until what is written is on the disk itself. */
  sync?(): Promise<void>;
  close(): Promise<void>;
}

/** The parts of the desktop's file service the 9P server uses. */
export interface NinePFiles {
  stat(path: string): Promise<FileEntry | null>;
  list(path: string, options?: { hidden?: boolean }): Promise<FileEntry[]>;
  readBlob: NinePVfs["readBlob"];
  write: NinePVfs["write"];
  mkdir: NinePVfs["mkdir"];
  remove: NinePVfs["remove"];
  move(src: string, dst: string, opts: { overwrite: boolean }): Promise<unknown>;
  openWrite?(path: string, opts: VfsOpenWriteOptions): Promise<FileWriter>;
  /** Reads parts of a file, or all of it where its place can only give that. */
  openReadSource(path: string): Promise<Blob | VfsReader>;
}

function baseName(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name || "/";
}

function childPath(folder: string, name: string): string {
  return folder.endsWith("/") ? folder + name : `${folder}/${name}`;
}

function record(entry: FileEntry, path: string): VfsRecord {
  return { ...entry, path: entry.path ?? path, name: entry.name ?? baseName(path) };
}

// A guest write may be a view of shared memory, which a Blob refuses: copy
// those into an unshared buffer, pass the rest through.
function unshared(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : bytes.slice();
}

/** The files a guest wrote whose bytes could not be kept, with their sizes. A
 *  growing file is kept when the guest closes it, and Linux's 9P client drops an
 *  error it gets then: a `mv` to a full disk or to a neighbor that is gone goes
 *  on to remove the original. So a file of the same size as one that was not
 *  kept is not removed, once for each: after the error it is the user's word. Most
 *  errors come at the write, where every program hears them, and are not
 *  counted here; what is left is what only the end of a file can tell, such as a
 *  server that stores it then. */
class UnkeptFiles {
  /** `by`: who could not keep them. A growing file's writer took bytes that
   *  nobody else has. */
  readonly #files = new Map<string, { by: object | null; size: number; spared: Set<string> }>();

  async keep(
    path: string,
    by: object | null,
    size: () => number,
    save: () => Promise<void>,
  ): Promise<void> {
    try {
      await save();
      if (this.#files.get(path)?.by === by) this.#files.delete(path);
    } catch (error) {
      this.#files.set(path, { by, size: size(), spared: new Set() });
      throw error;
    }
  }

  /** Throws where a growing file lost bytes and what is written is longer than
   *  what is there: it would have a hole. Only the file's own writer can still
   *  save them. */
  async writing(path: string, size: number, sizeOf: () => Promise<number>): Promise<void> {
    const file = this.#files.get(path);
    if (file?.by && file.size && size > (await sizeOf()))
      throw new YoreError(`${path} is not written: a part of it was lost`, "EIO");
  }

  /** The file at `path` begins anew, empty, or is not wanted any more. */
  begun(path: string): void {
    this.#files.delete(path);
  }

  /** Throws, once, where a file that was not kept would take another's place,
   *  as programs that save beside a file and rename do. */
  moving(path: string): void {
    const file = this.#files.get(path);
    if (!file) return;
    if (file.spared.has(path)) {
      this.#files.delete(path);
      return;
    }
    file.spared.add(path);
    throw new YoreError(`${path} could not be written`, "EIO");
  }

  /** Throws where `path` may be the only copy of a file that was not kept. */
  async removing(path: string, sizeOf: () => Promise<number>): Promise<void> {
    if (this.#files.size === 0) return;
    const size = await sizeOf();
    if (size === 0) return; // nothing to lose
    const lost = [...this.#files].filter(
      ([, file]) => !file.spared.has(path) && file.size === size,
    );
    for (const [, file] of lost) file.spared.add(path);
    const [first] = lost;
    if (first)
      throw new YoreError(`${path} is not removed: ${first[0]} could not be written`, "EIO");
  }
}

function writer(
  file: FileWriter,
  path: string,
  unkept: UnkeptFiles,
): VfsWriter & {
  readonly over: boolean;
  writeAt(offset: number, bytes: Uint8Array): Promise<void>;
  /** What the guest wrote is handed on, but may not be on the disk yet. */
  save(): Promise<void>;
} {
  const size = () => file.size;
  /** A write failed: the guest knows that the file is not whole. */
  let heard = false;
  const save = (op: () => Promise<void>) => (heard ? op() : unkept.keep(path, file, size, op));
  return {
    get size() {
      return file.size;
    },
    get over() {
      return isOver(file);
    },
    async write(bytes) {
      try {
        await file.write(unshared(bytes));
      } catch (error) {
        heard = true;
        throw error;
      }
    },
    truncate: (size) => file.truncate(size),
    async writeAt(offset, bytes) {
      if (!file.writeAt) throw new YoreError(`${path} can only grow`, "ENOTSUP");
      await file.writeAt(offset, unshared(bytes));
    },
    save: () => save(() => file.flush()),
    // The guest's fsync.
    flush: () =>
      save(async () => {
        await file.flush();
        await file.sync?.();
      }),
    close: () => save(() => file.close()),
  };
}

/** How much a file's place is asked for at a time. */
const PART_BYTES = 64 * 1024;

/** A file that a guest has open. One that can only be read whole, as from
 *  another computer, is fetched once for all the pieces that the guest asks for. */
function reader(source: Blob | VfsReader): VfsReader {
  if (source instanceof Blob)
    return {
      size: source.size,
      read: async (offset, count) =>
        new Uint8Array(await source.slice(offset, offset + count).arrayBuffer()),
      close: () => Promise.resolve(),
    };
  // A guest asks for several pieces at once; not every source takes that.
  let last: Promise<unknown> = Promise.resolve();
  return {
    size: source.size,
    read(offset, count) {
      const part = last.then(() => source.read(offset, Math.min(count, PART_BYTES)));
      last = part.catch(() => {});
      return part;
    },
    close: () => source.close(),
  };
}

/** The desktop's files as the 9P server's VFS. `notice` tells the user why
 *  something was not removed: the guest hears only that it was not. */
export function ninePVfs(files: NinePFiles, notice?: (text: string) => void): NinePVfs {
  const told = async (check: () => void | Promise<void>) => {
    try {
      await check();
    } catch (error) {
      notice?.(error instanceof Error ? error.message : String(error));
      throw error;
    }
  };
  const unkept = new UnkeptFiles();
  async function sizeOf(path: string): Promise<number> {
    const entry = await files.stat(path);
    if (!entry || entry.type === "folder" || entry.type === "alias") return 0;
    return entry.size ?? (await files.readBlob(path)).size;
  }
  const vfs: NinePVfs = {
    async stat(path) {
      const entry = await files.stat(path);
      return entry ? record(entry, path) : null;
    },
    // Hidden ones too: a guest that empties a folder has to see them.
    async list(path) {
      const entries = await files.list(path, { hidden: true });
      const records: VfsRecord[] = [];
      for (const entry of entries) {
        const at = entry.path ?? (entry.name !== undefined ? childPath(path, entry.name) : null);
        if (at !== null) records.push(record(entry, at));
      }
      return records;
    },
    readBlob: (path) => files.readBlob(path),
    openRead: async (path) => reader(await files.openReadSource(path)),
    // An empty one is a file being made: that error the guest does hear.
    async write(path, rec) {
      const size = rec.blob?.size;
      if (!size) {
        const made = await files.write(path, rec);
        unkept.begun(path);
        return made;
      }
      await unkept.writing(path, size, () => sizeOf(path));
      return unkept.keep(
        path,
        null,
        () => size,
        async () => void (await files.write(path, rec)),
      );
    },
    mkdir: (path) => files.mkdir(path),
    async remove(path) {
      // Also of one that never got there.
      unkept.begun(path);
      await removeOne(
        {
          stat: (it) => files.stat(it),
          list: (it, options) => files.list(it, options),
          async remove(it) {
            await told(() => unkept.removing(it, () => sizeOf(it)));
            await files.remove(it);
          },
        },
        path,
      );
    },
    move: (src, dst) =>
      moveOne(
        {
          stat: (it) => files.stat(it),
          list: (it, options) => files.list(it, options),
          async move(from, to) {
            await told(() => {
              unkept.moving(from);
            });
            return files.move(from, to, { overwrite: true });
          },
        },
        src,
        dst,
        { overwrite: true },
      ),
  };
  const openWrite = files.openWrite?.bind(files);
  if (openWrite)
    vfs.openWrite = async (path, opts) => {
      const file = await openWrite(path, opts);
      if (!opts.append) unkept.begun(path);
      return writer(file, path, unkept);
    };
  return vfs;
}
