// Linux POSIX metadata schema and helpers for YoreFS records (#2562).
//
// Pure, headless, dependency-light: safe to import in workers, tests, and
// storage adapters without pulling in DOM or IndexedDB.
//
// A Linux guest root lives under /Home/Library/linux in YoreFS. Ordinary files
// and folders keep their standard YoreFS `type` ("file" / "folder" / "alias")
// so Filer and Yore apps display and edit them cleanly, while carrying a
// structured `posix` attribute bag holding everything 9P2000.L reports and
// mutates: uid, gid, full st_mode, nanosecond atime/mtime/ctime, link count,
// shared inode identity for hard links, device numbers (major/minor/rdev),
// FIFO/socket/device node kinds, and binary extended attributes (xattrs).

import { YoreError } from "../../../std/errors.ts";

// ── POSIX mode constants (Linux uapi/linux/stat.h) ───────────────────────

export const S_IFMT = 0o170000;
export const S_IFSOCK = 0o140000;
export const S_IFLNK = 0o120000;
export const S_IFREG = 0o100000;
export const S_IFBLK = 0o060000;
export const S_IFDIR = 0o040000;
export const S_IFCHR = 0o020000;
export const S_IFIFO = 0o010000;

export const S_ISUID = 0o4000;
export const S_ISGID = 0o2000;
export const S_ISVTX = 0o1000;
export const S_PERM_MASK = 0o7777;

export const POSIX_NAME_MAX = 255;

export type PosixNodeKind = "file" | "directory" | "symlink" | "fifo" | "socket" | "char" | "block";

export interface PosixTimespec {
  readonly sec: number;
  readonly nsec: number;
}

export interface LinuxPosixMeta {
  /** POSIX file kind. */
  readonly kind: PosixNodeKind;
  /** Full POSIX st_mode (S_IFMT | 0o7777 permissions). */
  readonly mode: number;
  /** Owner user id (uint32). */
  readonly uid: number;
  /** Owner group id (uint32). */
  readonly gid: number;
  /** Encoded Linux device number (0 for non-device nodes). */
  readonly rdev: number;
  /** Hard-link count (1 for ordinary unshared files, >=2 for hard links/dirs). */
  readonly nlink: number;
  /** Canonical shared inode id for hard links (defaults to the entry's own id). */
  readonly inodeId?: string;
  readonly atime: PosixTimespec;
  readonly mtime: PosixTimespec;
  readonly ctime: PosixTimespec;
  /** Extended attributes: attribute name → raw byte value. */
  readonly xattrs?: Readonly<Record<string, Uint8Array>>;
}

const enc = new TextEncoder();

// ── Linux makedev / major / minor (glibc / Linux new_encode_dev) ─────────

/** Encode a Linux device number from 32-bit major/minor components. */
export function linuxMakeDev(major: number, minor: number): number {
  const maj = BigInt(major >>> 0);
  const min = BigInt(minor >>> 0);
  const encoded =
    ((maj & 0xfffn) << 8n) | (min & 0xffn) | ((maj & ~0xfffn) << 32n) | ((min & ~0xffn) << 12n);
  return Number(encoded);
}

/** Decode the major device number from a Linux rdev. */
export function linuxDevMajor(rdev: number): number {
  const d = BigInt(Math.trunc(rdev));
  return Number(((d >> 8n) & 0xfffn) | ((d >> 32n) & ~0xfffn)) >>> 0;
}

/** Decode the minor device number from a Linux rdev. */
export function linuxDevMinor(rdev: number): number {
  const d = BigInt(Math.trunc(rdev));
  return Number((d & 0xffn) | ((d >> 12n) & ~0xffn)) >>> 0;
}

// ── Kind ↔ mode ↔ YoreFS record type conversions ─────────────────────────

export function modeTypeForKind(kind: PosixNodeKind): number {
  switch (kind) {
    case "directory":
      return S_IFDIR;
    case "symlink":
      return S_IFLNK;
    case "fifo":
      return S_IFIFO;
    case "socket":
      return S_IFSOCK;
    case "char":
      return S_IFCHR;
    case "block":
      return S_IFBLK;
    case "file":
      return S_IFREG;
  }
}

export function kindFromMode(mode: number): PosixNodeKind | null {
  switch (mode & S_IFMT) {
    case S_IFDIR:
      return "directory";
    case S_IFLNK:
      return "symlink";
    case S_IFIFO:
      return "fifo";
    case S_IFSOCK:
      return "socket";
    case S_IFCHR:
      return "char";
    case S_IFBLK:
      return "block";
    case S_IFREG:
      return "file";
    default:
      return null;
  }
}

