// Host-directory capability. Native File System Access handles, picker state,
// permissions, and persistence stay in this platform module. Program code
// receives only an opaque grant and semantic path operations.

type PermissionMode = "read" | "readwrite";

type NativeFile = Blob & {
  name: string;
  lastModified: number;
};

type NativeWritable = {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
};

type NativeFileHandle = {
  kind: "file";
  name: string;
  getFile(): Promise<NativeFile>;
  createWritable(): Promise<NativeWritable>;
  move?(parent: NativeDirectory, name: string): Promise<void>;
};

type NativeChild = NativeDirectory | NativeFileHandle;

interface NativeDirectory {
  kind: "directory";
  name: string;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<NativeDirectory>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<NativeFileHandle>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
  values(): AsyncIterable<NativeChild>;
  queryPermission?(opts: { mode: PermissionMode }): Promise<string>;
  requestPermission?(opts: { mode: PermissionMode }): Promise<string>;
  isSameEntry?(other: NativeDirectory): Promise<boolean>;
}

type PickerGlobal = {
  showDirectoryPicker?: (opts: { mode: PermissionMode }) => Promise<NativeDirectory>;
};

declare const hostDirectoryBrand: unique symbol;

/** An opaque, platform-owned grant for one host directory. */
export type HostDirectoryGrant = {
  readonly [hostDirectoryBrand]: true;
};

export type HostDirectoryNode =
  | {
      kind: "directory";
      name: string;
    }
  | {
      kind: "file";
      name: string;
      mime: string;
      size?: number;
      modifiedAt?: number;
    };

export class HostDirectoryError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "HostDirectoryError";
    this.code = code;
  }
}

export interface HostDirectoryOperations {
  list(grant: HostDirectoryGrant, path: string): Promise<HostDirectoryNode[]>;
  stat(grant: HostDirectoryGrant, path: string): Promise<HostDirectoryNode | null>;
  readBlob(grant: HostDirectoryGrant, path: string): Promise<Blob>;
  write(grant: HostDirectoryGrant, path: string, content: Blob): Promise<void>;
  mkdir(grant: HostDirectoryGrant, path: string): Promise<void>;
  patch(grant: HostDirectoryGrant, path: string, content: Blob): Promise<void>;
  remove(grant: HostDirectoryGrant, path: string): Promise<void>;
  move(grant: HostDirectoryGrant, source: string, destination: string): Promise<void>;
}

type GrantMeta = { key: string; name: string };
const nativeByGrant = new WeakMap<object, NativeDirectory>();
const metaByGrant = new WeakMap<object, GrantMeta>();

function grantFor(
  native: NativeDirectory,
  key = String(globalThis.crypto.randomUUID()),
): HostDirectoryGrant {
  const grant = Object.create(null) as HostDirectoryGrant;
  nativeByGrant.set(grant, native);
  metaByGrant.set(grant, { key, name: native.name });
  return grant;
}

function nativeFor(grant: HostDirectoryGrant): NativeDirectory {
  const native = nativeByGrant.get(grant);
  if (!native)
    throw new HostDirectoryError("Host directory grant is no longer available", "EACCES");
  return native;
}

function metaFor(grant: HostDirectoryGrant): GrantMeta {
  const meta = metaByGrant.get(grant);
  if (!meta) throw new HostDirectoryError("Host directory grant is no longer available", "EACCES");
  return meta;
}

function segmentsOf(path: string): string[] {
  return path.split("/").filter(Boolean);
}

function dirnameOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function basenameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

async function ensurePermission(grant: HostDirectoryGrant, mode: PermissionMode): Promise<void> {
  const native = nativeFor(grant);
  if (typeof native.queryPermission !== "function") return;
  let state = await native.queryPermission({ mode });
  if (state === "prompt" && typeof native.requestPermission === "function") {
    try {
      state = await native.requestPermission({ mode });
    } catch {
      state = "prompt";
    }
  }
  if (state !== "granted") {
    throw new HostDirectoryError(
      "Permission to access the host folder was not granted — double-click the volume to re-authorize",
      "EACCES",
    );
  }
}

