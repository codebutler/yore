// The Trystero half of a chat room: public rooms use `yore-buzz-room-<slug>`;
// private rooms use a password-derived transport name and signaling secret.
// Each room has
// seven actions (chat, presence, topic, kick, backfill request/response,
// room meta), refcounted so the Buzz coordinator and the IRC/OSCAR proxy
// share one room. The room protocol on top is rooms.ts.

import { ensureOnline, networkState } from "../../yorenet.ts";
import { getTrystero } from "../../yorenet/internal/fabric.ts";
import { roomsWorkerTransport } from "../../yorenet/internal/rooms-transport.ts";
import { proofOf, type ProofRoom, type RoomProof } from "../../yorenet/internal/peer-proof.ts";
import { loadOrCreate } from "../../identity/internal/keys.ts";
import { log } from "./debug.ts";
import { lastingRoom, type Joined, type OnNetwork } from "./lasting-room.ts";

const ROOM_PREFIX = "yore-buzz-room-";
const APP_ID = "yore-buzz";

type ActionPair<T> = [
  (payload: T, target?: string) => Promise<void>,
  (fn: (payload: T, peerId: string, metadata?: unknown) => void) => void,
];

// Per-chat-room handle (joinChatRoom). rooms.ts owns the actual message
// shapes for these actions (chat/topic/kick/backfill/room-meta) and
// already types its own local RoomActions payloads as `unknown` — this
// mirrors that rather than inventing a second, conflicting typed view.
type ChatRoomHandle = {
  leave: () => void;
  makeAction: <T>(name: string) => ActionPair<T>;
  onPeerJoin: (fn: (peerId: string) => void) => void;
  onPeerLeave: (fn: (peerId: string) => void) => void;
};

type ChatRoomDriver = {
  ensureOnline: () => Promise<unknown>;
  joinRoom: (config: { appId: string; password?: string }, name: string) => ChatRoomHandle;
  /** Without it the network never goes. */
  onNetwork?: OnNetwork;
};
const liveDriver: ChatRoomDriver = {
  ensureOnline,
  joinRoom: (config, name) => getTrystero().joinRoom(config, name) as unknown as ChatRoomHandle,
  onNetwork: (fn) =>
    networkState.on((next, previous) => {
      if (previous !== undefined) fn(next === "online");
    }),
};

type ChatRoomActions = {
  sendChat: (payload: unknown) => Promise<void>;
  recvChat: (fn: (payload: unknown, peerId: string) => void | Promise<void>) => void;
  sendPresence: (payload: unknown) => Promise<void>;
  recvPresence: (fn: (payload: unknown, peerId: string) => void | Promise<void>) => void;
  sendTopic: (payload: unknown) => Promise<void>;
  recvTopic: (fn: (payload: unknown) => void | Promise<void>) => void;
  sendKick: (payload: unknown) => Promise<void>;
  recvKick: (fn: (payload: unknown) => void | Promise<void>) => void;
  sendBackfillReq: (payload: unknown, target?: string) => Promise<void>;
  recvBackfillReq: (fn: (payload: unknown, peerId: string) => void | Promise<void>) => void;
  sendBackfillResp: (payload: unknown, target: string) => Promise<void>;
  recvBackfillResp: (fn: (payload: unknown, peerId: string) => void | Promise<void>) => void;
  sendRoomMeta: (payload: unknown, target?: string) => Promise<void>;
  recvRoomMeta: (fn: (payload: unknown) => void | Promise<void>) => void;
};
export type JoinedRoomEntry = {
  slug: string;
  transportName: string;
  room: ChatRoomHandle;
  actions: ChatRoomActions;
  /** Whose computer each peer is; null in a room of a test. */
  proof: RoomProof | null;
  /** Join refcount — app + proxy sessions share one Trystero room. */
  refs: number;
};

/** Transport name → joined room. Public and private rooms with one slug stay separate. */
const joinedRooms = new Map<string, JoinedRoomEntry>();