/** Map a POSIX node kind to the YoreFS `type` field so Filer displays
 *  ordinary files, folders, and symlinks cleanly without special cases. */
export function posixKindToRecordType(kind: PosixNodeKind): "folder" | "alias" | "file" {
  if (kind === "directory") return "folder";
  if (kind === "symlink") return "alias";
  return "file";
}

export function isSpecialPosixKind(kind: PosixNodeKind): boolean {
  return kind === "fifo" || kind === "socket" || kind === "char" || kind === "block";
}

export function isDevicePosixKind(kind: PosixNodeKind): boolean {
  return kind === "char" || kind === "block";
}

export function defaultPermForKind(kind: PosixNodeKind): number {
  if (kind === "directory") return 0o755;
  if (kind === "symlink") return 0o777;
  return 0o644;
}

// ── Timestamps ───────────────────────────────────────────────────────────

export function timespecFromMs(ms: number): PosixTimespec {
  const safe = Number.isFinite(ms) ? ms : 0;
  const sec = Math.floor(safe / 1000);
  const remMs = safe - sec * 1000;
  const nsec = Math.max(0, Math.min(999_999_999, Math.round(remMs * 1_000_000)));
  return { sec, nsec };
}

export function msFromTimespec(ts: PosixTimespec): number {
  return ts.sec * 1000 + Math.floor(ts.nsec / 1_000_000);
}

// ── Name validation ──────────────────────────────────────────────────────

/**
 * Validate one POSIX filename component: case-sensitive, any UTF-8 bytes
 * except `/` and NUL (`\0`), non-empty, not `.` or `..`, and <= 255 bytes.
 */
export function validatePosixName(name: string): void {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\0")
  ) {
    throw new YoreError(`EINVAL: invalid POSIX filename: ${JSON.stringify(name)}`, "EINVAL");
  }
  if (enc.encode(name).byteLength > POSIX_NAME_MAX) {
    throw new YoreError(
      `ENAMETOOLONG: filename exceeds ${String(POSIX_NAME_MAX)} bytes`,
      "ENAMETOOLONG",
    );
  }
}

/** Validate a userFS entry name segment (rejects NUL, slash, empty, dot segments). */
export function validateEntryName(name: string): void {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\0")
  ) {
    throw new YoreError(`EINVAL: invalid entry name: ${JSON.stringify(name)}`, "EINVAL");
  }
}

// ── Construction, cloning, equality, normalization ───────────────────────

function cloneXattrs(
  xattrs: Readonly<Record<string, Uint8Array>> | undefined,
): Record<string, Uint8Array> | undefined {
  if (!xattrs) return undefined;
  const keys = Object.keys(xattrs);
  if (keys.length === 0) return undefined;
  const out: Record<string, Uint8Array> = {};
  for (const key of keys) {
    const val = xattrs[key];
    if (val instanceof Uint8Array) out[key] = val.slice();
  }
  return Object.keys(out).length ? out : undefined;
}

export function defaultPosixMeta(
  kind: PosixNodeKind,
  nowMs: number,
  overrides: Partial<Omit<LinuxPosixMeta, "kind">> = {},
): LinuxPosixMeta {
  const ts = timespecFromMs(nowMs);
  const perm =
    overrides.mode !== undefined ? overrides.mode & S_PERM_MASK : defaultPermForKind(kind);
  const xattrs = cloneXattrs(overrides.xattrs);
  return {
    kind,
    mode: modeTypeForKind(kind) | perm,
    uid: (overrides.uid ?? 0) >>> 0,
    gid: (overrides.gid ?? 0) >>> 0,
    rdev: isDevicePosixKind(kind) ? (overrides.rdev ?? 0) : 0,
    nlink: overrides.nlink ?? (kind === "directory" ? 2 : 1),
    ...(overrides.inodeId ? { inodeId: overrides.inodeId } : {}),
    atime: overrides.atime ? { sec: overrides.atime.sec, nsec: overrides.atime.nsec } : ts,
    mtime: overrides.mtime ? { sec: overrides.mtime.sec, nsec: overrides.mtime.nsec } : ts,
    ctime: overrides.ctime ? { sec: overrides.ctime.sec, nsec: overrides.ctime.nsec } : ts,
    ...(xattrs ? { xattrs } : {}),
  };
}

