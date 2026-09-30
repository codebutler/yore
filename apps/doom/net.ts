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
//   2. Per match, one peer is elected "router" (lowest pubkey wins).
//      The router maintains a `UID → Trystero peerId` table and does
//      the dispatch doom-workers would normally do.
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

import { ensureOnline } from "../../sdk/system/yorenet.ts";
import { getTrystero } from "../../sdk/system/yorenet/trystero.ts";
import { installPresenceProtocol } from "../../sdk/system/presence/internal/protocol.ts";
import { currentIdentity } from "../../sdk/system/identity.ts";
import { syncBuzzRoom } from "./buzz-bridge.ts";

const APP_ID = "yore-doom";
const LOBBY_ROOM = "yore-doom-lobby";
const MATCH_ROOM_PREFIX = "yore-doom-match-";
// Stub URL chocolate-doom is launched with (see index.js -wss flag).
// The polyfill ONLY intercepts WebSocket constructions to this exact
// URL; anything else (e.g. Trystero's BitTorrent tracker connections)
// passes through to the real WebSocket. Without this gate, Trystero
// itself can't talk to its trackers because our polyfill swallows the
// JSON announces it tries to send.
const DOOM_WSS_URL = "ws://router/";

// ── State ──────────────────────────────────────────────────────────────

// Loose structural shape of the Trystero room + its action pairs — this
// module only ever calls these members, so a narrow local interface (rather
// than importing Trystero's full types) is the right level of typing here
// (same convention as apps/beacon/service/net.ts, apps/chirp/service/net.ts, sdk/system/mail/internal/net.ts).
type DoomAction<T = unknown> = [
  (data: T, peerId?: string) => void,
  (fn: (data: T, peerId: string) => void) => void,
];
interface DoomRoom {
  onPeerJoin: (fn: (peerId: string) => void) => void;
  onPeerLeave: (fn: (peerId: string) => void) => void;
  leave: () => void;
  makeAction: <T = unknown>(name: string) => DoomAction<T>;
}

// Wire payloads for the lobby's presence + match-announce actions.
interface PresencePayload {
  pubkey: string;
  screenName: string;
  inMatch: boolean;
  ts: number;
}
interface MatchAnnouncePayload {
  matchId: string;
  hostPubkey: string | null;
  label: string;
  currentPlayers: number;
  maxPlayers: number;
  ts: number;
}

interface LobbyState {
  room: DoomRoom;
  matches: Map<string, MatchAnnouncePayload & { hostPeerId: string }>;
  presence: { stop: () => void } | null;
  peers: Map<string, PresencePayload & { peerId: string }>;
}

interface MatchState {
  matchId: string;
  room: DoomRoom;
  actions: { sendPacket: (bytes: Uint8Array<ArrayBufferLike>, peerId?: string) => void };
  role: "router" | "client";
  routerPubkey: string | null;
  routerPeerId: string | null;
  uidMap: Map<number, string>;
  localUid: number | null;
  localWs: DoomWebSocket | null;
  debug: boolean;
}

let lobby: LobbyState | null = null; // { room, actions, peers: Map<peerId,{pubkey,screenName,ts}>, listeners }
let match: MatchState | null = null; // { room, actions, role, uidMap, localWs, ... }
let installed = false;

// ── WebSocket polyfill ─────────────────────────────────────────────────

const realWebSocket = globalThis.WebSocket;

