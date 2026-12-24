import type { CaptureReason } from "./versions-policy.ts";
import type { FileEntry } from "./entries.ts";

// A stored files-store row: any FileEntry payload plus the invariants
// every persisted record carries (see "Record shape" above).
/**
 * A stored file's record as a version saved it: its fields, id and name included.
 *
 * @wren-name StoredRecord
 */
export type UserRecord = FileEntry & {
  id: string;
  parentId: string | null;
  name: string;
  type: string;
  modifiedAt: number;
};

// Rows of the `versions` store (vid is IDB-assigned autoIncrement).
/**
 * One saved version of a file, with the record as it was.
 *
 * @wren-name FileVersionRecord
 */
export type VersionRow = {
  /** The version's number (Files.restoreVersionById takes it). */
  vid: number;
  /** The id of the file it is a version of. */
  recordId: string;
  /** When it was saved, in milliseconds since 1970. */
  ts: number;
  /** Its size in bytes. */
  size: number;
  /** The file's record as it was. */
  snapshot: UserRecord;
  /** The id of the session whose work it is (null when unknown). */
  session?: string | null;
  /** Why it was kept: "burst", "open", "close", "checkpoint", "rename", "restore". */
  reason?: string;
  /** Its name, when someone named it (named versions are kept for good). */
  label?: string | null;
};

// What listVersionsById returns per version (metadata only — the
// snapshot stays in IDB until readVersionById fetches it).
/** The older versions kept of one file. */
export interface HistoryFile {
  readonly id: string;
  /** Where the file is, or was when it was last seen. */
  readonly path: string;
  /** Whether it is there: "gone" was deleted, or moved by another program to
   *  where it is not found; "away" is on a disk that is not connected. */
  readonly state: "here" | "gone" | "away";
  readonly versions: number;
  /** How many of them have a name. */
  readonly named: number;
  /** What they take. (What two files share is counted with both.) */
  readonly bytes: number;
}

/** What the older versions of all files take. */
export interface HistoryUsage {
  /** The ones with no name. */
  readonly bytes: number;
  /** The most those may take together, or null where each file has a limit of
   *  its own only. */
  readonly limit: number | null;
  /** The ones with a name, which are kept beside that. */
  readonly namedBytes: number;
  /** The files, those whose versions take most first. */
  readonly files: readonly HistoryFile[];
}

/**
 * One saved version of a file: its number, when it was saved, and its size.
 *
 * @wren-name FileVersion
 */
export type VersionListRow = {
  /** The version's number (Files.restoreVersionById takes it). */
  vid: number;
  /** When it was saved, in milliseconds since 1970. */
  ts: number;
  /** Its size in bytes. */
  size: number;
  /** The file's type then. */
  type?: string;
  /** The id of the session whose work it is (null when unknown). */
  session?: string | null;
  /** Why it was kept: "burst", "open", "close", "checkpoint", "rename", "restore". */
  reason?: string;
  /** Its name, when someone named it (named versions are kept for good). */
  label?: string | null;
};

/**
 * One app's time with a file, from opening it to closing it.
 *
 * A document window is one; a script or Filer writing the file outside any
 * window gets one per source that ends after a few quiet minutes. Several
 * may overlap on one file.
 *
 * @wren-name FileSessionInfo
 */
export type SessionInfo = {
  /** The session's id (a version's `session` names it). */
  sid: string;
  /** The id of the file. */
  recordId: string;
  /** The app (or script source) that had the file open. */
  app: string;
  /** True when no window opened it: writes from a script, Filer, a neighbor. */
  implicit: boolean;
  /** When it opened, in milliseconds since 1970. */
  startedAt: number;
  /** When it closed (null while it is still open). */
  endedAt: number | null;
  /** How it ended: "close", "quiet" (an implicit session), or "crash" (its tab went away). */
  endReason?: string;
  /** When it last changed the file (null if it never did). */
  lastWriteAt: number | null;
  /** How many times it changed the file. */
  writes: number;
  /** The version holding the file as it was when the session opened (null: none). */
  openVid: number | null;
  /** The version holding the file as it was when the session closed (null: none yet). */
  closeVid: number | null;
  /** Who took part: this user, and anyone who joined a shared session. */
  participants: SessionParticipant[];
};

/** Someone who took part in a session. */
export type SessionParticipant = {
  /** Their screen name. */
  name: string;
  /** Their public key, when known. */
  pubkey?: string | null;
};

// How a write names its session and source (files.ts builds it).
export type WriteCtx = {
  /** The session id the caller named, or found for its window. */
  session?: string | null;
  /** The session for a record id (a window's open sessions). */
  sessionFor?: (recordId: string) => string | undefined;
  /** Who is writing when no session is named: an app id or "script". */
  source?: string;
  /** An explicit moment (restore): always keep the prior state. */
  force?: boolean;
  reason?: CaptureReason;
  /** The file as the writer read it, when the write only puts that in another
   *  form (reword.ts): no version of it is kept. */
  rewords?: { readonly modifiedAt: number };
  /** The file as the window last read or wrote it: new content is refused
   *  (`ECHANGED`) where another program has changed the file since. No window's
   *  (`isProgram`): where anybody has. */
  base?: { readonly modifiedAt: number; readonly isProgram?: boolean };
  /** The user's answer to that (answered-save.ts). */
  answer?: "mine" | "theirs" | "open";
  /** What was seen at the path. The write is refused (`EBUSY`) where something
   *  else is, or that was changed since (sight.ts). */
  over?: SeenPlace;
};

/** A path as it was seen. */
export interface SeenPlace {
  readonly record: { readonly id: string; readonly modifiedAt: number } | null;
  /** The folder it is in. */
  readonly parentId: string;
}