export function clonePosixMeta(meta: LinuxPosixMeta): LinuxPosixMeta {
  const xattrs = cloneXattrs(meta.xattrs);
  return {
    kind: meta.kind,
    mode: meta.mode,
    uid: meta.uid,
    gid: meta.gid,
    rdev: meta.rdev,
    nlink: meta.nlink,
    ...(meta.inodeId !== undefined ? { inodeId: meta.inodeId } : {}),
    atime: { sec: meta.atime.sec, nsec: meta.atime.nsec },
    mtime: { sec: meta.mtime.sec, nsec: meta.mtime.nsec },
    ctime: { sec: meta.ctime.sec, nsec: meta.ctime.nsec },
    ...(xattrs ? { xattrs } : {}),
  };
}

export function equalUint8Arrays(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function equalPosixMeta(
  a: LinuxPosixMeta | undefined,
  b: LinuxPosixMeta | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.kind !== b.kind ||
    a.mode !== b.mode ||
    a.uid !== b.uid ||
    a.gid !== b.gid ||
    a.rdev !== b.rdev ||
    a.nlink !== b.nlink ||
    a.inodeId !== b.inodeId ||
    a.atime.sec !== b.atime.sec ||
    a.atime.nsec !== b.atime.nsec ||
    a.mtime.sec !== b.mtime.sec ||
    a.mtime.nsec !== b.mtime.nsec ||
    a.ctime.sec !== b.ctime.sec ||
    a.ctime.nsec !== b.ctime.nsec
  ) {
    return false;
  }
  const ax = a.xattrs ?? {};
  const bx = b.xattrs ?? {};
  const ak = Object.keys(ax);
  const bk = Object.keys(bx);
  if (ak.length !== bk.length) return false;
  for (const key of ak) {
    const av = ax[key];
    const bv = bx[key];
    if (!(av instanceof Uint8Array) || !(bv instanceof Uint8Array) || !equalUint8Arrays(av, bv)) {
      return false;
    }
  }
  return true;
}

function isTimespec(v: unknown): v is PosixTimespec {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as { sec?: unknown }).sec === "number" &&
    typeof (v as { nsec?: unknown }).nsec === "number"
  );
}

/** Extract or synthesize normalized POSIX metadata from any YoreFS record/attrs bag. */
export function posixMetaFromRecord(
  record: {
    readonly id?: string;
    readonly type?: string;
    readonly modifiedAt?: number;
    readonly posix?: unknown;
  },
  fallbackKind?: PosixNodeKind,
): LinuxPosixMeta {
  const inferredKind: PosixNodeKind =
    fallbackKind ??
    (record.type === "folder" ? "directory" : record.type === "alias" ? "symlink" : "file");
  const modMs = typeof record.modifiedAt === "number" ? record.modifiedAt : 0;
  const raw = record.posix;
  if (typeof raw !== "object" || raw === null) {
    return defaultPosixMeta(inferredKind, modMs, record.id ? { inodeId: record.id } : {});
  }
  const r = raw as Record<string, unknown>;
  const rawKind =
    r.kind === "file" ||
    r.kind === "directory" ||
    r.kind === "symlink" ||
    r.kind === "fifo" ||
    r.kind === "socket" ||
    r.kind === "char" ||
    r.kind === "block"
      ? r.kind
      : typeof r.mode === "number"
        ? (kindFromMode(r.mode) ?? inferredKind)
        : inferredKind;
  const ts = timespecFromMs(modMs);
  const rawXattrs = r.xattrs;
  let xattrs: Record<string, Uint8Array> | undefined;
  if (typeof rawXattrs === "object" && rawXattrs !== null) {
    const parsed: Record<string, Uint8Array> = {};
    for (const [k, v] of Object.entries(rawXattrs)) {
      if (v instanceof Uint8Array) parsed[k] = v.slice();
      else if (ArrayBuffer.isView(v))
        parsed[k] = new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
    }
    if (Object.keys(parsed).length) xattrs = parsed;
  }
  return defaultPosixMeta(rawKind, modMs, {
    mode: typeof r.mode === "number" ? r.mode : undefined,
    uid: typeof r.uid === "number" ? r.uid : 0,
    gid: typeof r.gid === "number" ? r.gid : 0,
    rdev: typeof r.rdev === "number" ? r.rdev : 0,
    nlink: typeof r.nlink === "number" && r.nlink >= 0 ? Math.trunc(r.nlink) : undefined,
    inodeId: typeof r.inodeId === "string" && r.inodeId ? r.inodeId : record.id,
    atime: isTimespec(r.atime) ? r.atime : ts,
    mtime: isTimespec(r.mtime) ? r.mtime : ts,
    ctime: isTimespec(r.ctime) ? r.ctime : ts,
    xattrs,
  });
}
