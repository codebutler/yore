import { propertyAt } from "../../../std/record.ts";
// Sync engine: local subscribe → chg; remote merge → need/chunk; uploads on need.

import { promiseFrom } from "../../../std/promise.ts";
import {
  watch as vfsWatch,
  type FileWatch,
  write as vfsWrite,
  mkdir as vfsMkdir,
  moveToTrash,
  remove as vfsRemove,
  readBlob,
  openWrite,
  stat,
  folder,
} from "../../files.ts";
import { loadOrCreate, current } from "../../identity/internal/keys.ts";
import {
  PROTOCOL_VERSION,
  LOCAL_DEBOUNCE_MS,
  MAX_FILE_BYTES,
  newReqId,
  type SyncEntry,
  type NeedPayload,
  type ChunkMeta,
  type ChgPayload,
  type VectorClock,
} from "./protocol.ts";
import { decideMerge, gcTombstones, mergeClocks } from "./merge.ts";
import { walkLocalTree, hashFileAt } from "./manifest.ts";
import { joinShareRoom, type ShareRoom, type PeerInfo } from "./lobby.ts";
import {
  listShares,
  loadShare,
  saveShare,
  inviteUrlFor,
  stagingPath,
  type ShareRecord,
} from "./store.ts";
import { StreamingChunkReceiver, sendFileChunks, verifyBlobHash } from "./transfer.ts";
import { signPayload } from "./sign.ts";
import { joinRoot, relFromRoot, isUnderRoot } from "./paths.ts";
import * as status from "./status.ts";
import type { TransferRow } from "./status.ts";
import { getIdentity as getNetFsIdentity } from "../../neighbors/identity.ts";

const COMMIT_SLICE_BYTES = 1024 * 1024;

interface DownloadState {
  receiver: StreamingChunkReceiver;
  stagePath: string;
  row: TransferRow;
  destPath: string;
  sourceEntry: SyncEntry;
}

interface Session {
  share: ShareRecord;
  room: ShareRoom;
  unsubVfs: FileWatch;
  debounce: ReturnType<typeof setTimeout> | null;
  downloads: Map<string, DownloadState>;
  uploads: Map<string, TransferRow>;
  peerById: Map<string, PeerInfo>;
  /** Previous per-path state for files changed during the startup scan. */
  startupBaseline: Map<string, SyncEntry | null>;
  unavailablePaths: Set<string>;
  resumeDebug: boolean;
}

const sessions = new Map<string, Session>();
const starting = new Map<string, Promise<void>>();
const configuredShares = new Map<string, ShareRecord>();
let hostnameCache = "pc";

async function refreshHostname() {
  try {
    const id = await getNetFsIdentity();
    if (id.hostname) hostnameCache = id.hostname;
  } catch {
    const sn = current()?.screenName;
    if (sn) hostnameCache = sn;
  }
}

function transfersSnapshot(): TransferRow[] {
  const rows: TransferRow[] = [];
  for (const s of sessions.values()) {
    rows.push(...s.uploads.values());
    for (const d of s.downloads.values()) rows.push(d.row);
  }
  return rows;
}

function publishTransfers() {
  status.setTransfers(transfersSnapshot());
}

function shareViewFor(share: ShareRecord, session?: Session) {
  return {
    id: share.id,
    name: share.name,
    localRoot: share.localRoot,
    inviteUrl: inviteUrlFor(share),
    peers: session
      ? [...session.peerById.values()].map((p) => ({
          pubkey: p.pubkey,
          hostname: p.hostname,
          online: true,
          peerId: p.peerId,
        }))
      : [],
    lastSyncAt: share.lastSyncAt,
    paused: !!share.paused,
  };
}

function publishShares() {
  const byId = new Map<string, ReturnType<typeof shareViewFor>>();
  for (const rec of configuredShares.values()) {
    const live = sessions.get(rec.id);
    byId.set(rec.id, shareViewFor(live ? live.share : rec, live));
  }
  for (const s of sessions.values()) {
    if (!byId.has(s.share.id)) {
      byId.set(s.share.id, shareViewFor(s.share, s));
    }
  }
  const shares = [...byId.values()];
  status.setShares(shares);
  status.setEnabled(shares.length > 0);
}

export async function refreshPublishedShares(): Promise<void> {
  const shares = await listShares();
  configuredShares.clear();
  for (const rec of shares) configuredShares.set(rec.id, rec);
  publishShares();
}

