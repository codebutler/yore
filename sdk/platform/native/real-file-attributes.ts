// Yore attributes on real files (#2558): the host's extended attributes,
// through libc with bun:ffi, in Yore's own namespace. macOS names them
// `computer.yore.<name>`; Linux requires the `user.` namespace for
// unprivileged attributes, so there they are `user.computer.yore.<name>`.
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
import { stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promiseFrom } from "../../std/promise.ts";
import type { RealAttributeSupport, RealFileAttributes } from "../real-files.ts";

type Symbols = Record<string, { args: readonly string[]; returns: string }>;
type Native = (...args: unknown[]) => number | bigint | null;
const dlopen: (path: string, symbols: Symbols) => { symbols: Record<string, Native> } =
  runtimeFFI.dlopen;
const readI32: (pointer: unknown, offset: number) => number = runtimeFFI.read.i32;
const pointerOf: (view: Uint8Array) => unknown = runtimeFFI.ptr;
/** A value argument: NULL asks libc for the size alone. */
const valuePointer = (view: Uint8Array | null) => (view?.length ? pointerOf(view) : null);

const DARWIN_ERRNO: Record<number, string> = {
  1: "EPERM",
  2: "ENOENT",
  5: "EIO",
  7: "E2BIG",
  13: "EACCES",
  20: "ENOTDIR",
  28: "ENOSPC",
  30: "EROFS",
  34: "ERANGE",
  45: "ENOTSUP",
  63: "ENAMETOOLONG",
  69: "EDQUOT",
  93: "ENOATTR",
  102: "ENOTSUP",
};

const LINUX_ERRNO: Record<number, string> = {
  1: "EPERM",
  2: "ENOENT",
  5: "EIO",
  7: "E2BIG",
  13: "EACCES",
  20: "ENOTDIR",
  28: "ENOSPC",
  30: "EROFS",
  34: "ERANGE",
  36: "ENAMETOOLONG",
  61: "ENOATTR",
  95: "ENOTSUP",
  122: "EDQUOT",
};

function cString(text: string): Uint8Array {
  return new TextEncoder().encode(`${text}\0`);
}

interface Libc {
  getxattr(path: Uint8Array, name: Uint8Array, value: Uint8Array | null, size: number): number;
  setxattr(path: Uint8Array, name: Uint8Array, value: Uint8Array, size: number): number;
  removexattr(path: Uint8Array, name: Uint8Array): number;
  listxattr(path: Uint8Array, names: Uint8Array | null, size: number): number;
  errno(): string;
}

function errnoReader(read: () => unknown, table: Record<number, string>) {
  return () => {
    const at = read();
    const code = at ? readI32(at, 0) : 0;
    return table[code] ?? `E${String(code)}`;
  };
}

function darwinLibc(): Libc {
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    getxattr: { args: ["buffer", "buffer", "ptr", "u64", "u32", "i32"], returns: "i64" },
    setxattr: { args: ["buffer", "buffer", "ptr", "u64", "u32", "i32"], returns: "i32" },
    removexattr: { args: ["buffer", "buffer", "i32"], returns: "i32" },
    listxattr: { args: ["buffer", "ptr", "u64", "i32"], returns: "i64" },
    __error: { args: [], returns: "ptr" },
  }).symbols;
  const call = (name: string, ...args: unknown[]) => Number(lib[name]?.(...args));
  return {
    getxattr: (path, name, value, size) =>
      call("getxattr", path, name, valuePointer(value), size, 0, 0),
    setxattr: (path, name, value, size) =>
      call("setxattr", path, name, valuePointer(value), size, 0, 0),
    removexattr: (path, name) => call("removexattr", path, name, 0),
    listxattr: (path, names, size) => call("listxattr", path, valuePointer(names), size, 0),
    errno: errnoReader(() => lib.__error?.(), DARWIN_ERRNO),
  };
}

function linuxLibc(): Libc {
  const lib = dlopen("libc.so.6", {
    getxattr: { args: ["buffer", "buffer", "ptr", "u64"], returns: "i64" },
    setxattr: { args: ["buffer", "buffer", "ptr", "u64", "i32"], returns: "i32" },
    removexattr: { args: ["buffer", "buffer"], returns: "i32" },
    listxattr: { args: ["buffer", "ptr", "u64"], returns: "i64" },
    __errno_location: { args: [], returns: "ptr" },
  }).symbols;
  const call = (name: string, ...args: unknown[]) => Number(lib[name]?.(...args));
  return {
    getxattr: (path, name, value, size) => call("getxattr", path, name, valuePointer(value), size),
    setxattr: (path, name, value, size) =>
      call("setxattr", path, name, valuePointer(value), size, 0),
    removexattr: (path, name) => call("removexattr", path, name),
    listxattr: (path, names, size) => call("listxattr", path, valuePointer(names), size),
    errno: errnoReader(() => lib.__errno_location?.(), LINUX_ERRNO),
  };
}

