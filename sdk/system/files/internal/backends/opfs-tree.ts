// The byte tree (tree-store.ts) over the Origin Private File System, rooted at
// one directory of it (`yorefs/` for /Home). Reads, listings, moves and
// removals use the async handle API; appends and non-`createWritable`
// replacements go to a worker that holds a synchronous access handle.
//
// A replacement is atomic: `createWritable` writes a swap file and swaps it
// in on close; where `createWritable` is unavailable (Safari 18), replacements
// write through the writer worker into `swapDir` (`private/stage`) and swap
// in via `FileSystemFileHandle.move()`. Appends go through the writer worker's
// sync access handle, in place.
//
// Debug: localStorage["yore.files.opfsDebug"]="1" → `[vfs-opfs]` lines,
// including which write path this browser got (once).

import { createModuleWorker, type ModuleWorker } from "../../../../platform/make-worker.ts";
import { readLocalStorage } from "../../../../platform/storage.ts";
import type { ByteTree, TreeEntry } from "./tree-store.ts";
import type { OpfsWriteReply, OpfsWriteRequest } from "./opfs-write-protocol.ts";

function dbg(...args: unknown[]) {
  if (readLocalStorage("yore.files.opfsDebug") === "1") console.log("[vfs-opfs]", ...args);
}

const WRITE_WORKER_URL = new URL("./opfs-write-worker.ts", import.meta.url);
const LIST_CONCURRENCY = 16;

type WriteRequest = OpfsWriteRequest extends infer R
  ? R extends OpfsWriteRequest
    ? Omit<R, "id">
    : never
  : never;

function segments(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

function domError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "";
}

function isUnder(parts: readonly string[], prefix: readonly string[]): boolean {
  return (
    prefix.length > 0 &&
    parts.length > prefix.length &&
    prefix.every((segment, index) => parts[index] === segment)
  );
}

function fileHandleSupportsCreateWritable(): boolean | null {
  const proto: unknown = (
    globalThis as { readonly FileSystemFileHandle?: { readonly prototype?: unknown } }
  ).FileSystemFileHandle?.prototype;
  if (typeof proto !== "object" || proto === null) return null;
  return typeof Reflect.get(proto, "createWritable") === "function";
}

type MovableFile = FileSystemFileHandle & {
  move?: (destination: FileSystemDirectoryHandle, name: string) => Promise<void>;
};

/** Writes bytes into OPFS files. */
export interface OpfsWriter {
  readonly kind: "sync-handle" | "writable";
  write(path: readonly string[], data: Blob, append: boolean): Promise<void>;
  truncate(path: readonly string[], size: number): Promise<void>;
  dispose(): Promise<void>;
}

/** Main-thread writes through `createWritable` (copies to append). */
function writableWriter(): OpfsWriter {
  async function handle(path: readonly string[], create: boolean) {
    let dir = await navigator.storage.getDirectory();
    for (const segment of path.slice(0, -1)) dir = await dir.getDirectoryHandle(segment);
    const name = path.at(-1);
    if (name === undefined) throw new TypeError("An OPFS write needs a file path");
    return dir.getFileHandle(name, { create });
  }
  return {
    kind: "writable",
    async write(path, data, append) {
      const file = await handle(path, true);
      const stream = await file.createWritable({ keepExistingData: append });
      try {
        if (append) await stream.seek((await file.getFile()).size);
        await stream.write(data);
        await stream.close();
      } catch (error) {
        await stream.abort().catch(() => undefined);
        throw error;
      }
    },
    async truncate(path, size) {
      const file = await handle(path, false);
      const stream = await file.createWritable({ keepExistingData: true });
      await stream.truncate(size);
      await stream.close();
    },
    dispose: () => Promise.resolve(),
  };
}

/** Writes through a worker's synchronous access handles, falling back to
 *  `createWritable` where the browser has none. */
