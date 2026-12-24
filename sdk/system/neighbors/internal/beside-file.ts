// The file a server makes beside one it may not write over yet
// (held-writes.ts): "Letter (incomplete).txt".
//
// It lies in the user's folder for as long as the other computer has the
// original open, which may be hours, and the user may take it: move it, rename
// it, hide it, write in it. From then on it is the user's. So it is not enough
// that a file with its id is somewhere: it is the server's only where it was
// made, with nothing hidden on the way there, and as the server last wrote it.
// Ask `isOurs` before each write to it; `remove` asks by itself.
import type { FileEntry } from "../../files.ts";

/** The slice of sdk/system/files.ts this uses. */
export interface BesideVfs {
  stat(path: string): Promise<FileEntry | null>;
  pathFor(id: string): Promise<string | null>;
  removeById(id: string): Promise<unknown>;
}

export class BesideFile {
  readonly #vfs: BesideVfs;
  readonly #share: string;
  #modifiedAt: number | undefined;
  #size: number | undefined;

  /** `made`: what the filesystem said when it was made at `path`, in the
   *  shared folder `share`. */
  constructor(
    vfs: BesideVfs,
    share: string,
    readonly path: string,
    readonly id: string,
    made: FileEntry,
  ) {
    this.#vfs = vfs;
    this.#share = share;
    this.wrote(made);
  }

  /** The server wrote it, and `entry` is what the filesystem has now. */
  wrote(entry: FileEntry): void {
    this.#modifiedAt = entry.modifiedAt;
    this.#size = entry.size;
  }

  /** Writes to it with `work`, which answers what the filesystem has then. One
   *  that breaks off may have touched it too: it is the server's still, or each
   *  new try would make another. */
  async write(work: () => Promise<FileEntry | null>): Promise<void> {
    try {
      const entry = await work();
      if (entry) this.wrote(entry);
    } catch (error) {
      const left = await this.#vfs.stat(this.path).catch(() => null);
      if (left?.id === this.id) this.wrote(left);
      throw error;
    }
  }

  /** What is there now, if it is still the server's. */
  async #ours(): Promise<FileEntry | null> {
    if ((await this.#vfs.pathFor(this.id)) !== this.path) return null;
    if (!this.path.startsWith(`${this.#share}/`)) return null;
    let at = this.#share;
    let entry = await this.#vfs.stat(at);
    for (const name of this.path.slice(at.length + 1).split("/")) {
      if (!entry || entry.hidden) return null;
      at += `/${name}`;
      entry = await this.#vfs.stat(at);
    }
    return entry &&
      !entry.hidden &&
      entry.id === this.id &&
      entry.modifiedAt === this.#modifiedAt &&
      entry.size === this.#size
      ? entry
      : null;
  }

  async isOurs(): Promise<boolean> {
    return (await this.#ours()) !== null;
  }

  /** Removes it, and answers what it was; null when it is the user's by now,
   *  and stays. */
  async remove(): Promise<FileEntry | null> {
    const entry = await this.#ours();
    if (entry) await this.#vfs.removeById(this.id);
    return entry;
  }
}
