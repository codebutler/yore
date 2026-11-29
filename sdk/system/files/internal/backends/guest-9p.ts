// guest9pFS — read-only VFS backend serving the RUNNING Linux guest's
// filesystem over 9P2000.L (issue #472). The mirror image of the host→guest
// virtio-9p mount (/mnt/yore): here pc is the 9P *client* and the guest runs a
// tiny read-only 9P file server (`ninepd`, nix-wasm) that connects OUT over
// AF_VSOCK and holds the stream — the /Ctl reverse-connection trick, so no
// host-initiated vsock is needed. sdk/lib/linux/internal/guest-fs.js accepts that
// connection, drives the handshake below, and mounts this backend at /Linux
// as a removable volume (kernel boot → appears, shutdown/eject → gone).
//
// Wire codec is the vendored engine's own 9P2000.L marshaller
// (vendor/linux-wasm/runtime/ninep/protocol.ts) — used server-direction by the
// engine today, client-direction here. This module is a pure leaf (no
// DOM/IDB): the client half is driven through a generic stream connection
// surface ({ onData, write, onClose, close }), so the whole request path
// round-trips headless under `bun test` against the vendored ninep server.
//
// Symlinks: the guest FS is a Nix system — nearly every interesting path
// (/run/current-system, the system profile's share/applications entries)
// crosses symlinks. 9P walks never traverse them server-side, so the client
// resolves component-wise: walk until a symlink stops progress, Treadlink,
// splice the target into the remaining segments, restart (bounded hops).
// list()/stat()/readBlob() therefore see a fully-resolved tree; entries whose
// links dangle are skipped in listings.
//
// Ids: 'guest9p:<key>:<subPath>' — stable for the lifetime of the mount, gone
// after eject (like isoFS: the volume has no persistent identity).

import {
  P9,
  QT,
  NOFID,
  DOTL_VERSION,
  encode,
  decode,
  type P9Request,
} from "../../../../../vendor/linux-wasm/runtime/ninep/protocol.ts";
import { mimeForName } from "../mime.ts";

const ROOT_FID = 0;
const MAXWELEM = 16; // 9P spec: max path components per Twalk
const MAX_LINK_HOPS = 40; // symlink resolution bound (Linux's ELOOP is 40)
// Per-message overhead headroom when budgeting Tread/Treaddir counts against
// the negotiated msize (size[4] type[1] tag[2] count[4] + slack).
const IO_HEADROOM = 24;

// Linux errno → VFS error code (the subset the read path can surface).
const ERRNO_CODE: Record<number, string> = {
  1: "EPERM",
  2: "ENOENT",
  5: "EIO",
  9: "EBADF",
  13: "EACCES",
  20: "ENOTDIR",
  21: "EISDIR",
  22: "EINVAL",
  30: "EROFS",
  38: "ENOSYS",
};

/** The `.code` of a thrown error, if it has one. */
function errCode(e: unknown): string | undefined {
  return e instanceof Error && "code" in e && typeof e.code === "string" ? e.code : undefined;
}

/** Split a sub-path into segments, resolving "." / ".." (clamped at root). */
function segmentsOf(path: string) {
  const out: string[] = [];
  for (const s of (path || "").split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") out.pop();
    else out.push(s);
  }
  return out;
}

/** A 9P qid: the server-side identity + type-bits + version triple. */
interface Qid {
  type: number;
  version: number;
  path: number;
}

/** A generic stream connection carrying 9P frames (SAB bridge or a fake). */
interface NinePConnection {
  onData: (cb: (b: Uint8Array) => void) => void;
  write: (b: Uint8Array) => void;
  onClose?: (cb: () => void) => void;
  close?: () => void;
}

/** A decoded 9P message: `type`/`tag` are always present; the rest of the
 * fields depend on the message type (see protocol.js's SCHEMA) — callers
 * cast the awaited reply to the specific shape they expect. */
interface NinePMessage {
  type: number;
  tag: number;
  [field: string]: unknown;
}

/**
 * Narrow a decoded reply to the shape this call-site's message type
 * guarantees. protocol.js's SCHEMA fixes the reply fields per message type
 * (Rversion always carries version/msize, Rwalk always carries qids, …) but
 * that contract isn't expressed in its untyped JS, so callers assert it here
 * — one place, instead of an `as unknown as X` at every rpc() call site.
 */
// Each call supplies the schema-selected return shape of the decoded RPC reply.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
function asReply<T>(m: NinePMessage): T {
  return m as unknown as T;
}