export async function createOpfsWriter(): Promise<OpfsWriter> {
  let worker: ModuleWorker | null = null;
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (r: OpfsWriteReply) => void; reject: (e: Error) => void }
  >();
  const failAll = (error: Error) => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };
  try {
    worker = createModuleWorker(WRITE_WORKER_URL);
  } catch (error) {
    dbg("no writer worker", error);
  }
  const call = (request: WriteRequest) =>
    new Promise<OpfsWriteReply>((resolve, reject) => {
      if (!worker) {
        reject(new Error("OPFS writer worker is gone"));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...request, id } as OpfsWriteRequest);
    });
  if (worker) {
    const own = worker;
    own.onmessage = (event: MessageEvent<OpfsWriteReply>) => {
      const waiter = pending.get(event.data.id);
      if (!waiter) return;
      pending.delete(event.data.id);
      waiter.resolve(event.data);
    };
    own.onerror = (event) => {
      failAll(new Error(event.message || "OPFS writer worker failed"));
      void Promise.resolve(own.terminate()).catch(() => undefined);
      if (worker === own) worker = null;
    };
    const probe = await call({ op: "probe" }).catch(() => null);
    if (probe?.ok && probe.syncHandles) {
      dbg("writes through sync access handles in a worker");
      const checked = async (request: WriteRequest) => {
        const reply = await call(request);
        if (!reply.ok) throw domError(reply.name, reply.message);
      };
      return {
        kind: "sync-handle",
        write: (path, data, append) => checked({ op: "write", path, data, append }),
        truncate: (path, size) => checked({ op: "truncate", path, size }),
        async dispose() {
          failAll(new Error("OPFS writer disposed"));
          const retiring = worker;
          worker = null;
          await retiring?.terminate();
        },
      };
    }
    await own.terminate();
    worker = null;
  }
  dbg("writes through createWritable (no sync access handles)");
  return writableWriter();
}

/**
 * A byte tree over `root`, a directory of the origin's OPFS. `rootPath` is
 * that directory's path from the OPFS root, for the writer worker.
 */
export interface OpfsTree extends ByteTree {
  /** Moves an OPFS file from anywhere in the origin to `to` in this tree.
   *  Rejects with NotSupportedError, before touching it, where the browser
   *  cannot move files. */
  adoptFile(handle: FileSystemFileHandle, to: string): Promise<void>;
}

export interface OpfsTreeOptions {
  /** Directory under `root` for staging replacements when `createWritable`
   *  is unavailable. */
  readonly swapDir?: readonly string[];
  /** Override for whether file handles support `createWritable` (tests). */
  readonly supportsCreateWritable?: boolean | null;
}

