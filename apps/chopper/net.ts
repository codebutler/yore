// Chopper P2P transport. Mirrors apps/doom/net.js. Two phases:
//   1. Lobby: discover other players and open matches via presence +
//      match-announce broadcasts.
//   2. Match: per-match room where the host runs the sim and broadcasts
//      `state` snapshots; the joiner sends `input` packets.
//
// Surface (used by lobby.js + game wiring in Task 27):
//   joinLobby() / leaveLobby() / getLobbySnapshot()
//   hostMatch() / joinMatch(matchId) / leaveMatch() / getMatch()
//   sendState(payload) / sendInput(payload)
//   onState(fn) / onInput(fn) / onPeerJoined(fn) / onPeerLeft(fn)
//
// Listener subscriptions (onState/onInput/onPeerJoined/onPeerLeft) hang
// off the active match record. If leaveMatch() is called the listener
// sets are dropped — by design. Callers wire listeners AFTER the match
// has been established (same contract as apps/doom/net.js).

import { join, type Announcement, type Room, type RoomChannel } from "../../sdk/net/rooms.ts";
import { currentIdentity } from "../../sdk/system/identity.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";

const APP_ID = "yore-chopper";
const LOBBY_ROOM = "yore-chopper-lobby";
const MATCH_ROOM_PREFIX = "yore-chopper-match-";

// Host → lobby match-announce broadcast payload. Received over the wire
// from an unverified peer, so fields are optional until validated.
type MatchAnnouncePayload = {
  matchId?: string;
  hostPubkey?: string | null;
  label?: string;
  ts?: number;
};
type LobbyMatchEntry = {
  matchId: string;
  hostPeerId: string;
  hostPubkey?: string | null;
  label?: string;
  ts: number;
};

// Lobby presence payload (peer roster). Same "optional until validated"
// posture as MatchAnnouncePayload.
type LobbyPresencePayload = {
  pubkey?: string;
  screenName?: string | null;
  inMatch?: boolean;
  ts?: number;
};
type LobbyPeerEntry = {
  peerId: string;
  pubkey: string;
  screenName?: string | null;
  inMatch?: boolean;
  ts?: number;
};

// Joiner → host input packet.
type InputPayload = {
  rematch?: boolean;
  aimX?: number;
  aimY?: number;
  firing?: boolean;
  bombing?: boolean;
};

type MatchListeners = {
  state: Set<(p: unknown, peerId?: string) => void>;
  input: Set<(p: unknown, peerId?: string) => void>;
  peerJoined: Set<(id: string) => void>;
  peerLeft: Set<(id: string) => void>;
};

let lobby: {
  room: Room;
  matchChannel: RoomChannel;
  peers: Map<string, LobbyPeerEntry>;
  matches: Map<string, LobbyMatchEntry>;
  presence: Announcement | null;
  matchAnnouncer: Announcement | null;
  _cull: ReturnType<typeof setInterval> | null;
} | null = null;
let match: {
  matchId: string;
  room: Room;
  role: "host" | "joiner";
  states: RoomChannel;
  inputs: RoomChannel;
  peerId: string | null;
  listeners: MatchListeners;
} | null = null;

// ── Lobby ──────────────────────────────────────────────────────────────

export async function joinLobby() {
  if (lobby) return lobby;
  const room = await join(LOBBY_ROOM, { app: APP_ID });

  // 'match' channel: heard here; hosts announce on it via
  // startMatchAnnounce() when entering host mode.
  const matchChannel = room.channel("match");

  lobby = {
    room,
    matchChannel,
    peers: new Map(),
    matches: new Map(),
    presence: null,
    matchAnnouncer: null,
    _cull: null,
  };
  const lobbyRef = lobby;

  matchChannel.onMessage(({ from, data }) => {
    const p = data as MatchAnnouncePayload | null;
    if (!p || typeof p !== "object" || !p.matchId) return;
    lobbyRef.matches.set(p.matchId, {
      ...p,
      matchId: p.matchId,
      hostPeerId: from,
      ts: Date.now(),
    });
  });

  // Each side announces who it is on 'presence' (to each peer as it comes
  // in, and on a heartbeat) and hears the others' there.
  const presence = room.channel("presence");
  presence.onMessage(({ from, data }) => {
    const p = data as LobbyPresencePayload | null;
    if (!p || typeof p !== "object" || !p.pubkey) return;
    lobbyRef.peers.set(from, { ...p, pubkey: p.pubkey, peerId: from });
  });
  lobby.presence = presence.announce(presenceValue());

  room.onLeave((id) => lobbyRef.peers.delete(id));

  // Cull stale match announces. The host re-announces every 3s; anything
  // older than 10s means the host dropped (closed window, lost network).
  lobby._cull = setInterval(() => {
    if (!lobby) return;
    const cutoff = Date.now() - 10_000;
    for (const [id, m] of lobby.matches) if (m.ts < cutoff) lobby.matches.delete(id);
  }, 2000);

  return lobby;
}

/** Who this player is, for the lobby (null until the identity loads). */
function presenceValue(): LobbyPresencePayload | null {
  const id = currentIdentity();
  if (!id) return null;
  return {
    pubkey: id.pubkey,
    screenName: id.screenName,
    inMatch: match != null,
    ts: Date.now(),
  };
}

