// afpFS — live YoreFS VFS backend backed by an AfterTalk AFP session
// (EtherTalk Phase 2 via aftertalk.wasm or AFP-over-TCP via DSI).
//
// Follows the `iso-fs.ts` & `host-fs.ts` BackendFs pattern so every Yore app
// (Filer, Text, Brush, Amp, Terminal BusyBox commands) can natively browse,
// read, create, edit, rename, and delete files on a Classic Mac or AFP server
// mounted at `/Volumes/<VolumeName>` (or any mountpoint).
//
// Pure & headless-importable: no DOM, no browser storage, tested directly
// against real `aftertalk.wasm` stations in `afp-fs.test.ts`.

import { YoreError } from "../../../../std/errors.ts";
import { now as clockNow } from "../../../../std/time.ts";
import {
  AFP_ERR,
  AfpError,
  ATTR,
  finderFields,
  type AfpEntry,
  type OpenedVolume,
} from "../../../appletalk/internal/afp.ts";
import {
  afpToYoreError,
  deleteAfpTree,
  fromAfpSegment,
  listAfpDir,
  readAfpFork,
  resolveAfpParent,
  resolveAfpPath,
  splitPosixPath,
  toAfpSegment,
  writeAfpDataFork,
  type AfpClientSession,
} from "../../../appletalk/internal/afp-client.ts";
import { afpDateToMs, mimeForMacFile } from "../../../appletalk/internal/neighbors-source.ts";
import type { FileEntry } from "../entries.ts";
import { iconForMime } from "../mime.ts";
import { contentBlob } from "../record-content.ts";

export interface AfpFsOptions {
  readonly session: AfpClientSession;
  readonly volume: OpenedVolume;
  readonly key: string;
  readonly rootName: string;
  readonly readOnly?: boolean;
  readonly icon?: string;
  readonly onDispose?: () => void | Promise<void>;
}