async function directoryAt(
  root: NativeDirectory,
  path: string,
  create = false,
): Promise<NativeDirectory> {
  let directory = root;
  for (const segment of segmentsOf(path)) {
    try {
      directory = await directory.getDirectoryHandle(segment, { create });
    } catch (error) {
      if (error instanceof Error && error.name === "NotFoundError") {
        throw new HostDirectoryError(`No such path: ${path}`, "ENOENT");
      }
      throw error;
    }
  }
  return directory;
}

type Resolved =
  | { kind: "directory"; handle: NativeDirectory; parent: NativeDirectory | null; name: string }
  | { kind: "file"; handle: NativeFileHandle; parent: NativeDirectory; name: string };

async function resolve(root: NativeDirectory, path: string): Promise<Resolved | null> {
  if (path === "/") return { kind: "directory", handle: root, parent: null, name: root.name };
  let parent: NativeDirectory;
  try {
    parent = await directoryAt(root, dirnameOf(path));
  } catch (error) {
    if (error instanceof HostDirectoryError && error.code === "ENOENT") return null;
    throw error;
  }
  const name = basenameOf(path);
  try {
    return { kind: "file", handle: await parent.getFileHandle(name), parent, name };
  } catch {
    // Not a file; try a directory below.
  }
  try {
    return { kind: "directory", handle: await parent.getDirectoryHandle(name), parent, name };
  } catch {
    return null;
  }
}

async function nodeForFile(handle: NativeFileHandle): Promise<HostDirectoryNode> {
  const node: HostDirectoryNode = { kind: "file", name: handle.name, mime: "" };
  try {
    const file = await handle.getFile();
    return {
      kind: "file",
      name: handle.name,
      mime: file.type,
      size: file.size,
      modifiedAt: file.lastModified,
    };
  } catch {
    return node;
  }
}

function nodeForDirectory(name: string): HostDirectoryNode {
  return { kind: "directory", name };
}

async function stat(grant: HostDirectoryGrant, path: string): Promise<HostDirectoryNode | null> {
  await ensurePermission(grant, "read");
  const found = await resolve(nativeFor(grant), path);
  if (!found) return null;
  return found.kind === "directory" ? nodeForDirectory(found.name) : nodeForFile(found.handle);
}

