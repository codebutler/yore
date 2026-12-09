// Yore attributes on real files (#2558) through libc with bun:ffi. The
// namespace, errno names and size negotiation are the shared core's
// (real-file-attributes-core.ts), which a ScriptC executable binds to its
// static C shim instead (scripts/native/scriptc/xattr.ts).
//
// errno is read right after each call (`__error()` on Darwin,
// `__errno_location()` on glibc) and becomes the error's `code`, so a caller
// can tell a volume without attributes (ENOTSUP) from permission, quota,
// size and I/O failures. Nothing is ever reported stored unless libc said so.
//
// Bun only: a scriptc executable has no dlopen, so this module is injected
// into bunRealFileOperations by a Bun host, never imported by it.

// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import type { RealFileAttributes } from "../real-files.ts";
import { errnoName, realFileAttributes, type AttributeCalls } from "./real-file-attributes-core.ts";

type Symbols = Record<string, { args: readonly string[]; returns: string }>;
type Native = (...args: unknown[]) => number | bigint | null;
const dlopen = runtimeFFI.dlopen as unknown as (
  path: string,
  symbols: Symbols,
) => { symbols: Record<string, Native> };
const readI32 = runtimeFFI.read.i32 as unknown as (pointer: unknown, offset: number) => number;
const pointerOf: (view: Uint8Array) => unknown = runtimeFFI.ptr;
/** A value argument: NULL asks libc for the size alone. */
const valuePointer = (view: Uint8Array | null) => (view?.length ? pointerOf(view) : null);

function cString(text: string): Uint8Array {
  return new TextEncoder().encode(`${text}\0`);
}

function errnoReader(read: () => unknown, platform: string) {
  return () => {
    const at = read();
    return errnoName(platform, at ? readI32(at, 0) : 0);
  };
}

function darwinCalls(): AttributeCalls {
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    getxattr: { args: ["buffer", "buffer", "ptr", "u64", "u32", "i32"], returns: "i64" },
    setxattr: { args: ["buffer", "buffer", "ptr", "u64", "u32", "i32"], returns: "i32" },
    removexattr: { args: ["buffer", "buffer", "i32"], returns: "i32" },
    listxattr: { args: ["buffer", "ptr", "u64", "i32"], returns: "i64" },
    __error: { args: [], returns: "ptr" },
  }).symbols;
  const call = (name: string, ...args: unknown[]) => Number(lib[name]?.(...args));
  return {
    get: (path, name, value) =>
      call("getxattr", cString(path), cString(name), valuePointer(value), value?.length ?? 0, 0, 0),
    set: (path, name, value) =>
      call("setxattr", cString(path), cString(name), valuePointer(value), value.length, 0, 0),
    remove: (path, name) => call("removexattr", cString(path), cString(name), 0),
    list: (path, names) =>
      call("listxattr", cString(path), valuePointer(names), names?.length ?? 0, 0),
    errno: errnoReader(() => lib.__error?.(), "darwin"),
  };
}

function linuxCalls(): AttributeCalls {
  const lib = dlopen("libc.so.6", {
    getxattr: { args: ["buffer", "buffer", "ptr", "u64"], returns: "i64" },
    setxattr: { args: ["buffer", "buffer", "ptr", "u64", "i32"], returns: "i32" },
    removexattr: { args: ["buffer", "buffer"], returns: "i32" },
    listxattr: { args: ["buffer", "ptr", "u64"], returns: "i64" },
    __errno_location: { args: [], returns: "ptr" },
  }).symbols;
  const call = (name: string, ...args: unknown[]) => Number(lib[name]?.(...args));
  return {
    get: (path, name, value) =>
      call("getxattr", cString(path), cString(name), valuePointer(value), value?.length ?? 0),
    set: (path, name, value) =>
      call("setxattr", cString(path), cString(name), valuePointer(value), value.length, 0),
    remove: (path, name) => call("removexattr", cString(path), cString(name)),
    list: (path, names) =>
      call("listxattr", cString(path), valuePointer(names), names?.length ?? 0),
    errno: errnoReader(() => lib.__errno_location?.(), "linux"),
  };
}

/** Yore attributes over the host's libc, or null on a host without them. */
export function bunRealFileAttributes(
  platform: string = process.platform,
): RealFileAttributes | null {
  let calls: AttributeCalls;
  try {
    if (platform === "darwin") calls = darwinCalls();
    else if (platform === "linux") calls = linuxCalls();
    else return null;
  } catch {
    return null;
  }
  return realFileAttributes(calls, platform);
}
