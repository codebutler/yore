// A writable upper directory over a read-only mounted backend. The upper
// records keep their userFS inode and history; lower entries stay read-only.
// Neither layer has to know what the files represent.

import type { UserFsBackend } from "./user-fs-contract.ts";
import type { BackendFs } from "./mount-table.ts";
import type { FileEntry } from "./entries.ts";
import type { WriteCtx } from "./file-records.ts";

export function unionFs(
  userFs: UserFsBackend,
  lower: BackendFs,
  { storageRoot, idPrefix }: { storageRoot: string; idPrefix: string },
): BackendFs {
  const storedPath = (sub: string) => storageRoot + (sub === "/" ? "" : sub);
  const visiblePath = (path: string | null) =>
    path === storageRoot || path?.startsWith(storageRoot + "/")
      ? path.slice(storageRoot.length) || "/"
      : null;
  const rawId = (id: string) => id.slice(idPrefix.length);
  const externalId = (id: string) => idPrefix + id;
  function projectRecord(record: object & { path?: string | null; parent?: string | null }) {
    const fields = record as FileEntry;
    return {
      ...record,
      ...(typeof fields.id === "string" ? { id: externalId(fields.id) } : {}),
      path: visiblePath(record.path ?? null),
      ...(record.parent ? { parent: visiblePath(record.parent) } : {}),
      ...(typeof fields.parentId === "string"
        ? {
            parentId: record.parent?.startsWith(storageRoot + "/")
              ? externalId(fields.parentId)
              : null,
          }
        : {}),
    };
  }
  const projectSession = <T extends { recordId: string }>(info: T) => ({
    ...info,
    recordId: externalId(info.recordId),
  });
  const lowerRecord = (record: object | null | undefined) =>
    record ? { ...record, writable: false } : null;
  async function stored(sub: string) {
    return userFs.stat(storedPath(sub));
  }
  async function assertLowerFree(sub: string) {
    if (await lower.stat(sub)) throw new Error(`A read-only file already occupies ${sub}.`);
  }
  async function getById(id: string) {
    if (!id.startsWith(idPrefix)) return null;
    const rec = await userFs.statById(rawId(id));
    return rec?.path?.startsWith(storageRoot + "/") ? rec : null;
  }
  async function ownedId(id: string) {
    if (!(await getById(id))) throw new Error(`ENOENT: ${id}`);
    return rawId(id);
  }
  async function ownedSession(sid: string) {
    const info = await userFs.getSession(sid);
    return info && (await getById(externalId(info.recordId))) ? info : null;
  }
  return {
    name: "unionFs",
    ownsId: (id: string) => id.startsWith(idPrefix),
    isWritablePath: () => true,
    xattrsFor: (sub: string) => lower.xattrsFor?.(sub) ?? null,
    async list(sub: string) {
      const [builtIns, installed] = await Promise.all([
        lower.list(sub),
        userFs.list(storedPath(sub)).catch(() => []),
      ]);
      const out = new Map<string, object>();
      for (const entry of builtIns) {
        const row = entry as FileEntry;
        if (row.name) out.set(row.name, { ...row, writable: false });
      }
      for (const entry of installed) {
        const row = projectRecord(entry);
        const name = (row as FileEntry).name;
        if (name) out.set(name, row);
      }
      return [...out.values()];
    },
    async stat(sub: string) {
      const rec = await stored(sub);
      return rec ? projectRecord(rec) : lowerRecord(await lower.stat(sub));
    },
    async read(sub: string) {
      const rec = await stored(sub);
      if (rec) return projectRecord(rec);
      return lowerRecord(await lower.read?.(sub)) ?? Promise.reject(new Error(`ENOENT: ${sub}`));
    },
    async write(sub: string, record: object, ctx?: WriteCtx) {
      await assertLowerFree(sub);
      return projectRecord(await userFs.write(storedPath(sub), record, ctx));
    },
    async mkdir(sub: string, record?: object) {
      await assertLowerFree(sub);
      return projectRecord(await userFs.mkdir(storedPath(sub), record));
    },
    async patch(sub: string, record: object, ctx?: WriteCtx) {
      if (!(await stored(sub))) throw new Error(`ENOENT: ${sub}`);
      return projectRecord(await userFs.patch(storedPath(sub), record, ctx));
    },
    async remove(sub: string) {
      if (!(await stored(sub))) throw new Error(`ENOENT: ${sub}`);
      await userFs.remove(storedPath(sub));
    },
    async move(from: string, to: string) {
      await assertLowerFree(to);
      return projectRecord(await userFs.move(storedPath(from), storedPath(to)));
    },
    async statById(id: string) {
      const rec = await getById(id);
      return rec ? projectRecord(rec) : null;
    },
    async readById(id: string) {
      const rec = await getById(id);
      if (!rec) throw new Error(`ENOENT: ${id}`);
      return projectRecord(rec);
    },
    async writeById(id: string, record: object, ctx?: WriteCtx) {
      if (!(await getById(id))) throw new Error(`ENOENT: ${id}`);
      return projectRecord(await userFs.writeById(rawId(id), record, ctx));
    },
    async patchById(id: string, record: object, ctx?: WriteCtx) {
      if (!(await getById(id))) throw new Error(`ENOENT: ${id}`);
      return projectRecord(await userFs.patchById(rawId(id), record, ctx));
    },
    async removeById(id: string) {
      if (!(await getById(id))) throw new Error(`ENOENT: ${id}`);
      await userFs.removeById(rawId(id));
    },
    async renameById(id: string, opts = {}) {
      const rec = await getById(id);
      if (!rec) throw new Error(`ENOENT: ${id}`);
      const options = opts as { name?: string; parentId?: string | null; overwrite?: boolean };
      const parent = options.parentId ? await getById(options.parentId) : null;
      if (options.parentId && !parent) throw new Error(`ENOENT: ${options.parentId}`);
      const source = visiblePath(rec.path);
      const parentPath = parent
        ? visiblePath(parent.path)
        : source?.slice(0, source.lastIndexOf("/")) || "/";
      const name = options.name ?? rec.name;
      if (!parentPath || !name) throw new Error(`ENOENT: ${id}`);
      await assertLowerFree(`${parentPath === "/" ? "" : parentPath}/${name}`);
      return projectRecord(
        await userFs.renameById(rawId(id), {
          ...options,
          ...(options.parentId ? { parentId: rawId(options.parentId) } : {}),
        }),
      );
    },
    async pathFor(id: string) {
      const rec = await getById(id);
      return rec ? visiblePath(rec.path) : null;
    },
    listVersionsById: async (id: string) => userFs.listVersionsById(await ownedId(id)),
    readVersionById: async (id: string, vid: number) => {
      const row = await userFs.readVersionById(await ownedId(id), vid);
      if (!row) return null;
      const snapshot = projectRecord(row.snapshot);
      return {
        ...row,
        recordId: externalId(row.recordId),
        snapshot: {
          ...row.snapshot,
          ...snapshot,
          id: externalId(row.snapshot.id),
          parentId: snapshot.parentId ?? null,
        },
      };
    },
    restoreVersionById: async (id: string, vid: number, ctx?: WriteCtx) =>
      projectRecord(await userFs.restoreVersionById(await ownedId(id), vid, ctx)),
    deleteVersionById: async (id: string, vid: number) =>
      userFs.deleteVersionById(await ownedId(id), vid),
    checkpointById: async (id: string, label?: string | null) =>
      userFs.checkpointById(await ownedId(id), label),
    labelVersionById: async (id: string, vid: number, label: string) =>
      userFs.labelVersionById(await ownedId(id), vid, label),
    beginSessionById: async (id: string, opts: { app: string }) =>
      projectSession(await userFs.beginSessionById(await ownedId(id), opts)),
    endSession: async (sid: string) => {
      if (!(await ownedSession(sid))) return null;
      const info = await userFs.endSession(sid);
      return info ? projectSession(info) : null;
    },
    getSession: async (sid: string) => {
      const info = await ownedSession(sid);
      return info ? projectSession(info) : null;
    },
    addSessionParticipants: async (sid: string, people) => {
      if (!(await ownedSession(sid))) throw new Error(`ENOENT: ${sid}`);
      return userFs.addSessionParticipants(sid, people);
    },
    listSessionsById: async (id: string) =>
      (await userFs.listSessionsById(await ownedId(id))).map(projectSession),
  };
}
