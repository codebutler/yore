// VFS ↔ Emscripten FS bridge — the shared service every wasm app uses
// to see Yore's files (#201). Three layers, take what you need:
//
//  1. Read-only import (ScummVM game data, DOOM WADs):
//     `readVfsTree(vfsPath, { ensure, filter })` walks a VFS folder
//     into [{ path, bytes }] *before* the wasm boots (preRun can't
//     await), then `writeTree(FS, fsRoot, files)` writes them into
//     MEMFS synchronously inside preRun. Import is bytes-into-MEMFS,
//     so a big folder costs that much wasm memory — fine for DOS-era
//     data sizes, don't point it at a movie library.
//
//  2. `createFsBridge(FS, { sysDirs })` — suppression-aware mutation
//     ops on a live emscripten FS plus `installTracking(onChange)`,
//     which wires FS.trackingDelegate to report user-path mutations
//     as normalized FsChange events. Inbound ops run with tracking
//     suppressed so VFS-originated writes never echo back out.
//
//  3. `createVfsMirror({ vfsDir, bridge, … })` — the full two-way
//     live mirror (hoisted from DOSBox, see docs/dosbox-fs.md for why
//     it's a mirror and not a passthrough driver): outbound wasm
//     writes are coalesced + debounced into `vfs.write` under
//     `vfsDir` (so version history / trash semantics apply for free),
//     and a vfs.subscribe pushes external (Filer-side) changes into
//     the live FS. Echoes are suppressed in both directions.
//
// Conventions:
//  - VFS writability rules are the VFS's: point mirrors only at
//    folders under /Home (anything else throws EROFS on the write).
//  - Bytes are always read via vfs.readBlob — never raw record fields.
//  - Path mapping is per-app and should be documented at the call
//    site (e.g. ScummVM maps /Home/Games → /vfs inside the wasm;
//    DOSBox maps /Home/Library/dosbox → C:\).
//
// The pure helpers (path normalization, change coalescing) live in
// ./paths.js so they stay bun-testable; this module touches the VFS.

import {
  readBlob,
  list,
  stat,
  mkdir,
  write,
  remove,
  watch as vfsWatch,
  type FileWatch,
} from "../system/files.ts";
import {
  toRel,
  isUserPath,
  bytesEqual,
  createPendingOps,
  parentDirs,
  type FsChange,
} from "./wasm-fs/internal/paths.ts";
import type { EmscriptenFS } from "./emscripten/internal/emscripten-types.ts";

type TreeFile = { path: string; bytes: Uint8Array };
interface MirrorBridge {
  readFile(rel: string): Uint8Array | null;
  writeFile(rel: string, bytes: Uint8Array): void;
  mkdir(rel: string): void;
  removePath(rel: string): void;
  dirExists(rel: string): boolean;
}
// Shape of an entry returned by vfs/index.js's list() — that module's own
// inferred types are looser (optional/any fields), so this is the minimal
// structural view readVfsTree/the mirror actually touch (path/name for
// tree-walking, type to tell folder from file).
type VfsListEntry = { type: string; name: string; path: string };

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
        await walk(e.path, rel);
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

function rmrf(FS: EmscriptenFS, abs: string) {
  let st;
  try {
    st = FS.stat(abs);
  } catch {
    return; // already gone
  }
  if (FS.isDir(st.mode)) {
    for (const name of FS.readdir(abs)) {
      if (name === "." || name === "..") continue;
      rmrf(FS, abs + "/" + name);
    }
    FS.rmdir(abs);
  } else {
    FS.unlink(abs);
  }
}

/**
 * Suppression-aware ops on a live emscripten FS, rooted at the FS
 * root. `sysDirs` are top-level engine-owned virtual dirs whose
 * mutations are never user content (never reported by tracking).
 * All paths are FS-root-relative ("GAME/SAVE.DAT").
 * @param {EmscriptenFS} FS
 * @param {{ sysDirs?: Set<string> }} [opts]
 */
