import { contentChanged, payloadSize, pruneVersions } from "./versions-policy.ts";
import {
  USER_FS_ROOT_ID,
  type UserFsBackend,
  type UserFsReadTransaction,
  type UserFsStorage,
  type UserFsWriteTransaction,
  type UserRecord,
  type VersionListRow,
  type VersionRow,
} from "./user-fs-contract.ts";

function basename(path: string) {
  if (path === "/" || !path) return "";
  return path.slice(path.lastIndexOf("/") + 1);
}

function dirname(path: string) {
  if (path === "/" || !path) return "/";
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

function splitPath(subPath: string) {
  if (!subPath || subPath === "/") return [];
  return subPath.replace(/^\/+/, "").split("/");
}

async function resolveSubPath(tx: UserFsReadTransaction, subPath: string) {
  if (!subPath || subPath === "/") return tx.getRecord(USER_FS_ROOT_ID);
  let current = await tx.getRecord(USER_FS_ROOT_ID);
  for (const segment of splitPath(subPath)) {
    if (!current) return null;
    current = await tx.getChild(current.id, segment);
  }
  return current;
}

async function pathOf(
  tx: UserFsReadTransaction,
  record: Pick<UserRecord, "id" | "parentId" | "name"> | null | undefined,
) {
  if (!record) return null;
  if (record.id === USER_FS_ROOT_ID) return "/";
  const segments = [record.name];
  let current: Pick<UserRecord, "id" | "parentId" | "name"> | null = record;
  while (current?.parentId && current.parentId !== USER_FS_ROOT_ID) {
    current = await tx.getRecord(current.parentId);
    if (!current) return null;
    segments.unshift(current.name);
  }
  return "/" + segments.join("/");
}

async function withPath<T extends Pick<UserRecord, "id" | "parentId" | "name">>(
  tx: UserFsReadTransaction,
  record: T | null | undefined,
): Promise<(T & { path: string | null }) | null> {
  if (!record) return null;
  return { ...record, path: await pathOf(tx, record) };
}

async function maybeCaptureVersion(
  tx: UserFsWriteTransaction,
  prior: UserRecord | null | undefined,
  next: UserRecord,
  now: () => number,
) {
  if (!prior || prior.type === "folder") return;
  if (prior.versioning === false || next.versioning === false) return;
  if (!contentChanged(prior, next)) return;
  await tx.addVersionSnapshot({
    recordId: prior.id,
    ts: prior.modifiedAt || now(),
    size: payloadSize(prior),
    snapshot: { ...prior },
  });
  const all = await tx.listVersions(prior.id);
  const drop = pruneVersions(
    all.map(({ vid, ts, size }) => ({ vid, ts, size })),
    now(),
  );
  for (const vid of drop) await tx.deleteVersion(vid);
}

function defaultCreateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "r-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/** Shared inode/path/version behavior. Storage adapters own only persistence. */
export function createUserFs({
  storage,
  now = Date.now,
  createId = defaultCreateId,
}: {
  storage: UserFsStorage;
  now?: () => number;
  createId?: () => string;
}): UserFsBackend {
  const prepare = (input: object) => storage.prepareInput(input);

  const backend: UserFsBackend = {
    name: "userFS",
    rootId: USER_FS_ROOT_ID,

    async init() {
      await storage.ready();
      await backend.purgePhantomRootChildren();
    },

    dispose() {
      return storage.dispose();
    },

    purgePhantomRootChildren() {
      return storage.write(async (tx) => {
        const children = await tx.listChildren(USER_FS_ROOT_ID);
        for (const child of children) {
          if (child.name !== "" || child.id === USER_FS_ROOT_ID) continue;
          await tx.purgeVersions(child.id);
          await tx.deleteRecord(child.id);
        }
      });
    },

    list(subPath) {
      return storage.read(async (tx) => {
        const parent = await resolveSubPath(tx, subPath);
        if (!parent) return [];
        const children = await tx.listChildren(parent.id);
        const parentPath = await pathOf(tx, parent);
        return children
          .filter((child) => child.name !== "")
          .map((child) => ({
            ...child,
            path: parentPath === "/" ? "/" + child.name : parentPath + "/" + child.name,
          }));
      });
    },

    stat(subPath) {
      return storage.read(async (tx) => withPath(tx, await resolveSubPath(tx, subPath)));
    },

    async read(subPath) {
      const record = await backend.stat(subPath);
      if (!record) throw new Error("ENOENT: " + subPath);
      return record;
    },

    async write(subPath, record) {
      const prepared = await prepare(record);
      return storage.write(async (tx) => {
        if (!subPath || subPath === "/") {
          const existing = await tx.getRecord(USER_FS_ROOT_ID);
          if (!existing) throw new Error("ENOENT: root");
          const next: UserRecord = {
            ...existing,
            ...prepared,
            id: USER_FS_ROOT_ID,
            parentId: null,
            name: "",
            modifiedAt: now(),
          } as UserRecord;
          await maybeCaptureVersion(tx, existing, next, now);
          return { ...(await tx.putRecord(next)), path: "/" };
        }
        const name = basename(subPath);
        if (!name) throw new Error("EINVAL: empty path segment: " + subPath);
        const parentPath = dirname(subPath);
        const parent = await resolveSubPath(tx, parentPath);
        if (!parent || parent.type !== "folder") {
          throw new Error("ENOENT: parent not found: " + parentPath);
        }
        const existing = await tx.getChild(parent.id, name);
        const next: UserRecord = {
          ...prepared,
          id: existing?.id || createId(),
          parentId: parent.id,
          name,
          modifiedAt: now(),
        } as UserRecord;
        await maybeCaptureVersion(tx, existing, next, now);
        return { ...(await tx.putRecord(next)), path: subPath };
      });
    },

    async mkdir(subPath, init) {
      const existing = await backend.stat(subPath);
      if (existing) {
        if (existing.type === "folder") return existing;
        throw new Error("EEXIST: " + subPath + " (not a folder)");
      }
      if (!subPath || subPath === "/") throw new Error("EEXIST: / (root)");
      return backend.write(subPath, { type: "folder", ...init });
    },

    async patch(subPath, partial) {
      const existing = await backend.read(subPath);
      return backend.write(subPath, { ...existing, ...partial });
    },

    remove(subPath) {
      return storage.write(async (tx) => {
        const record = await resolveSubPath(tx, subPath);
        if (!record) return;
        await tx.purgeVersions(record.id);
        await tx.deleteRecord(record.id);
      });
    },

    move(srcSubPath, dstSubPath) {
      return storage.write(async (tx) => {
        const record = await resolveSubPath(tx, srcSubPath);
        if (!record) throw new Error("ENOENT: " + srcSubPath);
        const destinationName = basename(dstSubPath);
        const destinationParentPath = dirname(dstSubPath);
        const destinationParent = await resolveSubPath(tx, destinationParentPath);
        if (!destinationParent || destinationParent.type !== "folder") {
          throw new Error("ENOENT: dst parent not found: " + destinationParentPath);
        }
        const clash = await tx.getChild(destinationParent.id, destinationName);
        if (clash && clash.id !== record.id) {
          await tx.purgeVersions(clash.id);
          await tx.deleteRecord(clash.id);
        }
        const updated: UserRecord = {
          ...record,
          parentId: destinationParent.id,
          name: destinationName,
          modifiedAt: now(),
        };
        await tx.putRecord(updated);
        return { ...updated, path: dstSubPath };
      });
    },

    statById(id) {
      return storage.read(async (tx) => withPath(tx, await tx.getRecord(id)));
    },

    async readById(id) {
      const record = await backend.statById(id);
      if (!record) throw new Error("ENOENT: id " + id);
      return record;
    },

    async writeById(id, record) {
      const prepared = await prepare(record);
      return storage.write(async (tx) => {
        const existing = await tx.getRecord(id);
        if (!existing) throw new Error("ENOENT: id " + id);
        const next: UserRecord = {
          ...prepared,
          id: existing.id,
          parentId: existing.parentId,
          name: existing.name,
          modifiedAt: now(),
        } as UserRecord;
        await maybeCaptureVersion(tx, existing, next, now);
        await tx.putRecord(next);
        const result = await withPath(tx, next);
        if (!result) throw new Error("ENOENT: id " + id);
        return result;
      });
    },

    async patchById(id, partial) {
      const prepared = await prepare(partial);
      return storage.write(async (tx) => {
        const existing = await tx.getRecord(id);
        if (!existing) throw new Error("ENOENT: id " + id);
        const next: UserRecord = {
          ...existing,
          ...prepared,
          id,
          parentId: existing.parentId,
          name: existing.name,
          modifiedAt: now(),
        };
        await maybeCaptureVersion(tx, existing, next, now);
        await tx.putRecord(next);
        const result = await withPath(tx, next);
        if (!result) throw new Error("ENOENT: id " + id);
        return result;
      });
    },

    removeById(id) {
      return storage.write(async (tx) => {
        await tx.purgeVersions(id);
        await tx.deleteRecord(id);
      });
    },

    pathFor(id) {
      return storage.read(async (tx) => pathOf(tx, await tx.getRecord(id)));
    },

    renameById(id, { parentId, name } = {}) {
      return storage.write(async (tx) => {
        const record = await tx.getRecord(id);
        if (!record) throw new Error("ENOENT: id " + id);
        const nextParentId = parentId !== undefined ? parentId : record.parentId;
        const nextName = name !== undefined ? name : record.name;
        if (nextParentId !== record.parentId) {
          const destinationParent = await tx.getRecord(nextParentId as string);
          if (!destinationParent || destinationParent.type !== "folder") {
            throw new Error("ENOENT: dst parent id " + nextParentId);
          }
        }
        const clash = await tx.getChild(nextParentId, nextName);
        if (clash && clash.id !== id) {
          await tx.purgeVersions(clash.id);
          await tx.deleteRecord(clash.id);
        }
        const updated: UserRecord = {
          ...record,
          parentId: nextParentId,
          name: nextName,
          modifiedAt: now(),
        };
        await tx.putRecord(updated);
        const result = await withPath(tx, updated);
        if (!result) throw new Error("ENOENT: id " + id);
        return result;
      });
    },

    listVersionsById(id): Promise<VersionListRow[]> {
      return storage.read(async (tx) =>
        (await tx.listVersions(id))
          .map((version) => ({
            vid: version.vid,
            ts: version.ts,
            size: version.size,
            type: version.snapshot?.type,
          }))
          .sort((a, b) => b.ts - a.ts || b.vid - a.vid),
      );
    },

    readVersionById(id, vid): Promise<VersionRow | null> {
      return storage.read(async (tx) => {
        const version = await tx.getVersion(vid);
        return version?.recordId === id ? version : null;
      });
    },

    deleteVersionById(id, vid) {
      return storage.write(async (tx) => {
        const version = await tx.getVersion(vid);
        if (version?.recordId === id) await tx.deleteVersion(vid);
      });
    },

    async restoreVersionById(id, vid) {
      const version = await backend.readVersionById(id, vid);
      if (!version) throw new Error("ENOENT: version " + vid + " of id " + id);
      const current = await backend.readById(id);
      const next: Record<string, unknown> = { ...version.snapshot };
      for (const key of ["id", "parentId", "name", "path"]) delete next[key];
      for (const key of ["x", "y", "originalPath"]) {
        if (current[key] !== undefined) next[key] = current[key];
        else delete next[key];
      }
      return backend.writeById(id, next);
    },
  };

  return backend;
}
