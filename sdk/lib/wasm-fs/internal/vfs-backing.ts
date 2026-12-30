// vfsSyncBacking — the servicer's async backing over the real desktop VFS
// (layer ③ of docs/vfs-sync-api-plan.md). `createServicer` (the futex bridge,
// sdk/system/kernel/futex.ts) services each guest FS request against an async,
// promise-returning object shaped like SyncVfs; this is that object, mapping
// the seven+one ops onto js/vfs. Because writes land through the ordinary
// `vfs.write`, version history and the EROFS/read-only policy keep working with
// no extra code. A program that knows no Trash gets `keepFiles(vfs)`
// (sdk/system/emulated/keep.ts): what it deletes or replaces is then kept too.
//
// Dependency-injected: the `vfs` API is passed in (not imported), so this
// module loads cleanly headless — a caller in the browser passes the real
// js/vfs, a `bun test` passes a fake — per the leaf-module rule in CLAUDE.md.
// The SyncVfs interface + VfsError/ERRNO it imports live in sdk/system/kernel/internal/wasi/
// (sync-vfs.ts) and stay there: they're the WASI kernel's synchronous FS
// contract — `host.ts` codes against `SyncVfs`, `futex.ts` marshals its errno
// over the wire — imported by 8 kernel-side files vs. this handful of sync-fs
// adapters. Moving the leaf into sdk/lib/wasm-fs/internal/ would make the lower-level kernel
// reach *up* into the adapter layer, so the adapters import down into it, not
// the reverse.
//
// A per-file byte read-cache sits in front of the async VFS so a guest that
// reads one file in many small `read(path, offset, length)` chunks — or writes
// it via repeated read-modify-writes — pays a single `readBlob` instead of one
// per request. The cache stays self-consistent for the guest's own mutations
// (write/truncate repopulate it, remove/move evict it), and `invalidatePath` /
// `invalidateAll` let the caller evict on EXTERNAL changes — a servicer wires
// `vfs.subscribe(rootDir, e => backing.invalidatePath(e.path))` so a file edited
// in another app never serves the guest stale bytes. No self-write flag is
// needed: `vfs.write` fires `notifyChange` synchronously *inside* the awaited
// call, so the subscriber's evict runs before `writeBytes`'s post-await
// `cache.set`, which repopulates with the just-written bytes and wins.
//
// Caveats, deferred to the plan's optimization work, correctness-first here:
//   • every fd_write is a read-modify-write of the whole file, and each
//     `vfs.write` snapshots a version — fine for correctness, but a hot writer
//     wants the servicer-side write coalescing the plan describes.
//   • `stat` reports `entry.size` when present (the common case — our own writes
//     stamp it) and only falls back to a full `readBlob` for records that don't
//     carry a size (notes/images/static assets); stat is never cached.

import { moveOne, removeOne } from "../../../system/emulated/internal/folder.ts";
import { VfsError, ERRNO, normPath } from "../../../system/kernel/internal/wasi/sync-vfs.ts";

/** The async, promise-returning form of SyncVfs the servicer awaits, plus the
 * `move` op (a guest rename — the WASI host predates it; wiring it through the
 * futex transport is a small additive OP.MOVE follow-up). */
export interface AsyncSyncVfs {
  stat(path: string): Promise<{ type: "file" | "dir"; size: number } | null>;
  list(path: string): Promise<Array<{ name: string; type: "file" | "dir" }>>;
  read(path: string, offset: number, length: number): Promise<Uint8Array>;
  write(path: string, offset: number, bytes: Uint8Array): Promise<number>;
  truncate(path: string, size: number): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  move(src: string, dst: string): Promise<void>;
  /** Saves what was written; only with `deferred`. */
  sync?(): Promise<void>;
  /** Moves an item to the Trash; only where the files can. */
  throwAway?(path: string): Promise<void>;
}

/** `vfsSyncBacking`'s return: the async SyncVfs ops plus read-cache eviction
 * hooks. `invalidatePath` takes an ABSOLUTE VFS path (what `vfs.subscribe`
 * delivers) and drops that file's cached bytes — and, for a folder path, every
 * cached descendant — so an external mutation under `rootDir` doesn't serve the
 * guest stale bytes. A path outside the mount is ignored. `invalidateAll` drops
 * the whole cache. */
export interface VfsSyncBacking extends AsyncSyncVfs {
  invalidatePath(absPath: string): void;
  invalidateAll(): void;
}

