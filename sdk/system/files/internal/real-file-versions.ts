// The versions of real files, for the filesystem that has them
// (real-file-system.ts). A host binds what keeps them (real-file-history.ts
// over a store of its own); without it real files keep no versions, and
// asking for them rejects with ENOTSUP.

import {
  realFileOperations,
  type RealFileSource,
  type RealSpace,
  type RealStat,
} from "../../../platform/real-files.ts";
import type {
  HistoryUsage,
  SessionParticipant,
  SessionInfo,
  VersionListRow,
  WriteCtx,
} from "./file-records.ts";
import type { KeptOperations } from "./kept-files.ts";
import type { VersionedFile } from "./version-store.ts";

/** The folders `find` listed already. */
export type FolderLists = Map<string, ReturnType<KeptOperations["list"]>>;

/** What the history asks of the filesystem it is of. */
export interface VersionedFiles {
  readonly ops: KeptOperations;
  /** The id of the file `stat` describes, at `path`. */
  idAt(path: string, stat: RealStat): string;
  /** Where the file `id` is, or null when that is not known. */
  pathOf(id: string): Promise<string | null>;
  /** The same of a file the history knows, looking for it where it was, and
   *  what became of it when it is not found. `lists`: for several one after
   *  another, so that a folder is listed once for all of them. */
  find(
    file: Pick<VersionedFile, "id" | "path" | "device">,
    lists?: FolderLists,
  ): Promise<Whereabouts>;
  /** Whether the file is, or may be, at a path known for it. Fails when it
   *  cannot be looked at. */
  mayBeWhereItWas(file: Pick<VersionedFile, "id" | "path">): Promise<boolean>;
  /** Whether a window has the file `id` open: it stays that file whatever
   *  another program puts in its place. */
  isOpen(id: string): boolean;
  /** Whether the file `stat` describes took the place of the file `id` in one
   *  step: a save that writes a new file and gives it the old one's name. */
  replaced(id: string, stat: RealStat): boolean;
  /** The space of the volume Yore's data is on. */
  space(): Promise<RealSpace | null>;
  /** Runs `run` between two changes this program makes at `path`. */
  between(path: string, run: () => Promise<void>): Promise<void>;
  /** The file's versions are not what they were. */
  changed(id: string): void;
}

/** The code of a restore that was refused because what the file holds now
 *  could not be kept first (`RestoreOptions.anyway` does it without). */
export const NOT_KEPT = "ENOTKEPT";

/** Where a file is: "gone" was deleted for certain, "lost" was deleted or
 *  moved to where it is not found, "away" is on a volume that is not here. */
export type Whereabouts =
  | { readonly state: "here"; readonly path: string }
  | { readonly state: "gone" | "lost" | "away" };

/** The content of a file as it was: a save by replacement leaves it there. */
export interface FileContent {
  /** The clone it is, of a large file: that is kept, and not read. */
  readonly clone?: string;
  /** Null when it is not there any more, or is a clone. */
  read(): Promise<Uint8Array | null>;
  close(): void;
}

/** A file, where it is and as it is there. */
export interface FileAt {
  readonly id: string;
  readonly path: string;
  readonly stat: RealStat;
}

/** A file at one moment. Given to the history, which closes it. */
export interface FileMoment extends FileAt {
  /** Null for a file whose versions are not kept. */
  readonly content: FileContent | null;
  /** Its versions would be kept, but it is large and cannot be cloned. */
  readonly unkept?: boolean;
}

export interface FileSave {
  readonly id: string;
  readonly path: string;
  /** What the save replaced; null when it made the file. */
  readonly before: FileMoment | null;
  readonly after: RealStat;
  readonly bytes: Uint8Array | RealFileSource;
  readonly context?: WriteCtx | undefined;
}

/** The content of a version that is a clone of the file. */
export interface ClonedContent {
  /** Reads it when it is read, and as long as the version is there. */
  blob(type: string): Promise<Blob>;
  /** It, whatever becomes of the version, until that is closed. */
  hold(): Promise<{ readonly source: RealFileSource; close(): void }>;
}

export interface FileVersionContent {
  readonly row: VersionListRow;
  /** The file's name then. */
  readonly name: string;
  readonly mime: string;
  readonly content: Uint8Array | ClonedContent;
}

