// VFS ↔ Emscripten FS bridge — the shared service wasm apps use to see
// Yore's files (#201).
//
//  1. Read-only one-shot import (DOOM WADs, bundled assets):
//     `readVfsTree(vfsPath, { ensure, filter })` walks a VFS folder
//     into [{ path, bytes }] *before* the wasm boots (preRun can't
//     await), then `writeTree(FS, fsRoot, files)` writes them into
//     MEMFS synchronously inside preRun. Import is bytes-into-MEMFS,
//     so a big folder costs that much wasm memory — fine for DOS-era
//     data sizes, don't point it at a movie library.
//
//  2. Live synchronous VFS backing (`vfsSyncBacking`, `routeByTopSegment`):
//     re-exported below for worker-hosted guests that mount `VFSFS`
//     (see `sdk/lib/emscripten-vfs-fs.ts` and `docs/vfs-sync-api-plan.md`).
//
// Conventions:
//  - VFS writability rules are the VFS's: writes only succeed under /Home
//    (anything else throws EROFS).
//  - Bytes are always read via vfs.readBlob — never raw record fields.

import { readBlob, list, stat, mkdir } from "../system/files.ts";
import { parentDirs } from "./wasm-fs/internal/paths.ts";
import type { EmscriptenFS } from "./emscripten/internal/emscripten-types.ts";

type TreeFile = { path: string; bytes: Uint8Array };
// Shape of an entry returned by vfs/index.js's list() — that module's own
// inferred types are looser (optional/any fields), so this is the minimal
// structural view readVfsTree actually touches (path/name for tree-walking,
// type to tell folder from file).
type VfsListEntry = { type: string; name: string; path: string; linkTarget?: unknown };

// vfs/index.ts's inferred mkdir signature takes `opts` as required (it's
// optional at runtime). Retype locally until that module's own conversion
// lands.
const vfsMkdir = mkdir as unknown as (path: string) => Promise<unknown>;

// mkdir -p for a VFS folder path (each segment statted, created when
// missing). Mutations only succeed under /Home — the VFS throws EROFS
// elsewhere, which we let propagate.
export async function ensureVfsDir(path: string) {
  const parts = (path || "").split("/").filter(Boolean);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    const e = await stat(cur).catch(() => null);
    if (!e) await vfsMkdir(cur);
  }
}

/**
 * Recursively read a VFS folder into [{ path, bytes }] (paths relative
 * to `vfsPath`, folders implied by file paths). Unreadable entries are
 * skipped. With `ensure`, the folder is created when missing (so apps
 * can advertise their drop folder on first launch); without it a
 * missing folder just yields [].
 * @param {string} vfsPath
 * @param {{ ensure?: boolean, filter?: (rel: string, entry: VfsListEntry) => boolean }} [opts]
 * @returns {Promise<TreeFile[]>}
 */
export async function readVfsTree(
  vfsPath: string,
  {
    ensure = false,
    filter = null,
  }: { ensure?: boolean; filter?: ((rel: string, entry: VfsListEntry) => boolean) | null } = {},
): Promise<TreeFile[]> {
  if (ensure) await ensureVfsDir(vfsPath);
  /** @type {TreeFile[]} */
  const files: TreeFile[] = [];
  const walk = async (dir: string, prefix: string) => {
    let entries: VfsListEntry[] = [];
    try {
      entries = (await list(dir)) as VfsListEntry[];
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = prefix ? prefix + "/" + e.name : e.name;
      if (e.type === "folder") {
        // (Not through a link, which may lead back up.)
        if (!e.linkTarget) await walk(e.path, rel);
      } else {
        if (filter && !filter(rel, e)) continue;
        try {
          const blob = await readBlob(e.path);
          files.push({ path: rel, bytes: new Uint8Array(await blob.arrayBuffer()) });
        } catch {
          /* unreadable entry — skip */
        }
      }
    }
  };
  await walk(vfsPath, "");
  return files;
}

// mkdir -p inside a live emscripten FS for an absolute dir path.
function fsMkdirp(FS: EmscriptenFS, abs: string) {
  let cur = "";
  for (const seg of abs.split("/")) {
    if (!seg) continue;
    cur += "/" + seg;
    try {
      FS.mkdir(cur);
    } catch {
      /* exists */
    }
  }
}

/**
 * Synchronously write a readVfsTree() result into an emscripten FS
 * under `fsRoot`. Safe inside preRun (no awaits) — fetch the tree
 * first, write it the moment the FS exists.
 * @param {EmscriptenFS} FS
 * @param {string} fsRoot absolute wasm path, e.g. "/vfs"
 * @param {TreeFile[]} files
 */
export function writeTree(FS: EmscriptenFS, fsRoot: string, files: TreeFile[]) {
  const root = fsRoot === "/" ? "" : fsRoot.replace(/\/+$/, "");
  fsMkdirp(FS, root || "/");
  for (const f of files) {
    for (const dir of parentDirs(f.path)) fsMkdirp(FS, root + "/" + dir);
    FS.writeFile(root + "/" + f.path, f.bytes);
  }
}

// Also for programs, from the implementation:
export { vfsSyncBacking } from "./wasm-fs/internal/vfs-backing.ts";
export type { VfsBackingApi, VfsSyncBacking } from "./wasm-fs/internal/vfs-backing.ts";
export { routeByTopSegment } from "./wasm-fs/internal/route-backing.ts";
