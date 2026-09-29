// The Buzz lobby (IMs, presence, typing, invites, warnings) and the chat
// rooms, on YoreNet. The room coordinator — history, backfill, topic,
// ops/kick, private and curated rooms, proxy ingest — is the service's
// (chat/internal/rooms.ts); its history lives in the chat store
// (sdk/system/chat-proxy/internal/storage.ts). Buzz is one program on it.

import { loadOrCreate as loadIdentity } from "../system/identity/internal/keys.ts";
import { ensureOnline, noteActivity } from "../system/yorenet.ts";
import { getTrystero, SELF } from "../system/yorenet/internal/fabric.ts";
import { sign, verify, newMsgId } from "./chat/internal/protocol.ts";
import {
  start as startPresence,
  stop as stopPresence,
} from "../system/presence/internal/roster.ts";
import type {
  PresenceEnvelope,
  ImEnvelope,
  AckEnvelope,
  ReadEnvelope,
  InviteEnvelope,
  WarnEnvelope,
  TypingEnvelope,
} from "./chat/internal/protocol.ts";
import { log, dbg, warn, payloadSize } from "./chat/internal/debug.ts";
import { leaveAllChatRooms } from "./chat/internal/room-transport.ts";

const LOBBY_ID = "yore-buzz-lobby";
const APP_ID = "yore-buzz";

// Loose structural shape of the Trystero room + its `makeAction` action
// pairs — this module (and its callers in presence.ts / the buzz app)
// only ever touch these members, so a narrow local interface (rather
// than importing Trystero's full generic Room type) is the right level
// of typing here, same reasoning as apps/beacon/service/net.ts's BeaconRoom.
// A send target is a peer id; `selfPeerId()` routes a send back to our own
// recv handlers (buzz's own-tab IMs/read-receipts use it), and a looped-back
// message arrives from `selfPeerId()`.
export type PeerTarget = string;
type ActionPair<T> = [
  (payload: T, target?: PeerTarget) => Promise<void>,
  (fn: (payload: T, peerId: string, metadata?: unknown) => void) => void,
];
// The lobby's actions, as the fabric really drives them: its loopback
// target and sender is the SELF symbol, which traceSend/traceRecv map to
// and from `selfPeerId()`.
type LobbyActionPair<T> = [
  (payload: T, target?: PeerTarget | typeof SELF) => Promise<void>,
  (fn: (payload: T, peerId: string | typeof SELF, metadata?: unknown) => void) => void,
];
export type LobbyRoom = {
  leave: () => void;
  getPeers: () => Record<string, unknown>;
  makeAction: <T>(name: string) => LobbyActionPair<T>;
  onPeerJoin: (fn: (peerId: string) => void) => void;
  onPeerLeave: (fn: (peerId: string) => void) => void;
};
type ActionSend<T> = (payload: T, target?: PeerTarget) => Promise<void>;
// Incoming data is peer-controlled — callers narrow before trusting it
// (presence.ts's handleIncomingPresence is the reference: typeof/sig/
// pubkey checks before touching a field).
type ActionRecv = (handler: (payload: unknown, peerId: string, metadata?: unknown) => void) => void;

type LobbyActions = {
  sendPresence: ActionSend<PresenceEnvelope>;
  recvPresence: ActionRecv;
  sendIm: ActionSend<ImEnvelope>;
  recvIm: ActionRecv;
  sendAck: ActionSend<AckEnvelope>;
  recvAck: ActionRecv;
  sendRead: ActionSend<ReadEnvelope>;
  recvRead: ActionRecv;
  sendInvite: ActionSend<InviteEnvelope>;
  recvInvite: ActionRecv;
  sendWarn: ActionSend<WarnEnvelope>;
  recvWarn: ActionRecv;
  sendTyping: ActionSend<TypingEnvelope>;
  recvTyping: ActionRecv;
};
type OnActionsReady = ((room: LobbyRoom, actions: LobbyActions) => void) | null;

let lobby: LobbyRoom | null = null;
let lobbyActions: LobbyActions | null = null;