// Constructor proxy: chocolate-doom URLs go to our shim; everything
// else (Trystero trackers, anything the app does) falls through to the
// browser's native WebSocket. installPolyfill() swaps globalThis.WebSocket
// for this proxy.
function WebSocketProxy(url: string | URL, protocols: string | string[]) {
  if (url === DOOM_WSS_URL) return new DoomWebSocket(url, protocols);
  return new realWebSocket(url, protocols);
}
WebSocketProxy.prototype = realWebSocket.prototype;
WebSocketProxy.CONNECTING = realWebSocket.CONNECTING;
WebSocketProxy.OPEN = realWebSocket.OPEN;
WebSocketProxy.CLOSING = realWebSocket.CLOSING;
WebSocketProxy.CLOSED = realWebSocket.CLOSED;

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
  _deliver(bytes: Uint8Array<ArrayBufferLike>) {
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

export function installPolyfill() {
  if (installed) return;
  installed = true;
  globalThis.WebSocket = WebSocketProxy as unknown as typeof WebSocket;
  console.log("[doom-net] WebSocket polyfill installed (gated to", DOOM_WSS_URL + ")");
}

export function uninstallPolyfill() {
  if (!installed) return;
  installed = false;
  globalThis.WebSocket = realWebSocket;
}

// ── Routing logic ──────────────────────────────────────────────────────

// Outbound from the local wasm. Either we ARE the router (loop through
// our dispatch fn) or we forward the raw `[to][from][payload]` envelope
// to the router peer over Trystero.
function routeOutbound(bytes: Uint8Array<ArrayBufferLike>) {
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
    if (match.routerPeerId) {
      match.actions.sendPacket(bytes, match.routerPeerId);
    } else {
      console.warn("[doom-net] no router peer yet; dropping outbound packet");
    }
  }
}

// Router-side dispatch: decide who gets a packet and in what shape.
function routerDispatch(toIp: number, fromIp: number, payload: Uint8Array<ArrayBufferLike>) {
  if (!match) return;
  const envelope = new Uint8Array(4 + payload.length);
  writeU32LE(envelope, 0, fromIp);
  envelope.set(payload, 4);

  if (toIp === 0) {
    // Broadcast — local wasm + every Trystero peer.
    deliverLocal(envelope);
    match.actions.sendPacket(envelope);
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
    match.actions.sendPacket(envelope, peerId);
  } else {
    // Don't know this UID yet — drop. chocolate-doom has retry logic
    // for connect handshakes so this is recoverable.
    if (match.debug) console.log("[doom-net] router drop, unknown UID", toIp);
  }
}

function deliverLocal(envelope: Uint8Array<ArrayBufferLike>) {
  if (match?.localWs) match.localWs._deliver(envelope);
}

// ── Trystero match session ─────────────────────────────────────────────

export async function hostMatch(matchId: string) {
  installPolyfill();
  await beginMatch(matchId, /* asRouter */ true);
  // Hosts must also join yore-doom-lobby and broadcast a matchAnnounce
  // so Join peers' scan can see the match. Without this, the lobby
  // matches map stays empty even though the match room exists.
  await joinLobby();
  startAnnouncingMatch(matchId);
  syncBuzzRoom("in-match");
  return match;
}

export async function joinMatch(matchId: string, routerPubkey?: string | null) {
  installPolyfill();
  await beginMatch(matchId, /* asRouter */ false, routerPubkey);
  syncBuzzRoom("in-match");
  return match;
}

async function beginMatch(matchId: string, asRouter: boolean, routerPubkey: string | null = null) {
  if (match) await leaveMatch();

  await ensureOnline();
  const trystero = getTrystero();
  const room: DoomRoom = trystero.joinRoom(
    { appId: APP_ID },
    MATCH_ROOM_PREFIX + matchId,
  ) as unknown as DoomRoom;

  const [sendPacket, recvPacket] = room.makeAction<Uint8Array<ArrayBufferLike> | ArrayBuffer>("p");

  match = {
    matchId,
    room,
    actions: { sendPacket },
    role: asRouter ? "router" : "client",
    routerPubkey, // who we expect to be the router (clients only)
    routerPeerId: null, // Trystero peerId of router (clients only)
    uidMap: new Map(), // UID → Trystero peerId. UID 1 lives on router.
    localUid: asRouter ? 1 : null,
    localWs: null,
    debug: false,
  };

  recvPacket((bytes, peerId) => {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (asRouter) {
      // Incoming `[to][from][payload]` envelope from a client.
      if (data.length < 8) return;
      const toIp = readU32LE(data, 0);
      const fromIp = readU32LE(data, 4);
      const payload = data.subarray(8);
      if (fromIp !== 0) match!.uidMap.set(fromIp, peerId);
      routerDispatch(toIp, fromIp, payload);
    } else {
      // We're a client. Bytes are already `[from][payload]` — only the
      // router talks to us, so peerId === routerPeerId. Hand to wasm.
      deliverLocal(data);
    }
  });

  // Track who's in the room. For clients, the router is whichever peer's
  // pubkey matches routerPubkey (announced ahead of time via the lobby).
  // For routers, every peer is a client to learn UIDs for.
  room.onPeerJoin((id) => {
    console.log("[doom-net] peer joined match:", id);
    if (!asRouter && !match!.routerPeerId) {
      // Simplification for first cut: assume the first peer we see IS
      // the router. Phase D will improve this by passing pubkey + doing
      // the proper election.
      match!.routerPeerId = id;
    }
  });
  room.onPeerLeave((id) => {
    console.log("[doom-net] peer left match:", id);
    if (!asRouter && id === match!.routerPeerId) {
      console.warn("[doom-net] router peer left; match is dead");
    }
    for (const [uid, mappedPeer] of match!.uidMap) {
      if (mappedPeer === id) match!.uidMap.delete(uid);
    }
  });

  console.log("[doom-net] match started as", match.role, "in room", MATCH_ROOM_PREFIX + matchId);
  return match;
}