async function persist(share: ShareRecord) {
  configuredShares.set(share.id, share);
  await saveShare(share);
}

function bumpSeq(share: ShareRecord): number {
  share.localSeq = (share.localSeq || 0) + 1;
  const id = current()?.signingPubkey;
  if (id) share.vectorClock[id] = share.localSeq;
  return share.localSeq;
}

function recordPeerClock(
  share: ShareRecord,
  pubkey: string,
  clock: VectorClock | undefined,
): boolean {
  if (!pubkey || !clock) return false;
  const self = current()?.signingPubkey;
  if (self && pubkey === self) return false;
  const peerClocks = (share.peerClocks ??= {});
  const prev = propertyAt(peerClocks, pubkey) || {};
  const merged = mergeClocks(prev, clock);
  let changed = !propertyAt(peerClocks, pubkey);
  if (!changed) {
    for (const [k, v] of Object.entries(merged)) {
      if ((propertyAt(prev, k) ?? 0) !== v) {
        changed = true;
        break;
      }
    }
  }
  if (changed) peerClocks[pubkey] = merged;
  return changed;
}

function knownRemotePeersFor(share: ShareRecord, peers?: Iterable<PeerInfo>): Set<string> {
  const out = new Set<string>();
  if (share.peerClocks) {
    for (const pubkey of Object.keys(share.peerClocks)) out.add(pubkey);
  }
  for (const pubkey of Object.keys(share.vectorClock)) out.add(pubkey);
  if (share.creatorPubkey) out.add(share.creatorPubkey);
  if (peers) {
    for (const p of peers) {
      if (p.pubkey) out.add(p.pubkey);
    }
  }
  const self = current()?.signingPubkey;
  if (self) out.delete(self);
  return out;
}

function runTombstoneGcOnShare(
  share: ShareRecord,
  opts?: {
    peers?: Iterable<PeerInfo>;
    protectedPaths?: { has(path: string): boolean };
    now?: number;
  },
): string[] {
  const res = gcTombstones({
    synced: share.synced,
    peerClocks: share.peerClocks || {},
    knownPeers: knownRemotePeersFor(share, opts?.peers),
    selfPubkey: current()?.signingPubkey,
    now: opts?.now ?? Date.now(),
    protectedPaths: opts?.protectedPaths,
  });
  if (res.removed.length > 0) {
    share.synced = res.synced;
  }
  return res.removed;
}

async function ensureParentDirs(absFile: string): Promise<void> {
  const home = folder("home");
  const parts = absFile.split("/").filter(Boolean);
  parts.pop();
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    // The home folder and its ancestors are the filesystem's own.
    if (cur === home || home.startsWith(cur + "/")) continue;
    try {
      await stat(cur);
    } catch {
      await vfsMkdir(cur);
    }
  }
}

async function commitStagedBlob(absPath: string, blob: Blob): Promise<void> {
  await ensureParentDirs(absPath);
  if (blob.size > 512 * 1024) {
    const w = await openWrite(absPath, { mime: "application/octet-stream", versioning: true });
    try {
      for (let off = 0; off < blob.size; off += COMMIT_SLICE_BYTES) {
        const end = Math.min(off + COMMIT_SLICE_BYTES, blob.size);
        await w.write(blob.slice(off, end));
      }
      await w.close();
    } catch (err) {
      await w.abort().catch(() => {});
      throw err;
    }
  } else {
    await vfsWrite(absPath, {
      type: "file",
      mime: "application/octet-stream",
      blob,
    });
  }
}

async function cleanupStaging(stagePath: string): Promise<void> {
  try {
    await vfsRemove(stagePath);
    return;
  } catch {
    /* fallback */
  }
  try {
    await moveToTrash(stagePath);
  } catch {
    /* gone */
  }
}

function sameEntryVersion(a: SyncEntry, b: SyncEntry): boolean {
  return (
    a.type === b.type &&
    a.hash === b.hash &&
    !!a.deleted === !!b.deleted &&
    a.peer === b.peer &&
    a.seq === b.seq
  );
}

function acceptRemoteEntry(session: Session, entry: SyncEntry): void {
  session.share.synced[entry.path] = entry;
  if (session.startupBaseline.delete(entry.path) && session.resumeDebug) {
    console.debug("[sync-resume] peer entry accepted", entry.path);
  }
}