/** The slice of js/vfs this adapter drives. `stat` returns the loose FileEntry
 * (only `type`/`size` are read here); the rest mirror the real signatures. */
export interface VfsBackingApi {
  stat(path: string): Promise<{ type?: string; size?: number } | null>;
  list(
    path: string,
    options?: { hidden?: boolean },
  ): Promise<Array<{ name?: string; type?: string }>>;
  readBlob(path: string): Promise<Blob>;
  write(path: string, record: object): Promise<unknown>;
  mkdir(path: string): Promise<unknown>;
  remove(path: string): Promise<void>;
  move(src: string, dst: string, opts: { overwrite: boolean }): Promise<unknown>;
  /** Moves an item to the Trash. `was` is where it goes back to from there. */
  throwAway?(path: string, was: string): Promise<unknown>;
}

/** Re-throw a js/vfs error as a VfsError carrying a POSIX `.code` the servicer
 * can map to an errno. js/vfs codes that are also SyncVfs errnos (EROFS,
 * EEXIST, EISDIR, …) pass through; a message-only ENOENT (readBlob throws
 * `Error("ENOENT: …")` with no `.code`) is recognized; everything else is EIO. */
function wrap(e: unknown, path: string): never {
  const code =
    e && typeof e === "object" && "code" in e ? (e as { code?: unknown }).code : undefined;
  if (typeof code === "string" && code in ERRNO)
    throw new VfsError(code as keyof typeof ERRNO, path);
  if (e instanceof Error && e.message.startsWith("ENOENT")) throw new VfsError("ENOENT", path);
  throw new VfsError("EIO", path);
}

const baseName = (p: string) => normPath(p).split("/").pop() || "";

/**
 * Build an async SyncVfs backing confined to `rootDir` (an absolute VFS path
 * such as `folder("games")`). Guest paths are mount-relative; every op joins them
 * under `rootDir`, and `normPath` collapses any `..` so a guest can never
 * escape the mount.
 *
 * With `deferred`, `write` and `truncate` change the file in memory and `sync`
 * saves it in one `vfs.write`. A file that takes several rounds is then never
 * half written: until `sync` is done the old one is there. A caller syncs a file
 * before it does anything else with it.
 */
