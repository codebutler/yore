// The versions of real files, for the filesystem that has them
// (real-file-system.ts). A host binds what keeps them (real-file-history.ts
// over a store of its own); without it real files keep no versions, and
// asking for them rejects with ENOTSUP.

import type { RealFileOperations, RealStat } from "../../../platform/real-files.ts";
import type { SessionParticipant, SessionInfo, VersionListRow, WriteCtx } from "./file-records.ts";

/** What the history asks of the filesystem it is of. */
export interface VersionedFiles {
  readonly ops: RealFileOperations;
  /** The id of the file `stat` describes, at `path`. */
  idAt(path: string, stat: RealStat): string;
  /** Where the file `id` is, or null when it is gone. */
  pathOf(id: string): Promise<string | null>;
  /** Runs `run` between two changes this program makes at `path`. */
  between(path: string, run: () => Promise<void>): Promise<void>;
  /** The file's versions are not what they were. */
  changed(id: string): void;
}

/** The content of a file as it was: a save by replacement leaves it there. */
export interface FileContent {
  /** Null when it is not there any more. */
  read(): Promise<Uint8Array | null>;
  close(): void;
}

/** A file at one moment. Given to the history, which closes it. */
export interface FileMoment {
  readonly id: string;
  readonly path: string;
  readonly stat: RealStat;
  /** Null for a file whose versions are not kept. */
  readonly content: FileContent | null;
}

export interface FileSave {
  readonly id: string;
  readonly path: string;
  /** What the save replaced; null when it made the file. */
  readonly before: FileMoment | null;
  readonly after: RealStat;
  readonly bytes: Uint8Array;
  readonly context?: WriteCtx | undefined;
}

export interface FileVersionContent {
  readonly row: VersionListRow;
  /** The file's name then. */
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** The history of one filesystem's files. What only tells it something
 *  returns at once and never throws: a save does not wait for its history,
 *  and is a save without one. */
export interface RealFileHistory {
  /** Whether versions of the file `stat` describes are kept. */
  keeps(stat: RealStat): boolean;
  /** The file as it is now, its content to be read later. */
  moment(id: string, path: string, stat: RealStat): Promise<FileMoment>;
  saved(save: FileSave): void;
  /** The item at `from` is at `to` now; `file` says it is one file. */
  moved(from: string, to: string, file?: FileMoment): void;
  /** The file `id` is at `path` now, as `stat` says. */
  carried(id: string, path: string, stat: RealStat): void;
  /** The item at `path`, and all in it, was deleted. */
  removed(path: string): void;
  /** The file at `path` was changed, but not by a save: by another program,
   *  or by `app` a part at a time. */
  changed(path: string, app?: string): void;

  /** Newest first. */
  versions(id: string): Promise<VersionListRow[]>;
  sessions(id: string): Promise<SessionInfo[]>;
  read(id: string, vid: number): Promise<FileVersionContent | null>;
  checkpoint(file: FileMoment, label: string | null): Promise<VersionListRow>;
  label(id: string, vid: number, label: string): Promise<VersionListRow | null>;
  delete(id: string, vid: number): Promise<void>;
  begin(
    file: FileMoment,
    options: { readonly app: string; readonly participants?: SessionParticipant[] | undefined },
  ): Promise<SessionInfo>;
  /** `file` is null when it is gone. */
  end(id: string, sid: string, file: FileMoment | null): Promise<void>;
  addParticipants(sid: string, people: readonly SessionParticipant[]): Promise<void>;
  /** What to tell whoever looks at the file's versions, or null: that older
   *  ones were let go, or that new ones are not kept. */
  notice(id: string): Promise<string | null>;
}

/** What a host binds. */
export interface RealFileVersions {
  attach(files: VersionedFiles): RealFileHistory;
  /** Keeps what was saved last, and closes. */
  dispose(): Promise<void>;
}

let current: RealFileVersions | null = null;
let attached: { readonly files: VersionedFiles; readonly history: RealFileHistory } | null = null;

export function bindRealFileVersions(versions: RealFileVersions): () => Promise<void> {
  if (current) throw new Error("The versions of real files are already bound");
  current = versions;
  let released: Promise<void> | null = null;
  return () =>
    (released ??= versions.dispose().finally(() => {
      if (current !== versions) return;
      current = null;
      attached = null;
    }));
}

/** The history of `files`, or null where a host keeps none. */
export function realFileHistory(files: VersionedFiles): RealFileHistory | null {
  if (!current) return null;
  if (attached?.files !== files) attached = { files, history: current.attach(files) };
  return attached.history;
}

/** `RealFileHistory.notice` for whoever shows a file's versions; null where
 *  the files are Yore's own. */
export function versionsNotice(id: string): Promise<string | null> {
  return attached ? attached.history.notice(id) : Promise.resolve(null);
}