function pathUnavailable(path: string, unavailable: Set<string>): boolean {
  for (const prefix of unavailable) {
    if (prefix === "" || path === prefix || path.startsWith(prefix + "/")) return true;
  }
  return false;
}

function clearAcknowledgedBaselineForEntry(
  session: Session,
  clock: Record<string, number> | undefined,
  remote: SyncEntry,
): void {
  if (!session.startupBaseline.has(remote.path)) return;
  const pubkey = current()?.signingPubkey;
  if (!pubkey || !clock) return;
  const previous = session.startupBaseline.get(remote.path);
  if (previous && sameEntryVersion(remote, previous)) return;
  const entry = propertyAt(session.share.synced, remote.path);
  const seenSeq = clock[pubkey] || 0;
  if (entry?.peer !== pubkey || entry.seq > seenSeq) return;
  session.startupBaseline.delete(remote.path);
  if (session.resumeDebug) {
    console.debug("[sync-resume] peer acknowledged changed path", remote.path, seenSeq);
  }
}

async function applyRemoteEntry(
  session: Session,
  remote: SyncEntry,
  peer: PeerInfo,
): Promise<void> {
  const { share } = session;
  if (share.paused) return;
  if (pathUnavailable(remote.path, session.unavailablePaths)) return;
  const abs = joinRoot(share.localRoot, remote.path);
  const currentEntry = propertyAt(share.synced, remote.path) || null;
  const hadStartupChange = session.startupBaseline.has(remote.path);
  const previousEntry = session.startupBaseline.get(remote.path) || null;
  if (hadStartupChange && currentEntry && sameEntryVersion(remote, currentEntry)) {
    session.startupBaseline.delete(remote.path);
  } else if (hadStartupChange && previousEntry && sameEntryVersion(remote, previousEntry)) {
    if (session.resumeDebug) {
      console.debug("[sync-resume] ignored stale manifest entry", remote.path);
    }
    return;
  }
  const synced = session.startupBaseline.has(remote.path) ? previousEntry : currentEntry;
  let diskHash: string | null = null;
  let diskType: "file" | "folder" | null = null;
  try {
    const st = await stat(abs);
    if (!st) throw new Error("ENOENT");
    diskType = st.type === "folder" ? "folder" : "file";
    if (diskType === "folder") diskHash = "";
    else {
      const h = await hashFileAt(abs);
      diskHash = h?.hash ?? null;
    }
  } catch {
    diskHash = null;
    diskType = null;
  }

  const decision = decideMerge({
    synced,
    diskHash,
    diskType,
    remote,
    peerHostname: peer.hostname,
  });
  if (session.resumeDebug && hadStartupChange) {
    console.debug("[sync-resume] remote merge", {
      path: remote.path,
      op: decision.op,
      localHash: diskHash,
      remoteHash: remote.hash,
    });
  }

  if (decision.op === "noop" || decision.op === "offer") {
    if (decision.op === "noop") {
      if (!remote.deleted) {
        acceptRemoteEntry(session, remote);
      } else {
        session.startupBaseline.delete(remote.path);
      }
      share.vectorClock = mergeClocks(share.vectorClock, { [remote.peer]: remote.seq });
    }
    return;
  }

  if (decision.op === "delete-local") {
    try {
      await moveToTrash(abs);
    } catch {
      /* */
    }
    acceptRemoteEntry(session, { ...remote, deletedAt: remote.deletedAt ?? Date.now() });
    share.vectorClock = mergeClocks(share.vectorClock, { [remote.peer]: remote.seq });
    await persist(share);
    return;
  }

  if (decision.op === "conflict") {
    // Download peer bytes under conflicted name; keep local.
    const parent = remote.path.includes("/")
      ? remote.path.slice(0, remote.path.lastIndexOf("/"))
      : "";
    const conflictPath = parent
      ? `${parent}/${decision.conflictBasename}`
      : decision.conflictBasename;
    status.addConflict({
      shareId: share.id,
      path: conflictPath,
      absPath: joinRoot(share.localRoot, conflictPath),
      at: Date.now(),
      peerHostname: peer.hostname,
    });
    if (remote.type === "folder" || remote.deleted) return;
    await requestDownload(session, { ...remote, path: conflictPath }, peer, remote);
    return;
  }

  {
    if (remote.type === "folder") {
      await ensureParentDirs(abs + "/.keep");
      try {
        await vfsMkdir(abs);
      } catch {
        /* exists */
      }
      acceptRemoteEntry(session, remote);
      share.vectorClock = mergeClocks(share.vectorClock, { [remote.peer]: remote.seq });
      await persist(share);
      return;
    }
    await requestDownload(session, remote, peer, remote);
  }
}

