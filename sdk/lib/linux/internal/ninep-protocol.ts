// Complete 9P2000.L wire codec for the worker-side Linux root server (#2562).
//
// Pure, headless, dependency-free, and SharedArrayBuffer-safe (never passes a
// SAB-backed view to TextDecoder.decode). Covers the full 9P2000.L message set
// required for a real Linux root filesystem: Tlink/Rlink, Tmknod/Rmknod,
// Txattrwalk/Rxattrwalk, Txattrcreate/Rxattrcreate, Tlock/Rlock,
// Tgetlock/Rgetlock, Tfsync/Rfsync, Trenameat/Rrenameat, Tunlinkat/Runlinkat,
// and full POSIX dirent d_type / getattr / setattr / open flag vocabularies.

// ── Message opcodes (include/net/9p/9p.h) ────────────────────────────────

export const P9 = {
  Rlerror: 7,
  Tstatfs: 8,
  Rstatfs: 9,
  Tlopen: 12,
  Rlopen: 13,
  Tlcreate: 14,
  Rlcreate: 15,
  Tsymlink: 16,
  Rsymlink: 17,
  Tmknod: 18,
  Rmknod: 19,
  Trename: 20,
  Rrename: 21,
  Treadlink: 22,
  Rreadlink: 23,
  Tgetattr: 24,
  Rgetattr: 25,
  Tsetattr: 26,
  Rsetattr: 27,
  Txattrwalk: 30,
  Rxattrwalk: 31,
  Txattrcreate: 32,
  Rxattrcreate: 33,
  Treaddir: 40,
  Rreaddir: 41,
  Tfsync: 50,
  Rfsync: 51,
  Tlock: 52,
  Rlock: 53,
  Tgetlock: 54,
  Rgetlock: 55,
  Tlink: 70,
  Rlink: 71,
  Tmkdir: 72,
  Rmkdir: 73,
  Trenameat: 74,
  Rrenameat: 75,
  Tunlinkat: 76,
  Runlinkat: 77,
  Tversion: 100,
  Rversion: 101,
  Tauth: 102,
  Rauth: 103,
  Tattach: 104,
  Rattach: 105,
  Tflush: 108,
  Rflush: 109,
  Twalk: 110,
  Rwalk: 111,
  Tread: 116,
  Rread: 117,
  Twrite: 118,
  Rwrite: 119,
  Tclunk: 120,
  Rclunk: 121,
  Tremove: 122,
  Rremove: 123,
} as const;

export const P9_MSG_NAME: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries(P9).map(([k, v]) => [v, k]),
);

// ── qid.type bits ────────────────────────────────────────────────────────

export const P9_QT = {
  DIR: 0x80,
  APPEND: 0x40,
  EXCL: 0x20,
  MOUNT: 0x10,
  AUTH: 0x08,
  TMP: 0x04,
  SYMLINK: 0x02,
  LINK: 0x01,
  FILE: 0x00,
} as const;

// ── POSIX dirent d_type values (Treaddir) ────────────────────────────────

export const P9_DT = {
  UNKNOWN: 0,
  FIFO: 1,
  CHR: 2,
  DIR: 4,
  BLK: 6,
  REG: 8,
  LNK: 10,
  SOCK: 12,
} as const;

// ── Linux errnos (asm-generic/errno-base.h & errno.h) ────────────────────

export const P9_ERRNO = {
  EPERM: 1,
  ENOENT: 2,
  EIO: 5,
  EBADF: 9,
  EAGAIN: 11,
  ENOMEM: 12,
  EACCES: 13,
  EBUSY: 16,
  EEXIST: 17,
  EXDEV: 18,
  ENODEV: 19,
  ENOTDIR: 20,
  EISDIR: 21,
  EINVAL: 22,
  EFBIG: 27,
  ENOSPC: 28,
  EROFS: 30,
  EMLINK: 31,
  ERANGE: 34,
  ENAMETOOLONG: 36,
  ENOSYS: 38,
  ENOTEMPTY: 39,
  ELOOP: 40,
  ENODATA: 61,
  EOPNOTSUPP: 95,
} as const;

export const P9_NOTAG = 0xffff;
export const P9_NOFID = 0xffffffff;
export const P9_DOTL_VERSION = "9P2000.L";
export const P9_V9FS_MAGIC = 0x01021997;

// ── Tgetattr / Rgetattr masks (include/net/9p/9p.h) ──────────────────────