const browserOperations: HostDirectoryOperations = {
  async list(grant, path) {
    await ensurePermission(grant, "read");
    const found = await resolve(nativeFor(grant), path);
    if (!found) throw new HostDirectoryError(`No such path: ${path}`, "ENOENT");
    if (found.kind !== "directory")
      throw new HostDirectoryError(`Not a directory: ${path}`, "ENOTDIR");
    const nodes: HostDirectoryNode[] = [];
    for await (const child of found.handle.values()) {
      nodes.push(
        child.kind === "directory" ? nodeForDirectory(child.name) : await nodeForFile(child),
      );
    }
    nodes.sort((a, b) => a.name.localeCompare(b.name));
    return nodes;
  },

  stat,

  async readBlob(grant, path) {
    await ensurePermission(grant, "read");
    const found = await resolve(nativeFor(grant), path);
    if (!found) throw new HostDirectoryError(`No such path: ${path}`, "ENOENT");
    if (found.kind !== "file") throw new HostDirectoryError(`Is a directory: ${path}`, "EISDIR");
    const file = await found.handle.getFile();
    return file.type ? file : file.slice(0, file.size, "");
  },

  async write(grant, path, content) {
    await ensurePermission(grant, "readwrite");
    if (path === "/") throw new HostDirectoryError("Cannot write the volume root", "EISDIR");
    const parent = await directoryAt(nativeFor(grant), dirnameOf(path));
    const handle = await parent.getFileHandle(basenameOf(path), { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(content);
    } catch (error) {
      await writable.abort?.().catch(() => {});
      throw error;
    }
    await writable.close();
  },

  async mkdir(grant, path) {
    await ensurePermission(grant, "readwrite");
    if (path === "/") return;
    await directoryAt(nativeFor(grant), path, true);
  },

  async patch(grant, path, content) {
    await ensurePermission(grant, "readwrite");
    const found = await resolve(nativeFor(grant), path);
    if (!found) throw new HostDirectoryError(`No such path: ${path}`, "ENOENT");
    if (found.kind !== "file") return;
    const writable = await found.handle.createWritable();
    try {
      await writable.write(content);
    } catch (error) {
      await writable.abort?.().catch(() => {});
      throw error;
    }
    await writable.close();
  },

  async remove(grant, path) {
    await ensurePermission(grant, "readwrite");
    if (path === "/") throw new HostDirectoryError("Cannot remove the volume root", "EBUSY");
    const found = await resolve(nativeFor(grant), path);
    if (!found) throw new HostDirectoryError(`No such path: ${path}`, "ENOENT");
    await found.parent!.removeEntry(found.name, { recursive: true });
  },

  async move(grant, source, destination) {
    await ensurePermission(grant, "readwrite");
    if (source === "/") throw new HostDirectoryError("Cannot move the volume root", "EBUSY");
    const found = await resolve(nativeFor(grant), source);
    if (!found) throw new HostDirectoryError(`No such path: ${source}`, "ENOENT");
    if (found.kind === "directory") {
      throw new HostDirectoryError("Host folders cannot be renamed or moved", "ENOTSUP");
    }
    if (typeof found.handle.move !== "function") {
      throw new HostDirectoryError("This browser cannot rename host files", "ENOTSUP");
    }
    const destinationParent = await directoryAt(nativeFor(grant), dirnameOf(destination));
    await found.handle.move(destinationParent, basenameOf(destination));
  },
};

/** The browser-backed semantic path API used by the VFS backend. */
export const hostDirectoryOperations: HostDirectoryOperations = browserOperations;

/** Whether the browser exposes the host-directory picker. */
export function canPickHostDirectory(): boolean {
  return typeof (globalThis as PickerGlobal).showDirectoryPicker === "function";
}

/** Pick a directory during a user gesture, returning null when cancelled. */
export async function pickHostDirectory(): Promise<HostDirectoryGrant | null> {
  if (!canPickHostDirectory()) {
    throw new Error("This browser can't mount host folders (File System Access API missing)");
  }
  try {
    const native = await (globalThis as PickerGlobal).showDirectoryPicker!({ mode: "readwrite" });
    return grantFor(native);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return null;
    throw error;
  }
}

/** Name shown for a granted directory's mounted volume. */
export function hostDirectoryName(grant: HostDirectoryGrant): string {
  return metaFor(grant).name;
}

/** Stable platform key used to identify a persisted grant. */
export function hostDirectoryKey(grant: HostDirectoryGrant): string {
  return metaFor(grant).key;
}

/** Compare two grants using the browser's native entry identity when present. */
export async function sameHostDirectory(
  first: HostDirectoryGrant,
  second: HostDirectoryGrant,
): Promise<boolean> {
  const a = nativeFor(first);
  const b = nativeFor(second);
  return typeof a.isSameEntry === "function" ? a.isSameEntry(b) : a === b;
}

const DB_NAME = "yore-host-mounts";
const STORE = "handles";

type RememberedRow = { key: string; name?: string; handle?: NativeDirectory };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "key" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbOp<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const result = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve((result.result ?? result) as T);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Persist a grant for remounting on the next page load. */
export function rememberHostDirectory(grant: HostDirectoryGrant): Promise<void> {
  const meta = metaFor(grant);
  return idbOp("readwrite", (store) => {
    store.put({ key: meta.key, name: meta.name, handle: nativeFor(grant) });
    return store.get(meta.key);
  }).then(() => {});
}

/** Restore every previously persisted grant. Failed/unavailable stores yield an empty list. */
export async function rememberedHostDirectories(): Promise<HostDirectoryGrant[]> {
  try {
    const rows = await idbOp<RememberedRow[]>("readonly", (store) => store.getAll());
    return rows.flatMap((row) => (row?.handle ? [grantFor(row.handle, row.key)] : []));
  } catch {
    return [];
  }
}

/** Forget a persisted grant after ejecting its mount. */
export async function forgetHostDirectory(grant: HostDirectoryGrant): Promise<void> {
  await idbOp("readwrite", (store) => store.delete(hostDirectoryKey(grant)));
}
