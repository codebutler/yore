// apps/aftertalk/worker/wasi-shim.ts — Minimal, spec-compliant
// `wasi_snapshot_preview1` implementation for `AfterTalkGUI.wasm` inside the
// AfterTalk module worker, with an in-memory virtual filesystem (`/` and `/tmp`).

const ERRNO_SUCCESS = 0;
const ERRNO_BADF = 8;
const ERRNO_EXIST = 20;
const ERRNO_INVAL = 28;
const ERRNO_ISDIR = 31;
const ERRNO_NOENT = 44;
const ERRNO_NOSYS = 52;
const ERRNO_NOTDIR = 54;
const ERRNO_NOTEMPTY = 55;

const FILETYPE_CHARACTER_DEVICE = 2;
const FILETYPE_DIRECTORY = 3;
const FILETYPE_REGULAR_FILE = 4;

const OFLAGS_CREAT = 1 << 0;
const OFLAGS_DIRECTORY = 1 << 1;
const OFLAGS_EXCL = 1 << 2;
const OFLAGS_TRUNC = 1 << 3;

const FDFLAGS_APPEND = 1 << 0;
const RIGHTS_ALL = 0x1fffffffn;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface WasiNode {
  type: "dir" | "file";
  data?: Uint8Array;
  mtime: bigint;
  xattrs?: Map<string, Uint8Array>;
}

interface FdEntry {
  kind: "stdio" | "preopen" | "vfs";
  path: string;
  offset: number;
  flags: number;
}

export interface WasiShimOptions {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly onStdout?: (line: string) => void;
  readonly onStderr?: (line: string) => void;
}

export type WasiMutationEvent =
  | { readonly op: "write"; readonly path: string; readonly bytes: Uint8Array }
  | { readonly op: "delete"; readonly path: string }
  | { readonly op: "mkdir"; readonly path: string }
  | {
      readonly op: "xattr";
      readonly path: string;
      readonly name: string;
      readonly bytes: Uint8Array | null;
    };

export interface WasiShim {
  readonly imports: WebAssembly.ModuleImports;
  setMemory(mem: WebAssembly.Memory): void;
  setMutationObserver(observer: ((event: WasiMutationEvent) => void) | null): void;
  mkdir(path: string): void;
  writeFile(path: string, bytes: Uint8Array): void;
  readFile(path: string): Uint8Array | null;
  listPaths(): string[];
  getXattr(path: string, name: string): Uint8Array | null;
  setXattr(path: string, name: string, bytes: Uint8Array): boolean;
  removeXattr(path: string, name: string): boolean;
  listXattr(path: string): string[] | null;
}

export function normalizeWasiPath(p: string): string {
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return "/" + parts.join("/");
}

function parentDir(normPath: string): string {
  const idx = normPath.lastIndexOf("/");
  return idx <= 0 ? "/" : normPath.slice(0, idx);
}