/**
 * A 9P2000.L client over a generic byte-stream connection. Owns frame
 * reassembly (9P frames are length-prefixed; the stream chunks arbitrarily),
 * tag/fid allocation, and the version+attach handshake. All requests may
 * pipeline (tags demux the replies).
 */
export function createNinePClient(
  conn: NinePConnection,
  opts: { msize?: number; uname?: string; aname?: string } = {},
) {
  let msize = opts.msize || 65536;
  let dead = false;
  const deathListeners: Set<() => void> = new Set();

  // ── frame reassembly ─────────────────────────────────────────────────
  let buf: Uint8Array = new Uint8Array(0);
  conn.onData((chunk) => {
    const c = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (buf.length === 0) buf = c;
    else {
      const n = new Uint8Array(buf.length + c.length);
      n.set(buf, 0);
      n.set(c, buf.length);
      buf = n;
    }
    for (;;) {
      if (buf.length < 4) return;
      const size = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0, true);
      if (size < 7 || size > 64 * 1024 * 1024) {
        die(new YoreError(`9p frame desync (size ${String(size)})`, "EIO"));
        return;
      }
      if (buf.length < size) return;
      const frame = buf.subarray(0, size);
      buf = buf.slice(size);
      dispatch(frame);
    }
  });
  conn.onClose?.(() => {
    die(new YoreError("Guest 9p connection closed", "EIO"));
  });

  // ── tag / request demux ──────────────────────────────────────────────
  let nextTag = 1;
  const pending: Map<number, { resolve: (m: NinePMessage) => void; reject: (e: Error) => void }> =
    new Map();

  function dispatch(frame: Uint8Array) {
    let msg: NinePMessage;
    try {
      msg = decode(frame) as NinePMessage;
    } catch (e) {
      // Keep native interpolation semantics for arbitrary decoder failures.
      // oxlint-disable-next-line typescript/restrict-template-expressions
      die(new YoreError(`Undecodable 9p reply: ${e}`, "EIO"));
      return;
    }
    const p = pending.get(msg.tag);
    if (!p) return; // stray tag (e.g. reply after a flush) — drop
    pending.delete(msg.tag);
    if (msg.type === P9.Rlerror) {
      const ecode = typeof msg.ecode === "number" ? msg.ecode : -1;
      const code = ERRNO_CODE[ecode] || "EIO";
      p.reject(new YoreError(`Guest returned 9p errno ${String(ecode)}`, code));
    } else {
      p.resolve(msg);
    }
  }

  function die(err: Error) {
    if (dead) return;
    dead = true;
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    try {
      conn.close?.();
    } catch {}
    for (const cb of deathListeners) {
      try {
        cb();
      } catch {}
    }
  }

  // A request before a tag is assigned: rpc() stamps one on send.
  function rpc(msg: P9Request): Promise<NinePMessage> {
    if (dead) return Promise.reject(new YoreError("Guest 9p connection closed", "EIO"));
    let tag = nextTag++;
    if (nextTag > 0xfffe) nextTag = 1;
    while (pending.has(tag)) tag = tag === 0xfffe ? 1 : tag + 1;
    return new Promise((resolve, reject) => {
      pending.set(tag, { resolve, reject });
      try {
        conn.write(encode({ ...msg, tag }));
      } catch (e) {
        pending.delete(tag);
        // Keep native interpolation semantics for arbitrary transport failures.
        // oxlint-disable-next-line typescript/restrict-template-expressions
        reject(new YoreError(`Guest 9p write failed: ${e}`, "EIO"));
      }
    });
  }

  // ── fids ─────────────────────────────────────────────────────────────
  let nextFid = 1; // 0 is the attach root
  const freeFids: number[] = [];
  const allocFid = () => (freeFids.length ? (freeFids.pop() as number) : nextFid++);
  /** Return a fid number to the pool WITHOUT clunking (never bound server-side). */
  const discardFid = (fid: number) => freeFids.push(fid);
  async function clunk(fid: number) {
    try {
      await rpc({ type: P9.Tclunk, fid });
    } catch {
      /* connection death rejects everything anyway */
    }
    freeFids.push(fid);
  }

  let rootQid: Qid | null = null;

  /** Version + attach handshake. Must complete before any other op. */
  async function start() {
    const rv = asReply<{ version: string; msize: number }>(
      await rpc({ type: P9.Tversion, msize, version: DOTL_VERSION }),
    );
    if (rv.version !== DOTL_VERSION) {
      throw new YoreError(`Guest 9p speaks ${rv.version}, need ${DOTL_VERSION}`, "EIO");
    }
    msize = Math.min(msize, rv.msize);
    const ra = asReply<{ qid: Qid }>(
      await rpc({
        type: P9.Tattach,
        fid: ROOT_FID,
        afid: NOFID,
        uname: opts.uname || "pc",
        aname: opts.aname || "/",
        n_uname: 0,
      }),
    );
    rootQid = ra.qid;
  }

  /**
   * Walk `names` from the root. Returns `{ fid, qids }`; `fid` is non-null
   * only when every component walked (a partial walk binds no fid — the
   * caller inspects `qids` to find the symlink that stopped progress).
   */
  async function walkFromRoot(names: string[]): Promise<{ fid: number | null; qids: Qid[] }> {
    let cur = ROOT_FID;
    let owned = false;
    const qids: Qid[] = [];
    for (let i = 0; i < names.length; i += MAXWELEM) {
      const chunk = names.slice(i, i + MAXWELEM);
      const newfid = allocFid();
      let r: { qids: Qid[] };
      try {
        r = asReply<{ qids: Qid[] }>(
          await rpc({ type: P9.Twalk, fid: cur, newfid, wnames: chunk }),
        );
      } catch (e) {
        discardFid(newfid);
        if (owned) await clunk(cur);
        // ENOENT on the very first component of a chunk → nothing new walked.
        if (errCode(e) === "ENOENT") return { fid: null, qids };
        throw e;
      }
      if (owned) await clunk(cur);
      qids.push(...r.qids);
      if (r.qids.length < chunk.length) {
        discardFid(newfid); // partial walk: newfid was never bound
        return { fid: null, qids };
      }
      cur = newfid;
      owned = true;
    }
    if (!owned) {
      // Zero components: clone the root so the caller owns a clunkable fid.
      const newfid = allocFid();
      try {
        await rpc({ type: P9.Twalk, fid: cur, newfid, wnames: [] });
      } catch (e) {
        discardFid(newfid);
        throw e;
      }
      cur = newfid;
    }
    return { fid: cur, qids };
  }

  /**
   * Resolve a sub-path to an owned fid, following symlinks (component-wise
   * splice — see the module header). Caller must clunk the returned fid.
   */
  async function resolvePath(
    sub: string,
    o: { follow?: boolean } = {},
  ): Promise<{ fid: number; qid: Qid }> {
    const follow = o.follow !== false;
    let segs = segmentsOf(sub);
    for (let hops = 0; hops <= MAX_LINK_HOPS; hops++) {
      const r = await walkFromRoot(segs);
      // First symlink we must traverse: any non-final component, or the final
      // one when following.
      let linkIdx = -1;
      for (let i = 0; i < r.qids.length; i++) {
        const qid = r.qids[i];
        if (!qid) throw new Error(`9P walk omitted qid ${String(i)}`);
        if (!(qid.type & QT.SYMLINK)) continue;
        if (i < segs.length - 1 || follow) {
          linkIdx = i;
          break;
        }
      }
      if (linkIdx < 0) {
        if (r.fid != null && r.qids.length === segs.length) {
          const qid = segs.length ? r.qids[segs.length - 1] : rootQid;
          if (!qid) throw new Error("9P root walk returned no qid");
          return {
            fid: r.fid,
            // start() (module invariant: must run before any other op) always
            // sets rootQid before resolvePath can be called for real.
            qid,
          };
        }
        if (r.fid != null) await clunk(r.fid);
        throw new YoreError(`No such guest path: /${segs.join("/")}`, "ENOENT");
      }
      if (r.fid != null) await clunk(r.fid);
      // Read the link at segs[0..linkIdx] and splice its target in.
      const lw = await walkFromRoot(segs.slice(0, linkIdx + 1));
      if (lw.fid == null) {
        throw new YoreError(`No such guest path: /${segs.join("/")}`, "ENOENT");
      }
      let rl: { target: string };
      try {
        rl = asReply<{ target: string }>(await rpc({ type: P9.Treadlink, fid: lw.fid }));
      } finally {
        await clunk(lw.fid);
      }
      const target = rl.target || "";
      const rest = segs.slice(linkIdx + 1);
      const spliced = target.startsWith("/")
        ? [...target.split("/"), ...rest]
        : [...segs.slice(0, linkIdx), ...target.split("/"), ...rest];
      segs = segmentsOf(spliced.join("/"));
    }
    throw new YoreError(`Too many symlink hops resolving ${sub}`, "EIO");
  }

  async function getattr(
    fid: number,
  ): Promise<{ mode: number; mtime_sec: number; mtime_nsec: number; size: number }> {
    return asReply(await rpc({ type: P9.Tgetattr, fid, request_mask: 0x7ff /* GETATTR_BASIC */ }));
  }

  /** Open `fid` read-only (O_RDONLY = 0). */
  async function openRead(fid: number) {
    return rpc({ type: P9.Tlopen, fid, flags: 0 });
  }

  /** Read the whole (already-opened) file. */
  async function readAll(fid: number, size: number) {
    const out = new Uint8Array(size);
    let off = 0;
    const max = Math.max(512, msize - IO_HEADROOM);
    while (off < size) {
      const r = await rpc({ type: P9.Tread, fid, offset: off, count: Math.min(max, size - off) });
      const data = r.data as Uint8Array;
      if (data.length === 0) break; // EOF short of getattr size — take what we got
      out.set(data, off);
      off += data.length;
    }
    return off === size ? out : out.subarray(0, off);
  }

  /** Bound each 9P response and destination buffer for upload streaming. */
  async function readRange(fid: number, offset: number, length: number) {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > 65536
    )
      throw new RangeError("Invalid 9P read range");
    const out = new Uint8Array(length);
    let read = 0;
    const max = Math.max(512, msize - IO_HEADROOM);
    while (read < length) {
      const r = await rpc({
        type: P9.Tread,
        fid,
        offset: offset + read,
        count: Math.min(max, length - read),
      });
      const data = r.data as Uint8Array;
      if (!data.length) break;
      out.set(data, read);
      read += data.length;
    }
    return read === length ? out : out.subarray(0, read);
  }

  /**
   * Read all dirents of an opened directory fid. Rreaddir data is a packed
   * run of `qid[13] offset[8] type[1] name[s]` entries.
   */
  async function readdir(
    fid: number,
  ): Promise<{ qid: Qid; offset: number; dtype: number; name: string }[]> {
    const out: { qid: Qid; offset: number; dtype: number; name: string }[] = [];
    const dec = new TextDecoder();
    let offset = 0;
    for (;;) {
      const r = await rpc({
        type: P9.Treaddir,
        fid,
        offset,
        count: Math.max(512, msize - IO_HEADROOM),
      });
      const data = r.data as Uint8Array;
      if (data.length === 0) return out;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      let p = 0;
      while (p + 24 <= data.length) {
        const qid: Qid = {
          type: view.getUint8(p),
          version: view.getUint32(p + 1, true),
          path: Number(view.getBigUint64(p + 5, true)),
        };
        const entOffset = Number(view.getBigUint64(p + 13, true));
        const dtype = view.getUint8(p + 21);
        const nameLen = view.getUint16(p + 22, true);
        const name = dec.decode(data.subarray(p + 24, p + 24 + nameLen));
        p += 24 + nameLen;
        out.push({ qid, offset: entOffset, dtype, name });
        offset = entOffset;
      }
    }
  }

  return {
    start,
    resolvePath,
    getattr,
    openRead,
    readAll,
    readRange,
    readdir,
    clunk,
    rpc, // low-level escape hatch (tests)
    /** Subscribe to connection death. */
    onDead(cb: () => void) {
      deathListeners.add(cb);
    },
    isDead: () => dead,
    close: () => {
      die(new YoreError("Guest 9p client closed", "EIO"));
    },
  };
}

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;

