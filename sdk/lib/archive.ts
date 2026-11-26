// Reading archives: zip, tar (plain or compressed), 7z, rar and StuffIt, as a
// program opens them. The backends (libarchive's WASM port and the StuffIt
// decoder) are archive/internal/backends.ts; Archiver is the TypeScript
// consumer, and Wren's Archive is generated from this file.

/**
 * Opens archives: their files listed, and each one's bytes read on demand.
 *
 * Reads zip, tar (plain, gz, bz2, xz), 7z, rar and classic Mac StuffIt
 * (`.sit`), whose files may carry a resource fork and Finder type and
 * creator. Nothing is unpacked until a file is read, so listing a large
 * archive is cheap. Close it when done.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * import "lib/archive" for Archive
 * var zip = Archive.open(Files.readBlob(Files.folder("home") + "/Downloads/notes.zip"))
 * for (e in zip.entries()) System.print("%(e.path) %(e.size)")
 * //> notes/a.txt 10
 * //> notes/b.txt 11
 * System.print(zip.read("notes/a.txt")) //> first note
 * zip.close()
 * ```
 *
 * @wren-service
 */

import { openBackend, type Backend, type BackendEntry } from "./archive/internal/backends.ts";

/** Classic Mac Finder information a StuffIt file carries. */
export interface MacFileInfo {
  /** The four-character file type ("TEXT", "APPL"; "" when unset). */
  readonly type: string;
  /** The four-character creator code ("" when unset). */
  readonly creator: string;
  /** The Finder flags. */
  readonly finderFlags: number;
  /** The resource fork's size in bytes (0: none). */
  readonly rsrcLen: number;
}

/** One file in an archive. */
export interface ArchiveEntry {
  /** Its name, without the folders above it. */
  readonly name: string;
  /** Its size in bytes, unpacked (both forks for a Mac file). */
  readonly size: number;
  /** When it was last changed, in milliseconds since 1970 (0: unknown). */
  readonly mtime: number;
  /** The folder it is in, inside the archive ("" at the top, "src/lib" below). */
  readonly dir: string;
  /** Its path inside the archive: `dir` and `name` together. */
  readonly path: string;
  /** Mac Finder information, for a StuffIt file that has it. */
  readonly mac?: MacFileInfo;
}

/** Makes an ArchiveReader: assigned by its static block (the constructor is private). */
let reader: (backend: Backend) => ArchiveReader;

/** An open archive (`Archive.open` made it): list its files, read them, close it. */
export class ArchiveReader {
  readonly #backend: Backend;
  #byPath: Map<string, BackendEntry> | null = null;

  static {
    reader = (backend) => new ArchiveReader(backend);
  }

  private constructor(backend: Backend) {
    this.#backend = backend;
  }

  async #entries(): Promise<Map<string, BackendEntry>> {
    if (!this.#byPath) this.#byPath = new Map((await this.#backend.list()).map((e) => [e.path, e]));
    return this.#byPath;
  }

  async #entry(path: string): Promise<BackendEntry> {
    const e = (await this.#entries()).get(path);
    if (!e) throw new Error(`No file "${path}" in the archive.`);
    return e;
  }

  /**
   * Every file in the archive, folders implied by their paths.
   *
   * Some zip and tar archives also list their folders as empty entries (size
   * 0, nothing to read). An encrypted archive whose listing is locked throws
   * until `unlock`.
   */
  async entries(): Promise<ArchiveEntry[]> {
    return [...(await this.#entries()).values()].map((e) => ({
      name: e.name,
      size: e.size,
      mtime: e.mtime,
      dir: e.dir,
      path: e.path,
      ...(e.mac ? { mac: { ...e.mac } } : {}),
    }));
  }

  /** The bytes of the file at `path` (its data fork, for a Mac file). */
  async read(path: string): Promise<Uint8Array> {
    return this.#backend.extract(await this.#entry(path));
  }

  /** The resource fork of the Mac file at `path`, or null when it has none. */
  async resourceFork(path: string): Promise<Uint8Array | null> {
    return this.#backend.resourceFork(await this.#entry(path));
  }

  /** Whether any of the archive's contents are encrypted (a password opens them). */
  isEncrypted(): Promise<boolean> {
    return this.#backend.hasEncryptedData();
  }

  /** Gives the password for an encrypted archive; its files are listed again. */
  async unlock(password: string): Promise<void> {
    await this.#backend.usePassword(password);
    this.#byPath = null;
  }

  /** Closes the archive; it cannot be read after. */
  close(): void {
    this.#backend.close();
  }
}

/**
 * Opens an archive from its bytes (read them with `Files.readBlob`).
 *
 * The format is recognised from the bytes; one no backend reads is an error.
 */
export async function open(source: Blob): Promise<ArchiveReader> {
  return reader(await openBackend(source));
}
