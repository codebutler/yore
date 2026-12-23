// Folder-sync's share operations over full records (secrets included); the
// public face, without secrets, is ../../sync.ts.

import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { YoreError } from "../../../std/errors.ts";
import { folderPolicyForPath } from "../../files/policy.ts";
import {
  generateKeypair,
  loadOrCreate,
  publicKeyForPrivateKey,
} from "../../identity/internal/keys.ts";
import { ensureOnline } from "../../yorenet.ts";
import { newShareId, type ShareRole } from "./protocol.ts";
import { basename } from "./paths.ts";
import { JOINED_SHARE_NAME, newShareRoot, requireOwnRoot } from "../roots.ts";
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

/** The share being made: the next one is made once it is stored, so that both
 *  never get one folder. */
let making: Promise<unknown> = Promise.resolve();
function inTurn<T>(make: () => Promise<T>): Promise<T> {
  const made = making.then(make);
  making = made.catch(() => {});
  return made;
}

/** The folder of a new share, made: `given`, or one of its own for `name`. */
async function claimRoot(name: string, given: string | undefined): Promise<string> {
  const roots = (await listShares()).map((share) => share.localRoot);
  if (given) requireOwnRoot(given, roots);
  const localRoot = given || (await newShareRoot(name, roots));
  if (!folderPolicyForPath(localRoot).sync) {
    throw new YoreError(`Folder policy disables sync for ${localRoot}`, "EACCES");
  }
  await ensureLocalRoot(localRoot, name);
  return localRoot;
}

export async function createShare(opts: {
  name: string;
  localRoot?: string;
  offlineRelay?: boolean;
}): Promise<ShareRecord> {
  const id = await loadOrCreate();
  const name = (opts.name || "Sync").trim() || "Sync";
  const writePair = generateKeypair();
  const writeKey = bytesToHex(writePair.nostrPrivKey);
  const writePubkey = writePair.nostrPubkey;
  const invite = await mintInvite(id.signingPubkey, { role: "read-write", writeKey });
  const rec = await inTurn(async () => {
    const made: ShareRecord = {
      id: newShareId(),
      name,
      secret: invite.secret,
      roomId: invite.roomId,
      creatorPubkey: id.signingPubkey,
      localRoot: await claimRoot(name, opts.localRoot),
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
    await saveShare(made);
    return made;
  });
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
  const name = opts.name?.trim();
  const { rec, joined } = await inTurn(async () => {
    // Idempotent: same room → return existing.
    for (const s of await listShares()) {
      if (s.roomId === roomId) return { rec: s, joined: false };
    }
    const localRoot = await claimRoot(name || JOINED_SHARE_NAME, opts.localRoot);
    const made: ShareRecord = {
      id: newShareId(),
      // Two that say no name are told apart by their folders'.
      name: name || basename(localRoot),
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
    await saveShare(made);
    return { rec: made, joined: true };
  });
  if (!joined) return rec;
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

/** Goes on with a share in `localRoot`, where its folder was moved. */
export async function moveShare(shareId: string, localRoot: string): Promise<void> {
  await inTurn(async () => {
    const all = await listShares();
    if (!all.some((share) => share.id === shareId)) return;
    requireOwnRoot(
      localRoot,
      all.flatMap((share) => (share.id === shareId ? [] : [share.localRoot])),
    );
    if (!folderPolicyForPath(localRoot).sync)
      throw new YoreError(`Folder policy disables sync for ${localRoot}`, "EACCES");
    // What it noted last is stored as it ends.
    await engine.stopSession(shareId);
    const rec = await loadShare(shareId);
    if (rec) await saveShare({ ...rec, localRoot });
  });
  await engine.reloadShare(shareId);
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