export const P9_GETATTR = {
  MODE: 0x00000001,
  NLINK: 0x00000002,
  UID: 0x00000004,
  GID: 0x00000008,
  RDEV: 0x00000010,
  ATIME: 0x00000020,
  MTIME: 0x00000040,
  CTIME: 0x00000080,
  INO: 0x00000100,
  SIZE: 0x00000200,
  BLOCKS: 0x00000400,
  BTIME: 0x00000800,
  GEN: 0x00001000,
  DATA_VERSION: 0x00002000,
  BASIC: 0x000007ff,
  ALL: 0x00003fff,
} as const;

// ── Tsetattr valid bitmask ───────────────────────────────────────────────

export const P9_SETATTR = {
  MODE: 0x00000001,
  UID: 0x00000002,
  GID: 0x00000004,
  SIZE: 0x00000008,
  ATIME: 0x00000010,
  MTIME: 0x00000020,
  CTIME: 0x00000040,
  ATIME_SET: 0x00000080,
  MTIME_SET: 0x00000100,
} as const;

// ── 9P2000.L open flags (P9_DOTL_*) ──────────────────────────────────────

export const P9_DOTL_O = {
  RDONLY: 0x00000000,
  WRONLY: 0x00000001,
  RDWR: 0x00000002,
  ACCMODE: 0x00000003,
  CREAT: 0o00000100,
  EXCL: 0o00000200,
  TRUNC: 0o00001000,
  APPEND: 0o00002000,
  DIRECTORY: 0o00200000,
  NOFOLLOW: 0o00400000,
  /** Linux asm-generic O_TMPFILE (__O_TMPFILE | O_DIRECTORY = 0o20200000). */
  TMPFILE: 0o20200000,
} as const;

// ── Lock constants (Tlock / Tgetlock) ────────────────────────────────────

export const P9_LOCK_TYPE = {
  RDLCK: 0,
  WRLCK: 1,
  UNLCK: 2,
} as const;

export const P9_LOCK_FLAGS = {
  BLOCK: 1,
  RECLAIM: 2,
} as const;

export const P9_LOCK_STATUS = {
  SUCCESS: 0,
  BLOCKED: 1,
  ERROR: 2,
  GRACE: 3,
} as const;

// ── unlinkat / xattr flags ───────────────────────────────────────────────

export const P9_AT_REMOVEDIR = 0x200;
export const P9_XATTR_CREATE = 1;
export const P9_XATTR_REPLACE = 2;

// ── Wire structures ──────────────────────────────────────────────────────

export interface P9Qid {
  type: number;
  version: number;
  path: number;
}

export interface P9Dirent {
  qid: P9Qid;
  offset: number;
  type: number;
  name: string;
}

