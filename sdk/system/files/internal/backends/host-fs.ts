// hostFS — VFS backend for a platform-owned host-directory grant.
//
// This layer is deliberately path-based. Native picker/permission/
// File-System-Access details stay in sdk/platform/host-directory.ts; the
// backend turns semantic host nodes into VFS records and owns only VFS IDs.

import { mimeForName, iconForMime } from "../mime.ts";
import { YoreError } from "../../../../std/errors.ts";
import type { FileEntry } from "../entries.ts";
import {
  hostDirectoryOperations,
  HostDirectoryError,
  type HostDirectoryGrant,
  type HostDirectoryNode,
  type HostDirectoryOperations,
} from "../../../../platform/host-directory.ts";

type HostWriteRecord = {
  blob?: Blob;
  body?: string;
  mime?: string;
  origName?: string;
};

function dirnameOf(sub: string): string {
  const i = sub.lastIndexOf("/");
  return i <= 0 ? "/" : sub.slice(0, i);
}

function basenameOf(sub: string): string {
  return sub.slice(sub.lastIndexOf("/") + 1);
}

function contentBlob(record: HostWriteRecord): Blob {
  if (record.blob instanceof Blob) return record.blob;
  const body = record.body;
  if (typeof body !== "string") return new Blob([], { type: record.mime || "" });
  if (body.startsWith("data:")) {
    const comma = body.indexOf(",");
    if (comma < 0) return new Blob([]);
    const header = body.slice(5, comma);
    const payload = body.slice(comma + 1);
    const semi = header.lastIndexOf(";");
    const isB64 = semi >= 0 && header.slice(semi + 1) === "base64";
    const mime = (isB64 ? header.slice(0, semi) : header) || "application/octet-stream";
    if (isB64) {
      const bin = atob(payload);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  }
  return new Blob([body], { type: record.mime || "text/plain" });
}

function hostFileName(name: string, record: HostWriteRecord): string {
  if (name.includes(".")) return name;
  const original = record.origName || "";
  const dot = original.lastIndexOf(".");
  return dot > 0 ? name + original.slice(dot) : name;
}

function errorFrom(error: unknown): YoreError | null {
  return error instanceof HostDirectoryError ? new YoreError(error.message, error.code) : null;
}

async function call<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw errorFrom(error) || error;
  }
}

export function createHostFs({
  grant,
  key,
  rootName,
  icon = "px-computer",
  access = hostDirectoryOperations,
}: {
  grant: HostDirectoryGrant;
  key: string;
  rootName: string;
  icon?: string;
  access?: HostDirectoryOperations;
}) {
  const idPrefix = "host:" + key + ":";

  function recordFor(node: HostDirectoryNode, path: string): FileEntry {
    if (node.kind === "directory") {
      return {
        id: idPrefix + path,
        type: "folder",
        name: path === "/" ? rootName : node.name,
        path,
        ...(path === "/" && icon ? { icon: { base: icon } } : {}),
      };
    }
    const mime = mimeForName(node.name);
    const glyph = iconForMime(mime);
    return {
      id: idPrefix + path,
      type: "file",
      name: node.name,
      origName: node.name,
      path,
      mime,
      ...(node.size === undefined ? {} : { size: node.size }),
      ...(node.modifiedAt === undefined ? {} : { modifiedAt: node.modifiedAt }),
      ...(glyph ? { icon: { base: glyph } } : {}),
    };
  }

  function subFor(id: string): string | null {
    return typeof id === "string" && id.startsWith(idPrefix) ? id.slice(idPrefix.length) : null;
  }

  const fs = {
    name: "hostFS",
    ownsId: (id: string) => typeof id === "string" && id.startsWith(idPrefix),

    async list(sub: string) {
      const nodes = await call(() => access.list(grant, sub));
      return nodes.map((node) => {
        const childSub = (sub === "/" ? "" : sub) + "/" + node.name;
        return recordFor(node, childSub);
      });
    },

    async stat(sub: string) {
      const node = await call(() => access.stat(grant, sub));
      return node ? recordFor(node, sub) : null;
    },

    async read(sub: string) {
      const rec = await fs.stat(sub);
      if (!rec) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      return rec;
    },

    async readBlob(sub: string) {
      const file = await call(() => access.readBlob(grant, sub));
      return file.type ? file : file.slice(0, file.size, mimeForName(basenameOf(sub)));
    },

    async write(sub: string, record: HostWriteRecord) {
      const name = hostFileName(basenameOf(sub), record);
      const parent = dirnameOf(sub);
      const outSub = (parent === "/" ? "" : parent) + "/" + name;
      await call(() => access.write(grant, outSub, contentBlob(record)));
      return fs.stat(outSub);
    },

    async mkdir(sub: string, _opts?: object) {
      await call(() => access.mkdir(grant, sub));
      const node: HostDirectoryNode = { kind: "directory", name: basenameOf(sub) };
      return recordFor(node, sub);
    },

    async patch(sub: string, partial: HostWriteRecord) {
      if ("body" in partial || "blob" in partial) {
        await call(() => access.patch(grant, sub, contentBlob(partial)));
      }
      const rec = await fs.stat(sub);
      if (!rec) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      return rec;
    },

    async remove(sub: string) {
      await call(() => access.remove(grant, sub));
    },

    async move(source: string, destination: string) {
      await call(() => access.move(grant, source, destination));
      const rec = await fs.stat(destination);
      if (!rec) throw new YoreError(`No such path: ${destination}`, "ENOENT");
      return rec;
    },

    async statById(id: string) {
      const sub = subFor(id);
      return sub == null ? null : fs.stat(sub);
    },

    async readById(id: string) {
      const rec = await fs.statById(id);
      if (!rec) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return rec;
    },

    async pathFor(id: string) {
      const sub = subFor(id);
      if (sub == null) return null;
      if (sub === "/") return "/";
      return (await fs.stat(sub)) ? sub : null;
    },

    async writeById(id: string, record: HostWriteRecord) {
      const sub = subFor(id);
      if (sub == null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return fs.write(sub, record);
    },

    async patchById(id: string, partial: HostWriteRecord) {
      const sub = subFor(id);
      if (sub == null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return fs.patch(sub, partial);
    },

    async removeById(id: string) {
      const sub = subFor(id);
      if (sub != null) await fs.remove(sub);
    },

    async renameById(
      id: string,
      {
        name,
        parentId,
        overwrite = true,
      }: { name?: string; parentId?: string | null; overwrite?: boolean } = {},
    ) {
      const sub = subFor(id);
      if (sub == null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      const parentSub = parentId != null ? subFor(parentId) : dirnameOf(sub);
      if (parentSub == null) throw new YoreError(`No such id: ${String(parentId)}`, "ENOENT");
      const nextName = name || basenameOf(sub);
      const destination = (parentSub === "/" ? "" : parentSub) + "/" + nextName;
      if (!overwrite && destination !== sub && (await fs.stat(destination)))
        throw new YoreError(`Already exists: ${destination}`, "EEXIST");
      return fs.move(sub, destination);
    },
  };

  return fs;
}
