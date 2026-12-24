// What a file takes on its volume, and how much of that no other file shares:
// `getattrlist` on macOS (ATTR_CMNEXT_PRIVATESIZE), and on Linux the list of a
// file's extents (FIEMAP), each of which says whether it is shared. And the lock
// that macOS copies with a file, which goes.
//
// Bun only, like real-file-rename.ts.

// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import type { RealFileSpace } from "../real-file-clones.ts";

type Native = (...args: unknown[]) => number | bigint | null;
const dlopen = runtimeFFI.dlopen as unknown as (
  path: string,
  symbols: Record<string, { args: readonly string[]; returns: string }>,
) => { symbols: Record<string, Native> };

const ATTR_CMN_FLAGS = 0x40000;

export type FileSpaceOf = (path: string) => Promise<RealFileSpace | null>;

/** How the system says it; it says null where it does not. */
export function bunFileSpace(platform: string = process.platform): FileSpaceOf {
  try {
    if (platform === "darwin") return macSpace();
    if (platform === "linux") return linuxSpace();
  } catch {
    // A C library that has not got it.
  }
  return () => Promise.resolve(null);
}

/** Takes the user's lock off a file on macOS (`uchg`); null elsewhere, where a
 *  clone has none. */
export function bunFileUnlock(
  platform: string = process.platform,
): ((path: string) => void) | null {
  if (platform !== "darwin") return null;
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    chflags: { args: ["buffer", "u32"], returns: "i32" },
    getattrlist: { args: ["buffer", "buffer", "buffer", "u64", "u32"], returns: "i32" },
  }).symbols;
  const wanted = new DataView(new ArrayBuffer(24));
  wanted.setUint16(0, 5, true);
  wanted.setUint32(4, ATTR_CMN_FLAGS, true);
  const LOCKS = 0x2 | 0x4; // UF_IMMUTABLE, UF_APPEND
  return (path) => {
    const name = new TextEncoder().encode(`${path}\0`);
    // The answer's length, and the flags.
    const answer = new DataView(new ArrayBuffer(8));
    const failed = lib.getattrlist?.(
      name,
      new Uint8Array(wanted.buffer),
      new Uint8Array(answer.buffer),
      answer.byteLength,
      0,
    );
    if (failed !== 0 || answer.getUint32(0, true) < answer.byteLength)
      throw new Error(`cannot read the flags of ${path}`);
    const flags = answer.getUint32(4, true);
    // The others stay: without the one of a compressed file, it is empty.
    if (flags & LOCKS && lib.chflags?.(name, (flags & ~LOCKS) >>> 0) !== 0)
      throw new Error(`cannot unlock ${path}`);
  };
}

function macSpace(): FileSpaceOf {
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    getattrlist: { args: ["buffer", "buffer", "buffer", "u64", "u32"], returns: "i32" },
  }).symbols;
  // struct attrlist: five groups of attributes, and of the last, which is of
  // forks unless the option says otherwise, the bytes only this file has.
  const wanted = new DataView(new ArrayBuffer(24));
  wanted.setUint16(0, 5, true);
  wanted.setUint32(4, ATTR_CMN_FLAGS, true);
  wanted.setUint32(20, 0x8 /* ATTR_CMNEXT_PRIVATESIZE */, true);
  const EXTENDED = 0x20; // FSOPT_ATTR_CMN_EXTENDED
  const UF_COMPRESSED = 0x20;
  return async (path) => {
    const { size, blocks } = await stat(path);
    // The answer's length, the flags, and that number.
    const answer = new DataView(new ArrayBuffer(16));
    const failed = lib.getattrlist?.(
      new TextEncoder().encode(`${path}\0`),
      new Uint8Array(wanted.buffer),
      new Uint8Array(answer.buffer),
      answer.byteLength,
      EXTENDED,
    );
    if (failed !== 0 || answer.getUint32(0, true) < answer.byteLength) return null;
    // That number leaves out where a compressed file keeps what it holds, and
    // nothing says how much of that is shared: all of it counts.
    if (answer.getUint32(4, true) & UF_COMPRESSED) return { size, own: blocks * 512 };
    return { size, own: Number(answer.getBigInt64(8, true)) };
  };
}

/** The extents asked for at once: a file may have a million. */
const EXTENTS = 512;
/** How long a file is asked, in all. */
const ASK_MS = 2000;

function linuxSpace(): FileSpaceOf {
  const FS_IOC_FIEMAP = 0xc020660bn;
  const HEAD = 32;
  const EXTENT = 56;
  const LAST = 0x1;
  const SHARED = 0x2000;
  const lib = dlopen("libc.so.6", {
    ioctl: { args: ["i32", "u64", "buffer"], returns: "i32" },
  }).symbols;
  return async (path) => {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const { size } = await file.stat();
      const bytes = new Uint8Array(HEAD + EXTENT * EXTENTS);
      const map = new DataView(bytes.buffer);
      const until = performance.now() + ASK_MS;
      let own = 0;
      for (let at = 0n; ; ) {
        bytes.fill(0);
        map.setBigUint64(0, at, true);
        map.setBigUint64(8, 0xffff_ffff_ffff_ffffn - at, true);
        map.setUint32(24, EXTENTS, true);
        if (lib.ioctl?.(file.fd, FS_IOC_FIEMAP, bytes) !== 0) return null;
        const found = map.getUint32(20, true);
        let isLast = found === 0;
        for (let i = 0; i < found; i++) {
          const extent = HEAD + EXTENT * i;
          const length = map.getBigUint64(extent + 16, true);
          const flags = map.getUint32(extent + 40, true);
          if (!(flags & SHARED)) own += Number(length);
          if (flags & LAST) isLast = true;
          at = map.getBigUint64(extent, true) + length;
        }
        if (isLast) return { size, own };
        if (performance.now() > until) return null;
        // (The kernel answers on this thread.)
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      await file.close();
    }
  };
}
