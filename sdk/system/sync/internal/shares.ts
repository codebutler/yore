// Folder-sync's share operations over full records (secrets included); the
// public face, without secrets, is ../../sync.ts.

import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { checkMayGive } from "../../files/internal/files-binding.ts";
import {
  generateKeypair,
  loadOrCreate,
  publicKeyForPrivateKey,
} from "../../identity/internal/keys.ts";
import { exists } from "../../files.ts";
import { ensureOnline, getState } from "../../yorenet.ts";
import { newShareId, type ShareRole } from "./protocol.ts";
import { syncRoot } from "./folders.ts";
import { list, remove } from "./own-files.ts";
import { basename, dirname } from "./paths.ts";
import { inTurn, newShareRoot, requireOwnRoot } from "./placing.ts";
import { DEFAULT_SHARE_NAME, mintInvite, parseSyncJoinParams, roomIdForSecret } from "../invite.ts";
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

/** Whether this computer is on YoreNet now, where its shares meet the others'. */
export const isOnline = (): boolean => getState() === "online";

/** `folder` and those round it that are not there yet, the innermost first. */
async function missingFolders(folder: string): Promise<string[]> {
  const missing: string[] = [];
  for (let at = folder; at !== "/" && !(await exists(at)); at = dirname(at)) missing.push(at);
  return missing;
}

/** Takes away what there is of a share that could not be recorded: its record,
 *  and the folders made for it, unless something was put in them. */
async function undo(id: string, made: readonly string[]): Promise<void> {
  try {
    await deleteShare(id);
    for (const folder of made) {
      if (!(await exists(folder))) continue;
      // (Hidden items are somebody's files too: a list leaves them out.)
      if ((await list(folder, { hidden: true })).length) return;
      await remove(folder);
    }
  } catch (error) {
    console.warn("[sync] a share that failed left something behind", error);
  }
}

/** Makes the folder of a new share (`given`, or one of its own for `name`) and
 *  records what `describe` says of it: both, or neither. */
async function record(
  name: string,
  given: string | undefined,
  describe: (localRoot: string) => ShareRecord,
): Promise<ShareRecord> {
  const shares = await listShares();
  const localRoot = syncRoot(given || (await newShareRoot(name, shares)));
  if (given) requireOwnRoot(localRoot, shares);
  // Whoever asked has said it may: that is not taken on trust.
  await checkMayGive(localRoot);
  const share = describe(localRoot);
  const made = await missingFolders(localRoot);
  try {
    await ensureLocalRoot(localRoot, name);
    await saveShare(share);
  } catch (error) {
    await undo(share.id, made);
    throw error;
  }
  return share;
}

/** Starts a share that was just recorded. It is one from then on: what keeps
 *  it from starting now is no failure to add it. */
async function begin({ id }: ShareRecord): Promise<void> {
  try {
    await engine.refreshPublishedShares();
    if (isOnline()) await engine.reloadShare(id);
    // Every share is started once this computer is on YoreNet, whoever sees to
    // that and whenever it is (bootstrap.ts).
    else void ensureOnline().catch(() => {});
  } catch (error) {
    console.warn("[sync] a new share does not start yet", id, error);
  }
  void announceDeviceRoster().catch(() => {});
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
  const rec = await inTurn(() =>
    record(name, opts.localRoot, (localRoot) => ({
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
    })),
  );
  await begin(rec);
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
    const made = await record(name || DEFAULT_SHARE_NAME, opts.localRoot, (localRoot) => ({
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
    }));
    return { rec: made, joined: true };
  });
  if (joined) await begin(rec);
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
export async function moveShare(shareId: string, folder: string): Promise<void> {
  await inTurn(async () => {
    const localRoot = syncRoot(folder);
    const all = await listShares();
    if (!all.some((share) => share.id === shareId)) return;
    requireOwnRoot(
      localRoot,
      all.filter((share) => share.id !== shareId),
    );
    await checkMayGive(localRoot);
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
