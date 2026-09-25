// Public API for folder-sync. Settings / URL scheme / tray call into here.

import { loadOrCreate } from "../../sdk/system/identity.ts";
import { ensureOnline } from "../network/index.ts";
import { DEFAULT_SYNC_ROOT, newShareId } from "./protocol.ts";
import { mintInvite, parseJoinParams, roomIdForSecret } from "./invite.ts";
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
import { syncTray } from "./tray.ts";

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
  const localRoot = opts.localRoot || `${DEFAULT_SYNC_ROOT}/${name}`;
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
  syncTray.refresh();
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
  const localRoot = opts.localRoot || `${DEFAULT_SYNC_ROOT}/${name}`;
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
  syncTray.refresh();
  return rec;
}

export async function joinFromUrl(url: URL): Promise<ShareRecord | null> {
  const params = parseJoinParams(url);
  if (!params) return null;
  return joinShare({ secret: params.secret, hostPubkey: params.hostPubkey });
}

export async function leaveShare(shareId: string): Promise<void> {
  await engine.stopSession(shareId);
  await deleteShare(shareId);
  syncTray.refresh();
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
  syncTray.refresh();
}

export { engine, status };