/**
 * The read-only VFS backend over a started NinePClient. Mounted at /Linux by
 * sdk/lib/linux/internal/guest-fs.js while the guest's 9p server connection is alive.
 */
export function createGuest9pFs({
  client,
  key = "linux",
  rootName = "Linux",
  icon = "px-linux",
}: {
  client: ReturnType<typeof createNinePClient>;
  key?: string;
  rootName?: string;
  icon?: string;
}) {
  const idPrefix = "guest9p:" + key + ":";

  /** Build a VFS record from a resolved path + Rgetattr reply. */
  function recordFor(
    sub: string,
    attr: { mode: number; mtime_sec: number; mtime_nsec: number; size: number },
  ) {
    const isDir = (attr.mode & S_IFMT) === S_IFDIR;
    const name = sub === "/" ? rootName : sub.slice(sub.lastIndexOf("/") + 1);
    const modifiedAt = attr.mtime_sec * 1000 + Math.floor(attr.mtime_nsec / 1e6);
    if (isDir) {
      return {
        id: idPrefix + sub,
        type: "folder",
        name,
        path: sub,
        modifiedAt,
        ...(sub === "/" ? { icon } : {}),
      };
    }
    return {
      id: idPrefix + sub,
      type: "file",
      name,
      origName: name,
      path: sub,
      size: attr.size,
      mime: mimeForName(name),
      modifiedAt,
    };
  }

  /** Resolve + getattr, or null when the path (or a link in it) is gone. */
  async function statOrNull(sub: string) {
    let fid = null;
    try {
      const r = await client.resolvePath(sub);
      fid = r.fid;
      const attr = await client.getattr(r.fid);
      return recordFor(sub, attr);
    } catch {
      return null;
    } finally {
      if (fid != null) await client.clunk(fid);
    }
  }

  return {
    name: "guest9pFS",
    readOnly: true,
    isWritablePath: () => false,
    ownsId: (id: string) => typeof id === "string" && id.startsWith(idPrefix),

    async list(sub: string) {
      const { fid } = await client.resolvePath(sub);
      let ents: { qid: Qid; offset: number; dtype: number; name: string }[];
      try {
        await client.openRead(fid);
        ents = await client.readdir(fid);
      } finally {
        await client.clunk(fid);
      }
      const base = sub === "/" ? "" : sub;
      const out = [];
      // One stat per entry (symlink-resolved classification + size). Entries
      // whose symlinks dangle resolve to null and are skipped — a broken link
      // isn't openable, so listing it would only produce dead rows.
      for (const e of ents) {
        if (e.name === "." || e.name === "..") continue;
        const rec = await statOrNull(base + "/" + e.name);
        if (rec) out.push(rec);
      }
      out.sort((a, b) => a.name.localeCompare(b.name));
      return out;
    },

    async stat(sub: string) {
      return statOrNull(sub);
    },

    async statById(id: string) {
      if (!id.startsWith(idPrefix)) return null;
      return statOrNull(id.slice(idPrefix.length));
    },

    async pathFor(id: string) {
      if (!id.startsWith(idPrefix)) return null;
      const sub = id.slice(idPrefix.length);
      return (await statOrNull(sub)) ? sub : null;
    },

    async readBlob(sub: string) {
      const { fid, qid } = await client.resolvePath(sub);
      try {
        if (qid.type & QT.DIR) throw new YoreError(`Is a directory: ${sub}`, "EISDIR");
        const attr = await client.getattr(fid);
        await client.openRead(fid);
        const bytes = await client.readAll(fid, attr.size);
        const name = sub.slice(sub.lastIndexOf("/") + 1);
        return new Blob([bytes], { type: mimeForName(name) });
      } finally {
        await client.clunk(fid);
      }
    },

    async openReadSource(sub: string) {
      const initial = await client.resolvePath(sub);
      let size: number;
      try {
        if (initial.qid.type & QT.DIR) throw new YoreError(`Is a directory: ${sub}`, "EISDIR");
        size = (await client.getattr(initial.fid)).size;
      } finally {
        await client.clunk(initial.fid);
      }
      let opened: Promise<number> | null = null;
      let activeRead: Promise<Uint8Array> | null = null;
      let closed = false;
      const getFid = () =>
        (opened ??= (async () => {
          const resolved = await client.resolvePath(sub);
          try {
            if (resolved.qid.type & QT.DIR || (await client.getattr(resolved.fid)).size !== size)
              throw new YoreError(`Selected file changed: ${sub}`, "EIO");
            await client.openRead(resolved.fid);
            return resolved.fid;
          } catch (error) {
            await client.clunk(resolved.fid);
            throw error;
          }
        })());
      return {
        size,
        read(offset: number, length: number) {
          if (closed) return Promise.reject(new YoreError("Read source closed", "EIO"));
          if (activeRead) return Promise.reject(new YoreError("Read already in progress", "EIO"));
          if (!Number.isSafeInteger(offset) || offset < 0 || offset > size)
            return Promise.reject(new RangeError("Invalid 9P read offset"));
          if (!Number.isSafeInteger(length) || length < 0 || length > 65536)
            return Promise.reject(new RangeError("Invalid 9P read length"));
          const pending = getFid().then((fid) =>
            client.readRange(fid, offset, Math.min(length, size - offset)),
          );
          activeRead = pending;
          void pending
            .finally(() => {
              if (activeRead === pending) activeRead = null;
            })
            .catch(() => {});
          return pending;
        },
        async close() {
          if (closed) return;
          closed = true;
          if (activeRead) await activeRead.catch(() => {});
          if (opened) {
            const fid = await opened.catch(() => null);
            if (fid !== null) await client.clunk(fid).catch(() => {});
          }
        },
      };
    },
  };
}
import { YoreError } from "../../../../std/errors.ts";