async function finalizeDownload(
  session: Session,
  destRel: string,
  stagePath: string,
  stagedBlob: Blob,
  sourceEntry: SyncEntry,
  row?: TransferRow,
): Promise<boolean> {
  const abs = joinRoot(session.share.localRoot, destRel);
  try {
    await commitStagedBlob(abs, stagedBlob);
    await cleanupStaging(stagePath);
  } catch (e) {
    console.warn("[folder-sync] commit failed", abs, e);
    if (row) row.status = "error";
    return false;
  }

  acceptRemoteEntry(session, { ...sourceEntry, path: destRel });
  session.share.vectorClock = mergeClocks(session.share.vectorClock, {
    [sourceEntry.peer]: sourceEntry.seq,
  });
  session.share.lastSyncAt = Date.now();
  await persist(session.share);
  if (row) row.status = "done";
  publishShares();
  return true;
}

async function requestDownload(
  session: Session,
  destEntry: SyncEntry,
  peer: PeerInfo,
  sourceEntry: SyncEntry,
): Promise<void> {
  // Avoid duplicate concurrent writers on the same destination path.
  for (const [existingReqId, existing] of session.downloads) {
    if (existing.destPath !== destEntry.path) continue;
    if (existing.sourceEntry.hash === sourceEntry.hash) return;
    await existing.receiver.abort().catch(() => {});
    session.downloads.delete(existingReqId);
  }

  const reqId = newReqId();
  const absPath = joinRoot(session.share.localRoot, destEntry.path);
  const stage = stagingPath(session.share.id, destEntry.path, sourceEntry.hash);
  await ensureParentDirs(stage);

  let writer = await openWrite(stage, {
    append: true,
    mime: "application/octet-stream",
    versioning: false,
  });
  let receiver = new StreamingChunkReceiver({
    writer,
    expectedHash: sourceEntry.hash,
    expectedPath: sourceEntry.path,
    expectedSize: sourceEntry.size,
  });
  let resumeOffset = await receiver.prepare();

  // If the full staged file is already on disk (e.g. crash right before commit),
  // verify and commit it locally without re-downloading.
  if (resumeOffset === sourceEntry.size && sourceEntry.size > 0) {
    await receiver.close();
    try {
      const stagedBlob = await readBlob(stage);
      if (await verifyBlobHash(stagedBlob, sourceEntry.hash)) {
        const committed = await finalizeDownload(
          session,
          destEntry.path,
          stage,
          stagedBlob,
          sourceEntry,
        );
        if (committed) return;
      }
    } catch {
      /* staged file unreadable; fall through to fresh download */
    }
    writer = await openWrite(stage, {
      append: false,
      mime: "application/octet-stream",
      versioning: false,
    });
    receiver = new StreamingChunkReceiver({
      writer,
      expectedHash: sourceEntry.hash,
      expectedPath: sourceEntry.path,
      expectedSize: sourceEntry.size,
    });
    resumeOffset = await receiver.prepare();
  }

  const row: TransferRow = {
    id: reqId,
    shareId: session.share.id,
    path: destEntry.path,
    absPath,
    direction: "download",
    peerId: peer.peerId,
    peerName: peer.hostname,
    bytesDone: resumeOffset,
    bytesTotal: sourceEntry.size,
    status: "active",
  };
  session.downloads.set(reqId, {
    receiver,
    stagePath: stage,
    row,
    destPath: destEntry.path,
    sourceEntry,
  });
  publishTransfers();

  try {
    await promiseFrom(() =>
      session.room.actions.sendNeed(
        {
          v: PROTOCOL_VERSION,
          reqId,
          shareId: session.share.roomId,
          path: sourceEntry.path,
          hash: sourceEntry.hash,
          ...(resumeOffset > 0 ? { offset: resumeOffset } : {}),
        },
        peer.peerId,
      ),
    );
  } catch (err) {
    await receiver.abort().catch(() => {});
    session.downloads.delete(reqId);
    publishTransfers();
    throw err;
  }
}