/** Multi-subscriber recv for chat-room actions (app rooms.ts + proxy bridge). */
function multiRecv<T>(
  recvFn: (handler: (payload: T, peerId: string) => void) => void,
): (handler: (payload: T, peerId: string) => void | Promise<void>) => void {
  const handlers = new Set<(payload: T, peerId: string) => void | Promise<void>>();
  let attached = false;
  return (handler) => {
    handlers.add(handler);
    if (attached) return;
    attached = true;
    recvFn((payload, peerId) => {
      for (const h of handlers) {
        try {
          const completion = h(payload, peerId);
          if (completion) {
            void completion.catch((error: unknown) => {
              console.error("[Buzz] room recv handler threw:", error);
            });
          }
        } catch (e) {
          console.error("[Buzz] room recv handler threw:", e);
        }
      }
    });
  };
}

// Join (or rejoin) a chat room. Returns the room handle + action senders.
// Refcounted: the Buzz app and IRC/OSCAR proxy sessions share one Trystero
// room; leaveChatRoom only tears it down when the last holder releases.
export async function joinChatRoom(
  slug: string,
  privateRoom?: { transportName: string; signalSecret: string },
  driver: ChatRoomDriver = liveDriver,
): Promise<JoinedRoomEntry> {
  const transportName = privateRoom?.transportName ?? ROOM_PREFIX + slug;
  const existing = joinedRooms.get(transportName);
  if (existing) {
    existing.refs += 1;
    return existing;
  }
  const remote = driver === liveDriver ? roomsWorkerTransport() : null;
  const join = async (): Promise<Joined> => {
    const password = privateRoom ? { password: privateRoom.signalSecret } : {};
    const room = remote
      ? ((await remote.join(transportName, { app: APP_ID, ...password }))
          .native as unknown as ChatRoomHandle)
      : driver.joinRoom({ appId: APP_ID, ...password }, transportName);
    const proof =
      driver === liveDriver
        ? proofOf(room as unknown as ProofRoom, {
            app: APP_ID,
            room: transportName,
            key: async () => (await loadOrCreate()).signingPubkey,
          })
        : null;
    return { room, proof };
  };
  if (!remote) await driver.ensureOnline();
  const lasting = lastingRoom(await join(), join, driver.onNetwork ?? (() => () => {}));
  const room = lasting.room as ChatRoomHandle;
  console.log("[Buzz] joined room", slug);
  const [sendChat, recvChat] = room.makeAction<unknown>("chat");
  const [sendPresence, recvPresence] = room.makeAction<unknown>("presence");
  const [sendTopic, recvTopic] = room.makeAction<unknown>("topic");
  const [sendKick, recvKick] = room.makeAction<unknown>("kick");
  const [sendBackfillReq, recvBackfillReq] = room.makeAction<unknown>("bfReq");
  const [sendBackfillResp, recvBackfillResp] = room.makeAction<unknown>("bfResp");
  const [sendRoomMeta, recvRoomMeta] = room.makeAction<unknown>("rmeta");
  const entry: JoinedRoomEntry = {
    slug,
    transportName,
    room,
    proof: lasting.proof,
    refs: 1,
    actions: {
      sendChat,
      recvChat: multiRecv(recvChat),
      sendPresence,
      recvPresence: multiRecv(recvPresence),
      sendTopic,
      recvTopic,
      sendKick,
      recvKick,
      sendBackfillReq,
      recvBackfillReq: multiRecv(recvBackfillReq),
      sendBackfillResp,
      recvBackfillResp: multiRecv(recvBackfillResp),
      sendRoomMeta,
      recvRoomMeta,
    },
  };
  joinedRooms.set(transportName, entry);
  return entry;
}

export function leaveChatRoom(slug: string, transportName = ROOM_PREFIX + slug) {
  const entry = joinedRooms.get(transportName);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs > 0) {
    log("leaveChatRoom: still held (refs=" + String(entry.refs) + ")", slug);
    return;
  }
  entry.proof?.stop();
  try {
    entry.room.leave();
  } catch {}
  joinedRooms.delete(transportName);
}

export function listJoinedRooms() {
  return [...joinedRooms.values()]
    .filter((entry) => entry.transportName === ROOM_PREFIX + entry.slug)
    .map((entry) => entry.slug);
}

export function getJoinedRoom(slug: string) {
  return joinedRooms.get(ROOM_PREFIX + slug);
}