/** A version that was kept of a file before it came to this computer. */
export interface BroughtVersion {
  readonly ts: number;
  /** The file's name then. */
  readonly name: string;
  readonly reason: string;
  readonly label: string | null;
  readonly bytes: Uint8Array;
}

/** The history of one filesystem's files. What only tells it something
 *  returns at once and never throws: a save does not wait for its history,
 *  and is a save without one. */
export interface RealFileHistory {
  /** Whether versions of the file at `path` are kept, wherever its links
   *  lead. Never rejects. */
  keeps(path: string, stat: RealStat): Promise<boolean>;
  /** The file as it is now, its content to be read later. */
  moment(id: string, path: string, stat: RealStat): Promise<FileMoment>;
  saved(save: FileSave): void;
  /** The item at `from` is at `to` now; `file` says it is one file. */
  moved(from: string, to: string, file?: FileMoment): void;
  /** The file `id` is at `path` now, as `stat` says. */
  carried(id: string, path: string, stat: RealStat): void;
  /** Another program put a new file in the place of `id`, which goes on as that:
   *  what is there now is not what was kept, however alike the two look. */
  replaced(id: string): void;
  /** These files were deleted for good. */
  removed(ids: readonly string[]): void;
  /** The file at `path` was changed, but not by a save: by another program,
   *  or by `app` a part at a time. */
  changed(path: string, app?: string): void;

  /** Newest first. */
  versions(id: string): Promise<VersionListRow[]>;
  sessions(id: string): Promise<SessionInfo[]>;
  read(id: string, vid: number): Promise<FileVersionContent | null>;
  checkpoint(file: FileMoment, label: string | null): Promise<VersionListRow>;
  /** Keeps the file as it is, and waits until that is safely on the disk;
   *  rejects when it cannot be. */
  secure(file: FileMoment): Promise<void>;
  label(id: string, vid: number, label: string): Promise<VersionListRow | null>;
  delete(id: string, vid: number): Promise<void>;
  /** Deletes every version of the file, or of all files, named ones too. */
  clear(id?: string): Promise<void>;
  /** How many versions there are of earlier files that had the file's name and
   *  are not found any more. */
  earlier(file: FileAt): Promise<number>;
  /** Makes those the file's, beside its own. */
  takeOver(file: FileAt): Promise<void>;
  /** What was kept of the file `id`, which is no more, is the history of the
   *  file `to`, made of its newest version. */
  give(
    id: string,
    to: Pick<VersionedFile, "id" | "path" | "device">,
    stat: RealStat,
  ): Promise<void>;
  /** Keeps `version` with the file's own, unless it is there. False when no
   *  versions are kept of the file, or there is no space for this one beside
   *  what was kept here: none of that goes for it. */
  bring(file: FileAt, version: BroughtVersion): Promise<boolean>;
  /** Keeps `bytes`, which the file never held, with its versions, and waits
   *  until they are safely on the disk. Rejects when they cannot be kept. A
   *  window's text while the user is asked whose version stays takes the place
   *  of the one before it (`asideKey`). */
  aside(file: FileAt, bytes: Uint8Array, context: WriteCtx | undefined): Promise<void>;
  /** The file holds the window's text now: the version kept meanwhile goes. */
  asideSaved(id: string, context: WriteCtx | undefined): Promise<void>;
  /** Whether what the file holds is the user's own doing in Yore (a document
   *  window's save, an older version put back), and no other program wrote to
   *  it since it was from `readAt`. */
  isOwn(id: string, stat: RealStat, readAt: number): Promise<boolean>;
  /** `old` is what `file` held before: the file whose name it has now, which
   *  another program took away, or a copy made before it was written over.
   *  Keeps that as a version, and what was kept of `old` with it. False when
   *  no versions are kept of the file, or this one can't be. */
  was(file: FileMoment, old: FileMoment): Promise<boolean>;
  usage(): Promise<HistoryUsage>;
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
/** The files whose history is asked for by an id, before they asked for it. */
let offered: VersionedFiles | null = null;

/** What was asked of the history and has not come to it yet: a session that
 *  ends as its window closes looks for its file first. */
const asking = new Set<Promise<unknown>>();
/** How long the end of the program waits for that. */
const ASKING_WAIT_MS = 5000;

/** `work`, which the history is not closed before. */
export function beforeHistoryCloses<T>(work: Promise<T>): Promise<T> {
  asking.add(work);
  const done = () => asking.delete(work);
  work.then(done, done);
  return work;
}

/** Nothing is asked any more, nor by whoever waited for an answer. */
async function allAsked(): Promise<void> {
  const until = performance.now() + ASKING_WAIT_MS;
  do {
    const enough = Math.max(0, until - performance.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(asking),
      new Promise((resolve) => (timer = setTimeout(resolve, enough))),
    ]);
    clearTimeout(timer);
    await new Promise((resolve) => setTimeout(resolve, 0));
  } while (asking.size > 0 && performance.now() < until);
}

