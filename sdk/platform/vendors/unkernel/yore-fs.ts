import type {
  Fs,
  FsAttr,
  FsDirEntry,
  FsFile,
  FsOpenFlags,
} from "../../../../vendor/unkernel/dist/web.mjs";
import type {
  NinePVfs,
  VfsRecord,
  VfsWriter,
} from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { unkernelDebugEnabled, unkernelLog } from "./debug.ts";
import { readLocalStorage } from "../../storage.ts";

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
  size: number;
  blocks: Map<number, Uint8Array<ArrayBuffer>>;
  writer?: VfsWriter;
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

function describe(v: unknown): string {
  if (v instanceof ArrayBuffer) return `${String(v.byteLength)} bytes`;
  if (v === null || typeof v !== "object") return String(v);
  return JSON.stringify(v, (_, x: unknown) =>
    x instanceof Uint8Array ? `${String(x.byteLength)} bytes` : x,
  );
}

export function serveFsOverPort(
  vfs: NinePVfs,
  port: MessagePort,
  hiddenRoots: readonly string[] = ["/Linux"],
  writable?: (path: string) => boolean | Promise<boolean>,
  // `[linux-unkernel-fs]`: every /mnt/yore request and its answer (sizes,
  // not bytes), under yore.linux.unkernelDebug or the older, narrower
  // yore.linux.fsDebug. Read once when serving starts.
  log = unkernelLog(
    "fs",
    unkernelDebugEnabled() || readLocalStorage("yore.linux.fsDebug") === "1",
  ),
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
  // Random writes copy only the touched blocks. Keep untouched ranges as Blob slices.
  const blockSize = 64 * 1024;
  function view(s: State, start: number, end: number) {
    const parts: BlobPart[] = [];
    let at = start;
    for (const index of [...s.blocks.keys()].sort((a, b) => a - b)) {
      const left = index * blockSize,
        right = left + blockSize;
      if (right <= start || left >= end) continue;
      if (left > at) parts.push(resize(s.blob.slice(at, left), left - at));
      const block = s.blocks.get(index);
      if (block)
        parts.push(block.subarray(Math.max(0, start - left), Math.min(blockSize, end - left)));
      at = Math.min(end, right);
    }
    if (end > at) parts.push(resize(s.blob.slice(at, end), end - at));
    return new Blob(parts);
  }
  async function flush(s: State) {
    if (!s.path) return;
    if (s.writer) {
      await s.writer.flush();
      const blob = await vfs.readBlob(s.path);
      await s.writer.close();
      s.writer = undefined;
      s.blob = blob;
    } else if (s.dirty) {
      const blob = view(s, 0, s.size);
      await persist(s.path, blob);
      s.blob = blob;
      s.blocks.clear();
    }
    s.dirty = false;
  }
  async function write(s: State, at: number, data: Uint8Array<ArrayBuffer>) {
    if (at === s.size && s.path && vfs.openWrite && (!s.dirty || !s.size || s.writer)) {
      if (!s.writer) {
        const writer = await vfs.openWrite(s.path, {
          append: s.size > 0,
          mime: "application/octet-stream",
          versioning: false,
          deferPersistence: true,
        });
        // Inline text records can have bytes but no appendable Blob parts.
        if (writer.size === s.size) s.writer = writer;
        else await writer.close();
      }
      if (s.writer) {
        await s.writer.write(data);
        s.size += data.length;
        s.dirty = true;
        return;
      }
    }
    if (s.writer) await flush(s);
    for (let pos = 0; pos < data.length; ) {
      const offset = at + pos,
        index = Math.floor(offset / blockSize),
        inside = offset % blockSize;
      let block = s.blocks.get(index);
      if (!block) {
        block = new Uint8Array(blockSize);
        const start = index * blockSize;
        if (start < s.blob.size)
          block.set(new Uint8Array(await s.blob.slice(start, start + blockSize).arrayBuffer()));
        s.blocks.set(index, block);
      }
      const count = Math.min(blockSize - inside, data.length - pos);
      block.set(data.subarray(pos, pos + count), inside);
      pos += count;
    }
    s.size = Math.max(s.size, at + data.length);
    s.dirty = true;
  }
  async function truncate(s: State, size: number) {
    range(size);
    if (s.writer) await flush(s);
    if (size < s.size) {
      s.blob = s.blob.slice(0, size);
      for (const [i, b] of s.blocks) {
        if (i * blockSize >= size) s.blocks.delete(i);
        else if ((i + 1) * blockSize > size) b.fill(0, size % blockSize);
      }
    }
    s.size = size;
    s.dirty = true;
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
          if (s.writer) await flush(s);
          return view(s, at, Math.min(s.size, at + len)).arrayBuffer();
        }
        case "write": {
          if (!h.write) fail("EROFS");
          const at = h.append ? s.size : range(q.offset),
            data = q.data;
          if (data.length > limit) fail("EIO");
          if (data.length) {
            await write(s, at, data);
          }
          return data.length;
        }
        case "size":
          return { type: "file", size: s.size };
        case "truncate":
          if (!h.write) fail("EROFS");
          await truncate(s, q.length);
          return;
        case "sync":
        case "close":
          await flush(s);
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
            live.get(path)?.size ??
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
        // Symlink resolution belongs to the guest. Never ask a backend to
        // materialize bytes for a link, even if it implements its own readBlob.
        if (rec?.type === "alias") fail("ELOOP");
        const flags = q.op === "open" ? q.flags : undefined;
        const write = q.op === "create" || !!flags?.write;
        if (flags?.truncate && !write) fail("EROFS");
        if (write && writable && !(await writable(path))) fail("EROFS");
        if (!rec) await persist(path, new Blob());
        let s = live.get(path);
        if (!s) {
          const blob = rec && !flags?.truncate ? await vfs.readBlob(path) : new Blob();
          s = { path, blob, size: blob.size, blocks: new Map(), refs: 0, dirty: false };
        }
        if (flags?.truncate) await truncate(s, 0);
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
        const current = live.get(path);
        if (current?.writer) await flush(current);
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
        for (const [name, state] of live)
          if (state.writer && (name === path || name === to || name.startsWith(path + "/")))
            await flush(state);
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
  // Reserve overlapping paths in arrival order. Resolve handle paths again
  // after earlier renames so queued operations follow the same open file.
  type Job = { request: Request; done: Promise<void> };
  const jobs = new Set<Job>();
  let stopping: Promise<void> | undefined;
  function paths(q: Request) {
    if ("handle" in q) {
      const state = handles.get(q.handle)?.state;
      return [state?.path ?? "handle:" + String(q.handle)];
    }
    return q.op === "rename" ? [q.path, q.to] : [q.path];
  }
  function overlaps(a: Request, b: Request) {
    if (
      "handle" in a &&
      "handle" in b &&
      handles.get(a.handle)?.state === handles.get(b.handle)?.state
    )
      return true;
    const subtree = (q: Request) => q.op === "rename" || q.op === "remove" || q.op === "list";
    return paths(a).some((x) =>
      paths(b).some(
        (y) =>
          x === y ||
          (subtree(a) && y.startsWith(x === "/" ? x : x + "/")) ||
          (subtree(b) && x.startsWith(y === "/" ? y : y + "/")),
      ),
    );
  }
  port.onmessage = ({ data: q }: MessageEvent<Request>) => {
    const earlier = [...jobs];
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const job = { request: q, done };
    jobs.add(job);
    void (async () => {
      // A completed rename can change which of the earlier requests conflict.
      for (;;) {
        const blocker = earlier.find((j) => jobs.has(j) && overlaps(j.request, q));
        if (!blocker) break;
        await blocker.done;
      }
      if (stopping) return;
      try {
        const value = await dispatch(q);
        if (log.enabled) log(describe(q), "→", describe(value));
        port.postMessage({ id: q.id, value }, value instanceof ArrayBuffer ? [value] : []);
      } catch (error) {
        const code =
          error instanceof Error && "code" in error && typeof error.code === "string"
            ? error.code
            : error instanceof Error
              ? (/^(E[A-Z]+):/.exec(error.message)?.[1] ?? "EIO")
              : "EIO";
        if (log.enabled) log(describe(q), "→", code);
        port.postMessage({ id: q.id, code });
      }
    })().finally(() => {
      jobs.delete(job);
      finish();
    });
  };
  return () => {
    if (stopping) return stopping;
    port.onmessage = null;
    port.postMessage({ closed: true });
    port.close();
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        console.warn("[linux] Yore filesystem shutdown timed out");
        resolve();
      }, 3000);
    });
    const active = [...jobs];
    // Flush each file independently. A stuck backend on a different path
    // must not consume the shutdown budget for already acknowledged writes.
    const drain = async () => {
      const save = async (path: string, s: State) => {
        await Promise.all(
          active.filter((j) => overlaps(j.request, { op: "attr", path, id: 0 })).map((j) => j.done),
        );
        if (!expired && s.dirty) await flush(s);
      };
      const first = Promise.allSettled([...live].map(([path, s]) => save(path, s)));
      for (const result of await first)
        if (result.status === "rejected")
          console.warn("[linux] Yore filesystem flush failed", result.reason);
      await Promise.all(active.map((j) => j.done));
      if (!expired) for (const s of live.values()) if (s.dirty) await flush(s);
    };
    stopping = Promise.race([drain(), deadline])
      .catch((error: unknown) => {
        console.warn("[linux] Yore filesystem shutdown failed", error);
      })
      .finally(() => {
        clearTimeout(timer);
        handles.clear();
        live.clear();
      });
    return stopping;
  };
}

export function portFs(port: MessagePort) {
  let id = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let closed = false;
  function dispose() {
    closed = true;
    port.onmessage = null;
    port.close();
    for (const p of pending.values())
      p.reject(Object.assign(new Error("filesystem closed"), { code: "EIO" }));
    pending.clear();
  }
  port.addEventListener("close", dispose);
  port.onmessageerror = dispose;
  port.onmessage = ({ data }: MessageEvent<Reply | { closed: true }>) => {
    if ("closed" in data) {
      dispose();
      return;
    }
    const p = pending.get(data.id);
    pending.delete(data.id);
    if (data.code) p?.reject(Object.assign(new Error(data.code), { code: data.code }));
    else p?.resolve(data.value);
  };
  function call<T = void>(q: Operation): Promise<T> {
    return new Promise((resolve, reject) => {
      if (closed) fail("EIO");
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
    close: dispose,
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