function attributeError(code: string, op: string, path: string, name?: string): Error {
  const what = name ? `${op} ${name} on ${path}` : `${op} ${path}`;
  const error = new Error(`${code}: cannot ${what}`) as Error & { code: string };
  error.code = code;
  return error;
}

/** Yore attributes over the host's libc, or null on a host without them. */
export function bunRealFileAttributes(
  platform: string = process.platform,
): RealFileAttributes | null {
  let libc: Libc;
  try {
    if (platform === "darwin") libc = darwinLibc();
    else if (platform === "linux") libc = linuxLibc();
    else return null;
  } catch {
    return null;
  }
  const prefix = platform === "linux" ? "user.computer.yore." : "computer.yore.";
  const fullName = (name: string) => {
    if (!/^[a-z][a-z0-9.-]*$/.test(name)) throw new TypeError(`Bad attribute name: ${name}`);
    return prefix + name;
  };
  const probed = new Map<number, RealAttributeSupport>();
  let probes = 0;

  const attributes: RealFileAttributes = {
    async support(path) {
      const device = (await stat(path)).dev;
      const known = probed.get(device);
      if (known) return known;
      const info = await stat(path);
      const dir = info.isDirectory() ? path : dirname(path);
      const probe = join(dir, `.yore-attr-probe-${String(process.pid)}-${String(++probes)}`);
      try {
        await writeFile(probe, "", { flag: "wx" });
      } catch {
        return "unknown";
      }
      let result: RealAttributeSupport = "supported";
      try {
        const value = new Uint8Array([0x09, 0x00, 0x17, 0xff]);
        await attributes.set(probe, "probe", value);
        const back = await attributes.get(probe, "probe");
        if (!back || back.length !== 4 || back.some((byte, i) => byte !== value[i]))
          result = "unsupported";
        await attributes.remove(probe, "probe");
      } catch (error) {
        if ((error as { code?: string }).code !== "ENOTSUP") throw error;
        result = "unsupported";
      } finally {
        await unlink(probe).catch(() => undefined);
      }
      probed.set(device, result);
      return result;
    },
    get: (path, name) =>
      promiseFrom(() => {
        const p = cString(path);
        const n = cString(fullName(name));
        for (;;) {
          const size = libc.getxattr(p, n, null, 0);
          if (size < 0) {
            const code = libc.errno();
            if (code === "ENOATTR") return null;
            throw attributeError(code, "read attribute", path, name);
          }
          const value = new Uint8Array(size);
          const got = size ? libc.getxattr(p, n, value, size) : 0;
          if (got >= 0) return value.subarray(0, got);
          const code = libc.errno();
          if (code === "ERANGE") continue; // It grew between the two calls.
          if (code === "ENOATTR") return null;
          throw attributeError(code, "read attribute", path, name);
        }
      }),
    set: (path, name, value) =>
      promiseFrom(() => {
        const result = libc.setxattr(cString(path), cString(fullName(name)), value, value.length);
        if (result !== 0) throw attributeError(libc.errno(), "store attribute", path, name);
      }),
    remove: (path, name) =>
      promiseFrom(() => {
        if (libc.removexattr(cString(path), cString(fullName(name))) === 0) return;
        const code = libc.errno();
        if (code !== "ENOATTR") throw attributeError(code, "remove attribute", path, name);
      }),
    list: (path) =>
      promiseFrom(() => {
        const p = cString(path);
        for (;;) {
          const size = libc.listxattr(p, null, 0);
          if (size < 0) {
            const code = libc.errno();
            if (code === "ENOTSUP") return [];
            throw attributeError(code, "list attributes of", path);
          }
          if (size === 0) return [];
          const buffer = new Uint8Array(size);
          const got = libc.listxattr(p, buffer, size);
          if (got < 0) {
            const code = libc.errno();
            if (code === "ERANGE") continue;
            throw attributeError(code, "list attributes of", path);
          }
          return new TextDecoder()
            .decode(buffer.subarray(0, got))
            .split("\0")
            .filter((full) => full.startsWith(prefix))
            .map((full) => full.slice(prefix.length));
        }
      }),
  };
  return attributes;
}