export function createFsBridge(
  FS: EmscriptenFS,
  { sysDirs = new Set() }: { sysDirs?: Set<string> } = {},
) {
  let suppressed = false;

  return {
    /**
     * Wire FS.trackingDelegate to forward user-path mutations as
     * FsChange events. Install AFTER seeding initial content so the
     * seed isn't echoed out. Inbound ops below run suppressed.
     * @param {(c: FsChange) => void} onChange
     */
    installTracking(onChange: (c: FsChange) => void) {
      const emit = (/** @type {FsChange} */ c: FsChange) => {
        if (suppressed) return; // change originated from the VFS side
        try {
          onChange(c);
        } catch (e) {
          console.warn("[wasm-fs] onChange:", e);
        }
      };
      const noop = () => {};
      FS.trackingDelegate = {
        onOpenFile: noop,
        onCloseFile: noop,
        onSeekFile: noop,
        onReadFile: noop,
        willMovePath: noop,
        willDeletePath: noop,
        onWriteToFile: (p: string) => {
          const r = toRel(p);
          if (isUserPath(r, sysDirs)) emit({ kind: "write", path: r });
        },
        onMakeDirectory: noop, // dirs materialize lazily on the VFS side via writes
        onDeletePath: (p: string) => {
          const r = toRel(p);
          if (isUserPath(r, sysDirs)) emit({ kind: "delete", path: r });
        },
        onMovePath: (a: string, b: string) => {
          const from = toRel(a);
          const to = toRel(b);
          emit({
            kind: "move",
            from: isUserPath(from, sysDirs) ? from : null,
            to: isUserPath(to, sysDirs) ? to : null,
          });
        },
      };
    },

    /** Current bytes of a file, or null if gone/unreadable. Sync. */
    readFile(rel: string) {
      if (!rel) return null;
      try {
        return FS.readFile("/" + rel);
      } catch {
        return null;
      }
    },

    /** Write bytes, creating parent dirs. Tracking-suppressed. */
    writeFile(rel: string, bytes: Uint8Array) {
      if (!rel) return;
      suppressed = true;
      try {
        for (const dir of parentDirs(rel)) fsMkdirp(FS, "/" + dir);
        FS.writeFile("/" + rel, bytes);
      } catch (e) {
        console.warn("[wasm-fs] inbound write:", rel, e);
      } finally {
        suppressed = false;
      }
    },

    /** Ensure a directory exists. Tracking-suppressed. */
    mkdir(rel: string) {
      if (!rel) return;
      suppressed = true;
      try {
        fsMkdirp(FS, "/" + rel);
      } catch (e) {
        console.warn("[wasm-fs] inbound mkdir:", rel, e);
      } finally {
        suppressed = false;
      }
    },

    /** Remove a file or directory subtree. Missing = no-op. */
    removePath(rel: string) {
      if (!rel) return;
      suppressed = true;
      try {
        rmrf(FS, "/" + rel);
      } catch (e) {
        console.warn("[wasm-fs] inbound remove:", rel, e);
      } finally {
        suppressed = false;
      }
    },

    dirExists(rel: string) {
      try {
        FS.stat("/" + rel);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Apply a captured mirror job to the VFS under `vfsDir` — the persistence
 * half of createVfsMirror, exported standalone so a guest FS living OFF this
 * thread (Wine's worker runner, #594: the worker captures + coalesces its own
 * ops and posts them over) can persist without a live bridge here. All paths
 * are confined to vfsDir; a `bytes: null` write is skipped (the file vanished
 * between mutation and capture — a delete in the same job covers it).
 *
 * `selfEcho` is createVfsMirror's echo-suppression set: each mutation's VFS
 * path sits in it for the mutation's duration so the mirror's own inbound
 * subscription (which fires synchronously inside write/remove) doesn't loop
 * our change back into the FS. Standalone callers have no inbound
 * subscription — they pass nothing and the bookkeeping is skipped.
 * @param {string} vfsDir
 * @param {{ writes: Array<{ rel: string, bytes: Uint8Array | null }>, deletes: string[] }} job
 * @param {Set<string> | null} [selfEcho]
 */
export async function persistMirrorOps(
  vfsDir: string,
  {
    writes,
    deletes,
  }: { writes: Array<{ rel: string; bytes: Uint8Array | null }>; deletes: string[] },
  selfEcho: Set<string> | null = null,
) {
  for (const { rel, bytes } of writes) {
    if (!bytes) continue; // gone since capture — a delete will cover it
    for (const dir of parentDirs(rel)) {
      const vp = vfsDir + "/" + dir;
      selfEcho?.add(vp);
      const e = await stat(vp).catch(() => null);
      if (!e) await vfsMkdir(vp).catch(() => {});
      selfEcho?.delete(vp);
    }
    // Cast: lib.dom's BlobPart wants Uint8Array<ArrayBuffer>, but bytes may be
    // typed over ArrayBufferLike (worker-posted views) — Blob copies either.
    const blob = new Blob([bytes as BlobPart], {
      type: "application/octet-stream",
    });
    const vp = vfsDir + "/" + rel;
    selfEcho?.add(vp);
    await write(vp, {
      type: "file",
      blob,
      mime: "application/octet-stream",
      size: blob.size,
      origName: rel.split("/").pop(),
    }).catch((e: unknown) => {
      console.warn("[wasm-fs] persist write:", rel, e);
    });
    selfEcho?.delete(vp);
  }
  for (const rel of deletes) {
    const vp = vfsDir + "/" + rel;
    selfEcho?.add(vp);
    await remove(vp).catch(() => {}); // may already be gone
    selfEcho?.delete(vp);
  }
}

/**
 * Two-way live mirror between a VFS folder and an emscripten FS
 * (hoisted from DOSBox's bespoke implementation).
 *
 * Outbound: feed trackingDelegate events into `mirror.onChange` (i.e.
 * `bridge.installTracking(mirror.onChange)`); they're coalesced and
 * flushed to the VFS on a debounce. Inbound: `mirror.install()`
 * subscribes to the VFS folder and pushes external changes into the
 * live FS (calling `rescan` after a batch so engines with their own
 * directory cache — DOSBox — can drop it).
 *
 * `dispose()` unhooks inbound and flushes anything pending — call it
 * BEFORE tearing down the wasm (capture reads off the live FS).
 *
 * The bridge only needs the mutation/read half of createFsBridge —
 * a late-bound delegate (DOSBox) works too.
 * @typedef {{
 *   readFile(rel: string): Uint8Array | null,
 *   writeFile(rel: string, bytes: Uint8Array): void,
 *   mkdir(rel: string): void,
 *   removePath(rel: string): void,
 *   dirExists(rel: string): boolean,
 * }} MirrorBridge
 *
 * @param {{
 *   vfsDir: string,
 *   bridge: MirrorBridge,
 *   flushMs?: number,
 *   isLive?: () => boolean,
 *   rescan?: (() => void) | null,
 * }} opts
 */
export function createVfsMirror({
  vfsDir,
  bridge,
  flushMs = 600,
  isLive = () => true,
  rescan = null,
}: {
  vfsDir: string;
  bridge: MirrorBridge;
  flushMs?: number;
  isLive?: () => boolean;
  rescan?: (() => void) | null;
}) {
  const pending = createPendingOps();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  // Inbound state. selfEcho holds VFS paths we are mutating ourselves
  // so the subscription ignores their notifications.
  let unsubInbound: FileWatch | null = null;
  const inboundPending = new Set<string>();
  let inboundTimer: ReturnType<typeof setTimeout> | null = null;
  const selfEcho = new Set<string>();

  // ── Outbound: live FS → VFS folder ────────────────────────────────

  /** @param {FsChange} c */
  function onChange(c: FsChange) {
    pending.apply(c);
    if (!flushTimer)
      flushTimer = setTimeout(() => {
        flush().catch((error: unknown) => {
          console.error("[vfs-mirror] outbound flush failed", error);
        });
      }, flushMs);
  }

  async function flush() {
    flushTimer = null;
    await persistMirrorOps(vfsDir, capturePending(), selfEcho);
  }

  // Drain pending ops, reading current bytes off the live FS NOW
  // (must run before shutdown). Returns a self-contained job.
  function capturePending() {
    const { writes, deletes } = pending.drain() as { writes: string[]; deletes: string[] };
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    return {
      writes: writes.map((rel) => ({ rel, bytes: bridge.readFile(rel) })),
      deletes,
    };
  }

  // Persistence lives in the exported persistMirrorOps above (flush passes
  // selfEcho so inbound echo-suppression keeps working).

  // ── Inbound: VFS folder → live FS ─────────────────────────────────

  function install() {
    uninstall();
    unsubInbound = vfsWatch(vfsDir, (evt) => {
      const p = evt.path;
      if (!p || p === vfsDir || selfEcho.has(p)) return;
      inboundPending.add(p);
      if (!inboundTimer)
        inboundTimer = setTimeout(() => {
          applyInbound().catch((error: unknown) => {
            console.error("[vfs-mirror] inbound update failed", error);
          });
        }, flushMs);
    });
  }

  function uninstall() {
    unsubInbound?.cancel();
    unsubInbound = null;
    inboundPending.clear();
    if (inboundTimer) {
      clearTimeout(inboundTimer);
      inboundTimer = null;
    }
  }

  async function applyInbound() {
    inboundTimer = null;
    if (!isLive()) {
      inboundPending.clear();
      return;
    }
    const paths = [...inboundPending];
    inboundPending.clear();
    let changed = false;
    for (const p of paths) {
      const rel = p.slice(vfsDir.length + 1);
      if (!rel) continue;
      const entry = await stat(p).catch(() => null);
      if (!entry) {
        bridge.removePath(rel); // deleted or moved away
        changed = true;
      } else if (entry.type === "folder") {
        // A folder moved/created here may carry children that never
        // get their own notifications — seed the whole subtree
        // (byte-compare makes re-seeding an existing tree a no-op).
        changed = (await seedSubtree(p, rel)) || changed;
      } else {
        changed = (await seedFile(p, rel)) || changed;
      }
    }
    if (changed) rescan?.();
  }

  // Write one VFS file into the live FS, skipping when bytes already
  // match. Returns true when the FS was actually mutated.
  async function seedFile(vfsPath: string, rel: string) {
    let bytes;
    try {
      bytes = new Uint8Array(await (await readBlob(vfsPath)).arrayBuffer());
    } catch {
      return false; // unreadable — leave the FS as-is
    }
    if (bytesEqual(bridge.readFile(rel), bytes)) return false;
    bridge.writeFile(rel, bytes);
    return true;
  }

  async function seedSubtree(vfsPath: string, rel: string) {
    let changed = !bridge.dirExists(rel); // newly created dir is itself a change
    bridge.mkdir(rel);
    let entries = [];
    try {
      entries = await list(vfsPath);
    } catch {
      return changed;
    }
    for (const e of entries) {
      if (e.path == null) continue;
      const childRel = rel + "/" + String(e.name);
      if (e.type === "folder") changed = (await seedSubtree(e.path, childRel)) || changed;
      else changed = (await seedFile(e.path, childRel)) || changed;
    }
    return changed;
  }

  return {
    onChange,
    install,
    /** Flush pending outbound writes now (reads off the live FS). */
    flush,
    /** Unhook inbound + flush outbound. Call BEFORE wasm teardown. */
    async dispose() {
      uninstall();
      await flush();
    },
  };
}

// Also for programs, from the implementation:
export { vfsSyncBacking } from "./wasm-fs/internal/vfs-backing.ts";
export type { VfsBackingApi, VfsSyncBacking } from "./wasm-fs/internal/vfs-backing.ts";
export { routeByTopSegment } from "./wasm-fs/internal/route-backing.ts";
