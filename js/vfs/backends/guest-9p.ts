// guest9pFS — read-only VFS backend serving the RUNNING Linux guest's
// filesystem over 9P2000.L (issue #472). The mirror image of the host→guest
// virtio-9p mount (/mnt/pc): here pc is the 9P *client* and the guest runs a
// tiny read-only 9P file server (`ninepd`, nix-wasm) that connects OUT over
// AF_VSOCK and holds the stream — the /Ctl reverse-connection trick, so no
// host-initiated vsock is needed. js/linux/guest-fs.js accepts that
// connection, drives the handshake below, and mounts this backend at /Linux
// as a removable volume (kernel boot → appears, shutdown/eject → gone).
//
// Wire codec is the vendored engine's own 9P2000.L marshaller
// (vendor/linux-wasm/runtime/ninep/protocol.js) — used server-direction by the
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
} from "../../../vendor/linux-wasm/runtime/ninep/protocol.js";
import { mimeForName } from "../mime.js";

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

/**
 * @param {string} code
 * @param {string} detail
 */
function vfsError(code: string, detail: string) {
  const err = new Error(code + ": " + detail);
  // @ts-ignore
  err.code = code;
  return err;
}

/** Split a sub-path into segments, resolving "." / ".." (clamped at root). */
function segmentsOf(path: string) {
  /** @type {string[]} */
  const out: string[] = [];
  for (const s of String(path || "").split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") out.pop();
    else out.push(s);
  }
  return out;
}

/**
 * A 9P2000.L client over a generic byte-stream connection. Owns frame
 * reassembly (9P frames are length-prefixed; the stream chunks arbitrarily),
 * tag/fid allocation, and the version+attach handshake. All requests may
 * pipeline (tags demux the replies).
 *
 * @param {{ onData: (cb: (b: Uint8Array) => void) => any,
 *           write: (b: Uint8Array) => any,
 *           onClose?: (cb: () => void) => any,
 *           close?: () => any }} conn
 * @param {{ msize?: number, uname?: string, aname?: string }} [opts]
 */
