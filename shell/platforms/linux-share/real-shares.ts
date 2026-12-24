// The folders of this computer an SMB server gives to others: the real files,
// read and written where they are.
//
// A folder is looked at only, or changed too, as its owner says. Whatever a
// symbolic link leads to was not given: a link is neither shown nor followed.
//
// Whatever reaches for a disk is a call of the folder it is for (folder-calls.ts):
// a disk that does not answer keeps few of the process's threads, and the others
// go on.
import { constants, type Stats } from "node:fs";
import {
  lstat,
  lutimes,
  mkdir,
  readdir,
  rename,
  rmdir,
  statfs,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { dirname } from "node:path";
import type { WhileSaving } from "../../../sdk/platform/native/linux/still-saving.ts";
import type { RenameNew } from "../../../sdk/platform/native/real-file-move.ts";
import { areTwoEntries } from "../../../sdk/platform/native/two-entries.ts";
import { volumeKind } from "../../../sdk/platform/native/volume-kind.ts";
import {
  AT_ONCE,
  FolderCalls,
  type CallKind,
  type CallTurn,
} from "../../../sdk/system/neighbors/internal/folder-calls.ts";
import type { FolderTimes } from "../../../sdk/system/neighbors/internal/folder-queues.ts";
import {
  matchSmbPattern,
  parseSmbRelativePath,
  sameSmbName,
} from "../../../sdk/system/smb/internal/names.ts";
import { STYPE, type RpcShareInfo } from "../../../sdk/system/smb/internal/rpc.ts";
import {
  ACCESS_MASK,
  CREATE_ACTION,
  CREATE_DISP,
  CREATE_OPT,
  SmbStatusError,
  type OpenHandleResult,
  type SmbFileStat,
} from "../../../sdk/system/smb/internal/shares.ts";
import type { SmbLock, SmbServerBackend } from "../../../sdk/system/smb/internal/smb2.ts";
import { FILE_ATTR, NTSTATUS } from "../../../sdk/system/smb/internal/types.ts";
import { ownName, toldName } from "./names.ts";
import { keyOf, nameOf, openWithin, within } from "./within.ts";

export interface RealShare {
  readonly name: string;
  /** The folder's own path: no part of it is a link. */
  readonly path: string;
  /** Others may change what is in it. */
  readonly change: boolean;
}

export interface RealSharesOptions {
  readonly serverName: string;
  readonly workgroup: string;
  readonly serverGuid: Uint8Array;
  readonly comment: string;
  /** Asked for each file: what is not shared any more is closed at once. */
  shares(): readonly RealShare[];
  /** Whether names that begin with a dot are shown, marked as hidden. */
  readonly hidden: boolean;
  /** Renames only where nothing has the name; null where the system cannot. */
  readonly renameNew: RenameNew | null;
  /** Runs what changes a file, so that others hear of it. */
  readonly whileSaving?: WhileSaving;
  /** How long a disk may not answer; tests say less. */
  readonly times?: Partial<FolderTimes>;
}

const MOST_OPEN = 4096;
/** How many entries of a folder are looked at for one answer. */
const ENTRIES = 256;
const MAXIMUM_ALLOWED = 0x02000000;
const { FILE_READ_DATA, FILE_WRITE_DATA, FILE_APPEND_DATA, GENERIC_ALL } = ACCESS_MASK;
/** Running a program is reading it. */
const READS = FILE_READ_DATA | ACCESS_MASK.GENERIC_READ | GENERIC_ALL | 0x20000020;
const WRITES = FILE_WRITE_DATA | FILE_APPEND_DATA | ACCESS_MASK.GENERIC_WRITE | GENERIC_ALL;
const DELETES = ACCESS_MASK.DELETE | GENERIC_ALL;
/** What one who has a file open lets others do: the bits of ShareAccess, which
 *  are used for what one does oneself too. */
const [READ, WRITE, DELETE] = [1, 2, 4];
const EVERYTHING = READ | WRITE | DELETE;
const { O_RDONLY, O_RDWR, O_CREAT, O_EXCL, O_DIRECTORY } = constants;

const LOOKS: CallKind = {};
const CHANGES: CallKind = { changes: true };
/** It puts what was written on the disk. */
const STORES: CallKind = { changes: true, isLong: true };

interface Open {
  readonly session: string;
  readonly share: RealShare;
  path: string;
  readonly isFolder: boolean;
  /** Which file it is, whatever its name. */
  readonly key: string;
  readonly does: number;
  readonly lets: number;
  readonly file: FileHandle | null;
  removed: boolean;
  /** The names of a listing that is under way. */
  left: string[] | null;
  locks: readonly SmbLock[];
}

const refuse = (status: number, why: string) => new SmbStatusError(status, why);
const code = (error: unknown) => (error as { code?: unknown } | null)?.code;

const STATUS: Readonly<Record<string, number>> = {
  ENOENT: NTSTATUS.OBJECT_NAME_NOT_FOUND,
  ENOTDIR: NTSTATUS.OBJECT_PATH_NOT_FOUND,
  EEXIST: NTSTATUS.OBJECT_NAME_COLLISION,
  EISDIR: NTSTATUS.FILE_IS_A_DIRECTORY,
  ENOTEMPTY: NTSTATUS.DIRECTORY_NOT_EMPTY,
  EROFS: NTSTATUS.MEDIA_WRITE_PROTECTED,
  ENOSPC: NTSTATUS.DISK_FULL,
  EDQUOT: NTSTATUS.DISK_FULL,
  EFBIG: NTSTATUS.DISK_FULL,
  ENAMETOOLONG: NTSTATUS.OBJECT_NAME_INVALID,
  EINVAL: NTSTATUS.INVALID_PARAMETER,
  EMFILE: NTSTATUS.TOO_MANY_OPENED_FILES,
  ENFILE: NTSTATUS.TOO_MANY_OPENED_FILES,
  // (As the machines' server says it.)
  ETIMEDOUT: NTSTATUS.CANCELLED,
};

/** Runs `work`; what the system refuses is told as Windows says it. */
async function told<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SmbStatusError) throw error;
    const status = STATUS[String(code(error))] ?? NTSTATUS.ACCESS_DENIED;
    throw refuse(status, error instanceof Error ? error.message : String(error));
  }
}

