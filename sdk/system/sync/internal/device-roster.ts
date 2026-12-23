// Same-account device roster: discovers other desktops signed into the same
// Yore/Nostr account over a private Trystero room derived from the account's
// private key, and supports 1-click folder pairing without pasteable links.
// An invite is a folder's key, so one goes only to a device that has proven the
// account's key on its connection (yorenet/internal/peer-proof.ts).

import { bytesToHex } from "../../../std/hex.ts";
import { promiseFrom } from "../../../std/promise.ts";
import { loadOrCreate } from "../../identity/internal/keys.ts";
import { getIdentity as getNetFsIdentity } from "../../neighbors/identity.ts";
import { installPresenceProtocol } from "../../presence/internal/protocol.ts";
import { getTrystero } from "../../yorenet/internal/fabric.ts";
import {
  installPeerProof,
  UNPROVEN,
  type PeerProof,
} from "../../yorenet/internal/peer-proof.ts";
import {
  ACT_DEV_HELLO,
  ACT_PAIR_PUT,
  ACT_PAIR_REQ,
  APP_ID,
  HEARTBEAT_MS,
  PROTOCOL_VERSION,
  REQ_TIMEOUT_MS,
  newReqId,
  roomNameForAccount,
  type DeviceHelloPayload,
  type DeviceShareSummary,
  type PairPutPayload,
  type PairReqPayload,
} from "./protocol.ts";
import { signPayload, verifyPayload } from "./sign.ts";
import {
  getOrCreateDeviceId,
  inviteUrlFor,
  listShares,
  shareRoleOf,
  type ShareRecord,
} from "./store.ts";
import * as status from "./status.ts";
import type { AccountDeviceView } from "./status.ts";
import { wirePayload } from "./wire-payload.ts";

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Deterministically derive the private account-roster room credentials from
 * the account's Nostr private key. Only devices holding the same private key
 * can compute the room password or produce valid account signatures.
 */
export async function deriveAccountRoom(signingPrivateKey: Uint8Array): Promise<{
  secret: string;
  roomId: string;
  roomName: string;
}> {
  const keyHex = bytesToHex(signingPrivateKey);
  const secretHash = await crypto.subtle.digest(
    "SHA-256",
    enc.encode(`yore-sync-account-secret|${keyHex}`),
  );
  const secret = b64url(new Uint8Array(secretHash));
  const roomHash = await crypto.subtle.digest(
    "SHA-256",
    enc.encode(`yore-sync-account-room|${secret}`),
  );
  const roomId = b64url(new Uint8Array(roomHash));
  return { secret, roomId, roomName: roomNameForAccount(roomId) };
}

interface RemoteDeviceEntry {
  peerId: string;
  deviceId: string;
  hostname: string;
  lastSeen: number;
  shares: DeviceShareSummary[];
}