export async function leaveMatch() {
  if (!match) return;
  stopAnnouncingMatch();
  try {
    match.room.leave();
  } catch {}
  if (match.localWs) match.localWs.close(1000, "match ended");
  match = null;
}

// Host-side match-announce broadcast. The Join peer's lobby polling
// reads the matches map populated by these announces. Driven by the
// shared presence protocol — targeted hello on each peer-join,
// retries, plus heartbeat — installed only while we're hosting.
let matchAnnouncer: { stop: () => void } | null = null;
function startAnnouncingMatch(matchId: string) {
  stopAnnouncingMatch();
  if (!lobby) return;
  matchAnnouncer = installPresenceProtocol(lobby.room, {
    action: "match",
    // 3s heartbeat matches the cadence the lobby-side scan poll uses
    // for the matches list (every 500ms). 3s is plenty fresh.
    heartbeatMs: 3000,
    build: () => {
      if (!match) return null;
      const id = currentIdentity();
      return {
        matchId,
        hostPubkey: id?.pubkey || null,
        label: id?.screenName ? id.screenName + "'s game" : "DOOM match",
        currentPlayers: 1,
        maxPlayers: 4,
        ts: Date.now(),
      };
    },
  });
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
  await ensureOnline();
  const trystero = getTrystero();
  const room: DoomRoom = trystero.joinRoom({ appId: APP_ID }, LOBBY_ROOM) as unknown as DoomRoom;

  // 'match' action: recv only here; the host installs its own sender
  // via startAnnouncingMatch when entering host mode.
  const [, recvMatchAnnounce] = room.makeAction<unknown>("match");

  lobby = {
    room,
    peers: new Map(),
    matches: new Map(),
    presence: null, // set below
  };

  recvMatchAnnounce((payload, peerId) => {
    const p = payload as Partial<MatchAnnouncePayload> | null | undefined;
    if (!p || typeof p !== "object" || !p.matchId) return;
    lobby!.matches.set(p.matchId, { ...(p as MatchAnnouncePayload), hostPeerId: peerId });
  });

  // Shared presence protocol owns the 'presence' action + the targeted-
  // on-join / retry / heartbeat cadence. recv is wired here.
  lobby.presence = installPresenceProtocol(room, {
    action: "presence",
    build: () => {
      const id = currentIdentity();
      if (!id) return null;
      return {
        pubkey: id.pubkey,
        screenName: id.screenName,
        inMatch: match != null,
        ts: Date.now(),
      };
    },
    recv: (payload: unknown, peerId: string) => {
      if (!payload || typeof payload !== "object") return;
      lobby!.peers.set(peerId, { ...(payload as PresencePayload), peerId });
    },
  });

  room.onPeerLeave((id) => lobby!.peers.delete(id));

  syncBuzzRoom("in-lobby");
  return lobby;
}

export async function leaveLobby() {
  if (!lobby) return;
  if (lobby.presence) {
    lobby.presence.stop();
    lobby.presence = null;
  }
  try {
    lobby.room.leave();
  } catch {}
  lobby = null;
  syncBuzzRoom("idle");
}

export function getLobby() {
  return lobby;
}

// ── Helpers ────────────────────────────────────────────────────────────

function readU32LE(bytes: Uint8Array<ArrayBufferLike>, offset: number) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}
function writeU32LE(bytes: Uint8Array<ArrayBufferLike>, offset: number, value: number) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}
