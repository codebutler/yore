// The folders of a real disk that are watched now: one watch for each, however
// many listen there. A folder that is not there is waited for, and one that was
// removed and made again is watched anew; whoever listens is told to look then,
// since what happened meanwhile was not.
import type { RealFileOperations } from "../../../platform/real-files.ts";

export interface DiskWatchesOptions {
  readonly ops: Pick<RealFileOperations, "watch" | "stat">;
  /** Wanted folder → whether all that is in it is wanted, however deep. */
  readonly wanted: () => ReadonlyMap<string, boolean>;
  /** Something changed at `path`, in the watched folder `folder`. */
  readonly onChange: (path: string, folder: string) => void;
  /** Not everything that changed in `folder` was told: it has to be looked at. */
  readonly onLost: (folder: string, recursive: boolean) => void;
}

export interface DiskWatches {
  /** Watches what is wanted now, and nothing else. */
  sync(): void;
  /** Whether what happens directly in `folder` is heard, or would be if the
   *  folder were there. */
  covers(folder: string): boolean;
}

interface Watch {
  readonly recursive: boolean;
  readonly isThere: boolean;
  readonly stop: () => void;
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const inside = (path: string, folder: string) =>
  path.startsWith(folder === "/" ? folder : `${folder}/`);
const isMissing = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

export function createDiskWatches({
  ops,
  wanted,
  onChange,
  onLost,
}: DiskWatchesOptions): DiskWatches {
  const watches = new Map<string, Watch>();

  function watch(folder: string, recursive: boolean, tried?: string): Watch {
    try {
      const stop = ops.watch(
        folder,
        (path) => {
          // A report of the watched folder itself (some hosts send one, with no
          // name, beside the children's) says nothing the children's do not.
          if (path !== folder) onChange(path, folder);
        },
        {
          recursive,
          onLost: () => {
            onLost(folder, recursive);
          },
          onGone: () => {
            begin(folder);
          },
        },
      );
      return { recursive, isThere: true, stop };
    } catch (error) {
      if (isMissing(error)) return { recursive, isThere: false, stop: waitFor(folder, tried) };
      // One the host will not let us watch (EPERM, EACCES: a protected folder
      // inside it), or one too many: its outside changes are not heard.
      console.warn(`[real-files] cannot watch ${folder}:`, error);
      return { recursive, isThere: true, stop: () => {} };
    }
  }

  /** Watches the nearest folder above `folder` that is there, for the next one
   *  on the way: `tried` is one that is there and could not be entered. */
  function waitFor(folder: string, tried?: string): () => void {
    for (let next = folder; next !== "/"; next = parentOf(next)) {
      const above = parentOf(next);
      const look = () => {
        begin(folder);
      };
      let stop: () => void;
      try {
        stop = ops.watch(
          above,
          (path) => {
            if (path === next) look();
          },
          { recursive: false, onLost: look, onGone: look },
        );
      } catch {
        continue;
      }
      // It may have come just before it was waited for.
      if (next !== tried)
        void ops.stat(next).then(
          (found) => {
            if (found && watches.get(folder)?.stop === stop) begin(folder, next);
          },
          () => {},
        );
      return stop;
    }
    return () => {};
  }

  /** Watches `folder` anew, as far as it is there. */
  function begin(folder: string, tried?: string): void {
    const was = watches.get(folder);
    if (!was) return;
    was.stop();
    const now = watch(folder, was.recursive, tried);
    watches.set(folder, now);
    if (was.isThere || now.isThere) onLost(folder, was.recursive);
  }

  function sync(): void {
    const all = wanted();
    const trees = [...all].filter(([, recursive]) => recursive).map(([folder]) => folder);
    // No folder is watched twice: one in a tree that is watched is covered.
    const isWanted = (folder: string, recursive: boolean) =>
      all.get(folder) === recursive && !trees.some((tree) => inside(folder, tree));
    for (const [folder, held] of watches)
      if (!isWanted(folder, held.recursive)) {
        watches.delete(folder);
        held.stop();
      }
    for (const [folder, recursive] of all)
      if (!watches.has(folder) && isWanted(folder, recursive))
        watches.set(folder, watch(folder, recursive));
  }

  return {
    sync,
    covers: (folder) =>
      watches.has(folder) ||
      [...watches].some(([tree, { recursive }]) => recursive && inside(folder, tree)),
  };
}