export function createWasiShim(options: WasiShimOptions = {}): WasiShim {
  const onStdout =
    options.onStdout ??
    ((line: string) => {
      console.log("[AfterTalk stdout]", line);
    });
  const onStderr =
    options.onStderr ??
    ((line: string) => {
      console.warn("[AfterTalk stderr]", line);
    });
  const envEntries = Object.entries(
    options.env ?? {
      HOME: "/home/aftertalk",
      XDG_CONFIG_HOME: "/home/aftertalk/.config",
      XDG_DATA_HOME: "/home/aftertalk/.local/share",
      TMPDIR: "/tmp",
      LANG: "en_US.UTF-8",
    },
  ).map(([k, v]) => `${k}=${v}`);
  const args = [...(options.args ?? ["AfterTalkGUI"])];

  let memory: WebAssembly.Memory | null = null;
  let observer: ((event: WasiMutationEvent) => void) | null = null;
  let stdoutBuf = "";
  let stderrBuf = "";

  const emitMutation = (event: WasiMutationEvent): void => {
    observer?.(event);
  };

  const nowNs = (): bigint => BigInt(Date.now()) * 1_000_000n;
  const vfs = new Map<string, WasiNode>();

  const ensureDir = (p: string, notify = false): void => {
    const norm = normalizeWasiPath(p);
    if (vfs.has(norm)) return;
    if (norm !== "/") ensureDir(parentDir(norm), notify);
    vfs.set(norm, { type: "dir", mtime: nowNs() });
    if (notify) emitMutation({ op: "mkdir", path: norm });
  };

  ensureDir("/");
  ensureDir("/tmp");
  ensureDir("/Volumes");
  ensureDir("/home/aftertalk/.config");
  ensureDir("/home/aftertalk/.local/share");

  let nextFd = 4;
  const fds = new Map<number, FdEntry>([
    [0, { kind: "stdio", path: "/dev/stdin", offset: 0, flags: 0 }],
    [1, { kind: "stdio", path: "/dev/stdout", offset: 0, flags: 0 }],
    [2, { kind: "stdio", path: "/dev/stderr", offset: 0, flags: 0 }],
    [3, { kind: "preopen", path: "/", offset: 0, flags: 0 }],
  ]);

  function memBuf(): ArrayBuffer {
    if (!memory) throw new Error("WASI memory not bound");
    return memory.buffer;
  }

  function view(): DataView {
    return new DataView(memBuf());
  }

  function u8(): Uint8Array {
    return new Uint8Array(memBuf());
  }

  function readStr(ptr: number, len: number): string {
    return decoder.decode(new Uint8Array(memBuf(), ptr, len));
  }

  function resolveFromDirFd(dirFd: number, relPath: string): string | null {
    const base = fds.get(dirFd);
    if (!base) return null;
    if (relPath.startsWith("/")) return normalizeWasiPath(relPath);
    const prefix = base.path === "/" ? "" : base.path;
    return normalizeWasiPath(`${prefix}/${relPath}`);
  }

  function listChildren(dirPath: string): Array<{ name: string; node: WasiNode }> {
    const prefix = dirPath === "/" ? "/" : `${dirPath}/`;
    const out: Array<{ name: string; node: WasiNode }> = [];
    for (const [k, node] of vfs.entries()) {
      if (k === dirPath || !k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      if (rest.includes("/")) continue;
      out.push({ name: rest, node });
    }
    return out;
  }

  function writeFilestat(ptr: number, node: WasiNode, path: string): void {
    const dv = view();
    const isDir = node.type === "dir";
    let ino = 1n;
    for (let i = 0; i < path.length; i++) {
      ino = (ino * 31n + BigInt(path.charCodeAt(i))) & 0xffffffffffffffffn;
    }
    dv.setBigUint64(ptr + 0, 1n, true);
    dv.setBigUint64(ptr + 8, ino, true);
    dv.setUint8(ptr + 16, isDir ? FILETYPE_DIRECTORY : FILETYPE_REGULAR_FILE);
    dv.setBigUint64(ptr + 24, 1n, true);
    dv.setBigUint64(ptr + 32, BigInt(isDir ? 0 : (node.data?.byteLength ?? 0)), true);
    const t = node.mtime || nowNs();
    dv.setBigUint64(ptr + 40, t, true);
    dv.setBigUint64(ptr + 48, t, true);
    dv.setBigUint64(ptr + 56, t, true);
  }

  function flushLines(isErr: boolean, chunk: string): void {
    if (isErr) {
      stderrBuf += chunk;
      const lines = stderrBuf.split("\n");
      stderrBuf = lines.pop() ?? "";
      for (const l of lines) if (l) onStderr(l);
    } else {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const l of lines) if (l) onStdout(l);
    }
  }

  const imports: WebAssembly.ModuleImports = {
    args_sizes_get(argcPtr: number, argvBufSizePtr: number): number {
      const dv = view();
      let total = 0;
      for (const a of args) total += encoder.encode(a).length + 1;
      dv.setUint32(argcPtr, args.length, true);
      dv.setUint32(argvBufSizePtr, total, true);
      return ERRNO_SUCCESS;
    },

    args_get(argvPtr: number, argvBufPtr: number): number {
      const dv = view();
      const mem = u8();
      let bufOff = argvBufPtr;
      for (let i = 0; i < args.length; i++) {
        dv.setUint32(argvPtr + i * 4, bufOff, true);
        const bytes = encoder.encode(args[i] ?? "");
        mem.set(bytes, bufOff);
        mem[bufOff + bytes.length] = 0;
        bufOff += bytes.length + 1;
      }
      return ERRNO_SUCCESS;
    },

    environ_sizes_get(countPtr: number, bufSizePtr: number): number {
      const dv = view();
      let total = 0;
      for (const e of envEntries) total += encoder.encode(e).length + 1;
      dv.setUint32(countPtr, envEntries.length, true);
      dv.setUint32(bufSizePtr, total, true);
      return ERRNO_SUCCESS;
    },

    environ_get(environPtr: number, environBufPtr: number): number {
      const dv = view();
      const mem = u8();
      let bufOff = environBufPtr;
      for (let i = 0; i < envEntries.length; i++) {
        dv.setUint32(environPtr + i * 4, bufOff, true);
        const bytes = encoder.encode(envEntries[i] ?? "");
        mem.set(bytes, bufOff);
        mem[bufOff + bytes.length] = 0;
        bufOff += bytes.length + 1;
      }
      return ERRNO_SUCCESS;
    },

    clock_res_get(_clockId: number, resPtr: number): number {
      view().setBigUint64(resPtr, 1_000n, true);
      return ERRNO_SUCCESS;
    },

    clock_time_get(clockId: number, _precision: bigint, timePtr: number): number {
      const ns =
        clockId === 0
          ? BigInt(Date.now()) * 1_000_000n
          : BigInt(Math.round(performance.now() * 1_000_000));
      view().setBigUint64(timePtr, ns, true);
      return ERRNO_SUCCESS;
    },

    random_get(bufPtr: number, bufLen: number): number {
      const target = new Uint8Array(memBuf(), bufPtr, bufLen);
      for (let off = 0; off < bufLen; off += 65536) {
        crypto.getRandomValues(target.subarray(off, Math.min(bufLen, off + 65536)));
      }
      return ERRNO_SUCCESS;
    },

    fd_prestat_get(fd: number, bufPtr: number): number {
      const entry = fds.get(fd);
      if (!entry || entry.kind !== "preopen") return ERRNO_BADF;
      const dv = view();
      dv.setUint8(bufPtr, 0);
      dv.setUint32(bufPtr + 4, encoder.encode(entry.path).length, true);
      return ERRNO_SUCCESS;
    },

    fd_prestat_dir_name(fd: number, pathPtr: number, pathLen: number): number {
      const entry = fds.get(fd);
      if (!entry || entry.kind !== "preopen") return ERRNO_BADF;
      const bytes = encoder.encode(entry.path);
      u8().set(bytes.subarray(0, pathLen), pathPtr);
      return ERRNO_SUCCESS;
    },

    fd_fdstat_get(fd: number, statPtr: number): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      const dv = view();
      let filetype = FILETYPE_REGULAR_FILE;
      if (entry.kind === "stdio") filetype = FILETYPE_CHARACTER_DEVICE;
      else if (entry.kind === "preopen" || vfs.get(entry.path)?.type === "dir") {
        filetype = FILETYPE_DIRECTORY;
      }
      dv.setUint8(statPtr + 0, filetype);
      dv.setUint16(statPtr + 2, entry.flags, true);
      dv.setBigUint64(statPtr + 8, RIGHTS_ALL, true);
      dv.setBigUint64(statPtr + 16, RIGHTS_ALL, true);
      return ERRNO_SUCCESS;
    },

    fd_fdstat_set_flags(fd: number, flags: number): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      entry.flags = flags;
      return ERRNO_SUCCESS;
    },

    fd_filestat_get(fd: number, bufPtr: number): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      if (entry.kind === "stdio") {
        writeFilestat(
          bufPtr,
          { type: "file", data: new Uint8Array(0), mtime: nowNs() },
          entry.path,
        );
        return ERRNO_SUCCESS;
      }
      const node = vfs.get(entry.path);
      if (!node) return ERRNO_NOENT;
      writeFilestat(bufPtr, node, entry.path);
      return ERRNO_SUCCESS;
    },

    fd_filestat_set_size(fd: number, size: bigint): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      const node = vfs.get(entry.path);
      if (!node || node.type !== "file") return ERRNO_INVAL;
      const newSize = Number(size);
      const next = new Uint8Array(newSize);
      if (node.data) next.set(node.data.subarray(0, Math.min(node.data.length, newSize)));
      node.data = next;
      node.mtime = nowNs();
      emitMutation({ op: "write", path: entry.path, bytes: next.slice() });
      return ERRNO_SUCCESS;
    },

    fd_filestat_set_times(fd: number, _atim: bigint, mtim: bigint, fstFlags: number): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      const node = vfs.get(entry.path);
      if (!node) return ERRNO_NOENT;
      if (fstFlags & 4) node.mtime = mtim;
      else if (fstFlags & 8) node.mtime = nowNs();
      return ERRNO_SUCCESS;
    },

    fd_close(fd: number): number {
      if (fd <= 3) return ERRNO_SUCCESS;
      if (!fds.has(fd)) return ERRNO_BADF;
      fds.delete(fd);
      return ERRNO_SUCCESS;
    },

    fd_seek(fd: number, offset: bigint, whence: number, newOffsetPtr: number): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      const node = vfs.get(entry.path);
      const len = node?.data?.length ?? 0;
      const off = Number(offset);
      let next = entry.offset;
      if (whence === 0) next = off;
      else if (whence === 1) next += off;
      else if (whence === 2) next = len + off;
      if (next < 0) return ERRNO_INVAL;
      entry.offset = next;
      view().setBigUint64(newOffsetPtr, BigInt(next), true);
      return ERRNO_SUCCESS;
    },

    fd_tell(fd: number, offsetPtr: number): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      view().setBigUint64(offsetPtr, BigInt(entry.offset), true);
      return ERRNO_SUCCESS;
    },

    fd_read(fd: number, iovsPtr: number, iovsLen: number, nreadPtr: number): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      const dv = view();
      if (entry.kind === "stdio") {
        dv.setUint32(nreadPtr, 0, true);
        return ERRNO_SUCCESS;
      }
      const node = vfs.get(entry.path);
      if (!node || node.type !== "file") return ERRNO_BADF;
      const src = node.data ?? new Uint8Array(0);
      const mem = u8();
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = dv.getUint32(iovsPtr + i * 8, true);
        const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
        const avail = Math.max(0, src.length - entry.offset);
        const n = Math.min(len, avail);
        if (n > 0) {
          mem.set(src.subarray(entry.offset, entry.offset + n), ptr);
          entry.offset += n;
          total += n;
        }
      }
      dv.setUint32(nreadPtr, total, true);
      return ERRNO_SUCCESS;
    },

    fd_pread(
      fd: number,
      iovsPtr: number,
      iovsLen: number,
      offset: bigint,
      nreadPtr: number,
    ): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      const node = vfs.get(entry.path);
      if (!node || node.type !== "file") return ERRNO_BADF;
      const dv = view();
      const src = node.data ?? new Uint8Array(0);
      const mem = u8();
      let cur = Number(offset);
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = dv.getUint32(iovsPtr + i * 8, true);
        const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
        const avail = Math.max(0, src.length - cur);
        const n = Math.min(len, avail);
        if (n > 0) {
          mem.set(src.subarray(cur, cur + n), ptr);
          cur += n;
          total += n;
        }
      }
      dv.setUint32(nreadPtr, total, true);
      return ERRNO_SUCCESS;
    },

    fd_write(fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      const dv = view();
      const mem = u8();
      let total = 0;

      if (fd === 1 || fd === 2) {
        for (let i = 0; i < iovsLen; i++) {
          const ptr = dv.getUint32(iovsPtr + i * 8, true);
          const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
          const text = decoder.decode(mem.subarray(ptr, ptr + len));
          flushLines(fd === 2, text);
          total += len;
        }
        dv.setUint32(nwrittenPtr, total, true);
        return ERRNO_SUCCESS;
      }

      const node = vfs.get(entry.path);
      if (!node || node.type !== "file") return ERRNO_BADF;
      if (entry.flags & FDFLAGS_APPEND) {
        entry.offset = node.data?.length ?? 0;
      }
      for (let i = 0; i < iovsLen; i++) {
        const ptr = dv.getUint32(iovsPtr + i * 8, true);
        const len = dv.getUint32(iovsPtr + i * 8 + 4, true);
        const slice = mem.subarray(ptr, ptr + len);
        const end = entry.offset + len;
        const cur = node.data ?? new Uint8Array(0);
        if (end > cur.length) {
          const grown = new Uint8Array(end);
          grown.set(cur);
          node.data = grown;
        }
        node.data?.set(slice, entry.offset);
        entry.offset = end;
        total += len;
      }
      node.mtime = nowNs();
      dv.setUint32(nwrittenPtr, total, true);
      emitMutation({
        op: "write",
        path: entry.path,
        bytes: node.data ? node.data.slice() : new Uint8Array(0),
      });
      return ERRNO_SUCCESS;
    },

    fd_readdir(
      fd: number,
      bufPtr: number,
      bufLen: number,
      cookie: bigint,
      bufUsedPtr: number,
    ): number {
      const entry = fds.get(fd);
      if (!entry) return ERRNO_BADF;
      const node = vfs.get(entry.path);
      if (!node || node.type !== "dir") return ERRNO_NOTDIR;
      const children = listChildren(entry.path);
      const dv = view();
      const mem = u8();
      let pos = 0;
      const startIdx = Number(cookie);
      for (let i = startIdx; i < children.length; i++) {
        const child = children[i];
        if (!child) continue;
        const nameBytes = encoder.encode(child.name);
        const recSize = 24 + nameBytes.length;
        if (pos + recSize > bufLen) {
          pos = bufLen;
          break;
        }
        dv.setBigUint64(bufPtr + pos + 0, BigInt(i + 1), true);
        dv.setBigUint64(bufPtr + pos + 8, BigInt(i + 2), true);
        dv.setUint32(bufPtr + pos + 16, nameBytes.length, true);
        dv.setUint8(
          bufPtr + pos + 20,
          child.node.type === "dir" ? FILETYPE_DIRECTORY : FILETYPE_REGULAR_FILE,
        );
        mem.set(nameBytes, bufPtr + pos + 24);
        pos += recSize;
      }
      dv.setUint32(bufUsedPtr, pos, true);
      return ERRNO_SUCCESS;
    },

    fd_sync(_fd: number): number {
      return ERRNO_SUCCESS;
    },

    path_open(
      dirFd: number,
      _dirFlags: number,
      pathPtr: number,
      pathLen: number,
      oflags: number,
      _fsRightsBase: bigint,
      _fsRightsInheriting: bigint,
      fdFlags: number,
      openedFdPtr: number,
    ): number {
      const fullPath = resolveFromDirFd(dirFd, readStr(pathPtr, pathLen));
      if (!fullPath) return ERRNO_BADF;
      let node = vfs.get(fullPath);

      if (node) {
        if (oflags & OFLAGS_CREAT && oflags & OFLAGS_EXCL) return ERRNO_EXIST;
        if (oflags & OFLAGS_DIRECTORY && node.type !== "dir") return ERRNO_NOTDIR;
        if (node.type === "file" && oflags & OFLAGS_TRUNC) {
          node.data = new Uint8Array(0);
          node.mtime = nowNs();
          emitMutation({ op: "write", path: fullPath, bytes: new Uint8Array(0) });
        }
      } else {
        if (!(oflags & OFLAGS_CREAT)) return ERRNO_NOENT;
        const pDir = parentDir(fullPath);
        if (!vfs.has(pDir)) ensureDir(pDir, true);
        node = { type: "file", data: new Uint8Array(0), mtime: nowNs() };
        vfs.set(fullPath, node);
        emitMutation({ op: "write", path: fullPath, bytes: new Uint8Array(0) });
      }

      const fd = nextFd++;
      fds.set(fd, { kind: "vfs", path: fullPath, offset: 0, flags: fdFlags });
      view().setUint32(openedFdPtr, fd, true);
      return ERRNO_SUCCESS;
    },

    path_filestat_get(
      dirFd: number,
      _flags: number,
      pathPtr: number,
      pathLen: number,
      bufPtr: number,
    ): number {
      const fullPath = resolveFromDirFd(dirFd, readStr(pathPtr, pathLen));
      if (!fullPath) return ERRNO_BADF;
      const node = vfs.get(fullPath);
      if (!node) return ERRNO_NOENT;
      writeFilestat(bufPtr, node, fullPath);
      return ERRNO_SUCCESS;
    },

    path_filestat_set_times(
      dirFd: number,
      _flags: number,
      pathPtr: number,
      pathLen: number,
      _atim: bigint,
      mtim: bigint,
      fstFlags: number,
    ): number {
      const fullPath = resolveFromDirFd(dirFd, readStr(pathPtr, pathLen));
      if (!fullPath) return ERRNO_BADF;
      const node = vfs.get(fullPath);
      if (!node) return ERRNO_NOENT;
      if (fstFlags & 4) node.mtime = mtim;
      else if (fstFlags & 8) node.mtime = nowNs();
      return ERRNO_SUCCESS;
    },

    path_create_directory(dirFd: number, pathPtr: number, pathLen: number): number {
      const fullPath = resolveFromDirFd(dirFd, readStr(pathPtr, pathLen));
      if (!fullPath) return ERRNO_BADF;
      if (vfs.has(fullPath)) return ERRNO_EXIST;
      ensureDir(fullPath, true);
      return ERRNO_SUCCESS;
    },

    path_unlink_file(dirFd: number, pathPtr: number, pathLen: number): number {
      const fullPath = resolveFromDirFd(dirFd, readStr(pathPtr, pathLen));
      if (!fullPath) return ERRNO_BADF;
      const node = vfs.get(fullPath);
      if (!node) return ERRNO_NOENT;
      if (node.type === "dir") return ERRNO_ISDIR;
      vfs.delete(fullPath);
      emitMutation({ op: "delete", path: fullPath });
      return ERRNO_SUCCESS;
    },

    path_remove_directory(dirFd: number, pathPtr: number, pathLen: number): number {
      const fullPath = resolveFromDirFd(dirFd, readStr(pathPtr, pathLen));
      if (!fullPath) return ERRNO_BADF;
      const node = vfs.get(fullPath);
      if (!node) return ERRNO_NOENT;
      if (node.type !== "dir") return ERRNO_NOTDIR;
      if (listChildren(fullPath).length > 0) return ERRNO_NOTEMPTY;
      vfs.delete(fullPath);
      emitMutation({ op: "delete", path: fullPath });
      return ERRNO_SUCCESS;
    },

    path_rename(
      oldFd: number,
      oldPtr: number,
      oldLen: number,
      newFd: number,
      newPtr: number,
      newLen: number,
    ): number {
      const src = resolveFromDirFd(oldFd, readStr(oldPtr, oldLen));
      const dst = resolveFromDirFd(newFd, readStr(newPtr, newLen));
      if (!src || !dst) return ERRNO_BADF;
      const node = vfs.get(src);
      if (!node) return ERRNO_NOENT;
      if (src === dst) return ERRNO_SUCCESS;
      ensureDir(parentDir(dst), true);
      if (node.type === "dir") {
        const prefix = `${src}/`;
        const moved: Array<[string, WasiNode]> = [];
        for (const [k, v] of vfs.entries()) {
          if (k === src || k.startsWith(prefix)) moved.push([k, v]);
        }
        for (const [oldPath] of moved) vfs.delete(oldPath);
        for (const [oldPath, v] of moved) {
          const suffix = oldPath === src ? "" : oldPath.slice(src.length);
          const nextPath = dst + suffix;
          vfs.set(nextPath, v);
          if (v.type === "dir") emitMutation({ op: "mkdir", path: nextPath });
          else
            emitMutation({
              op: "write",
              path: nextPath,
              bytes: v.data ? v.data.slice() : new Uint8Array(0),
            });
          if (v.xattrs) {
            for (const [xName, xVal] of v.xattrs.entries()) {
              emitMutation({ op: "xattr", path: nextPath, name: xName, bytes: xVal.slice() });
            }
          }
        }
        emitMutation({ op: "delete", path: src });
      } else {
        vfs.delete(src);
        vfs.set(dst, node);
        emitMutation({ op: "delete", path: src });
        emitMutation({
          op: "write",
          path: dst,
          bytes: node.data ? node.data.slice() : new Uint8Array(0),
        });
        if (node.xattrs) {
          for (const [xName, xVal] of node.xattrs.entries()) {
            emitMutation({ op: "xattr", path: dst, name: xName, bytes: xVal.slice() });
          }
        }
      }
      return ERRNO_SUCCESS;
    },

    path_readlink(): number {
      return ERRNO_NOSYS;
    },
    path_link(): number {
      return ERRNO_NOSYS;
    },
    path_symlink(): number {
      return ERRNO_NOSYS;
    },

    poll_oneoff(
      _inPtr: number,
      _outPtr: number,
      nsubscriptions: number,
      neventsPtr: number,
    ): number {
      view().setUint32(neventsPtr, nsubscriptions > 0 ? 1 : 0, true);
      return ERRNO_SUCCESS;
    },

    proc_exit(code: number): never {
      throw new Error(`WASI proc_exit(${String(code)})`);
    },
  };

  return {
    imports,
    setMemory(mem: WebAssembly.Memory) {
      memory = mem;
    },
    setMutationObserver(next: ((event: WasiMutationEvent) => void) | null) {
      observer = next;
    },
    mkdir(path: string) {
      ensureDir(path, false);
    },
    writeFile(path: string, bytes: Uint8Array) {
      const norm = normalizeWasiPath(path);
      ensureDir(parentDir(norm));
      vfs.set(norm, { type: "file", data: bytes.slice(), mtime: nowNs() });
    },
    readFile(path: string): Uint8Array | null {
      const node = vfs.get(normalizeWasiPath(path));
      if (!node || node.type !== "file") return null;
      return node.data ? node.data.slice() : new Uint8Array(0);
    },
    listPaths(): string[] {
      return [...vfs.keys()].sort((a, b) => a.localeCompare(b));
    },
    getXattr(path: string, name: string): Uint8Array | null {
      if (!name) return null;
      const node = vfs.get(normalizeWasiPath(path));
      const val = node?.xattrs?.get(name);
      return val === undefined ? null : val.slice();
    },
    setXattr(path: string, name: string, bytes: Uint8Array): boolean {
      if (!name) return false;
      const norm = normalizeWasiPath(path);
      const node = vfs.get(norm);
      if (!node) return false;
      const copy = bytes.slice();
      node.xattrs ??= new Map();
      node.xattrs.set(name, copy);
      emitMutation({ op: "xattr", path: norm, name, bytes: copy.slice() });
      return true;
    },
    removeXattr(path: string, name: string): boolean {
      if (!name) return false;
      const norm = normalizeWasiPath(path);
      const node = vfs.get(norm);
      if (!node?.xattrs?.has(name)) return false;
      node.xattrs.delete(name);
      if (node.xattrs.size === 0) delete node.xattrs;
      emitMutation({ op: "xattr", path: norm, name, bytes: null });
      return true;
    },
    listXattr(path: string): string[] | null {
      const node = vfs.get(normalizeWasiPath(path));
      if (!node) return null;
      if (!node.xattrs || node.xattrs.size === 0) return [];
      return [...node.xattrs.keys()].sort((a, b) => a.localeCompare(b));
    },
  };
}
