// Yore attributes on real files (#2558), whatever reaches the host's extended
// attribute calls: Bun through bun:ffi (real-file-attributes.ts) or a ScriptC
// executable through its static C shim (scripts/native/scriptc/xattr.ts).
// Both bind these four calls; the namespace, the errno names, the size
// negotiation and the support probe are this module's, so the two toolchains
// read and write the same attributes the same way.
//
// macOS names an attribute `computer.yore.<name>`; Linux requires the `user.`
// namespace for unprivileged attributes, so there it is
// `user.computer.yore.<name>`.
import { stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promiseFrom } from "../../std/promise.ts";
import type { RealAttributeSupport, RealFileAttributes } from "../real-files.ts";

/** A host's extended-attribute calls on full attribute names. Each returns
 *  what libc does (a size, or 0) or -1, after which `errno()` names the
 *  error. A null buffer asks for the size alone. */
export interface AttributeCalls {
  get(path: string, name: string, value: Uint8Array | null): number;
  set(path: string, name: string, value: Uint8Array): number;
  remove(path: string, name: string): number;
  list(path: string, names: Uint8Array | null): number;
  errno(): string;
}

const DARWIN_ERRNO: Record<number, string> = {
  1: "EPERM",
  2: "ENOENT",
  5: "EIO",
  7: "E2BIG",
  13: "EACCES",
  16: "EBUSY",
  17: "EEXIST",
  18: "EXDEV",
  20: "ENOTDIR",
  21: "EISDIR",
  22: "EINVAL",
  28: "ENOSPC",
  30: "EROFS",
  34: "ERANGE",
  45: "ENOTSUP",
  63: "ENAMETOOLONG",
  66: "ENOTEMPTY",
  69: "EDQUOT",
  78: "ENOSYS",
  93: "ENOATTR",
  102: "ENOTSUP",
};

const LINUX_ERRNO: Record<number, string> = {
  1: "EPERM",
  2: "ENOENT",
  5: "EIO",
  7: "E2BIG",
  13: "EACCES",
  16: "EBUSY",
  17: "EEXIST",
  18: "EXDEV",
  20: "ENOTDIR",
  21: "EISDIR",
  22: "EINVAL",
  28: "ENOSPC",
  30: "EROFS",
  34: "ERANGE",
  36: "ENAMETOOLONG",
  38: "ENOSYS",
  39: "ENOTEMPTY",
  61: "ENOATTR",
  95: "ENOTSUP",
  122: "EDQUOT",
};

/** The errno name of `code` on `platform` (`E<n>` when it has none here). */
export function errnoName(platform: string, code: number): string {
  const table = platform === "linux" ? LINUX_ERRNO : DARWIN_ERRNO;
  return table[code] ?? `E${String(code)}`;
}

function attributeError(code: string, op: string, path: string, name?: string): Error {
  const what = name ? `${op} ${name} on ${path}` : `${op} ${path}`;
  const error = new Error(`${code}: cannot ${what}`) as Error & { code: string };
  error.code = code;
  return error;
}

/** Yore attributes over `calls` on `platform` (darwin or linux). */
export function realFileAttributes(calls: AttributeCalls, platform: string): RealFileAttributes {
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
        const full = fullName(name);
        for (;;) {
          const size = calls.get(path, full, null);
          if (size < 0) {
            const code = calls.errno();
            if (code === "ENOATTR") return null;
            throw attributeError(code, "read attribute", path, name);
          }
          const value = new Uint8Array(size);
          const got = size ? calls.get(path, full, value) : 0;
          if (got >= 0) return value.subarray(0, got);
          const code = calls.errno();
          if (code === "ERANGE") continue; // It grew between the two calls.
          if (code === "ENOATTR") return null;
          throw attributeError(code, "read attribute", path, name);
        }
      }),
    set: (path, name, value) =>
      promiseFrom(() => {
        if (calls.set(path, fullName(name), value) !== 0)
          throw attributeError(calls.errno(), "store attribute", path, name);
      }),
    remove: (path, name) =>
      promiseFrom(() => {
        if (calls.remove(path, fullName(name)) === 0) return;
        const code = calls.errno();
        if (code !== "ENOATTR") throw attributeError(code, "remove attribute", path, name);
      }),
    list: (path) =>
      promiseFrom(() => {
        for (;;) {
          const size = calls.list(path, null);
          if (size < 0) {
            const code = calls.errno();
            if (code === "ENOTSUP") return [];
            throw attributeError(code, "list attributes of", path);
          }
          if (size === 0) return [];
          const buffer = new Uint8Array(size);
          const got = calls.list(path, buffer);
          if (got < 0) {
            const code = calls.errno();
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