export function createNinePClient(
  conn: {
    onData: (cb: (b: Uint8Array) => void) => any;
    write: (b: Uint8Array) => any;
    onClose?: (cb: () => void) => any;
    close?: () => any;
  },
  opts: { msize?: number; uname?: string; aname?: string } = {},
) {
  let msize = opts.msize || 65536;
  let dead = false;
  /** @type {Set<() => void>} */
  const deathListeners: Set<() => void> = new Set();

  // ── frame reassembly ─────────────────────────────────────────────────
  /** @type {Uint8Array} */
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
        die(vfsError("EIO", "9p frame desync (size " + size + ")"));
        return;
      }
      if (buf.length < size) return;
      const frame = buf.subarray(0, size);
      buf = buf.slice(size);
      dispatch(frame);
    }
  });
  conn.onClose?.(() => die(vfsError("EIO", "guest 9p connection closed")));

  // ── tag / request demux ──────────────────────────────────────────────
  let nextTag = 1;
  /** @type {Map<number, { resolve: (m: any) => void, reject: (e: Error) => void }>} */
  const pending: Map<number, { resolve: (m: any) => void; reject: (e: Error) => void }> = new Map();

  function dispatch(frame: ArrayBuffer | Uint8Array<ArrayBufferLike>) {
    /** @type {any} */
    let msg: any;
    try {
      msg = decode(frame);
    } catch (e) {
      die(vfsError("EIO", "undecodable 9p reply: " + e));
      return;
    }
    const p = pending.get(msg.tag);
    if (!p) return; // stray tag (e.g. reply after a flush) — drop
    pending.delete(msg.tag);
    if (msg.type === P9.Rlerror) {
      const code = ERRNO_CODE[msg.ecode] || "EIO";
      p.reject(vfsError(code, "guest 9p errno " + msg.ecode));
    } else {
      p.resolve(msg);
    }
  }

  /** @param {Error} err */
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

  /** @param {Record<string, any>} msg */
  function rpc(msg: Record<string, any>): Promise<Record<string, any>> {
    if (dead) return Promise.reject(vfsError("EIO", "guest 9p connection closed"));
    let tag = nextTag++;
    if (nextTag > 0xfffe) nextTag = 1;
    while (pending.has(tag)) tag = tag === 0xfffe ? 1 : tag + 1;
    return new Promise((resolve, reject) => {
      pending.set(tag, { resolve, reject });
      try {
        conn.write(encode({ ...msg, tag }));
      } catch (e) {
        pending.delete(tag);
        reject(vfsError("EIO", "guest 9p write failed: " + e));
      }
    });
  }

  // ── fids ─────────────────────────────────────────────────────────────
  let nextFid = 1; // 0 is the attach root
  /** @type {number[]} */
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

  /** @type {{ type: number, version: number, path: number } | null} */
  let rootQid: { type: number; version: number; path: number } | null = null;

  /** Version + attach handshake. Must complete before any other op. */
  async function start() {
    const rv = await rpc({ type: P9.Tversion, msize, version: DOTL_VERSION });
    if (rv.version !== DOTL_VERSION) {
      throw vfsError("EIO", "guest 9p speaks " + rv.version + ", need " + DOTL_VERSION);
    }
    msize = Math.min(msize, rv.msize);
    const ra = await rpc({
      type: P9.Tattach,
      fid: ROOT_FID,
      afid: NOFID,
      uname: opts.uname || "pc",
      aname: opts.aname || "/",
      n_uname: 0,
    });
    rootQid = ra.qid;
  }

  /**
   * Walk `names` from the root. Returns `{ fid, qids }`; `fid` is non-null
   * only when every component walked (a partial walk binds no fid — the
   * caller inspects `qids` to find the symlink that stopped progress).
   * @param {string[]} names
   * @returns {Promise<{ fid: number | null, qids: any[] }>}
   */
  async function walkFromRoot(names: string[]): Promise<{ fid: number | null; qids: any[] }> {
    let cur = ROOT_FID;
    let owned = false;
    /** @type {any[]} */
    const qids: any[] = [];
    for (let i = 0; i < names.length; i += MAXWELEM) {
      const chunk = names.slice(i, i + MAXWELEM);
      const newfid = allocFid();
      /** @type {any} */
      let r: any;
      try {
        r = await rpc({ type: P9.Twalk, fid: cur, newfid, wnames: chunk });
      } catch (e) {
        discardFid(newfid);
        if (owned) await clunk(cur);
        // ENOENT on the very first component of a chunk → nothing new walked.
        if ((e as any)?.code === "ENOENT") return { fid: null, qids };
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
   * @param {string} sub
   * @param {{ follow?: boolean }} [o]
   * @returns {Promise<{ fid: number, qid: any }>}
   */
  async function resolvePath(
    sub: string,
    o: { follow?: boolean } = {},
  ): Promise<{ fid: number; qid: any }> {
    const follow = o.follow !== false;
    let segs = segmentsOf(sub);
    for (let hops = 0; hops <= MAX_LINK_HOPS; hops++) {
      const r = await walkFromRoot(segs);
      // First symlink we must traverse: any non-final component, or the final
      // one when following.
      let linkIdx = -1;
      for (let i = 0; i < r.qids.length; i++) {
        if (!(r.qids[i].type & QT.SYMLINK)) continue;
        if (i < segs.length - 1 || follow) {
          linkIdx = i;
          break;
        }
      }
      if (linkIdx < 0) {
        if (r.fid != null && r.qids.length === segs.length) {
          return { fid: r.fid, qid: segs.length ? r.qids[segs.length - 1] : rootQid };
        }
        if (r.fid != null) await clunk(r.fid);
        throw vfsError("ENOENT", "/" + segs.join("/"));
      }
      if (r.fid != null) await clunk(r.fid);
      // Read the link at segs[0..linkIdx] and splice its target in.
      const lw = await walkFromRoot(segs.slice(0, linkIdx + 1));
      if (lw.fid == null) throw vfsError("ENOENT", "/" + segs.join("/"));
      /** @type {any} */
      let rl: any;
      try {
        rl = await rpc({ type: P9.Treadlink, fid: lw.fid });
      } finally {
        await clunk(lw.fid);
      }
      const target = String(rl.target || "");
      const rest = segs.slice(linkIdx + 1);
      const spliced = target.startsWith("/")
        ? [...target.split("/"), ...rest]
        : [...segs.slice(0, linkIdx), ...target.split("/"), ...rest];
      segs = segmentsOf(spliced.join("/"));
    }
    throw vfsError("EIO", "too many symlink hops resolving " + sub);
  }

  /** @param {number} fid */
  async function getattr(
    fid: number,
  ): Promise<{ mode: number; mtime_sec: number; mtime_nsec: number; size: number }> {
    return rpc({ type: P9.Tgetattr, fid, request_mask: 0x7ff /* GETATTR_BASIC */ }) as Promise<{
      mode: number;
      mtime_sec: number;
      mtime_nsec: number;
      size: number;
    }>;
  }

  /** Open `fid` read-only (O_RDONLY = 0). */
  async function openRead(fid: any) {
    return rpc({ type: P9.Tlopen, fid, flags: 0 });
  }

  /** Read the whole (already-opened) file. @param {number} fid @param {number} size */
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

  /**
   * Read all dirents of an opened directory fid. Rreaddir data is a packed
   * run of `qid[13] offset[8] type[1] name[s]` entries.
   * @param {number} fid
   * @returns {Promise<{ qid: any, offset: number, dtype: number, name: string }[]>}
   */
  async function readdir(
    fid: number,
  ): Promise<{ qid: any; offset: number; dtype: number; name: string }[]> {
    /** @type {{ qid: any, offset: number, dtype: number, name: string }[]} */
    const out: { qid: any; offset: number; dtype: number; name: string }[] = [];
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
        const qid = {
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
    readdir,
    clunk,
    rpc, // low-level escape hatch (tests)
    /** Subscribe to connection death. @param {() => void} cb */
    onDead(cb: () => void) {
      deathListeners.add(cb);
    },
    isDead: () => dead,
    close: () => die(vfsError("EIO", "guest 9p client closed")),
  };
}

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;

/**
 * The read-only VFS backend over a started NinePClient. Mounted at /Linux by
 * js/linux/guest-fs.js while the guest's 9p server connection is alive.
 * @param {{ client: ReturnType<typeof createNinePClient>, key?: string,
 *           rootName?: string, icon?: string }} cfg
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
    /** @param {any} id */
    ownsId: (id: any) => typeof id === "string" && id.startsWith(idPrefix),

    /** @param {string} sub */
    async list(sub: string) {
      const { fid } = await client.resolvePath(sub);
      /** @type {{ qid: any, offset: number, dtype: number, name: string }[]} */
      let ents: { qid: any; offset: number; dtype: number; name: string }[];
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

    /** @param {string} sub */
    async stat(sub: string) {
      return statOrNull(sub);
    },

    /** @param {string} id */
    async statById(id: string) {
      if (!id.startsWith(idPrefix)) return null;
      return statOrNull(id.slice(idPrefix.length));
    },

    /** @param {string} id */
    async pathFor(id: string) {
      if (!id.startsWith(idPrefix)) return null;
      const sub = id.slice(idPrefix.length);
      return (await statOrNull(sub)) ? sub : null;
    },

    /** @param {string} sub */
    async readBlob(sub: string) {
      const { fid, qid } = await client.resolvePath(sub);
      try {
        if (qid.type & QT.DIR) throw vfsError("EISDIR", sub);
        const attr = await client.getattr(fid);
        await client.openRead(fid);
        const bytes = await client.readAll(fid, attr.size);
        const name = sub.slice(sub.lastIndexOf("/") + 1);
        return new Blob([bytes], { type: mimeForName(name) });
      } finally {
        await client.clunk(fid);
      }
    },
  };
}
