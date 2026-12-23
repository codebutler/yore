// The Linux guest's 9P server reads the desktop's files through this view. The
// server's records always name their entry (`path` and `name`); the desktop's
// FileEntry types both as optional, so a record missing either takes it from
// where it was found: the path it was asked for, or its folder and name.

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

function writer(file: FileWriter): VfsWriter {
  return {
    get size() {
      return file.size;
    },
    write: (bytes) => file.write(unshared(bytes)),
    truncate: (size) => file.truncate(size),
    flush: () => file.flush(),
    close: () => file.close(),
  };
}

/** The desktop's files as the 9P server's VFS. */
export function ninePVfs(files: NinePFiles): NinePVfs {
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
    write: (path, rec) => files.write(path, rec),
    mkdir: (path) => files.mkdir(path),
    remove: (path) => files.remove(path),
    move: (src, dst) => files.move(src, dst, { overwrite: true }),
  };
  const openWrite = files.openWrite?.bind(files);
  if (openWrite) vfs.openWrite = async (path, opts) => writer(await openWrite(path, opts));
  return vfs;
}
