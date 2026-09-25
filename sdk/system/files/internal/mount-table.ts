// The VFS mount table: every backend mounted into the one namespace, fixed
// (/Home, /System, …, pushed by files.ts at load) and removable (discs,
// host folders). Mounting takes a backend — a TypeScript object — so it is
// the system's to do (iso-mount, host-mount, the Linux guest FS), not a
// program's; programs see mounts through Files.listMounts / Files.unmount.

import { YoreError } from "../../../std/errors.ts";
import { notifyChange } from "./changes.ts";
import type {
  SessionInfo,
  SessionParticipant,
  VersionListRow,
  VersionRow,
  WriteCtx,
} from "./user-fs.ts";

export type Xattrs = Record<string, unknown>;

// Structural surface of a mounted backend. Declared with method syntax
// (bivariant params) so the loosely-typed legacy backends still assign;
// everything beyond list/stat is optional — read-only backends omit the
// write half, and the dispatcher's typeof/EROFS gates guarantee presence
// before dispatch (the non-null assertions at those call sites are the
// type-level restatement of that invariant). Records come back as
// `object` (each backend keeps its own record type); reshape() is the
// single place they're widened to FileEntry.
export type BackendFs = {
  name?: string;
  readOnly?: boolean;
  init?(): Promise<void>;
  list(sub: string): Promise<Array<object | null>>;
  stat(sub: string): Promise<object | null | undefined>;
  read?(sub: string): Promise<object>;
  readBlob?(sub: string): Promise<Blob>;
  write?(sub: string, record: object, ctx?: WriteCtx): Promise<object | null>;
  mkdir?(sub: string, opts?: object): Promise<object | null>;
  patch?(sub: string, partial: object, ctx?: WriteCtx): Promise<object | null>;
  remove?(sub: string): Promise<void>;
  move?(srcSub: string, dstSub: string): Promise<object | null>;
  isWritablePath?(sub: string): boolean;
  xattrsFor?(sub: string): Xattrs | null;
  ownsId?(id: string): boolean;
  statById?(id: string): Promise<object | null>;
  readById?(id: string): Promise<object>;
  writeById?(id: string, record: object, ctx?: WriteCtx): Promise<object | null>;
  patchById?(id: string, partial: object, ctx?: WriteCtx): Promise<object | null>;
  removeById?(id: string): Promise<void>;
  renameById?(
    id: string,
    opts?: { name?: string; parentId?: string | null },
  ): Promise<object | null>;
  pathFor?(id: string): Promise<string | null>;
  listVersionsById?(id: string): Promise<VersionListRow[]>;
  readVersionById?(id: string, vid: number): Promise<VersionRow | null>;
  restoreVersionById?(id: string, vid: number, ctx?: WriteCtx): Promise<object | null>;
  deleteVersionById?(id: string, vid: number): Promise<void>;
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

/** Every mount, outer to inner (the first that owns a path wins). */
export const MOUNTS: Mount[] = [];

function normalize(path: string) {
  if (!path || path === "/") return "/";
  return path.replace(/\/+$/, "") || "/";
}

/** Mounts backend `fs` at `path` (a disc, a host folder). Aborts with
 *  EEXIST when a mount already owns the path or sits under it. */
export function mount(
  path: string,
  fs: BackendFs,
  { xattrs, removable = true }: { xattrs?: Record<string, Xattrs>; removable?: boolean } = {},
): void {
  path = normalize(path);
  const prefix = path === "/" ? "/" : path + "/";
  const busy = MOUNTS.some(
    (m) =>
      path === m.path ||
      path.startsWith(m.path + "/") ||
      (m.path !== path && m.path.startsWith(prefix)),
  );
  if (busy) throw new YoreError(`Mount point busy: ${path}`, "EEXIST");
  MOUNTS.push({ path, fs, xattrs, removable });
  notifyChange(path, { kind: "mount" });
}
