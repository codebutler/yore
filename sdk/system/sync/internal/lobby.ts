// Per-share Trystero rooms for folder-sync.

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
  type VectorClock,
} from "./protocol.ts";
import { signPayload, verifyPayload } from "./sign.ts";
import type { ShareRecord } from "./store.ts";
import { loadOrCreate } from "../../identity/internal/keys.ts";

export interface PeerInfo {
  peerId: string;
  pubkey: string;
  hostname: string;
  vectorClock: VectorClock;
  lastSeen: number;
}

type RoomHandle = {
  leave: () => void;
  makeAction: (name: string) => readonly unknown[];
  onPeerJoin: (fn: (id: string) => void) => void;
  onPeerLeave: (fn: (id: string) => void) => void;
};

export interface ShareRoomActions {
  sendHello: (payload: HelloPayload, peerId?: string) => void | Promise<void>;
  sendManGet: (payload: ManGetPayload, peerId: string) => void;
  sendManPut: (payload: ManPutPayload, peerId: string) => void;
  sendNeed: (payload: NeedPayload, peerId: string) => void;
  sendChunk: (bytes: Uint8Array, meta: ChunkMeta, peerId: string) => void;
  sendChg: (payload: ChgPayload, peerId?: string) => void;
  sendAck: (payload: AckPayload, peerId?: string) => void;
}

export interface ShareRoomHooks {
  onPeer: (peer: PeerInfo) => void;
  onPeerLeave: (peerId: string) => void;
  onManGet: (payload: ManGetPayload, peerId: string) => void;
  onManPut: (payload: ManPutPayload, peerId: string) => void;
  onNeed: (payload: NeedPayload, peerId: string) => void;
  onChunk: (bytes: Uint8Array | null, meta: ChunkMeta, peerId: string) => void;
  onChg: (payload: ChgPayload, peerId: string) => void;
  onAck: (payload: AckPayload, peerId: string) => void;
  getVectorClock: () => VectorClock;
  getHostname: () => string;
}

export interface ShareRoom {
  shareId: string;
  roomId: string;
  actions: ShareRoomActions;
  peers: Map<string, PeerInfo>;
  leave: () => void;
  announce: () => void;
}

