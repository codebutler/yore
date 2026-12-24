import { readLocalStorage } from "../../../platform/storage.ts";
import {
  addParticipants,
  beginSession,
  captureLive,
  clearVersions,
  dropAside,
  endSession,
  keepAside,
  labelVersion,
  pruneRecord,
  recordWrite,
  resumeVersions,
  resolveWriteSession,
  sweepSessions,
} from "./version-ledger.ts";
import type { HistoryFile, SeenPlace, WriteCtx, SessionInfo } from "./file-records.ts";
import { asideKey, isOwnWrite } from "./answered-save.ts";
import { usageOf } from "./history-usage.ts";
import { LEFT_OVER, isLeftOver, leftoverGroups, mayBeApps, type Leftover } from "./leftovers.ts";
import type { SessionRow } from "./versions-policy.ts";
import { YoreError } from "../../../std/errors.ts";
import {
  contentChanged,
  MADE_BY_MACHINE,
  othersWroteSince,
  payloadSize,
} from "./versions-policy.ts";
import { folderPolicyForSubPath } from "./folder-policy.ts";
import { validateEntryName } from "./linux-posix.ts";
import { NOT_KEPT } from "./real-file-versions.ts";
import { notAsSeen } from "./sight.ts";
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

function dbg(...args: unknown[]) {
  if (readLocalStorage("yore.files.versionsDebug") === "1") console.log("[vfs-versions]", ...args);
}