export function bindRealFileVersions(versions: RealFileVersions): () => Promise<void> {
  if (current) throw new Error("The versions of real files are already bound");
  current = versions;
  let released: Promise<void> | null = null;
  return () =>
    (released ??= allAsked()
      .then(() => versions.dispose())
      .finally(() => {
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

/** The files there are, for a history asked for by a file's id: a program that
 *  has only looked at files yet has asked for none itself. */
export function offerVersionedFiles(files: VersionedFiles): void {
  offered = files;
}

/** The history and its files; null where a host keeps none, or the files are
 *  Yore's own. */
function here(): typeof attached {
  if (!attached && offered) realFileHistory(offered);
  return attached;
}

/** `RealFileHistory.notice` for whoever shows a file's versions; null where
 *  the files are Yore's own. */
export function versionsNotice(id: string): Promise<string | null> {
  return here()?.history.notice(id) ?? Promise.resolve(null);
}

async function fileOf(id: string): Promise<FileAt | null> {
  const files = here()?.files;
  const path = (await files?.pathOf(id)) ?? null;
  const stat = path === null ? null : ((await files?.ops.stat(path)) ?? null);
  return path !== null && stat ? { id, path, stat } : null;
}

/** `RealFileHistory.earlier` of the file `id`: what whoever shows its versions
 *  offers beside them. 0 where the files are Yore's own. */
export async function earlierVersions(id: string): Promise<number> {
  const file = await fileOf(id);
  return file && attached ? attached.history.earlier(file) : 0;
}

export async function takeOverVersions(id: string): Promise<void> {
  const file = await fileOf(id);
  if (!file || !attached) return;
  await attached.history.takeOver(file);
  attached.files.changed(id);
}

/** `RealFileHistory.bring` for the file `id`. */
export async function bringVersion(id: string, version: BroughtVersion): Promise<boolean> {
  const file = await fileOf(id);
  return file && attached ? attached.history.bring(file, version) : false;
}

/** What editors add to a file's name when they put a new one in its place. */
const BACKUPS = ["~", ".bak", ".orig"];

/** The names a file at `path` has as the backup of a new one there. */
export const backupsOf = (path: string): string[] => BACKUPS.map((ending) => path + ending);

/** A file by the path it has, and by one that leads to it through the folder it
 *  is in, held open (`RealFileOperations.within`). */
export interface HeldPath {
  readonly path: string;
  readonly by: string;
}

/** `RealFileHistory.was` for two files that are there. False too where one of
 *  them is a link, or no file. */
export function keepAsBefore(file: HeldPath, old: HeldPath): Promise<boolean> {
  return beforeHistoryCloses(asBefore(file, old));
}

async function asBefore(file: HeldPath, old: HeldPath): Promise<boolean> {
  const history = here()?.history;
  if (!history || !attached) return false;
  const { files } = attached;
  const ops = realFileOperations();
  const at = async ({ path, by }: HeldPath): Promise<FileAt | null> => {
    const stat = await ops.stat(by);
    return stat?.kind === "file" && !stat.link ? { id: files.idAt(path, stat), path, stat } : null;
  };
  const [now, before] = [await at(file), await at(old)];
  if (!now || !before) return false;
  const contentOf = ({ stat }: FileAt, { by }: HeldPath) => ({
    async read() {
      const bytes = await ops.read(by).catch(() => null);
      return bytes?.length === stat.size ? bytes : null;
    },
    close() {},
  });
  const kept = await history.was(
    { ...now, content: contentOf(now, file) },
    { ...before, content: contentOf(before, old) },
  );
  if (kept) files.changed(now.id);
  return kept;
}
