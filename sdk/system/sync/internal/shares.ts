// Folder-sync's share operations over full records (secrets included); the
// public face, without secrets, is ../../sync.ts.

import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { YoreError } from "../../../std/errors.ts";
import { appDataFolder } from "../../files.ts";
import { folderPolicyForPath } from "../../files/policy.ts";
import {
  generateKeypair,
  loadOrCreate,
  publicKeyForPrivateKey,
} from "../../identity/internal/keys.ts";
import { ensureOnline } from "../../yorenet.ts";
import { newShareId, type ShareRole } from "./protocol.ts";
import { defaultSyncRoot } from "./folders.ts";
import { holdsProgramData } from "../../sharing/internal/reserved.ts";
import { mintInvite, parseSyncJoinParams, roomIdForSecret } from "../invite.ts";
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
import {
  announceDeviceRoster,
  getAccountDevices,
  requestShareFromAccountDevice,
} from "./device-roster.ts";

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
  offlineRelay?: boolean;
}): Promise<ShareRecord> {
  const id = await loadOrCreate();
  const name = (opts.name || "Sync").trim() || "Sync";
  const localRoot = opts.localRoot || `${defaultSyncRoot()}/${name}`;
  if (!folderPolicyForPath(localRoot).sync) {
    throw new YoreError(`Folder policy disables sync for ${localRoot}`, "EACCES");
  }
  if (holdsProgramData(localRoot, { appDataFolder })) {
    throw new YoreError(`${localRoot} holds every program's data and can't be synced.`, "EACCES");
  }
  await ensureLocalRoot(localRoot, name);
  const writePair = generateKeypair();
  const writeKey = bytesToHex(writePair.nostrPrivKey);
  const writePubkey = writePair.nostrPubkey;
  const invite = await mintInvite(id.signingPubkey, { role: "read-write", writeKey });
  const rec: ShareRecord = {
    id: newShareId(),
    name,
    secret: invite.secret,
    roomId: invite.roomId,
    creatorPubkey: id.signingPubkey,
    localRoot,
    createdAt: Date.now(),
    role: "read-write",
    writeKey,
    writePubkey,
    offlineRelay: opts.offlineRelay === true,
    vectorClock: { [id.signingPubkey]: 0 },
    localSeq: 0,
    synced: {},
    peerClocks: {},
    lastSyncAt: null,
  };
  await saveShare(rec);
  await ensureOnline().catch(() => {});
  await engine.reloadShare(rec.id);
  refreshEnabled().catch((error: unknown) => {
    console.error("[sync] status refresh failed", error);
  });
  void announceDeviceRoster().catch(() => {});
  return rec;
}

export async function joinShare(opts: {
  secret: string;
  hostPubkey: string;
  role?: ShareRole;
  writeKey?: string;
  writePubkey?: string;
  name?: string;
  localRoot?: string;
  offlineRelay?: boolean;
}): Promise<ShareRecord> {
  const id = await loadOrCreate();
  const roomId = await roomIdForSecret(opts.secret);
  // Idempotent: same room → return existing.
  for (const s of await listShares()) {
    if (s.roomId === roomId) return s;
  }
  const role: ShareRole = opts.role === "read-only" ? "read-only" : "read-write";
  const writeKey = role === "read-write" ? opts.writeKey : undefined;
  let writePubkey = opts.writePubkey;
  if (!writePubkey && writeKey) {
    try {
      writePubkey = publicKeyForPrivateKey(hexToBytes(writeKey));
    } catch {
      /* ignore invalid writeKey */
    }
  }
  const name = (opts.name || "Shared Sync").trim() || "Shared Sync";
  const localRoot = opts.localRoot || `${defaultSyncRoot()}/${name}`;
  if (!folderPolicyForPath(localRoot).sync) {
    throw new YoreError(`Folder policy disables sync for ${localRoot}`, "EACCES");
  }
  await ensureLocalRoot(localRoot, name);
  const rec: ShareRecord = {
    id: newShareId(),
    name,
    secret: opts.secret,
    roomId,
    creatorPubkey: opts.hostPubkey,
    localRoot,
    createdAt: Date.now(),
    role,
    ...(writeKey ? { writeKey } : {}),
    ...(writePubkey ? { writePubkey } : {}),
    offlineRelay: opts.offlineRelay === true,
    vectorClock: { [id.signingPubkey]: 0 },
    localSeq: 0,
    synced: {},
    peerClocks: {},
    lastSyncAt: null,
  };
  await saveShare(rec);
  await ensureOnline().catch(() => {});
  await engine.reloadShare(rec.id);
  refreshEnabled().catch((error: unknown) => {
    console.error("[sync] status refresh failed", error);
  });
  void announceDeviceRoster().catch(() => {});
  return rec;
}

export async function leaveShare(shareId: string): Promise<void> {
  await engine.stopSession(shareId);
  await deleteShare(shareId);
  await engine.refreshPublishedShares();
  const left = await listShares();
  status.setEnabled(left.length > 0);
  if (!left.length) {
    status.setShares([]);
    status.setTransfers([]);
  }
  void announceDeviceRoster().catch(() => {});
}

export async function setSharePaused(shareId: string, paused: boolean): Promise<void> {
  const rec = await loadShare(shareId);
  if (!rec) return;
  rec.paused = paused;
  await saveShare(rec);
  await engine.reloadShare(shareId);
  refreshEnabled().catch((error: unknown) => {
    console.error("[sync] status refresh failed", error);
  });
}

export async function setShareOfflineRelay(shareId: string, enabled: boolean): Promise<void> {
  const rec = await loadShare(shareId);
  if (!rec) return;
  rec.offlineRelay = enabled;
  await saveShare(rec);
  await engine.reloadShare(shareId);
  refreshEnabled().catch((error: unknown) => {
    console.error("[sync] status refresh failed", error);
  });
}

export function listAccountDevices() {
  return getAccountDevices();
}

export async function joinShareFromDevice(
  deviceId: string,
  roomId: string,
  opts: { localRoot?: string } = {},
): Promise<ShareRecord> {
  const offered = await requestShareFromAccountDevice(deviceId, roomId);
  const parsed = parseSyncJoinParams(new URL(offered.inviteUrl));
  if (!parsed) {
    throw new Error("Received an invalid share invite from device.");
  }
  return joinShare({
    secret: parsed.secret,
    hostPubkey: parsed.hostPubkey,
    role: parsed.role,
    writeKey: parsed.writeKey,
    writePubkey: parsed.writePubkey,
    name: offered.name,
    ...(opts.localRoot ? { localRoot: opts.localRoot } : {}),
  });
}

export { engine, status };
