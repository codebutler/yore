// 9P2000.L server — a pure VFS↔9P bridge (docs/linux.md §9.3).
//
// Answers decoded 9P request frames against an injected `vfs` (the async,
// typed-record `js/vfs` API in production; an in-memory MemVfs under `bun
// test`). One handler per message type, each mapping straight onto a `vfs.*`
// call — there is deliberately NO app-specific special-casing here (the Nix
// cache fault-fetch §11.6 and the desktop control files §10 live in their own
// VFS backends, transparent to this server).
//
// Identity: the VFS already has stable string inodes (`rec.id`, used elsewhere
// as window instanceKeys). We intern each into a small integer qid.path, so the
// guest kernel's dcache gets identity that survives rename/move for free
// (§9.2). qid.version comes from the record mtime; qid.type from dir/file/link.
//
// This module is dependency-injected and DOM/IDB-free, so the whole request
// path round-trips headless. It speaks bytes in / bytes out via `handle()`; a
// transport (SAB ring in the browser, a fake loopback in tests) feeds it.

import {
  P9,
  QT,
  DT,
  E,
  GETATTR_BASIC,
  DOTL_VERSION,
  encode,
  decode,
  peekTag,
  makeQid,
  packDirent,
} from "./protocol.js";

// Linux V9FS_MAGIC, reported by Tstatfs.
const V9FS_MAGIC = 0x01021997;
// Tsetattr.valid bit for "set size" (truncate).
const SETATTR_SIZE = 0x00000008;
// open(2) O_TRUNC flag (Linux value), honored on Tlopen.
const O_TRUNC = 0x200;

// Map a thrown VFS error to a Linux errno for Rlerror. Server-originated
// errors carry `.p9errno` directly; VFS errors carry `.code` (or a
// "CODE: msg" string), matching js/vfs/index.js.
const CODE_TO_ERRNO = {
  EPERM: E.PERM,
  ENOENT: E.NOENT,
  EIO: E.IO,
  EBADF: E.BADF,
  EACCES: E.ACCES,
  EEXIST: E.EXIST,
  EXDEV: E.XDEV,
  ENODEV: E.NODEV,
  ENOTDIR: E.NOTDIR,
  EISDIR: E.ISDIR,
  EINVAL: E.INVAL,
  EROFS: E.ROFS,
  ENOTEMPTY: E.NOTEMPTY,
  ENOSYS: E.NOSYS,
  ENAMETOOLONG: E.NAMETOOLONG,
};

function p9err(errno) {
  const e = new Error("9p errno " + errno);
  // @ts-ignore
  e.p9errno = errno;
  return e;
}

function errnoFromError(e) {
  if (e && typeof e.p9errno === "number") return e.p9errno;
  let code = e && e.code;
  if (!code && e && typeof e.message === "string") {
    const m = e.message.match(/^([A-Z]+):/);
    if (m) code = m[1];
  }
  if (code && CODE_TO_ERRNO[code] != null) return CODE_TO_ERRNO[code];
  return E.IO;
}

// ── path helpers (single-component walk, like the kernel's per-name walk) ──
function parentOf(p) {
  if (p === "/" || p === "") return "/";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}
function joinName(base, seg) {
  if (seg === "" || seg === ".") return base;
  if (seg === "..") return parentOf(base);
  if (seg.includes("/")) throw p9err(E.INVAL);
  return base === "/" ? "/" + seg : base + "/" + seg;
}
function joinPath(base, rel) {
  let cur = base;
  for (const s of String(rel || "").split("/")) {
    if (s) cur = joinName(cur, s);
  }
  return cur;
}