async function handleNeed(session: Session, payload: NeedPayload, peerId: string): Promise<void> {
  const peer = session.peerById.get(peerId);
  const abs = joinRoot(session.share.localRoot, payload.path);
  let blob: Blob;
  try {
    blob = await readBlob(abs);
    if (blob.size > MAX_FILE_BYTES) throw new Error("too large");
  } catch (e) {
    console.warn("[folder-sync] need read failed", payload.path, e);
    return;
  }
  const initialDone =
    payload.offset && payload.offset > 0 && payload.offset < blob.size ? payload.offset : 0;
  const row: TransferRow = {
    id: payload.reqId,
    shareId: session.share.id,
    path: payload.path,
    absPath: abs,
    direction: "upload",
    peerId,
    peerName: peer?.hostname || "peer",
    bytesDone: initialDone,
    bytesTotal: blob.size,
    status: "active",
  };
  session.uploads.set(payload.reqId, row);
  publishTransfers();
  try {
    await sendFileChunks({
      shareId: session.share.roomId,
      reqId: payload.reqId,
      path: payload.path,
      hash: payload.hash,
      bytes: blob,
      offset: payload.offset,
      peerId,
      send: session.room.actions.sendChunk,
      onProgress: (done, total) => {
        row.bytesDone = done;
        row.bytesTotal = total;
        publishTransfers();
      },
    });
    row.status = "done";
  } catch (e) {
    row.status = "error";
    console.warn("[folder-sync] upload failed", e);
  }
  publishTransfers();
  setTimeout(() => {
    session.uploads.delete(payload.reqId);
    publishTransfers();
  }, 2000);
}

async function handleChunk(
  session: Session,
  bytes: Uint8Array | null,
  meta: ChunkMeta,
  _peerId: string,
): Promise<void> {
  const dl = session.downloads.get(meta.reqId);
  if (!dl) return;

  let result: Awaited<ReturnType<StreamingChunkReceiver["accept"]>>;
  try {
    result = await dl.receiver.accept(bytes, meta);
  } catch (e) {
    console.warn("[folder-sync] chunk stream failed", dl.destPath, e);
    await dl.receiver.abort().catch(() => {});
    dl.row.status = "error";
    session.downloads.delete(meta.reqId);
    publishTransfers();
    return;
  }

  dl.row.bytesDone = result.bytesWritten;
  dl.row.bytesTotal = result.bytesTotal;
  publishTransfers();
  if (!result.done) return;

  let stagedBlob: Blob;
  try {
    stagedBlob = await readBlob(dl.stagePath);
  } catch (e) {
    console.warn("[folder-sync] staged read failed", dl.stagePath, e);
    dl.row.status = "error";
    session.downloads.delete(meta.reqId);
    publishTransfers();
    return;
  }

  const ok = await verifyBlobHash(stagedBlob, meta.hash);
  if (!ok) {
    await cleanupStaging(dl.stagePath);
    dl.row.status = "error";
    session.downloads.delete(meta.reqId);
    publishTransfers();
    return;
  }

  await finalizeDownload(session, dl.destPath, dl.stagePath, stagedBlob, dl.sourceEntry, dl.row);
  publishTransfers();
  session.downloads.delete(meta.reqId);
  publishTransfers();
}

async function reconcileLocalTree(
  share: ShareRecord,
  pubkey: string,
): Promise<{ changed: SyncEntry[]; unavailable: Set<string> } | null> {
  const entries: SyncEntry[] = [];
  const scan = await walkLocalTree(
    share.localRoot,
    pubkey,
    (rel) => propertyAt(share.synced, rel)?.seq ?? 0,
    share.synced,
  );
  if (!scan.rootAvailable) return null;
  const tree = scan.entries;
  for (const [rel, ent] of tree) {
    const prev = propertyAt(share.synced, rel);
    if (!prev || prev.hash !== ent.hash || prev.type !== ent.type || prev.deleted) {
      ent.seq = bumpSeq(share);
      ent.peer = pubkey;
      share.synced[rel] = ent;
      entries.push(ent);
    }
  }
  // Tombstones for paths removed while the watcher was stopped.
  const now = Date.now();
  for (const [rel, prev] of Object.entries(share.synced)) {
    if (prev.deleted || tree.has(rel) || pathUnavailable(rel, scan.unavailable)) continue;
    const seq = bumpSeq(share);
    const ent: SyncEntry = {
      ...prev,
      deleted: true,
      deletedAt: now,
      mtime: now,
      seq,
      peer: pubkey,
    };
    share.synced[rel] = ent;
    entries.push(ent);
  }
  return { changed: entries, unavailable: scan.unavailable };
}

