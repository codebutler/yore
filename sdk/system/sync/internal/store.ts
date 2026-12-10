// Persist share configs + per-share clocks/manifests in sync's data folder.

import {
  mkdir,
  write,
  readBlob,
  list,
  remove,
  moveToTrash,
  appFolderIcon,
  folder,
} from "../../files.ts";
import { type SyncEntry, type VectorClock } from "./protocol.ts";
import { defaultSyncRoot, libraryRoot } from "./folders.ts";
import { buildSyncJoinUrl, roomIdForSecret } from "../invite.ts";

export interface ShareRecord {
  id: string;
  name: string;
  secret: string;
  roomId: string;
  creatorPubkey: string;
  localRoot: string;
  createdAt: number;
  paused?: boolean;
  /** Our last-applied vector clock. */
  vectorClock: VectorClock;
  /** Our monotonic seq for this share. */
  localSeq: number;
  /** Last known synced entry per relative path. */
  synced: Record<string, SyncEntry>;
  /** Last acknowledged vector clock per known peer pubkey (for tombstone GC). */
  peerClocks?: Record<string, VectorClock>;
  lastSyncAt: number | null;
}

// These fields were added after the original on-disk share format. Keep
// their absence visible until loadShare applies the established migration.
type BackfilledShareFields =
  | "vectorClock"
  | "localSeq"
  | "synced"
  | "peerClocks"
  | "lastSyncAt"
  | "roomId";
type StoredShareRecord = Omit<ShareRecord, BackfilledShareFields> &
  Partial<Pick<ShareRecord, BackfilledShareFields>>;

async function ensureLibrary(): Promise<void> {
  await mkdir(libraryRoot(), { icon: appFolderIcon("px-sync") });
  await mkdir(defaultSyncRoot(), { icon: appFolderIcon("px-sync") });
}

function shareDir(id: string): string {
  return `${libraryRoot()}/${id}`;
}

function shareJsonPath(id: string): string {
  return `${shareDir(id)}/share.json`;
}

export async function listShares(): Promise<ShareRecord[]> {
  await ensureLibrary();
  let entries: Awaited<ReturnType<typeof list>> = [];
  try {
    entries = await list(libraryRoot());
  } catch {
    return [];
  }
  const out: ShareRecord[] = [];
  for (const e of entries) {
    if (e.type !== "folder") continue;
    const rec = await loadShare(e.name as string);
    if (rec) out.push(rec);
  }
  out.sort((a, b) => a.createdAt - b.createdAt);
  return out;
}

export async function loadShare(id: string): Promise<ShareRecord | null> {
  try {
    const blob = await readBlob(shareJsonPath(id));
    const text = await blob.text();
    const stored = JSON.parse(text) as StoredShareRecord | null;
    if (!stored?.id || !stored.secret || !stored.localRoot) return null;
    const rec: ShareRecord = {
      ...stored,
      vectorClock: stored.vectorClock || {},
      localSeq: stored.localSeq || 0,
      synced: stored.synced || {},
      peerClocks: stored.peerClocks || {},
      lastSyncAt: stored.lastSyncAt ?? null,
      roomId: stored.roomId ?? "",
    };
    // Older records keep their local id, manifests, clocks and staging paths.
    // Rebuild the room identity from the invite secret if it is absent or stale.
    const roomId = await roomIdForSecret(rec.secret);
    if (rec.roomId !== roomId) {
      rec.roomId = roomId;
      await saveShare(rec);
    }
    return rec;
  } catch {
    return null;
  }
}

export async function saveShare(rec: ShareRecord): Promise<void> {
  await ensureLibrary();
  await mkdir(shareDir(rec.id));
  await mkdir(`${shareDir(rec.id)}/staging`);
  await write(shareJsonPath(rec.id), {
    type: "file",
    mime: "application/json",
    body: JSON.stringify(rec, null, 2),
    versioning: false,
  });
}

export async function deleteShare(id: string): Promise<void> {
  const path = shareDir(id);
  try {
    await moveToTrash(path);
  } catch {
    try {
      await remove(path);
    } catch {
      /* gone */
    }
  }
}

export function inviteUrlFor(rec: ShareRecord): string {
  return buildSyncJoinUrl(rec.secret, rec.creatorPubkey);
}

export async function ensureLocalRoot(localRoot: string, name: string): Promise<void> {
  await ensureLibrary();
  // Always mkdir (idempotent) — do not gate on stat(). Synthetic intermediate
  // folders can report as existing while the backend has no record, and the
  // child mkdir then ENOENTs (same trap as vfs.ensureFolder).
  const home = folder("home");
  const parts = localRoot.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    // The home folder and its ancestors are the filesystem's own.
    if (cur === home || home.startsWith(cur + "/")) continue;
    await mkdir(cur, cur === localRoot ? { icon: appFolderIcon("px-sync") } : undefined);
  }
  void name;
}

export function stagingPath(shareId: string, relPath: string, hash?: string): string {
  const safe = relPath.replace(/\//g, "__");
  const safeHash = hash ? hash.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16) : "";
  const suffix = safeHash ? `.${safeHash}` : "";
  return `${shareDir(shareId)}/staging/${safe}${suffix}.part`;
}
