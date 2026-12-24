// Persist share configs + per-share clocks/manifests in sync's data folder.

import { appFolderIcon, folder } from "../../files.ts";
import { list, mkdir, readBlob, remove, write } from "./own-files.ts";
import { type ShareRole, type SyncEntry, type VectorClock } from "./protocol.ts";
import { defaultSyncRoot, libraryRoot } from "./folders.ts";
import { buildSyncJoinUrl, roomIdForSecret } from "../invite.ts";

export interface HastyTaken {
  /** The key in `peerClocks` of the computer that told of it. */
  from: string;
  at: number;
}

export interface ShareRecord {
  id: string;
  name: string;
  secret: string;
  roomId: string;
  creatorPubkey: string;
  localRoot: string;
  createdAt: number;
  paused?: boolean;
  /** Share access role on this desktop (`"read-write"` by default). */
  role?: ShareRole;
  /** Optional hex Schnorr private key authorizing writes in this share (omitted on read-only peers). */
  writeKey?: string;
  /** Optional hex Schnorr public key corresponding to `writeKey` (used to verify remote writers). */
  writePubkey?: string;
  /** Opt-in Blossom offline blob & manifest relay for peers that do not overlap online. */
  offlineRelay?: boolean;
  /** Our last-applied vector clock. */
  vectorClock: VectorClock;
  /** Our monotonic seq for this share. */
  localSeq: number;
  /** Last known synced entry per relative path. */
  synced: Record<string, SyncEntry>;
  /** The folder's id when it was last in step. */
  rootId?: string;
  /** Files that were not there at the last look, and when that was: deleted
   *  only once a second look says the same. */
  missing?: Record<string, number>;
  /** Files that went to the Trash unasked, by path: the last time, and for the
   *  computer whose Yore told of it and does not ask. */
  hastyTaken?: Record<string, HastyTaken>;
  /** The text of the folder's `.syncignore` as it was last read. */
  ignoreList?: string;
  /** Lists that were in force here before one from elsewhere that ignores
   *  less: what they ignore stays here until the user agrees. */
  heldLists?: string[];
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
  | "roomId"
  | "role"
  | "offlineRelay";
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

function deviceJsonPath(): string {
  return `${libraryRoot()}/device.json`;
}

let cachedDeviceId: string | null = null;
let deviceIdPromise: Promise<string> | null = null;

function randomDeviceId(): string {
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Stable per-device identifier stored in sync's data folder (`device.json`),
 * distinguishing multiple desktops signed into the same Yore/Nostr account.
 */
export async function getOrCreateDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  if (deviceIdPromise) return deviceIdPromise;
  deviceIdPromise = (async () => {
    try {
      const blob = await readBlob(deviceJsonPath());
      const parsed = JSON.parse(await blob.text()) as { deviceId?: unknown } | null;
      if (parsed && typeof parsed.deviceId === "string" && parsed.deviceId.length >= 8) {
        cachedDeviceId = parsed.deviceId;
        return cachedDeviceId;
      }
    } catch {
      /* generate a fresh id */
    }
    const next = randomDeviceId();
    cachedDeviceId = next;
    try {
      await ensureLibrary();
      await write(deviceJsonPath(), {
        type: "file",
        mime: "application/json",
        body: JSON.stringify({ deviceId: next, createdAt: Date.now() }, null, 2),
        versioning: false,
      });
    } catch {
      /* in-memory fallback when VFS is mocked or read-only */
    }
    return next;
  })();
  try {
    return await deviceIdPromise;
  } finally {
    deviceIdPromise = null;
  }
}

/** Test helper: override or reset cached device id. */
export function setCachedDeviceIdForTest(id: string | null): void {
  cachedDeviceId = id;
  deviceIdPromise = null;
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
    const role: ShareRole = stored.role === "read-only" ? "read-only" : "read-write";
    const rec: ShareRecord = {
      ...stored,
      role,
      // Read-only records must never hold a write private key.
      ...(role === "read-only" ? { writeKey: undefined } : {}),
      offlineRelay: stored.offlineRelay === true,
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

/** Not to the Trash: the record holds the folder's key, which stays good for
 *  everybody else who has the folder. The record goes first and by itself: a
 *  file that is deleted with the folder round it can still be found by its id. */
export async function deleteShare(id: string): Promise<void> {
  for (const path of [shareJsonPath(id), shareDir(id)])
    await remove(path).catch((error: unknown) => {
      if (!/\bENOENT\b/.test(String(error))) throw error;
    });
}

export function shareRoleOf(rec: Pick<ShareRecord, "role">): ShareRole {
  return rec.role === "read-only" ? "read-only" : "read-write";
}

export function inviteUrlFor(rec: ShareRecord, opts: { role?: ShareRole } = {}): string {
  const localRole = shareRoleOf(rec);
  const requestedRole = opts.role ?? localRole;
  if (localRole === "read-only" && requestedRole === "read-write") {
    throw new Error("A read-only share cannot mint a read-write invite.");
  }
  if (requestedRole === "read-only") {
    return buildSyncJoinUrl(rec.secret, rec.creatorPubkey, {
      role: "read-only",
      name: rec.name,
      ...(rec.writePubkey ? { writePubkey: rec.writePubkey } : {}),
    });
  }
  return buildSyncJoinUrl(rec.secret, rec.creatorPubkey, {
    role: "read-write",
    name: rec.name,
    ...(rec.writeKey ? { writeKey: rec.writeKey } : {}),
  });
}

export function readOnlyInviteUrlFor(rec: ShareRecord): string {
  return inviteUrlFor(rec, { role: "read-only" });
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
