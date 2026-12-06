// overlay-store.ts — where Champagne keeps the guest's writable layer: the
// documents a program saves, its preferences, and the caches Mac OS X builds
// on a first launch. The 10.6.7 system itself is read-only (the champagne-root
// package); everything a program writes lands in this overlay.
//
// The launcher keeps the overlay in memory and reports what changed every two
// seconds and at exit (the fork's persist: "embedder"). It reports each change
// once, so this store must not lose one: a change that fails to write (a
// storage error, a folder removed underneath it) stays pending and is tried
// again with the next batch, superseded only by a newer change to the same
// path, and the index records only what was written.
//
// The changes are written into the app's data folder in YoreFS, mirrored at
// the guest's own paths, so a TextEdit document saved to ~/Documents is a real
// file at /Home/Library/champagne/Mac/Users/alpine/Documents. YoreFS has no
// POSIX modes, times or symbolic links, so `overlay.json` beside the folder
// records each entry's kind, mode, time and link target. On the next launch
// the store reads it all back and hands it to the launcher before the guest
// runs. Overlay files keep no YoreFS version history (versioning: false): the
// caches are rewritten on every launch.
//
// The file operations are injected (index.ts passes sdk/system/files.ts), so
// the store's bookkeeping is tested headless (overlay-store.test.ts).

import { isRecord } from "../../sdk/std/record.ts";
import type { OverlayChange } from "./protocol.ts";

interface IndexEntry {
  readonly kind: "file" | "dir" | "link";
  readonly mode: number;
  readonly mtime: number;
  readonly target?: string;
}

/** The YoreFS operations the store uses. */
export interface OverlayFiles {
  stat(path: string): Promise<object | null>;
  mkdir(path: string): Promise<unknown>;
  remove(path: string): Promise<unknown>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<unknown>;
  readBytes(path: string): Promise<Uint8Array>;
  writeBytes(path: string, bytes: Uint8Array): Promise<unknown>;
}

export interface OverlayStore {
  /** The saved overlay as changes to replay, parents before children. */
  load(): Promise<OverlayChange[]>;
  /** Saves changes the launcher reported (in the background, in order). */
  apply(changes: readonly OverlayChange[]): void;
  /** Resolves once every change applied so far has been tried again. */
  flush(): Promise<void>;
  /** Changes that could not be written yet (they are tried again). */
  pending(): number;
}

function parseIndex(text: string): Map<string, IndexEntry> {
  const index = new Map<string, IndexEntry>();
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || !isRecord(value.entries)) return index;
  for (const [path, entry] of Object.entries(value.entries)) {
    if (!isRecord(entry) || !path.startsWith("/")) continue;
    const { kind, mode, mtime, target } = entry;
    if (
      (kind !== "file" && kind !== "dir" && kind !== "link") ||
      typeof mode !== "number" ||
      typeof mtime !== "number"
    )
      continue;
    index.set(
      path,
      typeof target === "string" ? { kind, mode, mtime, target } : { kind, mode, mtime },
    );
  }
  return index;
}

/**
 * The store for an overlay kept in `folder` (its files under `folder/Mac`,
 * its index at `folder/overlay.json`).
 */