function basename(path: string) {
  if (path === "/" || !path) return "";
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Refuses a path that is not as it was seen: it is in the folder `parentId`,
 *  and `record` is there. */
function requireSeen(
  seen: SeenPlace | undefined,
  parentId: string | null | undefined,
  record: Pick<UserRecord, "id" | "modifiedAt"> | null,
  subPath: string,
): void {
  if (
    seen &&
    (seen.parentId !== parentId ||
      seen.record?.id !== record?.id ||
      seen.record?.modifiedAt !== record?.modifiedAt)
  )
    throw notAsSeen(subPath);
}

function dirname(path: string) {
  if (path === "/" || !path) return "/";
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

/** How many records are read for their size at a time: what is saved meanwhile
 *  waits for these only. */
const SIZES_AT_ONCE = 200;

/** How many paths in one folder make statMany list the folder instead of
 *  looking each name up. */
const LIST_FOLDER_AT = 16;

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
  while (current.parentId && current.parentId !== USER_FS_ROOT_ID) {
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

const changedByAnother = (name: string) =>
  new YoreError(`${name} was changed by another program`, "ECHANGED");

/**
 * A record with `partial` laid over `existing`. A patch that gives the file
 * new text (`body`, and no `blob`/`blobs`) replaces its bytes, so the old
 * blob parts and their size go with them, as a whole-file `blob` write drops
 * `blobs`: otherwise the stale blob, which every reader prefers to `body`,
 * would hide the new text.
 */
function patched<T extends object>(existing: T, partial: Record<string, unknown>): T {
  const next: Record<string, unknown> = { ...existing, ...partial };
  if (typeof partial.body === "string" && !("blob" in partial) && !("blobs" in partial)) {
    const { blob: _blob, blobs: _blobs, size: _size, ...rest } = next;
    return { ...rest, ...("size" in partial ? { size: partial.size } : {}) } as T;
  }
  return next as T;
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

  const owner = storage.ownerId ?? createId();
  async function versioningEnabled(
    tx: UserFsReadTransaction,
    record: UserRecord,
    knownSubPath?: string | null,
  ): Promise<boolean> {
    if (record.type === "folder" || record.versioning === false) return false;
    const subPath = knownSubPath ?? (await pathOf(tx, record));
    if (!subPath) return true;
    return folderPolicyForSubPath(subPath, { recordVersioning: record.versioning }).versioning;
  }
  async function accountWrite(
    tx: UserFsWriteTransaction,
    prior: UserRecord | null | undefined,
    next: UserRecord,
    ctx?: WriteCtx,
    knownSubPath?: string | null,
  ) {
    if (prior?.type === "folder" || !(await versioningEnabled(tx, next, knownSubPath))) return;
    if (prior && !contentChanged(prior, next)) {
      if (prior.versioning === false) await resumeVersions(tx.ledger, next.id);
      return;
    }
    let source = ctx?.source;
    if (!source && typeof next.creator === "string") source = next.creator;
    if (!source && typeof prior?.creator === "string") source = prior.creator;
    const session = await resolveWriteSession(tx.ledger, next.id, {
      sid: ctx?.session ?? ctx?.sessionFor?.(next.id) ?? null,
      source: source ? source : "unknown",
      now: next.modifiedAt,
      tab: owner,
    });
    const result = await recordWrite(tx.ledger, prior ?? null, next, {
      session,
      now: next.modifiedAt,
      force: ctx?.force === true || ctx?.answer === "mine",
      reason: ctx?.reason ?? (ctx?.answer === "mine" ? "checkpoint" : undefined),
      own: isOwnWrite(ctx, next.id),
    });
    dbg("write", next.id, session.app, session.implicit ? "implicit" : "explicit", {
      captured: result.captured,
    });
  }
  /** The versions that hold a window's text while the user is asked whose
   *  stays (`asideKey`). */
  const asides = new Map<string, number>();
  /** Whether `next` is new content for a file that has been given other content
   *  since its writer read it. A new name, place or icon is no such change, nor,
   *  for a window, is what the user did here. Which it was the ledger says, so of
   *  a file that keeps no versions nobody knows: there a window's save stays,
   *  which could not be kept aside, and a program, which has its bytes still, is
   *  refused after any change. */
  async function isContested(
    tx: UserFsWriteTransaction,
    existing: UserRecord,
    next: UserRecord,
    ctx: WriteCtx | undefined,
  ): Promise<boolean> {
    const base = ctx?.base;
    if (!base || existing.modifiedAt === base.modifiedAt || !contentChanged(existing, next))
      return false;
    if (base.isProgram && !(await versioningEnabled(tx, existing))) return true;
    const state = await tx.ledger.getState(existing.id);
    if (!state) return false;
    return base.isProgram
      ? state.lastWriteAt > base.modifiedAt
      : othersWroteSince(state, base.modifiedAt);
  }
  /** Puts `next` in the place of `existing`; or, where another program has
   *  changed the file and the user has not said to replace that, leaves the
   *  file and keeps a window's `next` as a version. */
  async function saveOver(
    tx: UserFsWriteTransaction,
    existing: UserRecord,
    next: UserRecord,
    ctx: WriteCtx | undefined,
  ) {
    const contested = !ctx?.answer && (await isContested(tx, existing, next, ctx));
    if (contested && ctx?.base?.isProgram) throw changedByAnother(existing.name);
    const answer = contested ? "open" : ctx?.answer;
    const leaves = answer === "open" || answer === "theirs";
    const key = answer ? asideKey(existing.id, ctx) : null;
    let aside: number | null = null;
    if (!leaves) {
      if (!ctx?.rewords) await accountWrite(tx, existing, next, ctx);
      await tx.putRecord(next);
    } else if (contentChanged(existing, next)) {
      const session = ctx?.session ?? ctx?.sessionFor?.(existing.id) ?? null;
      if (await versioningEnabled(tx, existing))
        aside = await keepAside(tx.ledger, next, session, now());
      if (aside === null) throw new YoreError(`No versions are kept of ${existing.name}`, NOT_KEPT);
    }
    const before = key === null ? undefined : asides.get(key);
    if (before !== undefined) await dropAside(tx.ledger, existing.id, before);
    const entry = await withPath(tx, leaves ? existing : next);
    if (!entry) throw new Error("ENOENT: id " + existing.id);
    return { entry, contested, key, aside: answer === "open" ? aside : null };
  }
  /** Once it is all on the disk: what the window hears of its save. */
  function saveOutcome({ entry, contested, key, aside }: Awaited<ReturnType<typeof saveOver>>) {
    if (key !== null) {
      if (aside === null) asides.delete(key);
      else asides.set(key, aside);
    }
    if (contested) throw changedByAnother(entry.name);
    return entry;
  }
  const snapshotType = (snapshot: UserRecord | null | undefined) => snapshot?.type;
  const listRow = (v: VersionRow): VersionListRow => ({
    vid: v.vid,
    ts: v.ts,
    size: v.size,
    type: snapshotType(v.snapshot),
    session: v.session ?? null,
    reason: v.reason ?? "legacy",
    label: v.label ?? null,
  });
  const sessionInfo = (row: SessionRow): SessionInfo => {
    const { tab: _owner, ...info } = row;
    return { ...info, participants: row.participants.map((p) => ({ ...p })) };
  };

  /** Deletes a record and all below it, each with its versions and sessions. */
  async function deleteTree(tx: UserFsWriteTransaction, id: string) {
    const seen = new Set([USER_FS_ROOT_ID]);
    const waiting = [id];
    for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
      if (seen.has(at)) continue;
      seen.add(at);
      if (!storage.deletesTrees)
        for (const child of await tx.listChildren(at)) waiting.push(child.id);
      await tx.purgeVersions(at);
      await tx.deleteRecord(at);
    }
  }

  /** Deletes what an item is to replace: as on a disk, no folder that holds
   *  something (hidden files too, or the item itself). */
  async function replaceItem(tx: UserFsWriteTransaction, clash: UserRecord) {
    // A file as well: an older Yore's write over a folder left one with all
    // that the folder held below it.
    if ((await tx.listChildren(clash.id)).length)
      throw new YoreError(`ENOTEMPTY: ${clash.name} holds other items`, "ENOTEMPTY");
    await deleteTree(tx, clash.id);
  }

  /** As on a disk, a folder does not become a file: what it holds would be at
   *  no path. */
  function staysFolder(existing: UserRecord | null, next: UserRecord) {
    if (existing?.type === "folder" && next.type !== "folder")
      throw new YoreError(`EISDIR: ${existing.name || "/"} is a folder`, "EISDIR");
  }

  /** The records' sizes, and whether one may be an app's. */
  async function sizesOf(ids: readonly string[]) {
    const sizes = new Map<string, number>();
    let isApps = false;
    for (let at = 0; at < ids.length; at += SIZES_AT_ONCE)
      isApps =
        (await storage.read(async (tx) => {
          let found = false;
          for (const id of ids.slice(at, at + SIZES_AT_ONCE)) {
            const record = await tx.getRecord(id);
            if (!record) continue;
            found ||= mayBeApps(record);
            sizes.set(id, payloadSize(record));
          }
          return found;
        })) || isApps;
    return { sizes, isApps };
  }

  /** Does `work` to each item of `ids` that is left over still, one at a time: a
   *  save made meanwhile waits for one only, and a file's bytes, which a browser
   *  may store again when its record is written, are there twice for one only.
   *  What may be an app's is left alone unless `apps` says otherwise. */
  async function withLeftovers(
    { ids, apps }: { readonly ids: readonly string[]; readonly apps: boolean },
    work: (tx: UserFsWriteTransaction, record: UserRecord) => Promise<void>,
  ) {
    const items = (await backend.leftovers())?.filter((item) => apps || !item.isApps);
    const found = new Set(items?.map(({ id }) => id));
    for (const id of ids) {
      if (!found.has(id)) continue;
      await storage.write(async (tx) => {
        const record = await tx.getRecord(id);
        if (record && isLeftOver(record, await tx.getRecord(String(record.parentId))))
          await work(tx, record);
      });
    }
  }

  const backend: UserFsBackend = {
    name: "userFS",
    rootId: USER_FS_ROOT_ID,

    async init() {
      await storage.ready();
      await backend.purgePhantomRootChildren();
      await backend.sweepSessions();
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
            path: parentPath === "/" ? "/" + child.name : String(parentPath) + "/" + child.name,
          }));
      });
    },

    stat(subPath) {
      return storage.read(async (tx) => withPath(tx, await resolveSubPath(tx, subPath)));
    },

    // One transaction for them all, each folder resolved once: reading a
    // folder of thousands of small files costs a record lookup apiece, not
    // a walk of the whole path and back. A folder many of the paths are in
    // is listed once instead (one read of its children, not one per name).
    statMany(subPaths) {
      return storage.read(async (tx) => {
        const perFolder = new Map<string, number>();
        const split = subPaths.map((subPath) => {
          const segments = splitPath(subPath);
          const name = segments.pop();
          const parent = "/" + segments.join("/");
          if (name !== undefined) perFolder.set(parent, (perFolder.get(parent) ?? 0) + 1);
          return { name, parent };
        });
        const folders = new Map<
          string,
          {
            record: UserRecord | null;
            path: string | null;
            children: Map<string, UserRecord> | null;
          }
        >();
        const folder = async (sub: string) => {
          let known = folders.get(sub);
          if (!known) {
            const record = await resolveSubPath(tx, sub);
            const children =
              record && (perFolder.get(sub) ?? 0) >= LIST_FOLDER_AT
                ? new Map((await tx.listChildren(record.id)).map((c) => [c.name, c]))
                : null;
            known = { record, path: await pathOf(tx, record), children };
            folders.set(sub, known);
          }
          return known;
        };
        const out: ((UserRecord & { path: string | null }) | null)[] = [];
        for (const [at, subPath] of subPaths.entries()) {
          const item = split[at];
          if (!item) throw new Error("Filesystem list path has no split entry");
          const { name, parent: parentSub } = item;
          if (name === undefined) {
            out.push(await withPath(tx, await resolveSubPath(tx, subPath)));
            continue;
          }
          const parent = await folder(parentSub);
          const record = !parent.record
            ? null
            : parent.children
              ? (parent.children.get(name) ?? null)
              : await tx.getChild(parent.record.id, name);
          out.push(
            record && parent.path !== null
              ? { ...record, path: parent.path === "/" ? "/" + name : parent.path + "/" + name }
              : null,
          );
        }
        return out;
      });
    },

    async read(subPath) {
      const record = await backend.stat(subPath);
      if (!record) throw new Error("ENOENT: " + subPath);
      return record;
    },

    async write(subPath, record, ctx) {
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
          staysFolder(existing, next);
          await accountWrite(tx, existing, next, ctx);
          return { ...(await tx.putRecord(next)), path: "/" };
        }
        const name = basename(subPath);
        if (!name) throw new Error("EINVAL: empty path segment: " + subPath);
        validateEntryName(name);
        const parentPath = dirname(subPath);
        const parent = await resolveSubPath(tx, parentPath);
        if (!parent || parent.type !== "folder") {
          if (ctx?.over) throw notAsSeen(subPath);
          throw new Error("ENOENT: parent not found: " + parentPath);
        }
        const existing = await tx.getChild(parent.id, name);
        requireSeen(ctx?.over, parent.id, existing, subPath);
        const next: UserRecord = {
          ...prepared,
          id: existing?.id || createId(),
          parentId: parent.id,
          name,
          modifiedAt: now(),
        } as UserRecord;
        staysFolder(existing, next);
        await accountWrite(tx, existing, next, ctx, subPath);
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

    // (Read and written as one step: of two patches made at once, both stay.)
    async patch(subPath, partial, ctx) {
      const prepared = await prepare(partial);
      return storage.write(async (tx) => {
        const existing = await resolveSubPath(tx, subPath);
        requireSeen(ctx?.over, existing?.parentId, existing, subPath);
        if (!existing) throw new Error("ENOENT: " + subPath);
        const next: UserRecord = {
          ...patched(existing, prepared),
          id: existing.id,
          parentId: existing.parentId,
          name: existing.name,
          modifiedAt: now(),
        };
        staysFolder(existing, next);
        await accountWrite(tx, existing, next, ctx, subPath);
        return { ...(await tx.putRecord(next)), path: subPath || "/" };
      });
    },

    remove(subPath) {
      return storage.write(async (tx) => {
        const record = await resolveSubPath(tx, subPath);
        if (record) await deleteTree(tx, record.id);
      });
    },

    move(srcSubPath, dstSubPath, { overwrite = false, was } = {}) {
      return storage.write(async (tx) => {
        const record = await resolveSubPath(tx, srcSubPath);
        requireSeen(was, record?.parentId, record, srcSubPath);
        if (!record) throw new Error("ENOENT: " + srcSubPath);
        const destinationName = basename(dstSubPath);
        validateEntryName(destinationName);
        const destinationParentPath = dirname(dstSubPath);
        const destinationParent = await resolveSubPath(tx, destinationParentPath);
        if (!destinationParent || destinationParent.type !== "folder") {
          throw new Error("ENOENT: dst parent not found: " + destinationParentPath);
        }
        const clash = await tx.getChild(destinationParent.id, destinationName);
        if (clash && clash.id !== record.id) {
          if (!overwrite) throw new YoreError(`EEXIST: ${dstSubPath} already exists`, "EEXIST");
          await replaceItem(tx, clash);
        }
        const updated: UserRecord = {
          ...record,
          parentId: destinationParent.id,
          name: destinationName,
          modifiedAt: now(),
        };
        if (await versioningEnabled(tx, record, srcSubPath))
          await captureLive(tx.ledger, record, "rename", updated.modifiedAt);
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

    async writeById(id, record, ctx) {
      const prepared = await prepare(record);
      const saved = await storage.write(async (tx) => {
        const existing = await tx.getRecord(id);
        if (!existing) throw new Error("ENOENT: id " + id);
        if (ctx?.rewords && ctx.rewords.modifiedAt !== existing.modifiedAt)
          throw new YoreError(`ECHANGED: id ${id} is not as it was read`, "ECHANGED");
        const next: UserRecord = {
          ...prepared,
          id: existing.id,
          parentId: existing.parentId,
          name: existing.name,
          modifiedAt: now(),
        } as UserRecord;
        staysFolder(existing, next);
        return saveOver(tx, existing, next, ctx);
      });
      return saveOutcome(saved);
    },

    async patchById(id, partial, ctx) {
      const prepared = await prepare(partial);
      const saved = await storage.write(async (tx) => {
        const existing = await tx.getRecord(id);
        if (!existing) throw new Error("ENOENT: id " + id);
        const next: UserRecord = {
          ...patched(existing, prepared),
          id,
          parentId: existing.parentId,
          name: existing.name,
          modifiedAt: now(),
        };
        staysFolder(existing, next);
        return saveOver(tx, existing, next, ctx);
      });
      return saveOutcome(saved);
    },

    removeById(id) {
      return storage.write((tx) => deleteTree(tx, id));
    },

    pathFor(id) {
      return storage.read(async (tx) => pathOf(tx, await tx.getRecord(id)));
    },

    renameById(id, { parentId, name, overwrite = false } = {}) {
      return storage.write(async (tx) => {
        const record = await tx.getRecord(id);
        if (!record) throw new Error("ENOENT: id " + id);
        const nextParentId = parentId !== undefined ? parentId : record.parentId;
        const nextName = name !== undefined ? name : record.name;
        if (record.id !== USER_FS_ROOT_ID) validateEntryName(nextName);
        if (nextParentId !== record.parentId) {
          const destinationParent = await tx.getRecord(nextParentId as string);
          if (!destinationParent || destinationParent.type !== "folder") {
            throw new Error("ENOENT: dst parent id " + String(nextParentId));
          }
        }
        const clash = await tx.getChild(nextParentId, nextName);
        if (clash && clash.id !== id) {
          if (!overwrite) throw new YoreError(`EEXIST: ${nextName} already exists`, "EEXIST");
          await replaceItem(tx, clash);
        }
        const updated: UserRecord = {
          ...record,
          parentId: nextParentId,
          name: nextName,
          modifiedAt: now(),
        };
        if (await versioningEnabled(tx, record))
          await captureLive(tx.ledger, record, "rename", updated.modifiedAt);
        await tx.putRecord(updated);
        const result = await withPath(tx, updated);
        if (!result) throw new Error("ENOENT: id " + id);
        return result;
      });
    },

    listVersionsById(id): Promise<VersionListRow[]> {
      return storage.read(async (tx) =>
        (await tx.listVersions(id)).map(listRow).sort((a, b) => b.ts - a.ts || b.vid - a.vid),
      );
    },

    async readVersionById(id, vid): Promise<VersionRow | null> {
      const version = storage.readVersion
        ? await storage.readVersion(vid)
        : await storage.read((tx) => tx.getVersion(vid));
      return version?.recordId === id ? version : null;
    },

    deleteVersionById(id, vid) {
      return storage.write(async (tx) => {
        const version = await tx.getVersion(vid);
        if (version?.recordId === id) await tx.deleteVersion(vid);
      });
    },

    clearVersionsById(id) {
      return storage.write((tx) => clearVersions(tx.ledger, id));
    },

    async clearAllVersions() {
      const { records } = usageOf(await storage.read((tx) => tx.versionSizes()));
      const ids = records.map(({ recordId }) => recordId);
      // One at a time: a save made meanwhile waits for one file's only.
      for (const id of ids) await backend.clearVersionsById(id);
      return ids;
    },

    async historyUsage() {
      const { bytes, namedBytes, records } = usageOf(await storage.read((tx) => tx.versionSizes()));
      const files: HistoryFile[] = [];
      for (const { recordId, ...kept } of records) {
        const path = await backend.pathFor(recordId);
        if (path !== null) files.push({ id: recordId, path, state: "here", ...kept });
      }
      return { bytes, namedBytes, limit: null, files };
    },

    async leftovers() {
      if (storage.deletesTrees) return null;
      const left: Leftover[] = [];
      for (const group of leftoverGroups(await storage.read((tx) => tx.allRecordHeaders()))) {
        const { sizes, isApps } = await sizesOf(group.flatMap(({ all }) => all));
        for (const { top, files } of group)
          left.push({
            id: top.id,
            name: isApps ? "" : top.name,
            type: top.type,
            modifiedAt: top.modifiedAt,
            files: files.length,
            bytes: files.reduce((sum, id) => sum + (sizes.get(id) ?? 0), 0),
            ...(isApps && { isApps }),
          });
      }
      return left.sort((a, b) => b.bytes - a.bytes);
    },

    adoptLeftovers(ids, subPath) {
      return withLeftovers({ ids, apps: false }, async (tx, record) => {
        const folder = await resolveSubPath(tx, subPath);
        if (folder?.type !== "folder") throw new Error("ENOENT: " + subPath);
        const [, stem = record.name, ending = ""] = /^(.+?)(\.[^.]+)?$/.exec(record.name) ?? [];
        let { name } = record;
        for (let n = 2; await tx.getChild(folder.id, name); n++)
          name = `${stem} (${String(n)})${ending}`;
        // Its date, its versions and its sessions stay as they are.
        await tx.putRecord({ ...record, ...LEFT_OVER, parentId: folder.id, name });
      });
    },

    deleteLeftovers(ids) {
      return withLeftovers({ ids, apps: true }, (tx, { id }) => deleteTree(tx, id));
    },

    async restoreVersionById(id, vid, ctx) {
      const version = await backend.readVersionById(id, vid);
      if (!version) throw new Error("ENOENT: version " + String(vid) + " of id " + id);
      const current = await backend.readById(id);
      const next: Record<string, unknown> = { ...version.snapshot };
      for (const key of ["id", "parentId", "name", "path", MADE_BY_MACHINE])
        Reflect.deleteProperty(next, key);
      for (const key of ["x", "y", "originalPath"]) {
        if (current[key] !== undefined) next[key] = current[key];
        else Reflect.deleteProperty(next, key);
      }
      return backend.writeById(id, next, { ...ctx, force: true, reason: "restore" });
    },
    checkpointById(id, label) {
      return storage.write(async (tx) => {
        const rec = await tx.getRecord(id);
        if (!rec) throw new Error("ENOENT: id " + id);
        if (!(await versioningEnabled(tx, rec))) return null;
        const vid = await captureLive(tx.ledger, rec, "checkpoint", now(), label);
        dbg("checkpoint", id, vid, label ?? "");
        if (vid === null) return null;
        const version = await tx.getVersion(vid);
        if (!version) throw new Error("Missing newly captured version " + String(vid));
        return listRow(version);
      });
    },
    labelVersionById(id, vid, label) {
      return storage.write(async (tx) => {
        const row = await labelVersion(tx.ledger, id, vid, label, now());
        if (!row) throw new Error("ENOENT: version " + String(vid) + " of id " + id);
        return listRow(row as VersionRow);
      });
    },
    beginSessionById(id, options) {
      return storage.write(async (tx) => {
        const rec = await tx.getRecord(id);
        if (!rec) throw new Error("ENOENT: id " + id);
        const captureOpen = await versioningEnabled(tx, rec);
        const row = await beginSession(tx.ledger, rec, {
          ...options,
          now: now(),
          tab: owner,
          captureOpen,
        });
        dbg("begin", id, options.app, row.sid, "open vid", row.openVid);
        return sessionInfo(row);
      });
    },
    endSession(sid) {
      return storage.write(async (tx) => {
        const row = await tx.ledger.getSession(sid);
        if (!row) return null;
        const live = await tx.getRecord(row.recordId);
        const captureLiveRecord = live && (await versioningEnabled(tx, live)) ? live : null;
        const ended = await endSession(tx.ledger, sid, captureLiveRecord, {
          now: now(),
        });
        dbg("end", row.recordId, row.app, sid, "close vid", ended?.closeVid);
        if (ended) await pruneRecord(tx.ledger, row.recordId, now());
        return ended ? sessionInfo(ended) : null;
      });
    },
    addSessionParticipants(sid, people) {
      return storage.write((tx) => addParticipants(tx.ledger, sid, people));
    },
    getSession(sid) {
      return storage.read(async (tx) => {
        const row = await tx.ledger.getSession(sid);
        return row ? sessionInfo(row) : null;
      });
    },
    listSessionsById(id) {
      return storage.read(async (tx) =>
        (await tx.ledger.sessionsOf(id)).map(sessionInfo).sort((a, b) => b.startedAt - a.startedAt),
      );
    },
    async sweepSessions() {
      // Observe liveness only for sessions that already existed. A different
      // owner may open a session between the observation and our write tx.
      const candidates = await storage.read(async (tx) =>
        (await tx.allSessions()).filter((s) => s.endedAt === null).map((s) => s.sid),
      );
      const alive = storage.aliveOwners ? await storage.aliveOwners() : null;
      return storage.write(async (tx) => {
        const sessions: SessionRow[] = [];
        for (const sid of candidates) {
          const row = await tx.ledger.getSession(sid);
          if (row?.endedAt === null) sessions.push(row);
        }
        const ended = await sweepSessions(tx.ledger, sessions, {
          now: now(),
          aliveTabs: alive,
          liveOf: (id) => tx.getRecord(id),
        });
        if (ended.length) dbg("sweep", ended);
        return ended;
      });
    },
  };

  return backend;
}
