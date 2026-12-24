// Renaming a real file only where nothing has the new name yet, as one step
// of the kernel's: `renameat2(RENAME_NOREPLACE)` on Linux and
// `renamex_np(RENAME_EXCL)` on macOS, through bun:ffi.
//
// Bun only, like real-file-attributes.ts: injected into
// bunRealFileOperations by a Bun host, never imported by it. A host without
// it, or a volume that cannot do it, claims the name first
// (real-file-move.ts). And two items that take each other's name, in one step
// too: `RENAME_EXCHANGE` and `RENAME_SWAP`.

// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { errnoName } from "./real-file-attributes-core.ts";
import type { Exchange, RenameNew } from "./real-file-move.ts";

type Native = (...args: unknown[]) => number | bigint | null;
const dlopen = runtimeFFI.dlopen as unknown as (
  path: string,
  symbols: Record<string, { args: readonly string[]; returns: string }>,
) => { symbols: Record<string, Native> };
const readI32 = runtimeFFI.read.i32 as unknown as (pointer: unknown, offset: number) => number;

const cString = (text: string) => new TextEncoder().encode(`${text}\0`);

/** The host's rename that replaces nothing, or null on a host without one. */
export const bunRenameNew = (platform: string = process.platform): RenameNew | null =>
  renameAs(platform, { linux: 1 /* RENAME_NOREPLACE */, darwin: 4 /* RENAME_EXCL */ });

/** The host's exchange of two items' names, or null on a host without one. */
export const bunExchange = (platform: string = process.platform): Exchange | null =>
  renameAs(platform, { linux: 2 /* RENAME_EXCHANGE */, darwin: 2 /* RENAME_SWAP */ });

function renameAs(
  platform: string,
  flag: { readonly linux: number; readonly darwin: number },
): ((from: string, to: string) => string | null) | null {
  const AT_FDCWD = -100;
  try {
    if (platform === "linux") {
      const lib = dlopen("libc.so.6", {
        renameat2: { args: ["i32", "buffer", "i32", "buffer", "u32"], returns: "i32" },
        __errno_location: { args: [], returns: "ptr" },
      }).symbols;
      return (from, to) =>
        lib.renameat2?.(AT_FDCWD, cString(from), AT_FDCWD, cString(to), flag.linux) === 0
          ? null
          : errnoName(platform, readI32(lib.__errno_location?.(), 0));
    }
    if (platform === "darwin") {
      const lib = dlopen("/usr/lib/libSystem.B.dylib", {
        renamex_np: { args: ["buffer", "buffer", "u32"], returns: "i32" },
        __error: { args: [], returns: "ptr" },
      }).symbols;
      return (from, to) =>
        lib.renamex_np?.(cString(from), cString(to), flag.darwin) === 0
          ? null
          : errnoName(platform, readI32(lib.__error?.(), 0));
    }
  } catch {
    // A C library that has not got it.
  }
  return null;
}
