// The real-file calls a ScriptC executable takes from its static C shim
// (real-files/real-files.c, bound by real-files/ffi.json): Yore attributes
// over the shared core (sdk/platform/native/real-file-attributes-core.ts),
// and where an inode is now. macOS only, as ScriptC's packaged apps are.
import type { RealFileAttributes } from "../../../sdk/platform/real-files.ts";
import {
  errnoName,
  realFileAttributes,
} from "../../../sdk/platform/native/real-file-attributes-core.ts";

declare function yxattrErrno(): number;
declare function yxattrGet(path: string, name: string, out: Uint8Array): number;
declare function yxattrSet(path: string, name: string, value: Uint8Array): number;
declare function yxattrRemove(path: string, name: string): number;
declare function yxattrList(path: string, out: Uint8Array): number;
declare function yfilePathOfInode(device: number, inode: number, out: Uint8Array): number;

const EMPTY = new Uint8Array(0);

/** Yore attributes through the executable's static shim. */
export function scriptcRealFileAttributes(): RealFileAttributes {
  return realFileAttributes(
    {
      get: (path, name, value) => yxattrGet(path, name, value ?? EMPTY),
      set: (path, name, value) => yxattrSet(path, name, value),
      remove: (path, name) => yxattrRemove(path, name),
      list: (path, names) => yxattrList(path, names ?? EMPTY),
      errno: () => errnoName("darwin", yxattrErrno()),
    },
    "darwin",
  );
}

/** MAXPATHLEN on macOS. */
const MAX_PATH = 1024;

/** Where the inode is now, or null when it has no path (macInodePath's
 *  answer, without realpath: ScriptC's does not resolve /.vol). */
export function scriptcInodePath(device: number, inode: number): Promise<string | null> {
  const out = new Uint8Array(MAX_PATH);
  const length = yfilePathOfInode(device, inode, out);
  if (length >= 0) return Promise.resolve(new TextDecoder().decode(out.subarray(0, length)));
  const code = errnoName("darwin", yxattrErrno());
  // A file the user cannot read has no path this way either (as Bun's
  // realpath route).
  if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM")
    return Promise.resolve(null);
  return Promise.reject(
    Object.assign(new Error(`${code}: no path for inode ${String(inode)}`), { code }),
  );
}
