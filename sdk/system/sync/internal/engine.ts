import { propertyAt } from "../../../std/record.ts";
// Sync engine: local subscribe → chg; remote merge → need/chunk; uploads on need.

import { promiseFrom } from "../../../std/promise.ts";
import {
  watch as vfsWatch,
  type FileWatch,
  write as vfsWrite,
  mkdir as vfsMkdir,
  moveToTrash,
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
} from "./protocol.ts";
import { decideMerge, mergeClocks } from "./merge.ts";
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
import { ChunkAssembler, sendFileChunks, verifyAssembled } from "./transfer.ts";
import { signPayload } from "./sign.ts";
import { joinRoot, relFromRoot, isUnderRoot } from "./paths.ts";
import * as status from "./status.ts";
import type { TransferRow } from "./status.ts";
import { getIdentity as getNetFsIdentity } from "../../neighbors/identity.ts";

interface Session {
  share: ShareRecord;
  room: ShareRoom;
  unsubVfs: FileWatch;
  debounce: ReturnType<typeof setTimeout> | null;
  downloads: Map<string, { assembler: ChunkAssembler; row: TransferRow }>;
  uploads: Map<string, TransferRow>;
  peerById: Map<string, PeerInfo>;
  /** Previous per-path state for files changed during the startup scan. */
  startupBaseline: Map<string, SyncEntry | null>;
  unavailablePaths: Set<string>;
  resumeDebug: boolean;
}

const sessions = new Map<string, Session>();
const starting = new Map<string, Promise<void>>();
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

function publishShares() {
  const shares = [...sessions.values()].map((s) => ({
    id: s.share.id,
    name: s.share.name,
    localRoot: s.share.localRoot,
    inviteUrl: inviteUrlFor(s.share),
    peers: [...s.peerById.values()].map((p) => ({
      pubkey: p.pubkey,
      hostname: p.hostname,
      online: true,
      peerId: p.peerId,
    })),
    lastSyncAt: s.share.lastSyncAt,
    paused: !!s.share.paused,
  }));
  // Also include configured shares that aren't in a live session yet.
  status.setShares(shares);
  status.setEnabled(shares.length > 0);
}

async function persist(share: ShareRecord) {
  await saveShare(share);
}