export async function joinShareRoom(share: ShareRecord, hooks: ShareRoomHooks): Promise<ShareRoom> {
  const id = await loadOrCreate();
  const trystero = getTrystero();
  const roomName = roomNameForShare(share.roomId);
  const wireShareId = share.roomId;
  let wireDebug = false;
  try {
    const storage = (globalThis as { localStorage?: { getItem(key: string): string | null } })
      .localStorage;
    wireDebug = storage?.getItem("yore.sync.wireDebug") === "1";
  } catch {
    // Storage may be unavailable in tests or private browsing.
  }
  const debug = wireDebug
    ? (...args: unknown[]) => console.debug("[sync-wire]", ...args)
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
  const room = trystero.joinRoom({ appId: APP_ID, password: share.secret }, roomName) as RoomHandle;

  const peers = new Map<string, PeerInfo>();

  const [sendManGet, recvManGet] = room.makeAction(ACT_MAN_GET) as [
    (p: ManGetPayload, t?: string) => void,
    (fn: (p: ManGetPayload, id: string) => void) => void,
  ];
  const [sendManPut, recvManPut] = room.makeAction(ACT_MAN_PUT) as [
    (p: ManPutPayload, t?: string) => void,
    (fn: (p: ManPutPayload, id: string) => void) => void,
  ];
  const [sendNeed, recvNeed] = room.makeAction(ACT_NEED) as [
    (p: NeedPayload, t?: string) => void,
    (fn: (p: NeedPayload, id: string) => void) => void,
  ];
  const [sendChunkRaw, recvChunk] = room.makeAction(ACT_CHUNK) as [
    (bytes: Uint8Array, t?: string, meta?: ChunkMeta) => void,
    (fn: (bytes: unknown, id: string, meta?: ChunkMeta) => void) => void,
  ];
  const [sendChg, recvChg] = room.makeAction(ACT_CHG) as [
    (p: ChgPayload, t?: string) => void,
    (fn: (p: ChgPayload, id: string) => void) => void,
  ];
  const [sendAck, recvAck] = room.makeAction(ACT_ACK) as [
    (p: AckPayload, t?: string) => void,
    (fn: (p: AckPayload, id: string) => void) => void,
  ];

  async function buildHello(): Promise<HelloPayload> {
    const base = {
      v: PROTOCOL_VERSION,
      pubkey: id.signingPubkey,
      shareId: wireShareId,
      hostname: hooks.getHostname(),
      vectorClock: hooks.getVectorClock(),
      ts: Date.now(),
    };
    const sig = await signPayload(base, id.signingPrivateKey);
    debug("hello sent", { localShareId: share.id, roomId: wireShareId });
    return { ...base, sig };
  }

  const presence = installPresenceProtocol<HelloPayload>(room, {
    action: ACT_HELLO,
    heartbeatMs: HEARTBEAT_MS,
    build: () => buildHello(),
    recv: (payload, peerId) => {
      void (async () => {
        if (!accepts("hello", payload?.shareId)) return;
        if (payload.v !== PROTOCOL_VERSION) {
          debug("reject hello version", { peerId, v: payload.v });
          return;
        }
        if (payload.pubkey === id.signingPubkey) return;
        if (
          !(await verifyPayload(payload as HelloPayload & Record<string, unknown>, (reason) =>
            debug("reject hello", { reason, peerId }),
          ))
        ) {
          console.warn("[folder-sync] bad hello sig from", peerId);
          return;
        }
        const peer: PeerInfo = {
          peerId,
          pubkey: payload.pubkey,
          hostname: payload.hostname || "peer",
          vectorClock: payload.vectorClock || {},
          lastSeen: Date.now(),
        };
        peers.set(peerId, peer);
        hooks.onPeer(peer);
      })();
    },
  });

  recvManGet((p, peerId) => {
    if (accepts("manGet", p?.shareId)) hooks.onManGet(p, peerId);
  });
  recvManPut((p, peerId) => {
    if (accepts("manPut", p?.shareId)) hooks.onManPut(p, peerId);
  });
  recvNeed((p, peerId) => {
    if (accepts("need", p?.shareId)) hooks.onNeed(p, peerId);
  });
  recvChunk((bytes, peerId, meta) => {
    if (!meta || !accepts("chunk", meta.shareId)) return;
    const u8 =
      bytes instanceof Uint8Array
        ? bytes
        : bytes instanceof ArrayBuffer
          ? new Uint8Array(bytes)
          : null;
    hooks.onChunk(u8, meta, peerId);
  });
  recvChg((p, peerId) => {
    if (!accepts("chg", p?.shareId)) return;
    void (async () => {
      if (p.v !== PROTOCOL_VERSION) {
        debug("reject chg version", { peerId, v: p.v });
        return;
      }
      if (
        !(await verifyPayload(p as ChgPayload & Record<string, unknown>, (reason) =>
          debug("reject chg", { reason, peerId }),
        ))
      )
        return;
      hooks.onChg(p, peerId);
    })();
  });
  recvAck((p, peerId) => {
    if (accepts("ack", p?.shareId)) hooks.onAck(p, peerId);
  });

  room.onPeerLeave((peerId) => {
    peers.delete(peerId);
    hooks.onPeerLeave(peerId);
  });

  // SELF loopback is already in getTrystero(); keep a reference so unused lint is quiet.
  void SELF;

  const actions: ShareRoomActions = {
    sendHello: async (payload, peerId) => {
      // Prefer presence.announce; keep signature for API completeness.
      void payload;
      presence.announce(peerId);
    },
    sendManGet: (payload, peerId) => sendManGet(payload, peerId),
    sendManPut: (payload, peerId) => sendManPut(payload, peerId),
    sendNeed: (payload, peerId) => sendNeed(payload, peerId),
    sendChunk: (bytes, meta, peerId) => sendChunkRaw(bytes, peerId, meta),
    sendChg: (payload, peerId) => sendChg(payload, peerId),
    sendAck: (payload, peerId) => sendAck(payload, peerId),
  };

  return {
    shareId: share.id,
    roomId: share.roomId,
    actions,
    peers,
    leave: () => {
      try {
        presence.stop();
      } catch {
        /* */
      }
      try {
        room.leave();
      } catch {
        /* */
      }
    },
    announce: () => presence.announce(),
  };
}