export interface Tversion {
  type: typeof P9.Tversion;
  tag?: number;
  msize: number;
  version: string;
}
export interface Rversion {
  type: typeof P9.Rversion;
  tag?: number;
  msize: number;
  version: string;
}
export interface Tauth {
  type: typeof P9.Tauth;
  tag?: number;
  afid: number;
  uname: string;
  aname: string;
  n_uname: number;
}
export interface Rauth {
  type: typeof P9.Rauth;
  tag?: number;
  aqid: P9Qid;
}
export interface Tattach {
  type: typeof P9.Tattach;
  tag?: number;
  fid: number;
  afid: number;
  uname: string;
  aname: string;
  n_uname: number;
}
export interface Rattach {
  type: typeof P9.Rattach;
  tag?: number;
  qid: P9Qid;
}
export interface Rlerror {
  type: typeof P9.Rlerror;
  tag?: number;
  ecode: number;
}
export interface Tstatfs {
  type: typeof P9.Tstatfs;
  tag?: number;
  fid: number;
}
export interface Rstatfs {
  type: typeof P9.Rstatfs;
  tag?: number;
  fstype: number;
  bsize: number;
  blocks: number;
  bfree: number;
  bavail: number;
  files: number;
  ffree: number;
  fsid: number;
  namelen: number;
}
export interface Tlopen {
  type: typeof P9.Tlopen;
  tag?: number;
  fid: number;
  flags: number;
}
export interface Rlopen {
  type: typeof P9.Rlopen;
  tag?: number;
  qid: P9Qid;
  iounit: number;
}
export interface Tlcreate {
  type: typeof P9.Tlcreate;
  tag?: number;
  fid: number;
  name: string;
  flags: number;
  mode: number;
  gid: number;
}
export interface Rlcreate {
  type: typeof P9.Rlcreate;
  tag?: number;
  qid: P9Qid;
  iounit: number;
}
export interface Tsymlink {
  type: typeof P9.Tsymlink;
  tag?: number;
  fid: number;
  name: string;
  symtgt: string;
  gid: number;
}
export interface Rsymlink {
  type: typeof P9.Rsymlink;
  tag?: number;
  qid: P9Qid;
}
export interface Tmknod {
  type: typeof P9.Tmknod;
  tag?: number;
  dfid: number;
  name: string;
  mode: number;
  major: number;
  minor: number;
  gid: number;
}
export interface Rmknod {
  type: typeof P9.Rmknod;
  tag?: number;
  qid: P9Qid;
}
export interface Trename {
  type: typeof P9.Trename;
  tag?: number;
  fid: number;
  dfid: number;
  name: string;
}
export interface Rrename {
  type: typeof P9.Rrename;
  tag?: number;
}
export interface Treadlink {
  type: typeof P9.Treadlink;
  tag?: number;
  fid: number;
}
export interface Rreadlink {
  type: typeof P9.Rreadlink;
  tag?: number;
  target: string;
}
export interface Tgetattr {
  type: typeof P9.Tgetattr;
  tag?: number;
  fid: number;
  request_mask: number;
}
export interface Rgetattr {
  type: typeof P9.Rgetattr;
  tag?: number;
  valid: number;
  qid: P9Qid;
  mode: number;
  uid: number;
  gid: number;
  nlink: number;
  rdev: number;
  size: number;
  blksize: number;
  blocks: number;
  atime_sec: number;
  atime_nsec: number;
  mtime_sec: number;
  mtime_nsec: number;
  ctime_sec: number;
  ctime_nsec: number;
  btime_sec: number;
  btime_nsec: number;
  gen: number;
  data_version: number;
}
export interface Tsetattr {
  type: typeof P9.Tsetattr;
  tag?: number;
  fid: number;
  valid: number;
  mode: number;
  uid: number;
  gid: number;
  size: number;
  atime_sec: number;
  atime_nsec: number;
  mtime_sec: number;
  mtime_nsec: number;
}
export interface Rsetattr {
  type: typeof P9.Rsetattr;
  tag?: number;
}
export interface Txattrwalk {
  type: typeof P9.Txattrwalk;
  tag?: number;
  fid: number;
  newfid: number;
  name: string;
}
export interface Rxattrwalk {
  type: typeof P9.Rxattrwalk;
  tag?: number;
  size: number;
}
export interface Txattrcreate {
  type: typeof P9.Txattrcreate;
  tag?: number;
  fid: number;
  name: string;
  attr_size: number;
  flags: number;
}
export interface Rxattrcreate {
  type: typeof P9.Rxattrcreate;
  tag?: number;
}
export interface Treaddir {
  type: typeof P9.Treaddir;
  tag?: number;
  fid: number;
  offset: number;
  count: number;
}
export interface Rreaddir {
  type: typeof P9.Rreaddir;
  tag?: number;
  data: Uint8Array;
}
export interface Tfsync {
  type: typeof P9.Tfsync;
  tag?: number;
  fid: number;
  datasync: number;
}
export interface Rfsync {
  type: typeof P9.Rfsync;
  tag?: number;
}
export interface Tlock {
  type: typeof P9.Tlock;
  tag?: number;
  fid: number;
  locktype: number;
  flags: number;
  start: number;
  length: number;
  proc_id: number;
  client_id: string;
}
export interface Rlock {
  type: typeof P9.Rlock;
  tag?: number;
  status: number;
}
export interface Tgetlock {
  type: typeof P9.Tgetlock;
  tag?: number;
  fid: number;
  locktype: number;
  start: number;
  length: number;
  proc_id: number;
  client_id: string;
}
export interface Rgetlock {
  type: typeof P9.Rgetlock;
  tag?: number;
  locktype: number;
  start: number;
  length: number;
  proc_id: number;
  client_id: string;
}
export interface Tlink {
  type: typeof P9.Tlink;
  tag?: number;
  dfid: number;
  fid: number;
  name: string;
}
export interface Rlink {
  type: typeof P9.Rlink;
  tag?: number;
}
export interface Tmkdir {
  type: typeof P9.Tmkdir;
  tag?: number;
  dfid: number;
  name: string;
  mode: number;
  gid: number;
}
export interface Rmkdir {
  type: typeof P9.Rmkdir;
  tag?: number;
  qid: P9Qid;
}
export interface Trenameat {
  type: typeof P9.Trenameat;
  tag?: number;
  olddirfid: number;
  oldname: string;
  newdirfid: number;
  newname: string;
}
export interface Rrenameat {
  type: typeof P9.Rrenameat;
  tag?: number;
}
export interface Tunlinkat {
  type: typeof P9.Tunlinkat;
  tag?: number;
  dirfid: number;
  name: string;
  flags: number;
}
export interface Runlinkat {
  type: typeof P9.Runlinkat;
  tag?: number;
}
export interface Tflush {
  type: typeof P9.Tflush;
  tag?: number;
  oldtag: number;
}
export interface Rflush {
  type: typeof P9.Rflush;
  tag?: number;
}
export interface Twalk {
  type: typeof P9.Twalk;
  tag?: number;
  fid: number;
  newfid: number;
  wnames: string[];
}
export interface Rwalk {
  type: typeof P9.Rwalk;
  tag?: number;
  qids: P9Qid[];
}
export interface Tread {
  type: typeof P9.Tread;
  tag?: number;
  fid: number;
  offset: number;
  count: number;
}
export interface Rread {
  type: typeof P9.Rread;
  tag?: number;
  data: Uint8Array;
}
export interface Twrite {
  type: typeof P9.Twrite;
  tag?: number;
  fid: number;
  offset: number;
  data: Uint8Array;
}
export interface Rwrite {
  type: typeof P9.Rwrite;
  tag?: number;
  count: number;
}
export interface Tclunk {
  type: typeof P9.Tclunk;
  tag?: number;
  fid: number;
}
export interface Rclunk {
  type: typeof P9.Rclunk;
  tag?: number;
}
export interface Tremove {
  type: typeof P9.Tremove;
  tag?: number;
  fid: number;
}
export interface Rremove {
  type: typeof P9.Rremove;
  tag?: number;
}

