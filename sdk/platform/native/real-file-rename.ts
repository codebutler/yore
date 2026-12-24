// Renaming a real file only where nothing has the new name yet, as one step
// of the kernel's: `renameat2(RENAME_NOREPLACE)` on Linux and
// `renamex_np(RENAME_EXCL)` on macOS, through bun:ffi.
//
// Bun only, like real-file-attributes.ts: injected into
// bunRealFileOperations by a Bun host, never imported by it. A host without
// it, or a volume that cannot do it, claims the name first
// (real-file-move.ts).

// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { errnoName } from "./real-file-attributes-core.ts";
import type { RenameNew } from "./real-file-move.ts";

type Native = (...args: unknown[]) => number | bigint | null;
const dlopen = runtimeFFI.dlopen as unknown as (
  path: string,
  symbols: Record<string, { args: readonly string[]; returns: string }>,
) => { symbols: Record<string, Native> };
const readI32 = runtimeFFI.read.i32 as unknown as (pointer: unknown, offset: number) => number;

const cString = (text: string) => new TextEncoder().encode(`${text}\0`);

/** The host's rename that replaces nothing, or null on a host without one. */
export function bunRenameNew(platform: string = process.platform): RenameNew | null {
  const AT_FDCWD = -100;
  const RENAME_NOREPLACE = 1;
  const RENAME_EXCL = 4;
  try {
    if (platform === "linux") {
      const lib = dlopen("libc.so.6", {
        renameat2: { args: ["i32", "buffer", "i32", "buffer", "u32"], returns: "i32" },
        __errno_location: { args: [], returns: "ptr" },
      }).symbols;
      return (from, to) =>
        lib.renameat2?.(AT_FDCWD, cString(from), AT_FDCWD, cString(to), RENAME_NOREPLACE) === 0
          ? null
          : errnoName(platform, readI32(lib.__errno_location?.(), 0));
    }
    if (platform === "darwin") {
      const lib = dlopen("/usr/lib/libSystem.B.dylib", {
        renamex_np: { args: ["buffer", "buffer", "u32"], returns: "i32" },
        __error: { args: [], returns: "ptr" },
      }).symbols;
      return (from, to) =>
        lib.renamex_np?.(cString(from), cString(to), RENAME_EXCL) === 0
          ? null
          : errnoName(platform, readI32(lib.__error?.(), 0));
    }
  } catch {
    // A C library that has not got it.
  }
  return null;
}
