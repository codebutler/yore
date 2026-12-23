// The Linux guest's 9P server reads the desktop's files through this view. The
// server's records always name their entry (`path` and `name`); the desktop's
// FileEntry types both as optional, so a record missing either takes it from
// where it was found: the path it was asked for, or its folder and name.

import { YoreError } from "../../../std/errors.ts";
import type {
  NinePVfs,
  VfsOpenWriteOptions,
  VfsRecord,
  VfsWriter,
} from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import type { FileEntry } from "./entries.ts";

/** The desktop's growing-file writer (Files.openWrite). */
interface FileWriter {
  readonly size: number;
  write(data: Blob | BufferSource): Promise<void>;
  truncate(size: number): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
}

/** The parts of the desktop's file service the 9P server uses. */
export interface NinePFiles {
  stat(path: string): Promise<FileEntry | null>;
  list(path: string): Promise<FileEntry[]>;
  readBlob: NinePVfs["readBlob"];
  write: NinePVfs["write"];
  mkdir: NinePVfs["mkdir"];
  remove: NinePVfs["remove"];
  move(src: string, dst: string, opts: { overwrite: boolean }): Promise<unknown>;
  openWrite?(path: string, opts: VfsOpenWriteOptions): Promise<FileWriter>;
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

/** The files a guest could not read. The 9P server gives the guest an empty file
 *  for one, and builds on that emptiness when the guest writes into it. So such
 *  a file is not written over until it is read, and not removed, once: a `mv`
 *  would have copied nothing, or a part, for each piece it asks for is a read of
 *  its own. A stopgap, until the server passes the error on. */
class UnreadFiles {
  /** Whose last read failed. */
  readonly #paths = new Set<string>();
  /** Of whom a read has failed, whatever came after it. */
  readonly #failed = new Set<string>();

  async read(path: string, load: () => Promise<Blob>): Promise<Blob> {
    try {
      const blob = await load();
      this.#paths.delete(path);
      return blob;
    } catch (error) {
      this.#paths.add(path);
      this.#failed.add(path);
      throw error;
    }
  }

  /** The file at `path` begins anew, empty. */
  begun(path: string): void {
    this.#paths.delete(path);
    this.#failed.delete(path);
  }

  /** Throws where what is written would stand on a failed read. */
  writing(path: string): void {
    if (this.#paths.has(path))
      throw new YoreError(`${path} is not written: it could not be read`, "EIO");
  }

  removing(path: string): void {
    if (this.#failed.delete(path))
      throw new YoreError(`${path} is not removed: it could not be read`, "EIO");
  }
}

/** The files a guest wrote whose bytes could not be kept, with their sizes. A
 *  growing file is kept when the guest closes it, and Linux's 9P client drops an
 *  error it gets then: a `mv` to a full disk or to a neighbor that is gone goes
 *  on to remove the original. So a file of the same size as one that was not
 *  kept is not removed, once for each: after the error it is the user's word.
 *  A stopgap, until each write goes through to where the file is, and fails
 *  there. */
class UnkeptFiles {
  /** `by`: who could not keep them. A growing file's writer took bytes that
   *  nobody else has. `size` is null where it could not even be made: then the
   *  name tells. */
  readonly #files = new Map<
    string,
    { by: object | null; size: number | null; spared: Set<string> }
  >();

  async keep(
    path: string,
    by: object | null,
    size: () => number | null,
    save: () => Promise<void>,
  ): Promise<void> {
    try {
      await save();
      if (this.#files.get(path)?.by === by) this.#files.delete(path);
    } catch (error) {
      this.lost(path, by, size());
      throw error;
    }
  }

  lost(path: string, by: object | null, size: number | null): void {
    this.#files.set(path, { by, size, spared: new Set() });
  }

  /** Throws where a growing file lost bytes and what is written is longer than
   *  what is there: it would have a hole. Only the file's own writer can still
   *  save them. */
  async writing(path: string, size: number, sizeOf: () => Promise<number>): Promise<void> {
    const file = this.#files.get(path);
    if (file?.by && file.size && size > (await sizeOf()))
      throw new YoreError(`${path} is not written: a part of it was lost`, "EIO");
  }

  /** The file at `path` begins anew, empty. */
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
    this.#files.delete(path);
    if (this.#files.size === 0) return;
    const size = await sizeOf();
    if (size === 0) return; // nothing to lose
    const lost = [...this.#files].filter(
      ([unkept, file]) =>
        !file.spared.has(path) &&
        (file.size === null ? baseName(unkept) === baseName(path) : file.size === size),
    );
    for (const [, file] of lost) file.spared.add(path);
    const [first] = lost;
    if (first)
      throw new YoreError(`${path} is not removed: ${first[0]} could not be written`, "EIO");
  }
}

function writer(file: FileWriter, path: string, unkept: UnkeptFiles): VfsWriter {
  const size = () => file.size;
  const save = (op: () => Promise<void>) => unkept.keep(path, file, size, op);
  return {
    get size() {
      return file.size;
    },
    write: (bytes) => file.write(unshared(bytes)),
    truncate: (size) => file.truncate(size),
    flush: () => save(() => file.flush()),
    close: () => save(() => file.close()),
  };
}

/** The desktop's files as the 9P server's VFS. */
export function ninePVfs(files: NinePFiles): NinePVfs {
  const unkept = new UnkeptFiles();
  const unread = new UnreadFiles();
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
    async list(path) {
      const entries = await files.list(path);
      const records: VfsRecord[] = [];
      for (const entry of entries) {
        const at = entry.path ?? (entry.name !== undefined ? childPath(path, entry.name) : null);
        if (at !== null) records.push(record(entry, at));
      }
      return records;
    },
    readBlob: (path) => unread.read(path, () => files.readBlob(path)),
    // An empty one is a file being made: that error the guest does hear.
    async write(path, rec) {
      const size = rec.blob?.size;
      if (!size) {
        const made = await files.write(path, rec);
        unread.begun(path);
        unkept.begun(path);
        return made;
      }
      unread.writing(path);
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
      unread.removing(path);
      await unkept.removing(path, () => sizeOf(path));
      return files.remove(path);
    },
    async move(src, dst) {
      unkept.moving(src);
      return files.move(src, dst, { overwrite: true });
    },
  };
  const openWrite = files.openWrite?.bind(files);
  if (openWrite)
    vfs.openWrite = async (path, opts) => {
      // Opened to go on from what is there. The server does so with every file it
      // opens, the ones that are only read too, so a refusal here loses nothing.
      if (opts.append) return writer(await openWrite(path, opts), path, unkept);
      try {
        const file = await openWrite(path, opts);
        unread.begun(path);
        unkept.begun(path);
        return writer(file, path, unkept);
      } catch (error) {
        unkept.lost(path, null, null);
        throw error;
      }
    };
  return vfs;
}