async function broadcastLocalChanges(session: Session, paths?: string[]): Promise<void> {
  const id = await loadOrCreate();
  const entries: SyncEntry[] = [];

  if (paths && paths.length) {
    for (const abs of paths) {
      const rel = relFromRoot(session.share.localRoot, abs);
      if (rel == null || rel === "") continue;
      try {
        const st = await stat(abs);
        if (!st) throw new Error("ENOENT");
        if (st.type === "folder") {
          session.unavailablePaths.delete(rel);
          const seq = bumpSeq(session.share);
          const ent: SyncEntry = {
            path: rel,
            type: "folder",
            size: 0,
            mtime: Number(st.modifiedAt) || Date.now(),
            hash: "",
            peer: id.signingPubkey,
            seq,
          };
          session.share.synced[rel] = ent;
          entries.push(ent);
        } else {
          const h = await hashFileAt(abs);
          if (!h) continue;
          if (h.size > MAX_FILE_BYTES) {
            session.unavailablePaths.add(rel);
            console.warn("[folder-sync] skip oversized", abs);
            continue;
          }
          session.unavailablePaths.delete(rel);
          const seq = bumpSeq(session.share);
          const ent: SyncEntry = {
            path: rel,
            type: "file",
            size: h.size,
            mtime: h.mtime,
            hash: h.hash,
            peer: id.signingPubkey,
            seq,
          };
          session.share.synced[rel] = ent;
          entries.push(ent);
        }
      } catch {
        // Deleted
        const prev = propertyAt(session.share.synced, rel);
        if (prev && !prev.deleted) {
          const now = Date.now();
          const seq = bumpSeq(session.share);
          const ent: SyncEntry = {
            ...prev,
            deleted: true,
            deletedAt: now,
            mtime: now,
            seq,
            peer: id.signingPubkey,
          };
          session.share.synced[rel] = ent;
          entries.push(ent);
        }
      }
    }
  } else {
    const scan = await reconcileLocalTree(session.share, id.signingPubkey);
    if (!scan) {
      if (session.resumeDebug) console.debug("[sync-resume] scan aborted: root unavailable");
      return;
    }
    session.unavailablePaths = scan.unavailable;
    entries.push(...scan.changed);
  }

  if (!entries.length) {
    await persist(session.share);
    return;
  }
  await persist(session.share);

  const base = {
    v: PROTOCOL_VERSION,
    shareId: session.share.roomId,
    pubkey: id.signingPubkey,
    entries,
    vectorClock: session.share.vectorClock,
  };
  const sig = await signPayload(base, id.signingPrivateKey);
  const payload: ChgPayload = { ...base, sig };
  await session.room.actions.sendChg(payload);
  session.share.lastSyncAt = Date.now();
  await persist(session.share);
  publishShares();
}

function onPeerJoined(session: Session, peer: PeerInfo): Promise<void> {
  return promiseFrom(async () => {
    session.peerById.set(peer.peerId, peer);
    const clockChanged = recordPeerClock(session.share, peer.pubkey, peer.vectorClock);
    const collected = runTombstoneGcOnShare(session.share, {
      peers: session.peerById.values(),
      protectedPaths: session.startupBaseline,
    });
    if (clockChanged || collected.length > 0) {
      await persist(session.share);
    }
    publishShares();
    // Exchange manifests.
    return session.room.actions.sendManGet(
      {
        v: PROTOCOL_VERSION,
        reqId: newReqId(),
        shareId: session.share.roomId,
        since: session.share.vectorClock,
      },
      peer.peerId,
    );
  });
}

function allSyncedEntries(session: Session): SyncEntry[] {
  return Object.values(session.share.synced).filter(
    (entry) => !pathUnavailable(entry.path, session.unavailablePaths),
  );
}

async function startSession(share: ShareRecord): Promise<void> {
  configuredShares.set(share.id, share);
  if (sessions.has(share.id)) return;
  const pending = starting.get(share.id);
  if (pending) return pending;
  if (share.paused) return;

  const task = startSessionImpl(share);
  starting.set(share.id, task);
  try {
    await task;
  } finally {
    if (starting.get(share.id) === task) starting.delete(share.id);
  }
}

