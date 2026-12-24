// Where the versions of real files are kept, as their history
// (real-file-history.ts) uses it: the ledger's rows (version-ledger.ts), the
// chunks a version's content is in, and what each file was when it was last
// accounted for. A large file's version is a clone of the file instead
// (real-file-clones.ts), which the store names.

import type { EncodedChunk } from "./chunk-codec.ts";
import type { VersionSize } from "./history-usage.ts";
import type { LedgerStore, LedgerVersion } from "./version-ledger.ts";
import type { CapRow } from "./versions-cap.ts";
import type { SessionRow } from "./versions-policy.ts";

/** What the store knows of a file. */
export interface VersionedFile {
  readonly id: string;
  /** Where it was last known to be: to look for it and to show it, never to
   *  tell which file it is. */
  readonly path: string;
  readonly device: number;
  /** Its modified time and size when it was last accounted for. */
  readonly signature: string;
  /** When versions of it were let go for the store's size, or null. */
  readonly letGoAt: number | null;
  /** When it was first found to be deleted for certain, or null. */
  readonly goneAt: number | null;
  /** The days since then on which Yore ran. */
  readonly goneDays: number;
}

/** A version that is kept as a clone of the file. */
export interface ClonedVersion {
  readonly vid: number;
  /** The clone's name. */
  readonly clone: string;
  readonly size: number;
  readonly ts: number;
  readonly label: string | null;
}

/** One transaction. Every answer is there at once: nothing is waited for
 *  between the first call and the last but the answers themselves. */
export interface VersionTransaction extends LedgerStore {
  /** The versions added so far in this transaction. Their content is still
   *  to be written (`putContent`), and they are not listed until it is. */
  readonly added: readonly number[];
  file(id: string): VersionedFile | null;
  files(): VersionedFile[];
  filesAt(path: string): VersionedFile[];
  /** The file is there, as `file` says: it is not gone. */
  putFile(file: Omit<VersionedFile, "letGoAt" | "goneAt" | "goneDays">): void;
  setPath(id: string, path: string): void;
  setGone(id: string, at: number | null): void;
  /** Yore runs on the day of `now`. */
  ranOn(now: number): void;
  /** The files at `from`, and in it, are at `to` now. */
  movePaths(from: string, to: string): void;
  /** Forgets files, with their versions; whether any was known. */
  forget(ids: readonly string[]): boolean;
  /** What was kept of the file `from` is the file `to`'s, beside what that
   *  has. */
  rename(from: string, to: string): void;
  /** The versions of a file that have their content. */
  listVersions(id: string): LedgerVersion[];
  /** Whether a version's content is all there (its clone may be gone). */
  hasContent(vid: number): boolean;
  /** Adds the next chunks of a version's content; `last`: that was all.
   *  False: the version is gone. */
  putContent(vid: number, at: number, chunks: readonly EncodedChunk[], last: boolean): boolean;
  /** The content of a version is the clone `name`, which the store deletes
   *  with it. False: the version is gone. */
  putClone(vid: number, name: string): boolean;
  /** The name of the clone a version is kept as; null for another. */
  cloneOf(vid: number): string | null;
  /** The clones of a file's versions. */
  clones(id: string): ClonedVersion[];
  /** The names of all clones, and the files they are of. */
  allClones(): { readonly clone: string; readonly recordId: string }[];
  /** What a version's clone takes, as was found now. */
  setHeld(vid: number, bytes: number): void;
  /** The names of a version's chunks, in order; none of a clone's. */
  contentOf(vid: number): string[];
  chunk(hash: string): Pick<EncodedChunk, "data" | "enc"> | null;
  /** The bytes all chunks and clones take. */
  storedBytes(): number;
  /** Of those, what no version with a name has. */
  unnamedBytes(): number;
  capRows(): CapRow[];
  sizes(): VersionSize[];
  /** The files that have versions, or had some that were let go. */
  filesWithHistory(): string[];
  /** Notes that the user was told that no version of the file was kept; whether
   *  that is new. */
  firstTold(id: string): boolean;
  /** That versions of the file were let go does not matter any more. */
  forgetLetGo(id: string): void;
  /** Lets a version go for the store's size, and notes it with its file;
   *  the bytes that frees. */
  letGo(vid: number, now: number): number;
  /** Sets or takes away a note every program sees; whether that changed it. */
  note(name: string, on: boolean): boolean;
  noted(name: string): boolean;
  openSessions(): SessionRow[];
  /** Versions whose content the program that made them never finished, by
   *  that program. */
  unfinished(): { readonly vid: number; readonly owner: string }[];
}

export interface RealFileVersionStore {
  /** This program, in the sessions and versions it opens. */
  readonly owner: string;
  /** Runs `operation` in one transaction, after every earlier one. Waits for
   *  another program's, without blocking this one. */
  run<T>(operation: (transaction: VersionTransaction) => Promise<T> | T): Promise<T>;
  /** What was written so far is on the disk, whatever happens now. */
  sync(): Promise<void>;
  /** Gives the space of what was deleted back to the disk, a part at a time
   *  between other transactions. Nothing of it is left in the store. */
  giveBack(): Promise<void>;
  /** Which of `owners` still run. */
  alive(owners: readonly string[]): Promise<ReadonlySet<string>>;
  dispose(): Promise<void>;
}