export type P9Request =
  | Tversion
  | Tauth
  | Tattach
  | Tstatfs
  | Tlopen
  | Tlcreate
  | Tsymlink
  | Tmknod
  | Trename
  | Treadlink
  | Tgetattr
  | Tsetattr
  | Txattrwalk
  | Txattrcreate
  | Treaddir
  | Tfsync
  | Tlock
  | Tgetlock
  | Tlink
  | Tmkdir
  | Trenameat
  | Tunlinkat
  | Tflush
  | Twalk
  | Tread
  | Twrite
  | Tclunk
  | Tremove;

export type P9Reply =
  | Rversion
  | Rauth
  | Rattach
  | Rlerror
  | Rstatfs
  | Rlopen
  | Rlcreate
  | Rsymlink
  | Rmknod
  | Rrename
  | Rreadlink
  | Rgetattr
  | Rsetattr
  | Rxattrwalk
  | Rxattrcreate
  | Rreaddir
  | Rfsync
  | Rlock
  | Rgetlock
  | Rlink
  | Rmkdir
  | Rrenameat
  | Runlinkat
  | Rflush
  | Rwalk
  | Rread
  | Rwrite
  | Rclunk
  | Rremove;

export type P9Message = P9Request | P9Reply;

const enc = new TextEncoder();
const dec = new TextDecoder();

class Writer {
  buf: Uint8Array<ArrayBuffer>;
  view: DataView;
  pos = 0;

  constructor(initialCap = 128) {
    this.buf = new Uint8Array(initialCap);
    this.view = new DataView(this.buf.buffer);
  }

  ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.pos + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.view.setUint8(this.pos, v & 0xff);
    this.pos += 1;
  }

  u16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, v & 0xffff, true);
    this.pos += 2;
  }

  u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  u64(v: number | bigint): void {
    this.ensure(8);
    const val = typeof v === "bigint" ? v : BigInt(Math.max(0, Math.trunc(v)));
    this.view.setBigUint64(this.pos, val, true);
    this.pos += 8;
  }

  raw(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

  str(s: string): void {
    const encoded = enc.encode(s);
    this.u16(encoded.length);
    this.raw(encoded);
  }

  qid(q: P9Qid): void {
    this.u8(q.type);
    this.u32(q.version);
    this.u64(q.path);
  }

  data(b: Uint8Array): void {
    this.u32(b.length);
    this.raw(b);
  }

  wnames(names: readonly string[]): void {
    this.u16(names.length);
    for (const name of names) this.str(name);
  }

  qids(qids: readonly P9Qid[]): void {
    this.u16(qids.length);
    for (const q of qids) this.qid(q);
  }

  patchU32(offset: number, v: number): void {
    this.view.setUint32(offset, v >>> 0, true);
  }

  out(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.pos);
  }
}

class Reader {
  buf: Uint8Array;
  view: DataView;
  pos = 0;

  constructor(input: Uint8Array) {
    this.buf = input;
    this.view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  }

