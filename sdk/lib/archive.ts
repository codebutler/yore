// Reading archives: zip, tar (plain or compressed), 7z, rar and StuffIt, as a
// program opens them, and extracting them into folders. The backends
// (libarchive's WASM port and the StuffIt decoder) are
// archive/internal/backends.ts; Wren's Archive, which Archiver uses, is
// generated from this file. Every VM's bindings load this module, so
// what only an extraction or an icon needs is imported when one is asked for.

/**
 * Opens archives: lists their files, reads each one on demand, and extracts them to folders.
 *
 * Reads zip, tar (plain, gz, bz2, xz), 7z, rar and classic Mac StuffIt
 * (`.sit`), whose files may carry a resource fork and Finder type and
 * creator. Nothing is unpacked until a file is read, so listing a large
 * archive is cheap. Close it when done; one still open when the program ends is
 * closed then.
 *
 * A file that needs a password fails with an `ENCRYPTED` error. Ask the user
 * for it, give it to `unlock`, and try again. 7z and rar files that are
 * encrypted cannot be read at all.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * import "lib/archive" for Archive
 * var zip = Archive.openFile(Files.folder("home") + "/Downloads/notes.zip")
 * for (e in zip.entries()) System.print("%(e.path) %(e.size)")
 * //> notes/a.txt 10
 * //> notes/b.txt 11
 * System.print(zip.read("notes/a.txt")) //> first note
 * zip.close()
 * ```
 *
 * @example
 * ```ts
 * import { openFile } from "../../sdk/lib/archive.ts";
 * import { folder } from "../../sdk/system/files.ts";
 * const path = `${folder("home")}/Downloads/notes.zip`;
 * const zip = await openFile(path);
 * const done = await zip.extractBeside(path);
 * console.log(`${String(done.extracted)} files in ${done.folder}`);
 * zip.close();
 * ```
 *
 * @wren-service
 */

import { YoreError } from "../std/errors.ts";
import { readBlob } from "../system/files.ts";
import { checkMayOpen } from "../system/files/internal/files-binding.ts";
import { keepCaller } from "../system/program/internal/calling.ts";
import { entryType } from "./archive/internal/entry-type.ts";
import type { ExtractJob } from "./archive/internal/extract.ts";
import { provideReaderMaker, type ReaderOptions } from "./archive/internal/make-reader.ts";
import { passiveMediaType } from "./archive/internal/media-type.ts";
import { untilAborted } from "./archive/internal/until.ts";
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
  /** The pixel icon for its kind of file ("image", "file-text", "file"). */
  readonly glyph: string;
  /** Its kind of file, for people ("PNG File", or "Application" from a Mac file's type). */
  readonly typeName: string;
  /** Mac Finder information, for a StuffIt file that has it. */
  readonly mac?: MacFileInfo;
}

/** How an archive is opened. */
export interface ArchiveOptions {
  /** Closes the archive when aborted (its program ended). */
  readonly signal?: AbortSignal;
}

/** What to extract. */
export interface ArchiveExtractOptions {
  /** Only these files, and everything inside these folders of the archive (absent: all of it). */
  readonly paths?: readonly string[];
}

/** How far an extraction is. */
export interface ArchiveProgress {
  /** The files done, those that failed included. */
  readonly done: number;
  /** The files to extract. */
  readonly total: number;
  /** The last file done: its path inside the archive. */
  readonly path: string;
}

/** What an extraction did. */
export interface ArchiveExtraction {
  /** The folder the files were put in. */
  readonly folder: string;
  /** How many files were written. */
  readonly extracted: number;
  /** How many could not be read or written (the console says why). */
  readonly failed: number;
  /** Whether it was stopped before the last file. */
  readonly cancelled: boolean;
}

const needsPassword = (error: unknown): boolean =>
  error instanceof YoreError && error.code === "ENCRYPTED";

const closedError = (): Error => new YoreError("The archive is closed.", "CLOSED");

