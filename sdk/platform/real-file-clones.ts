// Copies of real files that take no space: on btrfs, xfs and APFS a copy can
// share the original's blocks, and only what is changed in either is stored
// twice. The versions of large files are kept as such copies
// (real-file-history.ts); a host brings what makes them.

/** What a file takes on its volume. */
export interface RealFileSpace {
  readonly size: number;
  /** The bytes no other file shares: what is free once this one is deleted. */
  readonly own: number;
}

/** A folder of copies, each with a name that is never used again. */
export interface RealFileClones {
  /** Copies the file at `path`, a link followed, and says the copy's name;
   *  null where that would take space, or cannot be. */
  take(path: string): Promise<string | null>;
  /** The path of the copy `name`. */
  pathOf(name: string): string;
  /** What the file at `path` takes, a copy or another; null when nobody says,
   *  or it is not there. */
  space(path: string): Promise<RealFileSpace | null>;
  /** The copy as a Blob that reads it when it is read, and as long as it is
   *  there. */
  blob(name: string, type: string): Promise<Blob>;
  /** Waits until the copy is safely on the disk. */
  sync(name: string): Promise<void>;
  /** Deletes the copy, if it is there. */
  remove(name: string): Promise<void>;
  /** The copies made before `time`. */
  madeBefore(time: number): Promise<string[]>;
}
