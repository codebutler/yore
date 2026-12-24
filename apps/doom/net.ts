import { promiseFrom } from "../../sdk/std/promise.ts";
// P2P bridge for chocolate-doom's net_websockets transport. The vendored
// wasm (cloudflare/doom-wasm) expects a doom-workers relay that routes
// packets between players by 32-bit UID. We don't run that relay — we
// have Trystero. So:
//
//   1. Install a `globalThis.WebSocket` polyfill BEFORE bootEngine loads
//      doom.js. emscripten_websocket_new() ultimately calls
//      `new WebSocket(url, protocols)` from JS; our shim catches that.
//      Off-thread note (#280): the engine runs on a worker pthread now,
//      but emscripten's websocket library already proxies
//      _emscripten_websocket_new / _send_binary to the MAIN thread (and
//      routes callbacks back to the calling thread), so `new WebSocket`
//      runs on main where this polyfill lives — no extra plumbing needed.
//      (Trystero/WebRTC can't run in the sandbox, so this path is verified
//      on the PR preview deploy, not in headless tests.)
//   2. Per match, the host is the "router". It maintains a
//      `UID → Trystero peerId` table and does the dispatch doom-workers
//      would normally do. The lobby lists a match once its host has proven
//      the key it goes by, and in the match a client's router is the peer
//      that proves that same key (sdk/net/peer-keys.ts).
//   3. All peers (router included) install the same polyfill; the
//      router's WebSocket loops packets through the in-memory routing
//      function; client peers' WebSocket bridges to Trystero, sending
//      everything to the router for forwarding.
//
// Wire format (from cloudflare/doom-wasm src/net_websockets.c):
//   Outbound from wasm:   [4-byte to-ip][4-byte from-ip][N-byte payload]
//   Inbound to wasm:      [4-byte from-ip][N-byte payload]
// "to" is stripped by the relay before delivery — the client only sees
// who the packet's from and what it contains. UID 1 = the chocolate-
// doom server. UID 0 = broadcast.

import {
  join,
  type Announcement,
  type ByteChannel,
  type Room,
  type RoomChannel,
} from "../../sdk/net/rooms.ts";
import { peerKeys, type PeerKeys } from "../../sdk/net/peer-keys.ts";
import { shownName } from "../../sdk/std/shown-name.ts";
import { currentIdentity, publicIdentity } from "../../sdk/system/identity.ts";
import { syncBuzzRoom } from "./buzz-bridge.ts";
import type { WorkerSocket } from "../../sdk/lib/worker-websocket.ts";

const APP_ID = "yore-doom";
const LOBBY_ROOM = "yore-doom-lobby";
const MATCH_ROOM_PREFIX = "yore-doom-match-";
// Stub URL chocolate-doom is launched with (see index.js -wss flag).
// The polyfill ONLY intercepts WebSocket constructions to this exact
// URL; anything else (e.g. Trystero's BitTorrent tracker connections)
// passes through to the real WebSocket. Without this gate, Trystero
// itself can't talk to its trackers because our polyfill swallows the
// JSON announces it tries to send.
export const DOOM_WSS_URL = "ws://router/";

// ── State ──────────────────────────────────────────────────────────────

// Wire payloads for the lobby's presence + match-announce actions.
type PresencePayload = {
  pubkey: string;
  screenName: string | null;
  inMatch: boolean;
  ts: number;
};
type MatchAnnouncePayload = {
  matchId: string;
  hostPubkey: string | null;
  label: string;
  currentPlayers: number;
  maxPlayers: number;
  ts: number;
};

/** A match as the Join list shows it. */
export interface ListedMatch {
  matchId: string;
  hostPubkey: string;
  hostPeerId: string;
  label: string;
  currentPlayers: number | null;
  maxPlayers: number | null;
  /** Why it cannot be joined: its host has not proven who it is. "" when it has. */
  unproven: string;
}