export function vfsSyncBacking(
  vfs: VfsBackingApi,
  rootDir: string,
  { deferred = false }: { deferred?: boolean } = {},
): VfsSyncBacking {
  const root = rootDir === "/" ? "" : rootDir.replace(/\/+$/, "");
  const full = (p: string) => {
    const sub = normPath(p); // absolute, "/"-anchored, ".." collapsed
    return sub === "/" ? root || "/" : root + sub;
  };

  // Read cache: normalized guest key ("/"-anchored, mount-relative) → the file's
  // current full bytes. `keyFor` matches what `full` joins under `root`, so the
  // guest-op key and the reverse-mapped `invalidatePath` key always agree.
  const cache = new Map<string, Uint8Array>();
  const keyFor = (p: string) => normPath(p);
  const unsaved = new Map<string, Uint8Array>(); // by the same key, until `sync`

  // Drop `key`'s cached bytes plus every cached descendant, so evicting a folder
  // (a rename/remove reported on the folder path) also clears the files under it.
  function evictUnder(key: string): void {
    if (key === "/") {
      cache.clear();
      return;
    }
    cache.delete(key);
    const prefix = key + "/";
    for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k);
  }

  // Map an absolute VFS path (from vfs.subscribe) back to a guest cache key, or
  // null when it falls outside this mount.
  function absToKey(absPath: string): string | null {
    const p = normPath(absPath);
    if (root === "") return p;
    if (p === root) return "/";
    if (p.startsWith(root + "/")) return p.slice(root.length);
    return null;
  }

  // Current bytes of a file, or throw ENOENT. Used by read/write/truncate.
  // Cache-first: a hit skips the readBlob entirely.
  async function readBytes(path: string): Promise<Uint8Array> {
    const key = keyFor(path);
    const hit = unsaved.get(key) ?? cache.get(key);
    if (hit) return hit;
    let blob: Blob;
    try {
      blob = await vfs.readBlob(full(path));
    } catch (e) {
      wrap(e, path);
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    cache.set(key, bytes);
    return bytes;
  }

  async function writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    if (deferred) unsaved.set(keyFor(path), bytes);
    else await save(path, bytes);
  }

  async function save(path: string, bytes: Uint8Array): Promise<void> {
    const blob = new Blob([bytes as BlobPart], { type: "application/octet-stream" });
    try {
      await vfs.write(full(path), {
        type: "file",
        blob,
        mime: "application/octet-stream",
        size: bytes.length,
        origName: baseName(path),
      });
    } catch (e) {
      wrap(e, path);
    }
    // Repopulate AFTER the await: vfs.write's synchronous notifyChange already
    // fired (evicting this key if a subscription is wired), so this set wins and
    // the cache holds exactly what we just persisted.
    cache.set(keyFor(path), bytes);
  }

  return {
    async stat(path) {
      const held = unsaved.get(keyFor(path));
      if (held) return { type: "file", size: held.length };
      let entry: { type?: string; size?: number } | null;
      try {
        entry = await vfs.stat(full(path));
      } catch (e) {
        wrap(e, path);
      }
      if (!entry) return null;
      if (entry.type === "folder") return { type: "dir", size: 0 };
      // Prefer the stored size; only pay for a blob read when it's absent.
      if (typeof entry.size === "number") return { type: "file", size: entry.size };
      try {
        return { type: "file", size: (await vfs.readBlob(full(path))).size };
      } catch {
        return { type: "file", size: 0 };
      }
    },

    async list(path) {
      let items: Array<{ name?: string; type?: string }>;
      try {
        items = await vfs.list(full(path));
      } catch (e) {
        wrap(e, path);
      }
      const out: Array<{ name: string; type: "file" | "dir" }> = [];
      for (const e of items) {
        if (typeof e.name !== "string" || e.name.length === 0) continue;
        out.push({ name: e.name, type: e.type === "folder" ? "dir" : "file" });
      }
      return out;
    },

    async read(path, offset, length) {
      const all = await readBytes(path);
      const start = Math.max(0, offset | 0);
      const end =
        length === Infinity ? all.length : Math.min(all.length, start + Math.max(0, length | 0));
      return all.slice(start, Math.max(start, end));
    },

    async write(path, offset, bytes) {
      const start = Math.max(0, offset | 0);
      let existing: Uint8Array;
      try {
        existing = await readBytes(path); // read-modify-write
      } catch (e) {
        // Missing → create. One that is there and cannot be read would be
        // written over with this piece alone.
        const there = await vfs.stat(full(path)).catch((error: unknown) => wrap(error, path));
        if (there) throw e;
        existing = new Uint8Array(0);
      }
      unsaved.delete(keyFor(path)); // a round that fails leaves nothing to save
      const out = new Uint8Array(Math.max(existing.length, start + bytes.length));
      out.set(existing);
      out.set(bytes, start);
      await writeBytes(path, out);
      return bytes.length;
    },

    async truncate(path, size) {
      const n = Math.max(0, size | 0);
      const existing = await readBytes(path); // truncate of a missing file → ENOENT
      unsaved.delete(keyFor(path));
      const out = new Uint8Array(n);
      out.set(existing.subarray(0, Math.min(existing.length, n)));
      await writeBytes(path, out);
    },

    async mkdir(path) {
      try {
        await vfs.mkdir(full(path));
      } catch (e) {
        wrap(e, path);
      }
    },

    async remove(path) {
      try {
        await removeOne(vfs, full(path));
      } catch (e) {
        wrap(e, path);
      }
      evictUnder(keyFor(path));
    },

    async move(src, dst) {
      try {
        await moveOne(vfs, full(src), full(dst), { overwrite: true });
      } catch (e) {
        wrap(e, src);
      }
      evictUnder(keyFor(src));
      evictUnder(keyFor(dst));
    },

    ...(vfs.throwAway && {
      async throwAway(path: string) {
        try {
          await vfs.throwAway?.(full(path), full(path));
        } catch (e) {
          wrap(e, path);
        }
        evictUnder(keyFor(path));
      },
    }),

    ...(deferred && {
      async sync() {
        const files = [...unsaved];
        unsaved.clear(); // what cannot be saved is the caller's to write again
        for (const [path, bytes] of files) await save(path, bytes);
      },
    }),

    invalidatePath(absPath) {
      const key = absToKey(absPath);
      if (key !== null) evictUnder(key);
    },

    invalidateAll() {
      cache.clear();
    },
  };
}