  #check(n: number): void {
    if (this.pos + n > this.buf.byteLength) {
      throw new RangeError("9p decode: truncated frame");
    }
  }

  u8(): number {
    this.#check(1);
    const v = this.view.getUint8(this.pos);
    this.pos += 1;
    return v;
  }

  u16(): number {
    this.#check(2);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32(): number {
    this.#check(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  u64(): number {
    this.#check(8);
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return Number(v);
  }

  raw(n: number): Uint8Array<ArrayBuffer> {
    this.#check(n);
    // Copy into an unshared Uint8Array so SharedArrayBuffer views are safe
    // for TextDecoder and Blob creation.
    const copy = new Uint8Array(n);
    copy.set(this.buf.subarray(this.pos, this.pos + n));
    this.pos += n;
    return copy;
  }

  str(): string {
    return dec.decode(this.raw(this.u16()));
  }

  qid(): P9Qid {
    return { type: this.u8(), version: this.u32(), path: this.u64() };
  }

  data(): Uint8Array<ArrayBuffer> {
    return this.raw(this.u32());
  }

  wnames(): string[] {
    const count = this.u16();
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(this.str());
    return out;
  }

  qids(): P9Qid[] {
    const count = this.u16();
    const out: P9Qid[] = [];
    for (let i = 0; i < count; i++) out.push(this.qid());
    return out;
  }
}

