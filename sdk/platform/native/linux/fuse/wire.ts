// FUSE's own words, as <linux/fuse.h> has them (7.31): what the file systems
// of ours that answer the kernel have in common.

/** What an error's `code` is to the kernel. */
const ERRNO: Readonly<Record<string, number>> = {
  EPERM: 1,
  ENOENT: 2,
  EINTR: 4,
  EIO: 5,
  EBADF: 9,
  EAGAIN: 11,
  EACCES: 13,
  EBUSY: 16,
  EEXIST: 17,
  EXDEV: 18,
  ENODEV: 19,
  ENOTDIR: 20,
  EISDIR: 21,
  EINVAL: 22,
  ETXTBSY: 26,
  EFBIG: 27,
  ETOOBIG: 27,
  ENOSPC: 28,
  EROFS: 30,
  ENAMETOOLONG: 36,
  ENOSYS: 38,
  ENOTEMPTY: 39,
  ELOOP: 40,
  EOVERFLOW: 75,
  EPROTONOSUPPORT: 93,
  ENOTSUP: 95,
  ENETUNREACH: 101,
  ECONNRESET: 104,
  ENOTCONN: 107,
  ETIMEDOUT: 110,
  ECONNREFUSED: 111,
  EHOSTUNREACH: 113,
  EOFFLINE: 113,
  ENOTFOUND: 113,
  EAI_AGAIN: 113,
  ESTALE: 116,
  EDQUOT: 122,
};

/** The number for `error`; one that says nothing the kernel knows is logged,
 *  and is an EIO. */
export function errnoOf(error: unknown): number {
  const code = (error as { code?: unknown } | null)?.code;
  const errno = typeof code === "string" ? ERRNO[code] : undefined;
  if (errno === undefined) console.warn("[fuse]", error);
  return errno ?? 5;
}

export const OP = {
  LOOKUP: 1,
  FORGET: 2,
  GETATTR: 3,
  SETATTR: 4,
  READLINK: 5,
  SYMLINK: 6,
  MKNOD: 8,
  MKDIR: 9,
  UNLINK: 10,
  RMDIR: 11,
  RENAME: 12,
  LINK: 13,
  OPEN: 14,
  READ: 15,
  WRITE: 16,
  STATFS: 17,
  RELEASE: 18,
  FSYNC: 20,
  SETXATTR: 21,
  GETXATTR: 22,
  LISTXATTR: 23,
  FLUSH: 25,
  INIT: 26,
  OPENDIR: 27,
  READDIR: 28,
  RELEASEDIR: 29,
  FSYNCDIR: 30,
  ACCESS: 34,
  CREATE: 35,
  INTERRUPT: 36,
  DESTROY: 38,
  BATCH_FORGET: 42,
  FALLOCATE: 43,
  RENAME2: 45,
  LSEEK: 46,
} as const;

export const IN_HEADER = 40;
const OUT_HEADER = 16;
export const ROOT = 1n;
/** The most one write carries; a request buffer holds that and its head. */
export const MOST_WRITTEN = 128 * 1024;
export const REQUEST_BYTES = MOST_WRITTEN + 4096;
export const O_ACCMODE = 3;
export const EMPTY = new Uint8Array(0);

const utf8 = new TextEncoder();
const text = new TextDecoder("utf-8", { fatal: true });

/** A name the kernel takes for an entry of a folder. (One with half of a
 *  letter would come back as another.) */
export const isName = (name: string): boolean =>
  name !== "" &&
  name !== "." &&
  name !== ".." &&
  !name.includes("/") &&
  !name.includes("\0") &&
  text.decode(utf8.encode(name)) === name &&
  utf8.encode(name).length <= 255;

export function cString(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  return text.decode(end < 0 ? bytes : bytes.subarray(0, end));
}

export function answerBytes(unique: bigint, error: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(OUT_HEADER + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, true);
  view.setInt32(4, -error, true);
  view.setBigUint64(8, unique, true);
  out.set(body, OUT_HEADER);
  return out;
}

export interface FuseServer {
  /** Answers one request as it was read; resolves once it is answered. */
  serve(request: Uint8Array): Promise<void>;
  /** Sees to what is still open or owed, for at most `within` ms. */
  finish(within: number): Promise<void>;
}