export function createOverlayStore(files: OverlayFiles, folder: string): OverlayStore {
  const root = folder + "/Mac";
  const indexPath = folder + "/overlay.json";
  let index: Map<string, IndexEntry> | null = null;
  // Folders known to exist, so a burst of writes doesn't stat each parent.
  const made = new Set<string>();
  // Changes not written yet, by guest path, in the order they arrived.
  const waiting = new Map<string, OverlayChange>();
  let queue: Promise<void> = Promise.resolve();
  let indexDirty = false;

  const within = (path: string, prefix: string): boolean =>
    path === prefix || path.startsWith(prefix + "/");

  // Makes the folder and any missing parents (up to the first that exists).
  async function ensureDir(path: string): Promise<void> {
    if (made.has(path)) return;
    if (!(await files.stat(path))) {
      const parent = path.slice(0, path.lastIndexOf("/"));
      if (parent) await ensureDir(parent);
      await files.mkdir(path);
    }
    made.add(path);
  }

  async function loadIndex(): Promise<Map<string, IndexEntry>> {
    if (index) return index;
    try {
      index = parseIndex(await files.readText(indexPath));
    } catch {
      index = new Map();
    }
    return index;
  }

  async function writeIndex(entries: Map<string, IndexEntry>): Promise<void> {
    if (!indexDirty) return;
    indexDirty = false;
    try {
      await ensureDir(folder);
      await files.writeText(
        indexPath,
        JSON.stringify({ version: 1, entries: Object.fromEntries(entries) }),
      );
    } catch (error) {
      indexDirty = true; // written with the next batch
      console.warn("[champagne] could not save the overlay index:", error);
    }
  }

  // Writes one change; the index changes only once it is written.
  async function write(change: OverlayChange, entries: Map<string, IndexEntry>): Promise<void> {
    const path = root + change.path;
    if (change.kind === "delete") {
      const old = entries.get(change.path);
      for (const known of made) if (within(known, path)) made.delete(known);
      if (old && old.kind !== "link" && (await files.stat(path))) await files.remove(path);
      entries.delete(change.path);
      for (const key of entries.keys()) if (within(key, change.path)) entries.delete(key);
    } else if (change.kind === "dir") {
      await ensureDir(path);
      entries.set(change.path, { kind: "dir", mode: change.mode, mtime: change.mtime });
    } else if (change.kind === "link") {
      entries.set(change.path, {
        kind: "link",
        mode: change.mode,
        mtime: change.mtime,
        target: change.target,
      });
    } else {
      await ensureDir(path.slice(0, path.lastIndexOf("/")));
      await files.writeBytes(path, change.data);
      entries.set(change.path, { kind: "file", mode: change.mode, mtime: change.mtime });
    }
    indexDirty = true;
  }

  async function applyNow(changes: readonly OverlayChange[]): Promise<void> {
    const entries = await loadIndex();
    // A newer change to a path replaces one still waiting for it; a deletion
    // also replaces waiting changes below the path it deletes.
    for (const change of changes) {
      if (change.kind === "delete")
        for (const key of waiting.keys()) if (within(key, change.path)) waiting.delete(key);
      waiting.delete(change.path);
      waiting.set(change.path, change);
    }
    for (const [path, change] of waiting) {
      try {
        await write(change, entries);
        waiting.delete(path);
      } catch (error) {
        // What we believed about folders may be wrong now: ask again.
        made.clear();
        console.warn(`[champagne] could not save ${change.path}; will try again:`, error);
      }
    }
    await writeIndex(entries);
  }

  function enqueue(work: () => Promise<void>): Promise<void> {
    queue = queue.then(work).catch((error: unknown) => {
      console.warn("[champagne] could not save the overlay:", error);
    });
    return queue;
  }

  return {
    async load() {
      const entries = await loadIndex();
      // Parents first: a path sorts after every one of its prefixes.
      const paths = [...entries.keys()].sort();
      const changes: (OverlayChange | null)[] = paths.map(() => null);
      await Promise.all(
        paths.map(async (path, i) => {
          const entry = entries.get(path);
          if (!entry) return;
          if (entry.kind === "dir") {
            changes[i] = { path, kind: "dir", mode: entry.mode, mtime: entry.mtime };
          } else if (entry.kind === "link") {
            changes[i] = {
              path,
              kind: "link",
              mode: entry.mode,
              mtime: entry.mtime,
              target: entry.target ?? "",
            };
          } else {
            try {
              const data = await files.readBytes(root + path);
              changes[i] = { path, kind: "file", mode: entry.mode, mtime: entry.mtime, data };
            } catch {
              // A file the user deleted in Filer is gone from the overlay too.
            }
          }
        }),
      );
      return changes.filter((c): c is OverlayChange => c !== null);
    },
    apply(changes) {
      void enqueue(() => applyNow(changes));
    },
    flush() {
      // Waiting changes are tried again now, not only with the next report.
      return enqueue(() => (waiting.size ? applyNow([]) : Promise.resolve()));
    },
    pending() {
      return waiting.size;
    },
  };
}
