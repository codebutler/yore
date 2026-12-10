// Native host-directory mounts and imported browser folder-grant
// reauthorization (#2706). Each authorized mount is confined to its canonical
// directory root; pending grants from browser exports carry only labels until
// the user explicitly authorizes a real host directory or dismisses them.

import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  HostDirectoryError,
  type HostDirectoryGrant,
  type HostDirectoryHost,
  type HostDirectoryNode,
  type HostDirectoryOperations,
} from "../../sdk/platform/host-directory.ts";

export const NATIVE_HOST_MOUNTS_FILE = "yore-host-mounts.json";
export const NATIVE_HOST_MOUNTS_SCHEMA = 1;

export interface AuthorizedHostMountRecord {
  readonly key: string;
  readonly name: string;
  readonly status: "authorized";
  readonly path: string;
  readonly authorizedAt: number;
}

export interface PendingHostMountRecord {
  readonly key: string;
  readonly name: string;
  readonly status: "pending-reauthorization";
  readonly importedAt: number;
}

export interface DismissedHostMountRecord {
  readonly key: string;
  readonly name: string;
  readonly status: "dismissed";
  readonly dismissedAt: number;
}

export type NativeHostMountRecord =
  | AuthorizedHostMountRecord
  | PendingHostMountRecord
  | DismissedHostMountRecord;

export interface NativeHostMountStore {
  readonly schema: 1;
  readonly grants: readonly NativeHostMountRecord[];
}

export interface NativeHostDirectoryOptions {
  /** Prompts the user for a host folder (e.g. macOS NSOpenPanel). */
  readonly pickFolder?: (options?: {
    readonly title?: string;
    readonly message?: string;
  }) => Promise<string | null>;
  readonly now?: () => number;
}

