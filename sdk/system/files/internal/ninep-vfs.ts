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
  move: NinePVfs["move"];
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

/** The files a guest wrote whose bytes could not be kept, with their sizes. A
 *  growing file is kept when the guest closes it, and Linux's 9P client drops an
 *  error it gets then: a `mv` to a full disk or to a neighbor that is gone goes
 *  on to remove the original. So a file of the same size as one that was not
 *  kept is not removed, once for each: after the error it is the user's word.
 *  A stopgap, until each write goes through to where the file is, and fails
 *  there. */
class UnkeptFiles {
  readonly #files = new Map<string, { size: number; spared: Set<string> }>();

  async keep(path: string, size: () => number, save: () => Promise<void>): Promise<void> {
    try {
      await save();
      this.#files.delete(path);
    } catch (error) {
      this.#files.set(path, { size: size(), spared: new Set() });
      throw error;
    }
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
    for (const [unkept, file] of this.#files) {
      if (file.size !== size || file.spared.has(path)) continue;
      file.spared.add(path);
      throw new YoreError(`${path} is not removed: ${unkept} could not be written`, "EIO");
    }
  }
}

function writer(file: FileWriter, path: string, unkept: UnkeptFiles): VfsWriter {
  const size = () => file.size;
  return {
    get size() {
      return file.size;
    },
    write: (bytes) => file.write(unshared(bytes)),
    truncate: (size) => file.truncate(size),
    flush: () => unkept.keep(path, size, () => file.flush()),
    close: () => unkept.keep(path, size, () => file.close()),
  };
}

/** The desktop's files as the 9P server's VFS. */
export function ninePVfs(files: NinePFiles): NinePVfs {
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
    async list(path) {
      const entries = await files.list(path);
      const records: VfsRecord[] = [];
      for (const entry of entries) {
        const at = entry.path ?? (entry.name !== undefined ? childPath(path, entry.name) : null);
        if (at !== null) records.push(record(entry, at));
      }
      return records;
    },
    readBlob: (path) => files.readBlob(path),
    // An empty one is a file being made: that error the guest does hear.
    write(path, rec) {
      const size = rec.blob?.size;
      if (!size) return files.write(path, rec);
      return unkept.keep(
        path,
        () => size,
        async () => void (await files.write(path, rec)),
      );
    },
    mkdir: (path) => files.mkdir(path),
    async remove(path) {
      await unkept.removing(path, () => sizeOf(path));
      return files.remove(path);
    },
    async move(src, dst) {
      unkept.moving(src);
      return files.move(src, dst);
    },
  };
  const openWrite = files.openWrite?.bind(files);
  if (openWrite)
    vfs.openWrite = async (path, opts) => writer(await openWrite(path, opts), path, unkept);
  return vfs;
}
