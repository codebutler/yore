// The VFS mount table: every backend mounted into the one namespace, fixed
// (/Home, /System, …, pushed by files.ts at load) and removable (discs,
// host folders). Mounting takes a backend — a TypeScript object — so it is
// the system's to do (iso-mount, host-mount, the Linux guest FS), not a
// program's; programs see mounts through Files.listMounts / Files.unmount.

import { fileOperation } from "./files-binding.ts";
import type {
  HistoryUsage,
  SeenPlace,
  SessionInfo,
  SessionParticipant,
  VersionListRow,
  VersionRow,
  WriteCtx,
} from "./file-records.ts";

import type { Leftover } from "./leftovers.ts";
import type { ThumbnailAsk } from "./file-thumbnail.ts";
import type { PieceWriter, PieceWriterAsk } from "./piece-writer.ts";

export type Xattrs = Record<string, unknown>;

/** Reads up to `count` bytes from a file's start; null when it cannot. */
export type HeadReader = (count: number) => Promise<Uint8Array | null>;

// Structural surface of a mounted backend. Declared with method syntax
// (bivariant params) so the loosely-typed legacy backends still assign;
// everything beyond list/stat is optional — read-only backends omit the
// write half, and the dispatcher's typeof/EROFS gates guarantee presence
// before dispatch (the non-null assertions at those call sites are the
// type-level restatement of that invariant). Records come back as
// `object` (each backend keeps its own record type); reshape() is the
// single place they're widened to FileEntry.
export type BackendFs = {
  /** The Blobs of a record it returns name what it has stored: written again,
   *  they are not stored again. */
  readonly keepsParts?: boolean;
  name?: string;
  readOnly?: boolean;
  /** How many independent creates the backend overlaps usefully (folder
   *  copy issues up to this many at once); absent means one at a time. */
  concurrentCreates?: number;
  init?(): Promise<void>;
  dispose?(): void | Promise<void>;
  list(sub: string): Promise<Array<object | null>>;
  stat(sub: string): Promise<object | null | undefined>;
  /** Several stats at once (one storage transaction where the backend can):
   *  in order, null for a path with nothing there. */
  statMany?(subs: readonly string[]): Promise<Array<object | null>>;
  read?(sub: string): Promise<object>;
  readBlob?(sub: string): Promise<Blob>;
  /** Whether readBlob/openReadSource serve this path; absent, they serve
   *  every path. False: the VFS reads the record's own bytes, exactly as for
   *  a backend without readBlob. */
  readsBytes?(sub: string): boolean;
  /** Whether a file here is made once and whole, and cannot be changed later:
   *  a growing file is then sent when it is closed. */
  writesOnce?(sub: string): boolean;
  /** Writes a file there piece by piece, each one kept (or refused) as it is
   *  written: how a growing file and a large copy go to another computer. Null,
   *  or no such member: the file is sent whole (`write`). */
  openWriter?(sub: string, ask: PieceWriterAsk): Promise<PieceWriter | null>;
  /** Whether openReadSource serves this path although readBlob does not. */
  readsRanges?(sub: string): boolean;
  /** Range reader for mounted files whose readBlob would materialize all bytes. */
  openReadSource?(sub: string): Promise<{
    readonly size: number;
    /** `readBlob` of it does not read it either: its Blob does, when asked. */
    readonly blobReadsLater?: boolean;
    read(offset: number, length: number): Promise<Uint8Array>;
    close(): Promise<void>;
  }>;
  /** A named fork whose bytes the record does not carry (it says only
   *  `forkLengths`): asked only where readsBytes says the backend serves
   *  bytes. Null when there is no such fork. */
  readFork?(sub: string, name: string): Promise<Blob | null>;
  /** Its files are on another computer: reading one takes the network, so
   *  none is read before somebody asks for it. `stat` need not have a file's
   *  content; `read` and `readById` do. */
  readonly elsewhere?: true;
  /** How the first bytes of this file are read, where reading files whole
   *  just to tell their type costs too much (they are on another computer);
   *  null, or no such member, where they are read as any others. */
  headReader?(sub: string): HeadReader | null;
  /** A small picture of a file, made where the file is. A backend with this
   *  (even one that answers null) is asked for it and its files are never read
   *  to draw one here: they are on another computer. */
  thumbnail?(sub: string, ask: ThumbnailAsk): Promise<Blob | null>;
  write?(sub: string, record: object, ctx?: WriteCtx): Promise<object | null>;
  mkdir?(sub: string, opts?: object): Promise<object | null>;
  patch?(sub: string, partial: object, ctx?: WriteCtx): Promise<object | null>;
  remove?(sub: string): Promise<void>;
  /** Rejects with EEXIST where another item is at `dstSub`, unless
   *  `overwrite` says to replace it. `was`: see `UserFsBackend.move`. */
  move?(
    srcSub: string,
    dstSub: string,
    opts?: { readonly overwrite?: boolean; readonly was?: SeenPlace },
  ): Promise<object | null>;
  isWritablePath?(sub: string): boolean;
  xattrsFor?(sub: string): Xattrs | null;
  ownsId?(id: string): boolean;
  statById?(id: string): Promise<object | null>;
  readById?(id: string): Promise<object>;
  writeById?(id: string, record: object, ctx?: WriteCtx): Promise<object | null>;
  patchById?(id: string, partial: object, ctx?: WriteCtx): Promise<object | null>;
  removeById?(id: string): Promise<void>;
  /** As `move`: another item that has the name is replaced only on request. */
  renameById?(
    id: string,
    opts?: { name?: string; parentId?: string | null; overwrite?: boolean },
  ): Promise<object | null>;
  pathFor?(id: string): Promise<string | null>;
  listVersionsById?(id: string): Promise<VersionListRow[]>;
  readVersionById?(id: string, vid: number): Promise<VersionRow | null>;
  restoreVersionById?(id: string, vid: number, ctx?: WriteCtx): Promise<object | null>;
  deleteVersionById?(id: string, vid: number): Promise<void>;
  clearVersionsById?(id: string): Promise<void>;
  /** The ids of the files it had versions of. */
  clearAllVersions?(): Promise<readonly string[]>;
  historyUsage?(): Promise<HistoryUsage>;
  leftovers?(): Promise<readonly Leftover[] | null>;
  adoptLeftovers?(ids: readonly string[], sub: string): Promise<void>;
  deleteLeftovers?(ids: readonly string[]): Promise<void>;
  checkpointById?(id: string, label?: string | null): Promise<VersionListRow | null>;
  labelVersionById?(id: string, vid: number, label: string): Promise<VersionListRow>;
  beginSessionById?(
    id: string,
    opts: { app: string; participants?: SessionParticipant[] },
  ): Promise<SessionInfo>;
  endSession?(sid: string): Promise<SessionInfo | null>;
  getSession?(sid: string): Promise<SessionInfo | null>;
  addSessionParticipants?(sid: string, people: SessionParticipant[]): Promise<void>;
  listSessionsById?(id: string): Promise<SessionInfo[]>;
};

export type Mount = {
  path: string;
  fs: BackendFs;
  xattrs?: Record<string, Xattrs>;
  removable?: boolean;
};

/** Mount in the selected filesystem; the instance owns the table and notifications. */
export function mount(
  path: string,
  fs: BackendFs,
  options: { xattrs?: Record<string, Xattrs>; removable?: boolean } = {},
): void {
  fileOperation("mount")(path, fs, options);
}
