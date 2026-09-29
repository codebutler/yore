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

import { ensureOnline } from "../../sdk/system/yorenet.ts";
import { getTrystero } from "../../sdk/system/yorenet/trystero.ts";
import { installPresenceProtocol } from "../../sdk/system/presence/internal/protocol.ts";
import { currentIdentity } from "../../sdk/system/identity.ts";

const APP_ID = "yore-chopper";
const LOBBY_ROOM = "yore-chopper-lobby";
const MATCH_ROOM_PREFIX = "yore-chopper-match-";

// Loose structural shape of the Trystero room + its action pairs — this
// module only ever calls these members, so a narrow local interface (rather
// than importing Trystero's full types) is the right level of typing here.
// Same convention as apps/beacon/service/net.ts / apps/chirp/service/net.ts.
type ChopperAction<T = unknown> = [
  (data: T, peerId?: string) => void,
  (fn: (data: T, peerId: string) => void) => void,
];
type ChopperRoom = {
  makeAction: <T = unknown>(name: string) => ChopperAction<T>;
  onPeerJoin: (cb: (peerId: string) => void) => void;
  onPeerLeave: (cb: (peerId: string) => void) => void;
  leave: () => void;
};
// Handle returned by installPresenceProtocol — only .stop() is used here
// (matches the minimal subset apps/doom/net.js's LobbyState relies on).
type PresenceHandle = { stop: () => void };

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
  screenName?: string;
  inMatch?: boolean;
  ts?: number;
};
type LobbyPeerEntry = {
  peerId: string;
  pubkey: string;
  screenName?: string;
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
  room: ChopperRoom;
  peers: Map<string, LobbyPeerEntry>;
  matches: Map<string, LobbyMatchEntry>;
  presence: PresenceHandle | null;
  matchAnnouncer: PresenceHandle | null;
  _cull: ReturnType<typeof setInterval> | null;
} | null = null;
let match: {
  matchId: string;
  room: ChopperRoom;
  role: "host" | "joiner";
  sendState: (data: unknown, peerId?: string) => void;
  sendInput: (data: InputPayload, peerId?: string) => void;
  peerId: string | null;
  listeners: MatchListeners;
} | null = null;

// ── Lobby ──────────────────────────────────────────────────────────────

export async function joinLobby() {
  if (lobby) return lobby;
  await ensureOnline();
  const room: ChopperRoom = getTrystero().joinRoom(
    { appId: APP_ID },
    LOBBY_ROOM,
  ) as unknown as ChopperRoom;

  // 'match' action: recv only here; hosts install their own sender via
  // startMatchAnnounce() when entering host mode.
  const [, recvMatchAnnounce] = room.makeAction<MatchAnnouncePayload>("match");

  lobby = {
    room,
    peers: new Map(),
    matches: new Map(),
    presence: null,
    matchAnnouncer: null,
    _cull: null,
  };
  const lobbyRef = lobby;

  recvMatchAnnounce((p, peerId) => {
    if (!p || typeof p !== "object" || !p.matchId) return;
    lobbyRef.matches.set(p.matchId, {
      ...p,
      matchId: p.matchId,
      hostPeerId: peerId,
      ts: Date.now(),
    });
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
    recv: (p: LobbyPresencePayload, peerId: string) => {
      if (!p || typeof p !== "object" || !p.pubkey) return;
      lobbyRef.peers.set(peerId, { ...p, pubkey: p.pubkey, peerId });
    },
  });

  room.onPeerLeave((id) => lobbyRef.peers.delete(id));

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
  const room: ChopperRoom = getTrystero().joinRoom(
    { appId: APP_ID },
    MATCH_ROOM_PREFIX + matchId,
  ) as unknown as ChopperRoom;

  // Trystero action names are short tags transmitted with every payload.
  // 'inpt' = joiner → host input packets, 'stte' = host → joiner state
  // snapshots. Sender + receiver pair returned per action.
  const [sendInput, recvInput] = room.makeAction<InputPayload>("inpt");
  const [sendState, recvState] = room.makeAction<unknown>("stte");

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

  recvState((p, peerId) => {
    if (!match) return;
    for (const fn of match.listeners.state) fn(p, peerId);
  });
  recvInput((p, peerId) => {
    if (!match) return;
    for (const fn of match.listeners.input) fn(p, peerId);
  });
  room.onPeerJoin((id) => {
    if (!match) return;
    match.peerId = id;
    for (const fn of match.listeners.peerJoined) fn(id);
  });
  room.onPeerLeave((id) => {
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
export function sendInput(payload: InputPayload) {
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
        hostPubkey: id?.pubkey || null,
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
