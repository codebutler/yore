import type {
  Fs,
  FsAttr,
  FsDirEntry,
  FsFile,
  FsOpenFlags,
  FsSetAttr,
} from "../../../../vendor/unkernel/dist/web.mjs";
import type {
  NinePVfs,
  VfsRecord,
  VfsWriter,
} from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { isJoinable, resizeInPlace } from "../../../std/joinable-blob.ts";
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
  | { op: "setattr"; path: string; attrs: FsSetAttr }
  | { op: "read"; handle: number; offset: number; length: number }
  | { op: "write"; handle: number; offset: number; data: Uint8Array<ArrayBuffer> }
  | { op: "fsetattr"; handle: number; attrs: FsSetAttr }
  | { op: "size" | "close" | "sync"; handle: number };
type Request = Operation & { id: number };
interface Reply {
  id: number;
  value?: unknown;
  code?: string;
}
interface MetaOverride {
  mode?: number;
  uid?: number;
  gid?: number;
  atimeMs?: number;
  mtimeMs?: number;
}
/** A writer may say that it is over: what it did not keep is lost, and there is
 *  nothing to try again. */
type Writer = VfsWriter & {
  readonly over?: boolean;
  /** Hands on what was written, without the wait of `flush` for the disk. */
  save?(): Promise<void>;
  /** Absent: the file can only grow. */
  writeAt?(offset: number, bytes: Uint8Array): Promise<void>;
};
/** One that can change a file where it is. */
type InPlaceWriter = Writer & Required<Pick<Writer, "writeAt">>;
const isInPlaceWriter = (writer: Writer): writer is InPlaceWriter => writer.writeAt !== undefined;
interface State {
  path: string | null;
  blob: Blob;
  /** `blob` is not what was written since: that is read where it is kept, when
   *  somebody asks for it. */
  stale: boolean;
  size: number;
  blocks: Map<number, Uint8Array<ArrayBuffer>>;
  writer?: Writer;
  /** Its writer changes the file where it is: it is too large to be put together
   *  anew from what is written. */
  inPlace: boolean;
  /** Its writer is over without having kept it. */
  lost: boolean;
  dirty: boolean;
  mtimeMs?: number;
  refs: number;
}
function type(rec: VfsRecord): "dir" | "symlink" | "file" {
  return rec.type === "folder" ? "dir" : rec.type === "alias" ? "symlink" : "file";
}
function defaultMode(kind: "dir" | "symlink" | "file"): number {
  return kind === "dir" ? 0o755 : kind === "symlink" ? 0o777 : 0o644;
}
function resolveSymlinkTarget(linkPath: string, target: string): string {
  if (!target.startsWith("/")) return target;
  const slash = linkPath.lastIndexOf("/");
  const fromDir = slash <= 0 ? "/" : linkPath.slice(0, slash);
  const from = fromDir.split("/").filter(Boolean);
  const to = target.split("/").filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i++;
  const up = Array<string>(from.length - i).fill("..");
  const down = to.slice(i);
  return [...up, ...down].join("/") || ".";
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
  log = unkernelLog("fs", unkernelDebugEnabled() || readLocalStorage("yore.linux.fsDebug") === "1"),
) {
  const handles = new Map<number, { state: State; write: boolean; append: boolean }>();
  const live = new Map<string, State>();
  const meta = new Map<string, MetaOverride>();
  let next = 0;
  function applyMeta(path: string | null, attrs: FsSetAttr) {
    if (!path) return;
    const hasMeta =
      attrs.mode !== undefined ||
      attrs.uid !== undefined ||
      attrs.gid !== undefined ||
      attrs.atimeMs !== undefined ||
      attrs.mtimeMs !== undefined;
    if (!hasMeta) return;
    const entry = meta.get(path) ?? {};
    if (attrs.mode !== undefined) entry.mode = attrs.mode & 0o7777;
    if (attrs.uid !== undefined) entry.uid = attrs.uid;
    if (attrs.gid !== undefined) entry.gid = attrs.gid;
    if (attrs.atimeMs !== undefined) entry.atimeMs = attrs.atimeMs;
    if (attrs.mtimeMs !== undefined) entry.mtimeMs = attrs.mtimeMs;
    meta.set(path, entry);
  }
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
  const newState = (path: string, blob: Blob): State => ({
    path,
    blob,
    stale: false,
    size: blob.size,
    blocks: new Map(),
    refs: 0,
    inPlace: false,
    lost: false,
    dirty: false,
  });
  /** What its writer does. One that is over takes the file with it: who opens it
   *  next gets what is there. */
  async function through(s: State, act: (writer: Writer) => Promise<void>) {
    if (!s.writer) return;
    try {
      await act(s.writer);
    } catch (error) {
      if (s.writer.over) {
        s.lost = true;
        s.dirty = false;
        s.writer = undefined;
        if (s.path && live.get(s.path) === s) live.delete(s.path);
      }
      throw error;
    }
  }
  /** The file as it was before what `blocks` holds. */
  async function base(s: State): Promise<Blob> {
    if (s.lost) fail("EIO");
    if (!s.stale) return s.blob;
    const read = () => (s.path ? vfs.readBlob(s.path) : fail("EIO"));
    let blob = await read();
    if (blob.size !== s.size && s.writer) {
      // Elsewhere, a file may be at its place only once it is closed.
      await flush(s, true);
      blob = await read();
    }
    if (blob.size !== s.size) fail("EIO"); // not what was written
    s.stale = false;
    return (s.blob = blob);
  }
  async function flush(s: State, closeWriter = true) {
    if (!s.path || s.lost) return;
    if (s.writer) {
      await through(s, async (writer) => {
        if (s.dirty) await (writer.save ? writer.save() : writer.flush());
        if (!closeWriter) return;
        await writer.close();
        s.writer = undefined;
        s.inPlace = false;
      });
    } else if (s.dirty) {
      const blob = view(s, 0, s.size);
      await persist(s.path, blob);
      s.blob = blob;
      s.blocks.clear();
    }
    s.dirty = false;
  }
  const opening = { mime: "application/octet-stream", versioning: false, deferPersistence: true };
  /** The files written through a writer that may not be on the disk itself yet. */
  const unsynced = new Set<string>();
  /** What a guest's fsync waits for. */
  async function sync(s: State): Promise<void> {
    if (s.lost) fail("EIO");
    if (!s.writer) await flush(s, false); // (written whole, it is on the disk then)
    const path = s.path;
    if (!path || !vfs.openWrite || !unsynced.has(path)) return;
    unsynced.delete(path); // (what is written while this waits is owed anew)
    try {
      if (s.writer) await through(s, (writer) => writer.flush());
      else {
        const writer = await vfs.openWrite(path, { ...opening, append: true });
        try {
          await writer.flush();
        } finally {
          await writer.close();
        }
      }
    } catch (error) {
      unsynced.add(path);
      throw error;
    }
  }
  /** Changes a file too large to be put together anew where it is, and says
   *  whether it did. */
  async function changeInPlace(
    s: State,
    act: (writer: InPlaceWriter) => Promise<void>,
  ): Promise<boolean> {
    if (!s.inPlace) {
      if (s.blocks.size) return false;
      if (s.writer) await flush(s, true);
      if (isJoinable(await base(s))) return false;
      if (!s.path || !vfs.openWrite) fail("EFBIG"); // it has no place any more
      s.writer = await vfs.openWrite(s.path, { ...opening, append: true });
      s.inPlace = true;
    }
    await through(s, async (writer) => {
      if (!isInPlaceWriter(writer)) fail("EFBIG");
      if (s.path) unsynced.add(s.path); // (also when only a part is taken)
      await act(writer);
      s.size = writer.size;
    });
    s.stale = true;
    s.mtimeMs = Date.now();
    s.dirty = true;
    return true;
  }
  async function write(s: State, at: number, data: Uint8Array<ArrayBuffer>) {
    if (s.lost) fail("EIO");
    if (at === s.size && s.path && vfs.openWrite && (!s.dirty || !s.size || s.writer)) {
      if (!s.writer) {
        const writer = await vfs.openWrite(s.path, { ...opening, append: s.size > 0 });
        // Inline text records can have bytes but no appendable Blob parts.
        if (writer.size === s.size) s.writer = writer;
        else await writer.close();
      }
      if (s.writer) {
        unsynced.add(s.path);
        await through(s, (writer) => writer.write(data));
        s.size += data.length;
        s.stale = true;
        s.mtimeMs = Date.now();
        s.dirty = true;
        return;
      }
    }
    if (await changeInPlace(s, (writer) => writer.writeAt(at, data))) return;
    if (s.writer) await flush(s, true);
    await base(s);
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
    s.mtimeMs = Date.now();
    s.dirty = true;
  }
  async function truncate(s: State, size: number) {
    range(size);
    if (size > 0 && (await changeInPlace(s, (writer) => resizeInPlace(writer, size)))) return;
    if (s.writer) await flush(s, true);
    if (size === 0)
      s.stale = false; // nothing of it is needed
    else await base(s);
    if (size < s.size) {
      s.blob = s.blob.slice(0, size);
      for (const [i, b] of s.blocks) {
        if (i * blockSize >= size) s.blocks.delete(i);
        else if ((i + 1) * blockSize > size) b.fill(0, size % blockSize);
      }
    }
    s.size = size;
    s.mtimeMs = Date.now();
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
          if (s.writer && s.dirty) await flush(s, false);
          await base(s);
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
        case "size": {
          const m = s.path ? meta.get(s.path) : undefined;
          const mtimeMs = s.mtimeMs ?? m?.mtimeMs;
          return {
            type: "file",
            size: s.size,
            mode: m?.mode ?? defaultMode("file"),
            ...(m?.uid !== undefined ? { uid: m.uid } : {}),
            ...(m?.gid !== undefined ? { gid: m.gid } : {}),
            ...(m?.atimeMs !== undefined ? { atimeMs: m.atimeMs } : {}),
            ...(mtimeMs !== undefined ? { mtimeMs } : {}),
          };
        }
        case "fsetattr": {
          const { attrs } = q;
          if (attrs.size !== undefined) {
            if (!h.write) fail("EROFS");
            await truncate(s, attrs.size);
          }
          const hasMeta =
            attrs.mode !== undefined ||
            attrs.uid !== undefined ||
            attrs.gid !== undefined ||
            attrs.atimeMs !== undefined ||
            attrs.mtimeMs !== undefined;
          if (hasMeta) {
            if (s.path && writable && !(await writable(s.path))) fail("EROFS");
            applyMeta(s.path, attrs);
            if (attrs.mtimeMs !== undefined) s.mtimeMs = attrs.mtimeMs;
          }
          return;
        }
        case "sync":
          await sync(s);
          return;
        case "close": {
          const lastRef = s.refs <= 1;
          const release = () => {
            handles.delete(q.handle);
            if (--s.refs === 0 && s.path && live.get(s.path) === s) live.delete(s.path);
          };
          try {
            await flush(s, lastRef);
          } catch (error) {
            // What can still be saved is kept, and tried again when Linux ends.
            if (s.lost) release();
            throw error;
          }
          release();
          return;
        }
        default:
          fail("EIO");
      }
    }
    const path = q.path;
    check(path);
    if (q.op === "rename") check(q.to);
    const rec = await vfs.stat(path);
    switch (q.op) {
      case "attr": {
        if (!rec) fail("ENOENT");
        const kind = type(rec);
        const state = live.get(path);
        const m = meta.get(path);
        const target =
          kind === "symlink" && rec.target ? resolveSymlinkTarget(path, rec.target) : undefined;
        const size =
          state?.size ??
          (kind === "symlink"
            ? target
              ? new TextEncoder().encode(target).byteLength
              : 0
            : (rec.size ?? (kind === "file" ? (await vfs.readBlob(path)).size : 0)));
        const mtimeMs = state?.mtimeMs ?? m?.mtimeMs ?? rec.modifiedAt;
        return {
          type: kind,
          size,
          mode: m?.mode ?? defaultMode(kind),
          ...(m?.uid !== undefined ? { uid: m.uid } : {}),
          ...(m?.gid !== undefined ? { gid: m.gid } : {}),
          ...(m?.atimeMs !== undefined ? { atimeMs: m.atimeMs } : {}),
          ...(mtimeMs !== undefined ? { mtimeMs } : {}),
        };
      }
      case "link":
        if (!rec) fail("ENOENT");
        if (type(rec) !== "symlink") fail("EINVAL");
        return rec.target ? resolveSymlinkTarget(path, rec.target) : fail("EIO");
      case "list":
        if (!rec) fail("ENOENT");
        if (type(rec) !== "dir") fail("ENOTDIR");
        return (await vfs.list(path))
          .filter((r) => !hidden(r.path))
          .map((r) => ({ name: r.name, type: type(r) }));
      case "setattr": {
        if (!rec) fail("ENOENT");
        if (writable && !(await writable(path))) fail("EROFS");
        const { attrs } = q;
        if (attrs.size !== undefined) {
          if (type(rec) === "dir") fail("EISDIR");
          if (rec.type === "alias") fail("ELOOP");
          const existing = live.get(path);
          if (existing) {
            await truncate(existing, attrs.size);
          } else {
            const s = newState(path, attrs.size === 0 ? new Blob() : await vfs.readBlob(path));
            await truncate(s, attrs.size);
            await flush(s, true);
          }
        }
        applyMeta(path, attrs);
        if (attrs.mtimeMs !== undefined) {
          const existing = live.get(path);
          if (existing) existing.mtimeMs = attrs.mtimeMs;
        }
        return;
      }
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
          s = newState(path, blob);
        }
        if (flags?.truncate) {
          // Begun now, and not at the first write: a file that cannot be written
          // is an error of the open, which every program hears. Until it is,
          // nothing is emptied: another program may have the file open, and would
          // keep it empty when it closes it.
          if (s.writer) await flush(s, true);
          const writer = await vfs.openWrite?.(path, { ...opening, append: false });
          await truncate(s, 0);
          s.writer = writer;
        }
        live.set(path, s);
        s.refs++;
        handles.set(++next, { state: s, write, append: !!flags?.append });
        return next;
      }
      case "mkdir":
        if (rec) fail("EEXIST");
        if (writable && !(await writable(path))) fail("EROFS");
        await vfs.mkdir(path);
        return;
      case "remove": {
        if (!rec) fail("ENOENT");
        if (writable && !(await writable(path))) fail("EROFS");
        if (q.dir !== (type(rec) === "dir")) fail(q.dir ? "ENOTDIR" : "EISDIR");
        if (q.dir && (await vfs.list(path)).length) fail("ENOTEMPTY");
        const current = live.get(path);
        if (current) {
          // Who has it open still reads it. What cannot be kept goes with it.
          if (current.writer) await flush(current, true).catch(() => {});
          if (!current.lost) await base(current).catch(() => {});
        }
        await vfs.remove(path);
        meta.delete(path);
        unsynced.delete(path);
        const removed = live.get(path);
        if (removed) {
          removed.path = null;
          removed.writer = undefined;
          removed.inPlace = false;
          live.delete(path);
        }
        return;
      }
      case "rename": {
        const to = q.to;
        if (!rec) fail("ENOENT");
        if (writable && (!(await writable(path)) || !(await writable(to)))) fail("EROFS");
        if (path === to) return;
        for (const [name, state] of live)
          if (state.writer && (name === path || name === to || name.startsWith(path + "/")))
            await flush(state, true);
        const replaced = live.get(to);
        if (replaced && !replaced.lost) await base(replaced).catch(() => {});
        await vfs.move(path, to);
        if (replaced) {
          replaced.path = null;
          live.delete(to);
        }
        meta.delete(to);
        unsynced.delete(to);
        const moved = [...unsynced].filter((name) => name === path || name.startsWith(path + "/"));
        for (const name of moved) {
          unsynced.delete(name);
          unsynced.add(to + name.slice(path.length));
        }
        const originalMeta = new Map(meta);
        for (const [name, entry] of originalMeta)
          if (name === path || name.startsWith(path + "/")) {
            meta.delete(name);
            meta.set(to + name.slice(path.length), entry);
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
  function stop() {
    if (stopping) return stopping;
    port.onmessage = null;
    port.onmessageerror = null;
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
        if (!expired && (s.dirty || s.writer)) await flush(s, true);
      };
      const first = Promise.allSettled([...live].map(([path, s]) => save(path, s)));
      for (const result of await first)
        if (result.status === "rejected")
          console.warn("[linux] Yore filesystem flush failed", result.reason);
      await Promise.all(active.map((j) => j.done));
      if (!expired) for (const s of live.values()) if (s.dirty || s.writer) await flush(s, true);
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
  }
  port.onmessageerror = () => {
    console.warn("[linux] Yore filesystem port messageerror; stopping");
    void stop();
  };
  return stop;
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
      setattr: (attrs) => call({ op: "fsetattr", handle, attrs }),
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
    setattr: (path, attrs) => call({ op: "setattr", path, attrs }),
  } satisfies Fs;
}