interface LobbyState {
  room: Room;
  matchChannel: RoomChannel;
  /** The match each peer says it hosts, by peer id. */
  matches: Map<string, Omit<ListedMatch, "unproven">>;
  /** The matches to show: a host still proving itself is not among them. */
  listed(): ListedMatch[];
  presence: Announcement | null;
  peers: Map<string, PresencePayload & { peerId: string }>;
}

interface MatchState {
  matchId: string;
  room: Room;
  packets: ByteChannel;
  keys: PeerKeys;
  role: "router" | "client";
  routerPubkey: string | null;
  /** The computer that listed the match: the host may have others. */
  hostPeerId: string | null;
  routerPeerId: string | null;
  uidMap: Map<number, string>;
  localUid: number | null;
  localWs: DoomWebSocket | null;
  debug: boolean;
}

let lobby: LobbyState | null = null; // { room, actions, peers: Map<peerId,{pubkey,screenName,ts}>, listeners }
let match: MatchState | null = null; // { room, actions, role, uidMap, localWs, ... }

// ── Game socket ───────────────────────────────────────────────────────
// chocolate-doom opens its -wss URL from the engine worker; the worker's
// socket bridge asks createGameSocket for each one, so match traffic goes
// over the YoreNet room below and nothing else is reachable.

class DoomWebSocket extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  protocol: string;
  binaryType: string;
  bufferedAmount: number;
  extensions: string;
  readyState: number;
  [key: string]: unknown;

  constructor(url: string, _protocols: string | string[]) {
    super();
    this.url = url;
    this.protocol = "";
    this.binaryType = "arraybuffer";
    this.bufferedAmount = 0;
    this.extensions = "";
    this.readyState = DoomWebSocket.CONNECTING;

    // chocolate-doom's net_websockets.c spins on `readyState === 0` for
    // up to 6 seconds. We have to flip to OPEN promptly. Doing it in a
    // microtask matches real WebSocket behavior (which is also async
    // open) so any synchronous code immediately after `new WebSocket()`
    // doesn't race with our event.
    queueMicrotask(() => {
      if (match) match.localWs = this;
      this.readyState = DoomWebSocket.OPEN;
      this._fire("open", {});
    });
  }

  send(data: ArrayBuffer | ArrayBufferView | string) {
    if (this.readyState !== DoomWebSocket.OPEN) {
      console.warn("[doom-ws] send() before OPEN; dropping");
      return;
    }
    // chocolate-doom only ever sends binary frames. Coerce to Uint8Array.
    let bytes;
    if (data instanceof Uint8Array) bytes = data;
    else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else if (ArrayBuffer.isView(data))
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else {
      console.warn("[doom-ws] send() with non-binary data; dropping");
      return;
    }

    if (!match) return; // no active match; packets evaporate
    routeOutbound(bytes);
  }

  close(code?: number, reason?: string) {
    if (this.readyState === DoomWebSocket.CLOSED) return;
    this.readyState = DoomWebSocket.CLOSED;
    this._fire("close", { code: code ?? 1000, reason: reason ?? "", wasClean: true });
  }

  // Internal: deliver a `[from-ip][payload]` envelope to chocolate-doom.
  _deliver(bytes: Uint8Array) {
    if (this.readyState !== DoomWebSocket.OPEN) return;
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    this._fire("message", { data: buffer });
  }

  _fire(type: string, init: MessageEventInit<unknown> | CloseEventInit) {
    let ev;
    if (type === "message") ev = new MessageEvent("message", init);
    else if (type === "close") ev = new CloseEvent("close", init);
    else ev = new Event(type);
    this.dispatchEvent(ev);
    const handler = this["on" + type];
    if (typeof handler === "function") handler.call(this, ev);
  }
}

/** The engine worker's socket factory: chocolate-doom's -wss URL is the match. */
export function createGameSocket(url: string, protocols?: string | string[]): WorkerSocket {
  if (url !== DOOM_WSS_URL) throw new Error(`DOOM may only open its match socket, not ${url}`);
  return new DoomWebSocket(url, protocols ?? []) as unknown as WorkerSocket;
}

// ── Routing logic ──────────────────────────────────────────────────────

