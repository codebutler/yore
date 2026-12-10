// Per-share Trystero rooms for folder-sync.

import { wirePayload } from "./wire-payload.ts";
import { promiseFrom } from "../../../std/promise.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import { installPresenceProtocol } from "../../presence/internal/protocol.ts";
import {
  APP_ID,
  ACT_HELLO,
  ACT_MAN_GET,
  ACT_MAN_PUT,
  ACT_NEED,
  ACT_CHUNK,
  ACT_CHG,
  ACT_ACK,
  HEARTBEAT_MS,
  PROTOCOL_VERSION,
  roomNameForShare,
  type HelloPayload,
  type ManGetPayload,
  type ManPutPayload,
  type NeedPayload,
  type ChunkMeta,
  type ChgPayload,
  type AckPayload,
  type ShareRole,
  type VectorClock,
} from "./protocol.ts";
import { signPayload, verifyPayload, signWriteCapability, verifyWriteCapability } from "./sign.ts";
import { getOrCreateDeviceId, shareRoleOf, type ShareRecord } from "./store.ts";
import { loadOrCreate } from "../../identity/internal/keys.ts";

export interface PeerInfo {
  peerId: string;
  pubkey: string;
  hostname: string;
  vectorClock: VectorClock;
  lastSeen: number;
  role: ShareRole;
  deviceId?: string;
  sameAccount?: boolean;
}

export interface ShareRoomActions {
  sendHello: (payload: HelloPayload, peerId?: string) => Promise<void>;
  sendManGet: (payload: ManGetPayload, peerId: string) => Promise<void>;
  sendManPut: (payload: ManPutPayload, peerId: string) => Promise<void>;
  sendNeed: (payload: NeedPayload, peerId: string) => Promise<void>;
  sendChunk: (bytes: Uint8Array, meta: ChunkMeta, peerId: string) => Promise<void>;
  sendChg: (payload: ChgPayload, peerId?: string) => Promise<void>;
  sendAck: (payload: AckPayload, peerId?: string) => Promise<void>;
}

export interface ShareRoomHooks {
  onPeer: (peer: PeerInfo) => unknown;
  onPeerLeave: (peerId: string) => void;
  onManGet: (payload: ManGetPayload, peerId: string) => unknown;
  onManPut: (payload: ManPutPayload, peerId: string) => unknown;
  onNeed: (payload: NeedPayload, peerId: string) => unknown;
  onChunk: (bytes: Uint8Array | null, meta: ChunkMeta, peerId: string) => unknown;
  onChg: (payload: ChgPayload, peerId: string) => unknown;
  onAck: (payload: AckPayload, peerId: string) => unknown;
  getVectorClock: () => VectorClock;
  getHostname: () => string;
}

export interface ShareRoom {
  shareId: string;
  roomId: string;
  deviceId: string;
  actions: ShareRoomActions;
  peers: Map<string, PeerInfo>;
  leave: () => Promise<void>;
  announce: () => Promise<void>;
}

async function resolvePeerRole(share: ShareRecord, payload: HelloPayload): Promise<ShareRole> {
  if (payload.role === "read-only") return "read-only";
  if (share.writePubkey) {
    if (payload.pubkey === share.creatorPubkey) return "read-write";
    if (
      typeof verifyWriteCapability === "function" &&
      (await verifyWriteCapability(
        payload as HelloPayload & Record<string, unknown>,
        share.writePubkey,
      ))
    ) {
      return "read-write";
    }
    return "read-only";
  }
  return payload.role ?? "read-write";
}