function bumpSeq(share: ShareRecord): number {
  share.localSeq = (share.localSeq || 0) + 1;
  const id = current()?.signingPubkey;
  if (id) share.vectorClock[id] = share.localSeq;
  return share.localSeq;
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

async function writeBytes(absPath: string, bytes: Uint8Array): Promise<void> {
  await ensureParentDirs(absPath);
  const ab = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  if (ab.byteLength > 512 * 1024) {
    const w = await openWrite(absPath, { mime: "application/octet-stream", versioning: true });
    await w.write(new Uint8Array(ab));
    await w.close();
  } else {
    await vfsWrite(absPath, {
      type: "file",
      mime: "application/octet-stream",
      blob: new Blob([ab]),
    });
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
    if (decision.op === "noop" && !remote.deleted) {
      acceptRemoteEntry(session, remote);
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
    acceptRemoteEntry(session, remote);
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

function requestDownload(
  session: Session,
  destEntry: SyncEntry,
  peer: PeerInfo,
  sourceEntry: SyncEntry,
): Promise<void> {
  return promiseFrom(() => {
    const reqId = newReqId();
    const absPath = joinRoot(session.share.localRoot, destEntry.path);
    const row: TransferRow = {
      id: reqId,
      shareId: session.share.id,
      path: destEntry.path,
      absPath,
      direction: "download",
      peerId: peer.peerId,
      peerName: peer.hostname,
      bytesDone: 0,
      bytesTotal: sourceEntry.size,
      status: "active",
    };
    session.downloads.set(reqId, { assembler: new ChunkAssembler(), row });
    publishTransfers();
    const sending = session.room.actions.sendNeed(
      {
        v: PROTOCOL_VERSION,
        reqId,
        shareId: session.share.roomId,
        path: sourceEntry.path,
        hash: sourceEntry.hash,
      },
      peer.peerId,
    );
    // Stash intended dest path on the assembler via a side map.
    (session.downloads.get(reqId) as { destPath?: string }).destPath = destEntry.path;
    (session.downloads.get(reqId) as { sourceEntry?: SyncEntry }).sourceEntry = sourceEntry;
    return sending;
  });
}

async function handleNeed(session: Session, payload: NeedPayload, peerId: string): Promise<void> {
  const peer = session.peerById.get(peerId);
  const abs = joinRoot(session.share.localRoot, payload.path);
  let bytes: Uint8Array;
  try {
    const blob = await readBlob(abs);
    if (blob.size > MAX_FILE_BYTES) throw new Error("too large");
    bytes = new Uint8Array(await blob.arrayBuffer());
  } catch (e) {
    console.warn("[folder-sync] need read failed", payload.path, e);
    return;
  }
  const row: TransferRow = {
    id: payload.reqId,
    shareId: session.share.id,
    path: payload.path,
    absPath: abs,
    direction: "upload",
    peerId,
    peerName: peer?.hostname || "peer",
    bytesDone: 0,
    bytesTotal: bytes.byteLength,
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
      bytes,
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
  const dl = session.downloads.get(meta.reqId) as
    | {
        assembler: ChunkAssembler;
        row: TransferRow;
        destPath?: string;
        sourceEntry?: SyncEntry;
      }
    | undefined;
  if (!dl) return;
  const result = dl.assembler.accept(bytes, meta);
  dl.row.bytesDone = Math.min(meta.size, ((meta.seq + 1) / Math.max(meta.total, 1)) * meta.size);
  dl.row.bytesTotal = meta.size;
  publishTransfers();
  if (!result.done || !result.complete) return;

  const ok = await verifyAssembled(result.complete, meta.hash);
  if (!ok) {
    dl.row.status = "error";
    publishTransfers();
    session.downloads.delete(meta.reqId);
    return;
  }

  const destRel = dl.destPath || meta.path;
  const abs = joinRoot(session.share.localRoot, destRel);
  // Stage then commit.
  try {
    const stage = stagingPath(session.share.id, destRel);
    await writeBytes(stage, result.complete);
    await writeBytes(abs, result.complete);
    try {
      await moveToTrash(stage);
    } catch {
      /* */
    }
  } catch (e) {
    console.warn("[folder-sync] commit failed", abs, e);
    dl.row.status = "error";
    publishTransfers();
    session.downloads.delete(meta.reqId);
    return;
  }

  const src = dl.sourceEntry || {
    path: destRel,
    type: "file" as const,
    size: result.complete.byteLength,
    mtime: Date.now(),
    hash: meta.hash,
    peer: session.peerById.get(_peerId)?.pubkey || "",
    seq: 0,
  };
  acceptRemoteEntry(session, { ...src, path: destRel });
  session.share.vectorClock = mergeClocks(session.share.vectorClock, {
    [src.peer]: src.seq,
  });
  session.share.lastSyncAt = Date.now();
  await persist(session.share);
  dl.row.status = "done";
  publishTransfers();
  session.downloads.delete(meta.reqId);
  publishTransfers();
  publishShares();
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
  for (const [rel, prev] of Object.entries(share.synced)) {
    if (prev.deleted || tree.has(rel) || pathUnavailable(rel, scan.unavailable)) continue;
    const seq = bumpSeq(share);
    const ent: SyncEntry = { ...prev, deleted: true, seq, peer: pubkey };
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
          const seq = bumpSeq(session.share);
          const ent: SyncEntry = { ...prev, deleted: true, seq, peer: id.signingPubkey };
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
  return promiseFrom(() => {
    session.peerById.set(peer.peerId, peer);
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
      publishShares();
    },
    onManGet: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      if (peer && payload.since) {
        peer.vectorClock = mergeClocks(peer.vectorClock, payload.since);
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
        for (const ent of payload.entries) {
          clearAcknowledgedBaselineForEntry(s, payload.vectorClock, ent);
          await applyRemoteEntry(s, ent, peer);
        }
        s.share.vectorClock = mergeClocks(s.share.vectorClock, payload.vectorClock);
        await persist(s.share);
        publishShares();
      })();
    },
    onAck: (payload, peerId) => {
      const peer = sessionRef.s?.peerById.get(peerId);
      if (peer) peer.vectorClock = mergeClocks(peer.vectorClock, payload.vectorClock);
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
  const leaving = s.room.leave();
  sessions.delete(shareId);
  publishTransfers();
  publishShares();
  try {
    await leaving;
  } catch (error) {
    console.warn("[folder-sync] leave failed", error);
  }
}

export async function startAllSessions(): Promise<void> {
  await refreshHostname();
  const shares = await listShares();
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
  // Refresh share list for tray even if sessions failed.
  if (!sessions.size && shares.length) {
    status.setShares(
      shares.map((s) => ({
        id: s.id,
        name: s.name,
        localRoot: s.localRoot,
        inviteUrl: inviteUrlFor(s),
        peers: [],
        lastSyncAt: s.lastSyncAt,
        paused: !!s.paused,
      })),
    );
  }
  publishShares();
}

export async function stopAllSessions(): Promise<void> {
  const ids = new Set([...sessions.keys(), ...starting.keys()]);
  for (const id of ids) await stopSession(id);
  status.setEnabled(false);
  status.setShares([]);
  status.setTransfers([]);
}

export async function reloadShare(shareId: string): Promise<void> {
  await stopSession(shareId);
  const rec = await loadShare(shareId);
  if (rec && !rec.paused) await startSession(rec);
  publishShares();
}

export function getSessions(): Session[] {
  return [...sessions.values()];
}