async function startSessionImpl(share: ShareRecord): Promise<void> {
  // A paused or closed session has no VFS watcher. Reconcile the disk before
  // joining the room so the first manifest exchange includes offline edits.
  let resumeDebug = false;
  try {
    const storage = (globalThis as { localStorage?: { getItem(key: string): string | null } })
      .localStorage;
    resumeDebug = storage?.getItem("yore.sync.resumeDebug") === "1";
  } catch {
    // Storage may be unavailable in tests or private browsing.
  }
  const id = await loadOrCreate();
  const priorSynced = { ...share.synced };
  const scan = await reconcileLocalTree(share, id.signingPubkey);
  if (!scan) {
    console.warn("[folder-sync] share root unavailable; session not started", share.localRoot);
    if (resumeDebug) {
      console.debug("[sync-resume] scan aborted: root unavailable", share.localRoot);
    }
    return;
  }
  const { changed } = scan;
  const startupBaseline = new Map<string, SyncEntry | null>(
    changed.map((entry) => [entry.path, propertyAt(priorSynced, entry.path) || null]),
  );
  runTombstoneGcOnShare(share, { protectedPaths: startupBaseline });
  await persist(share);
  if (resumeDebug) {
    console.debug("[sync-resume] local scan", {
      localShareId: share.id,
      entriesChanged: changed.length,
      entriesKnown: Object.keys(share.synced).length,
      pathsUnavailable: [...scan.unavailable],
    });
  }

  const sessionRef: { s?: Session } = {};

  const room = await joinShareRoom(share, {
    getVectorClock: () => sessionRef.s?.share.vectorClock || share.vectorClock,
    getHostname: () => hostnameCache,
    onPeer: (peer) => {
      const s = sessionRef.s;
      if (s) return onPeerJoined(s, peer);
      return undefined;
    },
    onPeerLeave: (peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      s.peerById.delete(peerId);
      // Abort in-flight downloads from this peer while keeping staged partial bytes for resume.
      let removedDownloads = false;
      for (const [reqId, dl] of s.downloads) {
        if (dl.row.peerId !== peerId) continue;
        s.downloads.delete(reqId);
        removedDownloads = true;
        void dl.receiver.abort().catch(() => {});
      }
      if (removedDownloads) publishTransfers();
      publishShares();
    },
    onManGet: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      if (peer && payload.since) {
        peer.vectorClock = mergeClocks(peer.vectorClock, payload.since);
        const clockChanged = recordPeerClock(s.share, peer.pubkey, payload.since);
        const collected = runTombstoneGcOnShare(s.share, {
          peers: s.peerById.values(),
          protectedPaths: s.startupBaseline,
        });
        if (clockChanged || collected.length > 0) void persist(s.share);
      }
      const entries = allSyncedEntries(s);
      return s.room.actions.sendManPut(
        {
          v: PROTOCOL_VERSION,
          reqId: payload.reqId,
          shareId: s.share.roomId,
          entries,
        },
        peerId,
      );
    },
    onManPut: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      if (!peer) return;
      return (async () => {
        // Folders first.
        const entries = [...payload.entries].sort((a, b) => {
          if (a.type === b.type) return a.path.length - b.path.length;
          return a.type === "folder" ? -1 : 1;
        });
        for (const ent of entries) {
          clearAcknowledgedBaselineForEntry(s, peer.vectorClock, ent);
          await applyRemoteEntry(s, ent, peer);
        }
        runTombstoneGcOnShare(s.share, {
          peers: s.peerById.values(),
          protectedPaths: s.startupBaseline,
        });
        await persist(s.share);
        await s.room.actions.sendAck(
          {
            v: PROTOCOL_VERSION,
            shareId: s.share.roomId,
            pubkey: current()?.signingPubkey || "",
            vectorClock: s.share.vectorClock,
          },
          peerId,
        );
        publishShares();
      })();
    },
    onNeed: (payload, peerId) => {
      const s = sessionRef.s;
      if (s) return handleNeed(s, payload, peerId);
      return undefined;
    },
    onChunk: (bytes, meta, peerId) => {
      const s = sessionRef.s;
      if (s) return handleChunk(s, bytes, meta, peerId);
      return undefined;
    },
    onChg: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      if (!peer) return;
      return (async () => {
        peer.vectorClock = mergeClocks(peer.vectorClock, payload.vectorClock);
        recordPeerClock(s.share, peer.pubkey, payload.vectorClock);
        for (const ent of payload.entries) {
          clearAcknowledgedBaselineForEntry(s, payload.vectorClock, ent);
          await applyRemoteEntry(s, ent, peer);
        }
        s.share.vectorClock = mergeClocks(s.share.vectorClock, payload.vectorClock);
        runTombstoneGcOnShare(s.share, {
          peers: s.peerById.values(),
          protectedPaths: s.startupBaseline,
        });
        await persist(s.share);
        if (payload.entries.length > 0) {
          await s.room.actions.sendAck(
            {
              v: PROTOCOL_VERSION,
              shareId: s.share.roomId,
              pubkey: current()?.signingPubkey || "",
              vectorClock: s.share.vectorClock,
            },
            peerId,
          );
        }
        publishShares();
      })();
    },
    onAck: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      const pubkey = peer?.pubkey || payload.pubkey;
      if (peer) peer.vectorClock = mergeClocks(peer.vectorClock, payload.vectorClock);
      const clockChanged = recordPeerClock(s.share, pubkey, payload.vectorClock);
      const collected = runTombstoneGcOnShare(s.share, {
        peers: s.peerById.values(),
        protectedPaths: s.startupBaseline,
      });
      if (clockChanged || collected.length > 0) {
        return persist(s.share);
      }
      return undefined;
    },
  });

  const pending = new Set<string>();
  let unsubVfs: FileWatch;
  try {
    unsubVfs = vfsWatch(share.localRoot, (evt) => {
      const s = sessionRef.s;
      if (!s || s.share.paused) return;
      const p = evt.path || evt.to;
      if (p && isUnderRoot(share.localRoot, p)) pending.add(p);
      if (evt.from && isUnderRoot(share.localRoot, evt.from)) pending.add(evt.from);
      if (s.debounce) clearTimeout(s.debounce);
      s.debounce = setTimeout(() => {
        const paths = [...pending];
        pending.clear();
        void broadcastLocalChanges(s, paths);
      }, LOCAL_DEBOUNCE_MS);
    });
  } catch (err) {
    await room.leave();
    throw err;
  }

  const session: Session = {
    share,
    room,
    unsubVfs,
    debounce: null,
    downloads: new Map(),
    uploads: new Map(),
    peerById: new Map(),
    startupBaseline,
    unavailablePaths: scan.unavailable,
    resumeDebug,
  };
  sessionRef.s = session;
  sessions.set(share.id, session);
  publishShares();
}