export async function joinShareRoom(share: ShareRecord, hooks: ShareRoomHooks): Promise<ShareRoom> {
  const id = await loadOrCreate();
  const localDeviceId = await getOrCreateDeviceId();
  const trystero = getTrystero();
  const roomName = roomNameForShare(share.roomId);
  const wireShareId = share.roomId;
  const localRole = shareRoleOf(share);
  let wireDebug = false;
  try {
    const storage = (globalThis as { localStorage?: { getItem(key: string): string | null } })
      .localStorage;
    wireDebug = storage?.getItem("yore.sync.wireDebug") === "1";
  } catch {
    // Storage may be unavailable in tests or private browsing.
  }
  const debug = wireDebug
    ? (...args: unknown[]) => {
        console.debug("[sync-wire]", ...args);
      }
    : () => {};
  const accepts = (kind: string, incoming: string | undefined): boolean => {
    const accepted = incoming === wireShareId;
    debug(kind, accepted ? "accepted" : "dropped", {
      localShareId: share.id,
      incoming,
      roomId: wireShareId,
    });
    return accepted;
  };
  const room = trystero.joinRoom({ appId: APP_ID, password: share.secret }, roomName);

  const peers = new Map<string, PeerInfo>();

  const [sendManGet, recvManGet] = room.makeAction(ACT_MAN_GET);
  const [sendManPut, recvManPut] = room.makeAction(ACT_MAN_PUT);
  const [sendNeed, recvNeed] = room.makeAction(ACT_NEED);
  const [sendChunkRaw, recvChunk] = room.makeAction(ACT_CHUNK);
  const [sendChg, recvChg] = room.makeAction(ACT_CHG);
  const [sendAck, recvAck] = room.makeAction(ACT_ACK);

  async function buildHello(): Promise<HelloPayload> {
    const base: Record<string, unknown> = {
      v: PROTOCOL_VERSION,
      pubkey: id.signingPubkey,
      shareId: wireShareId,
      hostname: hooks.getHostname(),
      vectorClock: hooks.getVectorClock(),
      ts: Date.now(),
      deviceId: localDeviceId,
      role: localRole,
    };
    if (localRole === "read-write" && share.writeKey && typeof signWriteCapability === "function") {
      base.writeSig = await signWriteCapability(base, share.writeKey);
    }
    const sig = await signPayload(base, id.signingPrivateKey);
    debug("hello sent", { localShareId: share.id, roomId: wireShareId, role: localRole });
    return { ...(base as Omit<HelloPayload, "sig">), sig };
  }

  const presence = installPresenceProtocol(room, {
    action: ACT_HELLO,
    heartbeatMs: HEARTBEAT_MS,
    build: () => buildHello(),
    recv: async (raw, peerId) => {
      const payload = wirePayload("hello", raw);
      if (!payload || !accepts("hello", payload.shareId)) return;
      if (payload.v !== PROTOCOL_VERSION) {
        debug("reject hello version", { peerId, v: payload.v });
        return;
      }
      const sameAccount = payload.pubkey === id.signingPubkey;
      if (sameAccount && (!payload.deviceId || payload.deviceId === localDeviceId)) return;
      if (
        !(await verifyPayload(payload as HelloPayload & Record<string, unknown>, (reason) => {
          debug("reject hello", { reason, peerId });
        }))
      ) {
        console.warn("[folder-sync] bad hello sig from", peerId);
        return;
      }
      const role = await resolvePeerRole(share, payload);
      const peer: PeerInfo = {
        peerId,
        pubkey: payload.pubkey,
        hostname: payload.hostname || "peer",
        vectorClock: payload.vectorClock,
        lastSeen: Date.now(),
        role,
        ...(payload.deviceId ? { deviceId: payload.deviceId } : {}),
        ...(sameAccount ? { sameAccount: true } : {}),
      };
      peers.set(peerId, peer);
      await hooks.onPeer(peer);
    },
  });

  recvManGet((raw, peerId) => {
    const p = wirePayload("manGet", raw);
    if (p && accepts("manGet", p.shareId)) return hooks.onManGet(p, peerId);
    return undefined;
  });
  recvManPut((raw, peerId) => {
    const p = wirePayload("manPut", raw);
    if (!p || !accepts("manPut", p.shareId)) return undefined;
    const peer = peers.get(peerId);
    if (peer?.role === "read-only") {
      debug("reject manPut from read-only peer", { peerId });
      return undefined;
    }
    return hooks.onManPut(p, peerId);
  });
  recvNeed((raw, peerId) => {
    const p = wirePayload("need", raw);
    if (p && accepts("need", p.shareId)) return hooks.onNeed(p, peerId);
    return undefined;
  });
  recvChunk((bytes, peerId, rawMeta) => {
    const meta = wirePayload("chunk", rawMeta);
    if (!meta || !accepts("chunk", meta.shareId)) return;
    const u8 =
      bytes instanceof Uint8Array
        ? bytes
        : bytes instanceof ArrayBuffer
          ? new Uint8Array(bytes)
          : null;
    return hooks.onChunk(u8, meta, peerId);
  });
  recvChg(async (raw, peerId) => {
    const p = wirePayload("chg", raw);
    if (!p || !accepts("chg", p.shareId)) return;
    if (p.v !== PROTOCOL_VERSION) {
      debug("reject chg version", { peerId, v: p.v });
      return;
    }
    if (p.pubkey === id.signingPubkey && (!p.deviceId || p.deviceId === localDeviceId)) {
      return;
    }
    if (
      !(await verifyPayload(p as ChgPayload & Record<string, unknown>, (reason) => {
        debug("reject chg", { reason, peerId });
      }))
    ) {
      return;
    }
    const peer = peers.get(peerId);
    if (peer?.role === "read-only") {
      debug("reject chg from read-only peer", { peerId });
      return;
    }
    if (share.writePubkey && p.pubkey !== share.creatorPubkey) {
      const okWrite =
        typeof verifyWriteCapability === "function" &&
        (await verifyWriteCapability(p as ChgPayload & Record<string, unknown>, share.writePubkey));
      if (!okWrite) {
        debug("reject chg missing/invalid writeSig", { peerId, pubkey: p.pubkey });
        return;
      }
    }
    await hooks.onChg(p, peerId);
  });
  recvAck((raw, peerId) => {
    const p = wirePayload("ack", raw);
    if (p && accepts("ack", p.shareId)) return hooks.onAck(p, peerId);
    return undefined;
  });

  room.onPeerLeave((peerId) => {
    peers.delete(peerId);
    hooks.onPeerLeave(peerId);
  });

  // SELF loopback is already in getTrystero(); keep a reference so unused lint is quiet.
  void SELF;

  const actions: ShareRoomActions = {
    sendHello: (payload, peerId) => {
      return promiseFrom(() => {
        // Prefer presence.announce; keep signature for API completeness.
        void payload;
        return presence.announce(peerId);
      });
    },
    sendManGet: (payload, peerId) => sendManGet(payload, peerId),
    sendManPut: (payload, peerId) => sendManPut(payload, peerId),
    sendNeed: (payload, peerId) => sendNeed(payload, peerId),
    sendChunk: (bytes, meta, peerId) => sendChunkRaw(bytes, peerId, meta),
    sendChg: (payload, peerId) => sendChg(payload, peerId),
    sendAck: (payload, peerId) => sendAck(payload, peerId),
  };

  let leaving: Promise<void> | undefined;
  return {
    shareId: share.id,
    roomId: share.roomId,
    deviceId: localDeviceId,
    actions,
    peers,
    leave: () => {
      if (leaving) return leaving;
      presence.stop();
      leaving = promiseFrom(() => room.leave());
      return leaving;
    },
    announce: () => presence.announce(),
  };
}