export interface NativeHostDirectoryController extends HostDirectoryHost {
  pendingReauthorizations(): Promise<readonly PendingHostMountRecord[]>;
  authorizedMounts(): Promise<readonly AuthorizedHostMountRecord[]>;
  reauthorizePending(key: string, directoryPath?: string): Promise<HostDirectoryGrant | null>;
  dismissPending(key: string): Promise<void>;
  grantPath(grant: HostDirectoryGrant): string;
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid ${label}`);
  return value as Record<string, unknown>;
}

export function validateNativeHostMountStore(value: unknown): NativeHostMountStore {
  const raw = asObject(value, "native host-mount store");
  if (raw.schema !== NATIVE_HOST_MOUNTS_SCHEMA || !Array.isArray(raw.grants))
    throw new TypeError("Invalid native host-mount store schema");
  if (raw.grants.length > 4096) throw new TypeError("Too many native host-mount records");
  const seen = new Set<string>();
  const grants: NativeHostMountRecord[] = raw.grants.map((item: unknown) => {
    const row = asObject(item, "native host-mount record");
    if (
      typeof row.key !== "string" ||
      !row.key ||
      typeof row.name !== "string" ||
      !row.name ||
      seen.has(row.key)
    )
      throw new TypeError("Invalid or duplicate native host-mount record");
    seen.add(row.key);
    if (row.status === "authorized") {
      if (
        typeof row.path !== "string" ||
        !row.path.startsWith("/") ||
        row.path.includes("\0") ||
        typeof row.authorizedAt !== "number" ||
        !Number.isFinite(row.authorizedAt)
      )
        throw new TypeError("Invalid authorized host-mount record");
      return {
        key: row.key,
        name: row.name,
        status: "authorized",
        path: row.path,
        authorizedAt: row.authorizedAt,
      };
    }
    if (row.status === "pending-reauthorization") {
      if (typeof row.importedAt !== "number" || !Number.isFinite(row.importedAt))
        throw new TypeError("Invalid pending host-mount record");
      return {
        key: row.key,
        name: row.name,
        status: "pending-reauthorization",
        importedAt: row.importedAt,
      };
    }
    if (row.status === "dismissed") {
      if (typeof row.dismissedAt !== "number" || !Number.isFinite(row.dismissedAt))
        throw new TypeError("Invalid dismissed host-mount record");
      return {
        key: row.key,
        name: row.name,
        status: "dismissed",
        dismissedAt: row.dismissedAt,
      };
    }
    throw new TypeError("Unknown native host-mount record status");
  });
  return { schema: 1, grants };
}

export async function readNativeHostMountStore(
  profileDirectory: string,
): Promise<NativeHostMountStore> {
  const filePath = join(resolve(profileDirectory), NATIVE_HOST_MOUNTS_FILE);
  try {
    const text = await readFile(filePath, "utf8");
    return validateNativeHostMountStore(JSON.parse(text));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schema: 1, grants: [] };
    throw error;
  }
}

export async function writeNativeHostMountStore(
  profileDirectory: string,
  store: NativeHostMountStore,
): Promise<string> {
  const validated = validateNativeHostMountStore(store);
  const root = resolve(profileDirectory);
  const target = join(root, NATIVE_HOST_MOUNTS_FILE);
  const temp = join(root, `.${NATIVE_HOST_MOUNTS_FILE}.${crypto.randomUUID()}.writing`);
  const text = JSON.stringify(validated, null, 2) + "\n";
  await writeFile(temp, text, { mode: 0o600 });
  try {
    const handle = await open(temp, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return text;
}

export async function verifyHostDirectoryPath(directoryPath: string): Promise<string> {
  if (typeof directoryPath !== "string" || !directoryPath.trim() || directoryPath.includes("\0"))
    throw new HostDirectoryError("Host folder path is invalid", "EINVAL");
  const resolved = resolve(directoryPath);
  let canonical: string;
  try {
    canonical = await realpath(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "ENOENT";
    throw new HostDirectoryError(`Host folder is unavailable: ${resolved}`, code);
  }
  const info = await lstat(canonical);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new HostDirectoryError(`Host mount target is not a directory: ${canonical}`, "ENOTDIR");
  return canonical;
}

function segmentsOf(subPath: string): string[] {
  if (subPath.includes("\0")) throw new HostDirectoryError("Invalid host path", "EINVAL");
  const parts = subPath.split("/").filter(Boolean);
  for (const part of parts) {
    if (part === "." || part === ".." || part.includes("\\"))
      throw new HostDirectoryError(`Path escapes host folder: ${subPath}`, "EACCES");
  }
  return parts;
}

function isWithinRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root === "/" ? "/" : `${root}${sep}`);
}

async function resolveExistingInside(root: string, subPath: string): Promise<string | null> {
  const parts = segmentsOf(subPath);
  const raw = parts.length ? join(root, ...parts) : root;
  let canonical: string;
  try {
    canonical = await realpath(raw);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw new HostDirectoryError(`Cannot access ${subPath}`, code ?? "EIO");
  }
  if (!isWithinRoot(root, canonical))
    throw new HostDirectoryError(`Path escapes host folder: ${subPath}`, "EACCES");
  return canonical;
}

async function resolveTargetInside(root: string, subPath: string): Promise<string> {
  const parts = segmentsOf(subPath);
  if (!parts.length) return root;
  const raw = join(root, ...parts);
  const parent = dirname(raw);
  let canonicalParent: string;
  try {
    canonicalParent = await realpath(parent);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "ENOENT";
    throw new HostDirectoryError(`No such parent directory for ${subPath}`, code);
  }
  if (!isWithinRoot(root, canonicalParent))
    throw new HostDirectoryError(`Path escapes host folder: ${subPath}`, "EACCES");
  const candidate = join(canonicalParent, basename(raw));
  try {
    const info = await lstat(candidate);
    if (info.isSymbolicLink()) {
      const target = await realpath(candidate);
      if (!isWithinRoot(root, target))
        throw new HostDirectoryError(`Symlink escapes host folder: ${subPath}`, "EACCES");
    }
  } catch (error) {
    if (error instanceof HostDirectoryError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new HostDirectoryError(
        `Cannot inspect ${subPath}`,
        (error as NodeJS.ErrnoException).code ?? "EIO",
      );
  }
  return candidate;
}

async function nodeForPath(fullPath: string, name: string): Promise<HostDirectoryNode> {
  const info = await stat(fullPath);
  if (info.isDirectory()) return { kind: "directory", name };
  return {
    kind: "file",
    name,
    mime: "",
    size: info.size,
    modifiedAt: info.mtimeMs,
  };
}

interface GrantMeta {
  readonly key: string;
  readonly name: string;
  readonly path: string;
}

/** Create a profile-scoped native HostDirectoryHost with persistence and
 * reauthorization controls for browser-migrated folder grants. */
export function createNativeHostDirectory(
  profileDirectory: string,
  options: NativeHostDirectoryOptions = {},
): NativeHostDirectoryController {
  const profileRoot = resolve(profileDirectory);
  const now = options.now ?? (() => Date.now());
  const metaByGrant = new WeakMap<object, GrantMeta>();

  function makeGrant(meta: GrantMeta): HostDirectoryGrant {
    const grant = Object.create(null) as HostDirectoryGrant;
    metaByGrant.set(grant, meta);
    return grant;
  }

  function metaOf(grant: HostDirectoryGrant): GrantMeta {
    const meta = metaByGrant.get(grant);
    if (!meta)
      throw new HostDirectoryError("Native host directory grant is no longer available", "EACCES");
    return meta;
  }

  const operations: HostDirectoryOperations = {
    async list(grant, subPath) {
      const { path: root } = metaOf(grant);
      const target = await resolveExistingInside(root, subPath);
      if (!target) throw new HostDirectoryError(`No such path: ${subPath}`, "ENOENT");
      const info = await stat(target);
      if (!info.isDirectory())
        throw new HostDirectoryError(`Not a directory: ${subPath}`, "ENOTDIR");
      const entries = await readdir(target);
      const nodes: HostDirectoryNode[] = [];
      for (const name of entries) {
        const child = join(target, name);
        let canonical: string;
        try {
          canonical = await realpath(child);
        } catch {
          continue;
        }
        if (!isWithinRoot(root, canonical)) continue;
        nodes.push(await nodeForPath(canonical, name));
      }
      nodes.sort((a, b) => a.name.localeCompare(b.name));
      return nodes;
    },

    async stat(grant, subPath) {
      const { path: root } = metaOf(grant);
      const target = await resolveExistingInside(root, subPath);
      if (!target) return null;
      const parts = segmentsOf(subPath);
      return nodeForPath(target, parts.at(-1) ?? metaOf(grant).name);
    },

    async readBlob(grant, subPath) {
      const { path: root } = metaOf(grant);
      const target = await resolveExistingInside(root, subPath);
      if (!target) throw new HostDirectoryError(`No such path: ${subPath}`, "ENOENT");
      const info = await stat(target);
      if (info.isDirectory()) throw new HostDirectoryError(`Is a directory: ${subPath}`, "EISDIR");
      const bytes = await readFile(target);
      return new Blob([bytes]);
    },

    async write(grant, subPath, content) {
      const { path: root } = metaOf(grant);
      if (!segmentsOf(subPath).length)
        throw new HostDirectoryError("Cannot write the volume root", "EISDIR");
      const target = await resolveTargetInside(root, subPath);
      await writeFile(target, new Uint8Array(await content.arrayBuffer()));
    },

    async mkdir(grant, subPath) {
      const { path: root } = metaOf(grant);
      const parts = segmentsOf(subPath);
      if (!parts.length) return;
      let current = root;
      for (const part of parts) {
        current = join(current, part);
        try {
          const info = await lstat(current);
          if (info.isSymbolicLink()) {
            const canonical = await realpath(current);
            if (!isWithinRoot(root, canonical))
              throw new HostDirectoryError(`Symlink escapes host folder: ${subPath}`, "EACCES");
          } else if (!info.isDirectory()) {
            throw new HostDirectoryError(`Not a directory: ${subPath}`, "ENOTDIR");
          }
        } catch (error) {
          if (error instanceof HostDirectoryError) throw error;
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            await mkdir(current);
          } else {
            throw error;
          }
        }
      }
    },

    async patch(grant, subPath, content) {
      const { path: root } = metaOf(grant);
      const target = await resolveExistingInside(root, subPath);
      if (!target) throw new HostDirectoryError(`No such path: ${subPath}`, "ENOENT");
      const info = await stat(target);
      if (info.isDirectory()) return;
      await writeFile(target, new Uint8Array(await content.arrayBuffer()));
    },

    async remove(grant, subPath) {
      const { path: root } = metaOf(grant);
      if (!segmentsOf(subPath).length)
        throw new HostDirectoryError("Cannot remove the volume root", "EBUSY");
      const target = await resolveExistingInside(root, subPath);
      if (!target) throw new HostDirectoryError(`No such path: ${subPath}`, "ENOENT");
      if (target === root) throw new HostDirectoryError("Cannot remove the volume root", "EBUSY");
      await rm(target, { recursive: true, force: false });
    },

    async move(grant, source, destination) {
      const { path: root } = metaOf(grant);
      if (!segmentsOf(source).length)
        throw new HostDirectoryError("Cannot move the volume root", "EBUSY");
      const from = await resolveExistingInside(root, source);
      if (!from) throw new HostDirectoryError(`No such path: ${source}`, "ENOENT");
      const to = await resolveTargetInside(root, destination);
      await rename(from, to);
    },
  };

  function canPickHostDirectory(): boolean {
    return typeof options.pickFolder === "function";
  }

  async function pickHostDirectory(): Promise<HostDirectoryGrant | null> {
    if (!options.pickFolder)
      throw new HostDirectoryError("Host folder picker is unavailable on this host", "ENOTSUP");
    const picked = await options.pickFolder({ title: "Mount Host Folder" });
    if (!picked) return null;
    const canonical = await verifyHostDirectoryPath(picked);
    return makeGrant({
      key: crypto.randomUUID(),
      name: basename(canonical) || "Host Folder",
      path: canonical,
    });
  }

  async function rememberHostDirectory(grant: HostDirectoryGrant): Promise<void> {
    const meta = metaOf(grant);
    const store = await readNativeHostMountStore(profileRoot);
    const remaining = store.grants.filter((row) => row.key !== meta.key);
    const record: AuthorizedHostMountRecord = {
      key: meta.key,
      name: meta.name,
      status: "authorized",
      path: meta.path,
      authorizedAt: now(),
    };
    await writeNativeHostMountStore(profileRoot, {
      schema: 1,
      grants: [...remaining, record],
    });
  }

  async function rememberedHostDirectories(): Promise<HostDirectoryGrant[]> {
    const store = await readNativeHostMountStore(profileRoot);
    const out: HostDirectoryGrant[] = [];
    for (const row of store.grants) {
      if (row.status !== "authorized") continue;
      try {
        const canonical = await verifyHostDirectoryPath(row.path);
        out.push(makeGrant({ key: row.key, name: row.name, path: canonical }));
      } catch {
        // An authorized directory removed externally is skipped cleanly without crashing boot.
      }
    }
    return out;
  }

  async function forgetHostDirectory(grant: HostDirectoryGrant): Promise<void> {
    const meta = metaOf(grant);
    const store = await readNativeHostMountStore(profileRoot);
    await writeNativeHostMountStore(profileRoot, {
      schema: 1,
      grants: store.grants.filter((row) => row.key !== meta.key),
    });
  }

  return {
    operations,
    canPickHostDirectory,
    pickHostDirectory,
    hostDirectoryName: (grant) => metaOf(grant).name,
    hostDirectoryKey: (grant) => metaOf(grant).key,
    sameHostDirectory: (first, second) =>
      Promise.resolve(metaOf(first).path === metaOf(second).path),
    rememberHostDirectory,
    rememberedHostDirectories,
    forgetHostDirectory,
    grantPath: (grant) => metaOf(grant).path,

    async pendingReauthorizations(): Promise<readonly PendingHostMountRecord[]> {
      const store = await readNativeHostMountStore(profileRoot);
      return store.grants.filter(
        (row): row is PendingHostMountRecord => row.status === "pending-reauthorization",
      );
    },

    async authorizedMounts(): Promise<readonly AuthorizedHostMountRecord[]> {
      const store = await readNativeHostMountStore(profileRoot);
      return store.grants.filter(
        (row): row is AuthorizedHostMountRecord => row.status === "authorized",
      );
    },

    async reauthorizePending(
      key: string,
      directoryPath?: string,
    ): Promise<HostDirectoryGrant | null> {
      const store = await readNativeHostMountStore(profileRoot);
      const pending = store.grants.find(
        (row): row is PendingHostMountRecord =>
          row.key === key && row.status === "pending-reauthorization",
      );
      if (!pending) throw new Error(`No pending host folder grant for key: ${key}`);
      let chosen = directoryPath ?? null;
      if (chosen === null) {
        if (!options.pickFolder)
          throw new HostDirectoryError("Host folder picker is unavailable on this host", "ENOTSUP");
        chosen = await options.pickFolder({
          title: `Reauthorize “${pending.name}”`,
          message: `Select the local folder corresponding to your browser mount “${pending.name}”.`,
        });
        if (!chosen) return null;
      }
      const canonical = await verifyHostDirectoryPath(chosen);
      const updated: AuthorizedHostMountRecord = {
        key: pending.key,
        name: basename(canonical) || pending.name,
        status: "authorized",
        path: canonical,
        authorizedAt: now(),
      };
      await writeNativeHostMountStore(profileRoot, {
        schema: 1,
        grants: store.grants.map((row) => (row.key === key ? updated : row)),
      });
      return makeGrant({ key: updated.key, name: updated.name, path: updated.path });
    },

    async dismissPending(key: string): Promise<void> {
      const store = await readNativeHostMountStore(profileRoot);
      const pending = store.grants.find(
        (row): row is PendingHostMountRecord =>
          row.key === key && row.status === "pending-reauthorization",
      );
      if (!pending) throw new Error(`No pending host folder grant for key: ${key}`);
      const dismissed: DismissedHostMountRecord = {
        key: pending.key,
        name: pending.name,
        status: "dismissed",
        dismissedAt: now(),
      };
      await writeNativeHostMountStore(profileRoot, {
        schema: 1,
        grants: store.grants.map((row) => (row.key === key ? dismissed : row)),
      });
    },
  };
}