// Join the Buzz lobby. Requires the network service to be online —
// caller should `await ensureOnline()` (or pass ensureNetwork: true to
// have us do it). The onActionsReady callback fires AS SOON AS the room
// is joined and actions are registered, so recv handlers land before
// any presence broadcasts can be missed.
export async function joinLobby({
  onActionsReady = null,
  ensureNetwork = false,
}: { onActionsReady?: OnActionsReady; ensureNetwork?: boolean } = {}) {
  if (ensureNetwork) {
    try {
      await ensureOnline();
    } catch (e) {
      throw new YoreError("YoreNet is unavailable", "network-unavailable", { cause: e });
    }
  }

  try {
    await loadIdentity();
  } catch {
    throw new YoreError("Identity storage is unavailable", "storage-unavailable");
  }

  const trystero = getTrystero();
  let room: LobbyRoom;
  try {
    room = trystero.joinRoom({ appId: APP_ID }, LOBBY_ID) as unknown as LobbyRoom;
  } catch {
    throw new YoreError("YoreNet relays are unreachable", "relays-unreachable");
  }
  log("joined lobby room", LOBBY_ID);
  startPeerSetPoll(room);

  lobby = room;
  lobbyActions = setupLobbyActions(room);
  // Presence rides the lobby: the chat service runs it for as long as the
  // lobby is joined (every app that signs on gets it, none starts it).
  startPresence(room);
  log(
    "actions registered:",
    Object.keys(lobbyActions).filter((k) => k.startsWith("send")),
  );
  if (typeof onActionsReady === "function") {
    try {
      onActionsReady(room, lobbyActions);
    } catch (e) {
      console.error("[Buzz] onActionsReady threw:", e);
    }
  }

  return { room, actions: lobbyActions };
}

// Rejoin the lobby without re-running sign-on. Caller is responsible
// for stopping any state attached to the old room (heartbeat timers,
// watchers) before invoking this. Assumes the network is still online —
// if not, the caller should ensureOnline() first.
export async function rejoinLobby({
  onActionsReady = null,
}: { onActionsReady?: OnActionsReady } = {}) {
  log("rejoin: leaving and re-joining lobby", LOBBY_ID);
  stopPresence();
  if (lobby) {
    try {
      lobby.leave();
    } catch {}
  }
  lobby = null;
  lobbyActions = null;
  stopPeerSetPoll();

  const trystero = getTrystero();
  let room: LobbyRoom;
  try {
    room = trystero.joinRoom({ appId: APP_ID }, LOBBY_ID) as unknown as LobbyRoom;
  } catch {
    throw new YoreError("YoreNet relays are unreachable", "relays-unreachable");
  }
  log("rejoin: joined lobby room", LOBBY_ID);
  startPeerSetPoll(room);

  lobby = room;
  lobbyActions = setupLobbyActions(room);
  startPresence(room);
  if (typeof onActionsReady === "function") {
    try {
      onActionsReady(room, lobbyActions);
    } catch (e) {
      console.error("[Buzz] onActionsReady threw:", e);
    }
  }
  return { room, actions: lobbyActions };
}

// Poll Trystero's peer set after lobby-join so we can SEE when WebRTC
// data channels actually open, vs when our wire-level handlers fire.
// Stops itself after 60s — if peers haven't shown up by then, they're
// not coming via this set of trackers.
let peerSetPollTimer: number | null = null;
let peerSetPollStartedAt = 0;
const peerSetSeen = new Set<string>();
function startPeerSetPoll(room: LobbyRoom) {
  stopPeerSetPoll();
  peerSetSeen.clear();
  peerSetPollStartedAt = Date.now();
  peerSetPollTimer = setInterval(() => {
    try {
      const peers = typeof room.getPeers === "function" ? Object.keys(room.getPeers() || {}) : [];
      const added = peers.filter((p) => !peerSetSeen.has(p));
      const removed = [...peerSetSeen].filter((p) => !peers.includes(p));
      if (added.length || removed.length) {
        log("peer-set change", JSON.stringify({ added, removed, total: peers.length }));
      }
      peerSetSeen.clear();
      for (const p of peers) peerSetSeen.add(p);
      if (Date.now() - peerSetPollStartedAt > 60_000) stopPeerSetPoll();
    } catch (e) {
      warn("peer-set poll failed", String(e));
      stopPeerSetPoll();
    }
  }, 2000);
}
function stopPeerSetPoll() {
  if (peerSetPollTimer) {
    clearInterval(peerSetPollTimer);
    peerSetPollTimer = null;
  }
}

export function signOff() {
  stopPeerSetPoll();
  if (lobby) {
    try {
      lobby.leave();
    } catch {}
    lobby = null;
    lobbyActions = null;
  }
  leaveAllChatRooms();
  stopPresence();
}

export function getLobby() {
  return lobby;
}

/** This desktop's own peer id: a send `to` it comes back to this
 *  desktop's own handlers, and arrives `from` it. */
export function selfPeerId(): string {
  return String(getTrystero().selfId);
}
export function getLobbyActions() {
  return lobbyActions;
}