/** A listed entry as a program sees it: without the backend's own reference. */
const describe = (e: BackendEntry): ArchiveEntry => ({
  name: e.name,
  size: e.size,
  mtime: e.mtime,
  dir: e.dir,
  path: e.path,
  ...entryType(e.name, e.mac?.type),
  ...(e.mac ? { mac: { ...e.mac } } : {}),
});

/** Makes an ArchiveReader: assigned by its static block (the constructor is private). */
let reader: (backend: Backend, options: ReaderOptions) => ArchiveReader;

/** An open archive (`Archive.openFile` made it): list its files, read and extract them, close it. */
export class ArchiveReader {
  readonly #backend: Backend;
  readonly #options: ReaderOptions;
  readonly #closed = new AbortController();
  /** The running extractions, for `cancel`. */
  readonly #running = new Set<AbortController>();
  readonly #urls = new Map<string, Promise<string>>();
  readonly #madeUrls: string[] = [];
  #byPath: Map<string, BackendEntry> | null = null;
  /** A file found to need the password: what `unlock` tries one on. */
  #locked: string | null = null;
  #unlocked = false;

  static {
    reader = (backend, options) => new ArchiveReader(backend, options);
    provideReaderMaker(reader);
  }

  private constructor(backend: Backend, options: ReaderOptions) {
    this.#backend = backend;
    this.#options = options;
    const { signal } = options;
    if (signal?.aborted) this.close();
    else
      signal?.addEventListener(
        "abort",
        () => {
          this.close();
        },
        { once: true, signal: this.#closed.signal },
      );
  }

  /** `work`, given up when the archive closes: a closed backend never answers. */
  #open<T>(work: () => Promise<T>): Promise<T> {
    return untilAborted(this.#closed.signal, work, closedError);
  }

  async #entries(): Promise<Map<string, BackendEntry>> {
    this.#byPath ??= new Map(
      (await this.#open(() => this.#backend.list())).map((e) => [e.path, e]),
    );
    return this.#byPath;
  }

  async #entry(path: string): Promise<BackendEntry> {
    const e = (await this.#entries()).get(path);
    if (!e) throw new YoreError(`No file "${path}" in the archive.`, "ENOENT");
    return e;
  }

