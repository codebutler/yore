// Direct worker-to-worker 9P2000.L MessagePort transport and unkernel `Fs`
// adapter (#2562 Phase 2).
//
// Runs inside the Linux engine worker and exchanges transferable 9P2000.L
// frames directly with `ninep-root-worker.ts` over a dedicated `MessagePort`
// with zero main-thread hops. Supports separate mounts with independent cache
// coherence (`cache=none` → `FsAttr.version = 0` for `/` & `/home`;
// `cache=loose` → stable non-zero `version` + `readOnly` for `/nix/store`).

import type {
  Fs,
  FsAttr,
  FsDirEntry,
  FsFile,
  FsFileType,
  FsOpenFlags,
  FsSetAttr,
  FsStatFs,
} from "../../../../vendor/unkernel/dist/web.mjs";
import {
  P9,
  P9_AT_REMOVEDIR,
  P9_DOTL_O,
  P9_DOTL_VERSION,
  P9_DT,
  P9_ERRNO,
  P9_GETATTR,
  P9_NOFID,
  P9_SETATTR,
  decodeP9,
  encodeP9,
  unpackP9Dirents,
  type P9Reply,
  type Rgetattr,
  type Rlcreate,
  type Rlopen,
  type Rread,
  type Rreaddir,
  type Rreadlink,
  type Rstatfs,
  type Rversion,
  type Rwalk,
  type Rwrite,
} from "../../ninep-protocol.ts";
import type {
  NinePPortCacheMode,
  NinePRootPortReply,
  NinePRootPortRequest,
} from "../../ninep-port-protocol.ts";

const DEFAULT_MSIZE = 512 * 1024;
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

const ERRNO_TO_CODE: Readonly<Record<number, string>> = {
  [P9_ERRNO.EPERM]: "EPERM",
  [P9_ERRNO.ENOENT]: "ENOENT",
  [P9_ERRNO.EIO]: "EIO",
  [P9_ERRNO.EBADF]: "EBADF",
  [P9_ERRNO.EAGAIN]: "EAGAIN",
  [P9_ERRNO.ENOMEM]: "ENOMEM",
  [P9_ERRNO.EACCES]: "EACCES",
  [P9_ERRNO.EBUSY]: "EBUSY",
  [P9_ERRNO.EEXIST]: "EEXIST",
  [P9_ERRNO.EXDEV]: "EXDEV",
  [P9_ERRNO.ENODEV]: "ENODEV",
  [P9_ERRNO.ENOTDIR]: "ENOTDIR",
  [P9_ERRNO.EISDIR]: "EISDIR",
  [P9_ERRNO.EINVAL]: "EINVAL",
  [P9_ERRNO.EFBIG]: "EFBIG",
  [P9_ERRNO.ENOSPC]: "ENOSPC",
  [P9_ERRNO.EROFS]: "EROFS",
  [P9_ERRNO.EMLINK]: "EMLINK",
  [P9_ERRNO.ERANGE]: "ERANGE",
  [P9_ERRNO.ENAMETOOLONG]: "ENAMETOOLONG",
  [P9_ERRNO.ENOSYS]: "ENOSYS",
  [P9_ERRNO.ENOTEMPTY]: "ENOTEMPTY",
  [P9_ERRNO.ELOOP]: "ELOOP",
  [P9_ERRNO.ENODATA]: "ENODATA",
  [P9_ERRNO.EOPNOTSUPP]: "EOPNOTSUPP",
};

function posixError(code: string, detail?: string): Error & { code: string } {
  return Object.assign(new Error(detail ? `${code}: ${detail}` : code), { code });
}

function errnoError(ecode: number): Error & { code: string } {
  const code = ERRNO_TO_CODE[ecode] ?? "EIO";
  return posixError(code, `9p errno ${String(ecode)}`);
}

export interface NinePPortInfo {
  readonly cid: number;
  readonly msize: number;
  readonly mountTag: string;
  readonly aname: string;
  readonly cacheMode: NinePPortCacheMode;
  readonly readOnly: boolean;
}