function setupLobbyActions(room: LobbyRoom): LobbyActions {
  const [sendPresence, recvPresence] = room.makeAction<PresenceEnvelope>("presence");
  const [sendIm, recvIm] = room.makeAction<ImEnvelope>("im");
  const [sendAck, recvAck] = room.makeAction<AckEnvelope>("ack");
  const [sendRead, recvRead] = room.makeAction<ReadEnvelope>("read");
  const [sendInvite, recvInvite] = room.makeAction<InviteEnvelope>("invite");
  const [sendWarn, recvWarn] = room.makeAction<WarnEnvelope>("warn");
  const [sendTyping, recvTyping] = room.makeAction<TypingEnvelope>("typing");
  return {
    sendPresence: traceSend("presence", sendPresence),
    recvPresence: traceRecv("presence", recvPresence),
    sendIm: traceSend("im", sendIm),
    recvIm: traceRecv("im", recvIm),
    sendAck: traceSend("ack", sendAck),
    recvAck: traceRecv("ack", recvAck),
    sendRead: traceSend("read", sendRead),
    recvRead: traceRecv("read", recvRead),
    sendInvite: traceSend("invite", sendInvite),
    recvInvite: traceRecv("invite", recvInvite),
    sendWarn: traceSend("warn", sendWarn),
    recvWarn: traceRecv("warn", recvWarn),
    sendTyping: traceSend("typing", sendTyping),
    recvTyping: traceRecv("typing", recvTyping),
  };
}

// traceSend wraps Trystero's send fn so every outbound action lands in
// the log with target peerId and payload size. Critical for debugging
// "I sent it, did they receive it?" mysteries.
function traceSend<T>(
  name: string,
  sendFn: (payload: T, target?: PeerTarget | typeof SELF) => Promise<void>,
) {
  return function tracedSend(payload: T, target?: PeerTarget) {
    const size = payloadSize(payload);
    if (target) {
      dbg("→ send", name, "to", target, "(" + size + "b)");
    } else {
      dbg("→ send", name, "(broadcast,", size + "b)");
    }
    noteActivity();
    // The fabric's loopback is a symbol; callers only ever see peer ids.
    return sendFn(payload, target !== undefined && target === selfPeerId() ? SELF : target);
  };
}

// traceRecv wraps Trystero's recv-handler-setter so we log the raw
// arrival event before any business logic runs. Lets us tell apart
// "data didn't arrive" from "data arrived but failed verification."
//
// Multiple subscribers are supported (Buzz windowed app + IRC/OSCAR
// proxy both need `im` / etc.): the first call attaches to Trystero;
// later calls just append. Last-writer-wins would drop the proxy or
// the app depending on sign-on order.
function traceRecv<T>(
  name: string,
  recvFn: (handler: (payload: T, peerId: string | typeof SELF, metadata?: unknown) => void) => void,
) {
  const handlers = new Set<(payload: T, peerId: string, metadata?: unknown) => void>();
  let attached = false;
  return function tracedRecv(handler: (payload: T, peerId: string, metadata?: unknown) => void) {
    handlers.add(handler);
    if (attached) return;
    attached = true;
    return recvFn((payload: T, from: string | typeof SELF, metadata?: unknown) => {
      const peerId = from === SELF ? selfPeerId() : from;
      const size = payloadSize(payload);
      dbg("← recv", name, "from", peerId, "(" + size + "b)");
      noteActivity();
      for (const h of handlers) {
        try {
          h(payload, peerId, metadata);
        } catch (e) {
          console.error("[Buzz] recv handler threw:", name, e);
        }
      }
    });
  };
}

export { sign, verify, newMsgId };
export {
  emitInput,
  onRoomEvent,
  roomMembers,
  roomTopic,
  roomMeta,
  isInRoom,
  joinRoom,
  leaveRoom,
  sendChatMessage,
  localEcho,
  setTopic,
  kickFromRoom,
  isOwnerOrOpOf,
  listRooms,
  type RoomMember,
  type RoomEventData,
} from "./chat/internal/rooms.ts";
export { CURATED_ROOMS, isCurated, curatedOwner } from "./chat/internal/curated-rooms.ts";
export { slugifyRoomName } from "./chat/internal/room-name.ts";
export {
  joinChatRoom,
  leaveChatRoom,
  listJoinedRooms,
  getJoinedRoom,
  type JoinedRoomEntry,
} from "./chat/internal/room-transport.ts";
import { YoreError } from "../std/errors.ts";