function concatBytes(arrs) {
  let n = 0;
  for (const a of arrs) n += a.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

const enc = new TextEncoder();

/**
 * Create a 9P2000.L server bound to a VFS.
 * @param {{ vfs: any, root?: string, msize?: number, uid?: number, gid?: number }} opts
 */
export function createNinePServer(opts) {
  const vfs = opts.vfs;
  const root = opts.root || "/";
  const maxMsize = opts.msize || 65536;
  const uid = opts.uid ?? 0;
  const gid = opts.gid ?? 0;

  let msize = maxMsize;

  // inode-id (string) → interned qid.path (small int), stable per session.
  const qidPaths = new Map();
  let qidSeq = 1;
  function qidPathFor(inode) {
    const k = String(inode);
    let v = qidPaths.get(k);
    if (v == null) {
      v = qidSeq++;
      qidPaths.set(k, v);
    }
    return v;
  }

  // fid table: fid → { path, opened?, dirents? }
  const fids = new Map();
  function getFid(fid) {
    const f = fids.get(fid);
    if (!f) throw p9err(E.BADF);
    return f;
  }

  function qidOf(rec) {
    const t = rec.type === "folder" ? QT.DIR : rec.type === "alias" ? QT.SYMLINK : QT.FILE;
    const version = Math.floor((rec.modifiedAt ?? 0) / 1000) >>> 0;
    return makeQid(t, version, qidPathFor(rec.id ?? rec.path));
  }
  function dtypeOf(rec) {
    return rec.type === "folder" ? DT.DIR : rec.type === "alias" ? DT.LNK : DT.REG;
  }
  function modeOf(rec) {
    if (rec.type === "folder") return 0o040000 | 0o755;
    if (rec.type === "alias") return 0o120000 | 0o777;
    // Regular files are reported executable (0755). pc's VFS has no per-file
    // exec bit and chmod is a no-op (Tsetattr below), so without this the
    // kernel's MAY_EXEC check rejects every file and programs in the VFS can't
    // be exec'd (`Permission denied`) — the prerequisite for Phase C cb_exec /
    // the Nix store living under /mnt/pc. Cosmetic only for data files.
    return 0o100000 | 0o755;
  }
  async function sizeOf(rec) {
    if (rec.type === "folder") return 0;
    if (rec.type === "alias") return rec.target ? enc.encode(rec.target).length : 0;
    if (typeof rec.size === "number") return rec.size;
    try {
      return (await vfs.readBlob(rec.path)).size;
    } catch {
      return 0;
    }
  }

  async function readBytes(path) {
    try {
      const blob = await vfs.readBlob(path);
      return new Uint8Array(await blob.arrayBuffer());
    } catch {
      return new Uint8Array(0);
    }
  }
  // The VFS has no partial-write API, so writes are read-modify-write of the
  // whole record (same trade V1's vfs-adapter makes). Byte writes from Linux
  // land as a `file` record regardless of the prior type — Linux is
  // byte-oriented; the typed editors own their own save paths.
  async function writeBytes(path, bytes) {
    await vfs.write(path, {
      type: "file",
      blob: new Blob([bytes]),
      mime: "application/octet-stream",
      size: bytes.length,
    });
  }

  // Build the dirent list for an open directory, including synthetic "." and
  // "..". Offsets are 1-based cookies the client passes back to resume.
  async function loadDirents(dirPath) {
    const self = await vfs.stat(dirPath);
    if (!self) throw p9err(E.NOENT);
    const parent = (await vfs.stat(parentOf(dirPath))) || self;
    const kids = await vfs.list(dirPath);
    const entries = [
      { name: ".", rec: self },
      { name: "..", rec: parent },
      ...kids.map((k) => ({ name: k.name, rec: k })),
    ];
    return entries.map((e, i) => ({
      qid: qidOf(e.rec),
      type: dtypeOf(e.rec),
      name: e.name,
      offset: i + 1,
    }));
  }

  // ── per-message handlers → { type: R*, …fields } (tag added by handle) ──
  async function dispatch(m) {
    switch (m.type) {
      case P9.Tversion: {
        msize = Math.min(m.msize || 8192, maxMsize);
        fids.clear(); // Tversion resets all state
        const version = String(m.version || "").startsWith("9P2000.L") ? DOTL_VERSION : "unknown";
        return { type: P9.Rversion, msize, version };
      }

      case P9.Tattach: {
        const path = !m.aname || m.aname === "/" ? root : joinPath(root, m.aname);
        const rec = await vfs.stat(path);
        if (!rec) throw p9err(E.NOENT);
        fids.set(m.fid, { path });
        return { type: P9.Rattach, qid: qidOf(rec) };
      }

      case P9.Twalk: {
        const f = getFid(m.fid);
        let cur = f.path;
        const qids = [];
        for (let i = 0; i < m.wnames.length; i++) {
          const next = joinName(cur, m.wnames[i]);
          const rec = await vfs.stat(next);
          if (!rec) {
            if (i === 0) throw p9err(E.NOENT);
            break; // partial walk: return collected qids, don't bind newfid
          }
          qids.push(qidOf(rec));
          cur = next;
        }
        // Bind newfid only on a full walk (incl. the nwname===0 clone).
        if (qids.length === m.wnames.length) fids.set(m.newfid, { path: cur });
        return { type: P9.Rwalk, qids };
      }

      case P9.Tgetattr: {
        const f = getFid(m.fid);
        const rec = await vfs.stat(f.path);
        if (!rec) throw p9err(E.NOENT);
        const size = await sizeOf(rec);
        const ms = rec.modifiedAt ?? 0;
        const sec = Math.floor(ms / 1000);
        const nsec = (ms % 1000) * 1_000_000;
        return {
          type: P9.Rgetattr,
          valid: GETATTR_BASIC,
          qid: qidOf(rec),
          mode: modeOf(rec),
          uid,
          gid,
          nlink: rec.type === "folder" ? 2 : 1,
          rdev: 0,
          size,
          blksize: 4096,
          blocks: Math.ceil(size / 512),
          atime_sec: sec,
          atime_nsec: nsec,
          mtime_sec: sec,
          mtime_nsec: nsec,
          ctime_sec: sec,
          ctime_nsec: nsec,
          btime_sec: 0,
          btime_nsec: 0,
          gen: 0,
          data_version: 0,
        };
      }

      case P9.Tsetattr: {
        const f = getFid(m.fid);
        if (m.valid & SETATTR_SIZE) {
          const rec = await vfs.stat(f.path);
          if (rec && rec.type !== "folder") {
            const cur = await readBytes(f.path);
            const out = new Uint8Array(m.size);
            out.set(cur.subarray(0, Math.min(cur.length, m.size)));
            await writeBytes(f.path, out);
          }
        }
        // mode/uid/gid/times are no-ops for the PoC.
        return { type: P9.Rsetattr };
      }

      case P9.Tlopen: {
        const f = getFid(m.fid);
        const rec = await vfs.stat(f.path);
        if (!rec) throw p9err(E.NOENT);
        // Honor O_TRUNC: empty the file on open (what `>` redirection does).
        // Best-effort — a read-only target just stays as-is.
        if (m.flags & O_TRUNC && rec.type !== "folder") {
          try {
            await writeBytes(f.path, new Uint8Array(0));
          } catch {
            /* RO / device */
          }
        }
        f.opened = true;
        f.dirents = rec.type === "folder" ? await loadDirents(f.path) : null;
        return { type: P9.Rlopen, qid: qidOf(rec), iounit: 0 };
      }

      case P9.Tlcreate: {
        const f = getFid(m.fid); // a dir fid; becomes the new file on success
        const path = joinName(f.path, m.name);
        await writeBytes(path, new Uint8Array(0));
        const rec = await vfs.stat(path);
        f.path = path;
        f.opened = true;
        f.dirents = null;
        return { type: P9.Rlcreate, qid: qidOf(rec), iounit: 0 };
      }

      case P9.Tmkdir: {
        const f = getFid(m.dfid);
        const path = joinName(f.path, m.name);
        await vfs.mkdir(path);
        const rec = await vfs.stat(path);
        return { type: P9.Rmkdir, qid: qidOf(rec) };
      }

      case P9.Tsymlink: {
        const f = getFid(m.fid);
        const path = joinName(f.path, m.name);
        await vfs.write(path, { type: "alias", target: m.symtgt });
        const rec = await vfs.stat(path);
        return { type: P9.Rsymlink, qid: qidOf(rec) };
      }

      case P9.Treadlink: {
        const f = getFid(m.fid);
        const rec = await vfs.stat(f.path);
        if (!rec || rec.type !== "alias") throw p9err(E.INVAL);
        return { type: P9.Rreadlink, target: rec.target || "" };
      }

      case P9.Tread: {
        const f = getFid(m.fid);
        const rec = await vfs.stat(f.path);
        if (!rec) throw p9err(E.NOENT);
        if (rec.type === "folder") throw p9err(E.ISDIR);
        const buf = await readBytes(f.path);
        const start = Math.min(m.offset, buf.length);
        const end = Math.min(buf.length, start + m.count);
        return { type: P9.Rread, data: buf.subarray(start, end).slice() };
      }

      case P9.Twrite: {
        const f = getFid(m.fid);
        const cur = await readBytes(f.path);
        const data = m.data;
        const out = new Uint8Array(Math.max(cur.length, m.offset + data.length));
        out.set(cur);
        out.set(data, m.offset);
        await writeBytes(f.path, out); // throws EROFS on a read-only path → Rlerror
        return { type: P9.Rwrite, count: data.length };
      }

      case P9.Treaddir: {
        const f = getFid(m.fid);
        if (!f.dirents || m.offset === 0) f.dirents = await loadDirents(f.path);
        const out = [];
        let total = 0;
        for (const d of f.dirents) {
          if (d.offset <= m.offset) continue; // already delivered
          const packed = packDirent(d);
          if (total + packed.length > m.count) break;
          out.push(packed);
          total += packed.length;
        }
        return { type: P9.Rreaddir, data: concatBytes(out) };
      }

      case P9.Tclunk: {
        fids.delete(m.fid);
        return { type: P9.Rclunk };
      }

      case P9.Tremove: {
        const f = getFid(m.fid);
        await vfs.remove(f.path);
        fids.delete(m.fid); // remove clunks the fid even on success
        return { type: P9.Rremove };
      }

      case P9.Tunlinkat: {
        const f = getFid(m.dirfid);
        await vfs.remove(joinName(f.path, m.name));
        return { type: P9.Runlinkat };
      }

      case P9.Trename: {
        const f = getFid(m.fid);
        const d = getFid(m.dfid);
        const dst = joinName(d.path, m.name);
        await vfs.move(f.path, dst);
        f.path = dst;
        return { type: P9.Rrename };
      }

      case P9.Trenameat: {
        const od = getFid(m.olddirfid);
        const nd = getFid(m.newdirfid);
        await vfs.move(joinName(od.path, m.oldname), joinName(nd.path, m.newname));
        return { type: P9.Rrenameat };
      }

      case P9.Tstatfs: {
        getFid(m.fid);
        return {
          type: P9.Rstatfs,
          fstype: V9FS_MAGIC,
          bsize: 4096,
          blocks: 1 << 20,
          bfree: 1 << 20,
          bavail: 1 << 20,
          files: 1 << 16,
          ffree: 1 << 16,
          fsid: 0,
          namelen: 255,
        };
      }

      case P9.Tflush:
        return { type: P9.Rflush };

      case P9.Tfsync: {
        getFid(m.fid);
        return { type: P9.Rfsync };
      }

      default:
        throw p9err(E.NOSYS);
    }
  }

  /**
   * Service one request frame → one reply frame. Never throws: VFS / handler
   * errors become Rlerror(errno).
   * @param {Uint8Array} reqBytes
   * @returns {Promise<Uint8Array>}
   */
  async function handle(reqBytes) {
    let m;
    try {
      m = decode(reqBytes);
    } catch {
      return encode({ type: P9.Rlerror, tag: peekTag(reqBytes), ecode: E.INVAL });
    }
    try {
      const reply = await dispatch(m);
      reply.tag = m.tag;
      return encode(reply);
    } catch (err) {
      return encode({ type: P9.Rlerror, tag: m.tag, ecode: errnoFromError(err) });
    }
  }

  return {
    handle,
    get msize() {
      return msize;
    },
    stats() {
      return { fids: fids.size, qids: qidPaths.size };
    },
  };
}