export interface NinePPortTransport {
  exchange(frame: Uint8Array): Promise<Uint8Array<ArrayBuffer>>;
  info(): Promise<NinePPortInfo>;
  invalidate(path?: string): Promise<void>;
  close(): Promise<void>;
}

type PortRequestBody = NinePRootPortRequest extends infer R
  ? R extends NinePRootPortRequest
    ? Omit<R, "id">
    : never
  : never;

export function createNinePPortTransport(port: MessagePort): NinePPortTransport {
  let nextId = 1;
  let closed = false;
  const pending = new Map<
    number,
    { resolve: (reply: NinePRootPortReply) => void; reject: (err: Error) => void }
  >();

  function failAll(err: Error): void {
    for (const waiter of pending.values()) waiter.reject(err);
    pending.clear();
  }

  port.onmessage = (event: MessageEvent<NinePRootPortReply>) => {
    const reply = event.data;
    const waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id);
    waiter.resolve(reply);
  };
  port.onmessageerror = () => {
    closed = true;
    failAll(posixError("EIO", "9P port messageerror"));
    try {
      port.close();
    } catch {
      /* ignore */
    }
  };
  port.start();

  function call(req: PortRequestBody, transfer?: Transferable[]): Promise<NinePRootPortReply> {
    if (closed) return Promise.reject(posixError("EIO", "9P port is closed"));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      const msg = { ...req, id } as NinePRootPortRequest;
      try {
        if (transfer && transfer.length > 0) port.postMessage(msg, transfer);
        else port.postMessage(msg);
      } catch (error) {
        pending.delete(id);
        reject(error instanceof Error ? error : posixError("EIO", String(error)));
      }
    });
  }

  return {
    async exchange(frame) {
      const copy = new Uint8Array(frame.byteLength);
      copy.set(frame);
      const reply = await call({ op: "frame", data: copy.buffer }, [copy.buffer]);
      if (!reply.ok) throw posixError("EIO", reply.error);
      if (reply.op !== "frame") throw posixError("EIO", `Unexpected 9P port reply: ${reply.op}`);
      return new Uint8Array(reply.data);
    },

    async info() {
      const reply = await call({ op: "info" });
      if (!reply.ok) throw posixError("EIO", reply.error);
      if (reply.op !== "info") throw posixError("EIO", `Unexpected 9P port reply: ${reply.op}`);
      return {
        cid: reply.cid,
        msize: reply.msize,
        mountTag: reply.mountTag,
        aname: reply.aname,
        cacheMode: reply.cacheMode,
        readOnly: reply.readOnly,
      };
    },

    async invalidate(path) {
      const reply = await call({ op: "invalidate", path });
      if (!reply.ok) throw posixError("EIO", reply.error);
    },

    async close() {
      if (closed) return;
      try {
        await call({ op: "close" });
      } catch {
        /* ignore close errors */
      }
      closed = true;
      port.onmessage = null;
      port.onmessageerror = null;
      failAll(posixError("EIO", "9P port closed"));
      try {
        port.close();
      } catch {
        /* ignore */
      }
    },
  };
}

export interface NinePPortFsOptions {
  /** Relative aname sent on Tattach (default `"/"`; anchored to the port's configured prefix). */
  readonly aname?: string;
  /** Override cache coherence mode (`"none"` → `version: 0`; `"loose"` → stable version). */
  readonly cacheMode?: NinePPortCacheMode;
  readonly readOnly?: boolean;
  readonly msize?: number;
}

function splitPath(path: string): string[] {
  if (!path || path === "/") return [];
  const segs = path.split("/").filter(Boolean);
  for (const s of segs) {
    if (s === "." || s === "..") throw posixError("EINVAL", path);
  }
  return segs;
}

function splitParentAndName(path: string): { parent: string[]; name: string } {
  const segs = splitPath(path);
  const name = segs.pop();
  if (!name) throw posixError("EINVAL", path);
  return { parent: segs, name };
}

