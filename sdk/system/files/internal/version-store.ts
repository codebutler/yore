// Where the versions of real files are kept, as their history
// (real-file-history.ts) uses it: the ledger's rows (version-ledger.ts), the
// chunks a version's content is in, and what each file was when it was last
// accounted for.

import type { EncodedChunk } from "./chunk-codec.ts";
import type { LedgerStore, LedgerVersion } from "./version-ledger.ts";
import type { CapRow } from "./versions-cap.ts";
import type { SessionRow } from "./versions-policy.ts";

/** What the store knows of a file. */
export interface VersionedFile {
  readonly id: string;
  /** Where it was last known to be. */
  readonly path: string;
  /** Its modified time and size when it was last accounted for. */
  readonly signature: string;
  /** When versions of it were let go for the store's size, or null. */
  readonly letGoAt: number | null;
}

/** One transaction. Every answer is there at once: nothing is waited for
 *  between the first call and the last but the answers themselves. */
export interface VersionTransaction extends LedgerStore {
  /** The versions added so far in this transaction. Their content is still
   *  to be written (`putContent`), and they are not listed until it is. */
  readonly added: readonly number[];
  file(id: string): VersionedFile | null;
  filesAt(path: string): VersionedFile[];
  putFile(id: string, path: string, signature: string): void;
  /** The files at `from`, and in it, are at `to` now. */
  movePaths(from: string, to: string): void;
  /** Forgets the files at `path` and in it, with their versions. */
  forgetPath(path: string): void;
  /** What was kept of the file `from` is the file `to`'s. */
  rename(from: string, to: string): void;
  /** The versions of a file that have their content. */
  listVersions(id: string): LedgerVersion[];
  /** Whether a version's content is all there. */
  hasContent(vid: number): boolean;
  /** Adds the next chunks of a version's content; `last`: that was all.
   *  False: the version is gone. */
  putContent(vid: number, at: number, chunks: readonly EncodedChunk[], last: boolean): boolean;
  /** The names of a version's chunks, in order. */
  contentOf(vid: number): string[];
  chunk(hash: string): Pick<EncodedChunk, "data" | "enc"> | null;
  /** The bytes all chunks take. */
  storedBytes(): number;
  capRows(): CapRow[];
  /** Lets a version go for the store's size, and notes it with its file;
   *  the bytes that frees. */
  letGo(vid: number, now: number): number;
  /** Whether the last new version was not kept: named ones fill the store. */
  isFull(): boolean;
  setFull(full: boolean): void;
  openSessions(): SessionRow[];
  /** Some of the files whose newest version is from before `ts`. */
  quietFiles(ts: number, most: number): VersionedFile[];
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
  /** Which of `owners` still run. */
  alive(owners: readonly string[]): Promise<ReadonlySet<string>>;
  dispose(): Promise<void>;
}