export function createOpfsTree(
  root: FileSystemDirectoryHandle,
  rootPath: readonly string[],
  writer: OpfsWriter,
  options: OpfsTreeOptions = {},
): OpfsTree {
  // Every change to the tree passes through here (one owner per profile), so
  // handles and stats can be cached and invalidated exactly.
  const dirs = new Map<string, FileSystemDirectoryHandle>([["", root]]);
  const stats = new Map<string, TreeEntry | null>();
  /** Drops cached knowledge of `path`; `deep` also of everything under it. */
  const forget = (path: string, deep = false) => {
    const key = segments(path).join("/");
    stats.delete(key);
    dirs.delete(key);
    if (deep)
      for (const map of [dirs, stats] as const)
        for (const cached of map.keys()) if (cached.startsWith(`${key}/`)) map.delete(cached);
    dirs.set("", root);
  };

  async function dir(path: string[], create = false): Promise<FileSystemDirectoryHandle> {
    let at = root;
    let prefix = "";
    for (const segment of path) {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      const cached = dirs.get(prefix);
      if (cached) {
        at = cached;
        continue;
      }
      at = await at.getDirectoryHandle(segment, { create });
      dirs.set(prefix, at);
    }
    return at;
  }

  async function parentOf(path: string) {
    const parts = segments(path);
    const name = parts.pop();
    if (name === undefined) throw new TypeError("The root has no parent");
    return { dir: await dir(parts), name, parts };
  }

  async function entryOf(name: string, handle: FileSystemHandle): Promise<TreeEntry> {
    if (handle.kind === "directory") return { name, kind: "directory", size: 0, modifiedAt: 0 };
    const file = await (handle as FileSystemFileHandle).getFile();
    return { name, kind: "file", size: file.size, modifiedAt: file.lastModified };
  }

  async function fileHandle(path: string): Promise<MovableFile> {
    const { dir: parent, name } = await parentOf(path);
    return parent.getFileHandle(name);
  }

  const tree: OpfsTree = {
    async adoptFile(handle, to) {
      const movable = handle as MovableFile;
      if (typeof movable.move !== "function")
        throw domError("NotSupportedError", "This browser cannot move files");
      forget(to);
      const target = await parentOf(to);
      await movable.move(target.dir, target.name);
    },
    async stat(path) {
      if (!segments(path).length) return { name: "", kind: "directory", size: 0, modifiedAt: 0 };
      const key = segments(path).join("/");
      if (stats.has(key)) return stats.get(key) ?? null;
      const entry = await statUncached(path);
      stats.set(key, entry);
      return entry;
    },
    async list(path) {
      const handle = await dir(segments(path));
      const items: [string, FileSystemHandle][] = [];
      for await (const item of (
        handle as FileSystemDirectoryHandle & {
          entries(): AsyncIterable<[string, FileSystemHandle]>;
        }
      ).entries())
        items.push(item);
      const out: TreeEntry[] = Array.from({ length: items.length });
      let next = 0;
      const prefix = segments(path).join("/");
      await Promise.all(
        Array.from({ length: Math.min(LIST_CONCURRENCY, items.length) }, async () => {
          while (next < items.length) {
            const at = next++;
            const [name, item] = items[at] as [string, FileSystemHandle];
            const entry = await entryOf(name, item);
            out[at] = entry;
            stats.set(prefix ? `${prefix}/${name}` : name, entry);
          }
        }),
      );
      return out;
    },
    async read(path) {
      return (await fileHandle(path)).getFile();
    },
    async mkdir(path) {
      forget(path);
      await dir(segments(path), true);
    },
    async write(path, data, writeOptions) {
      forget(path);
      const parts = segments(path);
      if (writeOptions?.append) {
        // In place, through a sync access handle (no copy of the file).
        await writer.write([...rootPath, ...parts], data, true);
        return;
      }
      const { dir: parent, name } = await parentOf(path);
      const supportsWritable = options.supportsCreateWritable ?? fileHandleSupportsCreateWritable();
      if (supportsWritable !== false) {
        // createWritable writes a swap file and swaps it in on close: the
        // replacement lands whole, with no temporary of our own to move.
        const file = await parent.getFileHandle(name, { create: true });
        if (typeof file.createWritable === "function") {
          const stream = await file.createWritable({ keepExistingData: false });
          try {
            await stream.write(data);
            await stream.close();
          } catch (error) {
            await stream.abort().catch(() => undefined);
            throw error;
          }
          return;
        }
      }
      if (writer.kind !== "sync-handle")
        throw domError("NotSupportedError", "This browser cannot write OPFS files");
      const swapDir = options.swapDir;
      if (swapDir && swapDir.length > 0 && !isUnder(parts, swapDir)) {
        const swapParent = await dir([...swapDir], true);
        const swapName = `.opfs-write-${crypto.randomUUID()}`;
        const swapParts = [...swapDir, swapName];
        let moved = false;
        try {
          await writer.write([...rootPath, ...swapParts], data, false);
          const staged = (await swapParent.getFileHandle(swapName)) as MovableFile;
          if (typeof staged.move === "function") {
            await staged.move(parent, name);
            moved = true;
            return;
          }
        } finally {
          if (!moved) await swapParent.removeEntry(swapName).catch(() => undefined);
        }
      }
      await writer.write([...rootPath, ...parts], data, false);
    },
    async truncate(path, size) {
      forget(path);
      await writer.truncate([...rootPath, ...segments(path)], size);
    },
    async move(from, to) {
      forget(from);
      forget(to);
      const source = await fileHandle(from);
      const target = await parentOf(to);
      if (typeof source.move === "function") {
        await source.move(target.dir, target.name);
        return;
      }
      // No move(): copy, then remove. Replayable under an intent.
      await writer.write([...rootPath, ...segments(to)], await source.getFile(), false);
      await tree.remove(from);
    },
    async remove(path, options) {
      forget(path, true);
      try {
        const { dir: parent, name } = await parentOf(path);
        await parent.removeEntry(name, { recursive: options?.recursive ?? false });
      } catch (error) {
        if (errorName(error) !== "NotFoundError") throw error;
      } finally {
        forget(path, true);
      }
    },
  };

  async function statUncached(path: string): Promise<TreeEntry | null> {
    try {
      const { dir: parent, name } = await parentOf(path);
      try {
        return await entryOf(name, await parent.getFileHandle(name));
      } catch (error) {
        if (errorName(error) !== "TypeMismatchError") throw error;
        return await entryOf(name, await parent.getDirectoryHandle(name));
      }
    } catch (error) {
      if (errorName(error) === "NotFoundError" || errorName(error) === "TypeMismatchError")
        return null;
      throw error;
    }
  }

  return tree;
}
