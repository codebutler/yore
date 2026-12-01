import type {
  Fs,
  FsAttr,
  FsDirEntry,
  FsFile,
  FsOpenFlags,
} from "../../../../vendor/unkernel/dist/web.mjs";
import type { NinePVfs, VfsRecord } from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";

const limit = 1024 * 1024;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
type Operation =
  | { op: "attr" | "link" | "list" | "create" | "mkdir"; path: string }
  | { op: "open"; path: string; flags: FsOpenFlags }
  | { op: "remove"; path: string; dir: boolean }
  | { op: "rename"; path: string; to: string }
  | { op: "read"; handle: number; offset: number; length: number }
  | { op: "write"; handle: number; offset: number; data: Uint8Array<ArrayBuffer> }
  | { op: "truncate"; handle: number; length: number }
  | { op: "size" | "close" | "sync"; handle: number };
type Request = Operation & { id: number };
interface Reply {
  id: number;
  value?: unknown;
  code?: string;
}
interface State {
  path: string | null;
  blob: Blob;
  dirty: boolean;
  refs: number;
}
function type(rec: VfsRecord) {
  return rec.type === "folder" ? "dir" : rec.type === "alias" ? "symlink" : "file";
}
function range(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) fail("EIO");
  return n;
}

export function serveFsOverPort(
  vfs: NinePVfs,
  port: MessagePort,
  hiddenRoots: readonly string[] = ["/Linux"],
  writable?: (path: string) => boolean | Promise<boolean>,
) {
  const handles = new Map<number, { state: State; write: boolean; append: boolean }>();
  const live = new Map<string, State>();
  let next = 0;
  function hidden(path: string) {
    return hiddenRoots.some((root) => path === root || path.startsWith(root + "/"));
  }
  function check(path: string) {
    if (
      !path.startsWith("/") ||
      path.split("/").some((s) => s === ".." || s === ".") ||
      path.includes("//") ||
      hidden(path)
    )
      fail("ENOENT");
  }
  async function persist(path: string, blob: Blob) {
    await vfs.write(path, {
      type: "file",
      blob,
      size: blob.size,
      mime: "application/octet-stream",
    });
  }
  function resize(blob: Blob, size: number) {
    range(size);
    if (size <= blob.size) return blob.slice(0, size);
    // Compose zero-filled extents without allocating a sparse file's logical size.
    let gap = size - blob.size,
      zeros = new Blob([new Uint8Array(1)]);
    const parts = [blob];
    while (gap) {
      if (gap % 2) parts.push(zeros);
      gap = Math.floor(gap / 2);
      if (gap) zeros = new Blob([zeros, zeros]);
    }
    return new Blob(parts);
  }
  async function dispatch(q: Request) {
    if ("handle" in q) {
      const h = handles.get(q.handle) ?? fail("EIO"),
        s = h.state;
      switch (q.op) {
        case "read": {
          const at = range(q.offset),
            len = range(q.length);
          if (len > limit) fail("EIO");
          return s.blob.slice(at, at + len).arrayBuffer();
        }
        case "write": {
          if (!h.write) fail("EROFS");
          const at = h.append ? s.blob.size : range(q.offset),
            data = q.data;
          if (data.length > limit) fail("EIO");
          if (data.length) {
            s.blob = new Blob([resize(s.blob, at), data, s.blob.slice(at + data.length)]);
            s.dirty = true;
          }
          return data.length;
        }
        case "size":
          return { type: "file", size: s.blob.size };
        case "truncate":
          if (!h.write) fail("EROFS");
          s.blob = resize(s.blob, q.length);
          s.dirty = true;
          return;
        case "sync":
        case "close":
          if (s.dirty && s.path) {
            await persist(s.path, s.blob);
            s.dirty = false;
          }
          if (q.op === "close") {
            handles.delete(q.handle);
            if (--s.refs === 0 && s.path) live.delete(s.path);
          }
          return;
        default:
          fail("EIO");
      }
    }
    const path = q.path;
    check(path);
    if (q.op === "rename") check(q.to);
    const rec = await vfs.stat(path);
    switch (q.op) {
      case "attr":
        if (!rec) fail("ENOENT");
        return {
          type: type(rec),
          size:
            live.get(path)?.blob.size ??
            rec.size ??
            (type(rec) === "file" ? (await vfs.readBlob(path)).size : 0),
          mtimeMs: rec.modifiedAt,
          mode: 0o755,
        };
      case "link":
        if (!rec) fail("ENOENT");
        return rec.target ?? fail("EIO");
      case "list":
        if (!rec) fail("ENOENT");
        if (type(rec) !== "dir") fail("ENOTDIR");
        return (await vfs.list(path))
          .filter((r) => !hidden(r.path))
          .map((r) => ({ name: r.name, type: type(r) }));
      case "open":
      case "create": {
        if (q.op === "create" && rec) fail("EEXIST");
        if (q.op === "open" && !rec) fail("ENOENT");
        if (rec && type(rec) === "dir") fail("EISDIR");
        const flags = q.op === "open" ? q.flags : undefined;
        const write = q.op === "create" || !!flags?.write;
        if (flags?.truncate && !write) fail("EROFS");
        if (write && writable && !(await writable(path))) fail("EROFS");
        if (!rec) await persist(path, new Blob());
        const s = live.get(path) ?? {
          path,
          refs: 0,
          dirty: false,
          blob: rec && !flags?.truncate ? await vfs.readBlob(path) : new Blob(),
        };
        if (flags?.truncate) {
          s.blob = new Blob();
          s.dirty = true;
        }
        live.set(path, s);
        s.refs++;
        handles.set(++next, { state: s, write, append: !!flags?.append });
        return next;
      }
      case "mkdir":
        if (rec) fail("EEXIST");
        await vfs.mkdir(path);
        return;
      case "remove":
        if (!rec) fail("ENOENT");
        if (q.dir !== (type(rec) === "dir")) fail(q.dir ? "ENOTDIR" : "EISDIR");
        if (q.dir && (await vfs.list(path)).length) fail("ENOTEMPTY");
        await vfs.remove(path);
        const removed = live.get(path);
        if (removed) {
          removed.path = null;
          live.delete(path);
        }
        return;
      case "rename": {
        const to = q.to;
        if (!rec) fail("ENOENT");
        if (path === to) return;
        await vfs.move(path, to);
        const replaced = live.get(to);
        if (replaced) {
          replaced.path = null;
          live.delete(to);
        }
        // Snapshot the original names before inserting replacement keys.
        const originalNames = new Map(live);
        for (const [name, s] of originalNames)
          if (name === path || name.startsWith(path + "/")) {
            live.delete(name);
            s.path = to + name.slice(path.length);
            live.set(s.path, s);
          }
        return;
      }
      default:
        fail("EIO");
    }
  }
  let queue = Promise.resolve();
  port.onmessage = ({ data: q }: MessageEvent<Request>) => {
    queue = queue.then(async () => {
      try {
        const value = await dispatch(q);
        port.postMessage({ id: q.id, value }, value instanceof ArrayBuffer ? [value] : []);
      } catch (error) {
        const code =
          error instanceof Error && "code" in error && typeof error.code === "string"
            ? error.code
            : error instanceof Error
              ? (/^([A-Z]+):/.exec(error.message)?.[1] ?? "EIO")
              : "EIO";
        port.postMessage({ id: q.id, code });
      }
    });
  };
  return () => {
    port.onmessage = null;
    port.close();
    handles.clear();
    live.clear();
  };
}