function fileTypeFromMode(mode: number): FsFileType {
  const fmt = mode & S_IFMT;
  if (fmt === S_IFDIR) return "dir";
  if (fmt === S_IFLNK) return "symlink";
  return "file";
}

function fileTypeFromDirent(dt: number): FsFileType {
  if (dt === P9_DT.DIR) return "dir";
  if (dt === P9_DT.LNK) return "symlink";
  return "file";
}

function toFsAttr(rep: Rgetattr, cacheMode: NinePPortCacheMode): FsAttr {
  const type = fileTypeFromMode(rep.mode);
  const atimeMs = rep.atime_sec * 1000 + Math.floor(rep.atime_nsec / 1e6);
  const mtimeMs = rep.mtime_sec * 1000 + Math.floor(rep.mtime_nsec / 1e6);
  const ctimeMs = rep.ctime_sec * 1000 + Math.floor(rep.ctime_nsec / 1e6);
  // In unkernel's 9P server, `version: 0` disables guest data caching (cache=none),
  // while a stable non-zero version allows guest page-cache reuse (cache=loose).
  const version = cacheMode === "none" ? 0 : rep.qid.version >>> 0 || 1;
  return {
    type,
    mode: rep.mode & 0o7777,
    size: rep.size,
    uid: rep.uid,
    gid: rep.gid,
    nlink: rep.nlink,
    atimeMs,
    mtimeMs,
    ctimeMs,
    ino: rep.qid.path,
    version,
  };
}

export interface NinePPortFile extends FsFile {
  read(offset: number, length: number): Promise<Uint8Array>;
  write(offset: number, data: Uint8Array): Promise<number>;
  getattr(): Promise<FsAttr>;
  setattr(attr: FsSetAttr): Promise<void>;
  fsync(): Promise<void>;
  close(): Promise<void>;
}

export interface NinePPortFs extends Fs {
  readonly transport: NinePPortTransport;
  ready(): Promise<NinePPortInfo>;
  getattr(path: string): Promise<FsAttr>;
  readdir(path: string): Promise<FsDirEntry[]>;
  readlink(path: string): Promise<string>;
  open(path: string, flags: FsOpenFlags): Promise<NinePPortFile>;
  create(path: string, mode: number): Promise<NinePPortFile>;
  mkdir(path: string, mode: number): Promise<void>;
  symlink(path: string, target: string): Promise<void>;
  link(target: string, path: string): Promise<void>;
  remove(path: string, dir: boolean): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  setattr(path: string, attr: FsSetAttr): Promise<void>;
  statfs(): Promise<FsStatFs>;
  close(): Promise<void>;
}