  async #read(path: string): Promise<Uint8Array<ArrayBuffer>> {
    const entry = await this.#entry(path);
    return this.#open(() => this.#backend.extract(entry));
  }

  async #fork(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const entry = await this.#entry(path);
    return this.#open(() => this.#backend.resourceFork(entry));
  }

  /**
   * Every file in the archive, folders implied by their paths.
   *
   * A path is as the archive has it, `..` included; `extract` never follows
   * one out of its folder. Bytes that are no archive, and an archive whose
   * list of files is itself encrypted, fail with `UNSUPPORTED`.
   */
  async entries(): Promise<ArchiveEntry[]> {
    return [...(await this.#entries()).values()].map(describe);
  }

  /**
   * The bytes of the file at `path` (its data fork, for a Mac file).
   *
   * One that needs a password the archive has not been given fails with `ENCRYPTED`.
   */
  read(path: string): Promise<Uint8Array> {
    return this.#read(path);
  }

  /** The resource fork of the Mac file at `path`, or null when it has none. */
  resourceFork(path: string): Promise<Uint8Array | null> {
    return this.#fork(path);
  }

  /**
   * The icon the file at `path` carries, as a URL an Image shows, or null.
   *
   * Classic Mac files keep one in their resource fork and Windows programs in
   * the program itself. It is null for a file without one, one too large to
   * unpack for it (64 MB) and one that cannot be read. `glyph` in the file's
   * entry always has something to show.
   */
  async icon(path: string): Promise<string | null> {
    const entry = describe(await this.#entry(path));
    const entryIcon = this.#options.icon ?? (await import("./archive/internal/icon.ts")).entryIcon;
    try {
      return await entryIcon(
        entry,
        (p) => this.#read(p),
        (p) => this.#fork(p),
      );
    } catch (error) {
      console.warn("[archive] no icon from", path, error);
      return null;
    }
  }

  /**
   * A URL of the picture, sound or video at `path`, good until the archive closes.
   *
   * It is for an Image or a player. The file is unpacked and kept in memory
   * until the archive closes; asking again gives the same URL. The name's
   * extension decides what the file is. Any other file fails with
   * `UNSUPPORTED`, an SVG, a web page and a PDF included: a page opened at such
   * a URL could run its scripts as the desktop. Use `read` for those.
   */
  url(path: string): Promise<string> {
    const known = this.#urls.get(path);
    if (known) return known;
    const made = this.#makeUrl(path);
    this.#urls.set(path, made);
    // A failure (no password yet) is not kept: the next call tries again.
    void made.catch(() => this.#urls.delete(path));
    return made;
  }

  async #makeUrl(path: string): Promise<string> {
    const type = passiveMediaType((await this.#entry(path)).name);
    if (type === null)
      throw new YoreError(`"${path}" is not a picture, sound or video.`, "UNSUPPORTED");
    const bytes = await this.#read(path);
    if (this.#closed.signal.aborted) throw closedError();
    if (this.#options.url) return this.#options.url(path);
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    this.#madeUrls.push(url);
    return url;
  }

  /** Whether any of the archive's contents are encrypted (a password opens them). */
  isEncrypted(): Promise<boolean> {
    return this.#open(() => this.#backend.hasEncryptedData());
  }

  /** The first of `paths` that needs the password, found by reading them. */
  async #firstLocked(paths: Iterable<string>, signal: AbortSignal): Promise<string | null> {
    for (const path of paths) {
      if (signal.aborted) return null;
      try {
        await this.#read(path);
      } catch (error) {
        if (needsPassword(error)) return path;
      }
    }
    return null;
  }

  /**
   * Gives the password for an encrypted archive.
   *
   * It is tried on a file that needs one: a wrong password fails with
   * `WRONG_PASSWORD` and the archive stays locked. An old zip's encryption
   * cannot always tell: about one wrong password in 256 passes.
   */
  async unlock(password: string): Promise<void> {
    if (!this.#unlocked && this.#locked === null && (await this.isEncrypted()))
      this.#locked = await this.#firstLocked((await this.#entries()).keys(), this.#closed.signal);
    await this.#open(() => this.#backend.usePassword(password));
    this.#byPath = null;
    try {
      if (this.#locked !== null) await this.#read(this.#locked);
      this.#unlocked = true;
    } catch (error) {
      if (!needsPassword(error)) throw error;
      await this.#open(() => this.#backend.usePassword(null));
      this.#byPath = null;
      this.#unlocked = false;
      throw new YoreError("That password does not open the archive.", "WRONG_PASSWORD");
    }
  }

  /** The files at `paths` and inside the folders there. */
  async #chosen(paths?: readonly string[]): Promise<ArchiveEntry[]> {
    const entries = await this.entries();
    if (!paths) return entries;
    const wanted = new Set<ArchiveEntry>();
    for (const given of paths) {
      const path = given.replace(/^\/+|\/+$/g, "");
      const found = entries.filter(
        (e) => !path || e.path === path || e.path.startsWith(`${path}/`),
      );
      if (!found.length) throw new YoreError(`Nothing at "${given}" in the archive.`, "ENOENT");
      for (const e of found) wanted.add(e);
    }
    return entries.filter((e) => wanted.has(e));
  }

  /** Runs `extraction` over `entries`, for who `asked`, until it is done,
   *  `cancel` or `close`. */
  async #extract(
    asked: ReturnType<typeof keepCaller>,
    entries: readonly ArchiveEntry[],
    onProgress: ((progress: ArchiveProgress) => void) | undefined,
    extraction: (job: ExtractJob) => Promise<ArchiveExtraction>,
  ): Promise<ArchiveExtraction> {
    const run = new AbortController();
    const { signal } = run;
    const { report } = this.#options;
    // Reads end at once when stopped, whatever the backend is still doing.
    const running = <T>(work: () => Promise<T>): Promise<T> =>
      untilAborted(signal, work, () => new YoreError("The extraction was stopped.", "CANCELLED"));
    this.#running.add(run);
    try {
      return await extraction({
        entries,
        onProgress:
          onProgress && report
            ? (progress) =>
                report(() => {
                  onProgress(progress);
                })
            : onProgress,
        signal,
        read: (path) => running(() => this.#read(path)),
        resourceFork: (path) => running(() => this.#fork(path)),
        check: async () => {
          if (this.#unlocked || !(await this.isEncrypted())) return;
          const locked = await this.#firstLocked(
            entries.map((e) => e.path),
            signal,
          );
          if (locked === null) return;
          this.#locked = locked;
          throw new YoreError("The archive needs its password.", "ENCRYPTED");
        },
        admit: async (path) => {
          // (A test's files are nobody's.)
          if (!this.#options.target) await asked(() => checkMayOpen(path));
        },
      });
    } finally {
      this.#running.delete(run);
    }
  }

  /**
   * Extracts the archive, or some of it, into an existing folder.
   *
   * Files keep the folders they have in the archive, and Mac files their
   * resource fork, type and creator. A file already there is replaced. One that
   * cannot be read or written, or whose path leads out of the folder (`../x`),
   * counts as failed and the rest go on. When a file needs a password the
   * archive has not been given, nothing is written and it fails with
   * `ENCRYPTED`. `onProgress` is called after each file; `cancel` stops it.
   *
   * @example
   * ```wren
   * import "system/files" for Files
   * import "lib/archive" for Archive
   * var home = Files.folder("home")
   * var zip = Archive.openFile(home + "/Downloads/notes.zip")
   * var done = zip.extract(home + "/Documents", {"paths": ["notes/a.txt"]}) {|p|
   *   System.print("%(p.done) of %(p.total)") //> 1 of 1
   * }
   * System.print("%(done.extracted) extracted, %(done.failed) failed")
   * //> 1 extracted, 0 failed
   * zip.close()
   * ```
   *
   * @wren-coalesce onProgress
   */
  async extract(
    folder: string,
    options: ArchiveExtractOptions = {},
    onProgress?: (progress: ArchiveProgress) => void,
  ): Promise<ArchiveExtraction> {
    const asked = keepCaller();
    const entries = await this.#chosen(options.paths);
    const { extractInto } = await import("./archive/internal/extract.ts");
    return this.#extract(asked, entries, onProgress, (job) =>
      extractInto(folder, job, this.#options.target),
    );
  }

  /**
   * Extracts the whole archive into the folder the archive's file is in.
   *
   * An archive with several items at its top gets a new folder named after it,
   * so its files are not scattered. A single file or folder is put beside the
   * archive. Either gets a name nothing there has, so nothing is replaced.
   * Otherwise it works like `extract`.
   *
   * @wren-coalesce onProgress
   */
  async extractBeside(
    archivePath: string,
    onProgress?: (progress: ArchiveProgress) => void,
  ): Promise<ArchiveExtraction> {
    const asked = keepCaller();
    const entries = await this.entries();
    const { extractBeside } = await import("./archive/internal/extract.ts");
    return this.#extract(asked, entries, onProgress, (job) =>
      extractBeside(archivePath, job, this.#options.target),
    );
  }

  /** Stops a running extraction; it answers with `cancelled` true, and files already written stay. */
  cancel(): void {
    for (const run of this.#running) run.abort();
  }

  /** Closes the archive: it cannot be read after, and its URLs stop working. */
  close(): void {
    if (this.#closed.signal.aborted) return;
    this.cancel();
    this.#closed.abort();
    for (const url of this.#madeUrls) URL.revokeObjectURL(url);
    this.#byPath = null;
    this.#backend.close();
  }
}

/**
 * Opens an archive from its bytes.
 *
 * For an archive in a file, `openFile` does not bring the bytes to the program.
 */
export async function open(source: Blob, options: ArchiveOptions = {}): Promise<ArchiveReader> {
  return reader(await openBackend(source), { signal: options.signal });
}

/**
 * Opens the archive file at `path`.
 *
 * Its bytes stay with the system: the program gets only what it lists and reads.
 */
export async function openFile(path: string, options: ArchiveOptions = {}): Promise<ArchiveReader> {
  return open(await readBlob(path), options);
}