export function encodeP9(msg: P9Message): Uint8Array<ArrayBuffer> {
  const w = new Writer();
  w.u32(0);
  w.u8(msg.type);
  w.u16(msg.tag ?? 0);
  switch (msg.type) {
    case P9.Tversion:
    case P9.Rversion:
      w.u32(msg.msize);
      w.str(msg.version);
      break;
    case P9.Tauth:
      w.u32(msg.afid);
      w.str(msg.uname);
      w.str(msg.aname);
      w.u32(msg.n_uname);
      break;
    case P9.Rauth:
      w.qid(msg.aqid);
      break;
    case P9.Tattach:
      w.u32(msg.fid);
      w.u32(msg.afid);
      w.str(msg.uname);
      w.str(msg.aname);
      w.u32(msg.n_uname);
      break;
    case P9.Rattach:
      w.qid(msg.qid);
      break;
    case P9.Rlerror:
      w.u32(msg.ecode);
      break;
    case P9.Tstatfs:
      w.u32(msg.fid);
      break;
    case P9.Rstatfs:
      w.u32(msg.fstype);
      w.u32(msg.bsize);
      w.u64(msg.blocks);
      w.u64(msg.bfree);
      w.u64(msg.bavail);
      w.u64(msg.files);
      w.u64(msg.ffree);
      w.u64(msg.fsid);
      w.u32(msg.namelen);
      break;
    case P9.Tlopen:
      w.u32(msg.fid);
      w.u32(msg.flags);
      break;
    case P9.Rlopen:
    case P9.Rlcreate:
      w.qid(msg.qid);
      w.u32(msg.iounit);
      break;
    case P9.Tlcreate:
      w.u32(msg.fid);
      w.str(msg.name);
      w.u32(msg.flags);
      w.u32(msg.mode);
      w.u32(msg.gid);
      break;
    case P9.Tsymlink:
      w.u32(msg.fid);
      w.str(msg.name);
      w.str(msg.symtgt);
      w.u32(msg.gid);
      break;
    case P9.Rsymlink:
    case P9.Rmknod:
    case P9.Rmkdir:
      w.qid(msg.qid);
      break;
    case P9.Tmknod:
      w.u32(msg.dfid);
      w.str(msg.name);
      w.u32(msg.mode);
      w.u32(msg.major);
      w.u32(msg.minor);
      w.u32(msg.gid);
      break;
    case P9.Trename:
      w.u32(msg.fid);
      w.u32(msg.dfid);
      w.str(msg.name);
      break;
    case P9.Treadlink:
      w.u32(msg.fid);
      break;
    case P9.Rreadlink:
      w.str(msg.target);
      break;
    case P9.Tgetattr:
      w.u32(msg.fid);
      w.u64(msg.request_mask);
      break;
    case P9.Rgetattr:
      w.u64(msg.valid);
      w.qid(msg.qid);
      w.u32(msg.mode);
      w.u32(msg.uid);
      w.u32(msg.gid);
      w.u64(msg.nlink);
      w.u64(msg.rdev);
      w.u64(msg.size);
      w.u64(msg.blksize);
      w.u64(msg.blocks);
      w.u64(msg.atime_sec);
      w.u64(msg.atime_nsec);
      w.u64(msg.mtime_sec);
      w.u64(msg.mtime_nsec);
      w.u64(msg.ctime_sec);
      w.u64(msg.ctime_nsec);
      w.u64(msg.btime_sec);
      w.u64(msg.btime_nsec);
      w.u64(msg.gen);
      w.u64(msg.data_version);
      break;
    case P9.Tsetattr:
      w.u32(msg.fid);
      w.u32(msg.valid);
      w.u32(msg.mode);
      w.u32(msg.uid);
      w.u32(msg.gid);
      w.u64(msg.size);
      w.u64(msg.atime_sec);
      w.u64(msg.atime_nsec);
      w.u64(msg.mtime_sec);
      w.u64(msg.mtime_nsec);
      break;
    case P9.Txattrwalk:
      w.u32(msg.fid);
      w.u32(msg.newfid);
      w.str(msg.name);
      break;
    case P9.Rxattrwalk:
      w.u64(msg.size);
      break;
    case P9.Txattrcreate:
      w.u32(msg.fid);
      w.str(msg.name);
      w.u64(msg.attr_size);
      w.u32(msg.flags);
      break;
    case P9.Treaddir:
      w.u32(msg.fid);
      w.u64(msg.offset);
      w.u32(msg.count);
      break;
    case P9.Rreaddir:
    case P9.Rread:
      w.data(msg.data);
      break;
    case P9.Tfsync:
      w.u32(msg.fid);
      w.u32(msg.datasync);
      break;
    case P9.Tlock:
      w.u32(msg.fid);
      w.u8(msg.locktype);
      w.u32(msg.flags);
      w.u64(msg.start);
      w.u64(msg.length);
      w.u32(msg.proc_id);
      w.str(msg.client_id);
      break;
    case P9.Rlock:
      w.u8(msg.status);
      break;
    case P9.Tgetlock:
      w.u32(msg.fid);
      w.u8(msg.locktype);
      w.u64(msg.start);
      w.u64(msg.length);
      w.u32(msg.proc_id);
      w.str(msg.client_id);
      break;
    case P9.Rgetlock:
      w.u8(msg.locktype);
      w.u64(msg.start);
      w.u64(msg.length);
      w.u32(msg.proc_id);
      w.str(msg.client_id);
      break;
    case P9.Tlink:
      w.u32(msg.dfid);
      w.u32(msg.fid);
      w.str(msg.name);
      break;
    case P9.Tmkdir:
      w.u32(msg.dfid);
      w.str(msg.name);
      w.u32(msg.mode);
      w.u32(msg.gid);
      break;
    case P9.Trenameat:
      w.u32(msg.olddirfid);
      w.str(msg.oldname);
      w.u32(msg.newdirfid);
      w.str(msg.newname);
      break;
    case P9.Tunlinkat:
      w.u32(msg.dirfid);
      w.str(msg.name);
      w.u32(msg.flags);
      break;
    case P9.Tflush:
      w.u16(msg.oldtag);
      break;
    case P9.Twalk:
      w.u32(msg.fid);
      w.u32(msg.newfid);
      w.wnames(msg.wnames);
      break;
    case P9.Rwalk:
      w.qids(msg.qids);
      break;
    case P9.Tread:
      w.u32(msg.fid);
      w.u64(msg.offset);
      w.u32(msg.count);
      break;
    case P9.Twrite:
      w.u32(msg.fid);
      w.u64(msg.offset);
      w.data(msg.data);
      break;
    case P9.Rwrite:
      w.u32(msg.count);
      break;
    case P9.Tclunk:
    case P9.Tremove:
      w.u32(msg.fid);
      break;
    case P9.Rrename:
    case P9.Rsetattr:
    case P9.Rxattrcreate:
    case P9.Rfsync:
    case P9.Rlink:
    case P9.Rrenameat:
    case P9.Runlinkat:
    case P9.Rflush:
    case P9.Rclunk:
    case P9.Rremove:
      break;
  }
  w.patchU32(0, w.pos);
  return w.out();
}

