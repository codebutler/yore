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

/** How long after a file could not be kept no other is removed. */
const HOLD_MS = 60_000;

/** The files a guest wrote whose bytes could not be kept. A guest's writes are
 *  kept when it closes a file, and Linux tells no program of an error then: a
 *  `mv` to a full disk or to a neighbor that is gone would go on to remove the
 *  original. So a removal that comes soon after is refused, until the file is
 *  kept after all or is itself removed. */
class UnkeptFiles {
  readonly #paths = new Set<string>();
  readonly #now: () => number;
  #until = 0;

  constructor(now: () => number) {
    this.#now = now;
  }

  async keep(path: string, save: () => Promise<void>): Promise<void> {
    try {
      await save();
      this.#paths.delete(path);
    } catch (error) {
      this.#paths.add(path);
      this.#until = this.#now() + HOLD_MS;
      throw error;
    }
  }

  /** Throws where a file that was not kept would take another's place, as
   *  programs that save beside a file and rename do. */
  moving(path: string): void {
    if (this.#paths.has(path)) throw new YoreError(`${path} could not be written`, "EIO");
  }

  /** Throws where removing `path` may remove the only copy. */
  removing(path: string): void {
    this.#paths.delete(path);
    const now = this.#now();
    if (now > this.#until) this.#paths.clear();
    const [unkept] = this.#paths;
    if (unkept === undefined) return;
    this.#until = now + HOLD_MS; // a folder's files are removed one by one
    throw new YoreError(`${path} is not removed: ${unkept} could not be written`, "EIO");
  }
}

function writer(file: FileWriter, path: string, unkept: UnkeptFiles): VfsWriter {
  return {
    get size() {
      return file.size;
    },
    write: (bytes) => file.write(unshared(bytes)),
    truncate: (size) => file.truncate(size),
    flush: () => unkept.keep(path, () => file.flush()),
    close: () => unkept.keep(path, () => file.close()),
  };
}

/** The desktop's files as the 9P server's VFS. */
export function ninePVfs(files: NinePFiles, now: () => number = () => performance.now()): NinePVfs {
  const unkept = new UnkeptFiles(now);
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
    write: (path, rec) =>
      rec.blob?.size
        ? unkept.keep(path, async () => void (await files.write(path, rec)))
        : files.write(path, rec),
    mkdir: (path) => files.mkdir(path),
    async remove(path) {
      unkept.removing(path);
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
