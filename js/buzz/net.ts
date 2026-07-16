// Buzz-specific lobby + per-chat-room joins on top of the shared
// Network service. Generic p2p concerns (Trystero loading, WebRTC
// probe) live in js/network.js — apps just await network.ensureOnline()
// and then call network.getTrystero() to join rooms.

import { loadOrCreate as loadIdentity } from "../identity.js";
import { ensureOnline, getTrystero, noteActivity } from "../network/index.js";
import { sign, verify, newMsgId } from "./protocol.ts";
import { log, dbg, warn, payloadSize } from "./debug.ts";

const LOBBY_ID = "cb-buzz-lobby";
const ROOM_PREFIX = "cb-buzz-room-";
const APP_ID = "cb-buzz";

type LobbyRoom = { leave: () => void; [key: string]: any };
type LobbyActions = {
  sendPresence?: (payload: any, target: any) => any;
  recvPresence?: (handler: any) => any;
  sendIm?: (payload: any, target: any) => any;
  recvIm?: (handler: any) => any;
  sendAck?: (payload: any, target: any) => any;
  recvAck?: (handler: any) => any;
  sendRead?: (payload: any, target: any) => any;
  recvRead?: (handler: any) => any;
  sendInvite?: (payload: any, target: any) => any;
  recvInvite?: (handler: any) => any;
  sendWarn?: (payload: any, target: any) => any;
  recvWarn?: (handler: any) => any;
  sendTyping?: (payload: any, target: any) => any;
  recvTyping?: (handler: any) => any;
};
type OnActionsReady = ((room: LobbyRoom, actions: LobbyActions) => void) | null;

let lobby: LobbyRoom | null = null;
let lobbyActions: LobbyActions | null = null;
const joinedRooms = new Map(); // slug -> { room, actions, listeners }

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
      throw Object.assign(new Error("network-unavailable"), {
        code: "network-unavailable",
        cause: e,
      });
    }
  }

  try {
    await loadIdentity();
  } catch {
    throw Object.assign(new Error("storage-unavailable"), { code: "storage-unavailable" });
  }

  const trystero = getTrystero();
  let room;
  try {
    room = trystero.joinRoom({ appId: APP_ID }, LOBBY_ID);
  } catch {
    throw Object.assign(new Error("relays-unreachable"), { code: "relays-unreachable" });
  }
  log("joined lobby room", LOBBY_ID);
  startPeerSetPoll(room);

  lobby = room;
  lobbyActions = setupLobbyActions(room);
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
  if (lobby) {
    try {
      lobby.leave();
    } catch {}
  }
  lobby = null;
  lobbyActions = null;
  stopPeerSetPoll();

  const trystero = getTrystero();
  let room;
  try {
    room = trystero.joinRoom({ appId: APP_ID }, LOBBY_ID);
  } catch {
    throw Object.assign(new Error("relays-unreachable"), { code: "relays-unreachable" });
  }
  log("rejoin: joined lobby room", LOBBY_ID);
  startPeerSetPoll(room);

  lobby = room;
  lobbyActions = setupLobbyActions(room);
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
function startPeerSetPoll(room: { getPeers: () => any }) {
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
  for (const [, entry] of joinedRooms) {
    try {
      entry.room.leave();
    } catch {}
  }
  joinedRooms.clear();
}

export function getLobby() {
  return lobby;
}
export function getLobbyActions() {
  return lobbyActions;
}

function setupLobbyActions(room: { makeAction: (arg0: string) => [any, any] }) {
  const [sendPresence, recvPresence] = room.makeAction("presence");
  const [sendIm, recvIm] = room.makeAction("im");
  const [sendAck, recvAck] = room.makeAction("ack");
  const [sendRead, recvRead] = room.makeAction("read");
  const [sendInvite, recvInvite] = room.makeAction("invite");
  const [sendWarn, recvWarn] = room.makeAction("warn");
  const [sendTyping, recvTyping] = room.makeAction("typing");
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
function traceSend(name: string | any[], sendFn: (arg0: any, arg1: any) => any) {
  return function tracedSend(payload: any, target: string | any[]) {
    const size = payloadSize(payload);
    if (target) {
      dbg("→ send", name, "to", target, "(" + size + "b)");
    } else {
      dbg("→ send", name, "(broadcast,", size + "b)");
    }
    noteActivity();
    return sendFn(payload, target);
  };
}

// traceRecv wraps Trystero's recv-handler-setter so we log the raw
// arrival event before any business logic runs. Lets us tell apart
// "data didn't arrive" from "data arrived but failed verification."
function traceRecv(
  name: string | any[],
  recvFn: (arg0: (payload: any, peerId: any, metadata: any) => any) => any,
) {
  return function tracedRecv(handler: (arg0: any, arg1: any, arg2: any) => any) {
    return recvFn((payload: any, peerId: string | any[], metadata: any) => {
      const size = payloadSize(payload);
      dbg("← recv", name, "from", peerId, "(" + size + "b)");
      noteActivity();
      return handler(payload, peerId, metadata);
    });
  };
}

// Join (or rejoin) a chat room. Returns the room handle + action senders.
export async function joinChatRoom(slug: string) {
  if (joinedRooms.has(slug)) return joinedRooms.get(slug);
  await ensureOnline();
  const trystero = getTrystero();
  const room = trystero.joinRoom({ appId: APP_ID }, ROOM_PREFIX + slug);
  console.log("[Buzz] joined room", slug);
  const [sendChat, recvChat] = room.makeAction("chat");
  const [sendPresence, recvPresence] = room.makeAction("presence");
  const [sendTopic, recvTopic] = room.makeAction("topic");
  const [sendKick, recvKick] = room.makeAction("kick");
  const [sendBackfillReq, recvBackfillReq] = room.makeAction("bfReq");
  const [sendBackfillResp, recvBackfillResp] = room.makeAction("bfResp");
  const [sendRoomMeta, recvRoomMeta] = room.makeAction("rmeta");
  const entry = {
    slug,
    room,
    actions: {
      sendChat,
      recvChat,
      sendPresence,
      recvPresence,
      sendTopic,
      recvTopic,
      sendKick,
      recvKick,
      sendBackfillReq,
      recvBackfillReq,
      sendBackfillResp,
      recvBackfillResp,
      sendRoomMeta,
      recvRoomMeta,
    },
  };
  joinedRooms.set(slug, entry);
  return entry;
}

export function leaveChatRoom(slug: string) {
  const entry = joinedRooms.get(slug);
  if (!entry) return;
  try {
    entry.room.leave();
  } catch {}
  joinedRooms.delete(slug);
}

export function listJoinedRooms() {
  return [...joinedRooms.keys()];
}

export function getJoinedRoom(slug: any) {
  return joinedRooms.get(slug);
}

export { sign, verify, newMsgId };