// Outbound from the local wasm. Either we ARE the router (loop through
// our dispatch fn) or we forward the raw `[to][from][payload]` envelope
// to the router peer over Trystero.
function routeOutbound(bytes: Uint8Array) {
  if (!match || bytes.length < 8) return;
  const toIp = readU32LE(bytes, 0);
  const fromIp = readU32LE(bytes, 4);
  const payload = bytes.subarray(8);

  // Remember our local UID — needed so the router can treat our wasm's
  // packets-to-self correctly when we're the router-and-server.
  if (fromIp !== 0 && match.localUid == null) match.localUid = fromIp;

  if (match.role === "router") {
    routerDispatch(toIp, fromIp, payload);
  } else {
    const router = routerOf(match);
    if (router) {
      match.packets.send(bytes, router);
    } else {
      console.warn("[doom-net] no router peer yet; dropping outbound packet");
    }
  }
}

/** A client's router: the peer that proved the host's key and still has that
 *  proof, or, where no key is known, the first one that was there. */
function routerOf(session: MatchState): string | null {
  const { routerPeerId, routerPubkey, keys } = session;
  if (routerPeerId === null || routerPubkey === null) return routerPeerId;
  return keys.keyOf(routerPeerId) === routerPubkey ? routerPeerId : null;
}

// Router-side dispatch: decide who gets a packet and in what shape.
function routerDispatch(toIp: number, fromIp: number, payload: Uint8Array) {
  if (!match) return;
  const envelope = new Uint8Array(4 + payload.length);
  writeU32LE(envelope, 0, fromIp);
  envelope.set(payload, 4);

  if (toIp === 0) {
    // Broadcast — local wasm + every Trystero peer.
    deliverLocal(envelope);
    match.packets.send(envelope);
    return;
  }

  // UID 1 is always the chocolate-doom server, which lives on the router
  // peer. Local UID matches when the wasm sends to itself (rare). Either
  // way: deliver locally.
  if (toIp === 1 || toIp === match.localUid) {
    deliverLocal(envelope);
    return;
  }

  const peerId = match.uidMap.get(toIp);
  if (peerId) {
    match.packets.send(envelope, peerId);
  } else {
    // Don't know this UID yet — drop. chocolate-doom has retry logic
    // for connect handshakes so this is recoverable.
    if (match.debug) console.log("[doom-net] router drop, unknown UID", toIp);
  }
}

function deliverLocal(envelope: Uint8Array) {
  if (match?.localWs) match.localWs._deliver(envelope);
}

// ── Match session ─────────────────────────────────────────────

export async function hostMatch(matchId: string) {
  await beginMatch(matchId, /* asRouter */ true);
  // Hosts must also join yore-doom-lobby and broadcast a matchAnnounce
  // so Join peers' scan can see the match. Without this, the lobby
  // matches map stays empty even though the match room exists.
  await joinLobby();
  // A match is announced under the key its host proves.
  startAnnouncingMatch(matchId, await publicIdentity());
  // syncBuzzRoom catches the entire best-effort presence operation internally.
  // oxlint-disable-next-line typescript/no-floating-promises
  syncBuzzRoom("in-match");
  return match;
}

export async function joinMatch(
  matchId: string,
  routerPubkey?: string | null,
  hostPeerId?: string | null,
) {
  await beginMatch(matchId, /* asRouter */ false, routerPubkey, hostPeerId);
  // syncBuzzRoom catches the entire best-effort presence operation internally.
  // oxlint-disable-next-line typescript/no-floating-promises
  syncBuzzRoom("in-match");
  return match;
}

