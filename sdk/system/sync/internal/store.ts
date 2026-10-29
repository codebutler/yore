// Persist share configs + per-share clocks/manifests under /Home/Library/Sync.

import { mkdir, write, readBlob, list, remove, moveToTrash, appFolderIcon } from "../../files.ts";
import { DEFAULT_SYNC_ROOT, LIBRARY_ROOT, type SyncEntry, type VectorClock } from "./protocol.ts";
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
  lastSyncAt: number | null;
}

async function ensureLibrary(): Promise<void> {
  await mkdir("/Home/Library", { icon: { base: "px-library" } });
  await mkdir(LIBRARY_ROOT, { icon: appFolderIcon("px-sync") });
  await mkdir(DEFAULT_SYNC_ROOT, { icon: appFolderIcon("px-sync") });
}

function shareDir(id: string): string {
  return `${LIBRARY_ROOT}/${id}`;
}

function shareJsonPath(id: string): string {
  return `${shareDir(id)}/share.json`;
}

export async function listShares(): Promise<ShareRecord[]> {
  await ensureLibrary();
  let entries: Awaited<ReturnType<typeof list>> = [];
  try {
    entries = await list(LIBRARY_ROOT);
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
    const rec = JSON.parse(text) as ShareRecord;
    if (!rec?.id || !rec.secret || !rec.localRoot) return null;
    rec.vectorClock = rec.vectorClock || {};
    rec.localSeq = rec.localSeq || 0;
    rec.synced = rec.synced || {};
    rec.lastSyncAt = rec.lastSyncAt ?? null;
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
  const parts = localRoot.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    if (cur === "/Home") continue;
    await mkdir(cur, cur === localRoot ? { icon: appFolderIcon("px-sync") } : undefined);
  }
  void name;
}

export function stagingPath(shareId: string, relPath: string): string {
  const safe = relPath.replace(/\//g, "__");
  return `${shareDir(shareId)}/staging/${safe}.part`;
}
