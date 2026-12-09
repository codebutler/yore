// Folder-sync's share operations over full records (secrets included); the
// public face, without secrets, is ../../sync.ts.

import { loadOrCreate } from "../../identity/internal/keys.ts";
import { ensureOnline } from "../../yorenet.ts";
import { newShareId } from "./protocol.ts";
import { defaultSyncRoot } from "./folders.ts";
import { mintInvite, roomIdForSecret } from "../invite.ts";
import {
  listShares,
  loadShare,
  saveShare,
  deleteShare,
  ensureLocalRoot,
  type ShareRecord,
} from "./store.ts";
import * as engine from "./engine.ts";
import * as status from "./status.ts";

async function refreshEnabled(): Promise<void> {
  const shares = await listShares();
  status.setEnabled(shares.length > 0);
}

export {
  listShares,
  loadShare,
  inviteUrlFor,
  getSyncStatus,
  subscribeSyncStatus,
  getSnapshot,
  statusProp,
} from "./reexports.ts";

export type { ShareRecord };

export async function createShare(opts: {
  name: string;
  localRoot?: string;
}): Promise<ShareRecord> {
  const id = await loadOrCreate();
  const name = (opts.name || "Sync").trim() || "Sync";
  const localRoot = opts.localRoot || `${defaultSyncRoot()}/${name}`;
  await ensureLocalRoot(localRoot, name);
  const invite = await mintInvite(id.signingPubkey);
  const rec: ShareRecord = {
    id: newShareId(),
    name,
    secret: invite.secret,
    roomId: invite.roomId,
    creatorPubkey: id.signingPubkey,
    localRoot,
    createdAt: Date.now(),
    vectorClock: { [id.signingPubkey]: 0 },
    localSeq: 0,
    synced: {},
    lastSyncAt: null,
  };
  await saveShare(rec);
  await ensureOnline().catch(() => {});
  await engine.reloadShare(rec.id);
  refreshEnabled().catch((error: unknown) => {
    console.error("[sync] status refresh failed", error);
  });
  return rec;
}

export async function joinShare(opts: {
  secret: string;
  hostPubkey: string;
  name?: string;
  localRoot?: string;
}): Promise<ShareRecord> {
  const id = await loadOrCreate();
  const roomId = await roomIdForSecret(opts.secret);
  // Idempotent: same room → return existing.
  for (const s of await listShares()) {
    if (s.roomId === roomId) return s;
  }
  const name = (opts.name || "Shared Sync").trim() || "Shared Sync";
  const localRoot = opts.localRoot || `${defaultSyncRoot()}/${name}`;
  await ensureLocalRoot(localRoot, name);
  const rec: ShareRecord = {
    id: newShareId(),
    name,
    secret: opts.secret,
    roomId,
    creatorPubkey: opts.hostPubkey,
    localRoot,
    createdAt: Date.now(),
    vectorClock: { [id.signingPubkey]: 0 },
    localSeq: 0,
    synced: {},
    lastSyncAt: null,
  };
  await saveShare(rec);
  await ensureOnline().catch(() => {});
  await engine.reloadShare(rec.id);
  refreshEnabled().catch((error: unknown) => {
    console.error("[sync] status refresh failed", error);
  });
  return rec;
}

export async function leaveShare(shareId: string): Promise<void> {
  await engine.stopSession(shareId);
  await deleteShare(shareId);
  refreshEnabled().catch((error: unknown) => {
    console.error("[sync] status refresh failed", error);
  });
  const left = await listShares();
  status.setEnabled(left.length > 0);
  if (!left.length) {
    status.setShares([]);
    status.setTransfers([]);
  }
}

export async function setSharePaused(shareId: string, paused: boolean): Promise<void> {
  const rec = await loadShare(shareId);
  if (!rec) return;
  rec.paused = paused;
  await saveShare(rec);
  if (paused) await engine.stopSession(shareId);
  else await engine.reloadShare(shareId);
  refreshEnabled().catch((error: unknown) => {
    console.error("[sync] status refresh failed", error);
  });
}

export { engine, status };