interface PendingPair {
  roomId: string;
  resolve: (result: { name: string; inviteUrl: string }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface DeviceRosterHandle {
  deviceId: string;
  roomName: string;
  announce: () => Promise<void>;
  refreshJoined: () => Promise<void>;
  listDevices: () => AccountDeviceView[];
  requestShare: (deviceId: string, roomId: string) => Promise<{ name: string; inviteUrl: string }>;
  stop: () => Promise<void>;
}

export interface RosterRoomTransport {
  makeAction(
    name: string,
  ): readonly [
    (payload: unknown, target?: string) => Promise<void> | void,
    (recv: (payload: unknown, peerId: string) => unknown) => void,
  ];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  getPeers(): Record<string, unknown>;
  leave(): Promise<void> | void;
}

export interface DeviceRosterOptions {
  getShares?: () => Promise<ShareRecord[]>;
  getHostname?: () => Promise<string>;
  identity?: { signingPubkey: string; signingPrivateKey: Uint8Array };
  deviceId?: string;
  joinRoom?: (cfg: { appId: string; password: string }, roomName: string) => RosterRoomTransport;
  timeoutMs?: number;
  /** Decides who is proven, in a test without connections. */
  proof?: PeerProof;
}

async function defaultHostname(): Promise<string> {
  try {
    const netId = await getNetFsIdentity();
    if (netId.hostname) return netId.hostname;
  } catch {
    /* fallback */
  }
  const id = await loadOrCreate().catch(() => null);
  return id?.screenName || "pc";
}

export async function createDeviceRoster(
  options: DeviceRosterOptions = {},
): Promise<DeviceRosterHandle> {
  const id = options.identity ?? (await loadOrCreate());
  const localDeviceId = options.deviceId ?? (await getOrCreateDeviceId());
  const getShares = options.getShares ?? listShares;
  const getHostname = options.getHostname ?? defaultHostname;
  const timeoutMs = options.timeoutMs ?? REQ_TIMEOUT_MS;

  const derived = await deriveAccountRoom(id.signingPrivateKey);
  const room = options.joinRoom
    ? options.joinRoom({ appId: APP_ID, password: derived.secret }, derived.roomName)
    : getTrystero().joinRoom({ appId: APP_ID, password: derived.secret }, derived.roomName);

  const proof =
    options.proof ??
    installPeerProof(room, {
      app: APP_ID,
      room: derived.roomName,
      key: () => Promise.resolve(id.signingPubkey),
    });
  const isMine = (peerId: string) => proof.keyOf(peerId) === id.signingPubkey;

  const devicesByPeerId = new Map<string, RemoteDeviceEntry>();
  const pendingPairs = new Map<string, PendingPair>();
  let localRoomIds = new Set<string>();

  async function refreshLocalRoomIds(): Promise<ShareRecord[]> {
    const shares = await getShares();
    localRoomIds = new Set(shares.map((s) => s.roomId));
    return shares;
  }

  function snapshotDevices(): AccountDeviceView[] {
    const byDevice = new Map<string, AccountDeviceView>();
    for (const dev of devicesByPeerId.values()) {
      const mine = isMine(dev.peerId);
      const standing = proof.standing(dev.peerId);
      // Not proven yet, or another connection of the same device is.
      if (!mine && (standing === "waiting" || byDevice.get(dev.deviceId))) continue;
      const seen = {
        deviceId: dev.deviceId,
        hostname: dev.hostname,
        online: true,
        lastSeen: dev.lastSeen,
      };
      if (!mine) {
        const { label } = UNPROVEN[standing === "old" ? "old" : "failed"];
        byDevice.set(dev.deviceId, { ...seen, shares: [], unproven: label });
        continue;
      }
      byDevice.set(dev.deviceId, {
        ...seen,
        shares: dev.shares.map((s) => ({
          roomId: s.roomId,
          name: s.name,
          role: s.role,
          joined: localRoomIds.has(s.roomId),
        })),
      });
    }
    return [...byDevice.values()].sort((a, b) => a.hostname.localeCompare(b.hostname));
  }

  function publishDevices(): void {
    status.setAccountDevices(snapshotDevices());
  }

  proof.onChange((peerId) => {
    if (devicesByPeerId.has(peerId)) publishDevices();
  });

  const [sendPairReq, recvPairReq] = room.makeAction(ACT_PAIR_REQ);
  const [sendPairPut, recvPairPut] = room.makeAction(ACT_PAIR_PUT);

  async function buildHello(): Promise<DeviceHelloPayload> {
    const [shares, hostname] = await Promise.all([refreshLocalRoomIds(), getHostname()]);
    const summaries: DeviceShareSummary[] = shares.map((s) => ({
      roomId: s.roomId,
      name: s.name,
      role: shareRoleOf(s),
    }));
    const base = {
      v: PROTOCOL_VERSION,
      pubkey: id.signingPubkey,
      deviceId: localDeviceId,
      hostname,
      shares: summaries,
      ts: Date.now(),
    };
    const sig = await signPayload(base, id.signingPrivateKey);
    return { ...base, sig };
  }

  const presence = installPresenceProtocol(room, {
    action: ACT_DEV_HELLO,
    heartbeatMs: HEARTBEAT_MS,
    build: () => buildHello(),
    recv: async (raw, peerId) => {
      const payload = wirePayload("devHello", raw);
      if (!payload || payload.v !== PROTOCOL_VERSION) return;
      if (payload.pubkey !== id.signingPubkey) return;
      if (payload.deviceId === localDeviceId) return;
      if (!(await verifyPayload(payload as DeviceHelloPayload & Record<string, unknown>))) return;
      await refreshLocalRoomIds();
      if (!(peerId in room.getPeers())) return;
      proof.ask(peerId, payload.pubkey);
      devicesByPeerId.set(peerId, {
        peerId,
        deviceId: payload.deviceId,
        hostname: payload.hostname || "My device",
        lastSeen: Date.now(),
        shares: payload.shares,
      });
      publishDevices();
    },
  });

  recvPairReq(async (raw, peerId) => {
    const req = wirePayload("pairReq", raw);
    if (!req || req.v !== PROTOCOL_VERSION) return;
    if (req.pubkey !== id.signingPubkey) return;
    if (req.deviceId === localDeviceId || req.targetDeviceId !== localDeviceId) return;
    if (!(await verifyPayload(req as PairReqPayload & Record<string, unknown>))) return;

    const shares = await getShares();
    const match = shares.find((s) => s.roomId === req.roomId);
    if (!match) return;
    if ((await proof.whenProven(peerId)) !== id.signingPubkey) return;
    const inviteUrl = inviteUrlFor(match);
    const base = {
      v: PROTOCOL_VERSION,
      reqId: req.reqId,
      pubkey: id.signingPubkey,
      deviceId: localDeviceId,
      roomId: match.roomId,
      name: match.name,
      inviteUrl,
      ts: Date.now(),
    };
    const sig = await signPayload(base, id.signingPrivateKey);
    if (isMine(peerId)) await sendPairPut({ ...base, sig }, peerId);
  });

  recvPairPut(async (raw, peerId) => {
    const put = wirePayload("pairPut", raw);
    if (!put || put.v !== PROTOCOL_VERSION) return;
    if (put.pubkey !== id.signingPubkey) return;
    if (put.deviceId === localDeviceId) return;
    if (!(await verifyPayload(put as PairPutPayload & Record<string, unknown>))) return;

    if (!isMine(peerId)) return;
    const pending = pendingPairs.get(put.reqId);
    if (!pending || pending.roomId !== put.roomId) return;
    pendingPairs.delete(put.reqId);
    clearTimeout(pending.timer);
    pending.resolve({ name: put.name, inviteUrl: put.inviteUrl });
  });

  room.onPeerLeave((peerId) => {
    if (devicesByPeerId.delete(peerId)) {
      publishDevices();
    }
  });

  await refreshLocalRoomIds();
  publishDevices();

  let stopping: Promise<void> | undefined;
  return {
    deviceId: localDeviceId,
    roomName: derived.roomName,
    announce: async () => {
      await refreshLocalRoomIds();
      publishDevices();
      await presence.announce();
    },
    refreshJoined: async () => {
      await refreshLocalRoomIds();
      publishDevices();
    },
    listDevices: () => snapshotDevices(),
    async requestShare(deviceId, roomId) {
      let targetPeerId: string | null = null;
      for (const dev of devicesByPeerId.values()) {
        if (dev.deviceId === deviceId && isMine(dev.peerId)) {
          targetPeerId = dev.peerId;
          break;
        }
      }
      if (!targetPeerId) {
        throw new Error(`Device "${deviceId}" is not online.`);
      }
      const reqId = newReqId();
      const base = {
        v: PROTOCOL_VERSION,
        reqId,
        pubkey: id.signingPubkey,
        deviceId: localDeviceId,
        targetDeviceId: deviceId,
        roomId,
        ts: Date.now(),
      };
      const sig = await signPayload(base, id.signingPrivateKey);

      const response = new Promise<{ name: string; inviteUrl: string }>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingPairs.delete(reqId);
          reject(new Error("Timed out waiting for share invite from device."));
        }, timeoutMs);
        pendingPairs.set(reqId, { roomId, resolve, reject, timer });
      });