export function decodeP9(input: Uint8Array): P9Message {
  const r = new Reader(input);
  const declaredSize = r.u32();
  if (declaredSize < 7 || declaredSize > input.byteLength) {
    throw new RangeError(`9p decode: invalid frame size ${String(declaredSize)}`);
  }
  const type = r.u8();
  const tag = r.u16();
  switch (type) {
    case P9.Tversion:
      return { type: P9.Tversion, tag, msize: r.u32(), version: r.str() };
    case P9.Rversion:
      return { type: P9.Rversion, tag, msize: r.u32(), version: r.str() };
    case P9.Tauth:
      return {
        type: P9.Tauth,
        tag,
        afid: r.u32(),
        uname: r.str(),
        aname: r.str(),
        n_uname: r.u32(),
      };
    case P9.Rauth:
      return { type: P9.Rauth, tag, aqid: r.qid() };
    case P9.Tattach:
      return {
        type: P9.Tattach,
        tag,
        fid: r.u32(),
        afid: r.u32(),
        uname: r.str(),
        aname: r.str(),
        n_uname: r.u32(),
      };
    case P9.Rattach:
      return { type: P9.Rattach, tag, qid: r.qid() };
    case P9.Rlerror:
      return { type: P9.Rlerror, tag, ecode: r.u32() };
    case P9.Tstatfs:
      return { type: P9.Tstatfs, tag, fid: r.u32() };
    case P9.Rstatfs:
      return {
        type: P9.Rstatfs,
        tag,
        fstype: r.u32(),
        bsize: r.u32(),
        blocks: r.u64(),
        bfree: r.u64(),
        bavail: r.u64(),
        files: r.u64(),
        ffree: r.u64(),
        fsid: r.u64(),
        namelen: r.u32(),
      };
    case P9.Tlopen:
      return { type: P9.Tlopen, tag, fid: r.u32(), flags: r.u32() };
    case P9.Rlopen:
      return { type: P9.Rlopen, tag, qid: r.qid(), iounit: r.u32() };
    case P9.Tlcreate:
      return {
        type: P9.Tlcreate,
        tag,
        fid: r.u32(),
        name: r.str(),
        flags: r.u32(),
        mode: r.u32(),
        gid: r.u32(),
      };
    case P9.Rlcreate:
      return { type: P9.Rlcreate, tag, qid: r.qid(), iounit: r.u32() };
    case P9.Tsymlink:
      return {
        type: P9.Tsymlink,
        tag,
        fid: r.u32(),
        name: r.str(),
        symtgt: r.str(),
        gid: r.u32(),
      };
    case P9.Rsymlink:
      return { type: P9.Rsymlink, tag, qid: r.qid() };
    case P9.Tmknod:
      return {
        type: P9.Tmknod,
        tag,
        dfid: r.u32(),
        name: r.str(),
        mode: r.u32(),
        major: r.u32(),
        minor: r.u32(),
        gid: r.u32(),
      };
    case P9.Rmknod:
      return { type: P9.Rmknod, tag, qid: r.qid() };
    case P9.Trename:
      return { type: P9.Trename, tag, fid: r.u32(), dfid: r.u32(), name: r.str() };
    case P9.Rrename:
      return { type: P9.Rrename, tag };
    case P9.Treadlink:
      return { type: P9.Treadlink, tag, fid: r.u32() };
    case P9.Rreadlink:
      return { type: P9.Rreadlink, tag, target: r.str() };
    case P9.Tgetattr:
      return { type: P9.Tgetattr, tag, fid: r.u32(), request_mask: r.u64() };
    case P9.Rgetattr:
      return {
        type: P9.Rgetattr,
        tag,
        valid: r.u64(),
        qid: r.qid(),
        mode: r.u32(),
        uid: r.u32(),
        gid: r.u32(),
        nlink: r.u64(),
        rdev: r.u64(),
        size: r.u64(),
        blksize: r.u64(),
        blocks: r.u64(),
        atime_sec: r.u64(),
        atime_nsec: r.u64(),
        mtime_sec: r.u64(),
        mtime_nsec: r.u64(),
        ctime_sec: r.u64(),
        ctime_nsec: r.u64(),
        btime_sec: r.u64(),
        btime_nsec: r.u64(),
        gen: r.u64(),
        data_version: r.u64(),
      };
    case P9.Tsetattr:
      return {
        type: P9.Tsetattr,
        tag,
        fid: r.u32(),
        valid: r.u32(),
        mode: r.u32(),
        uid: r.u32(),
        gid: r.u32(),
        size: r.u64(),
        atime_sec: r.u64(),
        atime_nsec: r.u64(),
        mtime_sec: r.u64(),
        mtime_nsec: r.u64(),
      };
    case P9.Rsetattr:
      return { type: P9.Rsetattr, tag };
    case P9.Txattrwalk:
      return { type: P9.Txattrwalk, tag, fid: r.u32(), newfid: r.u32(), name: r.str() };
    case P9.Rxattrwalk:
      return { type: P9.Rxattrwalk, tag, size: r.u64() };
    case P9.Txattrcreate:
      return {
        type: P9.Txattrcreate,
        tag,
        fid: r.u32(),
        name: r.str(),
        attr_size: r.u64(),
        flags: r.u32(),
      };
    case P9.Rxattrcreate:
      return { type: P9.Rxattrcreate, tag };
    case P9.Treaddir:
      return { type: P9.Treaddir, tag, fid: r.u32(), offset: r.u64(), count: r.u32() };
    case P9.Rreaddir:
      return { type: P9.Rreaddir, tag, data: r.data() };
    case P9.Tfsync:
      return { type: P9.Tfsync, tag, fid: r.u32(), datasync: r.u32() };
    case P9.Rfsync:
      return { type: P9.Rfsync, tag };
    case P9.Tlock:
      return {
        type: P9.Tlock,
        tag,
        fid: r.u32(),
        locktype: r.u8(),
        flags: r.u32(),
        start: r.u64(),
        length: r.u64(),
        proc_id: r.u32(),
        client_id: r.str(),
      };
    case P9.Rlock:
      return { type: P9.Rlock, tag, status: r.u8() };
    case P9.Tgetlock:
      return {
        type: P9.Tgetlock,
        tag,
        fid: r.u32(),
        locktype: r.u8(),
        start: r.u64(),
        length: r.u64(),
        proc_id: r.u32(),
        client_id: r.str(),
      };
    case P9.Rgetlock:
      return {
        type: P9.Rgetlock,
        tag,
        locktype: r.u8(),
        start: r.u64(),
        length: r.u64(),
        proc_id: r.u32(),
        client_id: r.str(),
      };
    case P9.Tlink:
      return { type: P9.Tlink, tag, dfid: r.u32(), fid: r.u32(), name: r.str() };
    case P9.Rlink:
      return { type: P9.Rlink, tag };
    case P9.Tmkdir:
      return { type: P9.Tmkdir, tag, dfid: r.u32(), name: r.str(), mode: r.u32(), gid: r.u32() };
    case P9.Rmkdir:
      return { type: P9.Rmkdir, tag, qid: r.qid() };
    case P9.Trenameat:
      return {
        type: P9.Trenameat,
        tag,
        olddirfid: r.u32(),
        oldname: r.str(),
        newdirfid: r.u32(),
        newname: r.str(),
      };
    case P9.Rrenameat:
      return { type: P9.Rrenameat, tag };
    case P9.Tunlinkat:
      return { type: P9.Tunlinkat, tag, dirfid: r.u32(), name: r.str(), flags: r.u32() };
    case P9.Runlinkat:
      return { type: P9.Runlinkat, tag };
    case P9.Tflush:
      return { type: P9.Tflush, tag, oldtag: r.u16() };
    case P9.Rflush:
      return { type: P9.Rflush, tag };
    case P9.Twalk:
      return { type: P9.Twalk, tag, fid: r.u32(), newfid: r.u32(), wnames: r.wnames() };
    case P9.Rwalk:
      return { type: P9.Rwalk, tag, qids: r.qids() };
    case P9.Tread:
      return { type: P9.Tread, tag, fid: r.u32(), offset: r.u64(), count: r.u32() };
    case P9.Rread:
      return { type: P9.Rread, tag, data: r.data() };
    case P9.Twrite:
      return { type: P9.Twrite, tag, fid: r.u32(), offset: r.u64(), data: r.data() };
    case P9.Rwrite:
      return { type: P9.Rwrite, tag, count: r.u32() };
    case P9.Tclunk:
      return { type: P9.Tclunk, tag, fid: r.u32() };
    case P9.Rclunk:
      return { type: P9.Rclunk, tag };
    case P9.Tremove:
      return { type: P9.Tremove, tag, fid: r.u32() };
    case P9.Rremove:
      return { type: P9.Rremove, tag };
    default:
      throw new Error(`9p decode: unknown message type ${String(type)}`);
  }
}

export function peekP9Tag(input: Uint8Array): number {
  if (input.byteLength < 7) return P9_NOTAG;
  return new DataView(input.buffer, input.byteOffset, input.byteLength).getUint16(5, true);
}

export function makeP9Qid(type: number, version: number, path: number): P9Qid {
  return { type, version, path };
}

export function packP9Dirent(entry: P9Dirent): Uint8Array<ArrayBuffer> {
  const w = new Writer(32 + entry.name.length);
  w.qid(entry.qid);
  w.u64(entry.offset);
  w.u8(entry.type);
  w.str(entry.name);
  return w.out();
}

export function unpackP9Dirents(data: Uint8Array): P9Dirent[] {
  const r = new Reader(data);
  const out: P9Dirent[] = [];
  while (r.pos < data.byteLength) {
    out.push({
      qid: r.qid(),
      offset: r.u64(),
      type: r.u8(),
      name: r.str(),
    });
  }
  return out;
}
