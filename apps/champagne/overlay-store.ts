// overlay-store.ts — where Champagne keeps the guest's writable layer: the
// documents a program saves, its preferences, and the caches Mac OS X builds
// on a first launch. The 10.6.7 system itself is read-only (the champagne-root
// package); everything a program writes lands in this overlay.
//
// The launcher keeps the overlay in memory and reports what changed every two
// seconds and at exit (the fork's persist: "embedder"). This store writes
// those changes into the app's data folder in YoreFS, mirrored at the guest's
// own paths, so a TextEdit document saved to ~/Documents is a real file at
// /Home/Library/champagne/Mac/Users/alpine/Documents. YoreFS has no POSIX
// modes, times or symbolic links, so `overlay.json` beside the folder records
// each entry's kind, mode, time and link target. On the next launch the
// store reads it all back and hands it to the launcher before the guest runs.
//
// Overlay files keep no YoreFS version history (versioning: false): the
// caches are rewritten on every launch.

import {
  appDataFolder,
  mkdir,
  readBlob,
  readText,
  remove,
  stat,
  write,
  writeText,
} from "../../sdk/system/files.ts";
import { isRecord } from "../../sdk/std/record.ts";
import type { OverlayChange } from "./protocol.ts";

interface IndexEntry {
  readonly kind: "file" | "dir" | "link";
  readonly mode: number;
  readonly mtime: number;
  readonly target?: string;
}

export interface OverlayStore {
  /** The saved overlay as changes to replay, parents before children. */
  load(): Promise<OverlayChange[]>;
  /** Saves changes the launcher reported (in the background, in order). */
  apply(changes: readonly OverlayChange[]): void;
  /** Resolves once every change applied so far is written. */
  flush(): Promise<void>;
}

/** The overlay's folder in YoreFS. */
export const OVERLAY_FILES = appDataFolder("champagne") + "/Mac";
const INDEX = appDataFolder("champagne") + "/overlay.json";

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

export function createOverlayStore(): OverlayStore {
  let index: Map<string, IndexEntry> | null = null;
  const made = new Set<string>();
  let queue: Promise<void> = Promise.resolve();
  let indexDirty = false;

  // Makes the folder and any missing parents (up to the first that exists).
  async function ensureDir(path: string): Promise<void> {
    if (made.has(path)) return;
    if (!(await stat(path))) {
      const parent = path.slice(0, path.lastIndexOf("/"));
      if (parent) await ensureDir(parent);
      await mkdir(path);
    }
    made.add(path);
  }

  async function loadIndex(): Promise<Map<string, IndexEntry>> {
    if (index) return index;
    try {
      index = parseIndex(await readText(INDEX));
    } catch {
      index = new Map();
    }
    return index;
  }

  async function writeIndex(): Promise<void> {
    if (!indexDirty || !index) return;
    indexDirty = false;
    await ensureDir(appDataFolder("champagne"));
    await writeText(INDEX, JSON.stringify({ version: 1, entries: Object.fromEntries(index) }));
  }

  async function applyNow(changes: readonly OverlayChange[]): Promise<void> {
    const entries = await loadIndex();
    for (const change of changes) {
      const path = OVERLAY_FILES + change.path;
      if (change.kind === "delete") {
        const old = entries.get(change.path);
        entries.delete(change.path);
        for (const key of entries.keys())
          if (key.startsWith(change.path + "/")) entries.delete(key);
        if (old && old.kind !== "link") await remove(path).catch(() => {});
      } else if (change.kind === "dir") {
        entries.set(change.path, { kind: "dir", mode: change.mode, mtime: change.mtime });
        await ensureDir(path);
      } else if (change.kind === "link") {
        entries.set(change.path, {
          kind: "link",
          mode: change.mode,
          mtime: change.mtime,
          target: change.target,
        });
      } else {
        entries.set(change.path, { kind: "file", mode: change.mode, mtime: change.mtime });
        await ensureDir(path.slice(0, path.lastIndexOf("/")));
        const blob = new Blob([change.data as Uint8Array<ArrayBuffer>]);
        await write(path, {
          type: "file",
          blob,
          size: blob.size,
          mime: "application/octet-stream",
          versioning: false,
        });
      }
      indexDirty = true;
    }
    await writeIndex();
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
              const data = new Uint8Array(
                await (await readBlob(OVERLAY_FILES + path)).arrayBuffer(),
              );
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
      queue = queue
        .then(() => applyNow(changes))
        .catch((error: unknown) => {
          console.warn("[champagne] could not save the overlay:", error);
        });
    },
    flush() {
      return queue;
    },
  };
}
