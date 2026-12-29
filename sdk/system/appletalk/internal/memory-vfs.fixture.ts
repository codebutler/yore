import { fixturePromise } from "../../../std/testing/promise.ts";
// An in-memory VFS for the AppleTalk volume tests: the slice of
// sdk/system/files.ts that ./volumes.ts uses, with records shaped like
// userFS's (id, name, type, size, modifiedAt, blob, Mac fields, forks).

import type { FileEntry, FileRecord } from "../../files.ts";
import type { VolumeVfs } from "./volumes.ts";

export interface MemoryRecord extends Record<string, unknown> {
  id: string;
  name: string;
  type: string;
  size?: number;
  modifiedAt: number;
  blob?: Blob;
  body?: string;
  hidden?: boolean;
}

export interface MemoryVfs extends VolumeVfs {
  readonly records: Map<string, MemoryRecord>;
  /** By path, for tests acting as the host. */
  rename(from: string, to: string): Promise<FileEntry>;
  remove(path: string): Promise<unknown>;
  /** Every write and patch: [path, session]. */
  readonly writes: [string, string | undefined][];
  readonly sessions: { path: string; ended: boolean }[];
  /** The contents that were kept before others took their place. */
  readonly kept: string[];
  bytes(path: string): Promise<Uint8Array>;
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function memoryVfs(
  files: Record<string, string | Uint8Array | null>,
  opts: { readOnly?: readonly string[]; noHistory?: boolean } = {},
): MemoryVfs {
  const records = new Map<string, MemoryRecord>();
  let nextId = 1;
  const now = Date.UTC(2026, 10, 12, 12, 0, 0);
  const mkdirs = (path: string) => {
    for (let p = parentOf(path); p !== "/" && !records.has(p); p = parentOf(p))
      records.set(p, {
        id: `n${String(nextId++)}`,
        name: nameOf(p),
        type: "folder",
        modifiedAt: now,
      });
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirs(path);
    if (content === null) {
      records.set(path, {
        id: `n${String(nextId++)}`,
        name: nameOf(path),
        type: "folder",
        modifiedAt: now,
      });
    } else {
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      records.set(path, {
        id: `n${String(nextId++)}`,
        name: nameOf(path),
        type: "file",
        size: bytes.length,
        modifiedAt: now,
        blob: new Blob([bytes.slice()]),
      });
    }
  }
  const writes: [string, string | undefined][] = [];
  const sessions: { path: string; ended: boolean }[] = [];
  const kept: string[] = [];
  const entry = (path: string, r: MemoryRecord): FileEntry => ({
    ...r,
    path,
    parent: parentOf(path),
  });
  const need = (path: string) => {
    const r = records.get(path);
    if (!r) throw new Error(`ENOENT: ${path}`);
    return r;
  };
  const readOnly = opts.readOnly ?? [];
  return {
    records,
    writes,
    sessions,
    kept,
    async keepOld(id) {
      if (opts.noHistory) return false;
      const path = await this.pathFor(id);
      if (path) kept.push(new TextDecoder().decode(await this.bytes(path)));
      return path !== null;
    },
    async bytes(path) {
      return new Uint8Array(await (await this.readBlob(path)).arrayBuffer());
    },
    list(path) {
      return fixturePromise(() => {
        need(path);
        return [...records].filter(([p]) => parentOf(p) === path).map(([p, r]) => entry(p, r));
      });
    },
    stat(path) {
      return fixturePromise(() => {
        const r = records.get(path);
        return r ? entry(path, r) : null;
      });
    },
    readBlob(path) {
      return fixturePromise(() => {
        const r = need(path);
        if (r.blob) return r.blob;
        return new Blob([r.body ?? ""]);
      });
    },
    readFork(path, name) {
      return fixturePromise(() => {
        const forks = need(path).forks;
        if (!forks || typeof forks !== "object") return null;
        const fork = (forks as Record<string, unknown>)[name];
        return fork instanceof Blob ? fork : null;
      });
    },
    write(path, record, o) {
      return fixturePromise(() => {
        if (!records.has(parentOf(path))) throw new Error(`ENOENT: ${parentOf(path)}`);
        const old = records.get(path);
        const next: MemoryRecord = {
          ...(record as Record<string, unknown>),
          id: old?.id ?? `n${String(nextId++)}`,
          name: nameOf(path),
          type: record.type ?? "file",
          modifiedAt: now + writes.length + 1,
        };
        records.set(path, next);
        writes.push([path, o?.session]);
        return entry(path, next);
      });
    },
    patch(path, fields: FileRecord, o) {
      return fixturePromise(() => {
        const r = need(path);
        const next: MemoryRecord = {
          ...r,
          ...(fields as Record<string, unknown>),
          modifiedAt: now + writes.length + 1,
        };
        for (const [k, v] of Object.entries(fields))
          if (v === null) Reflect.deleteProperty(next, k);
        records.set(path, next);
        writes.push([path, o?.session]);
        return entry(path, next);
      });
    },
    rename(from, to) {
      return fixturePromise(() => {
        const r = need(from);
        if (records.has(to)) throw new Error(`EEXIST: ${to}`);
        records.delete(from);
        r.name = nameOf(to);
        records.set(to, r);
        return entry(to, r);
      });
    },
    remove(path) {
      return fixturePromise(() => {
        need(path);
        records.delete(path);
      });
    },
    isWritablePath(path) {
      // Everything below a top-level folder is writable unless listed read-only.
      return (
        path.lastIndexOf("/") > 0 && !readOnly.some((p) => path === p || path.startsWith(p + "/"))
      );
    },
    statById(id) {
      return fixturePromise(() => {
        for (const [path, r] of records) if (r.id === id) return entry(path, r);
        return null;
      });
    },
    async writeById(id, record, o) {
      const path = await this.pathFor(id);
      if (!path) throw new Error(`ENOENT: ${id}`);
      return this.write(path, record, o);
    },
    async patchById(id, fields, o) {
      const path = await this.pathFor(id);
      if (!path) throw new Error(`ENOENT: ${id}`);
      return this.patch(path, fields, o);
    },
    async renameById(id, to) {
      const path = await this.pathFor(id);
      if (!path) throw new Error(`ENOENT: ${id}`);
      return this.rename(path, `${parentOf(path)}/${to.name}`);
    },
    async removeById(id) {
      const path = await this.pathFor(id);
      if (!path) throw new Error(`ENOENT: ${id}`);
      return this.remove(path);
    },
    pathFor(id) {
      return fixturePromise(() => {
        for (const [path, r] of records) if (r.id === id) return path;
        return null;
      });
    },
    beginSession(path) {
      return fixturePromise(() => {
        const session = { path, ended: false };
        sessions.push(session);
        return {
          id: `s${String(sessions.length)}`,
          end: () => {
            return fixturePromise(() => {
              session.ended = true;
            });
          },
        };
      });
    },
  };
}