const overlap = (a: SmbLock, from: number, length: number) =>
  a.from < from + length && from < a.from + a.length;
/** A name as others are told it; "." and ".." are no names. */
const say = (name: string) => (name === "." || name === ".." ? name : toldName(name));

export function realShares(options: RealSharesOptions): SmbServerBackend {
  const opens = new Map<number, Open>();
  let last = 0;
  const calls = new FolderCalls({
    times: options.times,
    onStuck: (folder, isStuck) => {
      console.warn(`[yore-share] ${folder} ${isStuck ? "does not answer" : "answers again"}`);
    },
  });

  /** (Taking a file away saves nothing.) */
  const saving = <T>(open: Open, kind: CallKind, work: () => Promise<T>): Promise<T> =>
    options.whileSaving && kind.changes && !open.removed && !open.isFolder
      ? options.whileSaving(open.path, work)
      : work();

  const shareOf = (name: string) =>
    options.shares().find((share) => sameSmbName(share.name, name)) ?? null;
  const isShown = (name: string) => options.hidden || !name.startsWith(".");

  function opened(id: number): Open {
    const open = opens.get(id);
    if (!open) throw refuse(NTSTATUS.INVALID_HANDLE, "not open");
    if (!options.shares().some(({ path }) => path === open.share.path))
      throw refuse(NTSTATUS.NETWORK_NAME_DELETED, "not shared any more");
    return open;
  }
  const mayChange = (share: RealShare) =>
    options.shares().some(({ path, change }) => change && path === share.path);
  function changing(id: number): Open {
    const open = opened(id);
    if (!mayChange(open.share))
      throw refuse(NTSTATUS.MEDIA_WRITE_PROTECTED, "shared to look at only");
    return open;
  }

  /** Does a call on what is open. It is asked for again when its turn comes: it
   *  may be closed by then, or not shared any more. */
  const onOpen = <T>(
    id: number,
    kind: CallKind,
    work: (open: Open, turn: CallTurn) => Promise<T>,
  ): Promise<T> =>
    told(async () => {
      const open = opened(id);
      return saving(open, kind, () =>
        calls.run(open.share.path, kind, async (turn) => work(opened(id), turn)),
      );
    });
  /** Does a call on the shared folder `name`. */
  const onShare = <T>(
    name: string,
    kind: CallKind,
    work: (share: RealShare, turn: CallTurn) => Promise<T>,
  ): Promise<T> =>
    told(async () => {
      const given = () => {
        const share = shareOf(name);
        if (!share) throw refuse(NTSTATUS.BAD_NETWORK_NAME, "no such folder is shared");
        return share;
      };
      const { path } = given();
      return calls.run(path, kind, async (turn) => {
        const share = given();
        if (share.path !== path) throw refuse(NTSTATUS.BAD_NETWORK_NAME, "it is another by now");
        return work(share, turn);
      });
    });

  /** Where a path said by somebody else leads; `info` is null when nothing is
   *  there, but the folder it would be in. */
  async function find(
    share: RealShare,
    said: string,
  ): Promise<{ path: string; info: Stats | null; isRoot: boolean }> {
    const parsed = parseSmbRelativePath(said);
    if (!parsed.ok) throw refuse(parsed.status, parsed.reason);
    // Windows keeps notes about a file beside it in streams, and goes without.
    if (parsed.stream !== null)
      throw refuse(NTSTATUS.OBJECT_NAME_NOT_FOUND, "files have no streams here");
    let path = share.path;
    let info: Stats | null = await at(share, path, infoOf);
    if (!info.isDirectory()) throw refuse(NTSTATUS.OBJECT_PATH_NOT_FOUND, "the folder is gone");
    for (const part of parsed.segments) {
      if (!info) throw refuse(NTSTATUS.OBJECT_PATH_NOT_FOUND, "no such folder");
      if (!info.isDirectory()) throw refuse(NTSTATUS.NOT_A_DIRECTORY, "not a folder");
      const name = ownName(part);
      if (!isShown(name) || name.includes("/") || name.includes("\0"))
        throw refuse(NTSTATUS.ACCESS_DENIED, "a name that is not shared");
      const there = await entry(path, name);
      path = there.path;
      info = there.info;
      if (info && !info.isDirectory() && !info.isFile())
        throw refuse(NTSTATUS.ACCESS_DENIED, "a link, or no file");
    }
    return { path, info, isRoot: !parsed.segments.length };
  }

  /** `name` in a folder, in whatever case it is written there. */
  async function entry(
    folder: string,
    name: string,
  ): Promise<{ path: string; info: Stats | null }> {
    const path = `${folder}/${name}`;
    try {
      return { path, info: await lstat(path) };
    } catch (error) {
      if (code(error) !== "ENOENT") throw error;
    }
    const written = (await readdir(folder)).find((each) => sameSmbName(each, name));
    if (written === undefined) return { path, info: null };
    return { path: `${folder}/${written}`, info: await lstat(`${folder}/${written}`) };
  }

  const leadsOut = () => refuse(NTSTATUS.ACCESS_DENIED, "it leads out of the folder");
  const at = <T>(share: RealShare, path: string, work: (path: string) => Promise<T>): Promise<T> =>
    within(share.path, path, leadsOut, work);
  const reach = (
    share: RealShare,
    path: string,
    flags: number,
    before?: () => void,
  ): Promise<FileHandle> => openWithin(share.path, path, flags, leadsOut, before);
  const infoOf = (path: string): Promise<Stats> => lstat(path);

  /** What is in an open folder, if it is still the one that was opened. */
  async function inside<T>(open: Open, work: (path: string, own: Stats) => Promise<T>): Promise<T> {
    const held = await reach(open.share, open.path, O_RDONLY | O_DIRECTORY);
    try {
      const own = await held.stat();
      if (keyOf(own) !== open.key) throw refuse(NTSTATUS.FILE_CLOSED, "the folder was replaced");
      return await work(`/proc/self/fd/${String(held.fd)}`, own);
    } finally {
      await held.close();
    }
  }

  function register(key: string, open: Omit<Open, "key" | "removed" | "left" | "locks">): number {
    if (opens.size >= MOST_OPEN)
      throw refuse(NTSTATUS.TOO_MANY_OPENED_FILES, "too many open files");
    for (const other of opens.values()) {
      if (other.key !== key || other.isFolder) continue;
      if (other.removed) throw refuse(NTSTATUS.DELETE_PENDING, "it is being deleted");
      if (open.does & ~other.lets || other.does & ~open.lets)
        throw refuse(NTSTATUS.SHARING_VIOLATION, "somebody else has it open");
    }
    opens.set(++last, { ...open, key, removed: false, left: null, locks: [] });
    return last;
  }

  function describe(share: RealShare, name: string, info: Stats): SmbFileStat {
    const isDir = info.isDirectory();
    const fixed = !isDir && (!share.change || !(info.mode & 0o200));
    return {
      name: say(name),
      isDir,
      size: isDir ? 0 : info.size,
      allocationSize: isDir ? 0 : info.blocks * 512,
      attributes:
        (isDir ? FILE_ATTR.DIRECTORY : FILE_ATTR.ARCHIVE) |
        (fixed ? FILE_ATTR.READONLY : 0) |
        (name.startsWith(".") && name !== "." && name !== ".." ? FILE_ATTR.HIDDEN : 0),
      createdMs: info.birthtimeMs || info.ctimeMs,
      modifiedMs: info.mtimeMs,
      indexNumber: BigInt(info.ino),
    };
  }
  const statOf = async (open: Open) =>
    describe(
      open.share,
      nameOf(open.path),
      open.file ? await open.file.stat() : await at(open.share, open.path, infoOf),
    );

  /** Lets go of what is not among the open ones any more, however late the disk
   *  answers. (A disk may store what was written only now.) */
  const close = (open: Open): Promise<SmbFileStat | null> => {
    const changes = open.removed || (open.does & WRITE) !== 0;
    const kind = { changes, stays: true, isLong: changes };
    return saving(open, kind, () => calls.run(open.share.path, kind, () => closeNow(open)));
  };
  async function closeNow(open: Open): Promise<SmbFileStat | null> {
    try {
      if (!open.removed) return await statOf(open).catch(() => null);
      if (!mayChange(open.share))
        throw refuse(NTSTATUS.MEDIA_WRITE_PROTECTED, "shared to look at only by now");
      await at(open.share, open.path, async (path) => {
        // The name may be another file's by now, which nobody asked to delete.
        const there = await lstat(path).catch(() => null);
        if (!there || keyOf(there) !== open.key) return;
        await (open.isFolder ? rmdir(path) : unlink(path));
      });
      return null;
    } finally {
      await open.file?.close();
    }
  }

  /** Whether what `open` reads or writes there is locked by somebody else. */
  function free(open: Open, from: number, length: number, writes: boolean): void {
    for (const other of opens.values())
      if (
        other !== open &&
        other.key === open.key &&
        other.locks.some(
          (lock) => (writes || lock.kind === "exclusive") && overlap(lock, from, length),
        )
      )
        throw refuse(NTSTATUS.FILE_LOCK_CONFLICT, "somebody else locked it");
  }

  return {
    get serverName() {
      return options.serverName;
    },
    workgroup: options.workgroup,
    serverGuid: options.serverGuid,
    get comment() {
      return options.comment;
    },

    listShares: (): Promise<readonly RpcShareInfo[]> =>
      Promise.resolve([
        ...options.shares().map(({ name }) => ({ name, type: STYPE.DISKTREE, remark: "" })),
        { name: "IPC$", type: STYPE.IPC_SPECIAL, remark: "" },
      ]),
    findShare(_server, name) {
      const share = shareOf(name);
      return Promise.resolve(share && { name: share.name, readOnly: !share.change, remark: "" });
    },

    open: ({
      ownerSession: session,
      shareName,
      relativePath,
      desiredAccess: wanted,
      createDisposition: how,
      createOptions,
      shareAccess: lets = EVERYTHING,
    }) =>
      onShare(
        shareName,
        how === CREATE_DISP.OPEN ? LOOKS : CHANGES,
        async (share, turn): Promise<OpenHandleResult> => {
          const { path, info, isRoot } = await find(share, relativePath);
          const asFolder = (createOptions & CREATE_OPT.DIRECTORY_FILE) !== 0;
          const asFile = (createOptions & CREATE_OPT.NON_DIRECTORY_FILE) !== 0;
          const removes = (createOptions & CREATE_OPT.DELETE_ON_CLOSE) !== 0;
          const empties =
            how === CREATE_DISP.OVERWRITE ||
            how === CREATE_DISP.OVERWRITE_IF ||
            how === CREATE_DISP.SUPERSEDE;
          const most = (wanted & MAXIMUM_ALLOWED) !== 0;
          let does =
            (wanted & READS || most ? READ : 0) |
            (wanted & WRITES || empties || (most && share.change) ? WRITE : 0) |
            (wanted & DELETES || removes || (most && share.change) ? DELETE : 0);
          const isNew = !info;
          if (isNew && (how === CREATE_DISP.OPEN || how === CREATE_DISP.OVERWRITE))
            throw refuse(NTSTATUS.OBJECT_NAME_NOT_FOUND, "nothing is there");
          if ((isNew || does & (WRITE | DELETE)) && !share.change)
            throw refuse(NTSTATUS.ACCESS_DENIED, "shared to look at only");
          if (!isNew && how === CREATE_DISP.CREATE)
            throw refuse(NTSTATUS.OBJECT_NAME_COLLISION, "it is there already");
          if (isRoot && removes) throw refuse(NTSTATUS.ACCESS_DENIED, "the shared folder itself");

          const isFolder = info ? info.isDirectory() : asFolder;
          if (isFolder && asFile) throw refuse(NTSTATUS.FILE_IS_A_DIRECTORY, "it is a folder");
          if (!isFolder && asFolder) throw refuse(NTSTATUS.NOT_A_DIRECTORY, "it is no folder");
          turn.next();
          if (isFolder) {
            if (isNew)
              await at(share, path, (by) => {
                turn.next();
                return mkdir(by);
              });
            else if (empties) throw refuse(NTSTATUS.OBJECT_NAME_COLLISION, "it is a folder");
            const now = info ?? (await at(share, path, infoOf));
            turn.next();
            const handleId = register(keyOf(now), {
              session,
              share,
              path,
              isFolder,
              does,
              lets,
              file: null,
            });
            if (removes) (opens.get(handleId) as Open).removed = true;
            return {
              handleId,
              createAction: isNew ? CREATE_ACTION.CREATED : CREATE_ACTION.OPENED,
              stat: describe(share, nameOf(path), now),
            };
          }

          let file: FileHandle | null = null;
          if (isNew)
            file = await reach(share, path, O_RDWR | O_CREAT | O_EXCL, () => {
              turn.next();
            });
          else if (does & WRITE)
            file = await reach(share, path, O_RDWR).catch((error: unknown) => {
              if (!most || wanted & WRITES || empties || code(error) !== "EACCES") throw error;
              does &= ~WRITE;
              return reach(share, path, O_RDONLY);
            });
          else if (does & READ) file = await reach(share, path, O_RDONLY);
          try {
            const found = file ? await file.stat() : (info as Stats);
            turn.next();
            if (info && keyOf(found) !== keyOf(info))
              throw refuse(NTSTATUS.SHARING_VIOLATION, "it was replaced meanwhile");
            const handleId = register(keyOf(found), {
              session,
              share,
              path,
              isFolder,
              does,
              lets,
              file,
            });
            const open = opens.get(handleId) as Open;
            if (removes) open.removed = true;
            if (!isNew && empties) await file?.truncate(0);
            const stat = await statOf(open);
            // Nobody would close it.
            turn.next();
            return {
              handleId,
              createAction: isNew
                ? CREATE_ACTION.CREATED
                : !empties
                  ? CREATE_ACTION.OPENED
                  : how === CREATE_DISP.SUPERSEDE
                    ? CREATE_ACTION.SUPERSEDED
                    : CREATE_ACTION.OVERWRITTEN,
              stat,
            };
          } catch (error) {
            const failed = Array.from(opens).find(([, open]) => file && open.file === file);
            if (failed) opens.delete(failed[0]);
            await file?.close();
            throw error;
          }
        },
      ),

    read: (id, offset, length) =>
      onOpen(id, LOOKS, async (open) => {
        if (open.isFolder) throw refuse(NTSTATUS.FILE_IS_A_DIRECTORY, "it is a folder");
        if (!open.file || !(open.does & READ))
          throw refuse(NTSTATUS.ACCESS_DENIED, "not opened to read");
        if (!Number.isSafeInteger(offset + length))
          throw refuse(NTSTATUS.INVALID_PARAMETER, "no such place");
        free(open, offset, length, false);
        const bytes = new Uint8Array(length);
        const { bytesRead } = await open.file.read(bytes, 0, length, offset);
        return bytes.subarray(0, bytesRead);
      }),
    write: (id, offset, bytes) =>
      onOpen(id, CHANGES, async (_, turn) => {
        const open = changing(id);
        if (!open.file || !(open.does & WRITE))
          throw refuse(NTSTATUS.ACCESS_DENIED, "not opened to write");
        if (!Number.isSafeInteger(offset + bytes.length))
          throw refuse(NTSTATUS.INVALID_PARAMETER, "no such place");
        free(open, offset, bytes.length, true);
        for (let at = 0; at < bytes.length; ) {
          turn.next();
          const { bytesWritten } = await open.file.write(bytes, at, bytes.length - at, offset + at);
          at += bytesWritten;
        }
        return bytes.length;
      }),
    setEndOfFile: (id, size) =>
      onOpen(id, CHANGES, async () => {
        const open = changing(id);
        if (!open.file || !(open.does & WRITE))
          throw refuse(NTSTATUS.ACCESS_DENIED, "not opened to write");
        await open.file.truncate(size);
      }),
    setMtime: (id, time) =>
      onOpen(id, CHANGES, async (_, turn) => {
        const open = changing(id);
        const when = time / 1000;
        if (open.file) await open.file.utimes(when, when);
        else
          await at(open.share, open.path, (path) => {
            turn.next();
            return lutimes(path, when, when);
          });
      }),
    flush: (id) =>
      onOpen(id, STORES, async (open) => {
        if (open.does & WRITE) await open.file?.sync();
      }),

    lock: (id, parts) =>
      told(() => {
        const open = opened(id);
        let mine = [...open.locks];
        for (const part of parts) {
          if (part.kind === "unlock") {
            const at = mine.findIndex(
              ({ from, length }) => from === part.from && length === part.length,
            );
            if (at < 0) throw refuse(NTSTATUS.RANGE_NOT_LOCKED, "it is not locked");
            mine = mine.filter((_, i) => i !== at);
            continue;
          }
          const others = Array.from(opens.values())
            .filter((other) => other !== open && other.key === open.key)
            .flatMap(({ locks }) => locks);
          for (const lock of [...mine, ...others])
            if (
              (part.kind === "exclusive" || lock.kind === "exclusive") &&
              overlap(lock, part.from, part.length)
            )
              throw refuse(NTSTATUS.LOCK_NOT_GRANTED, "it is locked");
          mine.push(part);
        }
        open.locks = mine;
        return Promise.resolve();
      }),

    setDeleteOnClose: (id, removed) =>
      onOpen(id, CHANGES, async (_, turn) => {
        const open = changing(id);
        if (!(open.does & DELETE)) throw refuse(NTSTATUS.ACCESS_DENIED, "not opened to delete");
        if (open.path === open.share.path)
          throw refuse(NTSTATUS.ACCESS_DENIED, "the shared folder itself");
        if (removed && open.isFolder && (await inside(open, (path) => readdir(path))).length)
          throw refuse(NTSTATUS.DIRECTORY_NOT_EMPTY, "something is in it");
        turn.next();
        open.removed = removed;
      }),
    rename: (id, to, replaces) =>
      onOpen(id, CHANGES, async (_, turn) => {
        const open = changing(id);
        if (!(open.does & DELETE)) throw refuse(NTSTATUS.ACCESS_DENIED, "not opened to rename");
        const from = open.path;
        const target = await find(open.share, to);
        if (from === open.share.path || target.isRoot)
          throw refuse(NTSTATUS.ACCESS_DENIED, "the shared folder itself");
        const isItself = target.info && keyOf(target.info) === open.key;
        // Its own name in another case is no other file.
        const path = isItself
          ? `${target.path.slice(0, target.path.lastIndexOf("/"))}/${ownName(nameOf(to.replaceAll("\\", "/")))}`
          : target.path;
        if (path === from) return;
        if (target.info && !isItself) {
          if (!replaces) throw refuse(NTSTATUS.OBJECT_NAME_COLLISION, "the name is taken");
          if (target.info.isDirectory())
            throw refuse(NTSTATUS.ACCESS_DENIED, "a folder is not replaced");
          const key = keyOf(target.info);
          for (const other of opens.values())
            if (other.key === key && (other.removed || !(other.lets & DELETE)))
              throw refuse(NTSTATUS.ACCESS_DENIED, "somebody has the other one open");
          // A folder of another server may give one file a number for each
          // spelling of its name, and would delete it for the other.
          if (
            (await volumeKind(dirname(path))) !== "disk" &&
            !(await areTwoEntries(from, path, readdir))
          )
            throw refuse(NTSTATUS.OBJECT_NAME_COLLISION, "it may be the same file");
        }
        await at(open.share, from, async (old) => {
          if (keyOf(await lstat(old)) !== open.key)
            throw refuse(NTSTATUS.SHARING_VIOLATION, "it was replaced meanwhile");
          await at(open.share, path, async (by) => {
            turn.next();
            if (target.info && !isItself) {
              await rename(old, by);
              return;
            }
            const problem = options.renameNew?.(old, by);
            if (problem === "EEXIST")
              throw refuse(NTSTATUS.OBJECT_NAME_COLLISION, "the name is taken");
            // Not every disk can do it in one step; nothing had the name just now.
            if (problem !== null) await rename(old, by);
          });
        });
        for (const other of opens.values()) {
          if (other.path === from) other.path = path;
          else if (other.path.startsWith(`${from}/`))
            other.path = path + other.path.slice(from.length);
        }
      }),

    statHandle: (id) => onOpen(id, LOOKS, statOf),
    queryDirectory: (id, pattern, { restart = false, single = false, maxEntries } = {}) =>
      onOpen(id, LOOKS, async (open, turn) => {
        if (!open.isFolder) throw refuse(NTSTATUS.NOT_A_DIRECTORY, "it is no folder");
        let left = restart ? null : open.left;
        if (!left) {
          const names = (await inside(open, (path) => readdir(path))).filter(isShown);
          left = [".", "..", ...names].filter((name) => matchSmbPattern(say(name), pattern));
        }
        const atOnce = 1 + turn.more(AT_ONCE - 1);
        const entries: SmbFileStat[] = [];
        const most = single ? 1 : Math.min(maxEntries ?? ENTRIES, ENTRIES);
        while (left.length && !entries.length) {
          const names = left.slice(0, most);
          left = left.slice(most);
          const infos = await inside(open, async (path, own) => {
            const found: (Stats | null)[] = [];
            while (found.length < names.length) {
              turn.next();
              found.push(
                ...(await Promise.all(
                  names
                    .slice(found.length, found.length + atOnce)
                    .map(async (name) =>
                      name === "." || name === ".."
                        ? own
                        : await lstat(`${path}/${name}`).catch(() => null),
                    ),
                )),
              );
            }
            return found;
          });
          infos.forEach((info, i) => {
            // (The folder above the shared one is nobody's business.)
            if (info && (info.isDirectory() || info.isFile()))
              entries.push(describe(open.share, names[i] ?? "", info));
          });
        }
        // (What nobody was told is told the next time.)
        turn.next();
        open.left = left;
        return entries;
      }),
    fsSpace: (_server, name) =>
      onShare(name, LOOKS, async (share) => {
        const { bsize, blocks, bavail } = await statfs(share.path);
        return { totalBytes: blocks * bsize, freeBytes: bavail * bsize };
      }),

    closeHandle: (id) =>
      told(async () => {
        const open = opens.get(id);
        if (!open) throw refuse(NTSTATUS.INVALID_HANDLE, "not open");
        opens.delete(id);
        return close(open);
      }),
    async closeSession(session) {
      // All at once: one on a disk that does not answer keeps no other open.
      const its = Array.from(opens).filter(([, open]) => open.session === session);
      for (const [id] of its) opens.delete(id);
      await Promise.all(its.map(([, open]) => close(open).catch(() => null)));
    },
  };
}