export function portFs(port: MessagePort) {
  let id = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  port.onmessage = ({ data }: MessageEvent<Reply>) => {
    const p = pending.get(data.id);
    pending.delete(data.id);
    if (data.code) p?.reject(Object.assign(new Error(data.code), { code: data.code }));
    else p?.resolve(data.value);
  };
  function call<T = void>(q: Operation): Promise<T> {
    return new Promise((resolve, reject) => {
      pending.set(++id, {
        resolve: (v) => {
          resolve(v as T);
        },
        reject,
      });
      port.postMessage({ ...q, id }, q.op === "write" ? [q.data.buffer] : []);
    });
  }
  function file(handle: number) {
    return {
      async read(offset, length) {
        return new Uint8Array(
          await call<ArrayBuffer>({ op: "read", handle, offset, length: Math.min(length, limit) }),
        );
      },
      write: (offset, data) =>
        call<number>({
          op: "write",
          handle,
          offset,
          data: new Uint8Array(data.subarray(0, limit)),
        }),
      getattr: () => call<FsAttr>({ op: "size", handle }),
      setattr: async (a) => {
        if (a.size !== undefined) await call({ op: "truncate", handle, length: a.size });
      },
      fsync: () => call({ op: "sync", handle }),
      close: () => call({ op: "close", handle }),
    } satisfies FsFile;
  }
  return {
    getattr: (path) => call<FsAttr>({ op: "attr", path }),
    readdir: (path) => call<FsDirEntry[]>({ op: "list", path }),
    readlink: (path) => call<string>({ op: "link", path }),
    open: async (path, flags) => file(await call<number>({ op: "open", path, flags })),
    create: async (path) => file(await call<number>({ op: "create", path })),
    mkdir: (path) => call({ op: "mkdir", path }),
    remove: (path, dir) => call({ op: "remove", path, dir }),
    rename: (path, to) => call({ op: "rename", path, to }),
    async setattr(path, a) {
      if (a.size === undefined) return;
      const f = file(
        await call<number>({
          op: "open",
          path,
          flags: { read: false, write: true, truncate: false, append: false },
        }),
      );
      try {
        await f.setattr(a);
      } finally {
        await f.close();
      }
    },
  } satisfies Fs;
}