/** Create an unkernel `Fs` backed directly by a 9P2000.L `MessagePort` to `ninep-root-worker.ts`. */
export function createNinePPortFs(
  port: MessagePort,
  options: NinePPortFsOptions = {},
): NinePPortFs {
  const transport = createNinePPortTransport(port);
  const ROOT_FID = 1;
  let nextFid = 2;
  let nextTag = 1;
  let negotiatedMsize = options.msize ?? DEFAULT_MSIZE;
  let cacheMode: NinePPortCacheMode = options.cacheMode ?? "none";
  let readOnly = options.readOnly ?? false;
  let initPromise: Promise<NinePPortInfo> | null = null;
  let closed = false;

  function allocTag(): number {
    const t = nextTag;
    nextTag = nextTag >= 0xfffe ? 1 : nextTag + 1;
    return t;
  }

  function allocFid(): number {
    return nextFid++;
  }

  async function rpc<T extends P9Reply>(
    msg: Parameters<typeof encodeP9>[0],
    expectedType: T["type"],
  ): Promise<T> {
    const reqBytes = encodeP9(msg);
    const repBytes = await transport.exchange(reqBytes);
    const decoded = decodeP9(repBytes);
    if (decoded.type === P9.Rlerror) {
      throw errnoError(decoded.ecode);
    }
    if (decoded.type !== expectedType) {
      throw posixError(
        "EIO",
        `Unexpected 9P reply type ${String(decoded.type)} (expected ${String(expectedType)})`,
      );
    }
    return decoded as T;
  }

  async function ensureReady(): Promise<NinePPortInfo> {
    if (closed) throw posixError("EIO", "9P port fs closed");
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const info = await transport.info();
      cacheMode = options.cacheMode ?? info.cacheMode;
      readOnly = options.readOnly ?? info.readOnly;
      const ver = await rpc<Rversion>(
        {
          type: P9.Tversion,
          tag: allocTag(),
          msize: Math.min(options.msize ?? DEFAULT_MSIZE, info.msize),
          version: P9_DOTL_VERSION,
        },
        P9.Rversion,
      );
      negotiatedMsize = ver.msize;
      await rpc(
        {
          type: P9.Tattach,
          tag: allocTag(),
          fid: ROOT_FID,
          afid: P9_NOFID,
          uname: "root",
          aname: options.aname ?? "/",
          n_uname: 0,
        },
        P9.Rattach,
      );
      return info;
    })();
    initPromise.catch(() => {
      initPromise = null;
    });
    return initPromise;
  }

  async function clunk(fid: number): Promise<void> {
    if (closed) return;
    await rpc({ type: P9.Tclunk, tag: allocTag(), fid }, P9.Rclunk).catch(() => undefined);
  }

  async function walk(wnames: string[]): Promise<number> {
    await ensureReady();
    const fid = allocFid();
    const rep = await rpc<Rwalk>(
      {
        type: P9.Twalk,
        tag: allocTag(),
        fid: ROOT_FID,
        newfid: fid,
        wnames,
      },
      P9.Rwalk,
    );
    if (rep.qids.length !== wnames.length) {
      throw posixError("ENOENT", "/" + wnames.join("/"));
    }
    return fid;
  }

  async function getattrFid(fid: number): Promise<FsAttr> {
    const rep = await rpc<Rgetattr>(
      {
        type: P9.Tgetattr,
        tag: allocTag(),
        fid,
        request_mask: P9_GETATTR.BASIC,
      },
      P9.Rgetattr,
    );
    return toFsAttr(rep, cacheMode);
  }

  async function setattrFid(fid: number, attr: FsSetAttr): Promise<void> {
    let valid = 0;
    let mode = 0;
    let uid = 0;
    let gid = 0;
    let size = 0;
    let atime_sec = 0;
    let atime_nsec = 0;
    let mtime_sec = 0;
    let mtime_nsec = 0;
    if (attr.mode !== undefined) {
      valid |= P9_SETATTR.MODE;
      mode = attr.mode & 0o7777;
    }
    if (attr.uid !== undefined) {
      valid |= P9_SETATTR.UID;
      uid = attr.uid >>> 0;
    }
    if (attr.gid !== undefined) {
      valid |= P9_SETATTR.GID;
      gid = attr.gid >>> 0;
    }
    if (attr.size !== undefined) {
      valid |= P9_SETATTR.SIZE;
      size = attr.size;
    }
    if (attr.atimeMs !== undefined) {
      valid |= P9_SETATTR.ATIME | P9_SETATTR.ATIME_SET;
      atime_sec = Math.floor(attr.atimeMs / 1000);
      atime_nsec = Math.floor((attr.atimeMs % 1000) * 1e6);
    }
    if (attr.mtimeMs !== undefined) {
      valid |= P9_SETATTR.MTIME | P9_SETATTR.MTIME_SET;
      mtime_sec = Math.floor(attr.mtimeMs / 1000);
      mtime_nsec = Math.floor((attr.mtimeMs % 1000) * 1e6);
    }
    if (valid === 0) return;
    await rpc(
      {
        type: P9.Tsetattr,
        tag: allocTag(),
        fid,
        valid,
        mode,
        uid,
        gid,
        size,
        atime_sec,
        atime_nsec,
        mtime_sec,
        mtime_nsec,
      },
      P9.Rsetattr,
    );
  }

  function makeOpenFile(fid: number, iounit: number, writable: boolean): NinePPortFile {
    let fileClosed = false;
    const maxChunk = Math.max(4096, Math.min(iounit || negotiatedMsize - 24, negotiatedMsize - 24));
    return {
      async read(offset, length) {
        if (fileClosed) throw posixError("EBADF");
        const count = Math.min(length, maxChunk);
        const rep = await rpc<Rread>(
          { type: P9.Tread, tag: allocTag(), fid, offset, count },
          P9.Rread,
        );
        return rep.data;
      },
      async write(offset, data) {
        if (fileClosed) throw posixError("EBADF");
        if (!writable || readOnly) throw posixError("EROFS");
        let total = 0;
        while (total < data.byteLength) {
          const slice = data.subarray(total, Math.min(data.byteLength, total + maxChunk));
          const rep = await rpc<Rwrite>(
            { type: P9.Twrite, tag: allocTag(), fid, offset: offset + total, data: slice },
            P9.Rwrite,
          );
          if (rep.count <= 0) break;
          total += rep.count;
        }
        return total;
      },
      async getattr() {
        if (fileClosed) throw posixError("EBADF");
        return getattrFid(fid);
      },
      async setattr(attr) {
        if (fileClosed) throw posixError("EBADF");
        if (readOnly) throw posixError("EROFS");
        await setattrFid(fid, attr);
      },
      async fsync() {
        if (fileClosed) throw posixError("EBADF");
        await rpc({ type: P9.Tfsync, tag: allocTag(), fid, datasync: 0 }, P9.Rfsync);
      },
      async close() {
        if (fileClosed) return;
        fileClosed = true;
        await clunk(fid);
      },
    };
  }

  function flagsToP9(flags: FsOpenFlags): number {
    let f =
      flags.read && flags.write
        ? P9_DOTL_O.RDWR
        : flags.write
          ? P9_DOTL_O.WRONLY
          : P9_DOTL_O.RDONLY;
    if (flags.truncate) f |= P9_DOTL_O.TRUNC;
    if (flags.append) f |= P9_DOTL_O.APPEND;
    return f;
  }

  return {
    transport,
    ready: ensureReady,

    async getattr(path) {
      const fid = await walk(splitPath(path));
      try {
        return await getattrFid(fid);
      } finally {
        await clunk(fid);
      }
    },

    async readdir(path) {
      const fid = await walk(splitPath(path));
      try {
        const opened = await rpc<Rlopen>(
          { type: P9.Tlopen, tag: allocTag(), fid, flags: P9_DOTL_O.RDONLY | P9_DOTL_O.DIRECTORY },
          P9.Rlopen,
        );
        const count = Math.max(
          4096,
          Math.min(opened.iounit || negotiatedMsize - 24, negotiatedMsize - 24),
        );
        const entries: FsDirEntry[] = [];
        let offset = 0;
        for (;;) {
          const rep = await rpc<Rreaddir>(
            { type: P9.Treaddir, tag: allocTag(), fid, offset, count },
            P9.Rreaddir,
          );
          if (rep.data.byteLength === 0) break;
          const batch = unpackP9Dirents(rep.data);
          if (batch.length === 0) break;
          for (const d of batch) {
            offset = d.offset;
            if (d.name === "." || d.name === "..") continue;
            entries.push({
              name: d.name,
              type: fileTypeFromDirent(d.type),
              ino: d.qid.path,
            });
          }
        }
        return entries;
      } finally {
        await clunk(fid);
      }
    },

    async readlink(path) {
      const fid = await walk(splitPath(path));
      try {
        const rep = await rpc<Rreadlink>(
          { type: P9.Treadlink, tag: allocTag(), fid },
          P9.Rreadlink,
        );
        return rep.target;
      } finally {
        await clunk(fid);
      }
    },

    async open(path, flags) {
      if (readOnly && (flags.write || flags.truncate)) throw posixError("EROFS");
      const fid = await walk(splitPath(path));
      try {
        const rep = await rpc<Rlopen>(
          { type: P9.Tlopen, tag: allocTag(), fid, flags: flagsToP9(flags) },
          P9.Rlopen,
        );
        return makeOpenFile(fid, rep.iounit, flags.write);
      } catch (error) {
        await clunk(fid);
        throw error;
      }
    },

    async create(path, mode) {
      if (readOnly) throw posixError("EROFS");
      const { parent, name } = splitParentAndName(path);
      const fid = await walk(parent);
      try {
        const rep = await rpc<Rlcreate>(
          {
            type: P9.Tlcreate,
            tag: allocTag(),
            fid,
            name,
            flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT | P9_DOTL_O.EXCL,
            mode: mode & 0o7777,
            gid: 0,
          },
          P9.Rlcreate,
        );
        return makeOpenFile(fid, rep.iounit, true);
      } catch (error) {
        await clunk(fid);
        throw error;
      }
    },

    async mkdir(path, mode) {
      if (readOnly) throw posixError("EROFS");
      const { parent, name } = splitParentAndName(path);
      const dfid = await walk(parent);
      try {
        await rpc(
          { type: P9.Tmkdir, tag: allocTag(), dfid, name, mode: mode & 0o7777, gid: 0 },
          P9.Rmkdir,
        );
      } finally {
        await clunk(dfid);
      }
    },

    async symlink(path, target) {
      if (readOnly) throw posixError("EROFS");
      const { parent, name } = splitParentAndName(path);
      const fid = await walk(parent);
      try {
        await rpc(
          { type: P9.Tsymlink, tag: allocTag(), fid, name, symtgt: target, gid: 0 },
          P9.Rsymlink,
        );
      } finally {
        await clunk(fid);
      }
    },

    async link(target, path) {
      if (readOnly) throw posixError("EROFS");
      const { parent, name } = splitParentAndName(path);
      const targetFid = await walk(splitPath(target));
      let dfid: number | null = null;
      try {
        dfid = await walk(parent);
        await rpc({ type: P9.Tlink, tag: allocTag(), dfid, fid: targetFid, name }, P9.Rlink);
      } finally {
        if (dfid !== null) await clunk(dfid);
        await clunk(targetFid);
      }
    },

    async remove(path, dir) {
      if (readOnly) throw posixError("EROFS");
      const { parent, name } = splitParentAndName(path);
      const dirfid = await walk(parent);
      try {
        await rpc(
          {
            type: P9.Tunlinkat,
            tag: allocTag(),
            dirfid,
            name,
            flags: dir ? P9_AT_REMOVEDIR : 0,
          },
          P9.Runlinkat,
        );
      } finally {
        await clunk(dirfid);
      }
    },

    async rename(from, to) {
      if (readOnly) throw posixError("EROFS");
      const oldParts = splitParentAndName(from);
      const newParts = splitParentAndName(to);
      const olddirfid = await walk(oldParts.parent);
      let newdirfid: number | null = null;
      try {
        newdirfid = await walk(newParts.parent);
        await rpc(
          {
            type: P9.Trenameat,
            tag: allocTag(),
            olddirfid,
            oldname: oldParts.name,
            newdirfid,
            newname: newParts.name,
          },
          P9.Rrenameat,
        );
      } finally {
        if (newdirfid !== null) await clunk(newdirfid);
        await clunk(olddirfid);
      }
    },

    async setattr(path, attr) {
      if (readOnly) throw posixError("EROFS");
      const fid = await walk(splitPath(path));
      try {
        await setattrFid(fid, attr);
      } finally {
        await clunk(fid);
      }
    },

    async statfs() {
      await ensureReady();
      const rep = await rpc<Rstatfs>(
        { type: P9.Tstatfs, tag: allocTag(), fid: ROOT_FID },
        P9.Rstatfs,
      );
      return {
        bsize: rep.bsize,
        blocks: rep.blocks,
        bfree: rep.bfree,
        bavail: rep.bavail,
        files: rep.files,
        ffree: rep.ffree,
        namelen: rep.namelen,
      } satisfies FsStatFs;
    },

    async close() {
      if (closed) return;
      if (initPromise) {
        await initPromise.catch(() => undefined);
        await clunk(ROOT_FID);
      }
      closed = true;
      await transport.close();
    },
  };
}