/** Tells the lobby at once that this player went in or out of a match. */
function refreshPresence() {
  lobby?.presence?.update(presenceValue());
}

export function leaveLobby() {
  if (!lobby) return;
  if (lobby._cull) {
    clearInterval(lobby._cull);
    lobby._cull = null;
  }
  if (lobby.matchAnnouncer) {
    lobby.matchAnnouncer.stop();
    lobby.matchAnnouncer = null;
  }
  if (lobby.presence) {
    lobby.presence.stop();
    lobby.presence = null;
  }
  lobby.room.leave();
  lobby = null;
}

export function getLobbySnapshot() {
  if (!lobby) return { peers: [], matches: [] };
  return {
    peers: [...lobby.peers.values()],
    matches: [...lobby.matches.values()],
  };
}

// ── Match ──────────────────────────────────────────────────────────────

// beginMatch always assigns the module `match`, but the flow isn't visible
// to the checker across the call — capture + guard so callers get a
// non-null match without optional-chaining every field.
function currentMatch() {
  const m = match;
  if (!m) throw new Error("chopper: match not initialized");
  return m;
}

export async function hostMatch() {
  await joinLobby();
  const matchId = randomId(8);
  await beginMatch(matchId, /* asHost */ true);
  startMatchAnnounce(matchId);
  return currentMatch();
}

export async function joinMatch(matchId: string) {
  await joinLobby();
  await beginMatch(matchId, /* asHost */ false);
  return currentMatch();
}

async function beginMatch(matchId: string, asHost: boolean) {
  if (match) leaveMatch();
  const room = await join(MATCH_ROOM_PREFIX + matchId, { app: APP_ID });

  // Channel names are short tags transmitted with every payload.
  // 'inpt' = joiner → host input packets, 'stte' = host → joiner state
  // snapshots.
  const inputs = room.channel("inpt");
  const states = room.channel("stte");

  match = {
    matchId,
    room,
    role: asHost ? "host" : "joiner",
    inputs,
    states,
    peerId: null,
    listeners: {
      state: new Set(),
      input: new Set(),
      peerJoined: new Set(),
      peerLeft: new Set(),
    },
  };
  refreshPresence();

  states.onMessage(({ from, data }) => {
    if (!match) return;
    for (const fn of match.listeners.state) fn(data, from);
  });
  inputs.onMessage(({ from, data }) => {
    if (!match) return;
    for (const fn of match.listeners.input) fn(data, from);
  });
  room.onJoin((id) => {
    if (!match) return;
    match.peerId = id;
    for (const fn of match.listeners.peerJoined) fn(id);
  });
  room.onLeave((id) => {
    if (!match) return;
    if (match.peerId === id) {
      for (const fn of match.listeners.peerLeft) fn(id);
    }
  });
}

export function leaveMatch() {
  if (!match) return;
  stopMatchAnnounce();
  match.room.leave();
  match = null;
  refreshPresence();
}

export function getMatch() {
  return match;
}

// A snapshot is the game's plain-data state (game.ts serialize()).
export function sendState(payload: unknown) {
  match?.states.send(payload as JsonValue);
}
export function sendInput(payload: InputPayload) {
  match?.inputs.send(payload);
}

// Listener subscribe helpers. Returns an unsubscribe fn. If leaveMatch()
// is called between subscribe and the fn firing, the listener is lost
// along with the match — caller subscribes AFTER the match exists.
export function onState(fn: (snap: unknown) => void) {
  match?.listeners.state.add(fn);
  return () => match?.listeners.state.delete(fn);
}
export function onInput(fn: (p: unknown) => void) {
  match?.listeners.input.add(fn);
  return () => match?.listeners.input.delete(fn);
}
export function onPeerJoined(fn: () => Promise<void>) {
  match?.listeners.peerJoined.add(fn);
  return () => match?.listeners.peerJoined.delete(fn);
}
export function onPeerLeft(fn: () => void) {
  match?.listeners.peerLeft.add(fn);
  return () => match?.listeners.peerLeft.delete(fn);
}

// ── Match announce ─────────────────────────────────────────────────────
//
// Hosts announce their match into the lobby room so the joiner's
// getLobbySnapshot() picks it up: to each peer as it comes in, and every
// 3s, which is fresh enough for the lobby UI's 500ms poll.

function startMatchAnnounce(matchId: string) {
  if (!lobby) return;
  stopMatchAnnounce();
  const id = currentIdentity();
  const announce: MatchAnnouncePayload = {
    matchId,
    hostPubkey: id?.pubkey || null,
    label: id?.screenName ? id.screenName + "'s game" : "Chopper match",
    ts: Date.now(),
  };
  lobby.matchAnnouncer = lobby.matchChannel.announce(announce, { heartbeatMs: 3000 });
}

function stopMatchAnnounce() {
  if (lobby?.matchAnnouncer) {
    lobby.matchAnnouncer.stop();
    lobby.matchAnnouncer = null;
  }
}

// ── Helpers ────────────────────────────────────────────────────────────

// Match ID generator. Excludes visually ambiguous characters (1/l, 0/o)
// so a user reading the ID off a screen can transcribe it reliably.
function randomId(len: number) {
  const a = "abcdefghijkmnpqrstuvwxyz23456789";
  let s = "";
  for (let i = 0; i < len; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}