      try {
        await sendPairReq({ ...base, sig }, targetPeerId);
      } catch (err) {
        const pending = pendingPairs.get(reqId);
        if (pending) {
          pendingPairs.delete(reqId);
          clearTimeout(pending.timer);
        }
        throw err;
      }
      return response;
    },
    stop: () => {
      if (stopping) return stopping;
      presence.stop();
      for (const [reqId, pending] of pendingPairs) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Device roster stopped."));
        pendingPairs.delete(reqId);
      }
      devicesByPeerId.clear();
      status.setAccountDevices([]);
      proof.stop();
      stopping = promiseFrom(() => room.leave());
      return stopping;
    },
  };
}

let activeRoster: DeviceRosterHandle | null = null;
let rosterStarting: Promise<DeviceRosterHandle> | null = null;

export async function startDeviceRoster(): Promise<DeviceRosterHandle> {
  if (activeRoster) return activeRoster;
  if (rosterStarting) return rosterStarting;
  rosterStarting = createDeviceRoster()
    .then((handle) => {
      activeRoster = handle;
      return handle;
    })
    .finally(() => {
      rosterStarting = null;
    });
  return rosterStarting;
}

export async function stopDeviceRoster(): Promise<void> {
  try {
    if (rosterStarting) await rosterStarting;
  } catch {
    /* ignore failed start */
  }
  const current = activeRoster;
  activeRoster = null;
  if (current) await current.stop();
  else status.setAccountDevices([]);
}

export async function announceDeviceRoster(): Promise<void> {
  if (activeRoster) {
    await activeRoster.announce();
  }
}

export function getAccountDevices(): AccountDeviceView[] {
  return activeRoster ? activeRoster.listDevices() : status.getSnapshot().devices;
}

export async function requestShareFromAccountDevice(
  deviceId: string,
  roomId: string,
): Promise<{ name: string; inviteUrl: string }> {
  const roster = activeRoster ?? (await startDeviceRoster());
  return roster.requestShare(deviceId, roomId);
}
