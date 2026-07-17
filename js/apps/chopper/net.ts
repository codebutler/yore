// Chopper P2P transport. Mirrors js/apps/doom/net.js. Two phases:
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
// has been established (same contract as js/apps/doom/net.js).

import { ensureOnline, getTrystero } from "../../network/index.js";
import { installPresenceProtocol } from "../../network/presence.js";
import { current as currentIdentity } from "../../identity.js";

const APP_ID = "cb-chopper";
const LOBBY_ROOM = "cb-chopper-lobby";
const MATCH_ROOM_PREFIX = "cb-chopper-match-";

let lobby: {
  matches: any;
  presence: any;
  peers: any;
  _cull: any;
  matchAnnouncer: any;
  room: any;
} | null = null; // { room, peers, matches, presence, matchAnnouncer, _cull }
let match: {
  listeners: any;
  peerId: any;
  room: any;
  sendState: any;
  sendInput: any;
  matchId?: any;
  role?: string;
} | null = null; // { room, matchId, role, sendInput, sendState, listeners, peerId }

// ── Lobby ──────────────────────────────────────────────────────────────

export async function joinLobby() {
  if (lobby) return lobby;
  await ensureOnline();
  const room = getTrystero().joinRoom({ appId: APP_ID }, LOBBY_ROOM);

  // 'match' action: recv only here; hosts install their own sender via
  // startMatchAnnounce() when entering host mode.
  const [, recvMatchAnnounce] = room.makeAction("match");

  lobby = {
    room,
    peers: new Map(),
    matches: new Map(),
    presence: null,
    matchAnnouncer: null,
    _cull: null,
  };
  const lobbyRef = lobby;

  recvMatchAnnounce((p: { matchId: any }, peerId: any) => {
    if (!p || typeof p !== "object" || !p.matchId) return;
    lobbyRef.matches.set(p.matchId, { ...p, hostPeerId: peerId, ts: Date.now() });
  });

  // Shared presence protocol owns the 'presence' action + the targeted-
  // on-join / retry / heartbeat cadence. recv is wired here.
  lobby.presence = installPresenceProtocol(room, {
    action: "presence",
    build: () => {
      const id = currentIdentity();
      if (!id) return null;
      return {
        pubkey: id.signingPubkey,
        screenName: id.screenName,
        inMatch: match != null,
        ts: Date.now(),
      };
    },
    recv: (p: { pubkey: any }, peerId: any) => {
      if (!p || typeof p !== "object" || !p.pubkey) return;
      lobbyRef.peers.set(peerId, { ...p, peerId });
    },
  });

  room.onPeerLeave((id: any) => lobbyRef.peers.delete(id));

  // Cull stale match announces. The host re-announces every 3s via the
  // shared presence protocol; anything older than 10s means the host
  // dropped (closed window, lost network).
  lobby._cull = setInterval(() => {
    if (!lobby) return;
    const cutoff = Date.now() - 10_000;
    for (const [id, m] of lobby.matches) if (m.ts < cutoff) lobby.matches.delete(id);
  }, 2000);

  return lobby;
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
  try {
    lobby.room.leave();
  } catch {}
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
  const room = getTrystero().joinRoom({ appId: APP_ID }, MATCH_ROOM_PREFIX + matchId);

  // Trystero action names are short tags transmitted with every payload.
  // 'inpt' = joiner → host input packets, 'stte' = host → joiner state
  // snapshots. Sender + receiver pair returned per action.
  const [sendInput, recvInput] = room.makeAction("inpt");
  const [sendState, recvState] = room.makeAction("stte");

  match = {
    matchId,
    room,
    role: asHost ? "host" : "joiner",
    sendInput,
    sendState,
    peerId: null,
    listeners: {
      state: new Set(),
      input: new Set(),
      peerJoined: new Set(),
      peerLeft: new Set(),
    },
  };

  recvState((p: any, peerId: any) => {
    if (!match) return;
    for (const fn of match.listeners.state) fn(p, peerId);
  });
  recvInput((p: any, peerId: any) => {
    if (!match) return;
    for (const fn of match.listeners.input) fn(p, peerId);
  });
  room.onPeerJoin((id: any) => {
    if (!match) return;
    match.peerId = id;
    for (const fn of match.listeners.peerJoined) fn(id);
  });
  room.onPeerLeave((id: any) => {
    if (!match) return;
    if (match.peerId === id) {
      for (const fn of match.listeners.peerLeft) fn(id);
    }
  });
}

export function leaveMatch() {
  if (!match) return;
  stopMatchAnnounce();
  try {
    match.room.leave();
  } catch {}
  match = null;
}

export function getMatch() {
  return match;
}

export function sendState(payload: unknown) {
  match?.sendState(payload);
}
export function sendInput(payload: {
  rematch?: boolean;
  aimX?: number;
  aimY?: number;
  firing?: boolean;
  bombing?: boolean;
}) {
  match?.sendInput(payload);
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
// Hosts broadcast their match into the lobby room so the joiner's
// getLobbySnapshot() picks it up. The shared presence protocol provides
// the targeted-on-join / retry / heartbeat cadence; we just supply a
// build() that returns the match metadata. 3s heartbeat matches the
// lobby UI's 500ms poll cadence — fresh enough for a live list.

function startMatchAnnounce(matchId: string) {
  if (!lobby) return;
  stopMatchAnnounce();
  lobby.matchAnnouncer = installPresenceProtocol(lobby.room, {
    action: "match",
    heartbeatMs: 3000,
    build: () => {
      if (!match) return null;
      const id = currentIdentity();
      return {
        matchId,
        hostPubkey: id?.signingPubkey || null,
        label: id?.screenName ? id.screenName + "'s game" : "Chopper match",
        ts: Date.now(),
      };
    },
  });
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