export async function stopSession(shareId: string): Promise<void> {
  try {
    await starting.get(shareId);
  } catch {
    // A failed start has no live resources to stop.
  }
  const s = sessions.get(shareId);
  if (!s) return;
  if (s.debounce) clearTimeout(s.debounce);
  try {
    s.unsubVfs.cancel();
  } catch {
    /* */
  }
  const aborts: Promise<void>[] = [];
  for (const dl of s.downloads.values()) {
    aborts.push(dl.receiver.abort().catch(() => {}));
  }
  s.downloads.clear();
  const leaving = s.room.leave();
  sessions.delete(shareId);
  publishTransfers();
  publishShares();
  await Promise.all(aborts);
  try {
    await leaving;
  } catch (error) {
    console.warn("[folder-sync] leave failed", error);
  }
}

export async function startAllSessions(): Promise<void> {
  await refreshHostname();
  const shares = await listShares();
  configuredShares.clear();
  for (const rec of shares) configuredShares.set(rec.id, rec);
  status.setEnabled(shares.length > 0);
  await Promise.all(
    shares.map(async (sh) => {
      try {
        await startSession(sh);
      } catch (e) {
        console.warn("[folder-sync] start session failed", sh.id, e);
      }
    }),
  );
  publishShares();
}

export async function stopAllSessions(): Promise<void> {
  const ids = new Set([...sessions.keys(), ...starting.keys()]);
  for (const id of ids) await stopSession(id);
  configuredShares.clear();
  status.setEnabled(false);
  status.setShares([]);
  status.setTransfers([]);
}

export async function reloadShare(shareId: string): Promise<void> {
  await stopSession(shareId);
  const rec = await loadShare(shareId);
  if (rec) {
    configuredShares.set(rec.id, rec);
    if (!rec.paused) await startSession(rec);
  } else {
    configuredShares.delete(shareId);
  }
  publishShares();
}

export function getSessions(): Session[] {
  return [...sessions.values()];
}
