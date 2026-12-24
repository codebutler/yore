// The Buzz lobby on YoreNet: the IMs, presence, typing, invites and
// warnings Buzz (and the IRC/OSCAR proxy) exchange, and the Trystero half of
// the chat rooms the room coordinator rides. Public but not a Wren service:
// its actions are raw wire pairs. Programs chat through sdk/net/chat.ts's
// ChatRoom.

import { loadOrCreate as loadIdentity } from "../../identity/internal/keys.ts";
import { ensureOnline, noteActivity } from "../../yorenet.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import { sign, verify, newMsgId } from "./protocol.ts";
import {
  lobbyLinkOf,
  provenToBe,
  start as startPresence,
  stop as stopPresence,
} from "../../presence/internal/roster.ts";
import { installPeerProof, type PeerProof } from "../../yorenet/internal/peer-proof.ts";
import type {
  PresenceEnvelope,
  ImEnvelope,
  AckEnvelope,
  ReadEnvelope,
  InviteEnvelope,
  WarnEnvelope,
  TypingEnvelope,
} from "./protocol.ts";
import { log, dbg, warn, payloadSize } from "./debug.ts";

const LOBBY_ID = "yore-buzz-lobby";
const APP_ID = "yore-buzz";

// Loose structural shape of the Trystero room + its `makeAction` action
// pairs — this module (and its callers in presence.ts / the buzz app)
// only ever touch these members, so a narrow local interface (rather
// than importing Trystero's full generic Room type) is the right level
// of typing here, same reasoning as YoreNews's NewsRoom (sdk/net/yorenews/internal/core.ts).
// A send target is a peer id; `selfPeerId()` routes a send back to our own
// recv handlers (buzz's own-tab IMs/read-receipts use it), and a looped-back
// message arrives from `selfPeerId()`.
export type PeerTarget = string;
// The lobby's actions, as the fabric really drives them: its loopback
// target and sender is the SELF symbol, which traceSend/traceRecv map to
// and from `selfPeerId()`.
type LobbyActionPair<T> = [
  (payload: T, target?: PeerTarget | typeof SELF) => Promise<void>,
  (fn: (payload: T, peerId: string | typeof SELF, metadata?: unknown) => unknown) => void,
];
export type LobbyRoom = {
  leave: () => void | Promise<void>;
  getPeers: () => Record<string, unknown>;
  makeAction: <T>(name: string) => LobbyActionPair<T>;
  onPeerJoin: (fn: (peerId: string) => void) => void;
  onPeerLeave: (fn: (peerId: string) => void) => void;
};
type ActionSend<T> = (payload: T, target?: PeerTarget) => Promise<void>;
// Incoming data is peer-controlled — callers narrow before trusting it
// (presence.ts's handleIncomingPresence is the reference: typeof/sig/
// pubkey checks before touching a field).
type ActionRecv = (
  handler: (payload: unknown, peerId: string, metadata?: unknown) => unknown,
) => void;

type LobbyActions = {
  sendPresence: ActionSend<PresenceEnvelope>;
  recvPresence: ActionRecv;
  /** A message is for the computer of the one it is to: without a proof it is
   *  refused ("unproven"), unless whoever wrote it wants it sent all the same. */
  sendIm: (
    payload: ImEnvelope,
    target: PeerTarget,
    options?: { evenUnproven?: boolean },
  ) => Promise<void>;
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

/** Joins the room, and proves in it whose computer this is. */
function enterLobby(): { room: LobbyRoom; proof: PeerProof } {
  try {
    const native = getTrystero().joinRoom({ appId: APP_ID }, LOBBY_ID);
    const proof = installPeerProof(native, {
      app: APP_ID,
      room: LOBBY_ID,
      key: async () => (await loadIdentity()).signingPubkey,
    });
    return { room: native as unknown as LobbyRoom, proof };
  } catch {
    throw new YoreError("YoreNet relays are unreachable", "relays-unreachable");
  }
}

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

  const { room, proof } = enterLobby();
  log("joined lobby room", LOBBY_ID);
  startPeerSetPoll(room);

  lobby = room;
  lobbyActions = setupLobbyActions(room);
  // Presence rides the lobby: the chat service runs it for as long as the
  // lobby is joined (every app that signs on gets it, none starts it).
  startPresence(room, proof);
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
      await lobby.leave();
    } catch {}
  }
  lobby = null;
  lobbyActions = null;
  stopPeerSetPoll();

  const { room, proof } = enterLobby();
  log("rejoin: joined lobby room", LOBBY_ID);
  startPeerSetPoll(room);

  lobby = room;
  lobbyActions = setupLobbyActions(room);
  startPresence(room, proof);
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
let peerSetPollTimer: ReturnType<typeof setInterval> | null = null;
let peerSetPollStartedAt = 0;
const peerSetSeen = new Set<string>();
function startPeerSetPoll(room: LobbyRoom) {
  stopPeerSetPoll();
  peerSetSeen.clear();
  peerSetPollStartedAt = Date.now();
  peerSetPollTimer = setInterval(() => {
    try {
      const peers = typeof room.getPeers === "function" ? Object.keys(room.getPeers()) : [];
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

/** Leaves the lobby. A chat room is left by whoever holds it: another program may
 *  still be in one. */
export function signOff() {
  stopPeerSetPoll();
  if (lobby) {
    try {
      void Promise.resolve(lobby.leave()).catch((error: unknown) => {
        console.warn("[Buzz] lobby leave failed:", error);
      });
    } catch {}
    lobby = null;
    lobbyActions = null;
  }
  stopPresence();
}

export function getLobby() {
  return lobby;
}

/** This desktop's own peer id: a send `to` it comes back to this
 *  desktop's own handlers, and arrives `from` it. */
export function selfPeerId(): string {
  return getTrystero().selfId;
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
    sendIm: async (payload, target, options) => {
      const checked =
        options?.evenUnproven === true ||
        target === selfPeerId() ||
        (await provenToBe(target, payload.toPubkey));
      if (!checked)
        throw new YoreError("That computer has not proven to be the recipient's", "unproven");
      await traceSend("im", sendIm)(payload, target);
    },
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
      dbg("→ send", name, "to", target, "(" + String(size) + "b)");
    } else {
      dbg("→ send", name, "(broadcast,", String(size) + "b)");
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
  recvFn: (
    handler: (payload: T, peerId: string | typeof SELF, metadata?: unknown) => unknown,
  ) => void,
) {
  const handlers = new Set<(payload: T, peerId: string, metadata?: unknown) => unknown>();
  let attached = false;
  return function tracedRecv(handler: (payload: T, peerId: string, metadata?: unknown) => unknown) {
    handlers.add(handler);
    if (attached) return;
    attached = true;
    recvFn((payload: T, from: string | typeof SELF, metadata?: unknown) => {
      const peerId = from === SELF ? selfPeerId() : from;
      const size = payloadSize(payload);
      dbg("← recv", name, "from", peerId, "(" + String(size) + "b)");
      noteActivity();
      for (const h of handlers) {
        try {
          const completion = h(payload, peerId, metadata);
          void Promise.resolve(completion).catch((error: unknown) => {
            console.error("[Buzz] recv handler threw:", name, error);
          });
        } catch (e) {
          console.error("[Buzz] recv handler threw:", name, e);
        }
      }
    });
  };
}

export { lobbyLinkOf, sign, verify, newMsgId };
export {
  joinChatRoom,
  leaveChatRoom,
  listJoinedRooms,
  getJoinedRoom,
  type JoinedRoomEntry,
} from "./room-transport.ts";
import { YoreError } from "../../../std/errors.ts";