async function beginMatch(
  matchId: string,
  asRouter: boolean,
  routerPubkey: string | null = null,
  hostPeerId: string | null = null,
) {
  if (match) await leaveMatch();

  const room = await join(MATCH_ROOM_PREFIX + matchId, { app: APP_ID });
  const packets = room.byteChannel("p");
  const keys = peerKeys(room);

  const session: MatchState = {
    matchId,
    room,
    packets,
    keys,
    role: asRouter ? "router" : "client",
    routerPubkey, // who we expect to be the router (clients only)
    hostPeerId,
    routerPeerId: null, // peer id of the router (clients only)
    uidMap: new Map(), // UID → peer id. UID 1 lives on router.
    localUid: asRouter ? 1 : null,
    localWs: null,
    debug: false,
  };
  match = session;

  packets.onMessage(({ from: peerId, bytes: data }) => {
    if (match !== session) return;
    if (asRouter) {
      // Incoming `[to][from][payload]` envelope from a client.
      if (data.length < 8) return;
      const toIp = readU32LE(data, 0);
      const fromIp = readU32LE(data, 4);
      const payload = data.subarray(8);
      // A UID is the peer's that used it first, and the router's own are nobody else's.
      if (fromIp === 1 || (fromIp !== 0 && fromIp === session.localUid)) return;
      if ((session.uidMap.get(fromIp) ?? peerId) !== peerId) return;
      if (fromIp !== 0) session.uidMap.set(fromIp, peerId);
      routerDispatch(toIp, fromIp, payload);
    } else {
      // We're a client. Bytes are already `[from][payload]`, and only the
      // router talks to us. Hand to wasm.
      if (peerId === routerOf(session)) deliverLocal(data);
    }
  });

  // Track who's in the room. For clients, the router is whichever peer
  // proves routerPubkey (announced ahead of time via the lobby); without one,
  // the first peer there. For routers, every peer is a client to learn UIDs for.
  const considerRouter = (id: string) => {
    if (asRouter || match !== session || id === room.peerId) return;
    if (routerPubkey === null) session.routerPeerId ??= id;
    else if (
      keys.keyOf(id) === routerPubkey &&
      // The host may be in its own match with a second computer, as a player.
      (id === hostPeerId || routerOf(session) === null)
    )
      session.routerPeerId = id;
  };
  const meet = (id: string) => {
    if (!asRouter && routerPubkey !== null) keys.ask(id, routerPubkey);
    considerRouter(id);
  };
  keys.onChange(considerRouter);
  for (const id of room.peers()) meet(id);
  room.onJoin((id) => {
    if (match !== session) return;
    console.log("[doom-net] peer joined match:", id);
    meet(id);
  });
  room.onLeave((id) => {
    if (match !== session) return;
    console.log("[doom-net] peer left match:", id);
    if (!asRouter && id === session.routerPeerId) {
      console.warn("[doom-net] router peer left; match is dead");
      session.routerPeerId = null;
    }
    for (const [uid, mappedPeer] of session.uidMap) {
      if (mappedPeer === id) session.uidMap.delete(uid);
    }
  });

  refreshPresence();
  console.log("[doom-net] match started as", match.role, "in room", MATCH_ROOM_PREFIX + matchId);
  return match;
}

export function leaveMatch() {
  return promiseFrom(() => {
    if (!match) return;
    stopAnnouncingMatch();
    match.room.leave();
    if (match.localWs) match.localWs.close(1000, "match ended");
    match = null;
    refreshPresence();
  });
}

// Host-side match announce. The Join peer's lobby polling reads the
// matches map these fill: a hello to each peer as it comes in, then a
// heartbeat, only while we're hosting. 3s matches the cadence the
// lobby-side scan poll uses for the matches list (every 500ms).
let matchAnnouncer: Announcement | null = null;
function startAnnouncingMatch(matchId: string, id: { pubkey: string; screenName: string | null }) {
  stopAnnouncingMatch();
  if (!lobby || match?.matchId !== matchId) return;
  const announce: MatchAnnouncePayload = {
    matchId,
    hostPubkey: id.pubkey,
    label: id.screenName ? id.screenName + "'s game" : "DOOM match",
    currentPlayers: 1,
    maxPlayers: 4,
    ts: Date.now(),
  };
  matchAnnouncer = lobby.matchChannel.announce(announce, { heartbeatMs: 3000 });
}
function stopAnnouncingMatch() {
  if (matchAnnouncer) {
    matchAnnouncer.stop();
    matchAnnouncer = null;
  }
}