type AfpWriteRecord = {
  type?: string;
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

function normalizeSub(sub: string): string {
  const parts = splitPosixPath(sub);
  return parts.length === 0 ? "/" : "/" + parts.join("/");
}

function targetFileName(name: string, record: AfpWriteRecord): string {
  if (name.includes(".")) return name;
  const original = record.origName || "";
  const dot = original.lastIndexOf(".");
  return dot > 0 ? name + original.slice(dot) : name;
}

const FINDER_INVISIBLE = 0x4000;

export function createAfpFs(opts: AfpFsOptions) {
  const { session, volume, key, rootName, icon = "px-hdd", onDispose } = opts;
  const readOnly = Boolean(opts.readOnly) || volume.readOnly;
  const idPrefix = `afp:${key}:`;
  const clock = { serverTime: volume.serverTime, localMs: clockNow() };
  let disposed = false;

  function checkOpen(): void {
    if (disposed || session.closed) {
      throw new YoreError("The AFP volume is no longer connected.", "EOFFLINE");
    }
  }

  function checkWritable(sub: string): void {
    checkOpen();
    if (readOnly) throw new YoreError(`Read-only AFP volume: ${sub}`, "EROFS");
  }

  function recordFor(entry: AfpEntry, sub: string): FileEntry {
    const norm = normalizeSub(sub);
    const hidden =
      (entry.attributes & ATTR.invisible) !== 0 ||
      (finderFields(entry.finderInfo).finderFlags & FINDER_INVISIBLE) !== 0;
    const modifiedAt = afpDateToMs(entry.modified, clock) ?? undefined;
    const createdAt = afpDateToMs(entry.created, clock) ?? undefined;

    if (entry.dir) {
      return {
        id: idPrefix + norm,
        type: "folder",
        name: norm === "/" ? rootName : fromAfpSegment(entry.name),
        path: norm,
        writable: !readOnly,
        ...(hidden ? { hidden: true } : {}),
        ...(modifiedAt === undefined ? {} : { modifiedAt }),
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(norm === "/" ? { icon: { base: icon } } : {}),
      };
    }

    const displayName = fromAfpSegment(entry.name);
    const { macType, macCreator, finderFlags } = finderFields(entry.finderInfo);
    const mime = mimeForMacFile(displayName, macType);
    const glyph = iconForMime(mime);
    return {
      id: idPrefix + norm,
      type: "file",
      name: displayName,
      origName: displayName,
      path: norm,
      size: entry.dataLength,
      mime,
      writable: !readOnly,
      ...(hidden ? { hidden: true } : {}),
      ...(modifiedAt === undefined ? {} : { modifiedAt }),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(macType && macType !== "\0\0\0\0" ? { macType } : {}),
      ...(macCreator && macCreator !== "\0\0\0\0" ? { macCreator } : {}),
      ...(finderFlags ? { finderFlags } : {}),
      ...(entry.rsrcLength > 0 ? { forkLengths: { rsrc: entry.rsrcLength } } : {}),
      ...(glyph ? { icon: { base: glyph } } : {}),
    };
  }

  function subFor(id: string): string | null {
    return typeof id === "string" && id.startsWith(idPrefix) ? id.slice(idPrefix.length) : null;
  }

  async function call<T>(fn: () => Promise<T>): Promise<T> {
    checkOpen();
    try {
      return await fn();
    } catch (error) {
      throw afpToYoreError(error);
    }
  }

  const fs = {
    name: "afpFS",
    readOnly,
    elsewhere: true as const,
    isWritablePath: () => !readOnly,
    ownsId: (id: string) => typeof id === "string" && id.startsWith(idPrefix),

    async list(sub: string): Promise<FileEntry[]> {
      return call(async () => {
        const norm = normalizeSub(sub);
        const { entry } = await resolveAfpPath(session, volume.id, norm);
        if (!entry.dir) throw new YoreError(`Not a directory: ${norm}`, "ENOTDIR");
        const children = await listAfpDir(session, volume.id, entry.nodeId);
        return children.map((child) => {
          const seg = fromAfpSegment(child.name);
          const childSub = (norm === "/" ? "" : norm) + "/" + seg;
          return recordFor(child, childSub);
        });
      });
    },

    async stat(sub: string): Promise<FileEntry | null> {
      checkOpen();
      const norm = normalizeSub(sub);
      try {
        const { entry } = await resolveAfpPath(session, volume.id, norm);
        return recordFor(entry, norm);
      } catch (error) {
        if (error instanceof AfpError && error.status === AFP_ERR.objectNotFound) return null;
        if (error instanceof YoreError && error.code === "ENOENT") return null;
        throw afpToYoreError(error);
      }
    },

    async read(sub: string): Promise<FileEntry> {
      const rec = await fs.stat(sub);
      if (!rec) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      return rec;
    },

    async readBlob(sub: string): Promise<Blob> {
      return call(async () => {
        const norm = normalizeSub(sub);
        const { parentId, macName, entry } = await resolveAfpPath(session, volume.id, norm);
        if (entry.dir) throw new YoreError(`Is a directory: ${norm}`, "EISDIR");
        const bytes = await readAfpFork(session, volume.id, parentId, macName, false);
        const { macType } = finderFields(entry.finderInfo);
        const mime = mimeForMacFile(fromAfpSegment(entry.name), macType);
        return new Blob([bytes.slice().buffer], { type: mime });
      });
    },

    async readFork(sub: string, name: string): Promise<Blob | null> {
      if (name !== "rsrc") return null;
      return call(async () => {
        const norm = normalizeSub(sub);
        const { parentId, macName, entry } = await resolveAfpPath(session, volume.id, norm);
        if (entry.dir || entry.rsrcLength <= 0) return null;
        const bytes = await readAfpFork(session, volume.id, parentId, macName, true);
        return new Blob([bytes.slice().buffer]);
      });
    },

    async write(sub: string, record: AfpWriteRecord): Promise<FileEntry | null> {
      checkWritable(sub);
      return call(async () => {
        const norm = normalizeSub(sub);
        const leafName = targetFileName(basenameOf(norm), record);
        const parent = dirnameOf(norm);
        const outSub = (parent === "/" ? "" : parent) + "/" + leafName;
        const { parentId, macName } = await resolveAfpParent(session, volume.id, outSub);
        const blob = contentBlob({ ...record, name: leafName });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        await writeAfpDataFork(session, volume.id, parentId, macName, bytes);
        return fs.stat(outSub);
      });
    },

    async patch(sub: string, partial: AfpWriteRecord): Promise<FileEntry | null> {
      checkWritable(sub);
      if ("body" in partial || "blob" in partial) {
        return fs.write(sub, partial);
      }
      const rec = await fs.stat(sub);
      if (!rec) throw new YoreError(`No such path: ${sub}`, "ENOENT");
      return rec;
    },

    async mkdir(sub: string): Promise<FileEntry | null> {
      checkWritable(sub);
      return call(async () => {
        const norm = normalizeSub(sub);
        const { parentId, macName } = await resolveAfpParent(session, volume.id, norm);
        await session.createDir(volume.id, parentId, macName);
        return fs.stat(norm);
      });
    },

    async remove(sub: string): Promise<void> {
      checkWritable(sub);
      return call(async () => {
        const norm = normalizeSub(sub);
        if (norm === "/") throw new YoreError("Cannot remove volume root", "EBUSY");
        const { parentId, macName, entry } = await resolveAfpPath(session, volume.id, norm);
        await deleteAfpTree(session, volume.id, parentId, macName, entry);
      });
    },

    async move(
      source: string,
      destination: string,
      { overwrite }: { overwrite?: boolean } = {},
    ): Promise<FileEntry | null> {
      checkWritable(source);
      return call(async () => {
        const srcNorm = normalizeSub(source);
        const dstNorm = normalizeSub(destination);
        if (srcNorm === dstNorm) return fs.stat(dstNorm);
        const src = await resolveAfpPath(session, volume.id, srcNorm);
        const dstParent = await resolveAfpParent(session, volume.id, dstNorm);
        const existing = await fs.stat(dstNorm);
        if (existing) {
          if (!overwrite) throw new YoreError(`Already exists: ${dstNorm}`, "EEXIST");
          await fs.remove(dstNorm);
        }
        if (src.parentId === dstParent.parentId) {
          await session.renameItem(volume.id, src.parentId, src.macName, dstParent.macName);
        } else {
          await session.move(
            volume.id,
            src.parentId,
            src.macName,
            dstParent.parentId,
            dstParent.macName,
          );
        }
        return fs.stat(dstNorm);
      });
    },

    async statById(id: string): Promise<FileEntry | null> {
      const sub = subFor(id);
      return sub === null ? null : fs.stat(sub);
    },

    async readById(id: string): Promise<FileEntry> {
      const rec = await fs.statById(id);
      if (!rec) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return rec;
    },

    async pathFor(id: string): Promise<string | null> {
      const sub = subFor(id);
      if (sub === null) return null;
      if (sub === "/") return "/";
      return (await fs.stat(sub)) ? sub : null;
    },

    async writeById(id: string, record: AfpWriteRecord): Promise<FileEntry | null> {
      const sub = subFor(id);
      if (sub === null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return fs.write(sub, record);
    },

    async patchById(id: string, partial: AfpWriteRecord): Promise<FileEntry | null> {
      const sub = subFor(id);
      if (sub === null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      return fs.patch(sub, partial);
    },

    async removeById(id: string): Promise<void> {
      const sub = subFor(id);
      if (sub !== null) await fs.remove(sub);
    },

    async renameById(
      id: string,
      {
        name,
        parentId,
        overwrite,
      }: { name?: string; parentId?: string | null; overwrite?: boolean } = {},
    ): Promise<FileEntry | null> {
      const sub = subFor(id);
      if (sub === null) throw new YoreError(`No such id: ${id}`, "ENOENT");
      const parentSub = parentId != null ? subFor(parentId) : dirnameOf(sub);
      if (parentSub === null) throw new YoreError(`No such id: ${String(parentId)}`, "ENOENT");
      const nextName = name ? fromAfpSegment(toAfpSegment(name)) : basenameOf(sub);
      const destination = (parentSub === "/" ? "" : parentSub) + "/" + nextName;
      return fs.move(sub, destination, { overwrite: overwrite === true });
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      try {
        if (!session.closed) await session.closeVolume(volume.id);
      } catch {
        /* best-effort volume close */
      }
      await onDispose?.();
    },
  };

  return fs;
}