export function getMatch() {
  return match;
}
export function isInMatch() {
  return match != null;
}

// ── Lobby (peer discovery — Phase D will build the UI on top) ─────────

export async function joinLobby() {
  if (lobby) return lobby;
  const room = await join(LOBBY_ROOM, { app: APP_ID });

  // 'match' channel: heard here; the host announces on it via
  // startAnnouncingMatch when entering host mode.
  const matchChannel = room.channel("match");

  const keys = peerKeys(room);

  const session: LobbyState = {
    room,
    matchChannel,
    peers: new Map(),
    matches: new Map(),
    listed() {
      const shown: ListedMatch[] = [];
      for (const [peer, game] of session.matches) {
        const unproven = keys.unproven(peer, game.hostPubkey);
        if (!unproven && keys.keyOf(peer) !== game.hostPubkey) continue;
        // Nobody else's name is shown for a host that has not proven its own.
        shown.push({ ...game, label: unproven ? "DOOM match" : game.label, unproven });
      }
      return shown;
    },
    presence: null, // set below
  };
  lobby = session;

  matchChannel.onMessage(({ from, data }) => {
    if (lobby !== session) return;
    const p = data as Partial<MatchAnnouncePayload> | null;
    if (!p || typeof p !== "object" || typeof p.matchId !== "string" || !p.matchId) return;
    if (typeof p.hostPubkey !== "string" || !p.hostPubkey) return;
    const count = (value: unknown) => (typeof value === "number" ? value : null);
    keys.ask(from, p.hostPubkey);
    session.matches.set(from, {
      matchId: p.matchId,
      hostPubkey: p.hostPubkey,
      hostPeerId: from,
      label: (typeof p.label === "string" && shownName(p.label)) || "DOOM match",
      currentPlayers: count(p.currentPlayers),
      maxPlayers: count(p.maxPlayers),
    });
  });

  // Each side announces who it is on 'presence' and hears the others'.
  const presence = room.channel("presence");
  presence.onMessage(({ from, data }) => {
    if (lobby !== session) return;
    if (!data || typeof data !== "object") return;
    session.peers.set(from, { ...(data as unknown as PresencePayload), peerId: from });
  });
  lobby.presence = presence.announce(presenceValue());

  room.onLeave((id) => {
    if (lobby !== session) return;
    session.matches.delete(id);
    session.peers.delete(id);
  });

  // syncBuzzRoom catches the entire best-effort presence operation internally.
  // oxlint-disable-next-line typescript/no-floating-promises
  syncBuzzRoom("in-lobby");
  return lobby;
}

/** Who this player is, for the lobby (null until the identity loads). */
function presenceValue(): PresencePayload | null {
  const id = currentIdentity();
  if (!id) return null;
  return { pubkey: id.pubkey, screenName: id.screenName, inMatch: match != null, ts: Date.now() };
}

/** Tells the lobby at once that this player went in or out of a match. */
function refreshPresence() {
  lobby?.presence?.update(presenceValue());
}

export function leaveLobby() {
  return promiseFrom(() => {
    if (!lobby) return;
    if (lobby.presence) {
      lobby.presence.stop();
      lobby.presence = null;
    }
    lobby.room.leave();
    lobby = null;
    // syncBuzzRoom catches the entire best-effort presence operation internally.
    // oxlint-disable-next-line typescript/no-floating-promises
    syncBuzzRoom("idle");
  });
}

export function getLobby() {
  return lobby;
}

// ── Helpers ────────────────────────────────────────────────────────────

function readU32LE(bytes: Uint8Array, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset + 4 > bytes.length) {
    throw new RangeError("Reading a 32-bit value outside the packet");
  }
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
}
function writeU32LE(bytes: Uint8Array, offset: number, value: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset + 4 > bytes.length) {
    throw new RangeError("Writing a 32-bit value outside the packet");
  }
  new DataView(bytes.buffer, bytes.byteOffset + offset, 4).setUint32(0, value, true);
}
